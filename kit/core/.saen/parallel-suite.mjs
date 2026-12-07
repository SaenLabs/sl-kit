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
// Exit codes: 0 every group passed; 1 a group failed, the group list was refused (no group ran), or the run was
// stopped; 2 arguments were given, or the script was not started from its file; 3 the settings are in error, or
// commands.testGroups or commands.testGroup is missing, blank or holds {story} or {port} (nothing ran).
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
// cannot be read mid-run keeps the last K). WITHOUT ONE (or when SAEN_LEASE names no live lease of this user, or the
// broker throws: one line on stderr says so), decided once: with the one-minute load average divided by the number
// of CPUs (os.availableParallelism()) under workers.maxLoad, parallel, with up to K = min(groups, max(1, floor(CPUs
// / 4))) groups at once; else serial; the load is not read again. SAEN_SERIAL can only make a run serial. One line
// says which and why.
//
// EACH GROUP runs commands.testGroup with /bin/bash -c in the top folder, with no input, with SAEN_GROUP set to its
// name and the caller's environment otherwise (without git's GIT_* variables). Its stdout and stderr go to one file
// in a new private folder in the temp folder (folder 0700, file 0600). The groups stay in the caller's process group,
// so full-check.mjs's memory limit and its stop reach them. Every group runs: a failure does not stop the others.
//
// THE OUTPUT is the same in both modes but for the mode line and the minutes: each group's output whole, in list
// order, once it and every group before it have ended, under `parallel-suite: ── <name> ──`; then one line per
// group, `<name> passed in <m.m> minutes` or `<name> failed (exit <n> | signal <s>) in <m.m> minutes`; then
// `<p> of <g> groups passed`. The exit code comes only from each group's exit code, never from its output; a group
// ended by a signal failed. The private folder is deleted at the end.
//
// A STOP. SIGTERM, SIGINT or SIGHUP to this script: no further group starts; every running group's shell and the
// processes under it (read with /bin/ps, only those in this script's process group) get SIGTERM; after up to 10
// seconds any left get SIGKILL. It prints `parallel-suite: stopped`, deletes the private folder and exits 1.
//
// WHAT THIS DOES NOT COVER. It writes no pass record: the local gate writes it from commands.verifyPr's exit code.
// That the groups together run every test is the repo's to prove. Each group's runner picks its own worker count,
// so K groups can start more workers than there are CPUs. A process under a group that left this script's process
// group, or whose parent ended before the stop, is not found by the stop. Linux and macOS only (/bin/bash, /bin/ps,
// POSIX file modes).
//
// Importing this file runs nothing. It exports SYSTEM and main; a test passes its own system to main (the load, the
// CPU count and grantOf), and no option, variable or setting can swap it.
import { spawn, spawnSync } from 'node:child_process'
import { closeSync, constants, mkdtempSync, chmodSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { availableParallelism, loadavg, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { grantOf } from './broker.mjs'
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
  now: () => Date.now(),
  out: (data) => process.stdout.write(data),
  err: (text) => process.stderr.write(text),
  stopWaitMs: 10_000,
  /** Calls `act` on SIGINT, SIGTERM and SIGHUP; returns a function that stops that. */
  onSignal: (act) => (SIGNALS.forEach((signal) => process.on(signal, act)), () => SIGNALS.forEach((signal) => process.off(signal, act))),
})

class Stop extends Error {}
const fail = (code, why) => { throw Object.assign(new Stop(why), { code }) } // prettier-ignore
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const minutes = (ms) => (ms / 60_000).toFixed(1)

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

/** { at: how many groups at once, a function read before each group, or a number; line: the mode line }. */
function mode(system, maxLoad, groups) {
  if (system.env().SAEN_SERIAL === '1') return { at: 1, line: 'serial (SAEN_SERIAL=1)' }
  const lease = system.env().SAEN_LEASE
  if (lease !== undefined) {
    try {
      const first = system.grantOf(lease)
      if (first === null) system.err(`${NAME}: SAEN_LEASE names no live lease of this user; it is ignored\n`)
      else {
        let last = Math.max(1, Math.floor(first.cpu / 4))
        const at = () => {
          let grant = null
          try { grant = system.grantOf(lease) } catch { /* the last K stays */ } // prettier-ignore
          const now = grant === null ? last : Math.max(1, Math.floor(grant.cpu / 4))
          if (now !== last) system.out(`${NAME}: now ${leaseLine(now, grant.cpu)}\n`)
          return (last = now)
        }
        return { at, line: leaseLine(Math.min(groups, last), first.cpu) }
      }
    } catch (error) {
      system.err(`${NAME}: the broker cannot answer (${why(error)}); the load decides\n`)
    }
  }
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

/** Runs the groups `at` at a time; returns the exit code. */
async function runGroups(ctx) {
  const { system, top, command, groups } = ctx
  const at = typeof ctx.at === 'function' ? ctx.at : () => ctx.at
  const folder = mkdtempSync(join(tmpdir(), 'saen-parallel-suite-'))
  try {
    chmodSync(folder, 0o700)
    const results = new Array(groups.length)
    const running = new Map() // shell pid -> the promise of its end
    let next = 0
    let shown = 0
    let stopped = false
    let wake
    const woken = () => new Promise((done) => (wake = done))
    const stopOff = system.onSignal(() => {
      stopped = true
      wake?.()
    })
    const show = () => {
      while (shown < groups.length && results[shown] !== undefined) {
        system.out(`${NAME}: ── ${groups[shown]} ──\n`)
        system.out(readFileSync(join(folder, `${shown}.log`)))
        shown += 1
      }
    }
    const start = (index) => {
      const file = join(folder, `${index}.log`)
      const fd = openSync(file, NEW_FILE, 0o600)
      const began = system.now()
      let child
      try {
        child = spawn('/bin/bash', ['-c', command], { cwd: top, env: commandEnv({ SAEN_GROUP: groups[index] }), stdio: ['ignore', fd, fd] })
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
          done()
          wake?.()
        }
        child.on('error', () => end({ code: null, signal: null, error: true }))
        child.on('exit', (code, sig) => end({ code, signal: sig }))
      })
      if (child.pid !== undefined) running.set(child.pid, ended)
    }
    try {
      while (!stopped) {
        while (!stopped && next < groups.length && running.size < at()) start(next++)
        show()
        if (shown === groups.length) break
        const waiting = woken()
        if (stopped) break
        await waiting
      }
      if (stopped) {
        await stopAll(running, system)
        system.out(`${NAME}: stopped\n`)
        return 1
      }
    } finally {
      stopOff()
    }
    let passed = 0
    groups.forEach((name, i) => {
      const r = results[i]
      const ok = !r.error && r.signal === null && r.code === 0
      if (ok) passed += 1
      const how = r.error ? 'could not start' : r.signal !== null ? `signal ${r.signal}` : `exit ${r.code}`
      system.out(`${NAME}: ${name} ${ok ? 'passed' : `failed (${how})`} in ${minutes(r.ms)} minutes\n`)
    })
    system.out(`${NAME}: ${passed} of ${groups.length} groups passed\n`)
    return passed === groups.length ? 0 : 1
  } finally {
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
    const { at, line } = mode(system, maxLoad, groups.length)
    system.out(`${NAME}: ${line}\n`)
    return await runGroups({ system, top, command: commands.testGroup, groups, at })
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
