import { LOCK_HASH_RE } from './hash.mjs'
import { isSafeRelPath } from './kit.mjs'
import { readSaenFile } from './paths.mjs'

// `.saen/process-kit.lock.json`, written by the sync and never by hand.

export const LOCK_PATH = '.saen/process-kit.lock.json'

// `approvalsExempt` (kit 1.8.1, R17): the epic folders (`docs/epics/<NN>-*`) that existed at the repo's first sync at
// kit 1.8.1 or later, sorted. Its presence turns the approvals gate (`.saen/approvals.mjs`) on, and only the epics it
// lists are exempt from it; no date decides that. It is kit-owned like the rest of the lock: sync writes it once and
// keeps it. A value that is not such a list makes the lock invalid (the gate then refuses: a settings error).
// `approvalsExemptLog` (kit 1.8.2, review D L5): one `{ folder, who, when }` for each name the owner added with
// `saenlabs-kit exempt <folder>` (who: git user.name; when: ISO time). Sync keeps it; `check` accepts the names it
// holds and prints each entry as a note. A value that is not such a list makes the lock invalid.

/** The shape of an epic folder name in `approvalsExempt` (the same rule as `.saen/approvals.mjs`). */
const EXEMPT_NAME = /^\d{1,4}-[^/\\\0-\x1f\x7f]{1,200}$/

/** True for a list of epic folder names (what `.saen/approvals.mjs` accepts from the lock). */
export function isExemptList(value) {
  return Array.isArray(value) && value.length <= 10000 && value.every((n) => typeof n === 'string' && EXEMPT_NAME.test(n))
}

const isEntry = (e) => e !== null && typeof e === 'object' && !Array.isArray(e) && Object.keys(e).length === 3 &&
  typeof e.folder === 'string' && EXEMPT_NAME.test(e.folder) && typeof e.who === 'string' &&
  /^[^\0-\x1f\x7f]{1,200}$/.test(e.who) && typeof e.when === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(e.when) && Number.isFinite(Date.parse(e.when))

/** True for the lock's `approvalsExemptLog` (the same rule as `.saen/approvals-exempt.mjs`). */
export function isExemptLog(value) {
  return Array.isArray(value) && value.length <= 10000 && value.every(isEntry)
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
  if (d.approvalsExempt !== undefined && !isExemptList(d.approvalsExempt)) {
    return { state: 'invalid', reason: 'approvalsExempt must be a list of epic folder names' }
  }
  if (d.approvalsExemptLog !== undefined && !isExemptLog(d.approvalsExemptLog)) {
    return { state: 'invalid', reason: 'approvalsExemptLog must be a list of { folder, who, when }' }
  }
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
      ...(d.approvalsExempt !== undefined ? { approvalsExempt: [...d.approvalsExempt] } : {}),
      ...(d.approvalsExemptLog === undefined ? {} : { approvalsExemptLog: d.approvalsExemptLog.map((e) => ({...e})) }),
    },
  }
}

/**
 * Keys in a fixed order (`approvalsExempt` and `approvalsExemptLog` only when set), file paths sorted, two-space
 * indent, one trailing newline: the same input always gives the same bytes.
 */
export function serializeLock(lock) {
  const files = lockFiles()
  for (const p of Object.keys(lock.files).sort()) files[p] = lock.files[p]
  const exempt = lock.approvalsExempt === undefined ? {} : { approvalsExempt: lock.approvalsExempt }
  const log = lock.approvalsExemptLog === undefined ? {} : {
    approvalsExemptLog: lock.approvalsExemptLog.map((e) => ({ folder: e.folder, who: e.who, when: e.when })),
  }
  const head = { schemaVersion: 1, kitVersion: lock.kitVersion, layers: lock.layers }
  return `${JSON.stringify({ ...head, ...exempt, ...log, files }, null, 2)}\n`
}
