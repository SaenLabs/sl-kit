import { LOCK_HASH_RE } from './hash.mjs'
import { isSafeRelPath } from './kit.mjs'
import { readSaenFile } from './paths.mjs'

// `.saen/process-kit.lock.json`, written by the sync and never by hand.

export const LOCK_PATH = '.saen/process-kit.lock.json'

// `approvalsSince` (kit 1.8.1): the UTC date, YYYY-MM-DD, of the repo's first sync at kit 1.8.1 or later. The
// approvals gate (`.saen/approvals.mjs`) is on from that date. It is kit-owned like the rest of the lock: sync writes
// it once and keeps it. A value that is not a real date reads as not set, and the lock stays valid.

/** True for a real calendar date written YYYY-MM-DD (what `.saen/approvals.mjs` accepts from the lock). */
export function isLockDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d))
  t.setUTCFullYear(y) // Date.UTC reads a year below 100 as 1900 and more; the same rule as .saen/opt-in.mjs
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d
}

/**
 * Today's date in UTC, YYYY-MM-DD (L7: the approvals gate compares it with an epic's start, a UTC day, so both use
 * one clock). The name is kept for its callers.
 */
export function localDate(now = new Date()) {
  return now.toISOString().slice(0, 10)
}

// A path is a key of `files`, and a kit may ship or retire a file named
// `constructor`, `valueOf` or `__proto__`. On a plain object those names hit
// `Object.prototype` (an entry the lock does not have looks present, and a
// `__proto__` entry is dropped when the lock is written), so `files` never has a
// prototype and every lookup goes through `lockEntry`.

/** An empty `files` object with no prototype. */
export function lockFiles() {
  return Object.create(null)
}

/** The lock's hash for `path`, or undefined when the lock does not list it (own keys only). */
export function lockEntry(lock, path) {
  return lock && Object.hasOwn(lock.files, path) ? lock.files[path] : undefined
}

export function readLock(root) {
  // a link, a folder or another non-regular file at the lock's path is refused unread, and an unreadable file
  // reads as an invalid lock: the same words the dependency-free .mjs prints
  const read = readSaenFile(root, 'process-kit.lock.json')
  if (read.state === 'absent') return { state: 'absent' }
  if (read.state === 'refused') return { state: 'invalid', reason: read.reason }
  let raw
  let data
  try {
    if (read.state !== 'ok') throw new Error('unreadable')
    raw = read.text
    data = JSON.parse(raw)
  } catch {
    return { state: 'invalid', reason: 'not valid JSON' }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { state: 'invalid', reason: 'not a JSON object' }
  const d = data
  if (d.schemaVersion !== 1) return { state: 'invalid', reason: 'schemaVersion must be 1' }
  if (typeof d.kitVersion !== 'string' || d.kitVersion === '') return { state: 'invalid', reason: 'kitVersion must be a string' }
  if (!Array.isArray(d.layers) || !d.layers.every((x) => typeof x === 'string')) {
    return { state: 'invalid', reason: 'layers must be a list of names' }
  }
  const files = d.files
  if (!files || typeof files !== 'object' || Array.isArray(files)) return { state: 'invalid', reason: 'files must be an object' }
  const own = lockFiles()
  for (const [p, h] of Object.entries(files)) {
    if (!isSafeRelPath(p) || typeof h !== 'string' || !LOCK_HASH_RE.test(h)) {
      return { state: 'invalid', reason: 'files must map relative paths to sha256 hashes' }
    }
    own[p] = h
  }
  return {
    state: 'ok',
    raw,
    lock: {
      schemaVersion: 1,
      kitVersion: d.kitVersion,
      layers: d.layers,
      files: own,
      ...(isLockDate(d.approvalsSince) ? { approvalsSince: d.approvalsSince } : {}),
    },
  }
}

/**
 * Keys in a fixed order (`approvalsSince` only when set), file paths sorted, two-space indent, one trailing newline:
 * the same input always gives the same bytes.
 */
export function serializeLock(lock) {
  const files = lockFiles()
  for (const p of Object.keys(lock.files).sort()) files[p] = lock.files[p]
  const dated = lock.approvalsSince === undefined ? {} : { approvalsSince: lock.approvalsSince }
  return `${JSON.stringify({ schemaVersion: 1, kitVersion: lock.kitVersion, layers: lock.layers, ...dated, files }, null, 2)}\n`
}
