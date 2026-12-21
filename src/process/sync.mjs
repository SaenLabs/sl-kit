import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { Buffer } from 'node:buffer'
import { dirname } from 'node:path'
import { lockHash } from './hash.mjs'
import { compareSemver, kitPathLayers, layerPaths, readKitFile } from './kit.mjs'
import { validateKitJson } from './kit-rules.mjs'
import { LOCK_PATH, isExemptList, lockEntry as lockedHash, lockFiles, serializeLock } from './lock.mjs'
import { absPath, entryExact, isRegularFile, pathClash, pruneEmptyParents, renameCaseOnly, symlinkOnPath } from './paths.mjs'
import { planRetired, spellingBeforeRenames } from './retire.mjs'
import { safeText } from './text.mjs'

// `sync`. The order is fixed: validate (done by the
// caller), compute the plan, refuse on any locally edited target or retired path
// (nothing written), rename case-only retired paths through a temporary name,
// remove the other retired paths and their empty parents, write the files, write
// the lock last. When a retired path is renamed or removed is in retire.mjs.
// A file at a kit path that the lock does not list is replaced only on the first
// adoption (no lock) or the first adoption of that path's layer; once the lock
// lists the layer, such a file is the repo's own and sync refuses it unless
// `--force`.

// A path can come from the repo's lock (`unlock <path>`): control characters are
// escaped here (escaping twice changes nothing, so the command's own escaping is
// harmless).
export const formatOp = (o) =>
  safeText(o.op === 'rename' ? `rename ${o.from} -> ${o.path}` : `${o.op} ${o.path}`)

const lstatExists = (abs) => {
  try {
    lstatSync(abs)
    return true
  } catch {
    return false
  }
}

// Sync never writes, renames or deletes through a symbolic link: a link in the
// repo can point anywhere, and `--force` does not override this.
const linkRefusal = (root, rel) =>
  symlinkOnPath(root, rel) === null ? null : `refused: ${rel} passes through a symbolic link`

// What to do with one kit path, given what is on disk and what the lock says.
// `layerLocked`: the lock exists and lists this path's layer, so a file at the
// path with no lock entry is the repo's own (a newer kit added the path, or the
// repo stopped excluding it), not an older copy it hands to the kit.
function decide(
  exists,
  diskHash,
  lockEntry,
  kitHash,
  force,
  layerLocked,
) {
  if (!exists) return 'add'
  if (diskHash === kitHash) return 'none' // already holds the kit's bytes
  if (lockEntry === undefined) {
    // the first adoption, or the first adoption of this path's layer: the repo's own file is replaced
    if (!layerLocked || force) return 'replace'
    return 'owned'
  }
  if (lockEntry === diskHash) return 'update' // untouched since the last sync
  return force ? 'overwritten' : 'edited'
}

/** The kit's tarball reader, loaded as this module loads: the bundled kit may be swapped (a test's) for one without it. */
const READER = await import('../../kit/guard/.saen/adopt-grant.mjs').catch(() => null)

/**
 * The kit of a released tarball, for `saenlabs-kit sync --tarball <file>` (kit 1.9.7, story 118.11): the file, a
 * regular file and no link, is read whole in memory by the kit's own reader (guard layer adopt-grant.mjs readTarball:
 * a link, a special file or a path outside package/ refuses it, and only package/kit/ is read), and its kit.json is
 * checked as loadKit checks one. Returns { kit, sha } (sha: the tarball's SHA-256) or { why }.
 */
export function tarballKit(path) {
  if (READER === null) return { why: 'cannot be read: the kit this saenlabs-kit carries has no guard/.saen/adopt-grant.mjs' }
  let bytes
  try {
    if (!lstatSync(path).isFile()) return { why: 'is not a regular file (a link or a folder is refused)' }
    bytes = readFileSync(path)
  } catch {
    return { why: 'cannot be read' }
  }
  let read
  try {
    read = READER.readTarball(bytes)
  } catch (error) {
    return { why: error.message }
  }
  const checked = validateKitJson(read.raw)
  if (checked.kit === undefined) return { why: `holds a broken kit.json: it ${checked.why}` }
  const bytesOf = (layer, p) => read.files.get(`${layer}/${p}`)?.bytes
  return { sha: read.sha, kit: { dir: path, ...checked.kit, bytesOf } }
}

/**
 * `sync --tarball` moves a synced repo up only: a lock is needed, and the tarball's kit must be above its version.
 * Returns the refusal line, or null.
 */
export function tarballRefusal(kit, lock) {
  if (lock === null) return 'refused: --tarball moves a synced repo to a newer kit; this repo has no lock (the first sync is the owner\'s, with --kit)'
  const order = compareSemver(kit.kitVersion, lock.kitVersion)
  return order !== null && order > 0 ? null : `refused: the tarball holds kit ${kit.kitVersion}, not above the lock's ${lock.kitVersion}; --tarball only moves a repo up`
}

/** Where `saenlabs-kit sync` gets a newer kit. */
export const NEWER_KIT_FOR_SYNC = 'upgrade saenlabs-kit, or pass --kit <dir>'

/**
 * `saenlabs-kit sync` refuses a kit older than the one the lock came from (semver
 * order), unless `--force`: syncing it would put retired paths back and lower the
 * lock's version. The refusal names the way to a newer kit first (`newerKit`), and
 * says that `--force` is a downgrade. It is not part of
 * planSync, so a caller that syncs into a fresh copy can skip it.
 */
export function downgradeRefusal(kit, lock, force, newerKit = NEWER_KIT_FOR_SYNC) {
  if (lock === null || force) return null
  const order = compareSemver(kit.kitVersion, lock.kitVersion)
  if (order === null) {
    return `refused: the lock's kitVersion ${JSON.stringify(lock.kitVersion)} is not a semver version, so kit ${kit.kitVersion} cannot be compared with it; --force syncs anyway`
  }
  return order < 0
    ? `refused: kit ${kit.kitVersion} is older than the lock's ${lock.kitVersion}; sync from a kit at ${lock.kitVersion} or newer (${newerKit}); --force downgrades the repo to ${kit.kitVersion} instead`
    : null
}

export function planSync(root, kit, cfg, lock, force) {
  const layersTaken = new Set(cfg.layers)
  const excluded = new Set(cfg.exclude.map((e) => e.path))
  const kitPathLayer = kitPathLayers(kit)

  const wanted = new Map()
  for (const p of layerPaths(kit, cfg.layers)) {
    if (excluded.has(p)) continue
    // a tarball's kit (tarballKit) is in memory: its bytes never come from a folder
    const bytes = kit.bytesOf ? kit.bytesOf(kitPathLayer.get(p), p) : readKitFile(kit, kitPathLayer.get(p), p)
    if (!Buffer.isBuffer(bytes)) throw new Error(`the kit holds no ${p}`)
    wanted.set(p, { bytes, hash: lockHash(bytes) })
  }

  // The floor: sync never removes or renames a file whose path, compared without
  // letter case, is a path the repo excludes or a kit path of a layer it does not take.
  const floor = new Map()
  for (const e of cfg.exclude) floor.set(e.path.toLowerCase(), { path: e.path, why: 'excluded in .saen/process.json' })
  for (const [p, layer] of kitPathLayer) {
    if (!layersTaken.has(layer)) floor.set(p.toLowerCase(), { path: p, why: `a kit path of layer "${layer}", which this repo does not take` })
  }
  const excludedByLower = new Map(cfg.exclude.map((e) => [e.path.toLowerCase(), e.path]))

  const refusals = []
  const lockLink = linkRefusal(root, LOCK_PATH)
  if (lockLink) refusals.push(lockLink)

  const retired = planRetired(kit.retired, {
    root,
    lock,
    force,
    layersTaken,
    wanted: new Set(wanted.keys()),
    kitPathLayer,
    floor,
  })
  refusals.push(...retired.refusals)
  const renamedInto = new Map(retired.renames.map((r) => [r.to, r]))
  const lockByLower = new Map(Object.keys(lock?.files ?? {}).map((p) => [p.toLowerCase(), p]))

  const fileOps = []
  const writes = new Map()
  for (const k of [...wanted.keys()].sort()) {
    const w = wanted.get(k)
    // a kit path whose exclude entry is spelled in another letter case: on a disk
    // that ignores case, writing it would replace the file the repo meant to keep
    const exclSpelling = excludedByLower.get(k.toLowerCase())
    if (exclSpelling !== undefined) {
      refusals.push(`refused: ${k} differs from the excluded path ${exclSpelling} only by letter case; spell the exclude entry as the kit does`)
      continue
    }
    // where k is on disk now: under a folder that a planned case-only rename re-spells, the old spelling
    const onDisk = spellingBeforeRenames(k, retired.steps)
    const targetLink = linkRefusal(root, k) ?? (onDisk === k ? null : linkRefusal(root, onDisk))
    if (targetLink) {
      refusals.push(targetLink)
      continue
    }
    const carried = renamedInto.get(k)
    let exists
    let diskHash
    if (carried) {
      exists = true
      diskHash = carried.diskHash
    } else {
      exists = entryExact(root, onDisk)
      if (exists) {
        if (!isRegularFile(root, onDisk)) {
          refusals.push(`refused: ${k} is a folder, not a file`)
          continue
        }
        diskHash = lockHash(readFileSync(absPath(root, onDisk)))
      } else {
        const clash = pathClash(root, onDisk)
        if (clash?.kind === 'case') {
          const kitSpelling = k.split('/').slice(0, clash.wanted.split('/').length).join('/')
          refusals.push(
            `refused: ${clash.disk} differs from ${kitSpelling} only by letter case${kitSpelling === k ? '' : ` (kit path ${k})`}; rename or remove it first`,
          )
          continue
        }
        if (clash?.kind === 'spelling') {
          const kitSpelling = k.split('/').slice(0, clash.wanted.split('/').length).join('/')
          refusals.push(
            `refused: ${kitSpelling} exists on disk under another spelling: ${clash.disk}${kitSpelling === k ? '' : ` (kit path ${k})`}; rename or remove it first`,
          )
          continue
        }
        if (clash?.kind === 'file') {
          refusals.push(`refused: ${clash.at} is a file, so ${k} cannot be written under it; rename or remove it first`)
          continue
        }
        // the listing says absent, but the disk still opens the path: never write through it
        if (clash === null && lstatExists(absPath(root, onDisk))) {
          refusals.push(`refused: ${k} exists on disk under another spelling (one the folder listing does not show); rename or remove it first`)
          continue
        }
      }
    }
    // The lock entry that says what the kit last put at this file: its own, or the
    // one of the spelling it had before (a retired case-only twin, or a folder the
    // disk re-spelled), so a local edit is never taken for the repo's own file.
    // The other spelling counts only when it is this same file: the spelling it is
    // on disk now, or a spelling no longer on disk.
    const other = lockByLower.get(k.toLowerCase())
    const lockEntry = carried
      ? carried.lockEntry ?? lockedHash(lock, k)
      : lockedHash(lock, k) ??
        (other !== undefined && (other === onDisk || !entryExact(root, other)) ? lockedHash(lock, other) : undefined)
    const layerLocked = lock !== null && lock.layers.includes(kitPathLayer.get(k))
    const d = decide(exists, diskHash, lockEntry, w.hash, force, layerLocked)
    if (d === 'none') continue
    if (d === 'edited') {
      refusals.push(`refused: ${k} was edited locally; --force overwrites it`)
      continue
    }
    if (d === 'owned') {
      refusals.push(
        `refused: ${k} is this repo's own file (the lock does not list it) and kit ${kit.kitVersion} ships that path; exclude it in .saen/process.json to keep it, or --force replaces it`,
      )
      continue
    }
    fileOps.push({ op: d, path: k })
    writes.set(k, w.bytes)
  }

  // A locked path that is no longer synced (a layer dropped, a path newly
  // excluded, a retired path the floor keeps) leaves the lock; the file stays in
  // the repo. Retired paths that were renamed, removed or are gone leave the lock
  // with no line of their own.
  const retiredSet = new Set(kit.retired)
  const unlocks = new Set(retired.unlocks)
  for (const p of Object.keys(lock?.files ?? {})) if (!wanted.has(p) && !retiredSet.has(p)) unlocks.add(p)

  const files = lockFiles()
  for (const [p, w] of wanted) files[p] = w.hash
  return {
    ops: [
      ...retired.renames.map((r) => ({ op: 'rename', from: r.from, path: r.to })),
      ...retired.removes.map((p) => ({ op: 'remove', path: p })),
      ...fileOps,
      ...[...unlocks].sort().map((p) => ({ op: 'unlock', path: p })),
    ],
    refusals,
    notes: retired.notes,
    writes,
    lock: { schemaVersion: 1, kitVersion: kit.kitVersion, layers: cfg.layers, files, ...approvalsExempt(root, kit, lock) },
  }
}

/** The kit version from which the lock records `approvalsExempt`. */
export const APPROVALS_EXEMPT_KIT = '1.8.1'

/**
 * The lock's `approvalsExempt` (R17): kept from the lock when it has one; on the first sync at kit 1.8.1 or later, the
 * epic folders (`docs/epics/<NN>-*`) that git tracks then (R19, review D M3: a folder holding a file in git's index; an
 * untracked or empty folder is not listed, and outside a git repo nothing is), sorted; none for a kit below 1.8.1 (a
 * forced downgrade drops it) or one that is not a semver version. `approvalsExemptLog` is kept with a kept list.
 */
function approvalsExempt(root, kit, lock) {
  const order = compareSemver(kit.kitVersion, APPROVALS_EXEMPT_KIT)
  if (order === null || order < 0) return {}
  if (lock?.approvalsExempt !== undefined) {
    // the owner's additions (saenlabs-kit exempt, review D L5) stay with the list
    const log = lock.approvalsExemptLog === undefined ? {} : { approvalsExemptLog: lock.approvalsExemptLog }
    return { approvalsExempt: lock.approvalsExempt, ...log }
  }
  return { approvalsExempt: trackedEpics(root) }
}

/** The epic folder names under docs/epics/ that hold a file git tracks, sorted; none when git cannot say. */
function trackedEpics(root) {
  const r = spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', 'ls-files', '-z', '--', 'docs/epics/'], {
    cwd: root, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024,
  })
  if (r.status !== 0 || r.error) return []
  const names = new Set(r.stdout.split('\0').map((p) => /^docs\/epics\/([^/]+)\/./.exec(p)?.[1]).filter(Boolean))
  return [...names].filter((n) => isExemptList([n])).sort()
}

/**
 * The line that says the lock will change, or null when its bytes stay the same:
 * a kit that differs only in `kitVersion` changes no file
 * but does change the lock, which `check` then compares. The dry run and the real
 * run print it alike, and it counts as one change.
 */
export function lockChangeLine(next, existing, existingRaw) {
  if (serializeLock(next) === existingRaw) return null
  if (existing === null) return `lock ${LOCK_PATH} (new, kit ${next.kitVersion})`
  if (existing.kitVersion !== next.kitVersion) return `lock ${LOCK_PATH} (kit ${existing.kitVersion} -> ${next.kitVersion})`
  return `lock ${LOCK_PATH} (kit ${next.kitVersion})`
}

/** Applies a plan with no refusals. Returns true when the lock file was written. */
export function applySync(root, plan, existingLockRaw) {
  for (const op of plan.ops) {
    if (op.op === 'rename') {
      renameCaseOnly(root, op.from, op.path)
    } else if (op.op === 'remove') {
      unlinkSync(absPath(root, op.path))
      pruneEmptyParents(root, op.path)
    }
  }
  for (const [path, bytes] of plan.writes) {
    const abs = absPath(root, path)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, bytes)
  }
  const next = serializeLock(plan.lock)
  if (next === existingLockRaw) return false
  const lockAbs = absPath(root, LOCK_PATH)
  mkdirSync(dirname(lockAbs), { recursive: true })
  writeFileSync(lockAbs, next)
  return true
}
