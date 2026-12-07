import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { UsageError } from '../lib/errors.mjs'
import {
  KIT_SCHEMA_VERSION,
  asciiJson,
  compareSemver,
  isPortableRelPath,
  isSafeRelPath,
  kitFileProblem,
  kitSourcePath,
  kitJsonProblem,
  validateKitJson,
} from './kit-rules.mjs'

// `kit.json`. A kit that breaks any rule here is a broken kit and
// every command that reads it fails with exit 2 (`UsageError`) naming the reason.
// The rules themselves are in kit-rules.mjs.

export { KIT_SCHEMA_VERSION, asciiJson, compareSemver, isPortableRelPath, isSafeRelPath }

function brokenKit(kitJson, why) {
  return new UsageError(`error: broken kit — ${kitJson} ${why}`)
}

/**
 * Reads and checks `<dir>/kit.json` and every file it lists: each must be a
 * regular file reached without a symbolic link (kit.json too), so a kit never
 * copies bytes from outside its own folder.
 */
export function loadKit(dir) {
  const kitJson = join(dir, 'kit.json')
  const jsonProblem = kitJsonProblem(kitJson)
  if (jsonProblem === 'missing') {
    throw new UsageError(`error: no kit.json in ${dir} (the kit folder is the one that holds kit.json)`)
  }
  if (jsonProblem !== null) throw brokenKit(kitJson, jsonProblem)
  let raw
  try {
    raw = JSON.parse(readFileSync(kitJson, 'utf8'))
  } catch {
    throw brokenKit(kitJson, 'is not valid JSON')
  }
  const checked = validateKitJson(raw)
  if (checked.kit === undefined) throw brokenKit(kitJson, checked.why)
  const kit = { dir, ...checked.kit }
  assertKitFiles(kit)
  return kit
}

/** Where a kit file is read from; a layer or path that would lead outside the kit folder is a broken kit (never read from outside it). */
export function kitFilePath(kit, layer, path) {
  const abs = kitSourcePath(kit.dir, layer, path)
  if (abs === null) throw new UsageError(`error: broken kit — ${layer}/${path} is not inside the kit folder ${kit.dir}`)
  return abs
}

export function readKitFile(kit, layer, path) {
  return readFileSync(kitFilePath(kit, layer, path))
}

/** Every listed file must be in the kit folder, reached without a link; sync never copies a partial kit. */
export function assertKitFiles(kit) {
  for (const [layer, files] of Object.entries(kit.layers)) {
    for (const p of files) {
      const problem = kitFileProblem(kit.dir, layer, p)
      if (problem !== null) throw new UsageError(`error: broken kit — ${layer}/${p} ${problem}`)
    }
  }
}

/** True when the kit has a layer of this name (its own key: "constructor" is not a layer). */
export function hasLayer(kit, name) {
  return Object.prototype.hasOwnProperty.call(kit.layers, name)
}

/** The target paths of the named layers (a layer the kit does not have is skipped), in layer order. */
export function layerPaths(kit, layers) {
  const out = []
  for (const name of new Set(layers)) if (hasLayer(kit, name)) out.push(...kit.layers[name])
  return out
}

/** Target path -> the layer that ships it, for every layer of the kit. */
export function kitPathLayers(kit) {
  const out = new Map()
  for (const [layer, files] of Object.entries(kit.layers)) for (const p of files) out.set(p, layer)
  return out
}
