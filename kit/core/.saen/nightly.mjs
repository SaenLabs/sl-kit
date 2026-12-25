#!/usr/bin/env node
// nightly.mjs: once a night, in quiet hours and only when the computer is not busy, runs the repo's full check on a
// clean checkout of the default branch and leaves a dated report, so a red main is known the next morning. Part of the
// process kit (core layer): identical in every repo, not edited in a repo. Linux and macOS only. Node built-ins; it
// starts git, turn.mjs, /bin/bash with the repo's commands, /bin/ps and the commit's known-failures.mjs. It never
// pushes, fetches, posts a status or runs gh.
//
//   node .saen/nightly.mjs run        one nightly run (THE RUN)
//   node .saen/nightly.mjs schedule   PRINTS one crontab line and one systemd service and timer pair (the window's
//                                     start; idle: every 10 min); it writes no file and calls no crontab or systemctl
// Exit codes. run: 0 passed, skipped or off; 1 failed, timed-out, over-memory, incomplete, changed, cancelled or
// refused (a missing remote ref too); 2 bad arguments; 3 settings not good (in error, or no worktreeRoot), or neither
// Linux nor macOS. schedule: 0 printed, or `main run: off`; 2 bad arguments; 3 as run, or no window; 1 a missing ref.
// THE RUN. 1. The branch is nightly.branch, else the one refs/remotes/origin/HEAD names, else main; the commit is
// refs/remotes/origin/<branch> as last fetched. Its settings come from that commit through readCommitSettings (never
// the work tree; nightly.branch from the default branch's commit first), and worktreeRoot and commands.* from the
// same file. WHEN (kit 1.9.8, 119.7): mainRun of rules-198.mjs readDefaultRelease (the default refs; set, it wins over
// optIn.nightly); off: one line, exit 0, nothing written. 2. <worktreeRoot>/saen-nightly/ with reports/, run/ (0700)
// and worktree/; worktreeRoot is resolved from the main worktree, and one with a `.git` part is refused (exit 3). A
// folder that is a link, another user's or usable by group or others is refused (exit 1). From here every outcome but
// an idle or release skip writes a report. 3. saen-nightly/lock holds the run's PID, boot id and start time: a second
// run while that process lives is refused; the lock of a process gone (SIGKILL) is taken over. FULL RUN RULE (H6,
// main-run.mjs fullRunRule): a commit that is not a default ref's (nightly.branch on an epic branch too) is refused,
// exit 1; an open release (only documents since its start commit): one `skipped` line, exit 0. REVIEW RULE (1.9.7):
// on an epic's integration branch a commit no done final review covers is refused (exit 1); one line (`off`). 4.
// main-run.mjs alreadyRan (a commit runs once) and mayStart (window and maxLoad, or idle): `skipped: <why>`, exit 0.
// 5. The turn: with the broker on, main-run.mjs leaseSpec's lease (holdLease); with SAEN_BROKER=off, `turn.mjs run
// <nightly.turn> -- /bin/sh -c 'echo held; read -r line'` holds it while that sh waits on its input, which closes at
// the end or when this script dies. mayStart is asked again after the wait.
// 6. A leftover worktree is removed and pruned; a detached worktree of the commit is added (0700, no git hooks).
// 7. commands.worktreeSetup (when set), then commands.verifyPr: /bin/bash -c in the worktree, each in its own group,
// no input, the environment without GIT_* plus SAEN_RUN_DIR=saen-nightly/run (emptied first; output in run/log). One
// with {story} or {port} is refused. full-check.mjs's limits (fullCheck.timeoutMinutes over both, memoryLimit on the
// group's RSS from /bin/ps each second, 5 failed readings = over-memory) and its decide(). At the end the group gets
// SIGTERM, SIGKILL after 10 seconds; anything left after a command that ended by itself makes it incomplete.
// 8. On failed: commands.failureList's lines are marked known (entry id) or new against the commit's register, and
// `known-failures.mjs check --run <run> --chain-exit <code>` runs in the worktree. A red run stays red.
// 9. The worktree is removed and pruned (also after SIGINT, SIGTERM, SIGHUP), the turn given up, and the report written:
// reports/<YYYY-MM-DD>-<HHMM>.md (0600; -2 on when taken): commit and date, start, end, minutes, result, failures; a
// red run's also main-run.mjs redSection (the merges since the last green run). The commands come from the commit,
// which the threat model trusts, and run as the owner would run them. THE SCHEDULE runs the commit's .saen scripts, not
// the checked-out ones (the checkout may be on a story's branch): it fetches, unpacks the commit's .saen (git archive)
// into a new mktemp -d folder, runs nightly.mjs from there in the top folder and removes it. Not a check in `run` that
// the checkout is on main. Importing this file runs nothing. It exports SYSTEM, main, windowWhy and loadWhy (main-run's);
// a test passes its own system to main, and no option, variable or setting can swap it.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, loadavg, totalmem } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { decide, memoryLimit } from './full-check.mjs'
import { checkRegister, isLive, parseFailureList } from './known-failures.mjs'
import { alreadyRan, fullRunRule, holdLease, machineOf, mayStart, readReports, redSection, RED } from './main-run.mjs'
import { branchPatternProblem, gitEnv, openRepo, readCommitSettings, SAFE_GIT } from './opt-in.mjs'
import { reviewRule } from './review-gate.mjs'
import { readDefaultRelease } from './rules-198.mjs'
import { groupMembers, identity, safeText, SYSTEM as LEDGER_SYSTEM } from './run-ledger.mjs'

const [NAME, USAGE, SCRIPT] = ['nightly', 'usage: node .saen/nightly.mjs run|schedule', fileURLToPath(import.meta.url)]
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const [STOP_WAIT_MS, FAILED_READINGS, MAX_OUTPUT, TOOL_TIMEOUT_MS] = [10_000, 5, 64 * 1024 * 1024, 30 * 60_000]
const GIT_CONFIG = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false']
const NEW_FILE = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW
const ORIGIN = 'refs/remotes/origin/'

/** Linux: the smallest memory.max on this process's cgroup path; Infinity when none is set; null when unreadable. */
function cgroupMemory() {
  if (process.platform !== 'linux') return Infinity
  try {
    const path = readFileSync('/proc/self/cgroup', 'latin1').split('\n').find((one) => one.startsWith('0::'))?.slice(3)
    if (path === undefined) return Infinity // cgroup v1 only: no limit this script can read
    if (!path.startsWith('/') || path.split('/').includes('..')) return null
    const texts = []
    for (let folder = path; folder !== '/'; folder = dirname(folder)) {
      const file = join('/sys/fs/cgroup', folder, 'memory.max')
      texts.push(existsSync(file) ? readFileSync(file, 'latin1') : 'max\n')
    }
    return texts.every((text) => /^(?:\d+|max)\n$/.test(text)) ? Math.min(...texts.filter((t) => t !== 'max\n').map(Number)) : null
  } catch {
    return null
  }
}

/** run-ledger.mjs's system, and what this script needs besides. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  ...LEDGER_SYSTEM,
  date: () => new Date(),
  loadavg: () => loadavg(),
  cpus: () => availableParallelism(),
  minuteMs: 60_000, // the unit of fullCheck.timeoutMinutes
  gib: 2 ** 30, // the unit of fullCheck.memoryMaxGb
  tickMs: 1000, // how often the memory and the time limit are read
  turnGap: null, // turn.mjs's --gap; null: its own default
  memory: () => ({ computer: totalmem(), cgroup: cgroupMemory() }),
  /** The RSS of a process group in bytes, or null when it cannot be read. */
  groupMemory: (group) => {
    const ran = spawnSync('/bin/ps', ['-A', '-o', 'pgid=', '-o', 'rss='], { env: { LC_ALL: 'C' }, encoding: 'latin1', timeout: 10_000, maxBuffer: MAX_OUTPUT })
    if (ran.error || ran.status !== 0) return null
    const rows = ran.stdout.split('\n').map((line) => /^ *(\d+) +(\d+) *$/.exec(line)).filter((row) => row && Number(row[1]) === group)
    return rows.reduce((sum, row) => sum + Number(row[2]) * 1024, 0)
  },
  /** Signals a whole process group that this script started; one that is gone is no error. */
  killGroup: (group, signal) => {
    if (!Number.isSafeInteger(group) || group < 2 || group >= 2 ** 31) throw new Error('not a group that may be signalled')
    try { process.kill(-group, signal) } catch (error) { if (error.code !== 'ESRCH') throw error } // prettier-ignore
  },
  /** Calls `act` on SIGINT, SIGTERM and SIGHUP; returns a function that stops that. */
  onSignal: (act) => (SIGNALS.forEach((signal) => process.on(signal, act)), () => SIGNALS.forEach((signal) => process.off(signal, act))),
})

class Stop extends Error {}
const fail = (code, why) => { throw Object.assign(new Stop(why), { code }) } // prettier-ignore
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const pad = (n) => String(n).padStart(2, '0')
const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const clock = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`
const shellWord = (text) => `'${text.replaceAll("'", "'\\''")}'`
const hasGitPart = (path) => path.split(sep).some((part) => part.toLowerCase() === '.git')

/** git in `cwd`, with no hooks, no replace refs and no way to reach another repo: { ok, out }. */
function git(cwd, args) {
  const env = gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' })
  const options = { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: TOOL_TIMEOUT_MS, maxBuffer: MAX_OUTPUT }
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...GIT_CONFIG, ...args], options)
  return { ok: !ran.error && ran.status === 0, out: (ran.stdout ?? '').replace(/\n$/, '') }
}

function commitOf(top, branch) {
  const ran = git(top, ['rev-parse', '--verify', '--quiet', `${ORIGIN}${branch}^{commit}`])
  if (!ran.ok || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(ran.out)) fail(1, `${ORIGIN}${branch} is missing: fetch it first; nothing ran`)
  return ran.out
}

/** The branch, its commit, the commit's settings and its whole settings file. See THE RUN, step 1. */
function where(top) {
  const head = git(top, ['symbolic-ref', '-q', `${ORIGIN}HEAD`])
  const named = head.ok && head.out.startsWith(ORIGIN) ? head.out.slice(ORIGIN.length) : ''
  const fallback = named !== '' && !named.includes('*') && branchPatternProblem(named) === null ? named : 'main'
  const read = (commit, branch) => {
    const { ok, errors, settings } = readCommitSettings(commit, top)
    if (ok !== true) fail(3, `the settings in ${branch}'s commit ${commit.slice(0, 12)} are in error: ${errors.join('; ')}`)
    return settings
  }
  let commit = commitOf(top, fallback)
  let settings = read(commit, fallback)
  const branch = settings.nightly.branch ?? fallback
  if (branch !== fallback) settings = read((commit = commitOf(top, branch)), branch)
  const file = JSON.parse(git(top, ['cat-file', 'blob', `${commit}:.saen/process.json`]).out) // opt-in.mjs read it already
  const commitDate = git(top, ['show', '-s', '--format=%cI', commit]).out
  return { branch, commit, settings, file, commands: isObject(file.commands) ? file.commands : {}, commitDate }
}

/** worktreeRoot, made when missing, as a real path. See THE RUN, step 2. */
function rootOf(ctx) {
  const value = ctx.file.worktreeRoot
  const where = `${ctx.branch}'s commit ${ctx.commit.slice(0, 12)}`
  if (typeof value !== 'string' || value.trim() === '') fail(3, `worktreeRoot is not set in ${where}, so the run has nowhere to work; nothing ran`)
  const first = git(ctx.top, ['worktree', 'list', '--porcelain', '-z']).out.split('\0').find((field) => field.startsWith('worktree '))
  const main = first?.slice('worktree '.length)
  if (main === undefined || !isAbsolute(main)) fail(1, 'git cannot list the worktrees; nothing ran')
  let root = resolve(main, value)
  if (hasGitPart(root)) fail(3, `worktreeRoot in ${where} has a .git part (${root}); nothing ran`)
  mkdirSync(root, { recursive: true, mode: 0o700 })
  root = realpathSync(root)
  if (hasGitPart(root)) fail(3, `worktreeRoot in ${where} leads into a .git folder (${root}); nothing ran`)
  return root
}

/** Refuses a folder that is a link, not a folder, another user's, or usable by group or others. */
function ownFolder(path, create, uid) {
  let stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined && !create) return
  if (stat === undefined) stat = (mkdirSync(path, { mode: 0o700 }), lstatSync(path))
  if (stat.isSymbolicLink()) fail(1, `${path} is a symbolic link; nothing ran`)
  if (!stat.isDirectory()) fail(1, `${path} is not a folder; nothing ran`)
  if (uid >= 0 && stat.uid !== uid) fail(1, `${path} belongs to another user; nothing ran`)
  if ((stat.mode & 0o077) !== 0) fail(1, `${path} can be used by group or others (it must be 0700); nothing ran`)
}

/** A commands.<key> of the commit, or null when it is not set. Refuses one that is not a command it can run. */
function commandOf(ctx, key, needed) {
  const value = ctx.commands[key]
  if (value === undefined || value === null) return needed ? fail(1, `commands.${key} is missing in ${ctx.branch}'s commit; nothing ran`) : null
  if (typeof value !== 'string' || value.trim() === '') fail(1, `commands.${key} in ${ctx.branch}'s commit is not a command; nothing ran`)
  if (value.includes('{story}') || value.includes('{port}')) fail(1, `commands.${key} holds {story} or {port}, which a nightly run cannot fill; nothing ran`)
  return value
}

export { loadWhy, windowWhy } from './main-run.mjs'

/** Takes saen-nightly/lock; false when a live process holds it. See THE RUN, step 3. */
function lock(ctx) {
  const { system } = ctx
  const path = join(ctx.home, 'lock')
  const me = identity(system.pid, system)
  if (me.is !== 'running') fail(1, 'this process cannot be read, so the lock cannot be taken; nothing ran')
  for (let tries = 0; tries < 2; tries += 1) {
    try {
      writeFileSync(path, JSON.stringify({ pid: me.pid, bootId: me.bootId, start: me.start }), { flag: NEW_FILE, mode: 0o600 })
      return (ctx.lock = path)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    let held = null // a lock being written, or not ours to judge, stays: the owner removes it when no run is going
    try { held = JSON.parse(readFileSync(path, { encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK })) } catch { return false } // prettier-ignore
    const who = identity(held?.pid, system)
    if (who.is === 'cannot read' || (who.is === 'running' && who.bootId === held.bootId && who.start === held.start)) return false
    unlinkSync(path) // its process is gone: a killed run
  }
  return false
}

/** Waits for the turn: { how: 'held'|'gone'|'cancelled', child, ended }. See THE RUN, step 5. */
async function takeTurn(ctx) {
  const { system, settings } = ctx
  const gap = system.turnGap === null ? [] : ['--gap', String(system.turnGap)]
  const args = [join(dirname(SCRIPT), 'turn.mjs'), 'run', settings.nightly.turn, ...gap, '--', '/bin/sh', '-c', 'echo held; read -r line || true']
  const child = spawn(process.execPath, args, { cwd: ctx.top, env: gitEnv(), stdio: ['pipe', 'pipe', 'inherit'] })
  child.stdin.on('error', () => {})
  const ended = new Promise((done) => child.on('exit', done).on('error', done))
  let text = ''
  const how = await new Promise((done) => {
    child.stdout.on('data', (bytes) => (text += bytes.toString('latin1')).includes('held\n') && done('held'))
    ended.then(() => done('gone'))
    ctx.cancelled.then(() => done('cancelled'))
  })
  return { how, child, ended }
}

/** Gives the turn up, and waits up to 10 seconds for turn.mjs to end. */
async function giveTurn(ctx) {
  if (ctx.turn.child === undefined) return ctx.turn.release?.() // a broker lease, or none given
  const { child, how, ended } = ctx.turn
  child.stdin.end()
  if (how !== 'held' && child.exitCode === null && child.signalCode === null && child.pid !== undefined) {
    try { ctx.system.signal(child.pid, 'SIGTERM') } catch { /* it has ended */ } // prettier-ignore
  }
  await Promise.race([ended, ctx.system.sleep(STOP_WAIT_MS)])
}

/** Removes the nightly worktree, if there, and prunes; true when it is gone. */
function removeWorktree(ctx) {
  const stat = lstatSync(ctx.worktree, { throwIfNoEntry: false })
  if (stat !== undefined) {
    if (!stat.isDirectory()) fail(1, `${ctx.worktree} is not a folder`)
    git(ctx.top, ['worktree', 'remove', '--force', '--force', ctx.worktree])
    rmSync(ctx.worktree, { recursive: true, force: true })
  }
  git(ctx.top, ['worktree', 'prune'])
  const listed = git(ctx.top, ['worktree', 'list', '--porcelain', '-z'])
  return listed.ok && !existsSync(ctx.worktree) && !listed.out.split('\0').includes(`worktree ${ctx.worktree}`)
}

/** Sends the group SIGTERM, and SIGKILL when anything is left after 10 seconds. */
async function stopGroup(system, group) {
  const alive = () => ((listed) => listed.is !== 'read' || listed.members.length > 0)(groupMembers(group, system))
  if (!alive()) return
  system.killGroup(group, 'SIGTERM')
  const end = system.now() + STOP_WAIT_MS
  while (alive() && system.now() < end) await system.sleep(100)
  if (alive()) system.killGroup(group, 'SIGKILL')
}

/** Runs one command in its own group: { exit, stop, left }. See THE RUN, step 7. */
async function runCommand(ctx, command, deadline) {
  const { system } = ctx
  const log = openSync(join(ctx.run, 'log'), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
  const env = gitEnv({ SAEN_RUN_DIR: ctx.run })
  const child = spawn('/bin/bash', ['-c', command], { cwd: ctx.worktree, detached: true, stdio: ['ignore', log, log], env })
  closeSync(log) // spawn throws only for bad arguments, which these are not; the child has its own copy
  let exit = null
  const ended = new Promise((done) => {
    child.on('error', () => done({ code: null, signal: null, error: true }))
    child.on('exit', (code, signal) => done({ code, signal, error: false }))
  }).then((value) => (exit = value))
  const group = child.pid
  let [stop, failures, left] = [null, 0, []]
  while (exit === null && stop === null && group !== undefined) {
    if (ctx.stopped) stop = 'cancelled'
    else if (system.now() >= deadline) stop = 'timed-out'
    else {
      const bytes = system.groupMemory(group)
      failures = bytes === null ? failures + 1 : 0
      if (failures >= FAILED_READINGS || bytes > ctx.limit) stop = 'over-memory'
    }
    if (stop === null) await Promise.race([ended, system.sleep(system.tickMs), ctx.cancelled])
  }
  if (group !== undefined) {
    const listed = stop === null ? groupMembers(group, system) : { is: 'read', members: [] }
    left = listed.is === 'read' ? listed.members : null
    await stopGroup(system, group)
  }
  if (exit === null) await Promise.race([ended, system.sleep(STOP_WAIT_MS)])
  return { exit, stop, left }
}

/** The failures marked known or new, and known-failures.mjs's verdict. See THE RUN, step 8. */
function knownFailures(ctx, chainExit) {
  const script = join(ctx.worktree, '.saen', 'known-failures.mjs')
  if (!existsSync(script)) return { failures: ['- .saen/known-failures.mjs is not in this commit, so no failure is named'] }
  const failures = []
  const options = { cwd: ctx.worktree, env: gitEnv({ SAEN_RUN_DIR: ctx.run }), timeout: TOOL_TIMEOUT_MS, maxBuffer: MAX_OUTPUT }
  const listCommand = ctx.commands.failureList
  if (typeof listCommand === 'string' && listCommand.trim() !== '') {
    const ran = spawnSync('/bin/bash', ['-c', listCommand], { ...options, stdio: ['ignore', 'pipe', 'ignore'] })
    const listed = !ran.error && ran.status === 0 ? parseFailureList(ran.stdout) : { failures: [], errors: ['it failed'] }
    let register = { batch: null, entries: [] }
    const file = join(ctx.worktree, '.saen', 'known-failures.json')
    if (lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
      const checked = checkRegister(readFileSync(file, 'utf8'))
      if (checked.errors.length === 0) register = checked
      else failures.push(`- the register is in error: ${checked.errors.join('; ')}`)
    }
    for (const one of listed.failures) {
      const entry = register.entries.find((e) => isLive(e, register.batch) && e.check === one.check && e.line === one.line)
      failures.push(`- ${entry ? `known (${entry.id})` : 'new'}: ${one.check}: ${one.line}`)
    }
    if (listed.errors.length > 0) failures.push(`- commands.failureList: ${listed.errors.join('; ')}`)
    else if (listed.failures.length === 0) failures.push('- none named: the chain failed, but commands.failureList names no failure')
  } else failures.push('- commands.failureList is not set, so the failures cannot be listed')
  const args = [script, 'check', '--run', ctx.run, '--chain-exit', String(chainExit)]
  const ran = spawnSync(process.execPath, args, { ...options, env: gitEnv(), stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
  const verdict = `${ran.stdout ?? ''}${ran.stderr ?? ''}`.split('\n').filter((line) => line.trim() !== '')
  return { failures, verdict: [...verdict, `exit ${ran.error ? 'none: it did not finish' : (ran.status ?? ran.signal)}`] }
}

/** Steps 4 to 8, after the lock: the facts for the report. A refusal throws Stop. */
async function held(ctx) {
  const { system, settings } = ctx
  const setup = commandOf(ctx, 'worktreeSetup', false)
  const verify = commandOf(ctx, 'verifyPr', true)
  const plan = fullRunRule(ctx.top, ctx.commit) // THE RUN, step 3
  if (plan.skip !== undefined) return { result: `skipped: ${plan.skip}`, quiet: 'no report' }; if (plan.line !== null) ctx.out(`${NAME}: ${plan.line ?? fail(1, `${plan.refused}; nothing ran`)}`)
  const rule = reviewRule({ top: ctx.top, commit: ctx.commit, branch: ctx.branch }, system)
  ctx.out(`${NAME}: ${rule.refused === undefined ? rule.line : fail(1, `${rule.refused}; nothing ran`)}`)
  const may = alreadyRan(readReports(ctx.reports), ctx.commit) ? { why: `${ctx.commit.slice(0, 12)} already ran` } : mayStart(ctx.mainRun, ctx.startedAt, machineOf(system))
  if (!may.start) return { result: `skipped: ${may.why}`, quiet: ctx.mainRun.idle !== undefined && 'an idle tick: no report' }
  const { computer, cgroup } = system.memory()
  if (!(computer > 0) || cgroup === null) fail(1, 'the memory the run can use cannot be read; nothing ran')
  ctx.limit = memoryLimit(settings.fullCheck.memoryMaxGb, computer, cgroup, system.gib).bytes
  ctx.turn = process.env.SAEN_BROKER === 'off' ? await takeTurn(ctx) : await holdLease(ctx.commit, ctx.cancelled)
  if (ctx.turn.how === 'cancelled') return { result: 'cancelled', why: 'a signal came while the run waited for its turn' }
  if (ctx.turn.how !== 'held') fail(1, `the turn ${ctx.turn.why ? `(a broker lease: ${ctx.turn.why})` : settings.nightly.turn} could not be taken; nothing ran`)
  const again = mayStart(ctx.mainRun, system.date(), machineOf(system, ctx.turn.lease?.id))
  if (!again.start) return { result: `skipped: ${again.why} (after the wait for the turn)` }
  if (!removeWorktree(ctx)) fail(1, `the leftover worktree ${ctx.worktree} cannot be removed; nothing ran`)
  mkdirSync(ctx.worktree, { mode: 0o700 })
  if (!git(ctx.top, ['worktree', 'add', '--detach', '--quiet', ctx.worktree, ctx.commit]).ok) fail(1, 'git cannot add the worktree; nothing ran')
  const deadline = system.now() + settings.fullCheck.timeoutMinutes * system.minuteMs
  let facts = null
  for (const [step, command] of [['worktreeSetup', setup], ['verifyPr', verify]]) {
    if (command === null) continue
    const ran = await runCommand(ctx, command, deadline)
    const head = git(ctx.worktree, ['rev-parse', '--verify', 'HEAD'])
    const result = decide({ refused: false, stop: ran.stop, exit: ran.exit, left: ran.left, gitFailed: !head.ok, same: head.out === ctx.commit })
    facts = { result, step, exit: ran.exit, log: join(ctx.run, 'log') }
    if (ran.left === null) facts.why = 'the group could not be read at the end (stopped)'
    else if (ran.left.length > 0) facts.why = `left running: ${ran.left.map((one) => one.pid).join(', ')} (stopped)`
    if (result !== 'passed') break
  }
  if (facts.result === 'failed' && facts.step === 'verifyPr') Object.assign(facts, knownFailures(ctx, Math.min(255, Math.max(1, facts.exit?.code ?? 1))))
  return facts
}

/** Writes the report (0600) and says where. See THE RUN, step 9. */
function writeReport(ctx, facts) {
  const { system } = ctx
  const [start, end] = [ctx.startedAt, system.date()]
  const exit = facts.exit ? ` (exit code ${facts.exit.code ?? 'none'}${facts.exit.signal ? `, signal ${facts.exit.signal}` : ''})` : ''
  const lines = [
    `# Nightly full run, ${day(start)} ${clock(start)}`,
    '',
    `- result: ${facts.result}`,
    ...(facts.why ? [`- why: ${facts.why}`] : []),
    `- commit: ${ctx.commit} (${ctx.branch}, committed ${ctx.commitDate})`,
    `- start: ${day(start)} ${clock(start)}; end: ${day(end)} ${clock(end)}; minutes: ${((system.now() - ctx.t0) / 60_000).toFixed(1)}`,
    ...(facts.step ? [`- step: commands.${facts.step}${exit}`] : []),
    ...(facts.log ? [`- log: ${facts.log} (until the next run)`] : []),
    ...(facts.removed === undefined ? [] : [`- worktree removed: ${facts.removed ? 'yes' : 'NO'}`]),
    ...(facts.failures ? ['', '## Failures', '', ...facts.failures] : []),
    ...(facts.verdict ? ['', '## known-failures.mjs check', '', ...facts.verdict.map((line) => `    ${line}`)] : []),
    ...(RED.includes(facts.result) ? redSection(ctx.top, ctx.branch, readReports(ctx.reports)) : []),
  ]
  const stamp = `${day(start)}-${clock(start).replace(':', '')}`
  for (let n = 1; ; n += 1) {
    const path = join(ctx.reports, `${stamp}${n === 1 ? '' : `-${n}`}.md`)
    try {
      writeFileSync(path, `${lines.map((line) => safeText(line)).join('\n')}\n`, { flag: NEW_FILE, mode: 0o600 })
      return ctx.out(`${NAME}: ${facts.result}; report: ${path}`)
    } catch (error) {
      if (error.code !== 'EEXIST' || n >= 99) throw error
    }
  }
}

async function run(ctx) {
  const { system, settings } = ctx
  if (ctx.mainRun === 'off') {
    ctx.out(`${NAME}: off: ${settings.mainRun === 'off' ? 'mainRun is "off"' : 'optIn.nightly is not on'} in ${ctx.branch}'s commit ${ctx.commit.slice(0, 12)}; nothing ran`)
    return 0
  }
  ctx.home = join(rootOf(ctx), 'saen-nightly')
  Object.assign(ctx, { reports: join(ctx.home, 'reports'), run: join(ctx.home, 'run'), worktree: join(ctx.home, 'worktree') })
  for (const folder of [ctx.home, ctx.reports, ctx.run]) ownFolder(folder, true, system.uid)
  ownFolder(ctx.worktree, false, system.uid)
  ctx.startedAt = system.date()
  ctx.t0 = system.now()
  if (!lock(ctx)) {
    if (ctx.mainRun.idle !== undefined) return ctx.out(`${NAME}: skipped: another nightly run is going (an idle tick: no report)`), 0
    writeReport(ctx, { result: 'refused', why: `another nightly run is going (${join(ctx.home, 'lock')})` })
    return 1
  }
  ctx.cancelled = new Promise((done) => {
    ctx.signalsOff = system.onSignal(() => done((ctx.stopped = true)))
  })
  let facts
  try {
    rmSync(ctx.run, { recursive: true, force: true })
    mkdirSync(ctx.run, { mode: 0o700 })
    facts = await held(ctx)
  } catch (error) {
    facts = { result: 'refused', why: error instanceof Stop ? error.message : `an error: ${error?.message ?? error}` }
  }
  if (ctx.stopped && facts.result !== 'cancelled' && !facts.result.startsWith('skipped')) facts.result = 'cancelled'
  try { if (lstatSync(ctx.worktree, { throwIfNoEntry: false })) facts.removed = removeWorktree(ctx) } catch { facts.removed = false } // prettier-ignore
  if (ctx.turn) await giveTurn(ctx)
  try {
    if (facts.quiet) ctx.out(`${NAME}: ${facts.result} (${facts.quiet})`)
    else writeReport(ctx, facts)
  } finally {
    ctx.signalsOff()
    unlinkSync(ctx.lock)
  }
  return facts.result === 'passed' || facts.result.startsWith('skipped') ? 0 : 1
}

/** Prints the crontab line and the systemd units. It writes nothing. */
function schedule(ctx) {
  const [idle, window] = [ctx.mainRun.idle !== undefined, ctx.mainRun.window]
  if (ctx.mainRun === 'off') return ctx.out(`${NAME}: main run: off (mainRun, or optIn.nightly, in the default refs' commits); nothing to schedule`), 0
  if (!idle && typeof window !== 'string') fail(3, `no window is set (mainRun.window or nightly.window) in the default refs' commits, so there is no time to schedule`)
  if (/[\u0000-\u001f\u007f]/.test(ctx.top)) fail(3, 'the repo path holds a control character, which a crontab line cannot hold') // eslint-disable-line no-control-regex
  const [hours, minutes] = idle ? ['*', '*/10'] : window.slice(0, 5).split(':').map(Number) // idle: a tick every 10 min
  const command = `cd ${shellWord(ctx.top)} && git fetch --quiet origin ${shellWord(ctx.branch)} && c=$(mktemp -d) && { git archive --format=tar ${shellWord(`${ORIGIN}${ctx.branch}`)} .saen | tar -x -f - -C "$c" && node "$c/.saen/nightly.mjs" run; s=$?; rm -rf "$c"; exit $s; }` // THE SCHEDULE
  const unit = `saen-nightly-${createHash('sha256').update(ctx.top).digest('hex').slice(0, 8)}`
  // systemd: in double quotes, \ and " are escaped; $ and % are its own, doubled
  const execStart = `"${command.replace(/[\\"]/g, '\\$&').replaceAll('$', '$$$$').replaceAll('%', '%%')}"`
  const lines = [
    idle ? `# main runs of ${basename(ctx.top)}: a tick every 10 minutes; each runs only when the machine is idle (mainRun.idle)` : `# nightly runs of ${basename(ctx.top)} at ${pad(hours)}:${pad(minutes)}, the start of nightly.window ${window}`,
    "# EITHER this crontab line (crontab -e; cron's PATH must reach git, node, tar, mktemp and the programs the repo's commands start):",
    `${minutes} ${hours} * * * ${command.replaceAll('%', '\\%')}`,
    `# OR a systemd user service and timer: ~/.config/systemd/user/${unit}.service`,
    `[Unit]\nDescription=nightly full run (${unit})\n[Service]\nType=oneshot\nExecStart=/bin/sh -c ${execStart}\n# ~/.config/systemd/user/${unit}.timer`,
    `[Unit]\nDescription=nightly full run (${unit})\n[Timer]\nOnCalendar=${idle ? '*:0/10' : `*-*-* ${pad(hours)}:${pad(minutes)}:00`}\n[Install]\nWantedBy=timers.target`,
    `# then: systemctl --user daemon-reload && systemctl --user enable --now ${unit}.timer (its PATH: systemctl --user show-environment)`,
  ]
  ctx.system.out(`${lines.join('\n')}\n`)
  return 0
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const ctx = { system, out: (text) => system.out(`${safeText(text)}\n`) }
  const err = (text) => system.err(`${NAME}: ${safeText(text)}\n`)
  if (args.length !== 1 || (args[0] !== 'run' && args[0] !== 'schedule')) {
    err('the arguments are missing, unknown or badly shaped')
    system.err(`${USAGE}\n`)
    return 2
  }
  if (system.platform !== 'linux' && system.platform !== 'darwin') {
    err(`not supported on ${system.platform}`)
    return 3
  }
  try {
    const repo = openRepo(system.cwd())
    if (!repo.ok) fail(1, repo.error)
    Object.assign(ctx, { top: repo.top }, where(repo.top))
    const release = readDefaultRelease(repo.top) // WHEN: mainRun
    ctx.mainRun = release.error === undefined ? release.mainRun : fail(3, `the main run's setting cannot be read: ${release.error}`)
    return args[0] === 'schedule' ? schedule(ctx) : await run(ctx)
  } catch (error) {
    err(error instanceof Stop ? error.message : `an error: ${error?.message ?? error}`)
    return error instanceof Stop ? error.code : 1
  }
}

/** True when node started this script from its own file (also through a link): never when imported, or with -e. */
function startedFromFile() {
  try {
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return false
    return typeof process.argv[1] === 'string' && realpathSync(process.argv[1]) === realpathSync(SCRIPT)
  } catch {
    return false
  }
}

if (startedFromFile()) process.exit(await main(process.argv.slice(2))) // a timer left by a race must not hold the exit
