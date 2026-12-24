// broker-caps.mjs: live CPU and memory caps for the runs broker.mjs starts, and what they use.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs; it
// has no command line. It uses Node built-ins and starts only systemctl, systemd-run (through broker.mjs) and docker,
// each from a list of arguments, never through a shell, each with a 10 s limit. The one file it writes is
// use/<lease>.json (USE SAMPLES). Importing it runs nothing; the system argument of each function is for tests.
//
// CAPS ON: Linux, broker.caps `auto`, cgroup v2, a user session (XDG_RUNTIME_DIR), a user systemd that answers
// `systemctl --user show` as running or degraded, and the cpu and memory controllers delegated to it.
// THE SCOPE: each run starts as `systemd-run --user --scope --quiet --unit=saen-<lease id> --slice=app.slice -p
// CPUQuota=<CPUs x 100>% [-p MemoryHigh=<GB>G -p MemoryMax=<limit>G] -- <command>`; its lease records the scope's
// control group (`scope`). MEMORY CAPS only for a run that stated its range (`run --mem`, the lease's `memCap`); a
// run without one gets none (R18), and its memory is only counted. MemoryHigh is the larger of the grant and 1.25 x
// what the run uses now: past it the kernel throttles and reclaims, it stops nothing. MemoryMax, the hard stop, is
// the largest of the run's memory maximum, 1.25 x its grant and 1.25 x what it uses now. Both are rounded up to 0.1
// GB: never below what the run uses.
// THE COMMAND AS GIVEN: systemd-run fills in `${NAME}` and turns `$$` into `$` in its command's arguments, so from
// systemd 254 on (the first that knows it) it also gets `--expand-environment=no`; the lease records it (`literal`).
// With an older version, or one that cannot be read, the run starts without it.
// GIVE-BACK (rebalance, under broker.mjs's lock, when a run waits and cannot fit, when a lease ends and when a waiting
// run leaves): only for THE HEAD, the first waiting run that no name blocks. When it lacks CPUs or memory, counted
// from the real free figures (what other work holds below 0 included), runs of a lower class only (nightly first, then
// builder; the most recently started first) are lowered towards their minimum: CPUs one for one, memory only down to
// the larger of the minimum and 1.25 x what the run uses. Only when that makes the whole room the head needs;
// otherwise nothing is lowered, and running runs of a higher class than the head are raised back. When the head has
// room now, nothing changes: the room is the head's. When nothing waits (or every waiting run is blocked by a name),
// runs below their maximum are raised back (release first, then final, builder, nightly; the earliest first) within the
// free room. Each change is `systemctl --user set-property --runtime saen-<id>.scope CPUQuota=… [MemoryHigh=…
// MemoryMax=…]`; a scope that has ended is skipped without an error. After one call that does not answer, this process
// makes no more (said once), so the lock is never held long. It never stops a process. Then (settle, after the lock)
// one line per change and, when the CPU grant changed, the running containers labelled `saen.lease=<id>` get `docker
// update --cpus <CPUs>`: CPU only, never --memory (a container's use is not in the lease, and a memory limit below it
// would kill the container). Docker missing or not answering is said once and not asked again.
// THE RESERVE (reserveOf, for broker.mjs and broker-stacks.mjs alike): broker.reserveCpu and reserveMemGb, each at
// most a quarter of the computer. THE CLASS RANGE (classRange): the CPUs of `broker.mjs run` without --cpu.
// USE SAMPLES (broker.lend, story 112.43): sampleCpu(lease) adds the CPU-seconds of the lease's own work now (its scope's
// cpu.stat usage_usec, as broker-idle.mjs reads it, else the user and system time of its process tree; Linux; containers
// are not read, the load cap below covers them) and, when it can be read, its memory (`mem`, bytes, useOf; story 114.1)
// to `use/<lease>.json` in the state folder (0600, the folder 0700; the last 60 s). cpuUsed(lease): the CPUs used from its
// newest sample (at most 30 s old) back to the latest one 10 s or more before it; null without two such samples.
// activity(lease): { cpu: the CPUs used over the kept 60 s, memDelta: the largest less the smallest memory reading over
// them (bytes) }, each null without two readings. used(lease): { cpu (cpuUsed), mem }: mem is the highest memory reading
// of the last 60 s; a lease older than 60 s with none (started by 1.9.2) is read live; a lease younger than 60 s, or
// unreadable, is null (its whole grant). dropUse(id) removes the file.
// THE LENT ROOM (lendRoom, broker.lend on; story 114.1): the free room with each running lease counted at what it uses,
// not at what it booked. CPUs: its use over the last measured window (cpuUsed; null, unmeasured, counts its grant) x
// 1.25, never below its minimum, never above its grant. Memory: it holds back max(0, min(grant - used, margin)), margin
// the larger of 1 GB and 15% of its grant (its minimum plays no part: a fixed booking lends; unread holds its grant).
// Capped by the machine: never more CPUs than idle by the one-minute load, never more memory than MemAvailable, less the
// reserve in both (broker.mjs's limits: prod-guard.mjs's prod reserve with it); a load or memory that cannot be read lends nothing. The memory grants of the live leases that
// borrowed memory (`lent`, `lentMem` not false) together never pass reserveMemGb (the room is at most what they leave;
// rebalance and squeeze raise such a lease's memory only within it, snapshot.lentCapGb). short.cpu: how far the counted CPUs pass the room (the holds of workers.mjs
// counted). TAKE-BACK (takeBack): while short, runs that borrowed (`lent`) are lowered towards their minimum, newest
// first, CPUQuota only (memory is never lowered); nothing is stopped. settle says `took back <n> CPUs from ...`.
// MEMORY SQUEEZE (squeezed, squeeze; story 113.3): see that section below.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus, freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { openState, SYSTEM as LEDGER_SYSTEM, safeText } from './run-ledger.mjs'

const [NAME, GIB] = ['broker', 1024 ** 3]
const CLASSES = ['release', 'final', 'builder', 'nightly']
const TIMEOUT_MS = 10_000
const LITERAL_FROM = 254 // systemd-run --expand-environment
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const CGROUP_PATH = /^[\w@.:-]+(?:\/[\w@.:-]+)*$/
const CONTAINER = /^[0-9a-f]{12,64}$/
const TOOL_ENV = ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT']
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const sum = (list, of) => list.reduce((total, one) => total + of(one), 0)
const tenth = (n) => Math.floor(n * 10 + 1e-9) / 10
const tenthUp = (n) => Math.ceil(n * 10 - 1e-9) / 10
const gb = (n) => String(tenth(n))
const rank = (entry) => CLASSES.indexOf(entry.class)

/** broker.mjs's reserve (and the stack pool's, M5): the set one (defaults 4 CPUs, 8 GB), at most a quarter of the
 * computer (CPUs: at least 1, at most all but 1). */
export function reserveOf(settings, cpus, totalGb) {
  const { reserveCpu = 4, reserveMemGb = 8 } = settings?.broker ?? {}
  return { reserveCpu: Math.max(0, Math.min(reserveCpu, Math.max(1, Math.floor(cpus / 4)), cpus - 1)), reserveMemGb: Math.min(reserveMemGb, tenth(totalGb / 4)) }
}
/** The least CPUs of a full run: fullCheck.minShards (6) x cpuPerShard (2); 0 without commands.unitAll (1.8.4's rules). */
export function leastCpus(settings) {
  if (typeof settings?.commands?.unitAll !== 'string') return 0
  const { minShards, cpuPerShard } = settings.fullCheck ?? {}
  const whole = (value, otherwise) => (Number.isInteger(value) && value > 0 ? value : otherwise)
  return whole(minShards, 6) * whole(cpuPerShard, 2)
}
/** A class's CPUs when `broker.mjs run` has no --cpu (one rule, BATCHES "The final class's CPUs and test ports"). room:
 * the machine's CPUs less reserveOf's. Final and release: broker.classCpu (`half-3/4`, the default: min = 4, never more
 * than 1.9.2's least, which is half the room, at least 1, and for final with commands.unitAll set leastCpus, at most the
 * room (116.5, R4: the lease starts small; full-check-results.mjs still waits for leastCpus); max = the largest of 1.9.2's
 * least, three quarters of the room and a builder's maximum) or its `<min>[-<max>]`. Builder and nightly: 1-4, at most the room. Bounds: 1 <= min <= max <= room. */
export function classRange(cls, settings, cpus, prod = 0) { // prod: prod-guard.mjs's CPU reserve, a term of its own
  const room = cpus - reserveOf(settings, cpus, 0).reserveCpu - prod
  const builder = { min: 1, max: Math.min(4, room) }
  const text = ['final', 'release'].includes(cls) ? String(settings?.broker?.classCpu?.[cls] ?? 'half-3/4') : ''
  const [match, old] = [/^(\d{1,4})(?:-(\d{1,4}))?$/.exec(text), cls === 'final' && leastCpus(settings) > 0 ? Math.min(room, leastCpus(settings)) : Math.max(1, Math.floor(room / 2))]
  if (text === 'half-3/4') return { min: Math.min(4, old), max: Math.max(old, Math.floor((3 * room) / 4), builder.max) }
  return match === null ? builder : { min: Number(match[1]), max: match[2] === undefined ? undefined : Number(match[2]) }
}
/** The machine's CPUs, which the broker shares: os.cpus(), never availableParallelism(), which inside a lease's scope
 * is the scope's CPUQuota (R12); availableParallelism() only when os.cpus() lists none. os: for tests. */
export const machineCpus = (os = { cpus, availableParallelism }, listed = attempt(() => os.cpus().length, 0)) => (listed > 0 ? listed : os.availableParallelism())
/** Linux: MemTotal and MemAvailable; macOS: the memory size and vm_stat's free, inactive and speculative pages. */
export function readMemory(system) {
  return attempt(() => {
    if (system.platform === 'linux') {
      const text = system.readFile('/proc/meminfo').toString('latin1')
      const kb = (key) => Number(new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(text)?.[1]) * 1024
      const found = { total: kb('MemTotal'), available: kb('MemAvailable') }
      return found.total > 0 && found.available >= 0 ? found : null
    }
    const text = system.tool('/usr/bin/vm_stat', [])?.text ?? ''
    const page = Number(/page size of (\d+) bytes/.exec(text)?.[1])
    const pages = (key) => Number(new RegExp(`^Pages ${key}:\\s+(\\d+)\\.$`, 'm').exec(text)?.[1] ?? 0)
    return { total: totalmem(), available: page > 0 ? (pages('free') + pages('inactive') + pages('speculative')) * page : freemem() }
  })
}
const [MAC_PS, MAC_ROW] = [['-A', '-ww', '-o', 'pid=', '-o', 'pgid=', '-o', 'rss=', '-o', 'lstart='], /^ *(\d+) +(\d+) +(\d+) +([A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d\d:\d\d:\d\d \d{4}) *$/]
const macGroup = (lease, system, rows = system.tool('/bin/ps', MAC_PS).text.split('\n').map((line) => MAC_ROW.exec(line)).filter(Boolean).map(([, pid, pgid, kb, start]) => ({ pid: Number(pid), pgid: Number(pgid), kb: Number(kb), start, at: Date.parse(`${start} UTC`) })), leader = rows.find((one) => one.pid === lease.pgid && one.pgid === lease.pgid && one.start === lease.pgidStart)) => (leader === undefined ? 0 : sum(rows.filter((one) => one.pgid === leader.pgid && one.at >= leader.at), (one) => one.kb) * 1024)
/** A lease's use: its scope's memory.current (a path inside /sys/fs/cgroup), else its process tree's RSS (Linux /proc;
 * macOS, macGroup: the rss of the command's group lease.pgid, its leader the one started at pgidStart, none older). Bytes, or null when unread. */
export function useOf(lease, system) {
  return attempt(() => {
    if (lease.scope !== undefined) return scopeDir(lease) === null ? null : Number(system.readFile(`${scopeDir(lease)}/memory.current`).toString('latin1').trim())
    if (system.platform === 'darwin') return lease.pgid > 1 && typeof lease.pgidStart === 'string' ? macGroup(lease, system) : null // never the run's own pid
    const children = new Map()
    for (const name of system.readDir('/proc').filter((one) => /^\d+$/.test(one))) {
      const stat = attempt(() => system.readFile(`/proc/${name}/stat`).toString('latin1'), '')
      const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) // the name may hold anything
      if (parent > 0) (children.get(parent) ?? children.set(parent, []).get(parent)).push(Number(name))
    }
    let total = 0
    for (const todo = [lease.pid]; todo.length > 0; ) {
      const pid = todo.pop()
      total += Number(/^VmRSS:\s+(\d+) kB$/m.exec(attempt(() => system.readFile(`/proc/${pid}/status`).toString('latin1'), ''))?.[1] ?? 0) * 1024
      todo.push(...(children.get(pid) ?? []))
    }
    return total
  })
}
/** run-ledger.mjs's system and what the caps need besides. broker.mjs's SYSTEM includes it. */
export const SYSTEM = Object.freeze({
  ...LEDGER_SYSTEM,
  env: () => process.env,
  ppid: () => process.ppid,
  memory: () => readMemory(LEDGER_SYSTEM),
  /** The bytes a lease uses now, or null. A method: it reads through the system it is called on. */
  memoryUse(lease) { return useOf(lease, this) },
  /** For broker-log.mjs (story 113.3), which does not import this file: cpuUsed, cpuSecondsOf and inChain through it. */
  cpuUsed(lease) { return cpuUsed(lease, this) },
  cpuSecondsOf(lease) { return cpuSecondsOf(lease, this) },
  inChain(waiter, caller) { return inChain(waiter, caller, this) },
  /** A program with a list of arguments, no shell: { status, text }, or { why } when it is missing, late or cannot start. */
  exec: (program, args, env) => {
    const ran = spawnSync(program, args, { env, stdio: ['ignore', 'pipe', 'ignore'], timeout: TIMEOUT_MS, maxBuffer: 1024 * 1024, encoding: 'utf8', shell: false })
    if (ran.error?.code === 'ENOENT') return { why: 'missing' }
    if (ran.error?.code === 'ETIMEDOUT') return { why: `no answer in ${TIMEOUT_MS / 1000} s` }
    return ran.error || ran.status === null ? { why: 'it could not be started' } : { status: ran.status, text: ran.stdout }
  },
})
/** The environment systemctl and docker get: only what finds the user's session and docker, and LC_ALL=C. */
function toolEnv(system) {
  const env = attempt(() => system.env(), {}) ?? {}
  return Object.fromEntries([...TOOL_ENV.filter((key) => typeof env[key] === 'string').map((key) => [key, env[key]]), ['LC_ALL', 'C']])
}
/** Whether live caps are on here: { on, reason, root, literal? } (root: user systemd's control group, when on; literal:
 * true when systemd-run knows --expand-environment, not there when not or when its version cannot be read). settings: the
 * broker settings as broker.mjs reads them (`caps`), or null when they cannot be read. */
export function capsAvailable(settings, system = SYSTEM) {
  const off = (reason) => ({ on: false, reason })
  if (settings?.caps === 'off') return off('broker.caps is off')
  if (settings === null || settings === undefined) return off('the settings cannot be read')
  if (system.platform !== 'linux') return off('live caps need Linux with user systemd')
  const controllers = (path) => attempt(() => system.readFile(`/sys/fs/cgroup/${path}cgroup.controllers`).toString('latin1').trim().split(/\s+/))
  if (controllers('') === null) return off('no cgroup v2 at /sys/fs/cgroup')
  const env = toolEnv(system)
  if (env.XDG_RUNTIME_DIR === undefined && env.DBUS_SESSION_BUS_ADDRESS === undefined) return off('no user session (XDG_RUNTIME_DIR is not set)')
  const ran = system.exec('systemctl', ['--user', 'show', '-p', 'SystemState', '-p', 'ControlGroup', '-p', 'Version'], env)
  if (ran.why) return off(`systemctl is ${ran.why === 'missing' ? 'missing' : `not answering (${ran.why})`}`)
  const state = /^SystemState=(.*)$/m.exec(ran.text ?? '')?.[1]
  if (ran.status !== 0 || !['running', 'degraded'].includes(state)) return off(`user systemd is not running (${safeText(state || 'no answer').slice(0, 40)})`)
  const root = /^ControlGroup=\/(.*)$/m.exec(ran.text)?.[1] ?? ''
  if (!CGROUP_PATH.test(root) || root.split('/').some((part) => /^\.+$/.test(part))) return off('user systemd has no control group')
  const has = controllers(`${root}/`)
  if (!has?.includes('cpu') || !has.includes('memory')) return off('cpu and memory are not delegated to user systemd')
  const version = Number(/^Version=\D{0,10}(\d{1,6})/m.exec(ran.text)?.[1]) // `259.9-1`, `v254`
  return { on: true, reason: 'user systemd scopes', root, ...(version >= LITERAL_FROM ? { literal: true } : {}) }
}

const unit = (lease) => {
  if (!UUID.test(lease?.id ?? '')) throw new Error('not a lease id')
  return `saen-${lease.id}`
}
/** The scope's control group, under user systemd's (caps.root). */
export const scopeOf = (caps, id) => `${caps.root}/app.slice/${unit({ id })}.scope`
/** The properties of a lease's scope; useGb: what the run uses now. Memory only for a run that stated its range. */
const properties = (lease, useGb) => [
  `CPUQuota=${Math.round(lease.cpu.grant * 100)}%`,
  ...(lease.memCap === true ? [`MemoryHigh=${tenthUp(Math.max(lease.mem.grant, 1.25 * useGb))}G`, `MemoryMax=${tenthUp(Math.max(lease.mem.max, 1.25 * lease.mem.grant, 1.25 * useGb))}G`] : []),
]
/** The systemd-run arguments to put before a lease's command (the run uses nothing yet). */
export function startArgs(lease) {
  return ['systemd-run', '--user', '--scope', '--quiet', `--unit=${unit(lease)}`, '--slice=app.slice', ...(lease.literal === true ? ['--expand-environment=no'] : []), ...properties(lease, 0).flatMap((one) => ['-p', one]), '--']
}
const useGbOf = (lease, system) => {
  const used = attempt(() => system.memoryUse(lease))
  return Number.isFinite(used) && used > 0 ? used / GIB : 0
}
const systemdLate = new WeakSet() // the systems for which a set-property did not answer: no more calls (the lock)
/** Sets a lease's scope to its grant: true when set; false when it failed (an ended scope among others). */
function setScope(lease, system, useGb = useGbOf(lease, system)) {
  if (systemdLate.has(system)) return false
  const ran = system.exec('systemctl', ['--user', 'set-property', '--runtime', `${unit(lease)}.scope`, ...properties(lease, useGb)], toolEnv(system))
  if (ran.why) (systemdLate.add(system), system.err(`${NAME}: systemctl did not answer (${ran.why}); live caps are not changed again by this run\n`))
  return ran.status === 0
}
const dockerOff = new WeakSet() // the systems for which docker was found missing or not answering
/** Updates the running containers labelled with the lease: their number, or null when docker cannot be reached. */
export function containers(lease, system = SYSTEM) {
  if (dockerOff.has(system)) return null
  const env = toolEnv(system)
  const listed = system.exec('docker', ['ps', '-q', '--filter', `label=saen.lease=${lease.id}`], env)
  if (listed.why || listed.status !== 0) {
    dockerOff.add(system)
    system.err(`${NAME}: docker cannot be reached (${listed.why ?? 'its daemon did not answer'}); containers are not capped\n`)
    return null
  }
  const ids = listed.text.split('\n').map((one) => one.trim()).filter((one) => CONTAINER.test(one))
  if (ids.length === 0) return 0
  return system.exec('docker', ['update', '--cpus', String(lease.cpu.grant), ...ids], env).status === 0 ? ids.length : 0
}
/** Sets a lease's scope (when it has one) and its containers to its grant: { scope, containers }. */
export function apply(lease, system = SYSTEM) {
  return { scope: lease.scope === undefined ? null : setScope(lease, system), containers: containers(lease, system) }
}

const withGrant = (lease, cpu, mem) => ({ ...lease, cpu: { ...lease.cpu, grant: cpu }, mem: { ...lease.mem, grant: tenth(mem) } })
/** What runs of a lower class than the waiting run give, towards their minimum, while the waiting run lacks room;
 * null when it has room now. */
function giveBack(head, capped, free, system) {
  const short = free.short ?? { cpu: 0, mem: 0 } // what is missing below 0: other work holds it
  const need = { cpu: Math.max(0, head.cpu.min - free.cpu + short.cpu), mem: Math.max(0, tenthUp(head.mem.min - free.mem + short.mem)) }
  if (need.cpu === 0 && need.mem === 0) return null
  const lower = capped.filter((one) => rank(one) > rank(head)).sort((a, b) => rank(b) - rank(a) || b.since - a.since)
  const room = lower.map((one) => {
    const use = useGbOf(one, system)
    return { one, use, cpu: one.cpu.grant - one.cpu.min, mem: tenth(Math.max(0, one.mem.grant - Math.max(one.mem.min, Math.min(one.mem.grant, tenthUp(1.25 * use))))) }
  })
  if (sum(room, (r) => r.cpu) < need.cpu || sum(room, (r) => r.mem) < need.mem - 1e-9) return [] // cannot make room
  const changes = []
  for (const { one, use, cpu, mem } of room) {
    const give = { cpu: Math.min(need.cpu, cpu), mem: tenthUp(Math.min(need.mem, mem)) }
    if (give.cpu === 0 && give.mem === 0) continue
    const lease = withGrant(one, one.cpu.grant - give.cpu, one.mem.grant - give.mem)
    if (!setScope(lease, system, use)) continue // ended, or not started yet: the next one gives
    changes.push({ lease, cpu: -give.cpu, mem: -give.mem, for: head })
    need.cpu -= give.cpu
    need.mem = tenth(need.mem - give.mem + 1e-9)
    if (need.cpu <= 0 && need.mem <= 0) break
  }
  return changes
}
/** What the memory grants of the leases that borrowed memory may still grow by (THE LENT ROOM); 0 with no limit given. */
const lentMem = (one) => one.lent === true && one.lentMem !== false // a borrower whose memory fit the booked room: false
const lentLeft = (capGb, leases) => (Number.isFinite(capGb) ? Math.max(0, capGb - sum(leases.filter(lentMem), (one) => one.mem.grant)) : 0)
/** Raises runs below their maximum within the free room: higher classes first, then the earliest. */
function raiseBack(capped, free, system, lent) {
  const room = { cpu: free.cpu, mem: free.mem, lent }
  const changes = []
  for (const one of [...capped].sort((a, b) => rank(a) - rank(b) || a.since - b.since)) {
    const use = useGbOf(one, system)
    const unused = (grant) => Math.max(0, grant - use)
    const cpu = Math.max(0, Math.min(one.cpu.max - one.cpu.grant, room.cpu))
    const mem = tenth(Math.max(0, Math.min(one.mem.max - one.mem.grant, Math.max(0, use - one.mem.grant) + room.mem, lentMem(one) ? room.lent : Infinity)))
    if (cpu === 0 && mem === 0) continue
    const lease = withGrant(one, one.cpu.grant + cpu, one.mem.grant + mem)
    if (!setScope(lease, system, use)) continue
    room.cpu -= cpu
    room.lent -= lentMem(one) ? mem : 0
    room.mem -= unused(lease.mem.grant) - unused(one.mem.grant)
    changes.push({ lease, cpu, mem, for: null })
  }
  return changes
}
/** Gives room to the head, or back to runs below their maximum. snapshot: broker.mjs's { leases, queue (in order),
 * free ({ cpu, mem, short }), caps, head (the first waiting run no name blocks, or null; queue[0] when absent) }.
 * Returns the changes made: { lease (its new grant), cpu, mem (what changed: below 0 given back), for (the head, or
 * null) }. broker.mjs writes the leases. A MEMORY SQUEEZE (squeeze) is undone first, from the free room. */
export function rebalance(snapshot, system = SYSTEM) {
  if (snapshot?.caps?.on !== true || !snapshot.free) return []
  const raised = squeeze(snapshot, system)
  const now = (one) => raised.find((change) => change.lease.id === one.id)?.lease ?? one
  const free = { ...snapshot.free, mem: Math.max(0, tenth(snapshot.free.mem - sum(raised, (change) => change.squeeze.tookGb) + 1e-9)) }
  const capped = snapshot.leases.filter((one) => typeof one.scope === 'string').map(now)
  const head = 'head' in snapshot ? snapshot.head : snapshot.queue[0]
  const lent = lentLeft(snapshot.lentCapGb, snapshot.leases.map(now))
  if (head === undefined || head === null) return [...raised, ...raiseBack(capped, free, system, lent)]
  const given = giveBack(head, capped, free, system)
  if (given === null) return raised // the head has room now: nothing is raised with it (N1)
  // no squeeze can make the room: the free room goes back first to the running runs of a higher class than the head
  return [...raised, ...(given.length > 0 ? given : raiseBack(capped.filter((one) => rank(one) < rank(head)), free, system, lent))]
}
// ── memory squeeze (story 113.3, DW-3b) ──────────────────────────────────────
// A run whose memory sits at its MemoryHigh is throttled and reclaimed by the kernel even while the machine has memory
// free, and its stalls show as the machine's memory pressure (broker-psi.mjs). squeezed(lease): the scope's memory.high
// (a number, not `max`) and memory.current, read from its control group, with current at or above AT_HIGH x high;
// null when not, or when either or its memory.max cannot be read. squeeze(snapshot) (snapshot as rebalance's, caps on,
// free.mem above 0): each such run of a stated memory range (memCap), release first, then final, builder, nightly, the
// earliest first, gets MemoryHigh (`systemctl --user set-property --runtime saen-<id>.scope MemoryHigh=<GB>G`, only
// that) raised to its memory maximum when that is 0.1 GB or more above it and what it adds fits the free room, else to
// 1.25 x its use within the free room; never past its memory maximum or its MemoryMax, and never by less than 0.1 GB.
// The free room is broker.mjs's FREE MEMORY (MemAvailable less the reserve and the unused part of each grant) less the
// minimum memory of the waiting head (snapshot.head, else queue[0]), so a raise never reaches the reserve and never
// takes what the head needs; what a run is counted at there is the larger of its grant and its use, and only the part
// above that is taken. Its lease's memory grant becomes the new MemoryHigh. Nothing is lowered and
// nothing is stopped. settle says `raised MemoryHigh of <class> '<what>' to <GB> GB (it used <GB> GB at its limit of
// <GB> GB; <GB> GB free)`. Run by rebalance, and by broker.mjs's sampler of the run's own lease.
const AT_HIGH = 0.95
export function squeezed(lease, system = SYSTEM) {
  const dir = typeof lease?.scope === 'string' ? scopeDir(lease) : null
  if (dir === null) return null
  const read = (file) => attempt(() => /^(\d{1,20}|max)\n?$/.exec(system.readFile(`${dir}/${file}`).toString('latin1'))?.[1] ?? null)
  const [high, current, hard] = ['memory.high', 'memory.current', 'memory.max'].map((file) => read(file)).map((text) => (text === 'max' ? Infinity : Number(text ?? Number.NaN)))
  if (!(hard > 0)) return null // its MemoryMax cannot be read: nothing is raised
  return high > 0 && Number.isFinite(high) && current >= AT_HIGH * high ? { highGb: high / GIB, useGb: current / GIB, maxGb: hard / GIB } : null
}
export function squeeze(snapshot, system = SYSTEM) {
  if (snapshot?.caps?.on !== true || !(snapshot.free?.mem > 0)) return []
  const head = 'head' in snapshot ? snapshot.head : snapshot.queue?.[0]
  let [room, lent] = [tenth(snapshot.free.mem - (Number.isFinite(head?.mem?.min) ? head.mem.min : 0) + 1e-9), lentLeft(snapshot.lentCapGb, snapshot.leases)] // the head's memory stays the head's
  const changes = []
  for (const one of snapshot.leases.filter((l) => l.memCap === true && typeof l.scope === 'string').sort((a, b) => rank(a) - rank(b) || a.since - b.since)) {
    const at = room > 0 ? squeezed(one, system) : null
    if (at === null || systemdLate.has(system)) continue
    const counted = Math.max(one.mem.grant, at.useGb) // what the free room already counts the run at
    const toMax = one.mem.max - counted <= room && one.mem.max - at.highGb >= 0.1 - 1e-9 // its maximum fits and raises it
    const to = tenth(Math.min(toMax ? one.mem.max : Math.min(1.25 * at.useGb, counted + room), one.mem.max, at.maxGb, lentMem(one) ? one.mem.grant + lent : Infinity)) // never past its --mem maximum or its MemoryMax
    if (!(to - at.highGb >= 0.1 - 1e-9)) continue
    const ran = system.exec('systemctl', ['--user', 'set-property', '--runtime', `${unit(one)}.scope`, `MemoryHigh=${gb(to)}G`], toolEnv(system))
    if (ran.why) (systemdLate.add(system), system.err(`${NAME}: systemctl did not answer (${ran.why}); live caps are not changed again by this run\n`))
    if (ran.status !== 0) continue // ended, or not answering
    const tookGb = Math.max(0, to - counted)
    ;[room, lent] = [tenth(room - tookGb + 1e-9), lentMem(one) ? lent - (to - one.mem.grant) : lent]
    changes.push({ lease: { ...one, mem: { ...one.mem, grant: to } }, cpu: 0, mem: tenth(to - one.mem.grant), for: null, squeeze: { highGb: tenth(at.highGb), useGb: tenth(at.useGb), freeGb: tenth(snapshot.free.mem), tookGb } })
  }
  return changes
}
// ── lending ──────────────────────────────────────────────────────────────────
const [USE_KEEP_MS, WINDOW_MS, USE_STALE_MS, USER_HZ] = [60_000, 10_000, 30_000, 100]
const scopeDir = (lease, path = String(lease.scope).replace(/^\/+/, '')) => (CGROUP_PATH.test(path) && !path.split('/').some((part) => /^\.+$/.test(part)) ? `/sys/fs/cgroup/${path}` : null)
/** The CPU-seconds of a lease's own work now, or null (or NaN): its scope's usage_usec, else its process tree's times. */
function cpuSeconds(lease, system) {
  if (lease.scope !== undefined) return scopeDir(lease) === null ? null : Number(/^usage_usec (\d+)$/m.exec(system.readFile(`${scopeDir(lease)}/cpu.stat`).toString('latin1'))?.[1] ?? Number.NaN) / 1e6
  const table = new Map()
  for (const name of system.readDir('/proc').filter((one) => /^[1-9]\d*$/.test(one))) {
    const stat = attempt(() => system.readFile(`/proc/${name}/stat`).toString('latin1'), '')
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ') // the name may hold anything
    if (fields.length > 14) table.set(Number(name), fields)
  }
  if (!table.has(lease.pid)) return null
  let total = 0
  for (const [todo, seen] = [[lease.pid], new Set()]; todo.length > 0; ) {
    const pid = todo.pop()
    if (seen.has(pid)) continue
    seen.add(pid)
    total += table.get(pid).slice(11, 15).reduce((a, b) => a + Number(b), 0) // utime, stime, cutime, cstime
    for (const [child, fields] of table) if (Number(fields[1]) === pid) todo.push(child)
  }
  return total / USER_HZ
}
/** The CPU-seconds of a lease's own work now (its scope's cpu.stat, else its process tree), or null. */
export const cpuSecondsOf = (lease, system = SYSTEM, found = attempt(() => cpuSeconds(lease, system))) => (Number.isFinite(found) && found >= 0 ? found : null)
/** A read helper (118.10; shard-demand.mjs reads cpu.pressure and cpu.stat there): a lease's cgroup folder, its scope's, else its process's own; or null. */
export const cgroupOf = (lease, system = SYSTEM, path = lease?.scope !== undefined ? String(lease.scope).replace(/^\/+/, '') : lease?.pid > 1 ? attempt(() => /^0::\/(\S+)$/m.exec(system.readFile(`/proc/${lease.pid}/cgroup`).toString('latin1'))?.[1]) : undefined) => (typeof path === 'string' ? scopeDir({ scope: path }) : null)
/** The parent of a process (Linux: its stat file; macOS: ps), or null when it cannot be read. */
export function parentOf(pid, system = SYSTEM) {
  return attempt(() => {
    const text = system.platform === 'darwin' ? system.tool('/bin/ps', ['-o', 'ppid=', '-p', String(pid)]).text : system.readFile(`/proc/${pid}/stat`).toString('latin1')
    const parent = Number(system.platform === 'darwin' ? text.trim() : text.slice(text.lastIndexOf(')') + 2).split(' ')[1])
    return Number.isSafeInteger(parent) && parent >= 0 ? parent : null
  })
}
/** THE CALLER'S RIGHT (broker.mjs cancel): true when the caller (pid, bootId, start: the process that started this one)
 * is the waiting process's parent, or a parent of it, by pid and start time; at most 64 steps up. Never process 1, and
 * never a session manager, a process whose own parent is process 1 (the user's systemd, a tmux server, launchd's
 * children): it adopts orphans, so any process could make it a caller. A shared parent still passes (one agent session's
 * process, when it starts `cancel` itself), so this is a guard against mistakes, not a security boundary. */
export function inChain(waiter, caller, system = SYSTEM) {
  if (!(caller?.pid > 1) || !(parentOf(caller.pid, system) > 1)) return false
  for (let [pid, steps] = [parentOf(waiter.pid, system), 0]; pid !== null && pid > 1 && steps < 64; pid = parentOf(pid, system), steps += 1) {
    if (pid !== caller.pid) continue
    const now = system.identity(pid)
    return now.is === 'running' && now.bootId === caller.bootId && now.start === caller.start
  }
  return false
}
/** The samples kept for a lease, oldest first; [] when there are none or they may not be believed. */
function samplesOf(lease, now, system) {
  const kept = attempt(() => JSON.parse(openState(system).read(`use/${lease.id}.json`)?.toString() ?? 'null'))
  const list = Array.isArray(kept?.samples) ? kept.samples : []
  const fine = (one) => Number.isFinite(one?.at) && one.at <= now && Number.isFinite(one.cpuS) && one.cpuS >= 0 && (one.mem === undefined || (Number.isFinite(one.mem) && one.mem >= 0))
  return list.every((one, at) => fine(one) && (at === 0 || one.at > list[at - 1].at)) ? list : []
}
const memOf = (lease, system) => attempt(() => (typeof system.memoryUse === 'function' ? system.memoryUse(lease) : useOf(lease, system)))
/** Adds a sample of a lease's CPU-seconds and memory; the CPU-seconds, or null when unread. See the top of this file. */
export function sampleCpu(lease, system = SYSTEM) {
  if (system.platform !== 'linux' || !UUID.test(lease?.id ?? '') || !(lease.pid > 1)) return null
  const [cpuS, mem] = [attempt(() => cpuSeconds(lease, system)), memOf(lease, system)]
  if (!Number.isFinite(cpuS) || cpuS < 0) return null
  const now = system.wall?.() ?? Date.now()
  const samples = [...samplesOf(lease, now, system).filter((one) => one.at >= now - USE_KEEP_MS && one.at < now), { at: now, cpuS, ...(Number.isFinite(mem) && mem >= 0 ? { mem } : {}) }].slice(-16)
  attempt(() => {
    const folder = join(openState(system).path, 'use')
    attempt(() => mkdirSync(folder, { mode: 0o700 }))
    const stat = lstatSync(folder)
    if (!stat.isDirectory() || stat.uid !== system.uid || (stat.mode & 0o077) !== 0) return // not this user's own folder
    const draft = join(folder, `.${randomUUID()}`)
    writeFileSync(draft, JSON.stringify({ samples }), { flag: 'wx', mode: 0o600 })
    renameSync(draft, join(folder, `${lease.id}.json`))
  })
  return cpuS
}
/** The CPUs a lease used over its last window, or null. See the top of this file. */
export function cpuUsed(lease, system = SYSTEM) {
  const now = system.wall?.() ?? Date.now()
  const samples = UUID.test(lease?.id ?? '') ? samplesOf(lease, now, system) : []
  const last = samples.at(-1)
  if (last === undefined || now - last.at > USE_STALE_MS) return null
  const first = samples.findLast((one) => one.at <= last.at - WINDOW_MS)
  return first === undefined || last.cpuS < first.cpuS ? null : (last.cpuS - first.cpuS) / ((last.at - first.at) / 1000)
}
/** The samples of the last 60 s, oldest first. */
const keptOf = (lease, now, system) => (UUID.test(lease?.id ?? '') ? samplesOf(lease, now, system).filter((one) => one.at >= now - USE_KEEP_MS) : [])
/** What a lease did over the kept 60 s: { cpu, memDelta }. See the top of this file. */
export function activity(lease, system = SYSTEM) {
  const kept = keptOf(lease, system.wall?.() ?? Date.now(), system)
  const [first, last, mems] = [kept[0], kept.at(-1), kept.map((one) => one.mem).filter(Number.isFinite)]
  return { cpu: kept.length < 2 || last.cpuS < first.cpuS ? null : (last.cpuS - first.cpuS) / ((last.at - first.at) / 1000), memDelta: mems.length < 2 ? null : Math.max(...mems) - Math.min(...mems) }
}
/** What a lease is counted at in the lent room: { cpu (CPUs, or null), mem (bytes, or null) }. See the top of this file. */
export function used(lease, system = SYSTEM) {
  const now = system.wall?.() ?? Date.now()
  if (!(now - lease?.since >= USE_KEEP_MS)) return { cpu: cpuUsed(lease, system), mem: null } // younger than 60 s: its grant
  const mems = keptOf(lease, now, system).map((one) => one.mem).filter(Number.isFinite)
  const mem = mems.length > 0 ? Math.max(...mems) : memOf(lease, system) // none sampled (a 1.9.2 lease): read live
  return { cpu: cpuUsed(lease, system), mem: Number.isFinite(mem) && mem >= 0 ? mem : null }
}
/** Removes use/<id>.json. */
export const dropUse = (id, system = SYSTEM) => UUID.test(id ?? '') && attempt(() => unlinkSync(join(openState(system).path, 'use', `${id}.json`)))
/** What a lease counts for in the lent room: { cpu, mem (GB it holds back) }. use: used()'s { cpu, mem (bytes) }. */
function countOf(lease, use) {
  const cpu = Number.isFinite(use?.cpu) && use.cpu >= 0 ? Math.min(lease.cpu.grant, Math.max(lease.cpu.min, 1.25 * use.cpu)) : lease.cpu.grant
  const usedGb = Number.isFinite(use?.mem) && use.mem >= 0 ? use.mem / GIB : null
  return { cpu, mem: usedGb === null ? lease.mem.grant : Math.max(0, Math.min(lease.mem.grant - usedGb, Math.max(1, 0.15 * lease.mem.grant))) }
}
/** The free room with each lease counted at what it uses. See the top of this file. look: { leases, held (CPUs of the
 * holds), limits ({ cpus, reserveCpu, reserveMemGb }), load (one minute), memory ({ available } bytes, or null) };
 * used(lease): used()'s. Returns { cpu, mem, short: { cpu }, counted }. */
export function lendRoom({ leases, held = 0, limits, load, memory }, used) {
  const counted = leases.map((one) => countOf(one, attempt(() => used(one), {})))
  const cpuRaw = limits.cpus - limits.reserveCpu - held - sum(counted, (one) => one.cpu)
  const idle = Number.isFinite(load) && load >= 0 ? limits.cpus - load - limits.reserveCpu : -1
  const mem = Number.isFinite(memory?.available) ? Math.min(memory.available / GIB - limits.reserveMemGb - sum(counted, (one) => one.mem), lentLeft(limits.lentCapGb ?? limits.reserveMemGb, leases)) : -1 // lentCapGb: the broker's own reserve, never prod's
  return { cpu: Math.max(0, Math.floor(Math.min(cpuRaw, idle) + 1e-9)), mem: Math.max(0, tenth(mem)), short: { cpu: Math.max(0, -cpuRaw) }, counted }
}
/** Lowers the borrowers, newest first, while the lent room is short. room: lendRoom's for these leases. The changes
 * made ({ lease, cpu (below 0), mem: 0, for: null, back: true }); broker.mjs writes the leases. */
export function takeBack(leases, room, system = SYSTEM) {
  let short = room.short.cpu
  const changes = []
  const borrowers = leases.map((one, at) => ({ one, counted: room.counted[at].cpu })).filter(({ one }) => one.lent === true && typeof one.scope === 'string')
  for (const { one, counted } of borrowers.sort((a, b) => b.one.since - a.one.since)) {
    if (!(short > 1e-9)) break
    const grant = Math.max(one.cpu.min, Math.min(one.cpu.grant, Math.floor(counted - short + 1e-9)))
    if (grant >= one.cpu.grant) continue
    const lease = withGrant(one, grant, one.mem.grant)
    if (!setScope(lease, system)) continue // ended: the next one gives
    short -= counted - Math.min(counted, grant)
    changes.push({ lease, cpu: grant - one.cpu.grant, mem: 0, for: null, back: true })
  }
  return changes
}
/** After the lock: one line per change, and the containers of each changed lease follow its grant. */
export function settle(changes, system = SYSTEM) {
  for (const { lease, cpu, mem, for: head, back, squeeze: at } of changes) {
    const from = `${lease.class} '${lease.what}'`
    if (at) system.err(`${NAME}: raised MemoryHigh of ${from} to ${gb(lease.mem.grant)} GB (it used ${gb(at.useGb)} GB at its limit of ${gb(at.highGb)} GB; ${gb(at.freeGb)} GB free)\n`)
    else if (back) system.err(`${NAME}: took back ${-cpu} CPUs from ${from} (lent room short)\n`)
    else if (head) {
      if (cpu < 0) system.err(`${NAME}: gave back ${-cpu} CPUs from ${from} for ${head.class} '${head.what}'\n`)
      if (mem < 0) system.err(`${NAME}: gave back ${gb(-mem)} GB from ${from} for ${head.class} '${head.what}'\n`)
    } else system.err(`${NAME}: raised ${from} back to ${lease.cpu.grant} CPUs, ${gb(lease.mem.grant)} GB\n`)
    if (cpu !== 0) containers(lease, system) // CPU only (F2)
  }
}
