import { LOCK_HASH_RE } from './hash.mjs'
import { isSafeRelPath } from './kit.mjs'
import { readSaenFile } from './paths.mjs'

// `.saen/process-kit.lock.json`, written by the sync and never by hand.

export const LOCK_PATH = '.saen/process-kit.lock.json'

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
    },
  }
}

/** Keys sorted, two-space indent, one trailing newline: the same input always gives the same bytes. */
export function serializeLock(lock) {
  const files = lockFiles()
  for (const p of Object.keys(lock.files).sort()) files[p] = lock.files[p]
  return `${JSON.stringify({ schemaVersion: 1, kitVersion: lock.kitVersion, layers: lock.layers, files }, null, 2)}\n`
}
