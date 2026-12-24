#!/usr/bin/env node
// stack-doctor.mjs: runs the repo's own stack doctor hook, commands.stackDoctor, for one stack.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and opt-in.mjs (the settings and the repo), and it starts one process at most: the repo's
// own hook text, as `/bin/bash -c <text>`. What the hook checks, and what it does about it, is the repo's. A repo
// that has not set commands.stackDoctor gets one line and nothing runs. The kit holds no container tool call: a repo
// that wants a port check copies the stack-port-check recipe into its hook.
//
//   node .saen/stack-doctor.mjs [--stack <n>]
//
// <n> is 1 to 3 digits. Nothing else is read from the command line: any other argument, a second --stack, an
// option that no longer exists (`--ports` is one) or a value that is not 1 to 3 digits is exit 2 before anything runs.
//
// THE HOOK is commands.stackDoctor as HEAD's .saen/process.json has it (a change on disk is not read). It runs once,
// in the repo's top folder, from the working folder's repo, with the input closed and its output kept for this
// script: `{stack}` in its text replaced by <n> (digits only; the pool's own name of stack <n>, letters, digits, _
// and -, when broker-stacks.mjs's pool has one: story 113.7), and SAEN_STACK_ID=<n> in its environment. Without
// --stack the environment has no SAEN_STACK_ID (an inherited one is removed), and a hook text that holds `{stack}`
// is exit 2: `commands.stackDoctor uses {stack}; give --stack <n>`.
// PROD (118.12, prod-guard.mjs): with a machine file, the hook gets SAEN_PROTECTED_PORTS and SAEN_PROTECTED_CONTAINERS
// (comma lists of its protected ports and containers; never inherited), so what it stops can leave them alone. It is not run, exit 1 with one line, for a
// stack whose name is a protected container, or while the machine file is missing or bad once seen.
//
// THE LIMITS. The hook leads its own process group. After 300 s the group gets SIGTERM, and SIGKILL 10 s later (also
// when the leader is gone and a member is not); the line then says `timed out after 300 s`. A SIGINT, SIGTERM or
// SIGHUP to this script stops the group the same way. The output is kept in memory as its last 1 MiB, and when the
// hook ends on its own, a process that kept its output open is not waited for beyond 1 s.
//
// WHAT IT PRINTS. Success: `stack-doctor: ok` (with ` (stack <n>)`), on stdout. A hook that ends non-zero, ends on a
// signal, cannot start or was stopped is a finding, on stdout: `stack-doctor: commands.stackDoctor failed (exit <c>)`
// (<c> is 127 when it cannot start, 128 and the signal number when a signal ended it; `timed out after 300 s` or
// `interrupted by <signal>` stands in for `exit <c>`), then the last 20 lines of its output, each indented by two
// spaces and cut at 1000 characters. Every printed value has its control characters and direction marks escaped.
//
// Exit codes: 0 ok, or nothing to check; 1 a finding; 2 bad arguments, or a hook that needs --stack; 3 the settings
// at HEAD are in error (each error is printed), the folder is no repo, or this is not Linux or macOS.
//
// Importing this file runs nothing. It exports SYSTEM, main and keepTail, for its tests; a test passes its own
// system to main, and nothing else can swap it: no option, variable or setting.
import { spawn } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { constants as osConstants } from 'node:os'
import { basename, isAbsolute } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { repoOf } from './broker-log.mjs'
import { list as poolStacks } from './broker-stacks.mjs'
import { openRepo, readCommitSettings } from './opt-in.mjs'
import { isProtectedContainer, machineOf, unsure } from './prod-guard.mjs'
import { safeText } from './run-ledger.mjs'

const NAME = 'stack-doctor'
const USAGE = 'usage: node .saen/stack-doctor.mjs [--stack <n>]'
const LIMIT_MS = 300_000
const KILL_AFTER_MS = 10_000
const GRACE_MS = 1_000 // after the hook ends, the most it waits for its output to close
const OUTPUT_LIMIT = 1024 * 1024
const SHOWN_LINES = 20
const LINE_LIMIT = 1000
const STACK = /^\d{1,3}$/ // without the m flag, $ never matches before a line break
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']

/** What fn returns, or `otherwise` when it throws. */
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
/** A refusal with its exit code; `lines` is what is printed on stderr, each after `stack-doctor: `. */
class Refused extends Error {
  constructor(exit, ...lines) { super(lines.join('\n')); this.exit = exit; this.lines = lines }
}

/** Everything this script asks of the system. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  cwd: () => process.cwd(),
  env: () => process.env,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  repo: (cwd) => openRepo(cwd),
  settings: (top) => readCommitSettings('HEAD', top),
  /** The pool's own name of this repo's stack n (broker-stacks.mjs list), or null when the pool has none. */
  stackName: (top, n) => {
    try {
      const repo = repoOf(top).repo
      return poolStacks().find((one) => one.repo === repo && String(one.stack) === n)?.name ?? null
    } catch { return null }
  },
  /** The one place a process starts: an argument list, never a shell (the hook's own `bash -c` is its program). */
  spawn: (program, args, options) => spawn(program, args, options),
  kill: (pid, signal) => process.kill(pid, signal),
  /** Calls fn after ms; returns the function that cancels it. */
  timer: (fn, ms) => { const t = setTimeout(fn, ms); return () => clearTimeout(t) },
  /** Calls handler(name) on a SIGINT, SIGTERM or SIGHUP to this script; returns the function that stops it. */
  onSignals: (handler) => {
    const listeners = SIGNALS.map((name) => [name, () => handler(name)])
    for (const [name, listener] of listeners) process.on(name, listener)
    return () => { for (const [name, listener] of listeners) process.off(name, listener) }
  },
})

// ── the output kept ──────────────────────────────────────────────────────────

/**
 * The last `limit` bytes of what is pushed: push(chunk), bytes() (a Buffer of at most `limit`), held() (the bytes in
 * memory, less than `limit` and the size of one chunk).
 */
export function keepTail(limit) {
  const chunks = []
  let size = 0
  return {
    push(chunk) {
      let bytes = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      if (bytes.length > limit) bytes = Buffer.from(bytes.subarray(bytes.length - limit)) // a copy: the rest is freed
      chunks.push(bytes)
      size += bytes.length
      while (chunks.length > 1 && size - chunks[0].length >= limit) size -= chunks.shift().length
    },
    held: () => size,
    bytes: () => { const all = Buffer.concat(chunks); return all.subarray(Math.max(0, all.length - limit)) },
  }
}

/** The last lines of the kept output, each cut and escaped for printing. */
function lastLines(bytes) {
  const lines = new TextDecoder('utf-8').decode(bytes).split(/\r\n|\r|\n/)
  if (lines.at(-1) === '') lines.pop()
  return lines.slice(-SHOWN_LINES).map((line) => safeText(line.length > LINE_LIMIT ? `${line.slice(0, LINE_LIMIT)}...` : line))
}

// ── running the hook ─────────────────────────────────────────────────────────

/**
 * Runs the hook text in its own process group: a promise of { code, output, timedOut, signal }. `code` is the hook's
 * exit code (128 and the signal number for a signal, 127 when it cannot start); `timedOut` is true when the limit
 * stopped it; `signal` names the signal this script got that stopped it, else null.
 */
function runHook(text, cwd, env, system) {
  return new Promise((done) => {
    const tail = keepTail(OUTPUT_LIMIT)
    const cancels = new Set()
    const state = { code: null, timedOut: false, signal: null, stopping: false, killed: false, exited: false, finished: false }
    let child = null
    let stopSignals = () => {}
    const later = (fn, ms) => cancels.add(system.timer(fn, ms))
    const finish = () => {
      if (state.finished) return
      state.finished = true
      for (const cancel of cancels) attempt(cancel)
      attempt(stopSignals)
      for (const stream of [child?.stdout, child?.stderr]) attempt(() => stream.destroy())
      attempt(() => child.unref())
      done({ code: state.code ?? 127, output: tail.bytes(), timedOut: state.timedOut, signal: state.signal })
    }
    try {
      child = system.spawn('/bin/bash', ['-c', text], { cwd, env, detached: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch {
      state.code = 127
      finish()
      return
    }
    const group = (signal) => attempt(() => system.kill(-child.pid, signal))
    const groupLeft = () => { try { system.kill(-child.pid, 0); return true } catch (error) { return error?.code === 'EPERM' } }
    /** SIGTERM to the group now, SIGKILL after 10 s (to what is left of it, also when its leader has ended). */
    const stop = (why) => {
      if (state.stopping) return
      state.stopping = true
      Object.assign(state, why)
      group('SIGTERM')
      later(() => {
        state.killed = true
        group('SIGKILL')
        later(finish, state.exited ? GRACE_MS : 2 * GRACE_MS)
      }, KILL_AFTER_MS)
    }
    for (const stream of [child.stdout, child.stderr]) {
      stream?.on('data', (chunk) => tail.push(chunk))
      stream?.on('error', () => {})
    }
    child.on('error', () => { state.code = 127; finish() })
    child.on('exit', (code, signal) => {
      state.exited = true
      state.code = code ?? 128 + (osConstants.signals[signal] ?? 0)
      if (state.stopping && !state.killed && groupLeft()) return // the SIGKILL timer is still to come
      later(finish, GRACE_MS) // 'close' ends it sooner, when nothing holds the output open
    })
    child.on('close', () => { state.code ??= 0; finish() })
    later(() => stop({ timedOut: true }), LIMIT_MS)
    stopSignals = system.onSignals((name) => stop({ signal: name })) ?? stopSignals
  })
}

// ── the command ──────────────────────────────────────────────────────────────

/** { stack: null | '<digits>' } for `` or `--stack <n>`; null for anything else. */
function parse(args) {
  if (!Array.isArray(args) || !args.every((arg) => typeof arg === 'string')) return null
  if (args.length === 0) return { stack: null }
  return args.length === 2 && args[0] === '--stack' && STACK.test(args[1]) ? { stack: args[1] } : null
}

/** Prints and returns the exit code. */
async function doctor(system, asked) {
  if (system.platform !== 'linux' && system.platform !== 'darwin') throw new Refused(3, 'this runs on Linux and macOS only')
  const repo = system.repo(system.cwd())
  if (repo?.ok !== true || typeof repo.top !== 'string') throw new Refused(3, String(repo?.error || 'the repo cannot be read'))
  const read = system.settings(repo.top)
  if (read?.ok !== true) throw new Refused(3, 'the settings at HEAD are in error:', ...(read?.errors ?? ['they cannot be read']).map((error) => `  ${String(error)}`))
  const hook = read.settings?.commands?.stackDoctor
  if (typeof hook !== 'string' || hook === '') {
    system.out(`${NAME}: nothing to check (commands.stackDoctor not set)\n`)
    return 0
  }
  if (asked.stack === null && hook.includes('{stack}')) throw new Refused(2, 'commands.stackDoctor uses {stack}; give --stack <n>')
  const env = { ...system.env() }
  delete env.SAEN_STACK_ID // only the argument sets it
  if (asked.stack !== null) env.SAEN_STACK_ID = asked.stack
  // `{stack}` is the pool's own name of the stack when it has one (t3), as in the stack commands (story 113.7 M4)
  const named = asked.stack === null ? null : attempt(() => system.stackName?.(repo.top, asked.stack) ?? null)
  const label = typeof named === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(named) ? named : asked.stack
  // PROD (118.12): never for a protected container's stack, nor while the machine file is unsure; the hook gets the lists
  const machine = machineOf(system)
  if (unsure(machine)) throw new Refused(1, `${machine.reason}; commands.stackDoctor was not run`)
  if (label !== null && isProtectedContainer(label, machine)) throw new Refused(1, `stack ${label} is a protected container (the machine file); commands.stackDoctor was not run`)
  delete env.SAEN_PROTECTED_PORTS, delete env.SAEN_PROTECTED_CONTAINERS // only the machine file sets them
  if (machine.state === 'ok') Object.assign(env, { SAEN_PROTECTED_PORTS: machine.protected.ports.join(','), SAEN_PROTECTED_CONTAINERS: machine.protected.containers.join(',') })
  const text = asked.stack === null ? hook : hook.replaceAll('{stack}', label)
  const ran = await runHook(text, repo.top, env, system)
  if (ran.code === 0 && !ran.timedOut && ran.signal === null) {
    system.out(`${NAME}: ok${asked.stack === null ? '' : ` (stack ${asked.stack})`}\n`)
    return 0
  }
  const how = ran.timedOut ? `timed out after ${LIMIT_MS / 1000} s` : ran.signal !== null ? `interrupted by ${ran.signal}` : `exit ${ran.code}`
  system.out(`${NAME}: commands.stackDoctor failed (${how})\n`)
  for (const line of lastLines(ran.output)) system.out(`  ${line}\n`)
  return 1
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  }
  try {
    return await doctor(system, asked)
  } catch (error) {
    if (error instanceof Refused) for (const line of error.lines) system.err(`${NAME}: ${safeText(line)}\n`)
    else system.err(`${NAME}: an error: ${safeText(error instanceof Error ? error.message : String(error))}\n`)
    return error instanceof Refused ? error.exit : 3
  }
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
