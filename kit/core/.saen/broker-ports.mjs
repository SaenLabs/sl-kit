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
// STACK NAMES (for broker-stacks.mjs, kept here beside the stacks' ports). Stack n of a pool with broker.stacks.names is
// the n-th name; past them, when every name is one prefix and digits (t1 .. t10), the prefix and the next numbers (t11,
// ...), else n. broker.stacks.oldLeases, a path with `{stack}` (absolute or `~/`), names the repo's own lease file of
// each named stack: one that is there and names a running process (JSON `pid`, or the file a bare pid; one whose pid
// cannot be read counts as live) is live, and while any is, the pool does not adopt the names. It only reads them.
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
//   NAME                            the shape of a stack name
//   poolKeys(settings)              broker.stacks.names, oldLeases, ports (and broker.ports) as the pool keeps them
//   stackPortsFor(limits, owners, system)  forStack for one more pool stack, every held port left out
//   shortOf(n, free)                the wait reason
//   insideOf(n, outer, id)          { ports } (the outer lease's first n) or { refused (the exit 2 text) }
//   withPorts(env, ports)           the environment with SAEN_PORTS and SAEN_PORT for these ports, or neither
import { readdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import process from 'node:process'
import { openState, portsInUse } from './run-ledger.mjs'

export const DEFAULT_RANGE = '20000-20999'
export const MOST = 16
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
  const taken = new Set(held)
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
/** The repo's own lease files that still name a running process. See STACK NAMES at the top of this file. */
export function liveOldLeases(pattern, names, system) {
  let home = ''
  try { home = system.home?.() ?? process.env.HOME ?? '' } catch { home = process.env.HOME ?? '' }
  return names.map((name) => pattern.replaceAll('{stack}', name).replace(/^~(?=\/)/, home)).filter((path) => {
    if (!isAbsolute(path)) return false
    let text = null
    try { text = readFileSync(path, 'utf8') } catch { return false } // no file: no lease
    let pid = Number(text.trim())
    try { pid = Number(JSON.parse(text)?.pid ?? pid) } catch { /* a bare pid */ }
    if (!Number.isSafeInteger(pid) || pid < 2) return true // a pid that cannot be read: counted live
    try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' } // signal 0 only asks
  })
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
