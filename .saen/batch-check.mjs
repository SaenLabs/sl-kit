#!/usr/bin/env node
// batch-check.mjs: the one check after a batch is merged: every unit test and the browser checks of the changed
// screens, side by side, with one record (batch-records.mjs) that the gates read.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts git, broker.mjs, and /bin/bash with the repo's own
// commands (never with any other text): a check name, folder or commit reaches a command only as an environment
// variable or inside the file that one names.
//
//   node .saen/batch-check.mjs --epic <folder> [--base <commit>] [--parts <part>,<part>]
//   --epic <folder>   the epic of the batch, docs/epics/<folder>
//   --base <commit>   where the batch starts: an ancestor of HEAD. Without it, the newest commit before HEAD whose
//                     batch check of this epic is green, else the merge base with the default branch
//   --parts <list>    only these of units, units-shared and screens, each once; only they get a line. One that the
//                     settings do not set is left out, with a line that says so. Before a full run and before a re-run:
//                     --parts units,units-shared
//
// Exit codes: 0 every part is green; 1 a part is red, or the check was refused; 2 bad arguments, or not started from
// its file; 3 the settings at HEAD are in error.
//
// THE PARTS, each set by its commands (read at HEAD). They start together, each in a lease of its own (`broker.mjs
// run`, at most an equal share of the CPUs); one that is red or waits never stops another:
//   units         commands.unitAll. Not set: nothing runs, one line says that the 1.8.4 light check still applies
//   units-shared  commands.unitShared, with --needs stack
//   screens       commands.checksForChange, then commands.runChecks (and commands.keyChecks), with SAEN_SHARDS
// WHICH SCREENS. commands.checksForChange gets SAEN_BASE (the base's full id) and SAEN_MAP_DIR (change-map.mjs), and
// prints check names, one a line, and may print SHARED or FULL on a line (white space and letter case aside).
// commands.runChecks gets the names in the file $SAEN_FILES, one a line. With SHARED or FULL, no map or an old one, or
// an empty answer (code changed, or only tests and documents), the full chain never runs here: owed.mjs says what runs
// and records the rest as OWED to the full run at the PR; named checks for a change of code run keyChecks too (R3).
// A name with a leading dash or a control character is refused.
// SHARED HELPERS: it gets SAEN_READERS too; FULL when the map cannot tell or no `READERS: used` (batch-report.mjs).
// NODE AND PLAN (owed.mjs). Before any part starts, a Node outside .nvmrc or engines.node refuses; then one line plans;
// a `warning: split this` line for each file the newest full run named (file-times.mjs splitWarnings), never a stop.
//
// SKIPPED TESTS. Each part's command gets a SAEN_REPORT_DIR of its own, and a part that passed asks commands.skipList
// for the tests it skipped (skipped-tests.mjs, as a light check does): one that the epic's skips-allowed.json does not
// allow makes the part red, with exit 1 in its line. Not set: one line says that skipped tests are not checked.
//
// GREEN. A part passes when its command exits 0 and printed something (a test run that prints nothing is not known to
// have run a test), on a clean tree whose HEAD did not move. A tree that is not clean at the start: nothing runs and
// each part gets a red line with clean false. SIGINT, SIGTERM and SIGHUP stop every part (SIGKILL after 10 s) and
// write red lines only. The last lines name each red part and its log, in a private temp folder that a red run keeps.
// The end (totals, skipped and unread; a green run's logs are kept; owed screens are named; on red the list of every
// failure, the parts that stopped early and fix-plan.json; the same complete check after the fixes): batch-report.mjs.
//
// WHAT THIS DOES NOT COVER. It trusts the repo's commands: a commands.checksForChange that misses a check lets it go
// unrun until the full run. Parts share one work tree: a command that leaves files in it makes the others not clean.
// Importing this file runs nothing. It exports SYSTEM, main and parseAnswer, for its tests.
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, writeFileSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { constants as osConstants, tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { machineCpus } from './broker-caps.mjs'
import { failuresEnd, lessOf, parseAnswer, readersFor, readLog, report, sameCheck } from './batch-report.mjs'
import { grantOf, reserveOf } from './broker.mjs'
import { appendPart, batchState, commandHash, commandsAt, PARTS, partsOf, readBatches,
  SYSTEM as RECORDS_SYSTEM } from './batch-records.mjs'
import { findMap, isDocument } from './change-map.mjs'; import { noMapCount } from './merge-no-map.mjs' // 1.9.8
import { splitWarnings } from './file-times.mjs'
import { headState, isTestFile } from './check-records.mjs'
import { gitEnv, isCommitName, openRepo } from './opt-in.mjs'
import { EPIC, epicOf } from './rerun-records.mjs'
import { safeText } from './run-ledger.mjs'
import { appendOwed, batchPlan, nodeCheck, nodeHint, screensPlan, shardsOf } from './owed.mjs'
import { closeSkips, skipCheck } from './skipped-tests.mjs'
import { workState } from './work-state.mjs'

const NAME = 'batch-check'
const USAGE = 'usage: node .saen/batch-check.mjs --epic <folder> [--base <commit>] [--parts units,units-shared]'
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const PASSED_IN = ['SAEN_BASE', 'SAEN_FILES', 'SAEN_MAP_DIR', 'SAEN_LEASE', 'SAEN_READERS', 'SAEN_REPORT_DIR', 'SAEN_SHARDS']
const DEFAULT_REFS = ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master',
  'refs/heads/main', 'refs/heads/master']
const [MAX_ANSWER, READ_LOG] = [16 * 1024 * 1024, 1024 * 1024]
/**
 * What each lease runs: $1 a status file, $2 a file with a command, $3 a file with a second one (empty: none). Both run
 * unless a signal came; the first exit code that is not 0 counts. The status file says that the command started (its PID
 * leads the group), when, and how it ended. This script and the commands are files in the private folder, never
 * arguments: what starts a lease's command may change a `$` in its arguments (systemd-run does), and `$$` is then
 * this bash's own PID in every bash, 3.2 too (which has no BASHPID).
 */
const RUN = [
  "stop=0; trap 'stop=1' INT TERM HUP",
  'printf \'start %s %s\\n\' "$$" "$(date +%s)" > "$1" || exit 1',
  'first=$(cat "$2") && second=$(cat "$3") || exit 1',
  '/bin/bash -c "$first"; code=$?',
  'if [ "$stop" = 0 ] && [ -n "$second" ]; then',
  '  unset SAEN_FILES; /bin/bash -c "$second"; more=$?',
  '  if [ "$code" = 0 ]; then code=$more; fi',
  'fi',
  'if [ "$stop" = 1 ] && [ "$code" = 0 ]; then code=130; fi',
  'printf \'end %s %s\\n\' "$code" "$(date +%s)" >> "$1"',
  'exit "$code"',
].join('\n')

class Refusal extends Error { constructor(exit, message) { super(message); this.exit = exit } }
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 500)
const [short, minutes] = [(commit) => commit.slice(0, 12), (ms) => `${(ms / 60_000).toFixed(1)} min`]

/** batch-records.mjs's system and what this script needs besides. Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...RECORDS_SYSTEM,
  env: () => gitEnv(),
  tmp: () => tmpdir(),
  broker: () => fileURLToPath(new URL('./broker.mjs', import.meta.url)),
  /** The most CPUs one of `parts` parts may take. */
  share: (settings, parts) => Math.max(1, Math.floor((machineCpus() - reserveOf(settings).reserveCpu) / parts)),
  inLease: (id) => grantOf(id) !== null,
  /** A child that leads its own group, so that a Ctrl-C reaches it once, from here. */
  spawn: (program, args, options) => spawn(program, args, { ...options, shell: false, detached: true }),
  kill: (pid, name) => process.kill(pid, name),
  killAfterMs: 10_000,
  onSignals: (handler) => {
    for (const name of SIGNALS) process.on(name, handler)
    return () => SIGNALS.forEach((name) => process.off(name, handler))
  },
})

// ── the arguments and the facts ──────────────────────────────────────────────
/** { epic, base, parts (a list, or undefined) }, or null when they are badly shaped. */
function parse(args) {
  const found = {}
  for (let at = 0; at < args.length; at += 2) {
    const key = ['--epic', '--base', '--parts'].includes(args[at]) ? args[at].slice(2) : null
    if (key === null || args[at + 1] === undefined || Object.hasOwn(found, key)) return null
    found[key] = args[at + 1]
  }
  if (found.parts !== undefined) {
    found.parts = found.parts.split(',')
    const { parts } = found
    if (new Set(parts).size !== parts.length || !parts.every((part) => PARTS.includes(part))) return null
  }
  return EPIC.test(found.epic ?? '') && (found.base === undefined || isCommitName(found.base)) ? found : null
}

/** The batch's base: { commit, how }; throws a Refusal. */
function baseOf(asked, { top, head, parts }, system) {
  const git = (...args) => system.git(top, args)
  const inHistory = (commit) => commit !== head && git('merge-base', '--is-ancestor', commit, head).status === 0
  const commitOf = (name) => {
    const ran = git('rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`)
    return ran.status === 0 && COMMIT.test(ran.stdout.trim()) ? ran.stdout.trim() : null
  }
  if (asked.base !== undefined) {
    const commit = commitOf(asked.base)
    if (commit === null) throw new Refusal(1, '--base does not name a commit in this repo')
    if (!inHistory(commit)) throw new Refusal(1, '--base must be an ancestor of HEAD, and not HEAD itself')
    return { commit, how: 'given' }
  }
  let lines
  try {
    lines = readBatches({ epic: asked.epic }, system)
  } catch (error) {
    throw new Refusal(1, `the batch records cannot be read: ${why(error)}`)
  }
  for (const commit of new Set(lines.map((line) => line.commit).reverse())) {
    if (!batchState(lines, commit, parts).green || !inHistory(commit)) continue
    return { commit, how: 'the last green batch check' }
  }
  const main = DEFAULT_REFS.map(commitOf).find((one) => one !== null)
  const merged = main === undefined ? '' : git('merge-base', main, head).stdout.trim()
  if (COMMIT.test(merged) && merged !== head) return { commit: merged, how: 'the merge base with the default branch' }
  throw new Refusal(1, 'no commit to compare with was found; name where the batch starts with --base <commit>')
}

// ── which browser checks ─────────────────────────────────────────────────────
export { parseAnswer } // batch-report.mjs's, for the tests

/** What the screens part runs (owed.mjs screensPlan); throws when the repo's command fails. */
async function choose(ctx) {
  const { top, base, head, settings, commands, system } = ctx
  const plan = (rest, names = [], code = false) => screensPlan({ rest, names, keyChecks: commands.keyChecks, code })
  const map = findMap({ top, base, head, maxCommits: settings.batchCheck.mapMaxCommits }, system)
  if (map.why !== undefined) return plan(map.why)
  const { file, blind } = await readersFor(ctx)
  const answer = parseAnswer(await answerOf(ctx, { SAEN_BASE: base, SAEN_MAP_DIR: map.dir, SAEN_READERS: file }))
  const { scope, names } = answer; if (scope === 'names' && names.length > 0 && blind(answer) !== null) return plan(blind(answer), names)
  if (scope === 'full') return plan('commands.checksForChange says FULL', names)
  const empty = scope === 'names' && names.length === 0
  const diff = scope === 'names' ? system.git(top, ['diff', '--name-only', '--no-renames', '-z', base, head, '--']) : null
  const isCode = (path) => !isDocument(path) && !isTestFile(path, settings.checks.testFiles)
  const code = diff?.status !== 0 || diff.stdout.split('\0').filter(Boolean).some(isCode) // R3: keyChecks for code
  if (empty && diff.status !== 0) return plan('the changed files cannot be read')
  if (empty && code) return plan('no check was named for changed code')
  if (scope === 'names' && !empty) return plan(null, names, code)
  return plan(empty ? 'only tests and documents changed' : 'the change touches something every screen uses', names)
}

/** Runs commands.checksForChange: its output as bytes. */
function answerOf(ctx, extra) {
  return new Promise((done, fail) => {
    const options = { cwd: ctx.top, env: { ...ctx.env, ...extra }, stdio: ['ignore', 'pipe', ctx.logs.screens.fd] }
    const child = ctx.system.spawn('/bin/bash', ['-c', ctx.commands.checksForChange], options)
    const [chunks, stop] = [[], (name) => attempt(() => ctx.system.kill(-child.pid, name))]
    let size = 0
    const over = () => ctx.running.delete(stop)
    ctx.running.add(stop)
    child.stdout.on('data', (chunk) => {
      size += chunk.length
      if (size <= MAX_ANSWER) chunks.push(chunk)
      else stop('SIGKILL')
    })
    child.on('error', () => (over(), fail(new Error('commands.checksForChange could not be started'))))
    child.on('close', (code, signal) => {
      over()
      if (size > MAX_ANSWER) fail(new Error('commands.checksForChange printed more than 16 MiB'))
      else if (code !== 0) fail(new Error(`commands.checksForChange failed (${signal ?? `exit ${code}`})`))
      else done(Buffer.concat(chunks))
    })
  })
}

// ── one part ─────────────────────────────────────────────────────────────────
/** What the status file of RUN says: { pid, startS, exit, endS }, each undefined when not there yet. */
function statusOf(file) {
  const text = attempt(() => readFileSync(file, 'utf8'), '')
  const [, pid, startS] = /^start (\d+) (\d+)$/m.exec(text) ?? []
  const [, exit, endS] = /^end (\d+) (\d+)$/m.exec(text) ?? []
  const number = (value) => (value === undefined ? undefined : Number(value))
  return { pid: number(pid), startS: number(startS), exit: number(exit), endS: number(endS) }
}

const WAITS = /^broker: .+ waits \d+ min: / // broker-status.mjs waitLine
/** The lines at the start of a log. */
function linesIn(file) {
  const fd = openSync(file, 'r')
  try {
    const bytes = Buffer.alloc(READ_LOG)
    return bytes.toString('utf8', 0, readSync(fd, bytes, 0, READ_LOG, 0)).split('\n')
  } finally {
    closeSync(fd)
  }
}
/** True when the log holds a line that is not the broker's own. */
const printed = (file) => linesIn(file).some((line) => line.trim() !== '' &&
  !/^(?:broker: |Running (?:as unit|scope))/.test(line))

/** Until the part's command starts, says each wait line the broker writes to its log (who holds it, how long). Returns
 * the function that ends it. */
function tellWaits(ctx, part, status) {
  let told = 0
  const look = () => {
    const waits = attempt(() => linesIn(ctx.logs[part].path), []).filter((line) => WAITS.test(line))
    for (const line of waits.slice(told)) ctx.say(`${part}: ${line.slice('broker: '.length)}`)
    told = waits.length
    if (statusOf(status).startS !== undefined) clearInterval(timer)
  }
  const timer = setInterval(look, 500)
  return () => clearInterval(timer)
}

/** Runs `first` (then `second`) in a lease of its own: { exit, signal, ranS, note }. */
function inLease(ctx, part, [first, second = ''], extra) {
  const { system } = ctx
  const status = join(ctx.folder, `${part}.status`)
  const files = Object.entries({ run: RUN, first, second }).map(([name, text]) => {
    const path = join(ctx.folder, `${part}.${name}`)
    writeFileSync(path, text, { flag: 'wx', mode: 0o600 })
    return path
  })
  const needs = part === 'units-shared' ? ['--needs', 'stack'] : []
  const args = [system.broker(), 'run', '--cpu', `1-${ctx.share}`, '--what', `batch ${part}`, ...needs, '--',
    '/bin/bash', files[0], status, files[1], files[2]]
  return new Promise((done) => {
    const stdio = ['ignore', ctx.logs[part].fd, ctx.logs[part].fd]
    const child = system.spawn(process.execPath, args, { cwd: ctx.top, env: { ...ctx.env, ...extra }, stdio })
    // the broker passes a signal on to the command's group; SIGKILL goes to that group itself, which the broker reaps
    const stop = (name) => attempt(() => {
      const { pid, exit } = name === 'SIGKILL' ? statusOf(status) : {}
      system.kill(pid !== undefined && pid > 1 && exit === undefined ? -pid : child.pid, name)
    })
    ctx.running.add(stop)
    const told = tellWaits(ctx, part, status)
    const ended = (code, signal) => {
      told()
      ctx.running.delete(stop)
      const ran = statusOf(status)
      const until = ran.endS ?? Math.floor(Date.now() / 1000)
      const ranS = ran.startS === undefined ? 0 : Math.max(0, until - ran.startS)
      let exit = Number.isInteger(code) && code !== 0 ? code : (ran.exit ?? 1)
      let note = ran.startS === undefined ? 'its command is not known to have started' : null
      if (note === null && ran.exit === undefined) note = 'its command did not say how it ended'
      if (exit === 0 && note === null && !printed(ctx.logs[part].path)) {
        ;[exit, note] = [1, 'its command exited 0 and printed nothing, so no test is known to have run']
      }
      const number = (ran.exit ?? exit) - 128
      const named = Object.entries(osConstants.signals).find(([, value]) => value === number)?.[0]
      done({ exit, signal: signal ?? named ?? null, ranS, note })
    }
    child.on('error', () => ended(126, null)).on('exit', ended)
  })
}

/** Runs one part and writes its line: { part, ok, why, skips (the lines of a refused skip check), tookMs, ranS }. */
async function runPart(ctx, part) {
  const { system, commands, say } = ctx
  const since = system.wall()
  let [choice, ran, owed] = [{ scope: 'full', names: [] }, null, 0]
  // a light check's skip check, with a report folder of this part's own
  const skips = skipCheck({ top: ctx.top, commit: ctx.head, epic: ctx.epic, of: 'light-check', env: ctx.env })
  try {
    if (part === 'screens') {
      choice = { scope: 'names', names: [] } // what a choice that failed is recorded as: nothing ran
      choice = await choose(ctx)
      choice.said.forEach((line) => say(`screens: ${line}`))
      if (choice.owed !== null) owed = (appendOwed({ epic: ctx.epic, commit: ctx.head, ...choice.owed }, system), 1)
    }
    const [list, { unitAll, unitShared, runChecks, keyChecks }] = [join(ctx.folder, 'checks.txt'), commands]
    const texts = part === 'units' ? [unitAll] : part === 'units-shared' ? [unitShared]
      : [...(choice.names.length > 0 ? [runChecks] : []), ...(choice.key ? [keyChecks] : [])] // none: nothing to run
    if (ctx.stopped === null && texts.length === 0) ran = { exit: 0, signal: null, ranS: 0, note: null, none: true }
    else if (ctx.stopped === null) {
      if (part === 'screens') writeFileSync(list, choice.names.map((one) => `${one}\n`).join(''), { flag: 'wx', mode: 0o600 })
      const files = part !== 'screens' ? {}
        : { SAEN_SHARDS: String(ctx.shards.shards), ...(texts[0] === runChecks ? { SAEN_FILES: list } : {}) }
      ran = await inLease(ctx, part, texts, { ...skips.env(), ...files })
    }
  } catch (error) {
    ran = { exit: 1, signal: null, ranS: 0, note: why(error) }
    attempt(() => writeSync(ctx.logs[part].fd, `${NAME}: ${ran.note}\n`))
  }
  if (ctx.stopped !== null) { // whatever its command made of the signal
    const code = 128 + (osConstants.signals[ctx.stopped] ?? 0)
    ran = { ranS: 0, note: null, ...ran, exit: ran === null || ran.exit === 0 ? code : ran.exit, signal: ctx.stopped }
  }
  const verdict = ran.none ? { state: 'not-checked' } : skips.finish(ran.exit) // skipList only after exit 0
  const refused = verdict.state === 'refused'
  if (refused) ran = { ...ran, note: `skipped tests: ${verdict.why}` }
  const now = attempt(() => headState(ctx.top, system, ctx.start))
  const clean = now !== null && now.clean && now.commit === ctx.head
  const checks = part === 'screens' && choice.scope !== 'full' ? choice.names.length : null
  // the line is never greener than what is said here: a reason for red that no other key holds is an exit that is not 0
  if (ran.note !== null && ran.exit === 0) ran = { ...ran, exit: 1 }
  const { hash, problem } = record(ctx, part, { ...ran, clean, checks, scope: choice.scope, owed })
  const lines = ran.none ? [] : closeSkips(verdict, { of: 'light-check', record: hash, commit: ctx.head }, system)
    .filter((line) => !line.endsWith('but was not skipped')) // the allow list is for all parts: another may skip it
  if (ran.exit === 0 && verdict.state === 'not-checked' && !ran.none) ctx.notChecked = lines[0] // said once, at the end
  else if (ran.exit === 0) lines.forEach((line) => say(`${part}: ${line}`))
  const red = ran.signal !== null ? `stopped by ${ran.signal}` : ran.exit !== 0 ? `exit ${ran.exit}` : null
  const tookMs = system.wall() - since
  const hint = ran.signal === null && ran.note === null ? nodeHint(ran.exit, tookMs, readLog(ctx.logs[part].path) ?? '') : null
  const reasons = [red, ran.note, clean ? null : 'the tree is not clean or HEAD moved', problem, hint].filter(Boolean)
  say(`${part}: ${reasons.length === 0 ? lessOf(choice) ?? 'passed' :`red (${reasons.join('; ')})`} after ${minutes(tookMs)}`)
  return { part, ok: reasons.length === 0, why: reasons.join('; '), skips: refused ? lines : [], tookMs, ranS: ran.ranS, none: ran.none, skipState: verdict.state, less: lessOf(choice) }
}

/** Writes a part's line: { hash (of the stored line, or null), problem (why it was not written, or null) }. */
function record(ctx, part, { clean, exit, signal, ranS, checks, scope, owed = 0 }) {
  try {
    const hash = appendPart({
      v: 1, time: new Date(ctx.system.wall()).toISOString(), epic: ctx.epic, commit: ctx.head, base: ctx.base, part,
      clean, exit, signal, ranS, command: commandHash(part, ctx.commands), checks, scope,
      ...(part === 'screens' ? { owed } : {}),
    }, ctx.system)
    return { hash, problem: null }
  } catch (error) {
    return { hash: null, problem: `no batch record written: ${why(error)}` }
  }
}

// ── the batch check ──────────────────────────────────────────────────────────
async function check(asked, given) {
  const opened = openRepo(given.cwd())
  if (!opened.ok) throw new Refusal(1, opened.error)
  const { top } = opened
  const system = { ...given, cwd: () => top }
  const at = headState(top, system)
  if (at === null) throw new Refusal(1, 'git cannot read HEAD')
  const node = nodeCheck(top)
  if (node.refuse) throw new Refusal(1, node.refuse)
  const { ok, errors, settings, commands } = commandsAt(top, at.commit, system)
  if (!ok) throw new Refusal(3, `the settings at HEAD are in error: ${errors.join('; ')}`)
  const all = partsOf(commands)
  const parts = all.filter((part) => asked.parts === undefined || asked.parts.includes(part))
  const unset = (asked.parts ?? []).filter((part) => !all.includes(part))
  if (all.length === 0) {
    throw new Refusal(1, 'commands.unitAll is not set, so the light check of kit 1.8.4 still applies (broker.mjs run ' +
      '--record light-check); to use this one, set commands.unitAll in .saen/process.json to the command that runs ' +
      'every unit test')
  }
  if (parts.length === 0) throw new Refusal(1, `the settings do not set the part ${unset.join(', ')}; nothing ran`)
  const found = epicOf(top, asked.epic, system)
  if (found.why !== undefined) throw new Refusal(1, found.why)
  const again = attempt(() => sameCheck({ top, epic: asked.epic, head: at.commit, all, asked: asked.parts }, system), '')
  if (again !== null) throw new Refusal(1, again || 'the batch records cannot be read')
  const env = system.env()
  const leased = env.SAEN_BROKER !== 'off' && env.SAEN_LEASE !== undefined
  if (leased && attempt(() => system.inLease(env.SAEN_LEASE)) === true) {
    throw new Refusal(1, 'this runs inside a lease; start it by itself, because each part takes a lease of its own')
  }
  for (const name of PASSED_IN) delete env[name]
  const base = baseOf(asked, { top, head: at.commit, parts: all }, system)
  const say = (text) => system.out(`${NAME}: ${safeText(text)}\n`)
  const ctx = { top, system, say, env, settings, commands, epic: found.epic, head: at.commit, base: base.commit,
    start: at, running: new Set(), stopped: null, notChecked: null, logs: {}, parts: asked.parts }
  const stuck = at.clean ? workState(top) : (workState(top) ?? 'the work tree is not clean')
  if (stuck !== null) {
    const facts = { clean: false, exit: 1, signal: null, ranS: 0 }
    const scopeOf = (part) => (part === 'screens' ? { checks: 0, scope: 'names' } : { checks: null, scope: 'full' })
    const problems = parts.map((part) => record(ctx, part, { ...facts, ...scopeOf(part) }).problem).filter(Boolean)
    throw new Refusal(1, [`${stuck}; finish it, then run again. Nothing ran`, ...problems].join('; '))
  }
  ctx.share = system.share(settings, parts.length)
  ctx.shards = shardsOf(settings, ctx.share)
  ctx.folder = mkdtempSync(join(system.tmp(), 'saen-batch-')) // 0700
  for (const part of parts) {
    const path = join(ctx.folder, `${part}.log`)
    ctx.logs[part] = { path, fd: openSync(path, 'ax', 0o600) }
  }
  say(`epic ${ctx.epic}, commit ${short(ctx.head)}, base ${short(ctx.base)} (${base.how}); parts: ${parts.join(', ')}; ` +
    `logs in ${ctx.folder}`)
  if (unset.length > 0) say(`not set, so not run: ${unset.join(', ')}`)
  ;[...node.notes, ...splitWarnings(top, system)].forEach(say)
  say(batchPlan({ parts, share: ctx.share, shards: ctx.shards, lines: attempt(() => readBatches({}, system), []) }))
  return runAll(ctx, parts)
}

/** Runs the parts side by side and prints the end: the exit code. */
async function runAll(ctx, parts) {
  const { system, say, settings } = ctx
  const since = system.wall()
  let hard = null
  const off = system.onSignals((name) => {
    if (ctx.stopped !== null) return
    ctx.stopped = name
    for (const stop of ctx.running) stop(name)
    hard = setTimeout(() => ctx.running.forEach((stop) => stop('SIGKILL')), system.killAfterMs)
  })
  let results
  try {
    results = await Promise.all(parts.map((part) => runPart(ctx, part)))
  } finally {
    off()
    clearTimeout(hard)
    for (const { fd } of Object.values(ctx.logs)) closeSync(fd)
  }
  const took = system.wall() - since
  report(ctx, results)
  noMapCount(ctx) // 1.9.8: `no map on this machine at <n> story merges of this batch`, from the merge log
  const { targetMinutes } = settings.batchCheck
  const slowest = results.reduce((a, b) => (b.tookMs > a.tookMs ? b : a))
  const waited = minutes(Math.max(0, slowest.tookMs - slowest.ranS * 1000))
  say(`took ${minutes(took)}, target ${targetMinutes} min${took > targetMinutes * 60_000 ? ' (over it)' : ''}; slowest ` +
    `part: ${slowest.part}, ${minutes(slowest.tookMs)} (${waited} of it not running its tests)`)
  if (ctx.notChecked !== null) say(ctx.notChecked)
  const red = results.filter((one) => !one.ok)
  if (red.length === 0) {
    const less = results.map((one) => (one.less ? `; screens: ${one.less}` : '')).join('')
    say(`green: ${parts.join(', ')} on ${short(ctx.head)}${less}`)
    return 0
  }
  if (ctx.stopped === null) await failuresEnd(ctx, results, parts).catch((error) => say(`fix plan: not made (${why(error)})`))
  for (const one of red) for (const line of one.skips) system.err(`${NAME}: ${one.part}: ${safeText(line)}\n`)
  for (const one of red) system.err(`${NAME}: red: ${one.part} (${safeText(one.why)}), log: ${ctx.logs[one.part].path}\n`)
  return 1
}

/** Returns the exit code. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) { // never a value
    return system.err(`${NAME}: the arguments are missing, unknown, repeated or badly shaped\n${USAGE}\n`), 2
  }
  try {
    return await check(asked, system)
  } catch (error) {
    const refused = error instanceof Refusal
    system.err(`${NAME}: ${refused ? 'refused' : 'an error'}: ${safeText(error?.message ?? String(error))}\n`)
    return refused ? error.exit : 1
  }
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
if (started === 'file') main(process.argv.slice(2)).then((code) => (process.exitCode = code)) // not awaited: merge-no-map.mjs import()s merge-check.mjs, which imports this file
else if (started !== null) {
  const how = 'start this script from its file, by its full name, not from a folder, through stdin or with -e'
  process.exitCode = (process.stderr.write(`${NAME}: ${how}\n${USAGE}\n`), 2)
}
