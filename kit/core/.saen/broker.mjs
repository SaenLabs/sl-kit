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
// to the broker is passed on to that group. It is not the terminal's foreground group: one that reads it stops (SIGTTIN).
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
//       (1 to broker.portBlock, 64 when not set; at most 64) or --ports block (a whole block of broker.portBlock ports):
//       the run's own ports of broker.ports in SAEN_PORTS and SAEN_PORT (broker-ports.mjs); off: none, said. --stacks
//       <n> with --needs stack: n pool stacks, all or none, in SAEN_STACK_IDS and SAEN_STACK_NAMES (broker-run.mjs).
//       A --needs name of broker.shared is used, never held: no run waits for it (broker-names.mjs SHARED SERVICES).
//       QUIET GRANT (review M3): a run --quiet docker does not start while a pool stack is starting or stopping
//       (broker-stacks.mjs moving): it is passed over, as a run a name blocks, and waits with `stack <name> is starting; ...`.
//   node .saen/broker.mjs status [<lease>] | release <id>   what runs, waits, is free (broker-status.mjs) | frees a lease
//   node .saen/broker.mjs cancel <id>   ends a waiting run for good (`leases/<id>.cancel`; its `run` exits 4, one line), only
//       from its parent chain (broker-caps.mjs inChain; in a shell: `exec node .saen/broker.mjs cancel <id>`)
// Exit codes (status, release, cancel, run before its command): 0 done; 1 no such lease or waiting run, a cancel from
// outside the chain, or this process cannot be read; 2 bad arguments, an unknown class, a minimum above what the computer
// has beside the reserve, not started from its file, or a command of fullCheck.only outside a full check (broker-full-only.mjs);
// 3 the settings at HEAD are in error, its CPUs or memory cannot be read, or the system is neither Linux nor macOS; 4 (run)
// cancelled while it waited. THE RESERVE (reserveOf): at most a quarter of the CPUs (1 to all but 1) and of the memory; prod-guard.mjs's prod reserve (withProd) is a term beside it (a missing or bad machine file: exit 3). `port`: broker-ports.mjs portMain.
// NO DAEMON: every `run` is its own broker. A lease is `leases/<id>.json` in run-ledger.mjs's state folder, mode 0600:
// { id, pid, bootId, start, class, what, cpu: { min, max, grant }, mem: { min, max, grant }, since, scope?, memCap?,
// literal?, repo?, worktree?, expectedS?, pool?, stack?, ports?, lent?, stackIds?, ownStacks?, machineWide?, pgid? and pgidStart? (its command's group, leader start) }; a waiting run has `leases/<id>.wait`
// (no grants or since; `arrival`). Either is free, and removed, once its process's identity (run-ledger.mjs) no
// longer matches. Each change there is made holding `leases/.lock` (broker-names.mjs withLock). broker-log.mjs logs
// each wait, grant (both with booked and used), give-back and end in `leases/events.jsonl`, which wakes nobody.
// FREE CPU (broker-status.mjs freeOf): the machine's CPUs (os.cpus(), never a scope's quota) less broker.reserveCpu, the other grants and the
// live holds of holds.jsonl (each its `cpu`, or 1); also less the use these leave unexplained, whatever the load: the
// measured busy cores (broker-status.mjs busyCores, Linux and macOS; acquire pairs a sample before its first look) less the leases'
// use, so free never passes CPUs - reserve - busy; unread, with the load per CPU over workers.maxLoad, the load, capped (R13e). FREE MEMORY: MemAvailable
// (macOS: vm_stat) less broker.reserveMemGb and, per other lease, the unused part of its grant (useOf; all when unread).
// THE QUEUE: class order (release, final, builder, nightly), then arrival. THE HEAD is the first waiting run that no
// name blocks; it starts when its minimum fits (and broker-psi.mjs holdNew does not hold it) or, while no lease is live,
// with its minimum; AGED GRANT (116.16): with leases live, a head that waited broker.starveMinutes gets its CPU minimum
// when the booking holds it (broker-status.mjs agedOf). A run behind it starts only by broker-status.mjs mayPass (a builder or nightly head younger than 10 min
// that cannot start now) when its own minimum fits, granted that minimum, taking no name the head needs; a run a name
// blocks is passed over. SMALL LEAST (116.5): a final or release run without --cpu, with broker.classCpu `half-3/4`,
// asks classRange's least (4 CPUs at most) and, while any run waits behind it, is granted its CPU minimum from the booked
// room, never the lent room (a lease of acquire() alone, the full check's, has no scope, so nothing raises it later).
// A waiting run looks again when the folder changes (a watch) and every WAKE_MS. SETTINGS (at HEAD, through
// opt-in.mjs): broker.reserveCpu (4), broker.reserveMemGb (8), broker.caps (auto), broker.classCpu, broker.ports, broker.portBlock (64), broker.shared, broker.starveMinutes (2), workers.maxLoad.
// LIVE CAPS (broker-caps.mjs, called from CAPS only): with them on, a lease of `run` records its systemd `scope` and
// its command starts in it; under the lock, a run that waits and cannot fit, a lease that ends and a waiting run that
// leaves rebalance the grants of the runs in scopes for the head (give-back and raise-back); a memory squeeze (broker-caps.mjs
// squeeze) is undone there and at each use sample of a lease's own run. holdNew gets the leases' scopes (one at its limit).
// LENDING (broker.lend `on`, the default, and live caps on; else as 1.9.0, `broker.mjs status` says why): each lease's
// own process samples its use every LEND_MS (broker-caps.mjs sampleCpu). A head that `run` starts and whose minimum does
// not fit the free room above may start on broker-caps.mjs lendRoom (every lease counted by broker-caps.mjs used), each
// part judged by broker-status.mjs judgedRoom (114.1); its lease is `lent: true` (`lentMem` true when its memory came
// from the lent room), granted its minimum while another run waits; no lender's grant or limits change. The shift gives
// nothing back for a head that fits only the lent room (lendsTo). At each sample, while a lease is lent and the counted
// CPUs pass the room, broker-caps.mjs takeBack lowers the borrowers (under the lock); memory is never taken back.
// THE COMMAND'S START (the spawn, its process group, the signal pass-on, the exit code, `{cpus}`) is broker-run.mjs.
// MODULES (broker-log.mjs, each when its file is here): broker-psi.mjs, broker-stacks.mjs (take, give and sweep around
// a `--needs stack` run), broker-idle.mjs (watchOwn: rule 6 on the run's own lease; reap at each lease end); a quick
// watchman pass at each start, wait and end.
//
// FOR THE OTHER KIT SCRIPTS. Importing this file runs nothing. The system argument of each function is for tests.
//   acquire(spec)   a promise of the lease. spec: { class, what, cpu: { min, max }, mem: { min, max }, ports, abort (an
//                   AbortSignal), scoped and memCap (`run`: in the scope; --mem given) }, all but class optional; rejects with `exit` set
//   release(id)     a promise: true when a lease (or a waiting entry) was removed
//   grantOf(id)     { cpu, mem, ports?, stacks? (the pool stacks it took) } of a live lease, or null
//   snapshot()      { leases, queue, free, caps }; free is null when the settings cannot be read
//   reserveOf(settings, cpus, totalGb)  { reserveCpu, reserveMemGb } (or (settings, system))
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, renameSync, unlinkSync, watch, writeFileSync } from 'node:fs'
import { cpus as cpuTimes, loadavg } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import * as BUILDER from './broker-builder.mjs'
import { capsAvailable, classRange, dropUse, lendRoom, machineCpus, rebalance, reserveOf as capped, sampleCpu, scopeOf, settle, squeeze, squeezed, startArgs, SYSTEM as CAPS_SYSTEM, takeBack, used } from './broker-caps.mjs'
import * as FULL from './broker-full-only.mjs'
import * as LOG from './broker-log.mjs'
import * as NAMES from './broker-names.mjs'
import * as PORTS from './broker-ports.mjs'
import { parse as parseArgs, run, startedFrom } from './broker-run.mjs'
import * as RECORDS from './check-records.mjs'
import { agedOf, busyCores, fitsIn, freeOf, idleLeaves, judgedRoom, lendsTo, mayPass, notBusy, statusOf, withProd } from './broker-status.mjs'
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
const WHAT = /^[A-Za-z0-9 ._()-]{1,64}$/
const BAD_CLASS = 'the class must be release, final, builder or nightly'
const USAGE = [
  'usage: node .saen/broker.mjs run [--class release|final|builder|nightly] [--cpu <min>[-<max>]] [--mem <min>[-<max>]G] [--what <label>] [--needs <name>[,<name>]] [--quiet <name>] [--changes <name>] -- <command> [args]',
  '       (and [--record <kind> [--story <id>] [--epic <folder>]] [--ports <n>] [--stacks <n>] [--stack <n>] [--own-stacks] before --; --ports block: a whole block)',
  '       node .saen/broker.mjs status [<lease>] | release <id> | cancel <id> | port [--count <n>]',
].join('\n')
class Refused extends Error { constructor(exit, message) { super(message); this.exit = exit } } // safe to print, with its exit code
/** What fn returns, or `otherwise` when it throws. */
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => (error instanceof Error ? error.message : String(error))
const tenth = (n) => Math.floor(n * 10 + 1e-9) / 10
const gb = (n) => String(tenth(n))
const sum = (list, of) => list.reduce((total, one) => total + of(one), 0)
const named = (given, fail) => { try { return NAMES.parseNames(given) } catch (error) { throw fail(error.message) } }
/** broker-caps.mjs's system and what this script needs besides; a test passes its own. */
export const SYSTEM = Object.freeze({
  ...CAPS_SYSTEM, loadWatch: NAMES.SYSTEM.loadWatch, here: LOG.SYSTEM.here, exists: LOG.SYSTEM.exists, detach: LOG.SYSTEM.detach,
  repo: (cwd) => LOG.repoOf(cwd),
  wall: () => Date.now(),
  cpus: () => machineCpus(), // the machine's, never a scope's quota (R12)
  loadavg: () => loadavg(), cpuTimes: () => cpuTimes(), // os.cpus(): its times are busyCores' source on macOS (117.1)
  /** The CPUs busy now, measured (broker-status.mjs busyCores; its samples in this system's state folder), or null. */
  busyCores(wait = true) { return busyCores(this, wait) },
  /** The CPUs a lease uses (broker-caps.mjs used), or null: freeOf's measured path counts each at most its grant. */
  cpuUse(lease) { return attempt(() => used(lease, this).cpu) },
  settings: (cwd) => readCommitSettings('HEAD', cwd),
  identity: (pid) => identity(pid, LEDGER_SYSTEM),
  leader: (pid) => startedIdentity(pid, LEDGER_SYSTEM), // the command's leader, even once it ended (CI, 7d65f92)
  spawn: (program, args, env, stdio = 'inherit') => spawn(program, args, { env, stdio, shell: false, detached: true }), // its own group (M2)
  killGroup: (pid, name) => process.kill(-pid, name),
  /** Calls onChange(name) at each change of the folder; returns its stop. */
  watch: (dir, onChange, watcher = attempt(() => watch(dir, (_, name) => onChange(name)).on('error', () => {}))) => () => watcher?.close(),
  timer: (ms, done) => clearTimeout.bind(null, setTimeout(done, ms)),
  every: (ms, fn, timer = setInterval(fn, ms)) => (timer.unref?.(), () => clearInterval(timer)), // keeps nothing alive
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
  shift: (view, where, system) => (view.lends === true ? [] : rebalance(view, system)).map((change) => (writeEntry(where.dir, `${change.lease.id}.json`, change.lease), change)),
  settle: (changes, system) => (LOG.givebacks(changes, system), settle(changes, system)),
  squeeze: (view, where, system) => squeeze(view, system).map((change) => (writeEntry(where.dir, `${change.lease.id}.json`, change.lease), change)), // 113.3
})
// ── lending (LENDING above) ──────────────────────────────────────────────────
const LEND_MS = 5_000
const SAMPLERS = new Map() // lease id -> the function that stops its sampler
const LEND = Object.freeze({
  state: (limits, caps) => (limits?.settings?.broker?.lend === 'off' ? { on: false, reason: 'broker.lend is off' } : caps.on ? { on: true } : { on: false, reason: `no use is measured: live caps are off, ${caps.reason}` }),
  room: (leases, held, limits, system) => lendRoom({ leases, held, limits, load: notBusy(attempt(() => system.busyCores?.(false)) ?? system.loadavg()[0], limits, system), memory: system.memory() }, (one) => used(one, system)),
})
/** Each LEND_MS while the lease lives: a use sample of it and, when a run has borrowed, the take-back under the lock. */
function sampler(lease, limits, where, system) {
  let busy = false
  const tick = async () => {
    if (busy) return
    busy = true
    try {
      if (!existsSync(join(where.dir, `${lease.id}.json`))) return stop()
      sampleCpu(lease, system)
      if (squeezed(lease, system) !== null) CAPS.settle(await locked(where, lease, system, () => CAPS.squeeze(view(system, limits, { on: true }), where, system)), system)
      if (!readEntries(where, system).leases.some((one) => one.lent === true)) return
      const back = (leases) => takeBack(leases, LEND.room(leases, heldCpus(where, system), limits, system), system)
      const changes = await locked(where, lease, system, () => back(readEntries(where, system).leases).map((change) => (writeEntry(where.dir, `${change.lease.id}.json`, change.lease), change)))
      CAPS.settle(changes, system)
    } catch { /* tried again at the next pass */ } finally { busy = false }
  }
  const end = (system.every ?? SYSTEM.every)(LEND_MS, () => void tick())
  const stop = () => (end(), SAMPLERS.delete(lease.id), dropUse(lease.id, system))
  SAMPLERS.set(lease.id, stop)
  void tick()
}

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
  return { cpus, totalGb, ...withProd(reserveOf(read.settings, cpus, totalGb), system, (exit, m) => new Refused(exit, m)), caps: broker.caps, maxLoad: read.settings.workers.maxLoad, settings: read.settings }
}
/** The ranges of a spec, checked against the room beside the reserve; without --cpu, classRange's (one rule). */
function rangesOf(given, limits) {
  const spec = { ...given, cpu: given.cpu ?? classRange(given.class, limits.settings, limits.cpus, limits.prod.cpu) }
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
    attempt(() => mkdirSync(path, { mode: 0o700 })) // there already, or failed: checked below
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
function step(me, limits, caps, where, system, hold, lend = { on: false }, moving = () => null, small = false) {
  const { leases, waits, stale } = readEntries(where, system)
  for (const name of stale) remove(where.dir, name), remove(where.dir, `${name.slice(0, 36)}.cancel`), dropUse(name.slice(0, 36), system)
  if (remove(where.dir, `${me.id}.cancel`)) throw new Refused(4, `${me.class} '${me.what}' was cancelled while it waited (broker.mjs cancel); it did not start`)
  const held = heldCpus(where, system)
  const free = freeOf(leases, held, limits, system)
  const queue = ordered([...waits.filter((one) => one.id !== me.id), me])
  // QUIET GRANT (review M3): while a pool stack starts or stops, a run quiet on docker is passed over, as a run a name blocks
  const [quiet, stilled] = [PORTS.poolKeys({}).quietName, (one) => still !== null && one.quiet?.includes(quiet) === true]
  const still = queue.some((one) => one.quiet?.includes(quiet)) ? attempt(moving) : null
  const head = headOf(queue.filter((one) => !stilled(one)), leases) // THE QUEUE: the head when its minimum fits or, with no lease live, at its minimum
  // the ports (broker-ports.mjs) with the CPUs and the names, under this lock: never shared, so needed even with no lease
  const ports = me.wantPorts ? PORTS.choose(me.wantPorts, PORTS.rangeIn(limits.settings), leases, system) : null
  // memory pressure (broker-psi.mjs holdNew) holds it, but never the only run: with no lease live it starts as before
  const [fits, lentRoom] = [(room, one = me) => fitsIn(room, one), lend.on && leases.length > 0 ? LEND.room(leases, held, limits, system) : null]
  const judged = (one = me) => judgedRoom(one, free, lentRoom) // the booked room, or per part the lent one (judgedRoom)
  // THE QUEUE's pass (mayPass): behind a young builder or nightly head that cannot start now, booked or lent, a run that
  // fits starts at its minimum, and never takes a name the head needs
  const pass = head !== null && head.id !== me.id && leases.length > 0 && mayPass(head, system.wall()) && NAMES.canTake(me, { leases }).ok && NAMES.canTake(head, { leases: [...leases, me] }).ok && !fits(judged(head), head)
  const mine = (head?.id === me.id || pass) && ports?.ports !== null && !stilled(me)
  // lent room (LENDING): only for the head, whose scope can be lowered again, and only when the booked room is too small
  const behind = small && queue.at(-1) !== me // SMALL LEAST (116.5): its CPU minimum, from the booked room only
  const borrow = mine && !pass && !behind && !hold && leases.length > 0 && !fits(free) && lentRoom !== null && me.scoped === true && fits(judged())
  const aged = agedOf(me, head, leases, free, limits, system.wall()) && mine && !pass && !hold && !fits(free) && !borrow // AGED GRANT
  if (mine && ((fits(free) && !hold) || (leases.length === 0 && idleLeaves(me, free, limits)) || borrow || aged)) {
    const { arrival, memCap, scoped, wantPorts, forMin, stilled: _held, small: _small, headSince: _head, ...rest } = me
    const [since, room, least] = [system.wall(), borrow ? judged() : free, pass || (borrow && queue.length > 1)] // lent, with others waiting: its minimum
    const grant = (part) => ({ ...me[part], grant: Math.max(me[part].min, Math.min(least || ((behind || aged) && part === 'cpu') ? me[part].min : me[part].max, room[part])) })
    const lease = { ...rest, cpu: grant('cpu'), mem: grant('mem'), ...(ports ? { ports: ports.ports } : {}), since, ...BUILDER.endsOf(forMin, since), ...(scoped ? CAPS.scope(caps, me) : {}), ...(borrow ? { lent: true, lentMem: me.mem.min > free.mem } : {}), ...(aged ? { aged: true } : {}) }
    writeEntry(where.dir, `${me.id}.json`, lease)
    remove(where.dir, `${me.id}.wait`)
    return { lease, blind: ports?.blind === true, leases }
  }
  // QUIET GRANT (review 113.7b M1): a quiet run held only by a moving stack is marked `stilled`, so no new stack starts
  const could = stilled(me) && NAMES.canTake(me, { leases }).ok && ports?.ports !== null && (fits(free) || leases.length === 0)
  const [kept, mark] = [waits.find((one) => one.id === me.id), (me.stilled = could ? (me.stilled ?? system.wall()) : undefined)]
  if (kept === undefined || kept.stilled !== mark) writeEntry(where.dir, `${me.id}.wait`, me)
  const short = { ...(ports?.ports === null ? { ports: PORTS.shortOf(me.wantPorts, ports.free) } : {}), ...(stilled(me) ? { stack: `stack ${still.name} is ${still.state}; a --quiet ${quiet} run starts after it` } : {}) }
  const look = { leases, queue, free, caps, head, lentCapGb: limits.lentCapGb, lends: lendsTo(head, free, lentRoom, queue) }
  return { leases, place: queue.indexOf(me) + 1, blocked: NAMES.blockOf(me, { leases, queue, settings: limits.settings, now: system.wall() }), free, lentRoom, head, ...short, changes: CAPS.shift(look, where, system) }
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
  if (!WHAT.test(what)) throw new Refused(2, 'the label must be 1 to 64 letters, digits, spaces, . _ - ( or )')
  const limits = limitsOf(system)
  const [caps, range, block] = [CAPS.state(limits, system), PORTS.rangeIn(limits.settings), limits.settings.broker?.portBlock ?? PORTS.MOST]
  const ports = spec.ports === 'block' ? block : spec.ports // a run's own port block (broker.portBlock, DW-5c)
  if (ports !== undefined && !(Number.isInteger(ports) && ports >= 1 && ports <= block)) throw new Refused(2, `--ports must be 1 to ${Math.min(block, PORTS.MOST)} (broker.portBlock, at most ${PORTS.MOST}) or block`)
  if (ports > (range?.size ?? 0)) throw new Refused(2, `--ports ${ports} is more than broker.ports holds (${range?.size ?? 0})`)
  const { pid, bootId, start, group } = self(system)
  const fewest = spec.cpu === undefined && ['final', 'release'].includes(spec.class) && String(limits.settings.broker?.classCpu?.[spec.class] ?? 'half-3/4') === 'half-3/4' // SMALL LEAST
  const names = named({ ...(spec.names ?? {}), broker: limits.settings.broker }, (m) => new Refused(2, m)) // SHARED SERVICES
  const me = { id: randomUUID(), pid, bootId, start, class: spec.class, what, ...rangesOf(spec, limits), ...(ports ? { wantPorts: ports } : {}), ...names, ...(Number.isInteger(spec.stacks) ? { stackCount: spec.stacks } : {}), ...LOG.factsOf(what, { pid, group }, system, limits.settings), arrival: system.wall(), ...(spec.scoped ? { scoped: true } : {}), ...(spec.memCap ? { memCap: true } : {}), ...(BUILDER.forOf(spec) ? { forMin: BUILDER.forOf(spec) } : {}), ...(fewest ? { small: true } : {}) }
  const [where, small] = [folder(system, true), FULL.roomNote(spec, limits), attempt(() => system.busyCores?.(true))] // busy cores: a sample pair before the lock, for the first look
  if (small !== null) system.err(`${NAME}: ${small}\n`)
  const [wake, { on, found }] = [waker(where.dir, system), await LOG.modules(system)]
  const moving = () => found.stacks?.moving?.(LOG.moduleSystem(found.stacks, system)) ?? null // QUIET GRANT
  const [stopped, lend] = [() => { if (spec.abort?.aborted) throw new Refused(1, 'stopped while it waited') }, LEND.state(limits, caps)]
  try {
    for (let wait = null; ;) {
      wake.clear()
      const hold = await on('psi', 'holdNew', limits.settings, readEntries(where, system).leases.map((one) => one.scope).filter((one) => typeof one === 'string'))
      const got = await locked(where, me, system, () => step(me, limits, caps, where, system, typeof hold === 'string' ? hold : null, lend, moving, fewest))
      if (got.blind) BLIND.add(got.lease) // the start line says so
      if (got.lease && lend.on) sampler(got.lease, limits, where, system)
      if (got.lease) return LOG.granted(got.lease, got.leases, Math.round((system.wall() - me.arrival) / 1000), system), got.lease
      CAPS.settle(got.changes, system)
      wait = LOG.tellWait(wait, me, got, typeof hold === 'string' ? hold : null, limits.settings, system)
      stopped()
      await wake.next(spec.abort)
      stopped()
    }
  } catch (error) {
    // a waiting run that leaves: the room kept for it goes back, as when a lease ends
    const leave = () => (remove(where.dir, `${me.id}.wait`), remove(where.dir, `${me.id}.cancel`), caps.on ? CAPS.shift(view(system, limits, caps), where, system) : [])
    await locked(where, me, system, leave).then((changes) => CAPS.settle(changes, system), () => {})
    throw error
  } finally {
    wake.stop()
  }
}
/** Frees a lease, or a waiting entry. See the top of this file. */
export async function release(id, system = SYSTEM) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new Refused(2, 'not a lease id')
  SAMPLERS.get(id)?.(), LOG.endTracked(id, system) // a lease of acquire() alone (a full check) logs its `end` here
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
/** `cancel <id>` (broker-log.mjs cancelWait). See the top of this file. */
const cancel = (id, system) => LOG.cancelWait(id, { folder, locked, readEntries, writeEntry, self }, system)
const BLIND = new WeakSet() // leases granted while the listening ports could not be read
/** A live lease's grant: { cpu, mem, ports? }, or null. */
export function grantOf(id, system = SYSTEM) {
  if (typeof id !== 'string' || !UUID.test(id)) return null
  const value = attempt(() => JSON.parse(openState(system).read(`leases/${id}.json`)?.toString() ?? 'null'))
  const ports = PORTS.portsOf(value)
  const stacks = Array.isArray(value?.stacks) ? value.stacks.filter(Number.isInteger) : Number.isInteger(value?.stack) ? [value.stack] : [] // the pool stacks it took
  return isEntry(value, id, true) && alive(value, system) ? { cpu: value.cpu.grant, mem: value.mem.grant, ...(ports.length > 0 ? { ports } : {}), ...(stacks.length > 0 ? { stacks } : {}) } : null
}
function view(system, limits, caps = CAPS.state(limits, system), wait = false) { // wait: unlocked (busyCores may pair)
  const where = folder(system, false)
  const { leases, waits } = readEntries(where, system)
  const [held, queue] = [heldCpus(where, system), ordered(waits)]
  const [free, head] = [limits === null ? null : freeOf(leases, held, limits, system, wait), headOf(queue, leases)]
  const lent = free !== null && head?.scoped === true && !fitsIn(free, head) && leases.length > 0 && LEND.state(limits, caps).on ? LEND.room(leases, held, limits, system) : null
  return { leases, queue, free, caps, head, lentCapGb: limits?.lentCapGb, lends: lendsTo(head, free, lent, queue) }
}
/** What runs, what waits and what is free. See the top of this file. */
export function snapshot(system = SYSTEM) {
  const limits = attempt(() => limitsOf(system))
  const { leases, queue, free, caps } = view(system, limits, CAPS.state(limits, system), true)
  return { leases, queue, free: free === null ? null : { cpu: free.cpu, mem: free.mem }, caps }
}

// ── the commands ─────────────────────────────────────────────────────────────
async function status(id, system) {
  let [code, limits] = [0, null]
  try { limits = limitsOf(system) } catch (error) { code = report(error, system) }
  const look = view(system, limits, CAPS.state(limits, system), true)
  if (id !== undefined && !look.leases.some((one) => one.id === id)) return system.err(`${NAME}: no lease ${id}\n`), 1
  const lend = LEND.state(limits, look.caps)
  look.lend = lend.on ? { ...lend, room: LEND.room(look.leases, heldCpus(folder(system, false), system), limits, system) } : lend
  return system.out(`${(await statusOf(look, limits, (await LOG.modules(system)).on, id, system)).join('\n')}\n`), code
}
const report = (error, system) => (system.err(`${NAME}: ${error instanceof Refused ? error.message : safeText(why(error))}\n`), error instanceof Refused ? error.exit : 1)
/** broker-run.mjs parse, by NAMES.stackArgs (--stack, --own-stacks): a Refused(2) when badly shaped. */
const parse = (args) => NAMES.stackArgs(args, (rest) => parseArgs(rest, { Refused, UUID, WHAT, CLASSES, BAD_CLASS }), (m) => new Refused(2, m))
/** What broker-run.mjs's run needs of this file (it imports none of it). */
const HELPERS = { acquire, release, grantOf, limitsOf, folder, locked, writeEntry, report, Refused, CAPS, BLIND }
/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  if (args[0] === 'port') return PORTS.portMain(args.slice(1), system) // 118.5
  let asked
  try { asked = parse(args) } catch (error) { return system.err(`${NAME}: ${error.message}\n${USAGE}\n`), 2 } // never a value
  if (system.platform !== 'linux' && system.platform !== 'darwin') return report(new Refused(3, 'this runs on Linux and macOS only'), system)
  try {
    if (asked.name === 'status' || asked.name === 'cancel') return await (asked.name === 'status' ? status : cancel)(asked.id, system)
    const runs = (own) => run(asked, own, HELPERS) // with --record, check-records.mjs runs it and writes the record after
    if (asked.name === 'run') return await (asked.record ? RECORDS.recorded(asked, system, runs) : runs(system))
    const freed = await release(asked.id, system)
    return system.out(`${NAME}: ${freed ? 'released' : 'no lease'} ${asked.id}\n`), freed ? 0 : 1
  } catch (error) {
    return report(error, system)
  }
}

const started = startedFrom(import.meta.url) // how node started this script (broker-run.mjs startedFrom)
if (started === 'file') process.exitCode = await main(process.argv.slice(2))
else if (started !== null) process.exitCode = (process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`), 2)
