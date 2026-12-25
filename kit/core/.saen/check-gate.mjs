#!/usr/bin/env node
// check-gate.mjs: the batch rule and the PR rule of kit 1.8.2, read from the check records (check-records.mjs) and
// the full runs (full-check.mjs), and the records folder guard the command guard asks.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git, from a list of arguments and never
// through a shell. It only reads. Importing it runs nothing; the system argument of each function is for tests.
//
//   node .saen/check-gate.mjs batch --epic <folder>     the batch rule for the epic's integration branch
//   node .saen/check-gate.mjs pr --epic <folder> [--head <branch>] [--base <branch>]
//       the PR rule for HEAD, or for the local branch --head names (as `gh pr create` has it); one that is not here:
//       a line. --base: the PR's base. One that counts (pr-base.mjs) narrows the files and commits below to the PR's
//       own; for another, the first line says why not
// Each prints its `checks:` lines (none when the rule holds), whatever checks.* says. Exit codes: 0 the rule holds; 1
// lines printed; 2 bad arguments, or a folder that is not a real folder under docs/epics/; 3 the default branch's
// settings are in error.
//
// THE SETTINGS (review A H1, R14): checks.* come from the committed `.saen/process.json` of every remote default ref
// (origin/HEAD's target, origin/main, origin/master; local main or master only when none resolves), never HEAD or a
// work tree: a gate is on when any ref says so; a ref with no settings file says off; an error in any ref is an error.
// No default ref while the work tree's settings turn a gate on is an error too. opt-in.mjs readDefaultChecks reads them.
//
// TWO SETS OF RULES. The two rules below are those of kit 1.8.4. An epic whose merge base with the default branch sets
// commands.unitAll has the 1.8.5 rules (chain-links.mjs, rulesOf): the batch rule reads the batch records and no
// light-check record, a red full run with a complete list may start the chain, and another epic's documents as they are
// on the default branch void nothing. With a red batch check on record, the one story that names it may start.
//
// THE BATCH RULE (checks.batch; `check-gate.mjs batch`, the PR rule's part (3) and the merge gate; from kit 1.9.2 it
// holds no story branch or worktree: guardBatch never refuses). For epic E with integration tip I (the local branch
// integrationBranch names for E's folder, else each one that fits it with E's number; none: nothing to judge;
// check-chain.mjs: a passing re-run is a light check too): every commit on I's first-parent history after the
// merge-base of I and the default ref (origin/HEAD's target, origin/main, origin/master, main, master: the first that
// resolves; none: the whole history) that changes a path outside docs/epics/<E>/ against its first parent (a merge of
// any style, a fast-forward's or a squash's commits: review A M5) must be an ancestor of, or equal to, the commit of a
// clean `light-check` record of E with exit 0 on that history. Else, oldest first, one line each (at most 20, then a
// count; `batch commit` for one that is not a merge): `checks: batch merge <sha 12> (<subject, 60 chars>) has no
// light-check record; run the batch's light check: node .saen/broker.mjs run --record light-check --epic <folder> --
// <command>`. A store no check has written yet holds no record: the lines, never a pass.
// THE MERGE GATE (kit 1.9.2, checks.batch; mergeGate, asked by merge-story.mjs). G: the newest commit of the tip's
// first-parent history (after its merge base with the default ref) where the batch rule holds, else that merge base. A
// fix story (its file on the tip names, with `**Fixes batch check**:`, a commit after G whose batch check ran to its
// end red, and is not in that commit's tree) is never held. Any other story waits (`checks: story <id> may not merge
// yet: ...`) while a story of an earlier `**Batch**:` label (the story files on the tip) has no merge, or a code commit
// after G is not a clean two-parent merge (git merge-tree) of a fix story or of a story of its own label with a green
// unit record on its tip (the first story id in the merge's subject, as merge-check.mjs findMerge reads it). When G is
// not that merge base, the story tip must hold G's code (`checks: story <id> does not hold the green integration
// commit <sha 12>: merge <integration branch> into the story in its worktree ...`). Every doubt refuses.
// THE PR RULE (checks.pr; release-report.mjs prGate and check print these lines before their own). For the epic
// branch at H, with allowPaths docs/epics/<folder>/ and docs/releases/:
//   (1) with test files (check-records.mjs isTestFile, with checks.testFiles) added or changed in <base>..H, <base>
//       the merge-base of H and the default ref: for each, a fail-before run of its own that fail-before.mjs's probe
//       proved (check-chain.mjs perFileLines): `checks: no fail-before run of <path>: run node .saen/fail-before.mjs
//       run --epic <folder> -- <command>`, `checks: <path> passed on the base`, `checks: the fail-before run of <path>
//       is not proven (...)`. With none added or changed, nothing can prove a test fails on the base, and a record
//       with no test file is never a pass: `checks: no test file added or changed since <base 12>: a fail-before run
//       needs one`. A changed test that stricter-tests.mjs counts may pass on the base;
//   (2) the newest `full-run` record of E (check-records.mjs; written by full-check.mjs's runner, review A M2: no file
//       of the run folder is read) whose commit covers H (check-records.mjs covers), clean, whose what is `pass`, or
//       `cut` with every cut file cleared: a later `cut-rerun` record with exit 0, no signal, clean, on the run's very
//       commit (M7), whose files hold the path with the same sha256. changed, incomplete and fail never pass. Lines:
//       `checks: no full run covering <H 12> (node .saen/full-check.mjs start)`, `checks: the full run on <sha 12> is
//       <what>`, `checks: the full run on <sha 12> ran on a dirty tree`, `checks: cut file not cleared: <path>`. With
//       no run covering H and the three re-run commands set on the default refs: the chain (check-chain.mjs);
//   (3) the batch rule for H itself (review A M6: the last batch, and a story branch made before the merges; a commit
//       of docs/releases/ only is no batch commit here), its lines after the others;
//   (4) under the 1.8.5 rules, kit 1.8.8: every check a batch check owed is covered by a full run, and nothing owed was
//       dropped (owed.mjs owedLines), its lines between (2) and (3).
//   Kit 1.9.8 (119.3): for an epic under the 1.9.8 rules, epic-pr-rules.mjs prRules198's lines stand in place of (2),
//   and (2), (4) and the re-run chain are not printed (owedLines moves to release-checks.mjs close).
// A store that cannot be read: `checks: check records cannot be read: <why>`. `pr` also prints, on stderr, one
// `check-gate: warning: split this: <file> ...` line for each file the newest full run named (file-times.mjs); never a stop.
// THE RECORDS FOLDER GUARD, whatever the settings say (review A H1: no tool has a reason to write there). A Bash
// write into `<state folder>/check-records/` (logs-guard.mjs scanFolders, as the logs are guarded: a path by its
// value with `~`, `..`, links and an earlier `cd` followed; a glob or a value that can't be known when the text names
// the state folder; cp, mv or rm of the state folder; an `ln` in such a text; any other program but a reader with an
// operand there; the hook's cwd in the state folder; review A M1), or a Write, Edit, MultiEdit or NotebookEdit whose
// target, its links followed (a link to a file not there yet too), is in it, is refused by the command guard with
// one fixed line. Records are a guard against mistakes, not a security boundary (check-records.mjs).
// Exports: SYSTEM, main, settingsOf, batchGate, prChecks, guardBatch, mergeGate, recordsWrite, recordsFolder, and
// pr-base.mjs's prHead and prBaseName.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readlinkSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { readSettings, storyOf } from './approvals.mjs'
import { batchState } from './batch-records.mjs'
import { unitsCheck } from './builder-return.mjs'
import { mergeProblem, newestRun, storyId } from './chain-links.mjs'
import { advised, chainLines, FIX_NEXT, defaultCommands, Doubt, joinsFixes, lightLinks, linkCovers, newRules, newTipLines,
  perFileLines, startLines, tools, uncleared } from './check-chain.mjs'
import { covers, isTestFile, read, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { splitWarnings } from './file-times.mjs'
import { gitEnv, openRepo, readDefaultChecks, SAFE_GIT } from './opt-in.mjs'
import { owedLines } from './owed.mjs'
import { prRules198 } from './epic-pr-rules.mjs'
import { commitOf, defaultCommit, prBase } from './pr-base.mjs'
import { safeText } from './run-ledger.mjs'
import { stricterPaths } from './stricter-tests.mjs'

export { prBaseName, prHead } from './pr-base.mjs'
const NAME = 'check-gate'
const USAGE = 'usage: node .saen/check-gate.mjs batch --epic <folder> | pr --epic <folder> [--head <branch>] [--base <branch>]'
const BRANCH_NAME = /^(?!.*\.\.)(?!-)[A-Za-z0-9._/-]{1,200}$/
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const INTEGRATION = 'feature/epic-{NN}-{slug}'
const [MAX_MERGES, MAX_COMMITS, MAX_BLOB, MAX_LINKS] = [20, 10_000, 64 * 1024 * 1024, 40]
const why = (error) => error?.message ?? String(error)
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
/** git in `top`; what a ref names is read once, so a ref that moves while a rule reads it counts as it was. */
function gitOf(top, system) {
  const kept = new Map()
  return (...args) => {
    if (!['rev-parse', 'symbolic-ref', 'for-each-ref'].includes(args[0])) return system.git(top, args)
    const key = args.join('\0')
    if (!kept.has(key)) kept.set(key, system.git(top, args))
    return kept.get(key)
  }
}
/** The system with that git, for the kit's functions that take a system. */
const withGit = (system, git) => ({ ...system, git: (_top, args) => git(...args) })
function mergeBase(git, a, b) {
  if (b === null) return null
  const r = git('merge-base', a, b)
  return r.status === 0 && COMMIT.test(r.stdout.trim()) ? r.stdout.trim() : null
}

// ── settings ─────────────────────────────────────────────────────────────────
/** The checks.* settings of the repo `top` (opt-in.mjs readDefaultChecks): { checks } or { error }. */
export const settingsOf = (top, system = SYSTEM, git = gitOf(top, system)) => readDefaultChecks(top, git)
const settingsLine = (error) =>
  `checks: the default branch's .saen/process.json is in error: ${safeText(error).slice(0, 300)}`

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
/** One integration tip's lines; links: check-chain.mjs lightLinks, each the light check of the commits it covers. */
function tipLines(git, tip, records, folder, allow = [`docs/epics/${folder}/`], links = [],
  base = mergeBase(git, tip, defaultCommit(git))) {
  const range = base === null ? [tip] : [`${base}..${tip}`]
  const log = git('log', '--first-parent', '--diff-merges=first-parent', '--name-only', `--max-count=${MAX_COMMITS}`,
    '-z', '--format=%x1e%H %P%x1f%s', ...range, '--')
  if (log.status !== 0) return [`checks: git cannot read the history of ${short(tip)}`]
  const history = log.stdout.split('\x1e').filter(Boolean).map((entry) => {
    const [head, ...paths] = entry.split('\0')
    const [ids, subject = ''] = head.split('\x1f')
    const [id, ...parents] = ids.trim().split(' ')
    const code = paths.map((p) => p.trim()).some((p) => p !== '' && !allow.some((a) => p.startsWith(a)))
    return { id, parent: parents[0], merge: parents.length > 1, subject: subject.split('\n')[0], code }
  }) // newest first
  const at = new Map(history.map((one, n) => [one.id, n]))
  const good = records.filter((r) => r.exit === 0 && r.clean === true && at.has(r.commit))
  const newest = Math.min(...good.map((r) => at.get(r.commit)), history.length)
  const t = tools(git, allow)
  const open = history.filter((one, n) => one.code && n < newest).reverse() // oldest first
    .filter((one) => !links.some((link) => linkCovers(t, link, one.id, one.parent)))
  const run = `node .saen/broker.mjs run --record light-check --epic ${folder} -- <command>`
  const lines = open.slice(0, MAX_MERGES).map((one) => {
    const subject = safeText(one.subject).slice(0, 60)
    const kind = one.merge ? 'merge' : 'commit'
    if (one.merge && joinsFixes(t, links, one.id, one.parent)) {
      return `checks: merge ${short(one.id)} joins fixes no single re-run covers: run the re-run on ${short(one.id)}`
    }
    const said = `checks: batch ${kind} ${short(one.id)} (${subject}) has no light-check record`
    return `${said}; run the batch's light check: ${run}`
  })
  if (open.length > MAX_MERGES) lines.push(`checks: … and ${open.length - MAX_MERGES} more batch commits`)
  return lines
}
/** True when a local branch of the story `id` is there. */
function hasBranch(git, top, id) {
  const heads = git('for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/')
  const s = attempt(() => readSettings(top))
  if (heads.status !== 0 || s === null || s.error) return true // a doubt: it may be there
  return heads.stdout.split('\n').filter((name) => name.includes(id.split('.')[1]))
    .some((name) => storyId(storyOf(name, top, s)?.story) === id)
}
/** The batch rule for epic folder `epic` in the repo `repo`: { ok, lines }. starts: the stories a command would start
 * (the command guard), for the fix of a red batch check. */
export function batchGate({ repo, epic, starts = [] }, system = SYSTEM) {
  const opened = openRepo(repo)
  if (!opened.ok) return { ok: false, lines: [`checks: ${safeText(String(opened.error))}`] }
  const git = gitOf(opened.top, system)
  const template = attempt(() => readSettings(opened.top).integrationBranch) ?? INTEGRATION
  const tips = integrationTips(git, epic, typeof template === 'string' ? template : INTEGRATION)
  if (tips.length === 0) return { ok: true, lines: [] }
  const top = opened.top
  const lines = tips.flatMap((tip) => {
    const rules = newRules({ git, top, epic, tip }, system)
    if (rules.line) return advised([rules.line], rules)
    if (!rules.now) return advised(oldBatchLines({ git, top, epic, tip }, system), rules)
    const base = mergeBase(git, tip, rules.main)
    const found = newTipLines({ git, top, epic, tip, base, rules }, system)
    return advised(startLines({ git, tip, rules, starts: tips.length === 1 ? starts : [], lines: found,
      hasBranch: (id) => hasBranch(git, top, id) }), rules)
  })
  return { ok: lines.length === 0, lines: [...new Set(lines)] }
}
/** The batch rule of kit 1.8.4 for one tip. */
function oldBatchLines({ git, top, epic, tip }, system) {
  const got = recordsOf({ kind: 'light-check', epic }, top, system)
  if (got.line) return [got.line]
  const allow = [`docs/epics/${epic}/`]
  const linked = lightLinks({ git, top, epic, allow }, system) // a doubt: no link (check-chain.mjs)
  return attempt(() => tipLines(git, tip, got.records, epic, allow, linked.links),
    [`checks: git cannot read the history of ${short(tip)}: run the batch's light check`])
}

/** Kit 1.9.2: no story branch or worktree waits for the batch check (mergeGate); kept for a 1.9.1 guard: null. */
export const guardBatch = () => null

/** The merge gate (the top of this file) for the story `story` (branch tip `tip`) merged into the integration commit
 * `head` of the branch `into`: { ok, lines }, { ok: true, off: true } when checks.batch is off. system: this file's. */
export function mergeGate({ repo, epic, story, tip, head, into }, system = SYSTEM) {
  const opened = openRepo(repo)
  if (!opened.ok) return { ok: false, lines: [`checks: ${safeText(String(opened.error))}`] }
  const [top, git] = [opened.top, gitOf(opened.top, system)]
  const settings = settingsOf(top, system, git)
  if (settings.error) return { ok: false, lines: [settingsLine(settings.error)] }
  if (!settings.checks.batch) return { ok: true, off: true, lines: [] }
  const rules = newRules({ git, top, epic, tip: head }, system)
  if (rules.line) return { ok: false, lines: [rules.line] }
  const main = rules.now ? rules.main : defaultCommit(git)
  const holds = (c) => (rules.now
    ? newTipLines({ git, top, epic, tip: c, base: mergeBase(git, c, main), rules }, system)
    : oldBatchLines({ git, top, epic, tip: c }, system)).length === 0
  const run = rules.now ? `node .saen/batch-check.mjs --epic ${epic}`
    : `node .saen/broker.mjs run --record light-check --epic ${epic} -- <command>`
  const t = rules.now ? rules.t : tools(git, [`docs/epics/${epic}/`])
  const ended = (r) => r.clean === true && r.signal === null && r.exit > 0 && r.exit < 126 // ran to its end, red
  const lights = rules.now ? [] : recordsOf({ kind: 'light-check', epic }, top, system).records ?? []
  const red = (c) => (rules.now ? batchState(rules.facts.lines, c, rules.facts.parts).parts.some((p) => p.state === 'red' &&
    ended(p.line)) : lights.some((r) => r.commit === c && ended(r)))
  const own = { ...system, git: (_top, args) => git(...args), readRecords: (filter) => system.records(filter, system, top) }
  const joined = (c, [first, second, ...more], id) => { // review M1: a clean two-parent merge, its units green
    if (more.length > 0) return `of story ${id} has more than two parents`
    const tree = git('merge-tree', '--write-tree', first, second)
    if (tree.status !== 0 || tree.stdout.split('\n')[0] !== git('rev-parse', `${c}^{tree}`).stdout.trim()) {
      return `of story ${id} is not the clean merge of its two parents: merge stories with merge-story.mjs`
    }
    const units = unitsCheck({ top, tip: second, base: first, story: id, epic }, own)
    return units.lines.length === 0 ? null : `of story ${id} has no green unit record on its story tip; finish its batch first: ${run}`
  }
  try {
    const line = mergeProblem({ git, t, holds, red, joined, head, base: mergeBase(git, head, main), epic, story, tip, into,
      run })
    return { ok: line === null, lines: line === null ? [] : [line] }
  } catch (error) {
    if (error instanceof Doubt) return { ok: false, lines: [`checks: ${safeText(error.message)}: the merge waits`] }
    throw error
  }
}

// ── the PR rule ──────────────────────────────────────────────────────────────
/** The lines of part (1), the fail-before record. */
function failBeforeLines({ git, top, epic, head, settings, base, rules }, system) {
  if (base === null) return ['checks: no fail-before record for (no merge-base with the default branch)']
  const got = recordsOf({ kind: 'fail-before', epic }, top, system)
  if (got.line) return [got.line]
  // DW-7, the 1.8.5 rules: a base that only moved by documents is the same code, so the runs on the older one stand
  const records = got.records.filter((r) => r.commit === base || rules.t?.covers(r.commit, base))
  const added = git('diff', '--name-only', '--no-renames', '--diff-filter=AM', '-z', base, head, '--')
  if (added.status !== 0) return [`checks: git cannot read the files added or changed since ${short(base)}`]
  const tests = added.stdout.split('\0').filter((path) => path !== '' && isTestFile(path, settings.checks.testFiles))
  if (tests.length === 0) {
    return [`checks: no test file added or changed since ${short(base)}: a fail-before run needs one`]
  }
  const sums = new Map(tests.map((path) => {
    const bytes = system.blob(top, `${head}:${path}`)
    return [path, bytes === null ? null : createHash('sha256').update(bytes).digest('hex')]
  }))
  const [stricter, range] = [stricterPaths({ top, head, base, epic, paths: tests }, withGit(system, git)), { git, base, head }]
  if (!stricter.ok) return [`checks: ${safeText(stricter.why)}`]
  return tests.flatMap((path) => { // range, one for all files (git read once): exits 4 and 5 judged again from git there
    const lines = perFileLines({ records, tests: [path], sums, epic, patterns: settings.checks.testFiles, range })
    // a changed test that was only made stricter: it ran and passed on the base (the owner answers for it)
    return stricter.counted.has(path) && lines[0] === `checks: ${safeText(path)} passed on the base` ? [] : lines
  })
}
/** The lines of part (2), the full run: only the broker-written `full-run` records count (review A M2); with none
 * covering H, or (1.8.5 rules) a red one, the chain of re-runs (check-chain.mjs) when the default refs set the three
 * re-run commands. told: chainLines. */
function fullRunLines(git, top, epic, head, allow, system, rules = null, told = {}) {
  const got = recordsOf({ epic }, top, system) // one read: the full runs and the cut re-runs, in the store's order
  if (got.line) return [got.line]
  const records = got.records.map((r, n) => ({ ...r, n }))
  const runs = records.filter((r) => r.kind === 'full-run').filter((r) => (rules === null
    ? covers(r, head, allow, top, system) : rules.t.covers(r.commit, head)))
  const noRun = `checks: no full run covering ${short(head)} (node .saen/full-check.mjs start)`
  const commands = defaultCommands(git)
  const chain = () => chainLines({ git, top, epic, head, records, allow, hashes: commands.hashes, noRun, rules, told },
    system)
  if (runs.length === 0) return commands.hashes ? chain() : [commands.line ?? noRun]
  const run = runs.at(-1)
  if (!run.clean) return [`checks: the full run on ${short(run.commit)} ran on a dirty tree`]
  if (run.what === 'pass') return []
  if (rules && run.what === 'fail' && commands.hashes) { // a re-run of its whole list on its own code clears it
    const all = records.filter((r) => r.kind === 'full-run' && rules.t.isAncestor(r.commit, head))
    if (newestRun(all, rules.t).n === run.n && chain().length === 0) return []
  }
  if (run.what !== 'cut') return [`checks: the full run on ${short(run.commit)} is ${run.what}${rules && run.what === 'fail' ? `: ${FIX_NEXT}` : ''}`]
  // M7 (R14) and R13 M1: a later re-run, on a clean tree at the run's very commit, of the same bytes
  return uncleared(run, records).map((f) => `checks: cut file not cleared: ${safeText(f.path)}`)
}
/** The PR rule for the epic folder `epic` at HEAD, or at the local branch `branch`: { ok, lines }, and `note` when the
 * base asked for (`base`) was not taken. That note is also the first line of a refusal. */
export function prChecks({ repo, epic, branch, base: asked }, system = SYSTEM) {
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
  const top = opened.top
  const settings = settingsOf(top, system, git)
  if (settings.error) return { ok: false, lines: [settingsLine(settings.error)] }
  const from = prBase({ top, head: at, asked, epic }, withGit(system, git))
  const note = from.why === null ? undefined : `checks: ${from.why}`
  const base = from.commit
  const rules = newRules({ git, top, epic, tip: at }, system)
  const own198 = prRules198(top, epic, base, at, withGit(system, git)) // null: not under the 1.9.8 rules
  const allow = [`docs/epics/${epic}/`, 'docs/releases/']
  const lines = []
  const asking = (fn) => {
    try {
      lines.push(...fn())
    } catch (error) {
      if (!(error instanceof Doubt)) throw error
      lines.push(`checks: ${safeText(error.message)}: run the full check`)
    }
  }
  asking(() => failBeforeLines({ git, top, epic, head: at, settings, base, rules }, system))
  if (rules.line) lines.push(rules.line)
  else if (rules.now) {
    const [own, told] = [{ ...rules, base: from.how === 'given' && base }, {}]
    const before = lines.length
    if (own198 === null) asking(() => fullRunLines(git, top, epic, at, allow, system, own, told))
    else lines.push(...own198)
    const ran = lines.length > before ? told.ran ?? null : null // the chain named what is open after the full run
    const failureList = defaultCommands(git).hashes?.failureList ?? null
    if (own198 === null) asking(() => owedLines({ top, epic, head: at, t: rules.t, failureList }, withGit(system, git)))
    lines.push(...newTipLines({ git, top, epic, tip: at, base, rules, ran }, system))
  } else {
    const light = recordsOf({ kind: 'light-check', epic }, top, system)
    const linked = light.line ? light : lightLinks({ git, top, epic, allow }, system)
    lines.push(...(own198 ?? fullRunLines(git, top, epic, at, allow, system)),
      ...(light.line ? [light.line] : attempt(() => tipLines(git, at, light.records, epic, allow, linked.links, base),
        [`checks: git cannot read the history of ${short(at)}: run the full check`])))
  }
  if (lines.length > 0 && note) lines.unshift(note)
  return { ok: lines.length === 0, lines: [...new Set(advised(lines, rules))], ...(note ? { note } : {}) }
}

// ── the records folder guard ─────────────────────────────────────────────────
const GUARD_LOGS = ['guard-overrides.jsonl', 'guard-refusals.jsonl', 'guard-timing.jsonl'] // written by the kit only (112.9, DW-12)
/** The records folder: `<state folder>/check-records`. */
export function recordsFolder(system = SYSTEM) {
  const given = system.stateDir()
  const state = given !== undefined && isAbsolute(given) ? resolve(given) : join(system.home(), '.saen-kit')
  return join(state, 'check-records')
}
/** True when a path, its links followed (a link to a file not there yet too), is in the folder. */
function reaches(path, folder, logs) {
  for (let n = 0; n < MAX_LINKS; n++) {
    if (logs.linkedIn([path], [folder])) return true
    const stat = attempt(() => lstatSync(path))
    if (!stat?.isSymbolicLink()) return false
    const to = attempt(() => readlinkSync(path))
    if (to === null) return true
    path = resolve(dirname(path), to)
  }
  return true // a chain of links this long is not followed further: a refusal
}
/**
 * The records folder guard: true when the Bash text (command) or the Write, Edit, MultiEdit or NotebookEdit input
 * writes into the records folder (see the top). logs: logs-guard.mjs, its parser set; null: nothing applies.
 */
export function recordsWrite({ command, input, cwd, logs }, system = SYSTEM) {
  if (logs === null || logs === undefined) return false
  const folder = recordsFolder(system)
  const guarded = [folder, ...GUARD_LOGS.map((name) => join(dirname(folder), name))] // 1.9.0: the guard's own logs too
  if (command === undefined) {
    const path = input?.tool_input?.file_path ?? input?.tool_input?.notebook_path
    return typeof path === 'string' && guarded.some((one) => reaches(logs.resolvePath(cwd, path), one, logs))
  }
  const scan = logs.scanFolders(command, guarded, cwd)
  return scan.writes || scan.paths.some((path) => guarded.some((one) => reaches(path, one, logs)))
}

// ── the command line ─────────────────────────────────────────────────────────
/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  const [command, flag, epic, ...rest] = args
  const bad = (text) => (system.err(`${NAME}: ${text}\n${USAGE}\n`), 2)
  const given = {}
  let shaped = ['batch', 'pr'].includes(command) && flag === '--epic' && typeof epic === 'string'
  for (let at = 0; at < rest.length; at += 2) {
    const key = command === 'pr' && ['--head', '--base'].includes(rest[at]) ? rest[at].slice(2) : null
    if (key === null || rest[at + 1] === undefined || Object.hasOwn(given, key)) shaped = false
    else given[key] = rest[at + 1]
  }
  if (!shaped) {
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
  const gate = command === 'batch' ? batchGate(asked, system) : prChecks({ ...asked, branch: given.head, base: given.base }, system)
  // a --head branch prChecks refused as not here is not read again for the mockup list: one line, not two
  const named = given.head !== undefined && BRANCH_NAME.test(given.head)
  const gone = given.head !== undefined && (!named || commitOf(gitOf(opened.top, system), `refs/heads/${given.head}`) === null)
  const mockups = command !== 'pr' || gone ? { ok: true, lines: [] } : await import('./release-speed.mjs') // kit 1.9.0: prMockupCheck (112.10)
    .then((m) => m.prMockups(opened.top, epic, given.head), (e) => ({ ok: false, lines: [`checks: cannot check the mockup list: ${safeText(e.message)}`] }))
  if (gate.ok && gate.note) system.out(`${gate.note}\n`)
  for (const line of [...gate.lines, ...mockups.lines]) system.out(`${line}\n`)
  if (command === 'pr') splitWarnings(opened.top, system).forEach((line) => system.err(`${NAME}: ${line}\n`)) // 118.6: never a stop
  return gate.ok && mockups.ok ? 0 : 1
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
