// broker-ports.mjs: the test ports a run of broker.mjs asks for with `--ports <n>`.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs, which
// always ships with it; it has no command line. It uses Node built-ins and starts nothing itself (run-ledger.mjs
// portsInUse runs netstat on macOS). Importing it runs nothing; the system argument of each function is for tests.
//
// THE RANGE: broker.ports in the settings (opt-in.mjs), `"<from>-<to>"`, whole numbers from 1024 to 65535, from not
// over to, at most 4096 ports; DEFAULT_RANGE when not set. A repo's own fixed test ports belong outside it.
// THE GRANT (choose, under broker.mjs's lease lock, with the CPUs and the names, in one lease file): the n lowest ports
// of the range that no other live lease holds (its `ports`) and nothing on this computer listens on (run-ledger.mjs
// portsInUse). When the listeners cannot be read, only the lease rule holds, and the start line says so once (BLIND).
// Too few free: the run waits, its reason `ports: <n> wanted, <m> free; the runs queued behind it wait too` (a head
// short of ports is not passed over, as one a name blocks is). A lease's ports are free when the lease is.
// THE COMMAND gets SAEN_PORTS (the ports, ascending, a comma list) and SAEN_PORT (the first); a run with no ports gets
// neither. INSIDE A LEASE (nested): the first n of the outer lease's ports, never new ones.
// POOL STACKS (1.9.2, story 113.7): with broker.stacks.ports set, each stack of broker-stacks.mjs's pool holds that many
// ports of the same range (its `ports` in the pool file) from when it starts until it stops. choose leaves them out
// too, and a stack takes the HIGHEST free ports (forStack) while a lease takes the lowest, so the two locks (leases/.lock
// and stacks/.lock) meet only when the range is nearly full; even then a port that listens is left out by both.
// STACK NAMES (for broker-stacks.mjs, kept here beside the stacks' ports). broker.stacks.names is one prefix and its
// numbers from 1 in order (t1 .. t10; opt-in.mjs refuses any other list), so stack n is the prefix and n (t11 past the
// list) and SAEN_STACK_ID n names the same stack in every worktree; without names, stack n is `n`. A pool entry keeps
// the name it was started with (nameIn); a stack whose name is not the taker's name for it is never handed to the taker.
// OLD LEASES: broker.stacks.oldLeases, a path with `{stack}` (absolute or `~/`), is the repo's own lease file of a stack.
// One is live when it is there and names a running process (JSON `pid`, or the file a bare pid) or cannot be read for
// any reason but that it is missing; a file the broker wrote (owner `saen-broker`) is never live to the broker. While a
// listed name's is live, take refuses; a stack whose own name's is live is neither handed out, started nor stopped.
// markOld writes the broker's own lease file (exclusive create, only where the folder is there) while a lease holds
// the stack, so the repo's script sees it held; clearOld unlinks it, only when it is that lease's.
// PROTECTED PORTS (story 118.12): the ports of prod-guard.mjs's machine file are never a lease's, a port block's or a
// pool stack's; while that file is missing or bad (once seen) no port is free.
// THE FREE-PORT COMMAND (story 118.5, built in 118.12): `node .saen/broker.mjs port [--count <n>]` (n 1 to MOST; 1)
// prints n ports, ascending, comma-separated: from FREE_FROM (10000) up, outside broker.ports (the default range when
// it is not set or the settings cannot be read) and the OS's ephemeral range (ephemeralOf), not protected, not
// listening (portsInUse, when it can be read) and free to listen on at 127.0.0.1 and at `::` (canBind, a bind that is
// closed at once; `::` on a computer without IPv6 counts as free), and claimed by no other call in the last 60 s:
// `<state folder>/ports/claims.json`, read and written under `ports/.lock` (broker-names.mjs withLock), so concurrent
// calls get distinct ports. It takes no lease and reads none: it works inside and outside a lease and with
// SAEN_BROKER=off. Exit 0 printed; 1 fewer free, or the state folder cannot be used; 2 bad arguments; 3 the machine file
// is missing or bad.
//
//   rangeOf(value)                  { from, to, size } of a broker.ports value, or null when it is not one
//   rangeIn(settings)               the range of the settings (DEFAULT_RANGE when not set), or null
//   countOf(value)                  a --ports value, 1 to MOST, as a number; null when it is not one
//   portsOf(lease)                  a lease's ports from 1024 to 65535, or [] (a lease of 1.8.3 or without --ports
//                                   has none; any other value in a lease file is left out)
//   choose(n, range, leases, system)  { ports (null when too few are free), free, blind }; the pool stacks' ports
//                                   (stackPorts) are held as a lease's are
//   stackPorts(system)              every port the pool stacks of this user's state folder hold, as a Set ([] when the
//                                   folder or a pool file cannot be read: that file is left out)
//   forStack(n, range, held, system)  { ports (the n highest free, ascending; null when too few), free, blind }: held is
//                                   a list of ports already taken (the leases' and the pool stacks')
//   nameOf(n, names)                the name of pool stack n (STACK NAMES)
//   liveOldLeases(pattern, names, system)  the paths of the repo's own lease files that are live (STACK NAMES)
//   nameIn(stack)                   a pool entry's own name (`name`, or its number for an entry of 1.9.1)
//   oldPath(pattern, name, system)  the path of a stack's old lease file, or null
//   markOld(pattern, name, lease, system) / clearOld(pattern, name, lease, system)  the broker's own lease file
//   NAME                            the shape of a stack name
//   poolKeys(settings)              broker.stacks.names, oldLeases, ports (and broker.ports) as the pool keeps them
//   stackPortsFor(limits, owners, system)  forStack for one more pool stack, every held port left out
//   shortOf(n, free)                the wait reason
//   insideOf(n, outer, id)          { ports } (the outer lease's first n) or { refused (the exit 2 text) }
//   withPorts(env, ports)           the environment with SAEN_PORTS and SAEN_PORT for these ports, or neither
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { withLock } from './broker-names.mjs'
import { isProtectedPort, machineOf, unsure } from './prod-guard.mjs'
import { identity, openState, portsInUse, safeText } from './run-ledger.mjs'

export const DEFAULT_RANGE = '20000-20999'
export const MOST = 64 // a run's port block (1.9.2, story 113.7: was 16)
export const BLIND = 'the listening ports cannot be read, so only the ports of other leases are left out'
const LOWEST = 1024
const HIGHEST = 65535
const LARGEST = 4096
const RANGE = /^(\d{4,5})-(\d{4,5})$/
const COUNT = /^\d{1,2}$/

/** { from, to, size } of a broker.ports value, or null. See the top of this file. */
export function rangeOf(value) {
  const match = typeof value === 'string' ? RANGE.exec(value) : null
  if (match === null) return null
  const [from, to] = [Number(match[1]), Number(match[2])]
  const good = from >= LOWEST && to <= HIGHEST && from <= to && to - from + 1 <= LARGEST
  return good ? { from, to, size: to - from + 1 } : null
}
/** The range of broker.ports in the settings, the default when it is not set. */
export const rangeIn = (settings) => rangeOf(settings?.broker?.ports ?? DEFAULT_RANGE)
/** A --ports value: 1 to MOST, or null. */
export const countOf = (value) => (typeof value === 'string' && COUNT.test(value) && Number(value) >= 1 && Number(value) <= MOST ? Number(value) : null)
/** A lease's ports: its whole numbers from LOWEST to HIGHEST, or []. */
export const portsOf = (lease) => (Array.isArray(lease?.ports) ? lease.ports.filter((port) => Number.isSafeInteger(port) && port >= LOWEST && port <= HIGHEST) : [])

/** Under the lease lock: the n lowest ports of the range that no lease of `leases` holds and nothing listens on.
 * { ports: [...] or null when fewer than n are free, free: how many are, blind: the listeners could not be read }. */
export function choose(n, range, leases, system) {
  const { free, blind } = freeIn(range, [...leases.flatMap(portsOf), ...stackPorts(system)], system)
  return { ports: free.length >= n ? free.slice(0, n) : null, free: free.length, blind }
}
/** The ports of the range that `held` does not name and nothing listens on, ascending; blind when listeners are unread. */
function freeIn(range, held, system) {
  let listening = null
  try { listening = portsInUse(system) } catch { listening = null }
  const machine = machineOf(system) // PROTECTED PORTS (118.12): never a lease's or a stack's; none while it is unsure
  const taken = new Set([...held, ...machine.protected.ports])
  if (unsure(machine)) return { free: [], blind: !(listening instanceof Set) }
  const free = []
  for (let port = range.from; port <= range.to; port += 1) if (!taken.has(port) && !listening?.has(port)) free.push(port)
  return { free, blind: !(listening instanceof Set) }
}
const POOL_FILE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}-[0-9a-f]{16}\.json$/ // broker-stacks.mjs's pool files
/** Every port a pool stack holds. See the top of this file. */
export function stackPorts(system) {
  const ports = new Set()
  let state
  try { state = openState(system) } catch { return ports }
  let names = []
  try { names = readdirSync(join(state.path, 'stacks')).filter((name) => POOL_FILE.test(name)) } catch { return ports }
  for (const name of names) {
    let pool = null
    try { pool = JSON.parse(state.read(`stacks/${name}`)?.toString() ?? 'null') } catch { pool = null }
    for (const stack of Array.isArray(pool?.stacks) ? pool.stacks : []) for (const port of portsOf(stack)) ports.add(port)
  }
  return ports
}
/** A name of broker.stacks.names (opt-in.mjs checks the same). */
export const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/
/** The name of pool stack n. See STACK NAMES at the top of this file. */
export function nameOf(n, names = []) {
  const list = Array.isArray(names) ? names : []
  if (n >= 1 && n <= list.length) return list[n - 1]
  const parts = list.map((name) => /^(.*?)(\d+)$/.exec(name))
  const prefix = parts[0]?.[1]
  if (list.length === 0 || parts.some((part) => part === null || part[1] !== prefix)) return String(n)
  return `${prefix}${Math.max(...parts.map((part) => Number(part[2]))) + n - list.length}`
}
/** A pool entry's own name. See STACK NAMES. */
export const nameIn = (stack) => (typeof stack?.name === 'string' && NAME.test(stack.name) ? stack.name : String(stack?.n))
/** The path of a stack's old lease file, or null. See OLD LEASES. */
export function oldPath(pattern, name, system) {
  if (typeof pattern !== 'string' || !pattern.includes('{stack}')) return null
  let home = ''
  try { home = system.home?.() ?? process.env.HOME ?? '' } catch { home = process.env.HOME ?? '' }
  const path = pattern.replaceAll('{stack}', name).replace(/^~(?=\/)/, home)
  return isAbsolute(path) ? path : null
}
/** The bytes of a file as text; null when it is missing; undefined when it cannot be read for another reason. */
function readOld(path) {
  try { return readFileSync(path, 'utf8') } catch (error) { return error?.code === 'ENOENT' ? null : undefined }
}
/** The repo's own lease files that are live. See OLD LEASES. */
export function liveOldLeases(pattern, names, system) {
  return names.map((name) => oldPath(pattern, name, system)).filter((path) => {
    if (path === null) return false
    const text = readOld(path)
    if (text === null) return false // missing: no lease
    if (text === undefined) return true // a folder there, no access, a loop: counted live
    let [pid, owner] = [Number(text.trim()), null]
    try { ({ pid = pid, owner = null } = JSON.parse(text) ?? {}) } catch { /* a bare pid */ }
    if (owner === 'saen-broker') return false // the broker's own (markOld)
    if (!Number.isSafeInteger(pid) || pid < 2) return true // a pid that cannot be read: counted live
    try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' } // signal 0 only asks
  })
}
/** Writes the broker's own lease file for a lease that holds the stack. See OLD LEASES. */
export function markOld(pattern, name, lease, system) {
  const path = oldPath(pattern, name, system)
  if (path === null || !existsSync(dirname(path))) return
  const text = JSON.stringify({ owner: 'saen-broker', lease: lease.id, pid: lease.pid, at: new Date().toISOString() })
  try { writeFileSync(path, `${text}\n`, { flag: 'wx', mode: 0o644 }) } catch { /* there already: the next take checks it */ }
}
/** Unlinks the broker's own lease file of that lease. See OLD LEASES. */
export function clearOld(pattern, name, lease, system) {
  const path = oldPath(pattern, name, system)
  const text = path === null ? null : readOld(path)
  let value = null
  try { value = JSON.parse(text) } catch { value = null }
  if (value?.owner === 'saen-broker' && value.lease === lease.id) try { unlinkSync(path) } catch { /* gone already */ }
}
/** broker.stacks' keys of 1.9.2 as broker-stacks.mjs keeps them: { quietName, names?, oldLeases?, ports?, portRange? }.
 * quietName is the broker name a stack's start or stop changes (`--quiet docker` runs keep it still, broker-names.mjs). */
export function poolKeys(settings) {
  const [given, out] = [settings?.broker?.stacks ?? {}, { quietName: 'docker' }]
  if (Array.isArray(given.names) && given.names.every((name) => typeof name === 'string' && NAME.test(name))) out.names = [...new Set(given.names)]
  if (typeof given.oldLeases === 'string' && given.oldLeases.includes('{stack}')) out.oldLeases = given.oldLeases
  if (Number.isSafeInteger(given.ports) && given.ports >= 1 && given.ports <= MOST) Object.assign(out, { ports: given.ports, portRange: settings?.broker?.ports ?? null })
  return out
}
/** forStack for a new pool stack of `limits` (poolKeys): held are the ports of `owners` (stacks and leases) and of
 * every pool stack on disk. */
export function stackPortsFor(limits, owners, system) {
  const range = rangeIn({ broker: limits.portRange ? { ports: limits.portRange } : {} })
  return range === null ? { ports: null, free: 0 } : forStack(limits.ports, range, [...stackPorts(system), ...owners.flatMap(portsOf)], system)
}
/** The n highest free ports of the range for a pool stack. See the top of this file. */
export function forStack(n, range, held, system) {
  const { free, blind } = freeIn(range, held, system)
  return { ports: free.length >= n ? free.slice(free.length - n) : null, free: free.length, blind }
}
/** Why a run waits for ports. */
export const shortOf = (n, free) => `ports: ${n} wanted, ${free} free; the runs queued behind it wait too`

/** Inside a live lease (`outer`, its id `id`): the first n of its ports, or the refusal when it holds fewer. */
export function insideOf(n, outer, id) {
  const held = portsOf(outer)
  if (held.length < n) return { refused: `inside lease ${id}, which holds ${held.length} ports: pass --ports to the outer run` }
  return { ports: held.slice(0, n) }
}

/** The environment with SAEN_PORTS and SAEN_PORT for `ports`, or without either when there are none. */
export function withPorts(env, ports) {
  const rest = { ...env }
  delete rest.SAEN_PORTS
  delete rest.SAEN_PORT
  return ports.length > 0 ? { ...rest, SAEN_PORTS: ports.join(','), SAEN_PORT: String(ports[0]) } : rest
}

// ── the free-port command (story 118.5, built in 118.12) ─────────────────────
export const FREE_FROM = 10_000
const CLAIM_MS = 60_000
const EPHEMERAL_UNREAD = Object.freeze({ from: 32768, to: HIGHEST })
/** The OS's ephemeral port range (Linux ip_local_port_range, macOS sysctl portrange); 32768-65535 when unread. */
export function ephemeralOf(system) {
  try {
    const text = system.platform === 'darwin'
      ? system.tool('/usr/sbin/sysctl', ['-n', 'net.inet.ip.portrange.first', 'net.inet.ip.portrange.last'])?.text
      : system.readFile('/proc/sys/net/ipv4/ip_local_port_range').toString('latin1')
    const [from, to] = String(text ?? '').trim().split(/\s+/).map(Number)
    return Number.isInteger(from) && Number.isInteger(to) && from >= 1 && from <= to && to <= HIGHEST ? { from, to } : EPHEMERAL_UNREAD
  } catch { return EPHEMERAL_UNREAD }
}
/** Whether a TCP server may listen on the port at host now (a host address this computer lacks, `::` without IPv6: yes). */
export const canBind = (port, host) => new Promise((done) => {
  const server = createServer()
  server.once('error', (error) => done(host === '::' && ['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error?.code)))
  server.listen({ port, host, exclusive: true, ...(host === '::' ? { ipv6Only: true } : {}) }, () => server.close(() => done(true)))
})
/** n free ports, ascending, claimed for CLAIM_MS; null when fewer are free. See THE FREE-PORT COMMAND. */
export async function freePorts(n, system) {
  const machine = machineOf(system)
  if (unsure(machine)) throw Object.assign(new Error(machine.reason), { exit: 3 })
  let read = null
  try { read = system.settings(system.cwd()) } catch { read = null }
  const [range, ephemeral] = [rangeIn(read?.ok === true ? read.settings : {}) ?? rangeOf(DEFAULT_RANGE), ephemeralOf(system)]
  let listening = null
  try { listening = portsInUse(system) } catch { listening = null }
  const state = openState(system)
  const dir = join(state.path, 'ports')
  for (const path of [state.path, dir]) try { mkdirSync(path, { mode: 0o700 }) } catch { /* there already: checked below */ }
  const stat = lstatSync(dir)
  if (!stat.isDirectory() || stat.uid !== system.uid || (stat.mode & 0o077) !== 0) throw new Error(`${dir} must be this user's own folder (mode 0700)`)
  const who = (pid) => (system.identity ?? ((one) => identity(one, system)))(pid)
  const me = who(system.pid)
  if (me.is !== 'running') throw new Error('this process cannot be read, so no claim can name it')
  const alive = (holder) => { const now = who(holder.pid); return now.is === 'cannot read' || (now.is === 'running' && now.bootId === holder.bootId && now.start === holder.start) }
  return withLock(dir, me, system, alive, async () => {
    const now = system.wall()
    let kept = []
    try { kept = JSON.parse(state.read('ports/claims.json')?.toString() ?? '{}').claims } catch { kept = [] }
    const claims = (Array.isArray(kept) ? kept : []).filter((one) => Number.isSafeInteger(one?.port) && Number.isFinite(one.at) && one.at <= now && now - one.at < CLAIM_MS)
    const [claimed, bind, found] = [new Set(claims.map((one) => one.port)), system.canBind ?? canBind, []]
    const within = (port, { from, to }) => port >= from && port <= to
    for (let port = FREE_FROM; port <= HIGHEST && found.length < n; port += 1) {
      if (within(port, range) || within(port, ephemeral) || isProtectedPort(port, machine) || claimed.has(port) || listening?.has(port)) continue
      if ((await bind(port, '127.0.0.1')) && (await bind(port, '::'))) found.push(port)
    }
    if (found.length < n) return null
    const draft = join(dir, `.${randomUUID()}`)
    writeFileSync(draft, JSON.stringify({ claims: [...claims, ...found.map((port) => ({ port, at: now, pid: system.pid }))] }), { flag: 'wx', mode: 0o600 })
    renameSync(draft, join(dir, 'claims.json'))
    return found
  })
}
/** `node .saen/broker.mjs port [--count <n>]`: the exit code. See THE FREE-PORT COMMAND. */
export async function portMain(args, system) {
  const count = args.length === 0 ? 1 : args.length === 2 && args[0] === '--count' ? countOf(args[1]) : null
  if (count === null) return (system.err(`broker: usage: node .saen/broker.mjs port [--count <n>] (n: 1 to ${MOST})\n`), 2)
  try {
    const ports = await freePorts(count, system)
    if (ports === null) return (system.err(`broker: fewer than ${count} free ports outside broker.ports and the ephemeral range\n`), 1)
    return (system.out(`${ports.join(',')}\n`), 0)
  } catch (error) {
    return (system.err(`broker: port: ${safeText(String(error?.message ?? error))}\n`), error?.exit ?? 1)
  }
}
