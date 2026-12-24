// full-check-time.mjs: the full run's time limit, from the load and the lease grant at its start, and the cut list
// a runner writes for the files or groups a time limit cut.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins only and starts nothing. full-check.mjs and parallel-suite.mjs load it.
//
// THE SCALE. With fullCheck.timeScale "load" (the default), read once, when the full run's lease is granted:
//   scale = max(1, (one-minute load / CPUs) / workers.maxLoad) * max(1, the lease's asked maximum CPUs / CPUs granted)
// at most fullCheck.maxScale (default 3), two decimals. A load that cannot be read, or 0 CPUs: that part is 1, and
// `why` says so. No lease, or a run within another lease: the grant part is 1. "fixed": scale 1, as kit 1.8.1.
// The limit is min(720, ceil(fullCheck.timeoutMinutes * scale)) minutes; a grant that changes later never shortens it.
//
// THE COMMAND'S ENVIRONMENT (timeEnv): SAEN_TIME_SCALE=<scale>, SAEN_DEADLINE=<epoch ms>, SAEN_CUT_FILE=<run
// folder>/cut.txt (made empty, 0600), and SAEN_LOADED=1 only when the scale is over 1.2; a SAEN_LOADED the caller
// set is replaced by this value or removed. SAEN_LIMIT_SECONDS=<limit minutes x 60> (116.3): the whole run's limit
// from its start, smoke included, given with limitMinutes; a caller's is removed. A key whose value is undefined is
// removed (full-check-results.mjs envOf). A repo's own check map must not save times when SAEN_LOADED=1 or the cut
// file holds a line, and writes its map data only for the files that did finish. Times for plans are kept apart: a
// loaded run saves its times with the load noted, a cut or killed file saves nothing (file-times.mjs, 118.6). The
// final gate's order is units, fail-before, the reviews (review-record.mjs), their fixes, then this one full run.
//
// THE CUT FILE. A runner writes one line per file or group it did not finish because of a time limit: a relative
// path, or `group:<name>` (name: 1 to 64 of A-Z a-z 0-9 . _ -). readCut reads at most 1 MiB and 10,000 lines, never
// through a link; a line that is not a safe relative path (no leading /, no . or .. part, no empty part, no control
// character, at most 1024 characters) or a group line makes the whole file bad. Repeated lines count once.
//
// Importing this file runs nothing. It exports TIME_DEFAULTS, timeSettingsOf, scaleOf, limitOf, timeEnv, makeCut,
// isCutLine, readCut, deadlineDelay and writeCut.
import { closeSync, constants, fstatSync, openSync, readSync, writeSync } from 'node:fs'

export const TIME_DEFAULTS = Object.freeze({ timeScale: 'load', maxScale: 3 })
export const MAX_LIMIT_MINUTES = 720
export const CUT_MAX_BYTES = 1024 * 1024
export const CUT_MAX_LINES = 10_000
const MAX_PATH = 1024
const LOADED_OVER = 1.2
const GROUP = /^group:[A-Za-z0-9._-]{1,64}$/
// C0 and C1 controls, DEL, and the line and paragraph separators
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
const MAX_TIMER_MS = 2 ** 31 - 1

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)
const twoDecimals = (value) => Math.round(value * 100) / 100

/**
 * { timeScale, maxScale }: `given` (a test's, through its system) when it is an object, else HEAD's fullCheck values,
 * else the defaults. A value that is not one of the allowed ones is the default (opt-in.mjs refuses it first).
 */
export function timeSettingsOf(fullCheck, given = null) {
  const from = given !== null && typeof given === 'object' ? given : (fullCheck ?? {})
  const timeScale = from.timeScale === 'fixed' || from.timeScale === 'load' ? from.timeScale : TIME_DEFAULTS.timeScale
  const max = from.maxScale
  const maxScale = isNumber(max) && max >= 1 && max <= 4 ? max : TIME_DEFAULTS.maxScale
  return { timeScale, maxScale }
}

/**
 * The scale (THE SCALE above): { scale, why }, why null or a short reason a part counted as 1.
 * `load` the one-minute load average, `cpus` the CPU count, `maxLoad` workers.maxLoad, `asked` the lease's asked
 * maximum CPUs and `granted` its granted CPUs (both undefined or null without a lease of its own).
 */
export function scaleOf(facts) {
  const { timeScale = TIME_DEFAULTS.timeScale, maxScale = TIME_DEFAULTS.maxScale } = facts
  const { load, cpus, maxLoad, asked, granted } = facts
  if (timeScale === 'fixed') return { scale: 1, why: null }
  const whys = []
  let byLoad = 1
  if (!isNumber(load) || load < 0) whys.push('the load cannot be read')
  else if (!isNumber(cpus) || cpus <= 0) whys.push('no CPUs reported')
  else if (!isNumber(maxLoad) || maxLoad <= 0) whys.push('workers.maxLoad cannot be read')
  else byLoad = Math.max(1, load / cpus / maxLoad)
  let byGrant = 1
  if (asked !== undefined && asked !== null) {
    if (isNumber(asked) && asked > 0 && isNumber(granted) && granted > 0) byGrant = Math.max(1, asked / granted)
    else whys.push('the lease grant cannot be read')
  }
  const cap = isNumber(maxScale) && maxScale >= 1 ? maxScale : TIME_DEFAULTS.maxScale
  return { scale: Math.min(cap, twoDecimals(byLoad * byGrant)), why: whys.length === 0 ? null : whys.join('; ') }
}

/** The limit in minutes: min(720, ceil(timeoutMinutes * scale)). */
export function limitOf(timeoutMinutes, scale) {
  return Math.min(MAX_LIMIT_MINUTES, Math.ceil(twoDecimals(timeoutMinutes * scale)))
}

/** The command's environment: `env` with the variables set as THE COMMAND'S ENVIRONMENT says. A new object. */
export function timeEnv(env, { scale, deadline, cutFile, limitMinutes }) {
  const out = { ...env, SAEN_TIME_SCALE: String(scale), SAEN_DEADLINE: String(Math.round(deadline)) }
  out.SAEN_CUT_FILE = cutFile
  for (const name of ['SAEN_LOADED', 'SAEN_LIMIT_SECONDS']) delete out[name]
  for (const name of Object.keys(out)) if (out[name] === undefined) delete out[name]
  if (scale > LOADED_OVER) out.SAEN_LOADED = '1'
  if (isNumber(limitMinutes) && limitMinutes > 0) out.SAEN_LIMIT_SECONDS = String(Math.round(limitMinutes * 60))
  return out
}

/** Makes the empty cut file (0600), never through a link or over a file that is there. Throws when it cannot. */
export function makeCut(path) {
  closeSync(openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600))
}

/** Whether one line of a cut file is a safe relative path or `group:<name>`. */
export function isCutLine(line) {
  if (typeof line !== 'string' || line === '' || line.length > MAX_PATH || CONTROL.test(line)) return false
  if (line.startsWith('group:')) return GROUP.test(line)
  if (line.startsWith('/') || line.includes('\\')) return false
  return line.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

/** Text shown for a bad line: escaped, at most 80 characters. */
const hex = (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
const shown = (line) => JSON.stringify(line.slice(0, 80)).slice(1, -1).replace(/[\u007f-\u009f\u2028\u2029]/g, hex)

/**
 * Reads a cut file: { lines } (each once, in order) or { bad: why }. Never follows a link; a file that is not a
 * regular file of this user with one name, is over CUT_MAX_BYTES or CUT_MAX_LINES, is not UTF-8, or holds a bad line
 * is bad. `uid` is this user's id (undefined: not checked).
 */
export function readCut(path, uid) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error?.code === 'ELOOP') return { bad: 'the cut file was replaced by a link' }
    if (error?.code === 'ENOENT') return { bad: 'the cut file is gone' }
    return { bad: `the cut file cannot be read (${error?.code ?? 'error'})` }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return { bad: 'the cut file is not a regular file' }
    if (stat.nlink !== 1) return { bad: 'the cut file has more than one name' }
    if (uid !== undefined && stat.uid !== uid) return { bad: "the cut file is not this user's" }
    if (stat.size > CUT_MAX_BYTES) return { bad: `the cut file is over ${CUT_MAX_BYTES} bytes` }
    const bytes = Buffer.alloc(CUT_MAX_BYTES + 1)
    let size = 0
    for (let got = 1; got > 0 && size <= CUT_MAX_BYTES; size += got) {
      got = readSync(fd, bytes, size, bytes.length - size, null)
    }
    if (size > CUT_MAX_BYTES) return { bad: `the cut file is over ${CUT_MAX_BYTES} bytes` }
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size))
    } catch {
      return { bad: 'the cut file is not UTF-8' }
    }
    const lines = text.split('\n')
    if (lines.at(-1) === '') lines.pop()
    if (lines.length > CUT_MAX_LINES) return { bad: `the cut file has over ${CUT_MAX_LINES} lines` }
    const bad = lines.findIndex((line) => !isCutLine(line))
    const what = 'is not a safe relative path or group:<name>'
    if (bad !== -1) return { bad: `cut line ${bad + 1} ${what}: "${shown(lines[bad])}"` }
    return { lines: [...new Set(lines)] }
  } catch (error) {
    return { bad: `the cut file cannot be read (${error?.code ?? 'error'})` }
  } finally {
    closeSync(fd)
  }
}

/**
 * For a runner: the ms from `now` (epoch ms) until `margin` ms before SAEN_DEADLINE, at least 0; null when
 * SAEN_CUT_FILE or SAEN_DEADLINE is unset or SAEN_DEADLINE is not a whole number of ms within a timer's reach.
 */
export function deadlineDelay(env, now, margin = 0) {
  if (!env.SAEN_CUT_FILE || !/^[1-9][0-9]{0,15}$/.test(env.SAEN_DEADLINE ?? '')) return null
  const delay = Math.max(0, Number(env.SAEN_DEADLINE) - margin - now)
  return delay <= MAX_TIMER_MS ? delay : null
}

/** Adds lines to the cut file, in one write, never through a link or to a file that is not regular: true or false. */
export function writeCut(path, lines) {
  let fd
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    if (!fstatSync(fd).isFile()) return false
    const text = Buffer.from(lines.map((line) => `${line}\n`).join(''))
    return writeSync(fd, text) === text.length
  } catch {
    return false
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
