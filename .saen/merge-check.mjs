#!/usr/bin/env node
// merge-check.mjs: after a story is merged into the epic's integration branch, the checks that read its changed files
// run on the merged commit. The next merge may go ahead while they run; `clear` stops the one after a red (kit 1.9.0).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins and the kit's
// scripts beside it. It starts git, broker.mjs and /bin/bash with the repo's own commands. Importing it runs nothing.
//
//   node .saen/merge-check.mjs readers --epic <folder> --story <id>
//   node .saen/merge-check.mjs clear --epic <folder> [[--story <id>] --accept "<reason>"] [--keep-accepted] [--next <id>]
//     --story: only that story. --keep-accepted (merge-story.mjs): a red summary that --accept passed stays passed.
//     --next <id> (1.9.2): a story's merged diff blocks only on a file story/<id>[-...] changed, or <id>'s merge brought in (none: all).
//   node .saen/merge-check.mjs clean --epic <folder>      removes the epic's kept worktree (after a green batch check)
// (merge-story.mjs runs readers and clear as steps of one story's merge.) A block --next drops is one line; no branch: exit 1.
//
// readers finds the merge commit of story/<id>[-...] on the integration branch (a merge with that branch as second
// parent, or a fast-forward), checks it out in the epic's detached worktree under the state folder and runs, in
// parallel, through the broker with `--record merge-readers`:
//   units   commands.unitAll, with the unit test files to run in the file $SAEN_FILES. A command whose text does not
//           name SAEN_FILES is not run here ("units: at the batch check"), and that blocks nothing
//   checks  commands.runChecks, with the browser check names in $SAEN_FILES and SAEN_SHARDS
// THE WORKTREE is kept, one for each repo and epic: commands.worktreeSetup runs again only when its text, a lock file
// or a package.json changed. A lock file beside it names the live processes; a second run at once gets a worktree of
// its own, removed at its end. A killed run leaves nothing that stops the next one.
// SELECTION (selectReaders, also 112.22's gate list): the unit tests that read the changed files (affected-tests.mjs)
// and every changed test file; the checks commands.checksForChange names with the newest fitting change map; for a code
// file the map does not hold, the checks of the story's own routes. Markdown is the only data that is not code.
// Also run: the checks of the routes of every story of the same batch already merged before this one.
// NOTHING IS GREEN BY DEFAULT: what no check reads (and, with no map, FULL or SHARED, the browser part) is written as
// OWED (owed.mjs) and the run's summary record says `not-checked` with those files. The summary record (what
// `merge-readers summary`) is written last: a run that was killed leaves none, and `clear` reports it as missing.
// clear: exit 1 naming the story whose newest merge has a red summary, a not-checked one that no OWED line covers, or
// none and no run under way. Only merges from the epic's first merge-readers record on count. --accept passes one
// story, for this call only (with --keep-accepted: until that story has a newer red summary): the reason goes to the override log (require-lease.mjs) and to a merge-readers record
// (`merge-readers accept`, the reason in its `reason` key), and readers and clear list every accepted story with its reason.
//
// A red story is cleared by a fix: commit it on the integration branch and run readers again; while the newest summary
// at the story's merge is red and the branch has moved on, readers checks the story's change at the branch's tip.
// A changed browser check file (under e2e/, journeys/ or browser/) goes to the checks, never to commands.unitAll.
// The two labels above are refused through broker.mjs --record (check-records.mjs).
//
// Exit codes: readers: 0 every set passed, or only the browser part is owed with no map here (merge-no-map.mjs); 1 red, refused or not merged; 2 bad arguments; 3 not checked (owed).
//             clear: 0 clear; 1 a story blocks; 2 bad arguments.
//             clean: 0, also when the worktree is in use and so is kept; 2 bad arguments.
// The kept worktree's own functions are in merge-story.mjs. Exports: SYSTEM, selectReaders, findMerge, integrationRef, main.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync,
  writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { main as affectedTests } from './affected-tests.mjs'
import { parseAnswer } from './batch-check.mjs'
import { commandsAt } from './batch-records.mjs'
import { machineCpus } from './broker-caps.mjs'
import { reserveOf, snapshot } from './broker.mjs'
import { findMap } from './change-map.mjs'
import { append, headState, isTestFile, read, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { claim, drop, keptTree, moved, removeTree, setUp } from './merge-story.mjs'; import { noMapOwed, noMapStep } from './merge-no-map.mjs'
import { gitEnv, openRepo } from './opt-in.mjs'
import { appendOwed, OWED_ALL, readOwed, shardsOf } from './owed.mjs'
import { logOverride, SYSTEM as LOG_SYSTEM } from './require-lease.mjs'
import { openState, safeText } from './run-ledger.mjs'
import { checksForScreens, holdsRoute, parseScreens } from './screen-collision.mjs'
import { treeClean } from './work-state.mjs'

const NAME = 'merge-readers'
const SUMMARY = 'merge-readers summary'
const ACCEPTED = 'merge-readers accept' // its `reason` key holds --accept's reason
const USAGE = 'usage: node .saen/merge-check.mjs readers --epic <folder> --story <id> | clear --epic <folder> [[--story <id>] --accept "<reason>"] [--keep-accepted] [--next <id>] | clean --epic <folder>'
const EPIC = /^(\d{1,4})-([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/
const STORY = /^\d{1,4}\.\d{1,3}[a-z]?$/
const IDS = /(?<![\d.])\d{1,4}\.\d{1,3}[a-z]?(?![\w])/
const BROWSER_FILE = /(^|\/)(e2e|journeys|browser)\/.*\.[cm]?[jt]sx?$|\.spec\.[cm]?[jt]sx?$/
const BROWSER_DIR = /(^|\/)(e2e|journeys|browser)\//
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const ACCEPT = /^[^\p{C}\p{Zl}\p{Zp}]{10,300}$/u // --accept's reason
const MAX_MAP_FILE = 4 * 1024 * 1024
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)
const isMarkdown = (path) => /\.md$/i.test(path)
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

/** check-records.mjs's system (git, state folder, uid, wall clock, repo id) and the output. Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...RECORDS_SYSTEM,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

class Refusal extends Error {}

const run = (system, top) => (...args) => {
  const ran = system.git(top, args)
  return ran.status === 0 ? ran.stdout : null
}
const zList = (text) => (text ?? '').split('\0').filter(Boolean)

// ── the merge commit ─────────────────────────────────────────────────────────
export function integrationRef(git, epic) {
  const [, number, slug] = EPIC.exec(epic)
  const settings = attempt(() => JSON.parse(git('cat-file', 'blob', 'HEAD:.saen/process.json')), {})
  const pattern = typeof settings?.integrationBranch === 'string' ? settings.integrationBranch : 'feature/epic-{NN}-{slug}'
  const name = pattern.replace('{NN}', number).replace('{slug}', slug)
  if (git('rev-parse', '--verify', '--quiet', `refs/heads/${name}`) === null) throw new Refusal(`there is no branch ${name}`)
  return `refs/heads/${name}`
}

/** The newest merge of the story on the integration branch: { commit, base, how }, or null. */
export function findMerge(git, ref, id) {
  const tips = (git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/story', 'refs/remotes') ?? '')
    .split('\n').map((line) => line.split(' '))
    .filter(([name]) => name && new RegExp(`(^|/)story/${id.replace(/\./g, '\\.')}(-[^/]*)?$`).test(name))
    .map(([, sha]) => sha)
  const inTip = (sha) => tips.some((tip) => git('merge-base', '--is-ancestor', sha, tip) !== null)
  for (const line of (git('log', '--first-parent', '--merges', '--format=%H%x09%P%x09%s', ref) ?? '').split('\n')) {
    const [commit, parents, subject] = line.split('\t')
    if (!commit) continue
    const [first, second] = parents.split(' ')
    if (tips.includes(second) || (IDS.exec(subject)?.[0] === id && (tips.length === 0 || inTip(second)))) {
      return { commit, base: first, how: 'merge' }
    }
  }
  const chain = (git('rev-list', '--first-parent', ref) ?? '').split('\n')
  const tip = tips.find((one) => chain.includes(one))
  if (tip === undefined) return null
  const moves = (git('log', '-g', '--format=%H %gs', ref) ?? '').split('\n').map((line) => [line.split(' ')[0], line])
  const at = moves.findIndex(([sha, line]) => sha === tip && /Fast-forward/.test(line))
  if (at !== -1 && moves[at + 1]) return { commit: tip, base: moves[at + 1][0], how: 'fast-forward' }
  const own = (sha) => IDS.exec(git('log', '-1', '--format=%s', sha) ?? '')?.[0] === id
  if (!own(tip)) return null
  const base = chain.slice(chain.indexOf(tip)).find((sha) => sha && !own(sha))
  return base === undefined ? null : { commit: tip, base, how: 'fast-forward' }
}

/** The epic's stories: [{ id, batch, routes }]. */
function storiesOf(top, epic) {
  const dir = join(top, 'docs', 'epics', epic, 'stories')
  const out = []
  for (const file of attempt(() => readdirSync(dir).sort(), [])) {
    const id = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)(?:-.*)?\.md$/.exec(file)?.[1]
    if (!id) continue
    const lines = readFileSync(join(dir, file), 'utf8').split(/\r?\n/)
    const batch = /^\*\*Batch(?:es)?\*\*:\s*([0-9]+[a-z]?)\b/m.exec(lines.join('\n'))?.[1] ?? null
    out.push({ id, batch, routes: parseScreens(lines).routes })
  }
  return out
}

// ── the selection ────────────────────────────────────────────────────────────
/** Every browser check file of the repo at `top`. */
const checkFiles = (git, patterns) => zList(git('ls-files', '-z'))
  .filter((path) => BROWSER_FILE.test(path) || (isTestFile(path, patterns) && !/\.test\./.test(path)))

/** True when a file of the map folder names `path`. */
function held(dir, path) {
  const waiting = [dir]
  while (waiting.length > 0) {
    const at = waiting.pop()
    for (const name of readdirSync(at)) {
      const full = join(at, name)
      const stat = lstatSync(full)
      if (stat.isDirectory()) waiting.push(full)
      else if (stat.isFile() && stat.size <= MAX_MAP_FILE && holdsRoute(readFileSync(full, 'utf8'), path)) return true
    }
  }
  return false
}

/** The unit tests that read the change (affected-tests.mjs) and the files no test reaches. */
async function unitReaders(top, base) {
  let [out, err] = ['', '']
  const code = await affectedTests(['--base', base], { cwd: () => top, out: (t) => (out += t), err: (t) => (err += t) })
  const lines = out.split('\n').filter(Boolean)
  if (code === 2 || !/^affected-tests: \d+ tests for /.test(lines.at(-1) ?? '')) {
    throw new Error(`affected-tests.mjs failed: ${safeText(err).slice(0, 300)}`)
  }
  const unreached = new Set([...err.matchAll(/^affected-tests: no test reaches (.+)$/gm)].map((m) => m[1]))
  return { units: lines.slice(0, -1), unreached }
}

/** The names commands.checksForChange gives: { names, rest } (rest: why the browser part is not fully known, or null). */
function namedChecks({ top, base, commands, map, env }) {
  if (map.why !== undefined) return { names: [], rest: map.why }
  const ran = spawnSync('/bin/bash', ['-c', commands.checksForChange], { cwd: top,
    env: { ...env, SAEN_BASE: base, SAEN_MAP_DIR: map.dir }, maxBuffer: 16 * 1024 * 1024 })
  if (ran.status !== 0) return { names: [], rest: 'commands.checksForChange failed' }
  const { scope, names } = attempt(() => parseAnswer(ran.stdout), { scope: 'bad', names: [] })
  if (scope === 'names') return { names, rest: null }
  return { names, rest: scope === 'bad' ? 'commands.checksForChange printed an unreadable answer'
    : `commands.checksForChange says ${scope.toUpperCase()}` }
}

/**
 * What reads the change from `base` to `head` in the tree `top`, which must be checked out at `head`:
 * { units (test files), checks (browser check names), unread (changed code files that nothing reads), rest (null, or
 * why the browser part is not known) }. routes: the story's own screens.
 */
export async function selectReaders(top, base, head, routes, system = SYSTEM) {
  const own = { ...system, cwd: () => top }
  const git = run(own, top)
  const { ok, errors, settings, commands } = commandsAt(top, head, own)
  if (!ok) throw new Error(`the settings at ${head.slice(0, 12)} are in error: ${errors.join('; ')}`)
  const diff = git('diff', '--name-only', '--no-renames', '-z', base, head, '--')
  if (diff === null) throw new Error('git cannot list the changed files')
  const changed = zList(diff)
  const patterns = settings.checks.testFiles
  const tests = changed.filter((path) => isTestFile(path, patterns) && existsSync(join(top, path)))
  const specs = tests.filter((path) => BROWSER_DIR.test(path)) // browser checks: never handed to the unit command
  const code = changed.filter((path) => !isMarkdown(path) && !isTestFile(path, patterns))
  const { units: affected, unreached } = await unitReaders(top, base)
  const units = [...new Set([...affected, ...tests])].filter((path) => !BROWSER_DIR.test(path)).sort()

  const browser = commands.checksForChange !== null && commands.runChecks !== null
  let [checks, rest, unheld, routed, found] = [[], null, code, [], {}]
  if (browser && changed.some((path) => !isMarkdown(path))) {
    const map = (found = findMap({ top, base, head, maxCommits: settings.batchCheck.mapMaxCommits }, own))
    ;({ names: checks, rest } = namedChecks({ top, base, commands, map, env: gitEnv() }))
    if (map.dir !== undefined) unheld = code.filter((path) => !held(map.dir, path))
    if (unheld.length > 0) routed = checksForScreens(top, routes, checkFiles(git, patterns))
  }
  const read = new Set(units.length > 0 ? code.filter((path) => !unreached.has(path)) : [])
  const unread = code.filter((path) => !read.has(path) && (!browser || (rest !== null ? routed.length === 0
    : unheld.includes(path) && routed.length === 0)))
  if (!browser) unread.push(...specs)
  return { units, checks: [...new Set([...checks, ...routed, ...(browser ? specs : [])])].sort(), unread, rest, found }
}

// ── readers ──────────────────────────────────────────────────────────────────
/** A lease of `merge-readers` for this story, or its marker with a live process. */
function underWay(top, epic, id, system) {
  const lease = attempt(() => snapshot().leases.some((one) => one.what.startsWith(`merge-readers ${id} `)), false)
  const pid = attempt(() => Number(readFileSync(marker(system, epic, id), 'utf8')), 0)
  return lease || (pid > 0 && attempt(() => (process.kill(pid, 0), true), false))
}
const marker = (system, epic, id) => {
  const dir = join(openState(system).path, 'merge-check')
  mkdirSync(dir, { mode: 0o700, recursive: true })
  return join(dir, `${sha256(system.repo(system.cwd()).repo).slice(0, 12)}-${epic}-${id}.pid`)
}

/** One set through the broker: the exit code. */
function inBroker(ctx, label, script, files, extra) {
  const list = join(ctx.folder, `${label}.files`)
  const file = join(ctx.folder, `${label}.sh`)
  writeFileSync(list, files.map((one) => `${one}\n`).join(''), { mode: 0o600 })
  writeFileSync(file, `${script}\n`, { mode: 0o600 })
  const args = [fileURLToPath(new URL('./broker.mjs', import.meta.url)), 'run', '--record', 'merge-readers', '--story',
    ctx.id, '--epic', ctx.epic, '--cpu', `1-${ctx.share}`, '--what', `merge-readers ${ctx.id} ${label}`, '--',
    '/bin/bash', file]
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { cwd: ctx.tree, detached: true, stdio: 'inherit',
      env: { ...gitEnv(), ...extra, SAEN_FILES: list } })
    ctx.running.add(child)
    if (ctx.lock && child.pid) appendFileSync(ctx.lock, `-${child.pid}\n`) // its group outlives a killed run
    child.on('error', () => done(126)).on('exit', (exit) => (ctx.running.delete(child), done(exit ?? 1)))
  })
}

function summary(ctx, { exit, files, notChecked, system }) {
  const entry = (path) => {
    const blob = ctx.git('cat-file', 'blob', `${ctx.merge.commit}:${path}`)
    return { path, sha256: sha256(blob ?? '') }
  }
  append({ v: 1, time: new Date(system.wall()).toISOString(), kind: 'merge-readers', story: ctx.id, epic: ctx.epic,
    commit: ctx.merge.commit, clean: true, files: [...files].sort().map(entry), exit, signal: null, ranS: 0, lease: null,
    what: SUMMARY, argv: sha256(SUMMARY), ...(notChecked ? { result: 'not-checked' } : {}) }, system)
}

/** One line for each story of the epic that --accept ever passed, with its reason. */
function listAccepted(system, records) {
  for (const one of records.filter((r) => r.what === ACCEPTED)) {
    system.out(`${NAME}: accepted: ${one.story} at ${one.commit.slice(0, 12)}: ${safeText(one.reason)}\n`)
  }
}

/** The checks of the routes of the stories of this batch merged before this one. */
function earlier(ctx, ref, stories, patterns) {
  const me = stories.find((one) => one.id === ctx.id)
  if (me === undefined || me.batch === null) return []
  const routes = stories.filter((one) => one.id !== ctx.id && one.batch === me.batch).filter((one) => {
    const merge = findMerge(ctx.git, ref, one.id)
    return merge !== null && merge.commit !== ctx.merge.commit &&
      ctx.git('merge-base', '--is-ancestor', merge.commit, ctx.merge.commit) !== null
  }).flatMap((one) => one.routes)
  return routes.length === 0 ? [] : checksForScreens(ctx.tree, routes, checkFiles(run(ctx.system, ctx.tree), patterns))
}

async function readers(ctx, ref, stories) {
  const { system, id, merge, tree } = ctx
  const say = (text) => system.out(`${NAME}: ${id}: ${safeText(text)}\n`)
  if (merge.how === 'fast-forward') say(`fast-forward: the change is ${merge.base.slice(0, 12)}..${merge.commit.slice(0, 12)}`)
  if (merge.how === 'fix') say(`red at its merge ${merge.merged.slice(0, 12)}: checked again at the tip ${merge.commit.slice(0, 12)}`)
  const { settings, commands } = commandsAt(tree, merge.commit, { ...system, cwd: () => tree })
  if (!setUp(ctx, say)) throw new Refusal('commands.worktreeSetup failed in the merge worktree')
  const mine = stories.find((one) => one.id === id)?.routes ?? []
  const picked = await selectReaders(tree, merge.base, merge.commit, mine, system)
  const changed = zList(ctx.git('diff', '--name-only', '--no-renames', '-z', merge.base, merge.commit, '--'))
  const code = changed.filter((path) => !isMarkdown(path))
  const browser = commands.checksForChange !== null && commands.runChecks !== null
  const before = browser && code.length > 0 ? earlier(ctx, ref, stories, settings.checks.testFiles) : []
  const extra = before.filter((one) => !picked.checks.includes(one))
  const checks = browser ? [...picked.checks, ...extra] : []
  const { units, rest } = picked
  const unread = [...picked.unread]
  if (commands.unitAll === null && units.length > 0) {
    say('commands.unitAll is not set, so the unit tests do not run here')
    unread.push(...units.filter((path) => !unread.includes(path)))
  }
  const shards = shardsOf(settings, ctx.share).shards
  say(`${units.length} unit files, ${checks.length} checks (${extra.length} for earlier stories), ${shards} workers`)
  if (changed.length > 0 && code.length === 0) say('only Markdown changed, so no browser check runs')
  listAccepted(system, read({ kind: 'merge-readers', epic: ctx.epic }, system))

  const sets = []
  // a command that cannot take the file list would run every unit test once a story: the batch check does that once
  const later = commands.unitAll !== null && !/\bSAEN_FILES\b/.test(commands.unitAll)
  if (later && units.length > 0) say('units: at the batch check')
  else if (units.length > 0 && commands.unitAll !== null) sets.push(inBroker(ctx, 'units', commands.unitAll, units, {}))
  if (checks.length > 0) sets.push(inBroker(ctx, 'checks', commands.runChecks, checks, { SAEN_SHARDS: String(shards) }))
  const exits = await Promise.all(sets)
  if (ctx.stopped) throw new Refusal(`stopped by ${ctx.stopped}; no summary is written, run again`)
  const red = exits.some((exit) => exit !== 0)
  const none = noMapStep(ctx, { ...picked.found, red, unread, rest, code }, system); if (none !== null) return none // 1.9.8
  const owes = [...unread, ...(browser && rest !== null ? [OWED_ALL] : [])]
  if (owes.length > 0) {
    attempt(() => appendOwed({ epic: ctx.epic, commit: merge.commit, checks: owes,
      reason: rest ?? `no unit test, check or route check reads them (merge of ${id})` }, system)) ??
      say('the OWED line could not be written, so clear will refuse')
  }
  unread.forEach((path) => say(`not checked (owed): ${path}`))
  if (rest !== null) say(`not checked (owed): every browser check not run here (${rest})`)
  const notChecked = !red && owes.length > 0
  const files = notChecked ? (unread.length > 0 ? unread : code) : [] // only the browser part: the changed files
  summary(ctx, { exit: red || notChecked ? 1 : 0, files, notChecked: notChecked && files.length > 0, system })
  if (red) {
    const after = stories.map((one) => one.id).filter((other) => {
      const m = other === id ? null : findMerge(ctx.git, ref, other)
      return m !== null && m.commit !== merge.commit && ctx.git('merge-base', '--is-ancestor', merge.commit, m.commit) !== null
    })
    system.err(`${NAME}: ${id}: red${after.length > 0 ? `; check again after the fix: ${after.join(', ')}` : ''}\n`)
    return 1
  }
  if (notChecked) return system.err(`${NAME}: ${id}: not checked, never green\n`), 3
  say('passed')
  return 0
}

async function withTree(ctx, work) {
  ctx.folder = mkdtempSync(join(tmpdir(), 'saen-merge-'))
  const kept = keptTree(ctx.system, ctx.system.cwd(), ctx.epic)
  const held = claim(kept.lock)
  const tree = held ? kept.tree : join(kept.dir, `${ctx.id}-${process.pid}`)
  ;[ctx.lock, ctx.stamp] = held ? [kept.lock, kept.stamp] : [null, null]
  const mark = marker(ctx.system, ctx.epic, ctx.id)
  const off = SIGNALS.map((name) => {
    const handler = () => {
      ctx.stopped = name
      for (const child of ctx.running) attempt(() => process.kill(-child.pid, name))
    }
    process.on(name, handler)
    return () => process.off(name, handler)
  })
  try {
    writeFileSync(mark, `${process.pid}\n`, { mode: 0o600 })
    if (!(held && moved(ctx.system, tree, ctx.merge.commit))) {
      if (held) rmSync(kept.stamp, { force: true })
      drop(ctx.git, tree)
      // --force: a killed run can leave the path registered
      if (ctx.git('worktree', 'add', '--force', '--detach', '--quiet', tree, ctx.merge.commit) === null) {
        throw new Refusal('the merge worktree could not be made')
      }
    }
    ctx.tree = realpathSync(tree)
    return await work()
  } finally {
    if (held) rmSync(kept.lock, { force: true })
    else drop(ctx.git, tree)
    rmSync(ctx.folder, { recursive: true, force: true })
    rmSync(mark, { force: true })
    off.forEach((stop) => stop())
  }
}

// ── clear ────────────────────────────────────────────────────────────────────
async function clear(system, top, epic, accept, only, keep, next) {
  const git = run(system, top)
  const ref = integrationRef(git, epic)
  const files = (base, head) => zList(git('diff', '--name-only', '--no-renames', '-z', base, head, '--'))
  const story = next && (git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/heads/story') ?? '').split('\n')
    .find((line) => new RegExp(` refs/heads/story/${next.replace(/\./g, '\\.')}(-[^/]*)?$`).test(line))?.split(' ')[0]
  const from = story && git('merge-base', ref, story)?.trim(), done = next && (!story || from === story) && findMerge(git, ref, next)
  if (next && !from && !done) throw new Refusal(`no story branch for ${next}; run without --next: node .saen/merge-check.mjs clear --epic ${epic}`)
  const theirs = next ? new Set(done ? files(done.base, done.commit) : files(from, story)) : null // DW-4: merged (fix/ too): its merge's files
  const block = (id, reason, merge) => (theirs?.size > 0 && !files(merge.base, merge.commit).some((path) => theirs.has(path))
    ? system.out(`${NAME}: clear: ${id} (${reason}) shares no file with ${next}: it does not block this merge\n`) : bad.push([id, reason, merge.commit]))
  const records = read({ kind: 'merge-readers', epic }, system)
  if (records.length === 0) return system.out(`${NAME}: clear: no merge-readers record yet\n`), 0
  const first = records[0].commit, owed = readOwed({ epic }, system), bad = []
  for (const { id } of storiesOf(top, epic)) {
    const merge = findMerge(git, ref, id)
    if (merge === null || git('merge-base', '--is-ancestor', first, merge.commit) === null) continue
    const on = (older, newer) => git('merge-base', '--is-ancestor', older, newer) !== null
    // the run at the merge, or a fix's run at a later commit of the branch
    const since = (one) => one.commit === merge.commit || (on(merge.commit, one.commit) && on(one.commit, ref))
    const last = records.findLast((one) => one.story === id && one.what === SUMMARY && since(one))
    if (last === undefined) {
      if (underWay(top, epic, id, system)) system.out(`running: ${id}\n`)
      else block(id, 'no merge-readers record for its merge: run merge-check.mjs readers', merge)
    } else if (last.result === 'not-checked' || noMapOwed(last)) {
      const covered = last.files.every((file) => owed.some((one) => one.commit === merge.commit &&
        (one.checks.includes(file.path) || one.checks.includes(OWED_ALL))))
      if (!covered) block(id, 'not checked, and no OWED line covers it', merge)
    } else if (last.exit !== 0) {
      // an accept written after this summary; a newer red summary comes after the accept, so it blocks again
      const passed = keep && records.slice(records.indexOf(last) + 1)
        .some((one) => one.story === id && one.what === ACCEPTED && one.commit === merge.commit)
      if (!passed) block(id, 'its readers are red', merge)
    }
  }
  const at = bad.findIndex(([id]) => only === undefined || id === only)
  if (accept !== undefined && at !== -1) {
    const [id, reason, commit] = bad[at]
    const logged = await logOverride(`merge-check clear ${epic} ${id} (${reason})`, accept,
      { ...LOG_SYSTEM, cwd: () => top })
    if (!logged) return system.err(`${NAME}: clear: the override could not be logged\n`), 1
    const entry = { v: 1, time: new Date(system.wall()).toISOString(), kind: 'merge-readers', story: id, epic, commit,
      clean: true, files: [], exit: 1, signal: null, ranS: 0, lease: null, what: ACCEPTED, argv: sha256(ACCEPTED),
      reason: accept }
    append(entry, system)
    records.push(entry)
    system.out(`${NAME}: clear: ${id} passed by --accept (logged)\n`)
    bad.splice(at, 1)
  }
  listAccepted(system, records)
  for (const [id, reason] of bad) system.err(`${NAME}: clear: ${id}: ${reason}\n`)
  if (bad.length === 0) system.out(`${NAME}: clear: the next merge may go ahead\n`)
  return bad.length === 0 ? 0 : 1
}

// ── the command line ─────────────────────────────────────────────────────────
function parse([command, ...given]) {
  const rest = given.filter((one) => one !== '--keep-accepted')
  const keep = rest.length < given.length
  if (keep && command !== 'clear') return null
  const opts = {}
  for (let at = 0; at < rest.length; at += 2) {
    const key = ['--epic', '--story', '--accept', '--next'].includes(rest[at]) ? rest[at].slice(2) : null
    if (key === null || rest[at + 1] === undefined || Object.hasOwn(opts, key)) return null
    opts[key] = rest[at + 1]
  }
  if (!EPIC.test(opts.epic ?? '') || (opts.next !== undefined && (command !== 'clear' || !STORY.test(opts.next)))) return null
  if (command === 'readers') return STORY.test(opts.story ?? '') && opts.accept === undefined ? { command, ...opts } : null
  if (command === 'clean') return opts.story === undefined && opts.accept === undefined ? { command, ...opts } : null
  const good = opts.accept === undefined || ACCEPT.test(opts.accept)
  const named = opts.story === undefined || (STORY.test(opts.story) && opts.accept !== undefined)
  return command === 'clear' && named && good ? { command, ...opts, keep } : null
}

export async function main(args, given = SYSTEM) {
  const asked = parse(args)
  if (asked === null) return given.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`), 2
  try {
    const opened = openRepo(given.cwd())
    if (!opened.ok) throw new Refusal(opened.error)
    const { top } = opened
    const system = { ...given, cwd: () => top }
    if (asked.command === 'clean') {
      const removed = removeTree(top, asked.epic, system)
      return system.out(`${NAME}: clean: ${removed ? 'the kept worktree is gone' : 'a run is using it: kept'}\n`), 0
    }
    if (asked.command === 'clear') return await clear(system, top, asked.epic, asked.accept, asked.story, asked.keep, asked.next)
    if (treeClean(top, system) !== true || headState(top, system) === null) {
      throw new Refusal('the work tree is not clean; finish it, then run again')
    }
    const git = run(system, top)
    const ref = integrationRef(git, asked.epic)
    const merged = findMerge(git, ref, asked.story)
    if (merged === null) throw new Refusal(`${asked.story} is not merged into the integration branch`)
    const tip = git('rev-parse', ref)?.trim()
    const last = read({ kind: 'merge-readers', epic: asked.epic, story: asked.story }, system)
      .findLast((one) => one.what === SUMMARY && one.commit === merged.commit)
    const fix = Boolean(tip) && tip !== merged.commit && last !== undefined && last.exit !== 0 && last.result !== 'not-checked'
    const merge = fix ? { commit: tip, base: merged.base, how: 'fix', merged: merged.commit } : merged
    const settings = commandsAt(top, merge.commit, system).settings
    const share = Math.max(1, Math.floor((machineCpus() - reserveOf(settings).reserveCpu) / 2))
    const ctx = { system, git, epic: asked.epic, id: asked.story, merge, share, running: new Set(), stopped: null }
    return await withTree(ctx, () => readers(ctx, ref, storiesOf(top, asked.epic)))
  } catch (error) {
    given.err(`${NAME}: ${error instanceof Refusal ? 'refused' : 'an error'}: ${why(error)}\n`)
    return 1
  }
}

if (process.argv[1] && attempt(() => realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)), false)) {
  main(process.argv.slice(2)).then((code) => (process.exitCode = code)) // not awaited: merge-story.mjs and merge-no-map.mjs import() this file
}
