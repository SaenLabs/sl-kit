#!/usr/bin/env node
// parallel-suite.mjs: runs the repo's test groups side by side when the computer is quiet and one after another when
// it is not, with the same output, exit code and pass record either way. commands.verifyPr calls it in place of the
// single test command, so every runner of commands.verifyPr (full-check.mjs, local-gate.mjs verify, nightly.mjs, CI)
// gets the same groups, and the text of commands.verifyPr, and so the pass record's verifyPrSha256, never changes
// with the mode.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts /bin/bash with the repo's own commands.testGroups and commands.testGroup (never
// with any other text), and /bin/ps to find a group's processes when it stops them. A group's name reaches its
// command only as the environment variable SAEN_GROUP, never as text in a command.
//
//   node .saen/parallel-suite.mjs       (no arguments)
//
// Exit codes: 0 every group passed; 1 a group failed, fewer groups ran than were named, the group list was refused
// (no group ran), or the run was stopped; 2 arguments were given, or the script was not started from its file; 3 the
// settings are in error, or commands.testGroups or commands.testGroup is missing, blank or holds {story} or {port}.
//
// THE SETTINGS. readWorkTreeSettings (opt-in.mjs) must be good. commands.testGroups and commands.testGroup are read
// from `.saen/process.json` on disk (the open `commands` group). workers.maxLoad (opt-in.mjs; 0.5 when not set) is
// the limit on the one-minute load per CPU.
//   commands.testGroups  prints the group names, one a line: 1 to 64 names, each 1 to 64 of A-Z a-z 0-9 . _ -, each
//                        once. A non-zero exit, an empty list, or a bad or repeated name: refused, no group runs
//   commands.testGroup   runs the one group named in $SAEN_GROUP, and exits 0 when it passes
//
// THE MODE. SAEN_SERIAL=1 in the environment: serial. Otherwise, UNDER A LEASE (SAEN_LEASE names a live lease of
// this user, broker.mjs's grantOf): before each group it reads the grant and runs up to K = max(1, floor(grant CPUs
// / 4)) groups at once, so a grant lowered or raised while groups run changes how many start next (`parallel, K
// groups at once (lease grant <n> CPUs)` or `serial (lease grant <n> CPUs)`; `now ...` when it changes; a grant that
// cannot be read mid-run keeps the last K). Each group then gets its share of the grant read just before it starts:
// SAEN_CPUS = max(1, floor(grant CPUs / K)) and SAEN_MEM_GB = grant GB / K (one decimal, down), so a runner that reads
// SAEN_CPUS sizes its workers from the room. WITHOUT ONE (or when SAEN_LEASE names no live lease of this user: one
// line on stderr says so), with the broker on (its snapshot answers): `parallel, each group on its own lease`; every
// group asks broker.mjs's acquire for its own lease (class builder, what <group>, 1-4 CPUs, 1-4 GB) at once and starts
// as soon as it is granted, with SAEN_LEASE, SAEN_CPUS and SAEN_MEM_GB of that lease; the lease is freed when the group
// ends. A group whose lease is refused does not run: `<name> got no lease (<why>)` on stderr. SAEN_BROKER=off, or a
// broker that throws (one line on stderr says which): the load rule, decided once: with the one-minute load average
// divided by the number of CPUs (os.availableParallelism()) under workers.maxLoad, parallel, with up to K = min(groups,
// max(1, floor(CPUs / 4))) groups at once; else serial; the load is not read again. SAEN_SERIAL can only make a run
// serial. One line says which and why.
//
// EACH GROUP runs commands.testGroup with /bin/bash -c in the top folder, with no input, with SAEN_GROUP set to its
// name and the caller's environment otherwise (without git's GIT_* variables and SAEN_PROGRESS_FILE). Its stdout and
// stderr go to one file in a new private folder in the temp folder (folder 0700, file 0600). The groups stay in the
// caller's process group, so full-check.mjs's memory limit and its stop reach them. A failure does not stop the others.
//
// THE OUTPUT is the same in both modes but for the mode line and the minutes: each group's output whole, in list
// order, once it and every group before it have ended, under `parallel-suite: ── <name> ──`; then one line per
// group, `<name> passed in <m.m> minutes` or `<name> failed (exit <n> | signal <s>) in <m.m> minutes`; then
// `<p> of <g> groups passed`, and `<r> of <g> named groups ran` when fewer groups ran to an exit code or a signal than
// were named (exit 1 then, even when every group that ran passed; `failed (no lease)` names a refused one). The exit
// code comes only from each group's exit code, never from its output; a group ended by a signal failed. The private
// folder is deleted at the end.
//
// PROGRESS. With SAEN_PROGRESS_FILE set (broker.mjs sets it for a lease), after each group starts or ends the file
// holds one line, `<d> of <g> groups done, <r> running, <f> failed`, written whole (a draft beside it, then a rename).
// A file that is not a regular file (a link) is not written; a failed write prints one line on stderr, writes no more
// and never changes the exit code. Without the variable nothing is written.
//
// A STOP. SIGTERM, SIGINT or SIGHUP to this script: no further group starts; every wait for a group's lease is
// dropped; every running group's shell and the processes under it (read with /bin/ps, only those in this script's
// process group) get SIGTERM; after up to 10 seconds any left get SIGKILL; every group lease is freed. It prints
// `parallel-suite: stopped`, deletes the private folder and exits 1. A TIME LIMIT (SAEN_DEADLINE with SAEN_CUT_FILE,
// from full-check.mjs): cutMarginMs before it, the same stop, then `group:<name>` in the cut file for each group not
// done; exit 0 when every group done passed and the lines were written. No SAEN_CUT_FILE: no time limit.
//
// WHAT THIS DOES NOT COVER. It writes no pass record: the local gate writes it from commands.verifyPr's exit code.
// That the groups together run every test is the repo's to prove. A group's runner that does not read SAEN_CPUS
// picks its own worker count, so K groups can start more workers than there are CPUs. A process under a group that
// left this script's process group, or whose parent ended before the stop, is not found by the stop. A group lease is
// freed with release(), not reaped. Linux and macOS only (/bin/bash, /bin/ps, POSIX file modes).
//
// Importing this file runs nothing. It exports SYSTEM and main; a test passes its own system to main (the load, the
// CPU count, grantOf, acquire, release and snapshot), and no option, variable or setting can swap it.
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, constants, mkdtempSync, chmodSync, lstatSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeSync } from 'node:fs'
import { availableParallelism, loadavg, tmpdir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { acquire, grantOf, release, snapshot } from './broker.mjs'
import { deadlineDelay, writeCut } from './full-check-time.mjs'
import { gitEnv, openRepo, readWorkTreeSettings } from './opt-in.mjs'
import { safeText } from './run-ledger.mjs'

const NAME = 'parallel-suite'
const USAGE = 'usage: node .saen/parallel-suite.mjs'
const SCRIPT = fileURLToPath(import.meta.url)
const SETTINGS_FILE = '.saen/process.json'
const KEYS = ['testGroups', 'testGroup']
const GROUP_NAME = /^[A-Za-z0-9._-]{1,64}$/
const MAX_GROUPS = 64
const MAX_SETTINGS = 1024 * 1024
const MAX_LIST = 1024 * 1024
const LIST_TIMEOUT_MS = 10 * 60_000
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const NEW_FILE = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW

/** What this script asks of the system. A test passes its own to main; nothing else can swap it. */
export const SYSTEM = Object.freeze({
  pid: process.pid,
  cwd: () => process.cwd(),
  env: () => process.env,
  loadavg: () => loadavg(),
  cpus: () => availableParallelism(),
  /** The grant of a live lease of this user: { cpu, mem }, or null. */
  grantOf: (id) => grantOf(id),
  /** broker.mjs's acquire, release and snapshot: a group's own lease, its end, and whether the broker answers. */
  acquire: (spec) => acquire(spec),
  release: (id) => release(id),
  snapshot: () => snapshot(),
  now: () => Date.now(),
  out: (data) => process.stdout.write(data),
  err: (text) => process.stderr.write(text),
  stopWaitMs: 10_000,
  cutMarginMs: 30_000, // the stop and the cut file are done before full-check.mjs's own time limit
  /** Calls `act` on SIGINT, SIGTERM and SIGHUP; returns a function that stops that. */
  onSignal: (act) => (SIGNALS.forEach((signal) => process.on(signal, act)), () => SIGNALS.forEach((signal) => process.off(signal, act))),
})

class Stop extends Error {}
const fail = (code, why) => { throw Object.assign(new Stop(why), { code }) } // prettier-ignore
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const minutes = (ms) => (ms / 60_000).toFixed(1)
const gb = (n) => String(Math.floor(n * 10 + 1e-9) / 10) // one decimal, down, as broker.mjs
const GROUP_LEASE = { class: 'builder', cpu: { min: 1, max: 4 }, mem: { min: 1, max: 4 } }

// ── the settings ─────────────────────────────────────────────────────────────

/** The settings file on disk, read without following a link (readWorkTreeSettings has already checked it). */
function settingsText(top) {
  let fd
  try {
    fd = openSync(join(top, SETTINGS_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const bytes = readFileSync(fd)
    if (bytes.length > MAX_SETTINGS) fail(3, `${SETTINGS_FILE} is larger than ${MAX_SETTINGS} bytes`)
    return utf8(bytes)
  } catch (error) {
    if (error instanceof Stop) throw error
    fail(3, `${SETTINGS_FILE} cannot be read`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** { top, commands: { testGroups, testGroup }, maxLoad }. Exit 3 for anything that cannot be used. */
function readSettings(cwd) {
  const repo = openRepo(cwd)
  if (repo.ok !== true || typeof repo.top !== 'string' || !isAbsolute(repo.top)) fail(3, repo.error || 'the repo cannot be read')
  const { ok, errors, settings } = readWorkTreeSettings(repo.top)
  if (ok !== true) fail(3, `the settings are in error: ${errors.join('; ')}`)
  let value
  try {
    value = JSON.parse(settingsText(repo.top))
  } catch (error) {
    if (error instanceof Stop) throw error
    fail(3, `${SETTINGS_FILE} is not valid JSON`)
  }
  const all = isObject(value) && isObject(value.commands) ? value.commands : {}
  const commands = {}
  for (const key of KEYS) {
    const command = Object.hasOwn(all, key) ? all[key] : null
    if (typeof command !== 'string' || command.trim() === '') fail(3, `commands.${key} is missing or blank in ${SETTINGS_FILE}`)
    for (const holder of ['{story}', '{port}']) {
      if (command.includes(holder)) fail(3, `commands.${key} needs ${holder}, which this script cannot fill`)
    }
    commands[key] = command
  }
  return { top: repo.top, commands, maxLoad: settings.workers.maxLoad }
}

/** The environment of a command: the caller's without GIT_* and SAEN_GROUP, then `extra`. */
function commandEnv(extra) {
  const env = gitEnv()
  delete env.SAEN_GROUP
  delete env.SAEN_PROGRESS_FILE // the suite's own
  return { ...env, ...extra }
}

/** The group names commands.testGroups prints. Refuses (exit 1) as THE SETTINGS says. */
function readGroups(top, command) {
  const ran = spawnSync('/bin/bash', ['-c', command], {
    cwd: top,
    env: commandEnv(),
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: MAX_LIST,
    timeout: LIST_TIMEOUT_MS,
  })
  const refuse = (why) => fail(1, `refused: ${why}; no group ran`)
  if (ran.error?.code === 'ENOBUFS') refuse(`commands.testGroups printed more than ${MAX_LIST} bytes`)
  if (ran.error) refuse('commands.testGroups could not be started with /bin/bash')
  if (ran.status !== 0) refuse(`commands.testGroups failed (${ran.signal ? `signal ${ran.signal}` : `exit ${ran.status}`})`)
  let text
  try {
    text = utf8(ran.stdout)
  } catch {
    refuse('commands.testGroups printed text that is not UTF-8')
  }
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (lines.length === 0) refuse('commands.testGroups printed no group')
  if (lines.length > MAX_GROUPS) refuse(`commands.testGroups printed ${lines.length} groups, more than ${MAX_GROUPS}`)
  const seen = new Set()
  lines.forEach((line, i) => {
    if (!GROUP_NAME.test(line)) refuse(`commands.testGroups line ${i + 1} is not a group name (1 to 64 of A-Z a-z 0-9 . _ -)`)
    if (seen.has(line)) refuse(`commands.testGroups names ${line} twice`)
    seen.add(line)
  })
  return lines
}

// ── the mode ─────────────────────────────────────────────────────────────────

const why = (error) => safeText(error instanceof Error ? error.message : String(error))
/** The mode line of a lease's grant. */
const leaseLine = (at, cpu) => (at === 1 ? `serial (lease grant ${cpu} CPUs)` : `parallel, ${at} groups at once (lease grant ${cpu} CPUs)`)

/** { at: how many groups at once, a function read before each group, or a number; share: the environment of the
 * group about to start, under a lease; own: each group takes its own lease; line: the mode line }. */
function mode(system, maxLoad, groups) {
  const env = system.env()
  if (env.SAEN_SERIAL === '1') return { at: 1, line: 'serial (SAEN_SERIAL=1)' }
  const cannot = (error) => (system.err(`${NAME}: the broker cannot answer (${why(error)}); the load decides\n`), byLoad(system, maxLoad, groups))
  if (env.SAEN_LEASE !== undefined) {
    try {
      const first = system.grantOf(env.SAEN_LEASE)
      if (first === null) system.err(`${NAME}: SAEN_LEASE names no live lease of this user; it is ignored\n`)
      else return underLease(system, env.SAEN_LEASE, first, groups)
    } catch (error) {
      return cannot(error)
    }
  }
  if (env.SAEN_BROKER === 'off') return system.err(`${NAME}: the broker is off (SAEN_BROKER=off); the load decides\n`), byLoad(system, maxLoad, groups)
  try {
    if (system.snapshot()?.free == null) throw new Error('its settings or this computer cannot be read')
  } catch (error) {
    return cannot(error)
  }
  return { own: true, line: 'parallel, each group on its own lease' }
}

/** Under a live lease: K read again before each group, and the share of the grant read with it. */
function underLease(system, lease, first, groups) {
  const kOf = (grant) => Math.max(1, Math.floor(grant.cpu / 4))
  let [last, grant] = [kOf(first), first]
  const at = () => {
    let now = null
    try { now = system.grantOf(lease) } catch { /* the last K and grant stay */ } // prettier-ignore
    if (now === null) return last
    const k = kOf((grant = now))
    if (k !== last) system.out(`${NAME}: now ${leaseLine(k, now.cpu)}\n`)
    return (last = k)
  }
  const share = () => ({ SAEN_CPUS: String(Math.max(1, Math.floor(grant.cpu / last))), SAEN_MEM_GB: gb(grant.mem / last) })
  return { at, share, line: leaseLine(Math.min(groups, last), first.cpu) }
}

/** The 1.7.0 load rule, decided once. */
function byLoad(system, maxLoad, groups) {
  const cpus = system.cpus()
  const perCpu = system.loadavg()[0] / cpus
  const shown = perCpu.toFixed(2)
  if (!(perCpu < maxLoad)) return { at: 1, line: `serial (load ${shown} per CPU, at or over workers.maxLoad ${maxLoad})` }
  const at = Math.min(groups, Math.max(1, Math.floor(cpus / 4)))
  return { at, line: `parallel, ${at} ${at === 1 ? 'group' : 'groups'} at once (load ${shown} per CPU, under workers.maxLoad ${maxLoad})` }
}

// ── the stop ─────────────────────────────────────────────────────────────────

/** Every process as /bin/ps lists it: pid -> { ppid, pgid }, without zombies; null when it cannot be read. */
function processes() {
  const ran = spawnSync('/bin/ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'stat='], {
    env: { LC_ALL: 'C' },
    encoding: 'latin1',
    timeout: 10_000,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (ran.error || ran.status !== 0) return null
  const all = new Map()
  for (const line of ran.stdout.split('\n')) {
    const row = /^ *(\d+) +(\d+) +(\d+) +(\S+)/.exec(line)
    if (row && !row[4].startsWith('Z')) all.set(Number(row[1]), { ppid: Number(row[2]), pgid: Number(row[3]) })
  }
  return all
}

/** The given shells and every process under them, in this script's process group, that are alive now. */
function tree(roots, own) {
  const all = processes()
  if (all === null) return roots
  const group = all.get(own)?.pgid
  const found = new Set(roots.filter((pid) => all.has(pid)))
  for (let grew = true; grew; ) {
    grew = false
    for (const [pid, { ppid }] of all) {
      if (!found.has(pid) && found.has(ppid)) found.add(pid), (grew = true)
    }
  }
  return [...found].filter((pid) => group === undefined || all.get(pid)?.pgid === group)
}

const signal = (pid, name) => {
  try { process.kill(pid, name) } catch { /* gone already */ } // prettier-ignore
}

/** SIGTERM to every running group's processes; SIGKILL after stopWaitMs to any left. */
async function stopAll(running, system) {
  const shells = [...running.keys()]
  const targets = tree(shells, system.pid)
  for (const pid of targets) signal(pid, 'SIGTERM')
  const until = system.now() + system.stopWaitMs
  let left = targets
  while (left.length > 0 && system.now() < until) {
    await sleep(100)
    left = tree(targets, system.pid).filter((pid) => targets.includes(pid))
  }
  for (const pid of tree(left, system.pid)) signal(pid, 'SIGKILL')
  if (running.size > 0) await Promise.race([Promise.all([...running.values()]), sleep(5_000)])
}

// ── the run ──────────────────────────────────────────────────────────────────

/** Writes the progress file whole: a draft beside it, then a rename; never through a link. Throws when it cannot. */
function writeProgress(file, text) {
  let stat = null
  try { stat = lstatSync(file) } catch (error) { if (error.code !== 'ENOENT') throw error } // prettier-ignore
  if (stat !== null && !stat.isFile()) throw new Error('it is not a regular file')
  const draft = join(dirname(file), `.${randomUUID()}.draft`)
  try {
    const fd = openSync(draft, NEW_FILE, 0o600)
    try { writeSync(fd, text) } finally { closeSync(fd) } // prettier-ignore
    renameSync(draft, file)
  } finally {
    rmSync(draft, { force: true })
  }
}

const ranOf = (r) => r !== undefined && !r.refused && !r.error
const passedOf = (r) => ranOf(r) && r.signal === null && r.code === 0

/** Runs the groups `at` at a time, or each on its own lease (`own`); returns the exit code. */
async function runGroups(ctx) {
  const { system, top, command, groups, own, share } = ctx
  const at = typeof ctx.at === 'function' ? ctx.at : () => ctx.at
  const folder = mkdtempSync(join(tmpdir(), 'saen-parallel-suite-'))
  const asks = [] // own: each group's ask for its lease, settled
  const frees = [] // the releases of group leases
  const held = new Map() // own: group index -> its lease id, while it holds it
  const abort = new AbortController()
  let progressFile = system.env().SAEN_PROGRESS_FILE || null
  try {
    chmodSync(folder, 0o700)
    const results = new Array(groups.length)
    const running = new Map() // shell pid -> the promise of its end
    let [next, shown, stopped, wake] = [0, 0, false, undefined]
    const woken = () => new Promise((done) => (wake = done))
    const stopOff = system.onSignal(() => {
      stopped = true
      abort.abort()
      wake?.()
    })
    let cut = null // the groups not done at the time limit
    const delay = deadlineDelay(system.env(), Date.now(), system.cutMarginMs)
    const timer = delay === null ? null : setTimeout(() => {
      const left = groups.filter((_, i) => results[i] === undefined)
      if (left.length === 0) return
      ;[cut, stopped] = [left, true]
      abort.abort()
      wake?.()
    }, delay)
    const progress = () => {
      if (progressFile === null) return
      const done = results.filter((r) => r !== undefined)
      try {
        writeProgress(progressFile, `${done.length} of ${groups.length} groups done, ${running.size} running, ${done.filter((r) => !passedOf(r)).length} failed\n`)
      } catch (error) {
        progressFile = null
        system.err(`${NAME}: the progress file cannot be written (${why(error)}); the run goes on\n`)
      }
    }
    const free = (index) => {
      const id = held.get(index)
      if (id === undefined) return
      held.delete(index)
      frees.push(Promise.resolve().then(() => system.release(id)).catch((error) => system.err(`${NAME}: the lease of ${groups[index]} could not be freed (its process's end frees it): ${why(error)}\n`)))
    }
    /** A group that never ran: its result, its lease freed. */
    const refuse = (index, result) => ((results[index] = result), free(index), progress(), wake?.())
    const show = () => {
      while (shown < groups.length && results[shown] !== undefined) {
        system.out(`${NAME}: ── ${groups[shown]} ──\n`)
        if (!results[shown].refused) system.out(readFileSync(join(folder, `${shown}.log`)))
        shown += 1
      }
    }
    const start = (index, extra = {}) => {
      const file = join(folder, `${index}.log`)
      const fd = openSync(file, NEW_FILE, 0o600)
      const began = system.now()
      let child
      try {
        child = spawn('/bin/bash', ['-c', command], { cwd: top, env: commandEnv({ ...extra, SAEN_GROUP: groups[index] }), stdio: ['ignore', fd, fd] })
      } finally {
        closeSync(fd)
      }
      const ended = new Promise((done) => {
        let over = false
        const end = (result) => {
          if (over) return
          over = true
          if (child.pid !== undefined) running.delete(child.pid)
          results[index] = { ...result, ms: system.now() - began }
          free(index)
          progress()
          done()
          wake?.()
        }
        child.on('error', () => end({ code: null, signal: null, error: true }))
        child.on('exit', (code, sig) => end({ code, signal: sig }))
      })
      if (child.pid !== undefined) running.set(child.pid, ended)
      progress()
    }
    // each group's own lease: asked for at once, in list order; a group starts as soon as its lease is granted
    const ask = (index) =>
      Promise.resolve()
        .then(() => system.acquire({ ...GROUP_LEASE, what: groups[index], abort: abort.signal }))
        .then(
          (lease) => {
            held.set(index, lease.id)
            if (stopped) return free(index)
            try {
              start(index, { SAEN_LEASE: lease.id, SAEN_CPUS: String(lease.cpu.grant), SAEN_MEM_GB: gb(lease.mem.grant) })
            } catch {
              refuse(index, { code: null, signal: null, error: true, ms: 0 })
            }
          },
          (error) => stopped || (system.err(`${NAME}: ${groups[index]} got no lease (${why(error)})\n`), refuse(index, { refused: true, ms: 0 })),
        )
    if (own) groups.forEach((_, index) => asks.push(ask(index)))
    try {
      while (!stopped) {
        while (!own && !stopped && next < groups.length && running.size < at()) start(next++, share?.())
        show()
        if (shown === groups.length) break
        const waiting = woken()
        if (stopped) break
        await waiting
      }
      if (stopped) {
        await stopAll(running, system)
        await Promise.allSettled(asks)
        for (const index of [...held.keys()]) free(index)
        await Promise.allSettled(frees)
        if (cut !== null) {
          const wrote = writeCut(system.env().SAEN_CUT_FILE, cut.map((name) => `group:${name}`))
          const note = wrote ? '' : ', the cut file not written'
          system.out(`${NAME}: time limit: ${cut.length} of ${groups.length} groups cut${note}\n`)
          return wrote && results.every((r, i) => cut.includes(groups[i]) || passedOf(r)) ? 0 : 1
        }
        system.out(`${NAME}: stopped\n`)
        return 1
      }
    } finally {
      stopOff(), clearTimeout(timer)
    }
    await Promise.allSettled([...asks, ...frees])
    const [passed, ran] = [results.filter(passedOf).length, results.filter(ranOf).length]
    groups.forEach((name, i) => {
      const r = results[i]
      const ok = passedOf(r)
      const how = r.refused ? 'no lease' : r.error ? 'could not start' : r.signal !== null ? `signal ${r.signal}` : `exit ${r.code}`
      system.out(`${NAME}: ${name} ${ok ? 'passed' : `failed (${how})`} in ${minutes(r.ms)} minutes\n`)
    })
    system.out(`${NAME}: ${passed} of ${groups.length} groups passed\n`)
    if (ran < groups.length) system.out(`${NAME}: ${ran} of ${groups.length} named groups ran\n`)
    return passed === groups.length && ran === groups.length ? 0 : 1
  } finally {
    abort.abort()
    rmSync(folder, { recursive: true, force: true })
  }
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  if (args.length !== 0) {
    system.err(`${NAME}: this script takes no arguments\n${USAGE}\n`)
    return 2
  }
  try {
    const { top, commands, maxLoad } = readSettings(system.cwd())
    const groups = readGroups(top, commands.testGroups)
    const { at, share, own, line } = mode(system, maxLoad, groups.length)
    system.out(`${NAME}: ${line}\n`)
    return await runGroups({ system, top, command: commands.testGroup, groups, at, share, own })
  } catch (error) {
    if (error instanceof Stop) {
      system.err(`${NAME}: ${safeText(error.message)}\n`)
      return error.code
    }
    system.err(`${NAME}: an error: ${safeText(error instanceof Error ? error.message : String(error))}\n`)
    return 1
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

if (startedFromFile()) process.exitCode = await main(process.argv.slice(2))
