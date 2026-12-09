import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { LOCK_PATH, isLockDate, localDate, lockEntry, readLock } from './lock.mjs'
import { lockHash } from './hash.mjs'
import { compareSemver, hasLayer, kitPathLayers, layerPaths, readKitFile } from './kit.mjs'
import { loadProcessConfig } from './config.mjs'
import { absPath, entryExact, isRegularFile, symlinkOnPath } from './paths.mjs'

// `check`: exit 0 only when every locked file exists with its locked
// hash and is neither a symbolic link nor under one, the lock's layers equal the
// layers in `.saen/process.json` and every required key is there. The CLI's check
// also compares the lock with the kit it carries: its file list with the kit's
// list for those layers minus `exclude` (an entry deleted from the lock by hand),
// and each locked hash with the hash of the kit's file (a kit file and its lock
// hash edited together). Those comparisons need the lock to come from that kit
// version, so a lock whose kitVersion differs fails the check, naming both
// versions, unless
// `allowVersionMismatch` (`--allow-version-mismatch`), which turns the failure
// into a `note:` line and skips the comparisons. What the failure tells the user
// to do depends on which side is newer: a lock older than
// the kit is brought up by `saenlabs-kit sync`; a lock newer than the kit needs a
// newer saenlabs-kit, because a sync would be a refused downgrade. The dependency-free
// `.saen/process-kit-check.mjs` repeats everything except the comparisons with
// the kit, which it does not hold; the lines it prints are the same words.
// Both run the quality floor the same way (`qualityFloorLines`): when the lock
// lists `.saen/quality-floor.mjs` (kit 1.5.0 on) and that file and
// `.saen/opt-in.mjs` match the lock, `node .saen/quality-floor.mjs check` runs in
// the repo's top folder and each of its lines is a problem, except its notice
// lines (`quality floor: exception <key> added|changed on this branch: ...`),
// which are notes. A lock whose kitVersion is 1.5.0 or later (or not a version)
// that does not list the floor is one problem, `quality floor: not checked
// (.saen/quality-floor.mjs is not in the lock)`; a lock below 1.5.0 is fine.
// The lock alone cannot switch the floor off (`floorRequired`): one of the .saen
// scripts kit 1.5.0 added (FLOOR_CLAIMS) in the repo requires it whatever the
// lock's kitVersion and layers say; otherwise the settings' layers (the lock's
// when the settings cannot be read) must include core and the lock's kitVersion
// be 1.5.0 or later. A guard-only repo and a repo below 1.5.0 have no floor.

const FLOOR_SCRIPT = '.saen/quality-floor.mjs'
const FLOOR_READER = '.saen/opt-in.mjs'
const FLOOR_TIMEOUT_MS = 120_000
/** The .saen scripts that kit 1.5.0 added to the core layer: one in the repo says its kit files are 1.5.0 or later. */
const FLOOR_CLAIMS = [
  'checks-ran.mjs', 'deps-gate.mjs', 'frozen-tests.mjs', 'judge-check.mjs', 'known-failures.mjs', 'local-gate.mjs',
  'nightly.mjs', 'quality-floor.mjs', 'ratchet.mjs', 'release-report.mjs', 'rerun.mjs', 'turn.mjs',
]
const anythingAt = (path) => {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}
/** A line of the floor's that is a notice, not a problem. */
export const FLOOR_NOTICE = /^quality floor: exception [a-z]+ (?:added|changed) on this branch: it counts once the owner merges$/

/**
 * True when the lock must list the floor: one of FLOOR_CLAIMS is in the repo's .saen folder (whatever the lock says),
 * or the settings' layers (`layers`; the lock's when null) include core and the lock's kitVersion is 1.5.0 or later,
 * or not a version that can be read.
 */
export function floorRequired(root, lock, layers = null) {
  if (FLOOR_CLAIMS.some((name) => anythingAt(absPath(root, `.saen/${name}`)))) return true
  const taken = layers ?? lock.layers
  // The floor belongs to the core layer: a repo that takes only optional layers (guard alone) has no floor.
  if (Array.isArray(taken) && !taken.includes('core')) return false
  const m = /^(\d+)\.(\d+)\.\d+/.exec(String(lock.kitVersion))
  if (!m) return true
  const [major, minor] = [Number(m[1]), Number(m[2])]
  return major > 1 || (major === 1 && minor >= 5)
}

/**
 * The quality floor's lines, in the words of `.saen/process-kit-check.mjs`: none when the lock does not list the
 * floor and the floor is not required (`floorRequired`), or when it or its settings reader does not match the lock (already a problem line,
 * and the changed copy is never run); otherwise the floor's own lines (notices among them, see FLOOR_NOTICE), or
 * one `quality floor: not checked (<reason>)`.
 */
export function qualityFloorLines(root, lock, excluded, matched, layers = null) {
  if (lockEntry(lock, FLOOR_SCRIPT) === undefined) {
    return floorRequired(root, lock, layers) ? [`quality floor: not checked (${FLOOR_SCRIPT} is not in the lock)`] : []
  }
  if (excluded.has(FLOOR_SCRIPT)) return []
  if (!matched.has(FLOOR_SCRIPT)) return []
  const notChecked = (reason) => [`quality floor: not checked (${reason})`]
  if (lockEntry(lock, FLOOR_READER) === undefined || excluded.has(FLOOR_READER)) {
    return notChecked(`${FLOOR_READER} is not locked`)
  }
  if (!matched.has(FLOOR_READER)) return []
  const r = spawnSync(process.execPath, [absPath(root, FLOOR_SCRIPT), 'check'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: FLOOR_TIMEOUT_MS,
    maxBuffer: 1024 * 1024,
  })
  const firstLine = (text) => (text || '').split('\n').map((l) => l.replace(/^quality-floor: /, '').trim()).find(Boolean)
  if (r.error) return notChecked(r.error.code === 'ETIMEDOUT' ? 'it did not finish in time' : `it could not run: ${r.error.message}`)
  const lines = r.stdout.split('\n').filter((l) => l !== '')
  if (r.status === 0) return lines.filter((l) => FLOOR_NOTICE.test(l))
  if (r.status === 1 && lines.some((l) => !FLOOR_NOTICE.test(l)) && lines.every((l) => l.startsWith('quality floor: '))) {
    return lines
  }
  if (r.status === 2) return notChecked(`bad arguments: ${firstLine(r.stderr) ?? 'no reason given'}`)
  if (r.status === 3) return notChecked(`the settings are in error: ${firstLine(r.stderr) ?? 'no reason given'}`)
  const how = r.status === null ? `it was stopped by ${r.signal}` : `it crashed with exit ${r.status}`
  return notChecked(`${how}: ${firstLine(r.stderr) ?? 'no reason given'}`)
}

/**
 * How the lock's kitVersion stands against the kit's, when they differ: `older`
 * and `newer` by semver order (`compareSemver`), `unordered` when the lock's
 * version is not a semver version (the kit's always is: kit.json is checked).
 */

export function versionGap(lockVersion, kitVersion) {
  const order = compareSemver(lockVersion, kitVersion)
  if (order === null) return 'unordered'
  return order > 0 ? 'newer' : 'older'
}

/** The `check` failure line for a lock from another kit version: what to do depends on which side is newer. */
export function versionMismatchLine(lockVersion, kitVersion) {
  const gap = versionGap(lockVersion, kitVersion)
  if (gap === 'newer') {
    return `kitVersion differs: lock ${lockVersion} is newer than the kit this saenlabs-kit carries (${kitVersion}); upgrade saenlabs-kit, or pass --allow-version-mismatch to check without the kit`
  }
  if (gap === 'unordered') {
    return `kitVersion differs: the lock's kitVersion ${JSON.stringify(lockVersion)} is not a semver version, so it cannot be compared with the kit this saenlabs-kit carries (${kitVersion}) and was not written by saenlabs-kit sync; restore the lock from git, or pass --allow-version-mismatch to check without the kit`
  }
  return `kitVersion differs: lock ${lockVersion}, this saenlabs-kit carries ${kitVersion}; run saenlabs-kit sync, or pass --allow-version-mismatch to check without the kit`
}

/**
 * L8: the problem line when the lock's `approvalsSince` is later than the first sync that recorded it: later than today
 * (UTC), than the UTC day of the first commit whose lock holds the field, or than the date that commit holds. The gate
 * is on from that date, so a date moved forward by hand would let epics begun before it pass ungated. Only this CLI
 * check reads git for it; the dependency-free script does not. Null when it is not later, or the lock has none.
 */
export function approvalsSinceLine(root, since, today = localDate()) {
  if (!isLockDate(since)) return null
  const git = (args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'] })
  let limit = today
  const log = git(['log', '--reverse', '--format=%H %ct', '-S', '"approvalsSince"', '--', LOCK_PATH])
  const first = log.status === 0 ? /^([0-9a-f]{40,64}) (\d+)$/m.exec(log.stdout) : null
  if (first) {
    let was = null
    try {
      was = JSON.parse(git(['show', `${first[1]}:./${LOCK_PATH}`]).stdout).approvalsSince
    } catch {
      // not JSON then: the commit's day alone
    }
    for (const day of [new Date(Number(first[2]) * 1000).toISOString().slice(0, 10), was]) if (isLockDate(day) && day < limit) limit = day
  }
  if (since <= limit) return null
  return `approvalsSince moved forward: ${LOCK_PATH} says ${since}, later than ${limit}, when the first sync recorded it (or today); restore it from git`
}

const sameSet = (a, b) => {
  const x = [...new Set(a)].sort()
  const y = [...new Set(b)].sort()
  return x.length === y.length && x.every((v, i) => v === y[i])
}

export function checkRepo(root, kit, kitWhy = '', opts = {}) {
  const config = loadProcessConfig(root)
  const problems = [...config.problems]
  const notes = []

  const lockRead = readLock(root)
  let lock = null
  if (lockRead.state === 'absent') {
    problems.push({ kind: 'file', subject: LOCK_PATH, line: `missing: ${LOCK_PATH}` })
  } else if (lockRead.state === 'invalid') {
    problems.push({ kind: 'file', subject: LOCK_PATH, line: `invalid: ${LOCK_PATH} (${lockRead.reason})` })
  } else {
    lock = lockRead.lock
  }

  let checked = 0
  const matched = new Set()
  const moved = lock ? approvalsSinceLine(root, lock.approvalsSince) : null
  if (moved) problems.push({ kind: 'date', subject: 'approvalsSince', line: moved })
  if (lock) {
    if (config.layers && !sameSet(lock.layers, config.layers)) {
      problems.push({
        kind: 'layers',
        subject: 'layers',
        line: `layers differ: lock ${lock.layers.join(',')} process.json ${config.layers.join(',')}`,
      })
    }
    const excluded = new Set(config.exclude.map((e) => e.path))
    for (const path of Object.keys(lock.files).sort()) {
      if (excluded.has(path)) {
        // the repo excluded a path the last sync wrote; the next sync unlocks it. Needs
        // no kit, so the dependency-free script prints the same line
        problems.push({ kind: 'extra', subject: path, line: `excluded but still locked: ${path}; run saenlabs-kit sync` })
        continue
      }
      checked++
      if (!entryExact(root, path)) {
        problems.push({ kind: 'missing', subject: path, line: `missing: ${path}` })
        continue
      }
      // a link is drift even when its target holds the locked bytes: sync never writes through one
      const link = symlinkOnPath(root, path)
      if (link !== null) {
        const how = link === path ? 'symbolic link' : 'passes through a symbolic link'
        problems.push({ kind: 'drift', subject: path, line: `drift: ${path} (${how})` })
        continue
      }
      let same = false
      if (isRegularFile(root, path)) {
        same = lockHash(readFileSync(absPath(root, path))) === lockEntry(lock, path)
      }
      if (!same) problems.push({ kind: 'drift', subject: path, line: `drift: ${path}` })
      else matched.add(path)
    }
    for (const line of qualityFloorLines(root, lock, excluded, matched, config.layers)) {
      if (FLOOR_NOTICE.test(line)) notes.push(line)
      else problems.push({ kind: 'floor', subject: 'quality floor', line })
    }

    // The kit's own list and bytes can only be compared when the lock came from this kit version.
    if (kit && kit.kitVersion === lock.kitVersion) {
      const expected = new Set(layerPaths(kit, lock.layers).filter((p) => !excluded.has(p)))
      const layerOf = kitPathLayers(kit)
      for (const l of lock.layers) {
        if (!hasLayer(kit, l)) {
          problems.push({
            kind: 'layers',
            subject: l,
            line: `unknown layer: ${l} (kit ${kit.kitVersion} has ${Object.keys(kit.layers).join(', ')})`,
          })
        }
      }
      for (const path of [...expected].sort()) {
        if (lockEntry(lock, path) === undefined) problems.push({ kind: 'missing', subject: path, line: `missing: ${path}` })
      }
      for (const path of Object.keys(lock.files).sort()) {
        if (excluded.has(path)) {
          continue // named above as excluded but still locked
        } else if (!expected.has(path)) {
          problems.push({ kind: 'extra', subject: path, line: `extra in lock: ${path}` })
        } else if (lockHash(readKitFile(kit, layerOf.get(path), path)) !== lockEntry(lock, path)) {
          problems.push({
            kind: 'kit-drift',
            subject: path,
            line: `drift from kit: ${path} (differs from the kit this saenlabs-kit carries; run saenlabs-kit sync to re-sync it)`,
          })
        }
      }
    } else if (kit && opts.allowVersionMismatch) {
      notes.push(
        `note: kitVersion differs: lock ${lock.kitVersion}, this saenlabs-kit carries ${kit.kitVersion}; the lock's file list and hashes were not compared with the kit (--allow-version-mismatch)`,
      )
    } else if (kit) {
      problems.push({
        kind: 'version',
        subject: 'kitVersion',
        line: versionMismatchLine(lock.kitVersion, kit.kitVersion),
      })
    } else {
      notes.push(`note: lock file list not compared with a kit (${kitWhy || 'no kit available'})`)
    }
  }
  return { problems, notes, checked, lock, config }
}

export function renderCheck(result, out) {
  for (const p of result.problems) out(p.line)
  if (result.problems.length === 0 && result.lock) {
    out(`ok: ${result.checked} files match the lock (kit ${result.lock.kitVersion}, layers ${result.lock.layers.join(',')})`)
  }
  for (const n of result.notes) out(n)
  return result.problems.length === 0 ? 0 : 1
}
