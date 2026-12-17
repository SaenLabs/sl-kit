// broker-psi.mjs: memory pressure (Linux PSI) for broker.mjs.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs; it
// has no command line. It uses Node built-ins, reads /proc/pressure/memory, /proc/meminfo and three memory files of each
// lease's control group, and starts nothing. Importing it runs nothing; the
// system argument of each function is for tests (a system without some of the members below gets them from SYSTEM).
//
// THE FILE: `/proc/pressure/memory` (Linux 4.20 and later) says how much of the last 10 s some task waited for memory:
// its line `some avg10=<p> ...` (<p> a percentage, 0 to 100). macOS, an older kernel and a container without PSI
// have no such file: then nothing here holds or logs anything, and the broker runs as before.
//
// THE SETTINGS: `broker.psi` `{ holdAvg10: 10, disturbAvg10: 25 }` (percentages; a value that is missing or not a
// number from 0 to 100 is the default).
//
//   pressure(system)                       { avg10, ok: true } from the file's some avg10; { avg10: null, ok: false }
//                                          for a text it cannot parse (or more than MAX_BYTES of it, or a read that
//                                          fails); null when there is no PSI (no file)
//   holdNew(settings, [scopes,] system)    `memory pressure <p>%` (<p> to one decimal) while avg10 is at or above
//                                          holdAvg10: the broker grants no new lease while it is; else null (also
//                                          for no PSI or a file it cannot parse). A lease already granted is never
//                                          taken back here. ONE SCOPE AT ITS OWN LIMIT (story 113.3, DW-3b): scopes,
//                                          the control groups of the live leases (a list; at most MAX_SCOPES read), may
//                                          explain the pressure: a scope whose memory.current is at or above 95 % of
//                                          its memory.high (a number, not `max`) stalls on its own limit, and its own
//                                          `memory.pressure` some avg10 is pressure of that scope alone. The largest
//                                          such one is taken off the machine's avg10, and only what is left holds. Only
//                                          while the machine has memory free (/proc/meminfo MemAvailable above the
//                                          reserve, as broker-caps.mjs reserveOf); else, or when meminfo or a scope file
//                                          cannot be read, the hold stands. Once a raise lifts the scope off its limit
//                                          it explains nothing, so the hold can come back until avg10 decays
//   watchPressure(lease, settings, system) for a `final` or `release` lease, when there is PSI: looks every EVERY_MS
//                                          and calls system.log({ type: 'disturbed', lease, class, what, repo,
//                                          reason: 'memory pressure <p>%' }) once each time avg10 rises from below
//                                          disturbAvg10 to at or above it (the run starts counted as below; a look it
//                                          cannot parse changes nothing). Other classes, or no PSI: nothing.
//                                          { stop() }, safe to repeat. A log that fails never fails the run
//   SYSTEM                                 readPressure() (the file's text, or null when there is none),
//                                          readMeminfo() (/proc/meminfo's text, or null),
//                                          readScope(path, name) (memory.high, memory.current or memory.pressure of a
//                                          control group under /sys/fs/cgroup: its text, or null when there is none) and
//                                          every(ms, fn) (a repeating unref'd timer; returns the function that ends it)
import { closeSync, openSync, readSync } from 'node:fs'

const FILE = '/proc/pressure/memory'
const MAX_BYTES = 4096 // the kernel's text is two short lines
const EVERY_MS = 10_000
const DEFAULTS = Object.freeze({ holdAvg10: 10, disturbAvg10: 25 })
const WATCHED = Object.freeze(['final', 'release'])
const SOME = /^some avg10=(\d{1,3}(?:\.\d{1,4})?)(?: |$)/m
const NO_PSI = new Set(['ENOENT', 'ENOTDIR', 'ENOTSUP', 'EOPNOTSUPP'])
const MAX_SCOPES = 64
const GIB = 1024 ** 3
const AT_LIMIT = 0.95 // a scope's memory.current at or above this share of its memory.high sits at its limit
const SCOPE_FILES = Object.freeze(['memory.high', 'memory.current', 'memory.pressure'])
const CGROUP_PATH = /^[\w@.:-]+(?:\/[\w@.:-]+)*$/
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

/** A file's text (at most MAX_BYTES + 1 bytes of it), or null when it is not there. */
function readText(path) {
  let fd
  try {
    fd = openSync(path, 'r')
  } catch (error) {
    if (NO_PSI.has(error?.code)) return null
    throw error
  }
  try {
    const buffer = Buffer.alloc(MAX_BYTES + 1)
    let length = 0
    for (let got = 1; got > 0 && length < buffer.length; length += got) got = readSync(fd, buffer, length, buffer.length - length, null)
    return buffer.subarray(0, length).toString('utf8')
  } catch (error) {
    if (NO_PSI.has(error?.code)) return null // a container's file that is there but cannot be read as PSI
    throw error
  } finally {
    closeSync(fd)
  }
}
/** A control group's path below /sys/fs/cgroup (leading slashes dropped), or null when it is not a plain one. */
const cgroupOf = (scope) => {
  const path = typeof scope === 'string' ? scope.replace(/^\/+/, '') : ''
  return CGROUP_PATH.test(path) && !path.split('/').some((part) => /^\.+$/.test(part)) ? path : null
}

export const SYSTEM = Object.freeze({
  /** The file's text (at most MAX_BYTES + 1 bytes of it), or null when this computer has no PSI. */
  readPressure: () => readText(FILE),
  /** /proc/meminfo's text, or null when there is none. */
  readMeminfo: () => readText('/proc/meminfo'),
  /** One memory file of a control group: its text, or null when it is not there. */
  readScope: (scope, name) => {
    const path = cgroupOf(scope)
    if (path === null || !SCOPE_FILES.includes(name)) throw new Error('not a control group memory file')
    return readText(`/sys/fs/cgroup/${path}/${name}`)
  },
  every: (ms, fn) => {
    const timer = setInterval(fn, ms)
    timer.unref?.() // a watch never keeps the broker alive
    return () => clearInterval(timer)
  },
})

/** A member of the given system, else SYSTEM's (read one by one: a test sees which were used). */
const member = (system, key) => (typeof system?.[key] === 'function' ? system[key] : SYSTEM[key])
const percent = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null)
/** holdAvg10 and disturbAvg10 of the settings, each its default when missing or not a percentage. */
function thresholds(settings) {
  const given = settings?.broker?.psi
  return Object.fromEntries(Object.entries(DEFAULTS).map(([key, fallback]) => [key, percent(given?.[key]) ?? fallback]))
}
const reasonOf = (avg10) => `memory pressure ${avg10.toFixed(1)}%`

/** The memory pressure now. See the top of this file. */
export function pressure(system = SYSTEM) {
  let text
  try {
    text = member(system, 'readPressure')()
  } catch {
    return { avg10: null, ok: false }
  }
  if (text === null || text === undefined) return null
  if (typeof text !== 'string' || text.length > MAX_BYTES) return { avg10: null, ok: false }
  const avg10 = percent(Number(SOME.exec(text)?.[1] ?? Number.NaN))
  return avg10 === null ? { avg10: null, ok: false } : { avg10, ok: true }
}

/** A scope's own some avg10 when it sits at its own memory limit, else null (also when a file cannot be read). */
function ownPressure(scope, system) {
  const read = (name) => attempt(() => member(system, 'readScope')(scope, name))
  const bytes = (name, text = read(name)) => (typeof text === 'string' && /^\d{1,20}\n?$/.test(text) ? Number(text) : null)
  const [high, current] = [bytes('memory.high'), bytes('memory.current')]
  if (!(high > 0) || current === null || current < AT_LIMIT * high) return null
  const text = read('memory.pressure')
  return typeof text === 'string' && text.length <= MAX_BYTES ? percent(Number(SOME.exec(text)?.[1] ?? Number.NaN)) : null
}

/** Whether the machine has memory free beyond the reserve (MemAvailable above broker.reserveMemGb, 8 when missing, at
 * most a quarter of MemTotal: broker-caps.mjs reserveOf's rule); false when /proc/meminfo cannot be read. */
function memoryFree(settings, system) {
  const text = attempt(() => member(system, 'readMeminfo')())
  if (typeof text !== 'string' || text.length > MAX_BYTES) return false
  const kb = (key) => Number(new RegExp(`^${key}:\\s+(\\d{1,15}) kB$`, 'm').exec(text)?.[1] ?? Number.NaN) * 1024
  const [total, available, set] = [kb('MemTotal'), kb('MemAvailable'), settings?.broker?.reserveMemGb]
  const reserve = Math.min(Number.isFinite(set) && set >= 0 ? set : 8, Math.floor((total / GIB / 4) * 10 + 1e-9) / 10)
  return total > 0 && available >= 0 && available / GIB - reserve > 0
}

/** Whether a new lease waits for memory pressure. See the top of this file. rest: [scopes,] system. */
export function holdNew(settings, ...rest) {
  const system = rest.find((one) => !Array.isArray(one)) ?? SYSTEM
  const scopes = Array.isArray(rest[0]) ? rest[0].slice(0, MAX_SCOPES) : []
  const now = pressure(system)
  if (now === null || !now.ok) return null
  const { holdAvg10 } = thresholds(settings)
  if (now.avg10 < holdAvg10) return null
  if (scopes.length === 0 || !memoryFree(settings, system)) return reasonOf(now.avg10) // the machine itself is short: the hold stands
  const own = Math.max(0, ...scopes.map((scope) => ownPressure(scope, system) ?? 0))
  return now.avg10 - own >= holdAvg10 ? reasonOf(now.avg10) : null
}

/** Logs a final or release run as disturbed when memory pressure rises. See the top of this file. */
export function watchPressure(lease, settings, system = SYSTEM) {
  const none = Object.freeze({ stop: () => {} })
  if (!WATCHED.includes(lease?.class) || pressure(system) === null) return none
  const { disturbAvg10 } = thresholds(settings)
  let above = false
  const look = () => {
    const now = pressure(system)
    if (now === null || !now.ok) return
    const high = now.avg10 >= disturbAvg10
    if (high && !above) {
      const event = { type: 'disturbed', lease: lease.id, class: lease.class, what: lease.what, repo: lease.repo, reason: reasonOf(now.avg10) }
      attempt(() => system?.log?.(event))
    }
    above = high
  }
  let cancel = attempt(() => member(system, 'every')(EVERY_MS, look))
  return Object.freeze({
    stop: () => {
      const ending = cancel
      cancel = null
      if (typeof ending === 'function') attempt(ending)
    },
  })
}
