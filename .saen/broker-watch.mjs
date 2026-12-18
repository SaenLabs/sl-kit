// broker-watch.mjs: what Docker changed while a quiet run lived.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs; it
// has no command line. It uses Node built-ins and starts only docker (`docker events` and `docker version`), each
// from a list of arguments and never through a shell, with the environment broker-caps.mjs gives docker (the
// variables that find the user's session and docker, and LC_ALL=C). Importing it runs nothing; the system argument
// of each function is for tests.
//
// THE WATCH: a run with `--quiet docker` keeps containers still while it runs (broker-names.mjs), but another
// session can still start or stop one, and a browser then fails with ERR_NETWORK_CHANGED. watchDocker follows
// `docker events --format '{{json .}}' --filter type=network --filter type=container` for the run's lease and keeps
// network connect, disconnect, create and destroy and container start, stop and die; every other event is ignored.
// Each kept event is one line `{ time, type, action, name }` (time in ISO form, name the container's or the
// network's) in `<state folder>/quiet/<lease id>.jsonl`, mode 0600 (run-ledger.mjs's appendLine), and one line on
// stderr: `broker: docker changed during quiet run '<what>': <type> <action> <name>`. At most PRINT_MAX lines in
// each window of WINDOW_MS; the rest are recorded and summed up in one line when the window ends.
// OLD QUIET FILES: when a watch starts, each `quiet/<uuid>.jsonl` older than KEEP_DAYS (7) days whose lease is not
// live (no `leases/<uuid>.json` of a process that still runs, identity as broker.mjs) is removed. A live lease's file
// stays at any age; a link (never followed), a file of another user and any other name are left alone.
// DOCKER MISSING, THE DAEMON DOWN, OR NO ANSWER: `docker version` must answer within START_MS; otherwise, or when
// `docker events` ends before stop(), one line says the watch is off or stopped and why, and the run goes on: the
// watch never fails a run and never throws.
//
//   watchDocker(lease, system, scope)  starts the watch for a lease ({ id, what }): { stop() }. stop() ends both docker
//                                processes (their own PIDs only), prints a summary still owed and is safe to repeat.
//                                scope (optional, 1.9.5 story 116.6): { skips(event) }; a kept event for which skips
//                                answers true (event { time, type, action, name, tags: { stack, project } }, tags the
//                                saen.stack and com.docker.compose.project labels) is neither recorded nor printed: an
//                                event of a pool stack a stack-bound holder does not use (broker-names.mjs STACK-BOUND)
//   eventsOf(leaseId, system)    the events recorded for a lease, oldest first ([] when none or unreadable)
//   statusLines(leases, system)  one line per lease with `quiet` holding docker: how many events and the last one,
//                                for `broker.mjs status`
//   SYSTEM                       broker-caps.mjs's system and what the watch needs besides (identity(pid) as
//                                run-ledger.mjs, lstat(path)). A system without some of these (broker.mjs's own) gets
//                                them from here
import { spawn } from 'node:child_process'
import { lstatSync, readdirSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { SYSTEM as CAPS_SYSTEM } from './broker-caps.mjs'
import { appendLine, identity, openState, safeText } from './run-ledger.mjs'

const NAME = 'broker'
const START_MS = 10_000
const WINDOW_MS = 10_000
const PRINT_MAX = 20
const MAX_PENDING = 1024 * 1024 // bytes of a line not ended yet
const KEPT = Object.freeze({ network: ['connect', 'disconnect', 'create', 'destroy'], container: ['start', 'stop', 'die'] })
const EVENTS = ['events', '--format', '{{json .}}', '--filter', 'type=network', '--filter', 'type=container']
const VERSION = ['version', '--format', '{{.Server.Version}}']
// the environment broker-caps.mjs gives systemctl and docker (its toolEnv)
const TOOL_ENV = ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT']
const LEASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const QUIET_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/
const KEEP_MS = 7 * 24 * 3600 * 1000
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => (error instanceof Error ? error.message : String(error))
const recordOf = (id) => `quiet/${id}.jsonl`
const live = new Set() // the docker children started here: ended with this process even when stop() never came
let hooked = false
// A child whose spawn failed has no PID until its 'error' comes; node's kill() then signals PID 0, the whole process
// group (this broker and whoever started it). Only a child with a PID of its own is ever signalled.
const endChild = (child) => Number.isSafeInteger(child?.pid) && child.pid > 0 && attempt(() => child.kill('SIGTERM'))
const endLive = () => live.forEach(endChild)

export const SYSTEM = Object.freeze({
  ...CAPS_SYSTEM,
  wall: () => Date.now(),
  identity: (pid) => identity(pid, CAPS_SYSTEM),
  lstat: (path) => lstatSync(path, { throwIfNoEntry: false }),
  timer: (ms, done) => clearTimeout.bind(null, setTimeout(done, ms).unref()),
  /** docker with a list of arguments, no shell, stdout piped: a child (stdout, kill, 'error' and 'exit' events). */
  dockerChild: (args, env, timeout) => {
    const child = spawn('docker', args, { env, stdio: ['ignore', 'pipe', 'ignore'], shell: false, ...(timeout && { timeout }) })
    if (!hooked) [hooked] = [true, process.once('exit', endLive)]
    live.add(child)
    child.on('exit', () => live.delete(child)).on('error', () => live.delete(child))
    child.unref() // a watch never keeps the broker alive
    child.stdout.unref?.()
    return child
  },
})

const withDefaults = (system) => (system === SYSTEM ? SYSTEM : { ...SYSTEM, ...system })
function toolEnv(system) {
  const env = attempt(() => system.env(), {}) ?? {}
  return Object.fromEntries([...TOOL_ENV.filter((key) => typeof env[key] === 'string').map((key) => [key, env[key]]), ['LC_ALL', 'C']])
}

/** Whether a lease is live: its lease file names a process that still runs (or cannot be read), as broker.mjs says. */
function leaseLive(state, id, system) {
  const entry = attempt(() => JSON.parse(state.read(`leases/${id}.json`)?.toString() ?? 'null'))
  if (entry?.id !== id || !Number.isSafeInteger(entry.pid) || entry.pid <= 0) return false
  const now = attempt(() => system.identity(entry.pid), { is: 'cannot read' })
  return now.is === 'cannot read' || (now.is === 'running' && now.bootId === entry.bootId && now.start === entry.start)
}
/** Removes the old quiet files of leases that are not live. See the top of this file. Never throws. */
function sweepQuiet(state, own, system) {
  const folder = join(state.path, 'quiet')
  const stat = attempt(() => system.lstat(folder))
  if (!stat?.isDirectory?.() || stat.uid !== state.uid) return // missing, a link or another's: left alone
  for (const name of attempt(() => readdirSync(folder), [])) {
    const id = name.match(QUIET_FILE)?.[1]
    if (id === undefined || id === own) continue
    const path = join(folder, name)
    const file = attempt(() => system.lstat(path))
    if (!file?.isFile?.() || file.uid !== state.uid || !(system.wall() - file.mtimeMs > KEEP_MS)) continue
    if (!leaseLive(state, id, system)) attempt(() => unlinkSync(path))
  }
}

/** A kept event of one `docker events` line as { time, type, action, name }, or null. */
function eventOf(line, system) {
  const event = attempt(() => JSON.parse(line))
  if (event === null || typeof event !== 'object') return null
  const [type, action] = [event.Type, event.Action]
  if (!KEPT[type]?.includes(action)) return null
  const attributes = event.Actor?.Attributes ?? {}
  const named = typeof attributes.name === 'string' && attributes.name !== '' ? attributes.name : String(event.Actor?.ID ?? '?').slice(0, 12)
  const ms = Number.isFinite(event.timeNano) ? Math.floor(event.timeNano / 1e6) : Number.isFinite(event.time) ? event.time * 1000 : system.wall()
  const time = attempt(() => new Date(ms).toISOString()) ?? new Date(system.wall()).toISOString()
  const tag = (key) => (typeof attributes[key] === 'string' ? attributes[key].slice(0, 64) : undefined) // for scope.skips, never recorded
  return { time, type, action, name: named.slice(0, 256), tags: { stack: tag('saen.stack'), project: tag('com.docker.compose.project') } }
}

/** Starts the watch of a quiet run. See the top of this file. */
export function watchDocker(lease, given = SYSTEM, scope = null) {
  const system = withDefaults(given)
  const what = safeText(String(lease?.what ?? '?'))
  const say = (text) => attempt(() => system.err(`${NAME}: ${text}\n`))
  const head = `docker changed during quiet run '${what}'`
  let [ended, pending, printed, held, window, record] = [false, '', 0, 0, null, null]
  let [events, check] = [null, null]
  const children = () => [events, check].filter((child) => child !== null)
  const end = (text) => {
    if (ended) return
    ended = true
    if (text) say(`docker watch for quiet run '${what}' ${text}; the run goes on`)
    children().forEach(endChild)
    flush()
  }
  function flush() {
    attempt(() => window?.())
    window = null
    if (held > 0) say(`${head}: ${held} more event${held === 1 ? '' : 's'}, recorded in ${record ?? 'no file (not recorded)'}`)
    ;[printed, held] = [0, 0]
  }
  let state = null
  let unrecorded = null
  try {
    if (!LEASE_ID.test(String(lease?.id))) throw new Error('the lease has no id')
    state = openState(system)
    record = `${state.path}/${recordOf(lease.id)}`
    sweepQuiet(state, lease.id, system)
  } catch (error) {
    unrecorded = why(error)
  }
  const keep = (event) => {
    if (state !== null) {
      try {
        appendLine(state, recordOf(lease.id), event)
      } catch (error) {
        ;[state, unrecorded] = [null, why(error)]
      }
    }
    if (state === null && unrecorded !== null) {
      say(`the docker events of quiet run '${what}' cannot be recorded: ${safeText(unrecorded)}`)
      ;[unrecorded, record] = [null, null] // said once
    }
    if (printed < PRINT_MAX) {
      printed += 1
      say(`${head}: ${safeText(`${event.type} ${event.action} ${event.name}`)}`)
    } else held += 1
    window ??= system.timer(WINDOW_MS, flush)
  }
  const take = (chunk) => {
    if (ended) return
    const lines = `${pending}${chunk}`.split('\n')
    pending = lines.pop()
    if (pending.length > MAX_PENDING) pending = '' // never a real event
    for (const line of lines) {
      const event = line === '' ? null : eventOf(line, system)
      if (event === null || (typeof scope?.skips === 'function' && attempt(() => scope.skips(event) === true, false))) continue
      const { tags: _tags, ...kept } = event
      keep(kept)
    }
  }
  const failed = (error) => (error?.code === 'ENOENT' ? 'is off: docker is missing' : `is off: docker could not be started (${safeText(String(error?.code ?? 'an error'))})`)
  const env = toolEnv(system)
  try {
    events = system.dockerChild(EVENTS, env)
    events.stdout?.setEncoding?.('utf8')
    events.stdout?.on('data', take)
    events.on('error', (error) => end(failed(error)))
    events.on('exit', (code, signal) => end(`stopped: docker events ended (${signal ?? `exit ${code}`})`))
    check = system.dockerChild(VERSION, env, START_MS)
    const late = system.timer(START_MS + 1_000, () => end(`is off: docker gave no answer in ${START_MS / 1000} s`))
    check.on('error', (error) => (late(), end(failed(error))))
    check.on('exit', (code, signal) => {
      late()
      check = null
      if (signal !== null) end(`is off: docker gave no answer in ${START_MS / 1000} s`)
      else if (code !== 0) end(`is off: the docker daemon does not answer (docker version ended with exit ${code})`)
    })
  } catch (error) {
    end(failed(error))
  }
  return Object.freeze({ stop: () => end(null) })
}

/** The events recorded for a lease, oldest first. See the top of this file. */
export function eventsOf(leaseId, given = SYSTEM) {
  if (!LEASE_ID.test(String(leaseId))) return []
  const text = attempt(() => openState(withDefaults(given)).read(recordOf(leaseId)))
  if (text === null) return []
  return text.toString('utf8').split('\n').map((line) => attempt(() => JSON.parse(line)))
    .filter((one) => one !== null && typeof one === 'object' && ['time', 'type', 'action', 'name'].every((key) => typeof one[key] === 'string'))
}

/** The status lines of the live quiet runs of docker. See the top of this file. */
export function statusLines(leases, given = SYSTEM) {
  return (leases ?? []).filter((lease) => Array.isArray(lease?.quiet) && lease.quiet.includes('docker')).map((lease) => {
    const events = eventsOf(lease.id, given)
    const last = events.at(-1)
    const shown = last === undefined ? '' : ` (last: ${last.time} ${last.type} ${last.action} ${last.name})`
    return safeText(`  quiet docker '${lease.what}': ${events.length} docker event${events.length === 1 ? '' : 's'}${shown}`)
  })
}
