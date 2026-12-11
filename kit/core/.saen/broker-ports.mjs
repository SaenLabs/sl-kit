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
//
//   rangeOf(value)                  { from, to, size } of a broker.ports value, or null when it is not one
//   rangeIn(settings)               the range of the settings (DEFAULT_RANGE when not set), or null
//   countOf(value)                  a --ports value, 1 to MOST, as a number; null when it is not one
//   portsOf(lease)                  a lease's ports from 1024 to 65535, or [] (a lease of 1.8.3 or without --ports
//                                   has none; any other value in a lease file is left out)
//   choose(n, range, leases, system)  { ports (null when too few are free), free, blind }
//   shortOf(n, free)                the wait reason
//   insideOf(n, outer, id)          { ports } (the outer lease's first n) or { refused (the exit 2 text) }
//   withPorts(env, ports)           the environment with SAEN_PORTS and SAEN_PORT for these ports, or neither
import { portsInUse } from './run-ledger.mjs'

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
  let listening = null
  try { listening = portsInUse(system) } catch { listening = null }
  const held = new Set(leases.flatMap(portsOf))
  const free = []
  for (let port = range.from; port <= range.to; port += 1) if (!held.has(port) && !listening?.has(port)) free.push(port)
  return { ports: free.length >= n ? free.slice(0, n) : null, free: free.length, blind: !(listening instanceof Set) }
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
