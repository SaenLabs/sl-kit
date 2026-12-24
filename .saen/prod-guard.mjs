// prod-guard.mjs: the prod reserve and the protected list of a computer that hosts prod beside the work of agents.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker-status.mjs
// (which passes withProd, idleLeaves and notBusy on to broker.mjs), broker-stacks.mjs, broker-ports.mjs,
// broker-escape.mjs, attention.mjs, stop-server.mjs, stack-doctor.mjs and full-check.mjs, and loaded by name by
// run-ledger.mjs's stop rule; it has no command line. It uses Node built-ins only (it imports no kit file, so any kit
// file may load it) and starts nothing. Importing it runs nothing; the system
// argument of each function is for tests, which replace SYSTEM's file reads, the state folder and the clock. Nothing
// else changes where the machine file is read from: no option, variable or setting.
//
// THE MACHINE FILE: `/etc/saen-kit/machine.json`, owned by root and written by no one else (an agent of this user
// cannot change it), first; else `~/.config/saen-kit/machine.json` of this user (status says "not protected from
// agents": an agent of this user can change it; the guard layer's watch puts back a change made during an agent's
// call). The first one there is the one read: one that is a link, not a plain file, owned by another, writable by
// group or others, over 64 KB, not JSON or not of the shape below is BAD, and the other place is not looked at then.
//   { "prod": { "reserveCpu": <whole number, 0 or more>, "reserveMemGb": <number, 0 or more>,
//               "protected": { "processes": [<text>], "containers": [<name>], "ports": [<1 to 65535>] } } }
// Each key of `prod` may be left out (0, or an empty list); any other key inside `prod` or `protected` is BAD (a typo
// must not leave prod unprotected); keys beside `prod` are left for later releases. A process entry names a process by
// its executable's full path, the executable's file name (or the 15-character name the kernel shows), its systemd
// unit (`postgresql.service`), or its pid as text; a container entry is a container's name.
// THE STATES (machineOf): `none` (no machine file was ever seen here: the kit works as 1.9.6, `broker.mjs status` says
// "no prod reserve"), `ok`, `missing` (seen before, gone now) and `bad`. Once a machine file is seen (ok or bad) its
// path is REMEMBERED in `~/.saen-kit/check-records/prod-machine.json` (0600; the records guard refuses an agent's
// write there), always: SAEN_STATE_DIR does not move it, so a run with another state folder still knows prod was seen. While the state is missing or bad every lease is refused with the reason (broker.mjs exit 3), every
// stop path refuses (it cannot know what is protected), and the free-port command refuses, until the owner puts the
// file back or fixes it, or removes the remembered file when this computer no longer hosts prod.
// THE PROD RESERVE is a separate term beside the broker's own reserve (broker.reserveCpu and reserveMemGb, each at most a
// quarter of the computer): never capped by it, never lent. withProd adds it to broker.mjs's limits, so every booking
// path counts it: the class range (classRange's `prod`), the minimum check, the free room (broker-status.mjs freeOf) and
// so judgedRoom, the aged grant's booking, the lent room (broker-caps.mjs lendRoom; its lent-memory cap stays the
// broker's own reserve, `lentCapGb`, so what borrowers may grow back into never reaches prod's part), the empty-machine
// grant (idleLeaves: with no lease live a run starts at its minimum only when that leaves prod's part), the stack pool
// (memGbOf) and the full check's memory limit (lessProd). PROTECTED PROCESSES' OWN CPU (notBusy): the CPUs they used
// over the last 5 to 30 s (their /proc times, kept in `<state>/use/prod.json`), at most the prod reserve, are taken off
// the measured busy cores, because the prod reserve already holds them; a container's use is not read and stays busy.
// Memory is not handed back: prod's own memory is out of MemAvailable already and the reserve is counted on top, as
// a sum of resident sizes can count shared pages twice.
// CAPS OFF: the reserve is still booked, but nothing stops a run from using more than its grant; `status` says "prod
// reserve not enforced (caps off)". The protection covers brokered runs under live caps only.
// THE PROTECTED LIST: a lease's ports and port blocks, a pool stack's ports and the free-port command never give a
// protected port; stop-server.mjs, run-ledger.mjs's stop rule, attention.mjs's stray servers, broker-stacks.mjs's stack
// commands, stack-doctor.mjs and broker-escape.mjs (it never moves a protected process into a lease's scope) leave
// every protected process, container and port alone.
//
//   machineOf(system)          { state, path, fromAgentsProtected, reserveCpu, reserveMemGb, protected: { processes,
//                              containers, ports }, reason }: numbers 0 and lists empty unless `ok`
//   isProtectedPort(port, machine), isProtectedProcess({ exe, unit, pid, name }, machine), isProtectedContainer(name,
//                              machine)  booleans; false unless the machine is `ok`
//   unsure(machine)            true when it is `missing` or `bad` (every lease and stop is refused)
//   procOf(pid, system)        { pid, exe, unit, name } of a Linux process (null where unread)
//   protectedPid(pid, machine, system)  isProtectedProcess of procOf, read only when the machine lists processes
//   withProd(reserve, system, fail)  broker.mjs's limits: { reserveCpu, reserveMemGb (both with prod's), lentCapGb, prod:
//                              { cpu, memGb, machine } }; throws fail(3, reason) when unsure
//   idleLeaves(me, free, limits), notBusy(busy, limits, system), ownCpu(machine, system), memGbOf(system),
//   stackRefused(label, system), lessProd(bytes, system), statusLine(limits, caps), parseMachine(text)   see above
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'

export const ETC_FILE = '/etc/saen-kit/machine.json'
const MEMORY = ['check-records', 'prod-machine.json']
const MAX_BYTES = 64 * 1024
const GIB = 1024 ** 3
const USER_HZ = 100
const [KEEP_MS, MEAN_MIN_MS, PAIR_MIN_MS, KEPT_MAX] = [30_000, 5_000, 1_000, 40]
const PROD_KEYS = ['reserveCpu', 'reserveMemGb', 'protected']
const LIST_KEYS = ['processes', 'containers', 'ports']
const CONTAINER = /^\/?([A-Za-z0-9][A-Za-z0-9_.-]{0,127})$/
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const shown = (text) => String(text).replace(/[^\x20-\x7e]/g, '?').slice(0, 200)
const gb = (n) => String(Math.floor(n * 10 + 1e-9) / 10)

/** What this file reads, replaced by tests. statMachine: { link, file, uid, mode, size } or null when not there. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  uid: process.getuid ? process.getuid() : -1,
  home: () => userInfo().homedir,
  stateDir: () => process.env.SAEN_STATE_DIR, // the kit's one state folder rule (run-ledger.mjs), not a machine-file path
  machinePaths: (home) => [ETC_FILE, join(home, '.config', 'saen-kit', 'machine.json')],
  statMachine: (path) => {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    return stat === undefined ? null : { link: stat.isSymbolicLink(), file: stat.isFile(), uid: stat.uid, mode: stat.mode, size: stat.size }
  },
  /** The file's bytes, never through a link. */
  readMachine: (path) => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      if (!fstatSync(fd).isFile()) throw new Error('not a plain file')
      const bytes = Buffer.alloc(MAX_BYTES + 1)
      return bytes.subarray(0, readSync(fd, bytes, 0, bytes.length, 0))
    } finally { closeSync(fd) }
  },
  readFile: (path) => readFileSync(path),
  readDir: (path) => readdirSync(path),
  readLink: (path) => readlinkSync(path),
  wall: () => Date.now(),
})
/** The caller's system with this file's own readers filled in where it has none. */
const full = (given) => (given === SYSTEM || given === undefined || given === null ? SYSTEM : { ...SYSTEM, ...given })

const EMPTY = Object.freeze({ reserveCpu: 0, reserveMemGb: 0, protected: Object.freeze({ processes: Object.freeze([]), containers: Object.freeze([]), ports: Object.freeze([]) }) })
const shape = (state, path, fromAgentsProtected, reason, prod = EMPTY) =>
  ({ state, path, fromAgentsProtected, reserveCpu: prod.reserveCpu, reserveMemGb: prod.reserveMemGb, protected: { processes: [...prod.protected.processes], containers: [...prod.protected.containers], ports: [...prod.protected.ports] }, reason })

/** The machine file's text as { prod } or { why }. See THE MACHINE FILE. */
export function parseMachine(text) {
  const NOT_JSON = Symbol('not JSON')
  const value = attempt(() => JSON.parse(text), NOT_JSON)
  if (value === NOT_JSON) return { why: 'is not JSON' }
  if (!isObject(value) || !isObject(value.prod)) return { why: 'has no `prod` object' }
  const extra = Object.keys(value.prod).find((key) => !PROD_KEYS.includes(key))
  if (extra !== undefined) return { why: `has an unknown key prod.${shown(extra)}` }
  const { reserveCpu = 0, reserveMemGb = 0, protected: list = {} } = value.prod
  if (!Number.isInteger(reserveCpu) || reserveCpu < 0 || reserveCpu > 4096) return { why: 'has a prod.reserveCpu that is not a whole number from 0 to 4096' }
  if (typeof reserveMemGb !== 'number' || !Number.isFinite(reserveMemGb) || reserveMemGb < 0 || reserveMemGb > 65536) return { why: 'has a prod.reserveMemGb that is not a number from 0 to 65536' }
  if (!isObject(list)) return { why: 'has a prod.protected that is not an object' }
  const other = Object.keys(list).find((key) => !LIST_KEYS.includes(key))
  if (other !== undefined) return { why: `has an unknown key prod.protected.${shown(other)}` }
  const { processes = [], containers = [], ports = [] } = list
  const listOf = (items, good) => Array.isArray(items) && items.length <= 1024 && items.every(good)
  if (!listOf(processes, (one) => typeof one === 'string' && one.length > 0 && one.length <= 256 && !/[\x00-\x1f\x7f]/.test(one))) return { why: 'has a prod.protected.processes that is not a list of names' }
  if (!listOf(containers, (one) => typeof one === 'string' && CONTAINER.test(one))) return { why: 'has a prod.protected.containers that is not a list of container names' }
  if (!listOf(ports, (one) => Number.isInteger(one) && one >= 1 && one <= 65535)) return { why: 'has a prod.protected.ports that is not a list of ports from 1 to 65535' }
  return { prod: { reserveCpu, reserveMemGb, protected: { processes: [...new Set(processes)], containers: [...new Set(containers.map((one) => CONTAINER.exec(one)[1]))], ports: [...new Set(ports)] } } }
}

/** The state folder (run-ledger.mjs's rule: SAEN_STATE_DIR when a full path, else ~/.saen-kit), or null. */
function stateOf(system) {
  const given = attempt(() => system.stateDir(), null)
  if (given !== undefined && given !== null) return typeof given === 'string' && isAbsolute(given) ? resolve(given) : null
  const home = attempt(() => system.home(), null)
  return typeof home === 'string' && isAbsolute(home) ? join(home, '.saen-kit') : null
}
/** A folder of this user's alone (made 0700 when missing), or false. */
function ownFolder(path, uid) {
  attempt(() => mkdirSync(path, { mode: 0o700 }))
  const stat = attempt(() => lstatSync(path))
  return stat !== null && stat.isDirectory() && stat.uid === uid && (stat.mode & 0o077) === 0
}
/** The folder of the remembered machine file: ~/.saen-kit always, never moved by SAEN_STATE_DIR (final review #18), so
 * a run with another state folder still knows that prod was seen on this computer. null without a full home path. */
function memoryOf(system) {
  const home = attempt(() => system.home(), null)
  return typeof home === 'string' && isAbsolute(home) ? join(home, '.saen-kit') : null
}
/** The remembered machine file: { path, seenAt }, or null. */
function recall(system) {
  const state = memoryOf(system)
  if (state === null) return null
  const file = join(state, ...MEMORY)
  const stat = attempt(() => lstatSync(file))
  if (stat === null || !stat.isFile() || stat.uid !== system.uid || stat.size > MAX_BYTES) return null
  const value = attempt(() => JSON.parse(readFileSync(file, 'utf8')))
  return typeof value?.path === 'string' && value.path.length > 0 ? { path: value.path, seenAt: typeof value.seenAt === 'string' ? value.seenAt : '?' } : null
}
/** Remembers the machine file at `path` (once; again when its path changed). Never throws. */
function remember(path, system) {
  attempt(() => {
    if (recall(system)?.path === path) return
    const state = memoryOf(system)
    if (state === null || !ownFolder(state, system.uid) || !ownFolder(join(state, MEMORY[0]), system.uid)) return
    const draft = join(state, MEMORY[0], `.${randomUUID()}`)
    try {
      writeFileSync(draft, `${JSON.stringify({ path, seenAt: new Date(system.wall()).toISOString() })}\n`, { flag: 'wx', mode: 0o600 })
      renameSync(draft, join(state, ...MEMORY))
    } finally {
      attempt(() => rmSync(draft, { force: true }))
    }
  })
}
const forgetHint = (system) => `${memoryOf(system) ?? '~/.saen-kit'}/${MEMORY.join('/')}`

/** One machine file that is there: ok or bad. first: the root-owned place. */
function readOne(path, stat, first, system) {
  const bad = (why) => shape('bad', path, first, `the machine file ${shown(path)} ${why}: every lease is refused until the owner fixes it`)
  if (stat === undefined) return bad('cannot be read')
  if (stat.link) return bad('is a link, which is refused')
  if (!stat.file) return bad('is not a plain file')
  if (first ? stat.uid !== 0 : stat.uid !== system.uid && stat.uid !== 0) return bad(first ? 'is not owned by root' : 'is owned by another user')
  if ((stat.mode & 0o022) !== 0) return bad('may be written by group or others')
  if (stat.size > MAX_BYTES) return bad('is over 64 KB')
  const bytes = attempt(() => system.readMachine(path))
  if (bytes === null) return bad('cannot be read')
  if (bytes.length > MAX_BYTES) return bad('is over 64 KB')
  const parsed = parseMachine(bytes.toString('utf8'))
  return parsed.prod === undefined ? bad(parsed.why) : shape('ok', path, first, null, parsed.prod)
}

/** The machine file's state. See THE STATES at the top of this file. */
export function machineOf(given = SYSTEM) {
  const system = full(given)
  const paths = attempt(() => system.machinePaths(system.home()), null) ?? attempt(() => SYSTEM.machinePaths(''), [ETC_FILE]).slice(0, 1)
  for (const [at, path] of paths.entries()) {
    let stat
    try { stat = system.statMachine(path) } catch { stat = undefined } // cannot be read (EACCES on its folder): bad, never "not there"
    if (stat === null) continue // not there
    const found = readOne(path, stat, at === 0, system)
    remember(path, system)
    return found
  }
  const seen = recall(system)
  if (seen === null) return shape('none', null, false, null)
  return shape('missing', seen.path, false, `the machine file ${shown(seen.path)} was seen here (${shown(seen.seenAt)}) and is missing now: every lease is refused until the owner puts it back, or removes ${shown(forgetHint(system))} when this computer no longer hosts prod`)
}

export const unsure = (machine) => machine?.state === 'missing' || machine?.state === 'bad'
const listed = (machine, key) => (machine?.state === 'ok' && Array.isArray(machine.protected?.[key]) ? machine.protected[key] : [])
export const isProtectedPort = (port, machine) => listed(machine, 'ports').includes(Number(port))
export const isProtectedContainer = (name, machine) => typeof name === 'string' && listed(machine, 'containers').includes(name.replace(/^\//, ''))
/** See THE MACHINE FILE for what an entry matches. */
export function isProtectedProcess(one, machine) {
  const exe = typeof one?.exe === 'string' && one.exe.length > 0 ? one.exe.replace(/ \(deleted\)$/, '') : null
  const names = [exe, exe === null ? null : basename(exe), one?.unit, one?.name, Number.isSafeInteger(one?.pid) ? String(one.pid) : null].filter((value) => typeof value === 'string' && value.length > 0)
  return listed(machine, 'processes').some((entry) => names.includes(entry))
}
/** { pid, exe, unit, name } of a Linux process: its executable, its deepest systemd unit, its kernel name. */
export function procOf(pid, given = SYSTEM) {
  const system = full(given)
  const exe = attempt(() => String(system.readLink(`/proc/${pid}/exe`)))
  const group = attempt(() => system.readFile(`/proc/${pid}/cgroup`).toString('latin1').split('\n').find((line) => line.startsWith('0::'))?.slice(3) ?? null)
  const unit = typeof group === 'string' ? (group.split('/').reverse().find((part) => /\.(?:service|scope)$/.test(part)) ?? null) : null
  const stat = attempt(() => system.readFile(`/proc/${pid}/stat`).toString('latin1'), '')
  const name = stat.includes('(') ? stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')')) : null
  return { pid, exe, unit, name }
}
/** Whether pid is a protected process; reads /proc only when the machine lists processes. */
export const protectedPid = (pid, machine, system) => listed(machine, 'processes').length > 0 && isProtectedProcess(procOf(pid, system), machine)

/** broker.mjs's limits with the prod reserve beside the broker's own. See THE PROD RESERVE. */
export function withProd(reserve, given = SYSTEM, fail = (exit, text) => Object.assign(new Error(text), { exit })) {
  const machine = machineOf(given)
  if (unsure(machine)) throw fail(3, machine.reason)
  const [cpu, memGb] = [machine.reserveCpu, machine.reserveMemGb] // 0 unless ok
  return { reserveCpu: reserve.reserveCpu + cpu, reserveMemGb: reserve.reserveMemGb + memGb, lentCapGb: reserve.reserveMemGb, prod: { cpu, memGb, machine } }
}
const termOf = (limits) => (limits?.prod?.cpu > 0 || limits?.prod?.memGb > 0 ? limits.prod : null)
/** The empty-machine grant leaves prod's part: the run's minimum fits the free room with the broker's own reserve. */
export function idleLeaves(me, free, limits) {
  const prod = termOf(limits)
  if (prod === null) return true
  const raw = (part) => free[part] - (free.short?.[part] ?? 0)
  return me.cpu.min <= raw('cpu') + (limits.reserveCpu - prod.cpu) && me.mem.min <= raw('mem') + (limits.reserveMemGb - prod.memGb) + 1e-9
}
/** The busy cores (or the load) less what the protected processes used of the prod reserve. */
export function notBusy(busy, limits, system) {
  const prod = termOf(limits)
  if (!Number.isFinite(busy) || prod === null || !(prod.cpu > 0)) return busy
  const own = attempt(() => ownCpu(prod.machine, system))
  return Number.isFinite(own) && own > 0 ? Math.max(0, busy - Math.min(own, prod.cpu)) : busy
}
/** The protected processes' CPU times now: { pid: [start, ticks] } (Linux /proc), or null. */
function ownTicks(machine, system) {
  if (system.platform !== 'linux' || listed(machine, 'processes').length === 0) return null
  const procs = {}
  for (const name of system.readDir('/proc').filter((one) => /^[1-9]\d*$/.test(one))) {
    const stat = attempt(() => system.readFile(`/proc/${name}/stat`).toString('latin1'), '')
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    if (fields.length < 20) continue
    if (isProtectedProcess(procOf(Number(name), system), machine)) procs[name] = [fields[19], Number(fields[11]) + Number(fields[12])] // starttime; utime + stime
  }
  return procs
}
/** The CPUs the protected processes used over the last 5 to 30 s (else 1 s or more), or null. Keeps use/prod.json. */
export function ownCpu(machine, given = SYSTEM) {
  const system = full(given)
  const procs = ownTicks(machine, system)
  const state = stateOf(system)
  if (procs === null || state === null || !ownFolder(state, system.uid) || !ownFolder(join(state, 'use'), system.uid)) return null
  const [file, now] = [join(state, 'use', 'prod.json'), system.wall()]
  const kept = attempt(() => JSON.parse(readFileSync(file, 'utf8')).samples, []).filter((one) => Number.isFinite(one?.at) && one.at <= now && one.at >= now - KEEP_MS && isObject(one.procs))
  const base = kept.find((one) => one.at <= now - MEAN_MIN_MS) ?? kept.findLast((one) => one.at <= now - PAIR_MIN_MS)
  if (!(kept.at(-1)?.at > now - PAIR_MIN_MS)) {
    attempt(() => {
      const draft = join(state, 'use', `.${randomUUID()}`)
      writeFileSync(draft, JSON.stringify({ samples: [...kept, { at: now, procs }].slice(-KEPT_MAX) }), { flag: 'wx', mode: 0o600 })
      renameSync(draft, file)
    })
  }
  if (base === undefined) return null
  let ticks = 0
  for (const [pid, [start, used]] of Object.entries(procs)) {
    const then = base.procs[pid]
    if (Array.isArray(then) && then[0] === start && used >= then[1]) ticks += used - then[1]
  }
  return ticks / USER_HZ / ((now - base.at) / 1000)
}
/** The prod memory reserve for the stack pool: its GB, 0 without one, Infinity when unsure (no stack starts). */
export function memGbOf(given = SYSTEM) {
  const machine = machineOf(given)
  return unsure(machine) ? Infinity : machine.reserveMemGb
}
/** broker-stacks.mjs: true when no stack command may run for `label` (a protected container's name, or unsure). */
export function stackRefused(label, given = SYSTEM) {
  const machine = machineOf(given)
  return unsure(machine) || isProtectedContainer(label, machine)
}
/** The full check's computer memory (bytes) less the prod memory reserve; throws when unsure. */
export function lessProd(bytes, given = SYSTEM) {
  const machine = machineOf(given)
  if (unsure(machine)) throw new Error(machine.reason)
  return Number.isFinite(bytes) ? Math.max(0, bytes - machine.reserveMemGb * GIB) : bytes
}
/** `broker.mjs status`'s prod line, or null when the limits could not be read. */
export function statusLine(limits, caps) {
  const machine = limits?.prod?.machine
  if (machine === undefined) return null
  if (machine.state !== 'ok') return machine.state === 'none' ? 'prod: no prod reserve' : `prod: ${machine.reason}`
  const list = machine.protected
  const of = `${list.processes.length} processes, ${list.containers.length} containers and ${list.ports.length} ports protected`
  const agents = machine.fromAgentsProtected ? '' : '; not protected from agents'
  const enforced = caps?.on === true ? '' : '; prod reserve not enforced (caps off)'
  return `prod: reserve ${machine.reserveCpu} CPUs and ${gb(machine.reserveMemGb)} GB beside the broker's; ${of} (${shown(machine.path)}${agents})${enforced}`
}
