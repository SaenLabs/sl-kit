#!/usr/bin/env node
// workers.mjs: says whether an epic's coordinator may start one more builder now, and holds the machine for a heavy
// run started by hand, so that other sessions on this computer see it.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts git, the command `hold` is given (from a list of arguments, never through a
// shell) and, on macOS, the tools run-ledger.mjs uses to read a process (/bin/ps, /usr/sbin/sysctl).
//
//   node .saen/workers.mjs may-start --running <n> [--own <id>]...
//       whether builder number n+1 may start, n being the builders running now (0 to 64)
//   node .saen/workers.mjs hold [--what <label>] -- <command> [args]
//       writes a hold, runs the command, and releases the hold when it ends
//
// Exit codes: may-start: 0 yes, 1 no. hold: the command's exit code, 128 + the number of the signal that ended it,
// 127 when the command cannot be found, 126 when it cannot be started. Both: 2 bad arguments, or the script was not
// started from its file; 3 the settings are in error (may-start), or the system is neither Linux nor macOS.
//
// THE SETTINGS (opt-in.mjs): workers.max (1 to 8; 4) and workers.maxLoad (above 0, at most 1; 0.5), read from HEAD's
// committed copy (readCommitSettings), so an edit that is not committed cannot raise the cap.
//
// MAY-START. For builder n+1: over workers.max, `no: <n> builders run; workers.max is <max>`. Else it asks
// broker.mjs's snapshot whether a builder's minimum (1 CPU, 1 GB) fits in what is free now, the coordinator's own
// leases and holds added back: `yes: builder <n+1> of <max>; the broker has <c> CPUs and <m> GB free; ...` or `no: the
// broker cannot give builder <n+1> its minimum ...`, then a line per lease (`lease: <class> '<what>', <c> CPUs, <m>
// GB, for <m> min`), per live hold, and for the runs in line. Each hold takes its CPU off what the broker can grant.
// Before that, a run of class release, final or builder in the broker's queue that `--own` does not name (by lease id
// or label) comes first: `no: <n> runs wait ahead`, whatever is free; `nightly` waits do not count, nor do runs that
// wait for a name another run holds (broker-names.mjs canTake): the broker passes these over too.
// Without the broker (SAEN_BROKER=off; or it throws or cannot read its settings or this computer: one line on stderr
// says so), kit 1.6's rule: up to four, `yes: within four`; above four, yes only when the one-minute load average
// per CPU (the machine's, os.cpus()) is under workers.maxLoad and no hold counts, else `no: ...` and a line per
// reason: `load: <x> per CPU (<la> on <cpus> CPUs), limit <maxLoad>`, `hold: full check, repo <12 hex>, run <id>, for
// <m> min`, `hold: <what>, pid <pid>, for <m> min`, or `cannot tell: <why>`. `--own <id>` (repeatable) leaves out
// one of the coordinator's own runs: a lease id, a full-check run id (its lease's label), or a hold id local-gate.mjs
// or `hold` printed. It fails closed: a full-check run (without the broker) or a hold whose process cannot be read, a
// state folder or holds.jsonl that is a link, another user's or looser than 0600 (0700 a folder): `cannot tell`. A
// line that is neither a hold nor a release is skipped and counted (`bad lines skipped: <n>`).
//
// THE HOLDS. Two sources, both in run-ledger.mjs's state folder (`.saen-kit` in the home folder of the user record,
// or SAEN_STATE_DIR in tests), which every repo of this user shares:
//   1. full checks: with the broker, each one's final lease; without, checksGoing(): every run that could be going.
//   2. holds.jsonl: one JSON object per line, only ever added with run-ledger.mjs's appendLine. A line is
//      {"hold": <uuid>, "pid", "bootId", "start", "what", "since"} or {"released": <uuid>}. A hold counts while it has
//      no released line and its process has the same identity (run-ledger.mjs's identity(): PID, boot id, start
//      time); one whose process is gone (SIGKILL, a crash) is stale and never counts. A command's arguments are never
//      written. The writers: turn.mjs (`turn <name>` while it holds a turn), local-gate.mjs (`local gate verify`
//      around each run of commands.verifyPr) and `hold` here. The file grows by two lines a hold; at 64 MiB
//      run-ledger.mjs refuses to read it, and may-start says `cannot tell` above four until it is moved away.
//
// HOLD. It writes a hold `<what>` (`--what`: 1 to 64 ASCII letters, digits, space, `.`, `_`, `-`, `(` and `)`; `a run` when
// not given), prints its id on stderr (`workers: hold <id>`), runs the command in the working folder with this
// process's input, output and environment, sends SIGINT, SIGTERM and SIGHUP on to it by its PID, and writes the
// release when it ends. A hold that cannot be written never stops the command: one line on stderr says so.
//
// WHAT THIS DOES NOT COVER. Another OS user's runs are not seen (the state folder is per user; the load covers
// them). A heavy run started by hand outside the broker and `hold` is seen only through the load and the other leads.
// Two PID namespaces (a container and the host) sharing one state folder read each other's holds as stale, as
// turn.mjs says of itself. SIGKILL of `hold` leaves its command running with a hold that is stale. The lines of
// holds.jsonl are trusted as written: any process of this user may append a well-formed hold or release line (ending
// a live hold early, or holding the machine for as long as the process it names lives), so a hold is advisory.
//
// FOR THE OTHER KIT SCRIPTS. Importing this file runs nothing. It exports SYSTEM and main, for its tests (a test
// passes its own system: load, CPUs, memory, clock), and:
//   addHold(what, system)      writes a hold for this process and returns its id; throws when it cannot
//   releaseHold(id, system)    writes the release of that hold; throws when it cannot
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { constants as osConstants } from 'node:os'
import { basename, isAbsolute } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { canTake } from './broker-names.mjs'
import { snapshot } from './broker.mjs'
import { checksGoing, SYSTEM as CHECK_SYSTEM } from './full-check.mjs'
import { gitEnv, openRepo, readCommitSettings, SAFE_GIT } from './opt-in.mjs'
import { appendLine, identity, openState, safeText } from './run-ledger.mjs'

const NAME = 'workers'
const HOLDS = 'holds.jsonl'
const WITHIN = 4
const AHEAD = ['release', 'final', 'builder'] // the classes whose waits come before one more builder
const MAX_RUNNING = 64
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const RUN_ID = /^w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8}$/ // as full-check.mjs names a run
const WHAT = /^[A-Za-z0-9 ._()-]{1,64}$/
const HELD_WHAT = /^[A-Za-z0-9 ._()-]{1,128}$/ // what a writer may store: `turn ` and a turn's name is longer than 64
const USAGE = [
  'usage: node .saen/workers.mjs may-start --running <n> [--own <id>]...',
  '       node .saen/workers.mjs hold [--what <label>] -- <command> [args]',
].join('\n')

/** full-check.mjs's system (broker.mjs's within it). A test passes its own as an argument; nothing else can swap it. */
export const SYSTEM = CHECK_SYSTEM

class BadArguments extends Error {}
const why = (error) => (error instanceof Error ? error.message : String(error))
const minutes = (since, system) => Math.max(0, Math.floor((system.wall() - since) / 60_000))
const gb = (n) => String(Math.floor(n * 10 + 1e-9) / 10)

// ── the holds ────────────────────────────────────────────────────────────────

/** Writes a hold for this process. Returns its id; throws when it cannot be written. */
export function addHold(what, system = SYSTEM) {
  if (typeof what !== 'string' || !HELD_WHAT.test(what)) throw new Error('the hold has no good label')
  const me = identity(system.pid, system)
  if (me.is !== 'running') throw new Error(`this process cannot be read${me.why ? `: ${me.why}` : ''}`)
  const id = randomUUID()
  const line = { hold: id, pid: me.pid, bootId: me.bootId, start: me.start, what, since: system.wall() }
  appendLine(openState(system), HOLDS, line)
  return id
}

/** Writes the release of one hold; throws when it cannot be written. */
export function releaseHold(id, system = SYSTEM) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new Error('not a hold id')
  appendLine(openState(system), HOLDS, { released: id })
}

const isHold = (value) =>
  UUID.test(value?.hold ?? '') && Number.isSafeInteger(value.pid) && value.pid > 0 && typeof value.bootId === 'string' &&
  typeof value.start === 'string' && typeof value.what === 'string' && HELD_WHAT.test(value.what) && Number.isFinite(value.since)
const isRelease = (value) => UUID.test(value?.released ?? '') && Object.keys(value).length === 1

/** The holds of holds.jsonl that have no release: { holds, bad }. Throws when the file cannot be read safely. */
function readHolds(state) {
  const holds = new Map()
  const released = new Set()
  let bad = 0
  for (const line of (state.read(HOLDS) ?? '').toString().split('\n')) {
    if (line === '') continue
    let value = null
    try { value = JSON.parse(line) } catch { /* counted as bad below */ } // prettier-ignore
    if (isRelease(value)) released.add(value.released)
    else if (isHold(value) && !holds.has(value.hold)) holds.set(value.hold, value)
    else bad += 1
  }
  return { holds: [...holds.values()].filter((one) => !released.has(one.hold)), bad }
}

/** Every reason above four not to start one more, and the number of bad lines. */
function reasons(settings, own, system) {
  const found = []
  const la = system.loadavg()[0]
  const cpus = system.cpus()
  const perCpu = la / cpus
  if (!Number.isFinite(perCpu) || !(cpus > 0)) found.push('cannot tell: the load or the number of CPUs cannot be read')
  else if (!(perCpu < settings.workers.maxLoad)) {
    const shownLoad = Math.round(la * 100) / 100
    found.push(`load: ${perCpu.toFixed(2)} per CPU (${shownLoad} on ${cpus} CPUs), limit ${settings.workers.maxLoad}`)
  }
  try {
    for (const run of checksGoing(system)) {
      if (own.has(run.runId)) continue
      const where = `repo ${run.repoId.slice(0, 12)}, run ${run.runId}`
      if (run.going === 'yes') found.push(`hold: full check, ${where}, for ${run.start === null ? '?' : minutes(run.start, system)} min`)
      else found.push(`cannot tell: full check, ${where}: it cannot be read`)
    }
  } catch (error) {
    found.push(`cannot tell: the full checks: ${safeText(why(error))}`)
  }
  const { lines, bad } = holdLines(own, system)
  return { found: [...found, ...lines], bad, perCpu }
}

/** The live holds not in `own` as lines, the CPUs of the own ones (as the broker counts them), the bad lines. */
function holdLines(own, system) {
  const lines = []
  let [bad, ownCpu] = [0, 0]
  try {
    const read = readHolds(openState(system))
    bad = read.bad
    for (const hold of read.holds) {
      const now = identity(hold.pid, system)
      const live = now.is === 'running' && now.bootId === hold.bootId && now.start === hold.start
      if (own.has(hold.hold)) ownCpu += live || now.is === 'cannot read' ? (hold.cpu > 0 ? hold.cpu : 1) : 0
      else if (now.is === 'cannot read') lines.push(`cannot tell: the process of the hold ${hold.what} (pid ${hold.pid}) cannot be read`)
      else if (live) lines.push(`hold: ${hold.what}, pid ${hold.pid}, for ${minutes(hold.since, system)} min`)
    }
  } catch (error) {
    lines.push(`cannot tell: ${HOLDS}: ${safeText(why(error))}`)
  }
  return { lines, bad, ownCpu }
}

/** The broker's answer for builder `next`: { yes, lines, bad }. Throws when the broker cannot answer. */
function brokerAnswer(asked, next, max, system) {
  const { leases, queue, free } = snapshot(system)
  if (free === null) throw new Error('its settings or this computer cannot be read')
  const ahead = queue.filter((run) => AHEAD.includes(run.class) && canTake(run, { leases }).ok && !asked.own.has(run.id) && !asked.own.has(run.what)).length
  if (ahead > 0) return { yes: false, lines: [`no: ${ahead} runs wait ahead`], bad: 0 }
  const { lines: held, bad, ownCpu } = holdLines(asked.own, system)
  const [lines, room] = [[], { cpu: free.cpu + ownCpu, mem: free.mem }]
  for (const lease of leases) {
    if (asked.own.has(lease.id) || asked.own.has(lease.what)) {
      const used = system.memoryUse(lease) // the broker counts only the part of a grant not used yet
      room.cpu += lease.cpu.grant
      room.mem += Number.isFinite(used) ? Math.max(0, lease.mem.grant - used / 2 ** 30) : lease.mem.grant
    } else lines.push(`lease: ${lease.class} '${lease.what}', ${lease.cpu.grant} CPUs, ${gb(lease.mem.grant)} GB, for ${minutes(lease.since, system)} min`)
  }
  const yes = room.cpu >= 1 && room.mem >= 1 && !held.some((line) => line.startsWith('cannot tell'))
  const now = `${room.cpu} CPUs and ${gb(room.mem)} GB free`
  if (yes) return { yes, lines: [`yes: builder ${next} of ${max}; the broker has ${now}; a builder needs 1 CPU and 1 GB`], bad }
  const waits = queue.length === 0 ? [] : [`queue: ${queue.length} ${queue.length === 1 ? 'run waits' : 'runs wait'}`]
  return { yes, lines: [`no: the broker cannot give builder ${next} its minimum (1 CPU, 1 GB) now: ${now}`, ...lines, ...held, ...waits], bad }
}

// ── the commands ─────────────────────────────────────────────────────────────

/** HEAD's committed settings: { ok, settings } or { ok: false, errors }. */
function headSettings(system) {
  const repo = openRepo(system.cwd())
  if (!repo.ok) return { ok: false, errors: [repo.error] }
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
    cwd: repo.top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
    encoding: 'utf8',
    timeout: 30_000,
  })
  const head = (ran.stdout ?? '').trim()
  if (ran.status !== 0 || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(head)) return { ok: false, errors: ['git cannot read HEAD'] }
  return readCommitSettings(head, repo.top)
}

function mayStart(asked, system) {
  const read = headSettings(system)
  if (!read.ok) {
    for (const error of read.errors) system.err(`${NAME}: settings: ${safeText(error)}\n`)
    system.err(`${NAME}: the settings at HEAD are in error, so nothing may start above the default\n`)
    return 3
  }
  const { settings } = read
  const { max } = settings.workers
  const next = asked.running + 1
  if (next > max) return system.out(`no: ${asked.running} builders run; workers.max is ${max}\n`), 1
  if (system.env().SAEN_BROKER !== 'off') {
    try {
      const { yes, lines, bad } = brokerAnswer(asked, next, max, system)
      system.out(`${[...lines, ...(bad > 0 ? [`bad lines skipped: ${bad}`] : [])].map((line) => `${safeText(line)}\n`).join('')}`)
      return yes ? 0 : 1
    } catch (error) {
      system.err(`${NAME}: the broker cannot answer (${safeText(why(error))}); the rule without it decides\n`)
    }
  }
  if (next <= WITHIN) {
    system.out('yes: within four\n')
    return 0
  }
  const { found, bad, perCpu } = reasons(settings, asked.own, system)
  if (found.length === 0) system.out(`yes: builder ${next} of ${max}; load ${perCpu.toFixed(2)} per CPU, under ${settings.workers.maxLoad}; no hold\n`)
  else system.out(`no: builder ${next} is above four, and the machine is not free:\n${found.map((line) => `${line}\n`).join('')}`)
  if (bad > 0) system.out(`bad lines skipped: ${bad}\n`)
  return found.length === 0 ? 0 : 1
}

async function hold(asked, system) {
  let id = null
  try {
    id = addHold(asked.what, system)
    system.err(`${NAME}: hold ${id}\n`)
  } catch (error) {
    system.err(`${NAME}: the machine-wide hold could not be written: ${safeText(why(error))}\n`)
  }
  let child = null
  const onSignal = (signal) => {
    if (child !== null && child.exitCode === null && child.signalCode === null && Number.isSafeInteger(child.pid) && child.pid > 1) {
      try {
        process.kill(child.pid, signal) // its own PID only
      } catch {
        // it has ended already
      }
    }
  }
  for (const signal of SIGNALS) process.on(signal, onSignal)
  try {
    const [program, ...args] = asked.command
    const ended = await new Promise((done) => {
      try {
        child = spawn(program, args, { stdio: 'inherit', shell: false })
      } catch (error) {
        done({ error })
        return
      }
      child.on('error', (error) => done({ error }))
      child.on('exit', (code, signal) => done({ code, signal }))
    })
    if (ended.error) {
      const missing = ended.error.code === 'ENOENT'
      system.err(`${NAME}: the command could not be ${missing ? 'found' : 'started'} (${ended.error.code ?? 'an error'})\n`) // never its text
      return missing ? 127 : 126
    }
    return ended.signal ? 128 + (osConstants.signals[ended.signal] ?? 0) : ended.code
  } finally {
    for (const signal of SIGNALS) process.off(signal, onSignal)
    if (id !== null) {
      try {
        releaseHold(id, system)
      } catch (error) {
        system.err(`${NAME}: the hold ${id} could not be released: ${safeText(why(error))}\n`)
      }
    }
  }
}

/** The command and its options, or BadArguments. */
function parse([command, ...rest]) {
  if (command === 'may-start') {
    let running = null
    const own = new Set()
    for (let at = 0; at < rest.length; at += 2) {
      const [option, value] = [rest[at], rest[at + 1] ?? '']
      if (option === '--running' && running === null && /^(?:0|[1-9]\d{0,1})$/.test(value) && Number(value) <= MAX_RUNNING) running = Number(value)
      else if (option === '--own' && (RUN_ID.test(value) || UUID.test(value))) own.add(value)
      else throw new BadArguments()
    }
    if (running === null) throw new BadArguments()
    return { command, running, own }
  }
  if (command === 'hold') {
    let what = 'a run'
    let at = 0
    if (rest[0] === '--what') {
      if (!WHAT.test(rest[1] ?? '')) throw new BadArguments()
      what = rest[1]
      at = 2
    }
    if (rest[at] !== '--' || rest.length < at + 2 || rest[at + 1] === '') throw new BadArguments()
    return { command, what, program: rest.slice(at + 1) }
  }
  throw new BadArguments()
}

/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  let asked
  try {
    asked = parse(args)
  } catch {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`) // never a value
    return 2
  }
  if (system.platform !== 'linux' && system.platform !== 'darwin') {
    system.err(`${NAME}: this runs on Linux and macOS only\n`)
    return 3
  }
  if (asked.command === 'may-start') return mayStart(asked, system)
  return hold({ what: asked.what, command: asked.program }, system)
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it (`node <folder>`, or `node x` for
 * x.js); null when it was not started but imported. (As in local-gate.mjs.)
 */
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
if (started === 'file') {
  process.exitCode = await main(process.argv.slice(2))
} else if (started !== null) {
  process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`)
  process.exitCode = 2
}
