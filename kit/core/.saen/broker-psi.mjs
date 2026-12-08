// broker-psi.mjs: memory pressure (Linux PSI) for broker.mjs.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs; it
// has no command line. It uses Node built-ins, reads one file and starts nothing. Importing it runs nothing; the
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
//   holdNew(settings, system)              `memory pressure <p>%` (<p> to one decimal) while avg10 is at or above
//                                          holdAvg10: the broker grants no new lease while it is; else null (also
//                                          for no PSI or a file it cannot parse). A lease already granted is never
//                                          taken back here
//   watchPressure(lease, settings, system) for a `final` or `release` lease, when there is PSI: looks every EVERY_MS
//                                          and calls system.log({ type: 'disturbed', lease, class, what, repo,
//                                          reason: 'memory pressure <p>%' }) once each time avg10 rises from below
//                                          disturbAvg10 to at or above it (the run starts counted as below; a look it
//                                          cannot parse changes nothing). Other classes, or no PSI: nothing.
//                                          { stop() }, safe to repeat. A log that fails never fails the run
//   SYSTEM                                 readPressure() (the file's text, or null when there is none) and
//                                          every(ms, fn) (a repeating unref'd timer; returns the function that ends it)
import { closeSync, openSync, readSync } from 'node:fs'

const FILE = '/proc/pressure/memory'
const MAX_BYTES = 4096 // the kernel's text is two short lines
const EVERY_MS = 10_000
const DEFAULTS = Object.freeze({ holdAvg10: 10, disturbAvg10: 25 })
const WATCHED = Object.freeze(['final', 'release'])
const SOME = /^some avg10=(\d{1,3}(?:\.\d{1,4})?)(?: |$)/m
const NO_PSI = new Set(['ENOENT', 'ENOTDIR', 'ENOTSUP', 'EOPNOTSUPP'])
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

export const SYSTEM = Object.freeze({
  /** The file's text (at most MAX_BYTES + 1 bytes of it), or null when this computer has no PSI. */
  readPressure: () => {
    let fd
    try {
      fd = openSync(FILE, 'r')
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

/** Whether a new lease waits for memory pressure. See the top of this file. */
export function holdNew(settings, system = SYSTEM) {
  const now = pressure(system)
  if (now === null || !now.ok) return null
  return now.avg10 >= thresholds(settings).holdAvg10 ? reasonOf(now.avg10) : null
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
