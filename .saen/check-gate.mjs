#!/usr/bin/env node
// check-gate.mjs: the batch rule and the PR rule of kit 1.8.2, read from the check records (check-records.mjs) and
// the full runs (full-check.mjs), and the records folder guard the command guard asks.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's check-records.mjs, opt-in.mjs, run-ledger.mjs and approvals.mjs beside it. It
// starts only git, from a list of arguments and never through a shell. It reads only and writes nothing. Importing it
// runs nothing; the system argument of each function is for tests.
//
//   node .saen/check-gate.mjs batch --epic <folder>     the batch rule for the epic's integration branch
//   node .saen/check-gate.mjs pr --epic <folder> [--head <branch>]   the PR rule for HEAD, or for the local branch
//       <branch> (the --head of `gh pr create`); a branch that is not here: `checks: the PR's head branch <branch> is
//       not in this repo: fetch it, or run gh pr create from that branch`
// Each prints its `checks:` lines (none when the rule holds), whatever checks.* says, so a repo without the guard
// layer can run them by hand. Exit codes: 0 the rule holds; 1 lines printed; 2 bad arguments, or a folder that is not
// a real folder under docs/epics/; 3 HEAD's settings are in error.
//
// THE BATCH RULE (checks.batch; the command guard at gate point (a) of 1.8.1: a story branch or worktree made). For
// epic E with integration tip I (the local branch integrationBranch names for E's folder, else each one that fits it
// with E's number; none: nothing to judge): every merge commit on I's first-parent history after the merge-base of I
// and the default ref (origin/HEAD's target, origin/main, origin/master, main, master: the first that resolves; none:
// the whole history) must be an ancestor of, or equal to, the commit of a `light-check` record of E with exit 0 and
// clean, whose commit is on that history. Else, oldest first, one line each (at most 20, then a count):
//   checks: batch merge <sha 12> (<subject, 60 chars>) has no light-check record; run the batch's light check: node
//   .saen/broker.mjs run --record light-check --epic <folder> -- <command>
// and the guard's last line `command-guard: epic <folder> waits for its batch check. Override:
// SAEN_GUARD_OVERRIDE=<reason>, logged.` A store no check has written yet holds no record: the lines, never a pass.
//
// THE PR RULE (checks.pr; release-report.mjs prGate and check print these lines before their own). For the epic
// branch at H, with allowPaths docs/epics/<folder>/ and docs/releases/:
//   (1) a `fail-before` record of E whose commit is the merge-base of H and the default ref, whose files hold every
//       test file (check-records.mjs isTestFile, with checks.testFiles) added in <base>..H with the sha256 of its
//       bytes at H, and whose exit is not 0. Lines: `checks: no fail-before record for <base 12>`, `checks: fail-before
//       run passed on the base: every new test passed there`, `checks: fail-before run misses <path>` (of the newest
//       such record, when none holds);
//   (2) the newest full-check run of this repo (any worktree) with a saved result, for a commit that covers H
//       (check-records.mjs covers), whose result is `passed`, or `cut` with every cut line cleared: a `cut-rerun`
//       record with exit 0 whose files hold the path (a `group:<name>` line: whose what is <name>) and whose commit
//       covers the run's commit. Lines: `checks: no full run covering <H 12> (node .saen/full-check.mjs start)`,
//       `checks: the full run on <sha 12> is <result>`, `checks: cut file not cleared: <path>`.
// A store that cannot be read: `checks: check records cannot be read: <why>`.
//
// THE RECORDS FOLDER GUARD. While any checks.* is on (HEAD's settings of the hook's repo, else of the repo whose
// .saen/ holds this file; settings in error count as on), a Bash write (logs-guard.mjs writeTargets: a path, its links
// followed; a target it cannot know counts when the text names check-records) or a Write, Edit, MultiEdit or
// NotebookEdit whose target is in `<state folder>/check-records/` is refused by the command guard with one fixed line.
// Records are a guard against mistakes, not a security boundary (check-records.mjs).
//
// Exports: SYSTEM, main, settingsOf, batchGate, prChecks, guardBatch, recordsWrite.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { readSettings, storyOf } from './approvals.mjs'
import { covers, isTestFile, read, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { gitEnv, openRepo, readCommitSettings, SAFE_GIT } from './opt-in.mjs'
import { openState, repoPath, safeText } from './run-ledger.mjs'

const NAME = 'check-gate'
const USAGE = 'usage: node .saen/check-gate.mjs batch --epic <folder> | pr --epic <folder> [--head <branch>]'
const BRANCH_NAME = /^(?!.*\.\.)(?!-)[A-Za-z0-9._/-]{1,200}$/
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const RUN_ID = /^w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8}$/
const RESULTS = ['refused', 'cancelled', 'timed-out', 'over-memory', 'failed', 'cut', 'incomplete', 'changed', 'passed']
const DEFAULT_REFS = ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']
const INTEGRATION = 'feature/epic-{NN}-{slug}'
const MAX_MERGES = 20
const MAX_COMMITS = 10_000
const MAX_BLOB = 64 * 1024 * 1024
const RECORDS_WORD = /check-records|\.jsonl|saen-kit/
const why = (error) => (error instanceof Error ? error.message : String(error))
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const short = (sha) => String(sha).slice(0, 12)
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** check-records.mjs's system (git, state folder, uid), what this file needs besides. Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...RECORDS_SYSTEM,
  /** The bytes of a blob, or null. */
  blob: (top, name) => {
    const env = gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' })
    const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, 'cat-file', 'blob', name],
      { cwd: top, env, maxBuffer: MAX_BLOB, stdio: ['ignore', 'pipe', 'ignore'] })
    return ran.error || ran.status !== 0 ? null : ran.stdout
  },
  /** The records of the repo `top` (check-records.mjs read); a test counts the calls. */
  records: (filter, system, top) => read(filter, { ...system, cwd: () => top }),
})

// ── git ──────────────────────────────────────────────────────────────────────
const gitOf = (top, system) => (...args) => system.git(top, args)
/** A commit's full id, or null. */
function commitOf(git, name) {
  const r = git('rev-parse', '--verify', '-q', `${name}^{commit}`)
  const id = r.stdout.trim()
  return r.status === 0 && COMMIT.test(id) ? id : null
}
/** The default ref's commit: origin/HEAD's target, origin/main, origin/master, main, master; or null. */
function defaultCommit(git) {
  const head = git('symbolic-ref', '-q', 'refs/remotes/origin/HEAD')
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(head.stdout.trim()) ? [head.stdout.trim()] : []
  for (const ref of [...named, ...DEFAULT_REFS]) {
    const id = commitOf(git, ref)
    if (id !== null) return id
  }
  return null
}
function mergeBase(git, a, b) {
  if (b === null) return null
  const r = git('merge-base', a, b)
  return r.status === 0 && COMMIT.test(r.stdout.trim()) ? r.stdout.trim() : null
}

// ── settings ─────────────────────────────────────────────────────────────────
/** HEAD's committed settings of the repo `top`: { checks } or { error }. */
export function settingsOf(top, system = SYSTEM) {
  const head = commitOf(gitOf(top, system), 'HEAD')
  if (head === null) return { error: 'git cannot read HEAD' }
  const read = attempt(() => readCommitSettings(head, top), { ok: false, errors: ['the settings cannot be read'] })
  return read.ok === true ? { checks: read.settings.checks } : { error: read.errors.join('; ') }
}
const settingsLine = (error) => `checks: HEAD's .saen/process.json is in error: ${safeText(error).slice(0, 300)}`

/** The records of the repo, or { line } when the store cannot be read. */
function recordsOf(filter, top, system) {
  try {
    return { records: system.records(filter, system, top) }
  } catch (error) {
    return { line: `checks: check records cannot be read: ${safeText(why(error)).slice(0, 300)}` }
  }
}

// ── the batch rule ───────────────────────────────────────────────────────────
/** The integration branches of an epic folder, as commits: the one integrationBranch names, else each that fits. */
function integrationTips(git, folder, template) {
  const [number, slug] = [/^(\d+)-/.exec(folder)[1], folder.replace(/^\d+-/, '')]
  if (!template.includes('{NN}')) return []
  const exact = commitOf(git, `refs/heads/${template.replace('{NN}', number).replace('{slug}', slug)}`)
  if (exact !== null) return [exact]
  const body = escapeRe(template).replace('\\{NN\\}', `0*${Number(number)}`).replace('\\{slug\\}', '[^/]+')
  const heads = git('for-each-ref', '--format=%(refname:strip=2) %(objectname)', 'refs/heads/')
  const fits = new RegExp(`^${body}$`)
  return (heads.status === 0 ? heads.stdout.split('\n') : []).map((row) => /^(\S+) ([0-9a-f]{40,64})$/.exec(row))
    .filter((m) => m && fits.test(m[1])).map((m) => m[2])
}
/** One integration tip's lines. */
function tipLines(git, tip, records, folder) {
  const base = mergeBase(git, tip, defaultCommit(git))
  const range = base === null ? [tip] : [`${base}..${tip}`]
  const log = git('log', '--first-parent', `--max-count=${MAX_COMMITS}`, '-z', '--format=%H %P%x1f%s', ...range, '--')
  if (log.status !== 0) return [`checks: git cannot read the history of ${short(tip)}`]
  const history = log.stdout.split('\0').filter(Boolean).map((entry) => {
    const [ids, subject = ''] = entry.split('\x1f')
    const [id, ...parents] = ids.trim().split(' ')
    return { id, merge: parents.length > 1, subject }
  }) // newest first
  const at = new Map(history.map((one, n) => [one.id, n]))
  const good = records.filter((r) => r.exit === 0 && r.clean === true && at.has(r.commit))
  const newest = Math.min(...good.map((r) => at.get(r.commit)), history.length)
  const open = history.filter((one, n) => one.merge && n < newest).reverse() // oldest first
  const run = `node .saen/broker.mjs run --record light-check --epic ${folder} -- <command>`
  const lines = open.slice(0, MAX_MERGES).map((one) => {
    const subject = safeText(one.subject).slice(0, 60)
    const said = `checks: batch merge ${short(one.id)} (${subject}) has no light-check record`
    return `${said}; run the batch's light check: ${run}`
  })
  if (open.length > MAX_MERGES) lines.push(`checks: … and ${open.length - MAX_MERGES} more batch merges`)
  return lines
}
/** The batch rule for epic folder `epic` in the repo `repo`: { ok, lines }. */
export function batchGate({ repo, epic }, system = SYSTEM) {
  const opened = openRepo(repo)
  if (!opened.ok) return { ok: false, lines: [`checks: ${safeText(String(opened.error))}`] }
  const git = gitOf(opened.top, system)
  const template = attempt(() => readSettings(opened.top).integrationBranch) ?? INTEGRATION
  const tips = integrationTips(git, epic, typeof template === 'string' ? template : INTEGRATION)
  if (tips.length === 0) return { ok: true, lines: [] }
  const got = recordsOf({ kind: 'light-check', epic }, opened.top, system)
  if (got.line) return { ok: false, lines: [got.line] }
  const lines = tips.flatMap((tip) => tipLines(git, tip, got.records, epic))
  return { ok: lines.length === 0, lines }
}

/** The epic folder of epic number `n` in the work tree of `top`: the one docs/epics/<n>-*, else null. */
function folderOf(top, n) {
  const names = attempt(() => readdirSync(join(top, 'docs', 'epics'), { withFileTypes: true }), []) ?? []
  const found = names.filter((d) => d.isDirectory() && EPIC.test(d.name) && Number(/^(\d+)-/.exec(d.name)[1]) === n)
  return found.length === 1 ? found[0].name : null
}

/**
 * The command guard's batch rule: gits [{ cwd, override, args: [{ value, literal }] }] (approvals-guard.mjs's
 * request), classify (approvals-git.mjs). null when nothing is refused, else { lines, last, pattern, overrides }.
 * A git whose folder cannot be read (cwd null) is left to the approvals gate.
 */
export function guardBatch(gits, classify, system = SYSTEM) {
  const refused = []
  for (const g of gits) {
    const point = g.cwd === null ? null : classify(g.args, false)
    if (!point?.create) continue
    const dir = (point.dirs ?? []).reduce((at, d) => resolve(at, d), g.cwd)
    const opened = existsSync(dir) ? openRepo(dir) : { ok: false }
    if (!opened.ok) continue
    const settings = settingsOf(opened.top, system)
    if (settings.error) {
      refused.push({ folder: '?', lines: [settingsLine(settings.error)], override: g.override })
      continue
    }
    if (!settings.checks.batch) continue
    const s = attempt(() => readSettings(opened.top))
    if (s === null || s.error) continue
    const { names, paths } = point.create
    const stories = [...names, ...paths.map((p) => resolve(dir, p))].map((one) => storyOf(one, opened.top, s))
    for (const epic of new Set(stories.filter(Boolean).map((one) => one.epic))) {
      const folder = folderOf(opened.top, epic)
      const gate = folder === null ? { ok: true } : batchGate({ repo: opened.top, epic: folder }, system)
      if (!gate.ok) refused.push({ folder, lines: gate.lines, override: g.override })
    }
  }
  if (refused.length === 0) return null
  const folders = [...new Set(refused.map((one) => one.folder))].join(', ')
  return {
    lines: refused.flatMap((one) => one.lines),
    last: `epic ${folders} waits for its batch check. Override: SAEN_GUARD_OVERRIDE=<reason>, logged.`,
    pattern: `checks batch ${folders}`,
    overrides: refused.map((one) => one.override),
  }
}

// ── the PR rule ──────────────────────────────────────────────────────────────
/** The full runs of the repo with a saved result: [{ commit, at, state, cut }]. */
function fullRuns(top, system) {
  const repo = repoPath(top)
  if (repo.is !== 'read') return []
  const state = openState(system)
  const id = createHash('sha256').update(repo.path).digest('hex')
  const ids = attempt(() => system.readDir(join(state.path, 'checks', id)), []) ?? []
  const json = (name) => attempt(() => JSON.parse(state.read(name)?.toString('utf8') ?? 'null'))
  return ids.filter((run) => typeof run === 'string' && RUN_ID.test(run)).flatMap((run) => {
    const [record, result] = [json(`checks/${id}/${run}/record`), json(`checks/${id}/${run}/result`)]
    const good = record?.id === run && COMMIT.test(record.commit ?? '') && Number.isFinite(record.at) &&
      result?.id === run && RESULTS.includes(result.state)
    const cut = Array.isArray(result?.cut) && result.cut.every((line) => typeof line === 'string') ? result.cut : null
    return good ? [{ commit: record.commit, at: record.at, state: result.state, cut }] : []
  })
}
/** The lines of part (1), the fail-before record. */
function failBeforeLines(git, top, epic, head, settings, system) {
  const base = mergeBase(git, head, defaultCommit(git))
  if (base === null) return ['checks: no fail-before record for (no merge-base with the default branch)']
  const got = recordsOf({ kind: 'fail-before', epic }, top, system)
  if (got.line) return [got.line]
  const records = got.records.filter((r) => r.commit === base)
  if (records.length === 0) return [`checks: no fail-before record for ${short(base)}`]
  const added = git('diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', base, head, '--')
  if (added.status !== 0) return [`checks: git cannot read the files added since ${short(base)}`]
  const tests = added.stdout.split('\0').filter((path) => path !== '' && isTestFile(path, settings.checks.testFiles))
  const sums = new Map(tests.map((path) => {
    const bytes = system.blob(top, `${head}:${path}`)
    return [path, bytes === null ? null : createHash('sha256').update(bytes).digest('hex')]
  }))
  const misses = (r) => tests.filter((path) => !r.files.some((f) => f.path === path && f.sha256 === sums.get(path)))
  if (records.some((r) => r.exit !== 0 && misses(r).length === 0)) return []
  const newest = records.at(-1)
  return [
    ...(newest.exit === 0 ? ['checks: fail-before run passed on the base: every new test passed there'] : []),
    ...misses(newest).map((path) => `checks: fail-before run misses ${safeText(path)}`),
  ]
}
/** The lines of part (2), the full run. */
function fullRunLines(top, epic, head, system) {
  const allow = [`docs/epics/${epic}/`, 'docs/releases/']
  const runs = attempt(() => fullRuns(top, system), []).filter((run) => covers(run, head, allow, top, system))
  if (runs.length === 0) return [`checks: no full run covering ${short(head)} (node .saen/full-check.mjs start)`]
  const run = runs.sort((a, b) => b.at - a.at)[0]
  if (run.state === 'passed') return []
  if (run.state !== 'cut' || run.cut === null) return [`checks: the full run on ${short(run.commit)} is ${run.state}`]
  const got = recordsOf({ kind: 'cut-rerun' }, top, system)
  if (got.line) return [got.line]
  const reruns = got.records.filter((r) => r.exit === 0 && covers(r, run.commit, allow, top, system))
  const cleared = (line) => reruns.some((r) =>
    (line.startsWith('group:') ? r.what === line.slice(6) : r.files.some((f) => f.path === line)))
  return run.cut.filter((line) => !cleared(line)).map((line) => `checks: cut file not cleared: ${safeText(line)}`)
}
/** The PR rule for the epic folder `epic` at HEAD, or at the local branch `branch`: { ok, lines }. */
export function prChecks({ repo, epic, branch }, system = SYSTEM) {
  const opened = openRepo(repo)
  if (!opened.ok) return { ok: false, lines: [`checks: ${safeText(String(opened.error))}`] }
  const git = gitOf(opened.top, system)
  const named = typeof branch === 'string' && BRANCH_NAME.test(branch)
  const at = branch === undefined ? commitOf(git, 'HEAD') : named ? commitOf(git, `refs/heads/${branch}`) : null
  if (at === null && branch !== undefined) {
    const shown = safeText(String(branch)).slice(0, 200)
    const fix = 'fetch it, or run gh pr create from that branch'
    return { ok: false, lines: [`checks: the PR's head branch ${shown} is not in this repo: ${fix}`] }
  }
  if (at === null) return { ok: false, lines: ['checks: git cannot read HEAD'] }
  const settings = settingsOf(opened.top, system)
  if (settings.error) return { ok: false, lines: [settingsLine(settings.error)] }
  const lines = [
    ...failBeforeLines(git, opened.top, epic, at, settings, system),
    ...fullRunLines(opened.top, epic, at, system),
  ]
  return { ok: lines.length === 0, lines }
}

// ── the records folder guard ─────────────────────────────────────────────────
/** The records folder: `<state folder>/check-records`. */
function recordsFolder(system) {
  const given = system.stateDir()
  const state = given !== undefined && isAbsolute(given) ? resolve(given) : join(system.home(), '.saen-kit')
  return join(state, 'check-records')
}
/** True when any checks.* is on in the hook's repo (else the repo whose .saen/ holds this file); an error is on. */
function anyCheckOn(cwd, system) {
  const kit = fileURLToPath(new URL('..', import.meta.url))
  const opened = [cwd, kit].map((dir) => (existsSync(dir) ? openRepo(dir) : { ok: false })).find((one) => one.ok)
  if (opened === undefined) return false
  const settings = settingsOf(opened.top, system)
  return Boolean(settings.error) || ['ready', 'batch', 'pr'].some((key) => settings.checks[key])
}
/**
 * The records folder guard: true when the Bash text (command) or the Write, Edit, MultiEdit or NotebookEdit input
 * writes into the records folder while any checks.* is on. logs: logs-guard.mjs, its parser set; null: nothing
 * applies.
 */
export function recordsWrite({ command, input, cwd, logs }, system = SYSTEM) {
  if (logs === null || logs === undefined) return false
  const folder = recordsFolder(system)
  let targets
  if (command === undefined) {
    const path = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path
    if (typeof path !== 'string') return false
    targets = [logs.resolvePath(cwd, path)]
  } else {
    if (!RECORDS_WORD.test(command) && !command.includes(folder)) return false
    targets = logs.writeTargets(command, cwd)
  }
  const named = command !== undefined && command.includes('check-records')
  const hit = targets.some((t) => (t === 'unknown' ? named : logs.linkedIn([t], [folder])))
  return hit && anyCheckOn(cwd, system)
}

// ── the command line ─────────────────────────────────────────────────────────
/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  const [command, flag, epic, ...rest] = args
  const bad = (text) => (system.err(`${NAME}: ${text}\n${USAGE}\n`), 2)
  const head = command === 'pr' && rest.length === 2 && rest[0] === '--head' ? rest[1] : undefined
  const shaped = ['batch', 'pr'].includes(command) && flag === '--epic' && typeof epic === 'string'
  if (!shaped || rest.length !== (head === undefined ? 0 : 2)) {
    return bad('the arguments are missing, unknown or badly shaped')
  }
  const opened = openRepo(system.cwd())
  if (!opened.ok) return bad('the working folder is not in a git repo')
  const path = join(opened.top, 'docs', 'epics', epic)
  if (!EPIC.test(epic) || !attempt(() => lstatSync(path).isDirectory(), false)) {
    return bad(`docs/epics/${safeText(epic).slice(0, 100)} is not a real folder`)
  }
  const settings = settingsOf(opened.top, system)
  if (settings.error) {
    system.err(`${NAME}: ${settingsLine(settings.error)}\n`)
    return 3
  }
  const asked = { repo: opened.top, epic }
  const gate = command === 'batch' ? batchGate(asked, system) : prChecks({ ...asked, branch: head }, system)
  for (const line of gate.lines) system.out(`${line}\n`)
  return gate.ok ? 0 : 1
}
/** How node started this script: 'file', 'text', 'search', or null when imported. As check-records.mjs. */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'search' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') process.exitCode = await main(process.argv.slice(2))
else if (started !== null) {
  const how = 'start this script from its file, by its full name, not from a folder, through stdin or with -e'
  process.exitCode = (process.stderr.write(`${NAME}: ${how}\n${USAGE}\n`), 2)
}
