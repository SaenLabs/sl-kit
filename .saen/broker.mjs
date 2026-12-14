#!/usr/bin/env node
// broker.mjs: shares this computer's CPUs and memory between the heavy runs started through it.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts only git (to read the settings), the command it is given and, on macOS,
// /bin/ps, /usr/sbin/sysctl and /usr/bin/vm_stat (and, through broker-caps.mjs, systemctl, systemd-run and docker;
// through broker-log.mjs, a quick watchman pass), each from a list of arguments and never through a shell.
// A SIGKILL of `broker.mjs run` leaves its command running (in its scope when it has one): its lease is free once the
// broker's process is gone, but nothing reaps the command (broker-idle.mjs reap runs only at a lease end it sees).
// The command runs in a process group of its own (broker-log.mjs runCommand), recorded in the lease as `pgid`; a signal
// to the broker is passed on to that group. It is not the terminal's foreground group: a command that reads the
// terminal stops (SIGTTIN).
//
//   node .saen/broker.mjs run [--class release|final|builder|nightly] [--cpu <min>[-<max>]] [--mem <min>[-<max>]G]
//                             [--what <label>] [--needs <name>[,<name>]] [--quiet <name>] [--changes <name>]
//                             [--record <kind> [--story <id>] [--epic <folder>]] [--ports <n>] -- <command> [args]
//       waits for a lease of at least <min> CPUs and GB, runs the command with SAEN_LEASE, SAEN_CPUS, SAEN_MEM_GB,
//       SAEN_PROGRESS_FILE (<state>/progress/<lease>.txt, the command's to write) and SAEN_STACK_ID (a pool stack it
//       took) set and `{cpus}` in its arguments replaced by the CPUs granted, then frees the lease. Defaults: builder,
//       --cpu 1-4 (final and release: broker-caps.mjs classRange of broker.classCpu), --mem 1-4G (a minimum
//       alone: a maximum of 4, or the minimum when more), --what the command's name. On stderr broker-status.mjs's wait
//       line (when it starts to wait, when the reason changes, every 10 min) and one line when it starts and ends. The
//       command's exit code (128 + a signal that ended it; 127 not found, 126 cannot start), or 75 with `broker:
//       stopped '<what>' after <m> min idle (rule 6); do not retry, report it` when broker-idle.mjs stopped it.
//       SAEN_BROKER=off: says so (and which --needs, --quiet, --changes it does not hold), runs the command directly
//       (SAEN_CPUS and `{cpus}` the --cpu maximum as above, SAEN_MEM_GB the --mem maximum), reads no settings and
//       writes nothing. INSIDE A LEASE (SAEN_LEASE names a live lease of this user, grantOf): no second lease; one line
//       says so and the command runs directly within that grant (SAEN_CPUS and `{cpus}` the --cpu maximum, at most the
//       grant's CPUs; SAEN_MEM_GB likewise; the rest as inherited). A SAEN_LEASE that names none is ignored with one
//       line. --needs, --quiet, --changes: broker-names.mjs (NAMES). --record: after the command ends, one check record
//       (check-records.mjs: its kinds, which need --story or --epic, else exit 2 before the command), also when off or
//       inside a lease; one that cannot be written says so on stderr and keeps the command's exit code. --ports <n>
//       (1 to 16): test ports of broker.ports in SAEN_PORTS and SAEN_PORT (broker-ports.mjs); off: none, said.
//   node .saen/broker.mjs status [<lease>] | release <id>   what runs, waits, is free (broker-status.mjs) | frees a lease
// Exit codes (status, release, run before its command): 0 done; 1 no such lease, or this process cannot be read;
// 2 bad arguments, an unknown class, a minimum above what the computer has beside the reserve, not started from its
// file, or a command of fullCheck.only outside a full check (broker-full-only.mjs); 3 the settings at HEAD are in error,
// its CPUs or memory cannot be read, or the system is neither Linux nor macOS. THE RESERVE
// (reserveOf): at most a quarter of the CPUs (1 to all but 1) and of the memory.
// NO DAEMON: every `run` is its own broker. A lease is `leases/<id>.json` in run-ledger.mjs's state folder, mode 0600:
// { id, pid, bootId, start, class, what, cpu: { min, max, grant }, mem: { min, max, grant }, since, scope?, memCap?,
// literal?, repo?, worktree?, expectedS?, pool?, stack?, ports?, pgid? and pgidStart? (the command's own group and its leader's start) }; a waiting run has `leases/<id>.wait`
// (no grants or since; `arrival`). Either is free, and removed, once its process's identity (run-ledger.mjs) no
// longer matches. Each change there is made holding `leases/.lock` (broker-names.mjs withLock). broker-log.mjs logs
// each wait, grant, give-back and end in `leases/events.jsonl`, which wakes nobody.
// FREE CPU: the machine's CPUs (os.cpus(), never a scope's quota) less broker.reserveCpu, the other grants and the
// live holds of holds.jsonl (each its `cpu`, or 1); with the one-minute load per CPU over workers.maxLoad, also less
// the load that these leave unexplained, but by at most half of the CPUs less the reserve. FREE MEMORY: MemAvailable
// (macOS: vm_stat) less broker.reserveMemGb and, per other lease, the part of its grant not used yet (broker-caps.mjs
// useOf; all of it when unread).
// THE QUEUE: class order (release, final, builder, nightly), then arrival. THE HEAD is the first waiting run that no
// name blocks; only it starts, when its minimum fits (and broker-psi.mjs holdNew does not hold it) or, while no lease
// is live, with its minimum. A run behind it waits even when it would fit; a run that a name blocks is passed over. A
// waiting run looks again when the folder changes (a watch) and every WAKE_MS. SETTINGS (at HEAD, through
// opt-in.mjs): broker.reserveCpu (4), broker.reserveMemGb (8), broker.caps (auto), broker.classCpu, broker.ports, workers.maxLoad.
// LIVE CAPS (broker-caps.mjs, called from CAPS only): with them on, a lease of `run` records its systemd `scope` and
// its command starts in it; under the lock, a run that waits and cannot fit, a lease that ends and a waiting run that
// leaves rebalance the grants of the runs in scopes for the head (give-back and raise-back).
// MODULES (broker-log.mjs, each when its file is here): broker-psi.mjs, broker-stacks.mjs (take, give and sweep around
// a `--needs stack` run), broker-idle.mjs (watchOwn: rule 6 on the run's own lease; reap at each lease end); a quick
// watchman pass at each start, wait and end.
//
// FOR THE OTHER KIT SCRIPTS. Importing this file runs nothing. The system argument of each function is for tests.
//   acquire(spec)   a promise of the lease. spec: { class, what, cpu: { min, max }, mem: { min, max }, ports, abort (an
//                   AbortSignal), scoped and memCap (for `run`: its command starts in the scope; --mem given) }, all but
//                   class optional. It rejects with `exit` (1, 2, 3) set
//   release(id)     a promise: true when a lease (or a waiting entry) was removed
//   grantOf(id)     { cpu, mem, ports? } of a live lease, or null
//   snapshot()      { leases, queue, free, caps }; free is null when the settings cannot be read
//   reserveOf(settings, cpus, totalGb)  { reserveCpu, reserveMemGb } (or (settings, system))
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { loadavg, constants as osConstants } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { capsAvailable, classRange, machineCpus, rebalance, reserveOf as capped, scopeOf, settle, startArgs, SYSTEM as CAPS_SYSTEM } from './broker-caps.mjs'
import * as FULL from './broker-full-only.mjs'
import * as LOG from './broker-log.mjs'
import * as NAMES from './broker-names.mjs'
import * as PORTS from './broker-ports.mjs'
import * as RECORDS from './check-records.mjs'
import { statusOf } from './broker-status.mjs'
import { readCommitSettings } from './opt-in.mjs'
import { identity, openState, startedIdentity, SYSTEM as LEDGER_SYSTEM, safeText } from './run-ledger.mjs'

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
  '       (and [--record <kind> [--story <id>] [--epic <folder>]] [--ports <n>] before --)',
  '       node .saen/broker.mjs status [<lease>] | release <id>',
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
  ...CAPS_SYSTEM, loadWatch: NAMES.SYSTEM.loadWatch, here: LOG.SYSTEM.here, exists: LOG.SYSTEM.exists, detach: LOG.SYSTEM.detach,
  repo: (cwd) => LOG.repoOf(cwd),
  wall: () => Date.now(),
  cpus: () => machineCpus(), // the machine's, never a scope's quota (R12)
  loadavg: () => loadavg(),
  settings: (cwd) => readCommitSettings('HEAD', cwd),
  identity: (pid) => identity(pid, LEDGER_SYSTEM),
  leader: (pid) => startedIdentity(pid, LEDGER_SYSTEM), // the command's leader, even when it has already ended (CI, 7d65f92)
  spawn: (program, args, env) => spawn(program, args, { env, stdio: 'inherit', shell: false, detached: true }), // its own group (M2)
  killGroup: (pid, name) => process.kill(-pid, name),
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
  scope: (caps, me) => (caps.on ? { scope: scopeOf(caps, me.id), ...(caps.literal ? { literal: true } : {}), ...(me.memCap ? { memCap: true } : {}) } : {}),
  command: (lease, command) => (lease.scope === undefined ? command : [...startArgs(lease), ...command]),
  shift: (view, where, system) => rebalance(view, system).map((change) => (writeEntry(where.dir, `${change.lease.id}.json`, change.lease), change)),
  settle: (changes, system) => (LOG.givebacks(changes, system), settle(changes, system)),
})

// ── settings and what the computer has ───────────────────────────────────────
/** The reserve: broker-caps.mjs reserveOf (one rule with the stack pool, M5); (settings, system) reads the computer. */
export const reserveOf = (settings, cpus, totalGb) =>
  typeof cpus === 'number' ? capped(settings, cpus, totalGb) : capped(settings, (cpus ?? SYSTEM).cpus(), ((cpus ?? SYSTEM).memory()?.total ?? 0) / GIB)
function limitsOf(system) {
  const read = system.settings(system.cwd())
  if (!read.ok) throw new Refused(3, `the settings at HEAD are in error:\n${read.errors.map((e) => `  ${safeText(String(e))}`).join('\n')}`)
  const broker = { ...DEFAULTS, ...(read.settings.broker ?? {}) }
  const [cpus, memory] = [system.cpus(), system.memory()]
  if (!Number.isInteger(cpus) || cpus < 1 || memory === null) throw new Refused(3, 'the CPUs or the memory of this computer cannot be read')
  if (!Number.isInteger(broker.reserveCpu) || broker.reserveCpu < 0) throw new Refused(3, 'broker.reserveCpu must be a whole number, 0 or more')
  if (!Number.isFinite(broker.reserveMemGb) || broker.reserveMemGb < 0) throw new Refused(3, 'broker.reserveMemGb must be a number, 0 or more')
  const totalGb = memory.total / GIB
  return { cpus, totalGb, ...reserveOf(read.settings, cpus, totalGb), caps: broker.caps, maxLoad: read.settings.workers.maxLoad, settings: read.settings }
}
/** The ranges of a spec, checked against the room beside the reserve; without --cpu, classRange's (one rule). */
function rangesOf(given, limits) {
  const spec = { ...given, cpu: given.cpu ?? classRange(given.class, limits.settings, limits.cpus) }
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
/** The state folder (checked; with `make`, made 0700 when missing) and its leases folder (`dir`). */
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
const remove = (dir, name) => { try { return unlinkSync(join(dir, name)), true } catch (error) { if (error.code === 'ENOENT') return false; throw error } }

/** Runs work() (synchronous) holding leases/.lock (broker-names.mjs withLock), and returns what it returns. */
const locked = (where, me, system, work) => NAMES.withLock(where.dir, me, system, (holder) => alive(holder, system), work)

// ── leases ───────────────────────────────────────────────────────────────────
/** One look, under the lock: { lease } when this run may start now, else { place }. */
function step(me, limits, caps, where, system, hold) {
  const { leases, waits, stale } = readEntries(where, system)
  for (const name of stale) remove(where.dir, name)
  const free = freeOf(leases, heldCpus(where, system), limits, system)
  const queue = ordered([...waits.filter((one) => one.id !== me.id), me])
  // only the head starts: when its minimum fits or, while no lease is live, with its minimum however little seems free
  const head = headOf(queue, leases)
  // the ports (broker-ports.mjs) with the CPUs and the names, under this lock: never shared, so needed even with no lease
  const ports = me.wantPorts ? PORTS.choose(me.wantPorts, PORTS.rangeIn(limits.settings), leases, system) : null
  // memory pressure (broker-psi.mjs holdNew) holds it, but never the only run: with no lease live it starts as before
  if (head?.id === me.id && ports?.ports !== null && ((me.cpu.min <= free.cpu && me.mem.min <= free.mem && !hold) || leases.length === 0)) {
    const { arrival, memCap, scoped, wantPorts, ...rest } = me
    const grant = (part) => ({ ...me[part], grant: Math.max(me[part].min, Math.min(me[part].max, free[part])) })
    const lease = { ...rest, cpu: grant('cpu'), mem: grant('mem'), ...(ports ? { ports: ports.ports } : {}), since: system.wall(), ...(scoped ? CAPS.scope(caps, me) : {}) }
    writeEntry(where.dir, `${me.id}.json`, lease)
    remove(where.dir, `${me.id}.wait`)
    return { lease, blind: ports?.blind === true }
  }
  if (!waits.some((one) => one.id === me.id)) writeEntry(where.dir, `${me.id}.wait`, me)
  const short = ports?.ports === null ? { ports: PORTS.shortOf(me.wantPorts, ports.free) } : {}
  return { place: queue.indexOf(me) + 1, blocked: NAMES.blockOf(me, { leases, queue, settings: limits.settings, now: system.wall() }), free, head, ...short, changes: CAPS.shift({ leases, queue, free, caps, head }, where, system) }
}
/** Wakes a waiting run when the lease folder changes, or after WAKE_MS. */
function waker(dir, system) {
  let [changed, poke] = [false, null]
  // a change of the lock, a draft or the event log is not a change
  const stop = system.watch(dir, (name) => (typeof name !== 'string' || !/^(?:\.|events\.jsonl)/.test(name)) && ((changed = true), poke?.()))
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
  if (me.is === 'running') return me
  throw new Refused(1, 'this process cannot be read, so no lease can name it')
}
/** Waits for a lease and returns it. See the top of this file. */
export async function acquire(spec, system = SYSTEM) {
  if (!CLASSES.includes(spec?.class)) throw new Refused(2, BAD_CLASS)
  const what = spec.what ?? 'a run'
  if (!WHAT.test(what)) throw new Refused(2, 'the label must be 1 to 64 letters, digits, spaces, . _ or -')
  const limits = limitsOf(system)
  const [caps, range] = [CAPS.state(limits, system), PORTS.rangeIn(limits.settings)]
  if (spec.ports !== undefined && !(Number.isInteger(spec.ports) && spec.ports >= 1 && spec.ports <= PORTS.MOST)) throw new Refused(2, `--ports must be 1 to ${PORTS.MOST}`)
  if (spec.ports > (range?.size ?? 0)) throw new Refused(2, `--ports ${spec.ports} is more than broker.ports holds (${range?.size ?? 0})`)
  const { pid, bootId, start, group } = self(system)
  const me = { id: randomUUID(), pid, bootId, start, class: spec.class, what, ...rangesOf(spec, limits), ...(spec.ports ? { wantPorts: spec.ports } : {}), ...named(spec.names, (m) => new Refused(2, m)), ...LOG.factsOf(what, { pid, group }, system, limits.settings), arrival: system.wall(), ...(spec.scoped ? { scoped: true } : {}), ...(spec.memCap ? { memCap: true } : {}) }
  const [where, small] = [folder(system, true), FULL.roomNote(spec, limits)]
  if (small !== null) system.err(`${NAME}: ${small}\n`)
  const [wake, { on }] = [waker(where.dir, system), await LOG.modules(system)]
  const stopped = () => { if (spec.abort?.aborted) throw new Refused(1, 'stopped while it waited') }
  try {
    for (let wait = null; ;) {
      wake.clear()
      const hold = await on('psi', 'holdNew', limits.settings)
      const got = await locked(where, me, system, () => step(me, limits, caps, where, system, typeof hold === 'string' ? hold : null))
      if (got.blind) BLIND.add(got.lease) // the start line says so
      if (got.lease) return LOG.log({ type: 'grant', ...LOG.tagOf(got.lease), waitedS: Math.round((system.wall() - me.arrival) / 1000) }, system), got.lease
      CAPS.settle(got.changes, system)
      wait = LOG.tellWait(wait, me, got, typeof hold === 'string' ? hold : null, limits.settings, system)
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
  let [caps, changes] = [CAPS.state(limits, system), []]
  const freed = await locked(where, self(system), system, () => {
    const [lease, wait] = [`${id}.json`, `${id}.wait`].map((name) => remove(where.dir, name))
    if (lease && caps.on) changes = CAPS.shift(view(system, limits, caps), where, system)
    return lease || wait
  })
  return CAPS.settle(changes, system), freed
}
const BLIND = new WeakSet() // leases granted while the listening ports could not be read
/** A live lease's grant: { cpu, mem, ports? }, or null. */
export function grantOf(id, system = SYSTEM) {
  if (typeof id !== 'string' || !UUID.test(id)) return null
  const value = attempt(() => JSON.parse(openState(system).read(`leases/${id}.json`)?.toString() ?? 'null'))
  const ports = PORTS.portsOf(value)
  return isEntry(value, id, true) && alive(value, system) ? { cpu: value.cpu.grant, mem: value.mem.grant, ...(ports.length > 0 ? { ports } : {}) } : null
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
const command = (argv, cpus, env, system, started) => LOG.runCommand(argv, cpus, env, started, system)
/** A --cpu or --mem maximum as asked: its maximum, else 4, or the minimum when more (R1). */
const maxOf = (range) => range?.max ?? Math.max(range?.min ?? 1, DEFAULT_MAX)
async function run(asked, system) {
  const env = system.env()
  if (env.SAEN_BROKER === 'off') {
    const dropped = [...Object.entries(asked.names ?? {}).flatMap(([kind, list]) => list.map((name) => `--${kind} ${name}`)), ...(asked.ports ? [`--ports ${asked.ports}`] : [])]
    system.err(`${NAME}: off (SAEN_BROKER=off), running directly${dropped.length > 0 ? `; not held: ${dropped.join(', ')}` : ''}\n`)
    const cpus = maxOf(asked.cpu)
    return command(asked.command, cpus, PORTS.withPorts({ ...env, SAEN_CPUS: String(cpus), SAEN_MEM_GB: gb(maxOf(asked.mem)) }, []), system)
  }
  const outer = env.SAEN_LEASE === undefined ? null : attempt(() => grantOf(env.SAEN_LEASE, system))
  const missing = outer === null ? null : await NAMES.outerMissing(env.SAEN_LEASE, asked.names, system) // names: the outer lease's only
  if (missing !== null) throw new Refused(2, `inside lease ${env.SAEN_LEASE}, which does not hold ${missing}: pass the names to the outer run`)
  const only = await FULL.refusal(asked.command, outer === null ? null : env.SAEN_LEASE, system) // fullCheck.only
  if (only !== null) throw new Refused(2, only)
  if (outer !== null) { // inside a live lease: no second lease, the command runs within its grant (R12), and its ports
    const [cpus, mem, held] = [Math.min(maxOf(asked.cpu), outer.cpu), tenth(Math.min(maxOf(asked.mem), outer.mem)), asked.ports ? PORTS.insideOf(asked.ports, outer, env.SAEN_LEASE) : null]
    if (held?.refused) throw new Refused(2, held.refused)
    system.err(`${NAME}: inside lease ${env.SAEN_LEASE}, running within its grant (${cpus} CPUs, ${gb(mem)} GB)\n`)
    const inner = { ...env, SAEN_CPUS: String(cpus), SAEN_MEM_GB: gb(mem) }
    return command(asked.command, cpus, held === null ? inner : PORTS.withPorts(inner, held.ports), system)
  }
  if (env.SAEN_LEASE !== undefined) system.err(`${NAME}: SAEN_LEASE names no live lease of this user; it is ignored\n`)
  const { settings } = limitsOf(system)
  let [stop, signal] = [new AbortController(), null]
  const off = system.onSignals((name) => ((signal ??= name), stop.abort()))
  const spec = { class: asked.class, cpu: asked.cpu, mem: asked.mem, what: asked.what, names: asked.names, ports: asked.ports, abort: stop.signal, scoped: true, memCap: asked.mem !== undefined }
  const lease = await acquire(spec, system).then((granted) => (off(), granted), (error) => (off(), { error }))
  if (!lease.error && signal !== null) await release(lease.id, system).catch(() => {}) // stopped as it was granted
  if (lease.error || signal !== null) return signal === null ? report(lease.error, system) : signalCode(signal)
  const [{ cpu, mem }, where, ports] = [lease, folder(system, false), PORTS.portsOf(lease)]
  system.err(`${NAME}: ${lease.class} '${lease.what}' starts with ${cpu.grant} CPUs, ${gb(mem.grant)} GB${ports.length > 0 ? `, ports ${ports.join(',')}` : ''}${BLIND.has(lease) ? ` (${PORTS.BLIND})` : ''}\n`)
  LOG.kickWatchman(settings, system)
  const [{ found, on }, progress] = [await LOG.modules(system), LOG.progressFile(lease.id, system)]
  let [code, watch, pressure, stack, idleMin, own, facts] = [1, await NAMES.watchQuiet(lease, system), null, null, null, null, {}]
  // facts at once, the lease file under the lock: the reap at the run's end reads facts, even while the lock is held
  const note = (more) => (Object.assign(facts, more), locked(where, lease, system, () => existsSync(join(where.dir, `${lease.id}.json`)) && writeEntry(where.dir, `${lease.id}.json`, { ...lease, ...facts })))
  try {
    if (lease.needs?.includes('stack') && found.stacks !== null) stack = await LOG.takeStack(lease, settings, found.stacks, (n) => note({ stack: n }), system)
    if (['final', 'release'].includes(lease.class)) pressure = await on('psi', 'watchPressure', lease, settings)
    const extra = { ...(progress ? { SAEN_PROGRESS_FILE: progress } : {}), ...(stack === null ? {} : { SAEN_STACK_ID: String(stack) }) }
    const leaseEnv = PORTS.withPorts({ ...env, SAEN_LEASE: lease.id, SAEN_CPUS: String(cpu.grant), SAEN_MEM_GB: gb(mem.grant), ...extra }, ports)
    own = await on('idle', 'watchOwn', stack === null ? lease : { ...lease, stack }, settings) // rule 6 on its own lease (R47), its stack's containers too (M4)
    code = await command(CAPS.command(lease, asked.command), cpu.grant, leaseEnv, system, (group) => note(group)) // the reap's group (M2)
  } catch (error) {
    code = report(error, system) // a stack that could not start
  } finally {
    attempt(() => pressure?.stop()); attempt(() => own?.stop()); watch.stop()
    const free = () => release(lease.id, system).catch((error) => system.err(`${NAME}: the lease ${lease.id} could not be freed (its process's end frees it): ${safeText(why(error))}\n`))
    idleMin = await LOG.endRun({ ...lease, ...facts }, { stack, settings, on, free }, system)
  }
  if (idleMin !== null) return system.err(`${NAME}: stopped '${safeText(lease.what).slice(0, 200)}' after ${idleMin} min idle (rule 6); do not retry, report it\n`), 75
  system.err(`${NAME}: ${lease.class} '${lease.what}' finished with exit ${code}\n`)
  return code
}
async function status(id, system) {
  let [code, limits] = [0, null]
  try { limits = limitsOf(system) } catch (error) { code = report(error, system) }
  const look = view(system, limits)
  if (id !== undefined && !look.leases.some((one) => one.id === id)) return system.err(`${NAME}: no lease ${id}\n`), 1
  return system.out(`${(await statusOf(look, limits, (await LOG.modules(system)).on, id, system)).join('\n')}\n`), code
}
const report = (error, system) => (system.err(`${NAME}: ${error instanceof Refused ? error.message : safeText(why(error))}\n`), error instanceof Refused ? error.exit : 1)
/** The command and its options; throws a Refused(2) when they are badly shaped. */
function parse([name, ...rest]) {
  const bad = (message = 'the arguments are missing, unknown or badly shaped') => new Refused(2, message)
  if ((name === 'status' && rest.length === 0) || (['status', 'release'].includes(name) && rest.length === 1 && UUID.test(rest[0]))) return { name, id: rest[0] }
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
    else if (option === '--ports' && PORTS.countOf(value) !== null) asked.ports = PORTS.countOf(value)
    else if (['--needs', '--quiet', '--changes'].includes(option)) (asked.names ??= {})[option.slice(2)] = value
    else if (['--record', '--story', '--epic'].includes(option)) asked[option.slice(2)] = value
    else throw bad()
  }
  const problem = RECORDS.askProblem(asked)
  if (problem !== null) throw bad(problem)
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
    if (asked.name === 'status') return await status(asked.id, system)
    const runs = (own) => run(asked, own) // with --record, check-records.mjs runs it and writes the record after
    if (asked.name === 'run') return await (asked.record ? RECORDS.recorded(asked, system, runs) : runs(system))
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
