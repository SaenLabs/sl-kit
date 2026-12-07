#!/usr/bin/env node
// broker.mjs: shares this computer's CPUs and memory between the heavy runs started through it.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts only git (to read the settings), the command it is given and, on macOS,
// /bin/ps, /usr/sbin/sysctl and /usr/bin/vm_stat (and, through broker-caps.mjs, systemctl, systemd-run and docker),
// each from a list of arguments and never through a shell.
//
//   node .saen/broker.mjs run [--class release|final|builder|nightly] [--cpu <min>[-<max>]] [--mem <min>[-<max>]G]
//                             [--what <label>] [--needs <name>[,<name>]] [--quiet <name>] [--changes <name>] -- <command> [args]
//       waits for a lease of at least <min> CPUs and GB, runs the command with SAEN_LEASE, SAEN_CPUS, SAEN_MEM_GB set
//       and `{cpus}` in its arguments replaced by the CPUs granted, then frees the lease. Defaults: builder, --cpu 1-4,
//       --mem 1-4G (a minimum alone: a maximum of 4, or the minimum when more), --what the command's name. One line
//       on stderr when it waits, starts and ends; the command's exit code (128 + a signal that ended it; 127 not
//       found, 126 cannot start). SAEN_BROKER=off: says so (and which --needs, --quiet, --changes it does not hold),
//       runs the command directly (SAEN_CPUS and `{cpus}` the --cpu maximum as above, SAEN_MEM_GB the --mem maximum),
//       reads no settings and writes nothing. INSIDE A LEASE (SAEN_LEASE names a live lease
//       of this user, grantOf): no second lease; one line says so and the command runs directly within that grant
//       (SAEN_CPUS and `{cpus}` the --cpu maximum, at most the grant's CPUs; SAEN_MEM_GB likewise; SAEN_LEASE kept).
//       A SAEN_LEASE that names none is ignored with one line. --needs, --quiet, --changes: broker-names.mjs (NAMES.)
//   node .saen/broker.mjs status | release <id>    what runs, waits and is free, caps on or off | frees a lease
// Exit codes (status, release, run before its command): 0 done; 1 no such lease, or this process cannot be read;
// 2 bad arguments, an unknown class, a minimum above what the computer has beside the reserve, or not started from
// its file; 3 the settings at HEAD are in error (opt-in.mjs), its CPUs or memory cannot be read, or the system is
// neither Linux nor macOS. A reserve that leaves nothing of this computer is lowered, with one line, to leave 1 CPU
// and 1 GB.
//
// NO DAEMON: every `run` is its own broker. A lease is `leases/<id>.json` in run-ledger.mjs's state folder, mode 0600:
// { id, pid, bootId, start, class, what, cpu: { min, max, grant }, mem: { min, max, grant }, since, scope?, memCap? }; a
// waiting run has `leases/<id>.wait` (no grants or since; `arrival`). Either is free, and removed, once its process's
// identity (run-ledger.mjs) no longer matches. Each change there is made holding `leases/.lock` (O_EXCL; broker-names.mjs
// withLock says when a lock is taken over).
// FREE CPU: the machine's CPUs (os.cpus(), never a scope's quota) less broker.reserveCpu, the other grants and the
// live holds of holds.jsonl (each its `cpu`, or 1); with the one-minute load per CPU over workers.maxLoad, also less
// the load that these leave unexplained, but by at most half of the CPUs less the reserve. FREE MEMORY: MemAvailable
// (macOS: vm_stat) less broker.reserveMemGb and, per other lease, the part of its grant not used yet (broker-caps.mjs
// useOf; all of it when unread).
// THE QUEUE: class order (release, final, builder, nightly), then arrival. THE HEAD is the first waiting run that no
// name blocks; only it starts, when its minimum fits or, while no lease is live, with its minimum. A run behind it
// waits even when it would fit; a run that a name blocks is passed over. A waiting run looks again when the
// folder changes (a watch) and every WAKE_MS. SETTINGS (at HEAD, through opt-in.mjs): broker.reserveCpu (4 when not
// set), broker.reserveMemGb (8), broker.caps (auto), workers.maxLoad. LIVE CAPS (broker-caps.mjs, called from CAPS
// only): with them on, a lease of `run` records its systemd `scope` and its command starts in it (a lease taken through
// acquire() has none); under the lock, a run that waits and cannot fit, a lease that ends and a waiting run that leaves
// rebalance the grants of the runs in scopes for the head (give-back and raise-back).
//
// FOR THE OTHER KIT SCRIPTS. Importing this file runs nothing. The system argument of each function is for tests.
//   acquire(spec)   a promise of the lease. spec: { class, what, cpu: { min, max }, mem: { min, max }, abort (an
//                   AbortSignal), scoped and memCap (for `run`: its command starts in the scope; --mem given) }, all but
//                   class optional. It rejects with `exit` (1, 2, 3) set
//   release(id)     a promise: true when a lease (or a waiting entry) was removed
//   grantOf(id)     { cpu, mem } of a live lease, or null
//   snapshot()      { leases, queue, free, caps }; free is null when the settings cannot be read
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { loadavg, constants as osConstants } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { capsAvailable, machineCpus, rebalance, scopeOf, settle, startArgs, SYSTEM as CAPS_SYSTEM } from './broker-caps.mjs'
import * as NAMES from './broker-names.mjs'
import { readCommitSettings } from './opt-in.mjs'
import { identity, openState, SYSTEM as LEDGER_SYSTEM, safeText } from './run-ledger.mjs'

const NAME = 'broker'
const CLASSES = ['release', 'final', 'builder', 'nightly']
const DEFAULTS = Object.freeze({ reserveCpu: 4, reserveMemGb: 8, caps: 'auto' }) // for settings without the group
const GIB = 1024 ** 3
const DEFAULT_MAX = 4 // CPUs and GB
const WAKE_MS = 1_000
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ENTRY = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(json|wait)$/
const WHAT = /^[A-Za-z0-9 ._-]{1,64}$/
const CPU_ARG = /^(\d{1,4})(?:-(\d{1,4}))?$/
const MEM_ARG = /^(\d{1,5}(?:\.\d)?)(?:-(\d{1,5}(?:\.\d)?))?G$/
const BAD_CLASS = 'the class must be release, final, builder or nightly'
const USAGE = [
  'usage: node .saen/broker.mjs run [--class release|final|builder|nightly] [--cpu <min>[-<max>]] [--mem <min>[-<max>]G] [--what <label>] [--needs <name>[,<name>]] [--quiet <name>] [--changes <name>] -- <command> [args]',
  '       node .saen/broker.mjs status | release <id>',
].join('\n')
/** A refusal with its exit code; its message is safe to print. */
class Refused extends Error { constructor(exit, message) { super(message); this.exit = exit } }
/** What fn returns, or `otherwise` when it throws. */
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => (error instanceof Error ? error.message : String(error))
const tenth = (n) => Math.floor(n * 10 + 1e-9) / 10
const gb = (n) => String(tenth(n))
const sum = (list, of) => list.reduce((total, one) => total + of(one), 0)
const signalCode = (name) => 128 + (osConstants.signals[name] ?? 0)
const named = (given, fail) => { try { return NAMES.parseNames(given ?? {}) } catch (error) { throw fail(error.message) } }
/** broker-caps.mjs's system (env, memory, memoryUse, exec) and what this script needs besides. A test passes its own. */
export const SYSTEM = Object.freeze({
  ...CAPS_SYSTEM, loadWatch: NAMES.SYSTEM.loadWatch,
  wall: () => Date.now(),
  cpus: () => machineCpus(), // the machine's, never a scope's quota (R12)
  loadavg: () => loadavg(),
  settings: (cwd) => readCommitSettings('HEAD', cwd),
  identity: (pid) => identity(pid, LEDGER_SYSTEM),
  spawn: (program, args, env) => spawn(program, args, { env, stdio: 'inherit', shell: false }),
  /** Calls onChange(name) when the folder changes; returns the function that stops it. */
  watch: (dir, onChange, watcher = attempt(() => watch(dir, (_, name) => onChange(name)).on('error', () => {}))) => () => watcher?.close(),
  timer: (ms, done) => clearTimeout.bind(null, setTimeout(done, ms)),
  onSignals: (handler) => (SIGNALS.forEach((name) => process.on(name, handler)), () => SIGNALS.forEach((name) => process.off(name, handler))),
})

// ── the caps call point ──────────────────────────────────────────────────────
// broker-caps.mjs is called here and nowhere else: `state` says whether live caps are on (limits: null when the
// settings cannot be read), `scope` what a new lease records, `command` what it starts, `shift` (under the lock)
// rebalances and rewrites the leases it changed, `settle` (after the lock) says so and updates their containers.
const CAPS = Object.freeze({
  state: (limits, system) => capsAvailable(limits, system),
  scope: (caps, me) => (caps.on ? { scope: scopeOf(caps, me.id), ...(me.memCap ? { memCap: true } : {}) } : {}),
  command: (lease, command) => (lease.scope === undefined ? command : [...startArgs(lease), ...command]),
  shift: (view, where, system) => rebalance(view, system).map((change) => (writeEntry(where.dir, `${change.lease.id}.json`, change.lease), change)),
  settle: (changes, system) => settle(changes, system),
})

// ── settings and what the computer has ───────────────────────────────────────
function limitsOf(system, say = false) {
  const read = system.settings(system.cwd())
  if (!read.ok) throw new Refused(3, `the settings at HEAD are in error:\n${read.errors.map((e) => `  ${safeText(String(e))}`).join('\n')}`)
  const broker = { ...DEFAULTS, ...(read.settings.broker ?? {}) }
  const [cpus, memory] = [system.cpus(), system.memory()]
  if (!Number.isInteger(cpus) || cpus < 1 || memory === null) throw new Refused(3, 'the CPUs or the memory of this computer cannot be read')
  const totalGb = memory.total / GIB
  let { reserveCpu, reserveMemGb } = broker
  if (!Number.isInteger(reserveCpu) || reserveCpu < 0) throw new Refused(3, 'broker.reserveCpu must be a whole number, 0 or more')
  if (!Number.isFinite(reserveMemGb) || reserveMemGb < 0) throw new Refused(3, 'broker.reserveMemGb must be a number, 0 or more')
  // a reserve that leaves nothing of this computer is lowered to leave 1 CPU and 1 GB, for this run (R12)
  const lower = (key, was, now, of) => (say && system.err(`${NAME}: broker.${key} ${was} leaves none of this computer's ${of}; ${now} are kept free\n`), now)
  if (reserveCpu >= cpus) reserveCpu = lower('reserveCpu', reserveCpu, cpus - 1, `${cpus} CPUs`)
  if (reserveMemGb >= totalGb) reserveMemGb = lower('reserveMemGb', gb(reserveMemGb), Math.max(0, tenth(totalGb - 1)), `${gb(totalGb)} GB`)
  return { cpus, totalGb, reserveCpu, reserveMemGb, caps: broker.caps, maxLoad: read.settings.workers.maxLoad }
}
/** The ranges of a spec, checked against the room beside the reserve. */
function rangesOf(spec, limits) {
  const room = { cpu: limits.cpus - limits.reserveCpu, mem: tenth(limits.totalGb - limits.reserveMemGb) }
  const ranges = {}
  for (const part of ['cpu', 'mem']) {
    const { min = 1, max = Math.max(min, DEFAULT_MAX) } = spec[part] ?? {}
    const asked = `${spec.cpu?.min ?? 1} CPUs, ${gb(spec.mem?.min ?? 1)} GB`
    if (min > room[part]) throw new Refused(2, `the minimum (${asked}) is more than this computer has beside the reserve (${room.cpu} CPUs, ${gb(room.mem)} GB)`)
    if (!(min > 0) || !(max >= min) || (part === 'cpu' && !Number.isInteger(min))) throw new Refused(2, `the ${part} range must be above 0, its minimum first`)
    ranges[part] = { min, max: Math.max(min, part === 'cpu' ? Math.floor(Math.min(max, room.cpu)) : tenth(Math.min(max, room.mem))) }
  }
  return ranges
}

// ── the lease folder ─────────────────────────────────────────────────────────
/** The state folder (checked; with `make`, made 0700 when missing) and its leases folder. */
function folder(system, make) {
  let state = openState(system)
  const dir = join(state.path, 'leases')
  if (!make) return { state, dir }
  for (const path of [state.path, dir]) {
    attempt(() => mkdirSync(path, { mode: 0o700 })) // there already, or failed: the checks below say which
    if (path === state.path) state = openState(system) // checks it now that it is there
  }
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== system.uid || (stat.mode & 0o077) !== 0) throw new Error(`${dir} must be this user's own folder (mode 0700)`)
  return { state, dir }
}
/** True unless the entry's process is surely gone or another process now (identity as run-ledger.mjs). */
function alive(entry, system) {
  const now = system.identity(entry.pid)
  return now.is === 'cannot read' || (now.is === 'running' && now.bootId === entry.bootId && now.start === entry.start)
}
const isRange = (value, granted) => Number.isFinite(value?.min) && Number.isFinite(value.max) && (!granted || Number.isFinite(value.grant))
const isEntry = (value, id, granted) =>
  value?.id === id && Number.isSafeInteger(value.pid) && value.pid > 0 && typeof value.bootId === 'string' && typeof value.start === 'string' &&
  CLASSES.includes(value.class) && WHAT.test(value.what ?? '') && isRange(value.cpu, granted) && isRange(value.mem, granted)
/** The live leases and waiting entries, and the names of those whose process is gone. */
function readEntries(where, system) {
  const found = { leases: [], waits: [], stale: [] }
  if (!existsSync(where.dir)) return found
  for (const name of readdirSync(where.dir)) {
    const match = ENTRY.exec(name)
    if (match === null) continue // below: a file that is not this user's alone, or not JSON, is never counted
    const value = attempt(() => JSON.parse(where.state.read(`leases/${name}`)?.toString() ?? 'null'))
    const granted = match[2] === 'json'
    if (!isEntry(value, match[1], granted)) continue
    if (!alive(value, system)) found.stale.push(name)
    else (granted ? found.leases : found.waits).push(value)
  }
  return found
}
/** The CPUs the live holds of holds.jsonl take: each its `cpu`, or 1. */
function heldCpus(where, system) {
  const text = attempt(() => where.state.read('holds.jsonl')?.toString() ?? '', '') // workers.mjs reports a bad one
  const [holds, released] = [new Map(), new Set()]
  for (const line of text.split('\n')) {
    const value = attempt(() => JSON.parse(line))
    if (UUID.test(value?.released ?? '')) released.add(value.released)
    else if (UUID.test(value?.hold ?? '') && Number.isSafeInteger(value.pid) && value.pid > 0) holds.set(value.hold, value)
  }
  return sum([...holds.values()].filter((hold) => !released.has(hold.hold) && alive(hold, system)), (hold) => (Number.isFinite(hold.cpu) && hold.cpu > 0 ? hold.cpu : 1))
}
function freeOf(others, held, limits, system) {
  const cpuGranted = sum(others, (lease) => lease.cpu.grant)
  let cpu = limits.cpus - limits.reserveCpu - cpuGranted - held
  const load = system.loadavg()[0]
  const unexplained = Math.max(0, Math.ceil(load - cpuGranted - held - limits.reserveCpu))
  if (Number.isFinite(load) && load / limits.cpus > limits.maxLoad) cpu -= Math.min(unexplained, Math.floor((limits.cpus - limits.reserveCpu) / 2))
  const unused = (lease, used = system.memoryUse(lease)) => (Number.isFinite(used) ? Math.max(0, lease.mem.grant - used / GIB) : lease.mem.grant)
  const memory = system.memory()
  const mem = memory === null ? 0 : memory.available / GIB - limits.reserveMemGb - sum(others, unused)
  // short: what is missing below 0 (other work holds it), which a give-back must make too
  const raw = { cpu: Math.floor(cpu), mem: tenth(mem) }
  return { cpu: Math.max(0, raw.cpu), mem: Math.max(0, raw.mem), short: { cpu: Math.max(0, -raw.cpu), mem: Math.max(0, -raw.mem) } }
}
/** The head: the first waiting run (class, then arrival) that no name blocks. Only it may start or be given room. */
const headOf = (queue, leases) => queue.find((one) => NAMES.canTake(one, { leases }).ok) ?? null
const rank = (entry) => CLASSES.indexOf(entry.class)
const ordered = (waits) => [...waits].sort((a, b) => rank(a) - rank(b) || a.arrival - b.arrival || (a.id < b.id ? -1 : 1))
/** Writes a whole file: a draft, then a rename, so a reader never sees half of it. */
function writeEntry(dir, name, value) {
  const draft = join(dir, `.${randomUUID()}`)
  writeFileSync(draft, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
  renameSync(draft, join(dir, name))
}
function remove(dir, name) {
  try { return unlinkSync(join(dir, name)), true } catch (error) { if (error.code === 'ENOENT') return false; throw error }
}

/** Runs work() (synchronous) holding leases/.lock (broker-names.mjs withLock), and returns what it returns. */
const locked = (where, me, system, work) => NAMES.withLock(where.dir, me, system, (holder) => alive(holder, system), work)

// ── leases ───────────────────────────────────────────────────────────────────
/** One look, under the lock: { lease } when this run may start now, else { place }. */
function step(me, limits, caps, where, system) {
  const { leases, waits, stale } = readEntries(where, system)
  for (const name of stale) remove(where.dir, name)
  const free = freeOf(leases, heldCpus(where, system), limits, system)
  const queue = ordered([...waits.filter((one) => one.id !== me.id), me])
  // only the head starts: when its minimum fits or, while no lease is live, with its minimum however little seems free
  const head = headOf(queue, leases)
  if (head?.id === me.id && ((me.cpu.min <= free.cpu && me.mem.min <= free.mem) || leases.length === 0)) {
    const { arrival, memCap, scoped, ...rest } = me
    const grant = (part) => ({ ...me[part], grant: Math.max(me[part].min, Math.min(me[part].max, free[part])) })
    const lease = { ...rest, cpu: grant('cpu'), mem: grant('mem'), since: system.wall(), ...(scoped ? CAPS.scope(caps, me) : {}) }
    writeEntry(where.dir, `${me.id}.json`, lease)
    remove(where.dir, `${me.id}.wait`)
    return { lease }
  }
  if (!waits.some((one) => one.id === me.id)) writeEntry(where.dir, `${me.id}.wait`, me)
  return { place: queue.indexOf(me) + 1, blocked: NAMES.canTake(me, { leases }), changes: CAPS.shift({ leases, queue, free, caps, head }, where, system) }
}
/** Wakes a waiting run when the lease folder changes, or after WAKE_MS. */
function waker(dir, system) {
  let [changed, poke] = [false, null]
  // a change of the lock or a draft is not a change
  const stop = system.watch(dir, (name) => (typeof name !== 'string' || !name.startsWith('.')) && ((changed = true), poke?.()))
  const next = (abort) =>
    new Promise((done) => {
      if (changed || abort?.aborted) return done()
      const wake = () => (cancel(), (poke = null), abort?.removeEventListener('abort', wake), done())
      const cancel = system.timer(WAKE_MS, wake)
      poke = wake
      abort?.addEventListener('abort', wake)
    })
  return { next, clear: () => (changed = false), stop }
}
/** This process's identity, which a lease and the lock name. */
function self(system) {
  const me = system.identity(system.pid)
  if (me.is !== 'running') throw new Refused(1, 'this process cannot be read, so no lease can name it')
  return me
}
/** Waits for a lease and returns it. See the top of this file. */
export async function acquire(spec, system = SYSTEM) {
  if (!CLASSES.includes(spec?.class)) throw new Refused(2, BAD_CLASS)
  const what = spec.what ?? 'a run'
  if (!WHAT.test(what)) throw new Refused(2, 'the label must be 1 to 64 letters, digits, spaces, . _ or -')
  const limits = limitsOf(system, true)
  const caps = CAPS.state(limits, system)
  const { pid, bootId, start } = self(system)
  const me = { id: randomUUID(), pid, bootId, start, class: spec.class, what, ...rangesOf(spec, limits), ...named(spec.names, (m) => new Refused(2, m)), arrival: system.wall(), ...(spec.scoped ? { scoped: true } : {}), ...(spec.memCap ? { memCap: true } : {}) }
  const where = folder(system, true)
  const wake = waker(where.dir, system)
  const stopped = () => { if (spec.abort?.aborted) throw new Refused(1, 'stopped while it waited') }
  try {
    for (let [told, said] = [false, null]; ; told = true) {
      wake.clear()
      const got = await locked(where, me, system, () => step(me, limits, caps, where, system))
      if (got.lease) return got.lease
      CAPS.settle(got.changes, system)
      const line = got.blocked.ok ? `waits for ${me.cpu.min} CPUs and ${gb(me.mem.min)} GB (queue ${got.place})` : got.blocked.text
      if (got.blocked.ok ? !told : line !== said) system.err(`${NAME}: ${me.class} '${what}' ${(said = line)}\n`)
      stopped()
      await wake.next(spec.abort)
      stopped()
    }
  } catch (error) {
    // a waiting run that leaves: the room kept for it goes back, as when a lease ends
    const leave = () => (remove(where.dir, `${me.id}.wait`), caps.on ? CAPS.shift(view(system, limits, caps), where, system) : [])
    await locked(where, me, system, leave).then((changes) => CAPS.settle(changes, system), () => {})
    throw error
  } finally {
    wake.stop()
  }
}
/** Frees a lease, or a waiting entry. See the top of this file. */
export async function release(id, system = SYSTEM) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new Refused(2, 'not a lease id')
  const where = folder(system, false)
  if (!existsSync(where.dir)) return false
  const limits = attempt(() => limitsOf(system))
  const caps = CAPS.state(limits, system)
  let changes = []
  const freed = await locked(where, self(system), system, () => {
    const [lease, wait] = [`${id}.json`, `${id}.wait`].map((name) => remove(where.dir, name))
    if (lease && caps.on) changes = CAPS.shift(view(system, limits, caps), where, system)
    return lease || wait
  })
  CAPS.settle(changes, system)
  return freed
}
/** A live lease's grant: { cpu, mem }, or null. */
export function grantOf(id, system = SYSTEM) {
  if (typeof id !== 'string' || !UUID.test(id)) return null
  const value = attempt(() => JSON.parse(openState(system).read(`leases/${id}.json`)?.toString() ?? 'null'))
  return isEntry(value, id, true) && alive(value, system) ? { cpu: value.cpu.grant, mem: value.mem.grant } : null
}
function view(system, limits, caps = CAPS.state(limits, system)) {
  const where = folder(system, false)
  const { leases, waits } = readEntries(where, system)
  const [free, queue] = [limits === null ? null : freeOf(leases, heldCpus(where, system), limits, system), ordered(waits)]
  return { leases, queue, free, caps, head: headOf(queue, leases) }
}
/** What runs, what waits and what is free. See the top of this file. */
export function snapshot(system = SYSTEM) {
  const { leases, queue, free, caps } = view(system, attempt(() => limitsOf(system)))
  return { leases, queue, free: free === null ? null : { cpu: free.cpu, mem: free.mem }, caps }
}

// ── the commands ─────────────────────────────────────────────────────────────
/** Runs the command without a shell, passing signals on; returns its exit code. */
async function command([program, ...args], cpus, env, system) {
  let child = null
  // its PID only: a child whose spawn failed has none yet, and kill() would then signal PID 0, the whole group
  const off = system.onSignals((name) => Number.isSafeInteger(child?.pid) && child.pid > 0 && child.exitCode === null && child.signalCode === null && attempt(() => child.kill(name)))
  try {
    const ended = await new Promise((done) => {
      child = attempt(() => system.spawn(program, args.map((arg) => arg.replaceAll('{cpus}', String(cpus))), env))
      if (child === null) return done({ error: {} })
      child.on('error', (error) => done({ error })).on('exit', (code, signal) => done({ code, signal }))
    })
    const missing = ended.error?.code === 'ENOENT'
    const shown = safeText(String(ended.error?.code ?? 'an error')) // never the command's text
    if (ended.error) return system.err(`${NAME}: the command could not be ${missing ? 'found' : 'started'} (${shown})\n`), missing ? 127 : 126
    return ended.signal ? signalCode(ended.signal) : ended.code
  } finally {
    off()
  }
}
/** A --cpu or --mem maximum as asked: its maximum, else 4, or the minimum when more (R1). */
const maxOf = (range) => range?.max ?? Math.max(range?.min ?? 1, DEFAULT_MAX)
async function run(asked, system) {
  const env = system.env()
  if (env.SAEN_BROKER === 'off') {
    const dropped = Object.entries(asked.names ?? {}).flatMap(([kind, list]) => list.map((name) => `--${kind} ${name}`))
    system.err(`${NAME}: off (SAEN_BROKER=off), running directly${dropped.length > 0 ? `; not held: ${dropped.join(', ')}` : ''}\n`)
    const cpus = maxOf(asked.cpu)
    return command(asked.command, cpus, { ...env, SAEN_CPUS: String(cpus), SAEN_MEM_GB: gb(maxOf(asked.mem)) }, system)
  }
  const outer = env.SAEN_LEASE === undefined ? null : attempt(() => grantOf(env.SAEN_LEASE, system))
  const missing = outer === null ? null : await NAMES.outerMissing(env.SAEN_LEASE, asked.names, system) // names: the outer lease's only
  if (missing !== null) throw new Refused(2, `inside lease ${env.SAEN_LEASE}, which does not hold ${missing}: pass the names to the outer run`)
  if (outer !== null) { // inside a live lease: no second lease, the command runs within its grant (R12)
    const [cpus, mem] = [Math.min(maxOf(asked.cpu), outer.cpu), tenth(Math.min(maxOf(asked.mem), outer.mem))]
    system.err(`${NAME}: inside lease ${env.SAEN_LEASE}, running within its grant (${cpus} CPUs, ${gb(mem)} GB)\n`)
    return command(asked.command, cpus, { ...env, SAEN_CPUS: String(cpus), SAEN_MEM_GB: gb(mem) }, system)
  }
  if (env.SAEN_LEASE !== undefined) system.err(`${NAME}: SAEN_LEASE names no live lease of this user; it is ignored\n`)
  let [stop, signal] = [new AbortController(), null]
  const off = system.onSignals((name) => ((signal ??= name), stop.abort()))
  const spec = { class: asked.class, cpu: asked.cpu, mem: asked.mem, what: asked.what, names: asked.names, abort: stop.signal, scoped: true, memCap: asked.mem !== undefined }
  const lease = await acquire(spec, system).then((granted) => (off(), granted), (error) => (off(), { error }))
  if (!lease.error && signal !== null) await release(lease.id, system).catch(() => {}) // stopped as it was granted
  if (lease.error || signal !== null) return signal === null ? report(lease.error, system) : signalCode(signal)
  const { cpu, mem } = lease
  system.err(`${NAME}: ${lease.class} '${lease.what}' starts with ${cpu.grant} CPUs, ${gb(mem.grant)} GB\n`)
  let [code, watch] = [1, await NAMES.watchQuiet(lease, system)]
  try {
    const leaseEnv = { ...env, SAEN_LEASE: lease.id, SAEN_CPUS: String(cpu.grant), SAEN_MEM_GB: gb(mem.grant) }
    code = await command(CAPS.command(lease, asked.command), cpu.grant, leaseEnv, system)
  } finally {
    watch.stop(); await release(lease.id, system).catch((error) => system.err(`${NAME}: the lease ${lease.id} could not be freed (its process's end frees it): ${safeText(why(error))}\n`))
  }
  system.err(`${NAME}: ${lease.class} '${lease.what}' finished with exit ${code}\n`)
  return code
}
async function status(system) {
  let [code, limits] = [0, null]
  try { limits = limitsOf(system, true) } catch (error) { code = report(error, system) }
  const { leases, queue, free, caps } = view(system, limits)
  const minutes = (since) => `${Math.max(0, Math.floor((system.wall() - since) / 60_000))} min`
  const range = (part, unit) => `${unit === 'GB' ? gb(part.grant) : part.grant} ${unit} (${part.min}-${part.max})`
  const lines = [`caps: ${caps.on ? 'on' : 'off'} (${caps.reason})`]
  if (free !== null) {
    const load = system.loadavg()[0] / limits.cpus
    const of = `${limits.cpus} CPUs and ${gb(limits.totalGb)} GB; reserve ${limits.reserveCpu} CPUs and ${gb(limits.reserveMemGb)} GB`
    lines.push(`free: ${free.cpu} CPUs and ${gb(free.mem)} GB (of ${of}; load ${Number.isFinite(load) ? load.toFixed(2) : '?'} per CPU)`)
  }
  lines.push(`leases: ${leases.length}`, ...leases.map((one) => `  ${one.id}  ${one.class}  '${one.what}'  ${range(one.cpu, 'CPUs')}  ${range(one.mem, 'GB')}  pid ${one.pid}  for ${minutes(one.since)}`))
  lines.push(`queue: ${queue.length}`, ...queue.map((one, at) => `  ${at + 1}. ${one.id}  ${one.class}  '${one.what}'  needs ${one.cpu.min} CPUs and ${gb(one.mem.min)} GB  for ${minutes(one.arrival)}`))
  lines.push(...(await NAMES.statusOf(leases, system)))
  system.out(`${lines.map(safeText).join('\n')}\n`)
  return code
}
function report(error, system) {
  system.err(`${NAME}: ${error instanceof Refused ? error.message : safeText(why(error))}\n`)
  return error instanceof Refused ? error.exit : 1
}
/** The command and its options; throws a Refused(2) when they are badly shaped. */
function parse([name, ...rest]) {
  const bad = (message = 'the arguments are missing, unknown or badly shaped') => new Refused(2, message)
  if (name === 'status' && rest.length === 0) return { name }
  if (name === 'release' && rest.length === 1 && UUID.test(rest[0])) return { name, id: rest[0] }
  if (name !== 'run') throw bad()
  const asked = { name, class: 'builder', cpu: undefined, mem: undefined, what: undefined }
  const range = (match) => {
    if (match === null || !(Number(match[1]) > 0) || Number(match[2] ?? match[1]) < Number(match[1])) throw bad()
    return { min: Number(match[1]), max: match[2] === undefined ? undefined : Number(match[2]) }
  }
  let [seen, at] = [new Set(), 0]
  for (; rest[at] !== '--'; at += 2) {
    const [option, value] = [rest[at], rest[at + 1]]
    if (value === undefined || seen.has(option)) throw bad()
    seen.add(option)
    if (option === '--class' && CLASSES.includes(value)) asked.class = value
    else if (option === '--class') throw bad(BAD_CLASS)
    else if (option === '--cpu') asked.cpu = range(CPU_ARG.exec(value))
    else if (option === '--mem') asked.mem = range(MEM_ARG.exec(value))
    else if (option === '--what' && WHAT.test(value)) asked.what = value
    else if (['--needs', '--quiet', '--changes'].includes(option)) (asked.names ??= {})[option.slice(2)] = value
    else throw bad()
  }
  ;[asked.names, asked.command] = [named(asked.names, bad), rest.slice(at + 1)]
  if (asked.command.length === 0 || asked.command[0] === '') throw bad()
  asked.what ??= basename(asked.command[0]).replace(/[^A-Za-z0-9 ._-]/g, '_').slice(0, 64) || 'a run'
  return asked
}
/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  let asked
  try { asked = parse(args) } catch (error) { return system.err(`${NAME}: ${error.message}\n${USAGE}\n`), 2 } // never a value
  if (system.platform !== 'linux' && system.platform !== 'darwin') return report(new Refused(3, 'this runs on Linux and macOS only'), system)
  try {
    if (asked.name === 'status') return await status(system)
    if (asked.name === 'run') return await run(asked, system)
    const freed = await release(asked.id, system)
    return system.out(`${NAME}: ${freed ? 'released' : 'no lease'} ${asked.id}\n`), freed ? 0 : 1
  } catch (error) {
    return report(error, system)
  }
}
/** How node started this script: 'file', 'text' (stdin, -e), 'search' (`node <folder>`, `node x`), or null when imported. As workers.mjs. */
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
else if (started !== null) process.exitCode = (process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`), 2)
