import { readFileSync } from 'node:fs'
import { lockHash } from './hash.mjs'
import { lockEntry as lockedHash } from './lock.mjs'
import {
  absPath,
  canRenameToKitSpelling,
  caseRenameSteps,
  entryExact,
  filesUnder,
  isRegularFile,
  symlinkOnPath,
} from './paths.mjs'

// What `sync` does with each retired path of the kit (the `retired` list of kit.json).
//
// THE RULE. A retired path R that exists on disk, spelled exactly as R, is
// renamed (to the kit path that equals it apart from letter case, when there is
// one this repo syncs) or removed only when all of these hold:
//
//  1. The floor. Neither R nor, for a rename, any file the rename would move
//     equals (compared without letter case) a path the repo excludes or a kit
//     path of a layer the repo does not take. On a disk that ignores letter case
//     such a file IS the repo's own file at that path. `--force` does not change
//     this.
//  2. Ownership. The kit put R there: the lock lists R; or there is no lock (the
//     first adoption: the repo hands its older copies of the process files to the
//     kit, which is what `retired` lists); or R's kit spelling is in a layer
//     this repo takes now and the lock's layers do not list (the first adoption of
//     that layer).
//  3. No local edit. When the lock lists R, R still has the locked hash, unless
//     `--force`.
//
// When 1 or 2 fails, R is left exactly as it is and a `note:` line says why; when
// the lock listed R it leaves the lock (`unlock R`). When 3 fails, sync refuses.

/** Why `p` (which equals `e.path` apart from letter case) is left alone. */
export function floorText(p, e) {
  return p === e.path ? `it is ${e.why}` : `it differs only by letter case from ${e.path}, ${e.why}`
}

const keepNote = (r, why) => `note: ${r} is retired but left as it is: ${why}`

/** `f` (under the folder that renaming `from` to `to` changes) as it is spelled after the rename. */
function movedPath(f, from, to) {
  const fp = from.split('/')
  const tp = to.split('/')
  return f
    .split('/')
    .map((part, j, parts) =>
      j < fp.length - 1 && parts.slice(0, j + 1).join('/') === fp.slice(0, j + 1).join('/') ? tp[j] : part,
    )
    .join('/')
}

export function planRetired(retired, ctx) {
  const { root, lock, force, layersTaken, wanted, kitPathLayer, floor } = ctx
  const plan = { renames: [], removes: [], unlocks: [], steps: [], notes: [], refusals: [] }
  const kitByLower = new Map()
  for (const p of kitPathLayer.keys()) kitByLower.set(p.toLowerCase(), p)
  const retiredSet = new Set(retired)
  const leave = (r, why) => {
    plan.notes.push(keepNote(r, why))
    if (lockedHash(lock, r) !== undefined) plan.unlocks.push(r)
  }

  for (const r of retired) {
    if (wanted.has(r) || !entryExact(root, r)) continue // nothing on disk to rename or remove
    const guard = floor.get(r.toLowerCase())
    if (guard !== undefined) {
      leave(r, floorText(r, guard))
      continue
    }
    const twin = kitByLower.get(r.toLowerCase())
    const twinLayer = twin === undefined ? undefined : kitPathLayer.get(twin)
    const owned =
      lock === null ||
      lockedHash(lock, r) !== undefined ||
      (twin !== undefined && wanted.has(twin) && twinLayer !== undefined && layersTaken.has(twinLayer) && !lock.layers.includes(twinLayer))
    if (!owned) {
      // its kit spelling, if this repo syncs it, is then refused: it would be written into R's folder
      plan.notes.push(keepNote(r, 'the lock does not list it, so the kit did not put it there'))
      continue
    }
    const link = symlinkOnPath(root, r)
    if (link !== null) {
      plan.refusals.push(`refused: ${r} passes through a symbolic link`)
      continue
    }
    if (!isRegularFile(root, r)) {
      plan.refusals.push(`refused: ${r} is a folder, not a file`)
      continue
    }
    const diskHash = lockHash(readFileSync(absPath(root, r)))
    const lockEntry = lockedHash(lock, r)
    const target =
      twin !== undefined && wanted.has(twin) && !plan.renames.some((x) => x.to === twin) && canRenameToKitSpelling(root, r, twin)
        ? twin
        : undefined

    // A rename of a folder moves everything in it: the floor covers those files too.
    const moved = [] // the repo's other files the folder rename carries along
    let blocked = null
    if (target !== undefined) {
      const outer = caseRenameSteps(r, target)[0].from
      if (outer !== r) {
        for (const f of filesUnder(root, outer)) {
          if (f === r || retiredSet.has(f)) continue
          const fGuard = floor.get(f.toLowerCase())
          if (fGuard !== undefined) {
            blocked = { file: f, guard: fGuard }
            break
          }
          if (!wanted.has(movedPath(f, r, target))) moved.push(f)
        }
      }
    }
    if (blocked !== null) {
      leave(r, `renaming its folder would also move ${blocked.file}, and ${floorText(blocked.file, blocked.guard).replace(/^it /, 'that file ')}`)
      continue
    }
    if (lockEntry !== undefined && lockEntry !== diskHash && !force) {
      plan.refusals.push(`refused: ${r} is retired and was edited locally; --force ${target ? 'renames' : 'removes'} it`)
      continue
    }
    if (target !== undefined) {
      plan.renames.push({ from: r, to: target, diskHash, lockEntry })
      for (const s of caseRenameSteps(r, target)) if (!plan.steps.some((x) => x.to === s.to)) plan.steps.push(s)
      for (const f of moved) plan.notes.push(`note: ${f} moves to ${movedPath(f, r, target)} with its folder`)
    } else {
      plan.removes.push(r)
    }
  }
  return plan
}

/** Where kit path `k` is on disk before the planned folder renames run (k itself when none touches it). */
export function spellingBeforeRenames(k, steps) {
  let cur = k
  for (const s of [...steps].reverse()) {
    if (cur === s.to || cur.startsWith(`${s.to}/`)) cur = s.from + cur.slice(s.to.length)
  }
  return cur
}
