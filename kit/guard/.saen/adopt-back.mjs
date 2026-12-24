/**
 * adopt-back.mjs — the put-back of a refused kit adopt (kit 1.9.7, final review #7), for adopt-grant.mjs.
 *
 * Part of the process kit (guard layer): identical in every repo, not edited in a repo. Node built-ins and git only; it
 * imports no kit file. Importing it runs nothing. adopt-grant.mjs imports it and gives its two functions on to
 * agent-lock.mjs's judge-file watch:
 *   hold(store, place, files, now, changed)  writes the list of a refused call's paths
 *   resume(store, place, log, now)           puts back the paths of a held list and removes it: the paths put back
 *
 * THE PUT-BACK. A refused adopt puts every path the call changed back at once, with no spawn and no per-path judging,
 * before the watch logs anything: the hook's 10 s are not spent one path at a time. First the list goes to
 * adopt-pending/<place>.json in the watch's store (hold): each path, what it held before the call (kind, sha, mode; its
 * bytes are the store's blob) and what the refused call left there, with the time and the kit version of the lock the
 * call left. Then each path is put back, and the list is removed (resume). A hook killed between the two leaves the
 * list, and the next call's PreToolUse (agent-lock.mjs watchBefore calls resume before it takes anything as good) puts
 * the paths back first: the tarball's bytes are never taken as good; there each path put back gets a changes.jsonl
 * line. A path that no longer holds what the refused call left (changed since) is left as it is.
 *
 * THE OWNER'S OWN SYNC is never reverted. A list older than PENDING_MS (10 min) is not resumed: one changes.jsonl line
 * says it expired, and the list is removed. A path is left as it is (and logged) when its bytes are the ones the lock
 * committed at HEAD records for the list's kit version: the owner synced that tarball and committed the sync (for the
 * lock itself: when it is HEAD's lock, byte for byte). The working tree's lock never counts here: a killed refused
 * call leaves the tarball's lock there too.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const PENDING_MS = 10 * 60_000
const LOCK = '.saen/process-kit.lock.json'
const [LIST_MAX, FILE_MAX, SKEW] = [16 << 20, 64 << 20, 300_000]

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
const safeRel = (p) => typeof p === 'string' && p !== '' && !p.startsWith('/') && !/[\\\0]/.test(p) && p.split('/').every((x) => x !== '' && x !== '.' && x !== '..')
const json = (text) => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
/** A regular file's bytes (never through a link at its last part), or null. */
function readRegular(path, max) {
  try {
    const stat = lstatSync(path)
    return stat.isFile() && stat.size <= max ? readFileSync(path) : null
  } catch {
    return null
  }
}
const pendingOf = (store, top) => join(store.root, 'adopt-pending', `${sha256(Buffer.from(String(top))).slice(0, 24)}.json`)
const entry = (e) => ({ kind: e?.kind ?? 'absent', sha: typeof e?.sha === 'string' ? e.sha : null, mode: Number.isInteger(e?.mode) ? e.mode & 0o777 : 0o644 })
function saveAs(path, data, mode) {
  const draft = `${path}.${process.pid}.${Date.now()}.draft`
  try {
    writeFileSync(draft, data, { mode, flag: 'wx' })
    chmodSync(draft, mode)
    renameSync(draft, path)
  } finally {
    rmSync(draft, { force: true })
  }
}

/** The lock committed at HEAD in `top`: { bytes' sha, lock }, or null. git with no GIT_* variable of the caller. */
function headLock(top) {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))), LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }
  const r = spawnSync('git', ['--no-replace-objects', '-c', 'safe.bareRepository=explicit', 'cat-file', 'blob', `HEAD:${LOCK}`], { cwd: top, env, timeout: 2000, maxBuffer: LIST_MAX })
  if (r.error || r.status !== 0 || !Buffer.isBuffer(r.stdout)) return null
  return { sha: sha256(r.stdout), lock: json(r.stdout.toString('utf8')) }
}

/** Writes the list of a refused call's paths (THE PUT-BACK) for `place`. files: before the call; now: after it. */
export function hold(store, place, files, now, changed, at = Date.now()) {
  const list = changed.map((path) => ({ path, before: entry(files[path]), after: entry(now[path]) }))
  const version = json(now[LOCK]?.bytes?.toString('utf8') ?? 'null')?.kitVersion
  mkdirSync(join(store.root, 'adopt-pending'), { recursive: true, mode: 0o700 })
  saveAs(pendingOf(store, place.top), JSON.stringify({ v: 1, top: place.top, time: at, version: typeof version === 'string' ? version : null, list }), 0o600)
}

/** Puts back the paths of a held list for `place` (THE PUT-BACK) and removes the list: the paths put back. log: a
 * changes.jsonl line for each (adopt's own put-back is logged by the watch). now: the clock, for tests. */
export function resume(store, place, log = true, now = Date.now()) {
  const file = pendingOf(store, place.top)
  const held = json(readRegular(file, LIST_MAX)?.toString('utf8') ?? 'null')
  if (!isObject(held) || held.top !== place.top || !Array.isArray(held.list)) return []
  const note = (line) => log && appendFileSync(join(store.root, 'changes.jsonl'), `${JSON.stringify({ time: new Date().toISOString(), top: place.top, when: 'before a call', ...line })}\n`, { mode: 0o600 })
  if (!Number.isFinite(held.time) || now - held.time > PENDING_MS || held.time > now + SKEW) {
    note({ path: null, done: `not put back: the list of a refused adopt expired (older than ${PENDING_MS / 60_000} min); removed` })
    rmSync(file, { force: true })
    return []
  }
  let head
  const synced = (path, left) => {
    head ??= headLock(place.top)
    if (typeof held.version !== 'string' || head?.lock?.kitVersion !== held.version || !isObject(head.lock.files)) return false
    return path === LOCK ? left === head.sha : head.lock.files[path] === `sha256-${left}`
  }
  const back = []
  for (const { path, before, after } of held.list.filter((one) => isObject(one) && safeRel(one.path) && isObject(one.before) && isObject(one.after))) {
    try {
      const abs = join(place.top, path)
      const stat = lstatSync(abs, { throwIfNoEntry: false })
      const left = stat === undefined ? 'absent' : stat.isFile() ? sha256(readFileSync(abs)) : null
      if (left === null || left !== (after.kind === 'file' ? after.sha : after.kind === 'absent' ? 'absent' : undefined)) continue
      if (left !== 'absent' && synced(path, left)) {
        note({ path, done: "not put back: HEAD's committed lock records these bytes for the tarball's kit version (the owner synced it)" })
        continue
      }
      const bytes = before.kind === 'file' ? readRegular(join(store.root, 'blobs', String(before.sha)), FILE_MAX) : null
      if (before.kind === 'file' ? bytes === null || sha256(bytes) !== before.sha : before.kind !== 'absent') continue
      rmSync(abs, { force: true })
      if (bytes !== null) mkdirSync(dirname(abs), { recursive: true }), saveAs(abs, bytes, before.mode)
      back.push(path)
      note({ path, before: before.sha ?? before.kind, after: after.sha ?? after.kind, done: 'put back: a refused adopt the hook did not finish' })
    } catch {
      // a path that cannot be put back: the watch reports it
    }
  }
  try {
    rmSync(file, { force: true })
  } catch {
    // the list stays; a path put back no longer holds what the refused call left, so it is not put back again
  }
  return back
}
