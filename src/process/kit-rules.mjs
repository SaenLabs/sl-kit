// The rules of `kit.json`, in one place for the two
// places that read a kit: `loadKit` (src/process/kit.mjs) and the command's own
// checks. Plain JavaScript with node: built-ins only.

import { lstatSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

export const KIT_SCHEMA_VERSION = 1

// semver.org's own pattern: no leading zeros, dot-separated pre-release and build parts
export const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

/** A target path inside a repo: relative, forward slashes, no empty, `.` or `..` part. */
export function isSafeRelPath(p) {
  if (typeof p !== 'string' || p === '') return false
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.includes('\\') || p.includes('\0')) return false
  return p.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

/**
 * A layer name: lower-case ASCII letters, digits and `-`, starting with a letter.
 * The name is a folder of the kit and of the bundled copy, so a name such as
 * `..` or `../outside` would read or write outside them.
 */
export const LAYER_NAME_RE = /^[a-z][a-z0-9-]*$/

/** The characters a part of a kit path or an `exclude` path may hold. */
export const PATH_PART_RE = /^[A-Za-z0-9._@+-]+$/

/**
 * A kit path, a retired path or an `exclude` path: a safe relative path whose
 * every part holds only printable ASCII letters, digits and `. _ @ + -`. A letter
 * outside ASCII has more than one spelling (composed and decomposed Unicode),
 * which a Mac disk treats as one name and a byte compare as two, so the checks
 * that keep the repo's own file safe could not see that two paths are one file.
 */
export function isPortableRelPath(p) {
  return isSafeRelPath(p) && p.split('/').every((part) => PATH_PART_RE.test(part))
}

/** JSON.stringify with every character outside printable ASCII as a \uXXXX escape, so two Unicode spellings print differently. */
export function asciiJson(v) {
  return JSON.stringify(v).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

const PATH_PART_RULE = 'a path part may hold only the ASCII characters A-Z a-z 0-9 . _ @ + -'

/**
 * `join(base, ...parts)`, or null when the result is not strictly inside `base`.
 * The rules above already keep a kit inside its folder; this is the second check,
 * made where a path is built.
 */
export function joinInside(base, ...parts) {
  const root = resolve(base)
  const full = resolve(root, ...parts)
  const rel = relative(root, full)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null
  return full
}

/**
 * Where a kit file is read from: `<kitDir>/<layer>/<path>`, or null when the
 * layer folder is not inside the kit folder or the file is not inside the layer
 * folder.
 */
export function kitSourcePath(kitDir, layer, path) {
  const layerDir = joinInside(kitDir, layer)
  return layerDir === null ? null : joinInside(layerDir, ...path.split('/'))
}

/**
 * Paths a kit may never ship or retire, compared without letter case: the repo's
 * own settings and the lock (a kit file there would replace or delete them), and
 * anything under `.git`.
 */
export function reservedPathReason(p) {
  const lower = p.toLowerCase()
  if (lower === '.git' || lower.startsWith('.git/')) return 'is inside .git'
  if (lower === '.saen/process.json') return "is the repo's own .saen/process.json"
  if (lower === '.saen/process-kit.lock.json') return 'is the lock the sync writes'
  return null
}

function parseSemver(v) {
  const m = typeof v === 'string' ? SEMVER_RE.exec(v) : null
  if (!m) return null
  return { core: [BigInt(m[1]), BigInt(m[2]), BigInt(m[3])], pre: m[4] === undefined ? [] : m[4].split('.') }
}

/**
 * Semver order of two versions: -1, 0 or 1, by number (1.10.0 is newer than
 * 1.9.0); a pre-release is older than its release; build metadata is ignored.
 * null when either is not a semver version.
 */
export function compareSemver(a, b) {
  const x = parseSemver(a)
  const y = parseSemver(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] < y.core[i] ? -1 : 1
  if (x.pre.length === 0 || y.pre.length === 0) return x.pre.length === y.pre.length ? 0 : x.pre.length === 0 ? 1 : -1
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    if (i >= x.pre.length) return -1
    if (i >= y.pre.length) return 1
    const p = x.pre[i]
    const q = y.pre[i]
    if (p === q) continue
    const pn = /^\d+$/.test(p)
    const qn = /^\d+$/.test(q)
    if (pn && qn) return BigInt(p) < BigInt(q) ? -1 : 1
    if (pn !== qn) return pn ? -1 : 1
    return p < q ? -1 : 1
  }
  return 0
}

/**
 * Checks the parsed content of kit.json. Returns `{ kit }` (kitVersion, layers as
 * name -> target paths, retired) or `{ why }`: the reason, worded to follow the
 * path of kit.json ("<dir>/kit.json <why>").
 */
export function validateKitJson(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { why: 'must be a JSON object' }
  if (raw.schemaVersion !== KIT_SCHEMA_VERSION) {
    return {
      why: `has schemaVersion ${JSON.stringify(raw.schemaVersion)}; this saenlabs-kit reads schemaVersion ${KIT_SCHEMA_VERSION}`,
    }
  }
  if (typeof raw.kitVersion !== 'string' || !SEMVER_RE.test(raw.kitVersion)) {
    return { why: `has kitVersion ${JSON.stringify(raw.kitVersion)}; it must be a semver string` }
  }
  const layersRaw = raw.layers
  if (!layersRaw || typeof layersRaw !== 'object' || Array.isArray(layersRaw) || Object.keys(layersRaw).length === 0) {
    return { why: 'must have a "layers" object with at least one layer' }
  }
  const layers = Object.create(null) // a layer named "__proto__" or "constructor" is just a name
  // Lower-cased file path -> path, and lower-cased folder -> { spelling, path }:
  // two spellings of one file or folder are one entry on a disk that ignores
  // letter case and two on one that does not, so a kit may not hold both.
  const filesSeen = new Map()
  const foldersSeen = new Map()
  for (const [name, layer] of Object.entries(layersRaw)) {
    if (!LAYER_NAME_RE.test(name)) {
      return {
        why: `has the layer name ${asciiJson(name)}; refused: a layer name must be lower-case ASCII letters, digits and "-", starting with a letter`,
      }
    }
    const files = layer && typeof layer === 'object' ? layer.files : undefined
    if (!Array.isArray(files)) return { why: `layer ${JSON.stringify(name)} must have a "files" list` }
    for (const p of files) {
      if (!isSafeRelPath(p)) {
        return {
          why: `lists the unsafe path ${JSON.stringify(p)} in layer ${JSON.stringify(name)} (a path must be relative and must not contain "..")`,
        }
      }
      if (!isPortableRelPath(p)) {
        return { why: `lists the path ${asciiJson(p)} in layer ${JSON.stringify(name)}; refused: ${PATH_PART_RULE}` }
      }
      const reserved = reservedPathReason(p)
      if (reserved) return { why: `lists ${JSON.stringify(p)} in layer ${JSON.stringify(name)}, which ${reserved}` }
      const same = filesSeen.get(p.toLowerCase())
      if (same !== undefined) {
        return { why: same === p ? `lists "${p}" more than once` : `lists "${p}" and "${same}", which differ only by letter case` }
      }
      const asFolder = foldersSeen.get(p.toLowerCase())
      if (asFolder !== undefined) return { why: `lists "${p}" and "${asFolder.path}"; one would be a file inside the other` }
      const parts = p.split('/')
      for (let i = 1; i < parts.length; i++) {
        const folder = parts.slice(0, i).join('/')
        const asFile = filesSeen.get(folder.toLowerCase())
        if (asFile !== undefined) return { why: `lists "${p}" and "${asFile}"; one would be a file inside the other` }
        const seen = foldersSeen.get(folder.toLowerCase())
        if (seen !== undefined && seen.spelling !== folder) {
          return {
            why: `lists "${p}" and "${seen.path}", whose folders "${folder}" and "${seen.spelling}" differ only by letter case`,
          }
        }
        if (seen === undefined) foldersSeen.set(folder.toLowerCase(), { spelling: folder, path: p })
      }
      filesSeen.set(p.toLowerCase(), p)
    }
    layers[name] = [...files]
  }
  const retiredRaw = raw.retired === undefined ? [] : raw.retired
  if (!Array.isArray(retiredRaw)) return { why: '"retired" must be a list of paths' }
  const shipped = new Set(Object.values(layers).flat())
  const retired = []
  for (const p of retiredRaw) {
    if (!isSafeRelPath(p)) {
      return { why: `lists the unsafe retired path ${JSON.stringify(p)} (a path must be relative and must not contain "..")` }
    }
    if (!isPortableRelPath(p)) return { why: `lists the retired path ${asciiJson(p)}; refused: ${PATH_PART_RULE}` }
    const reserved = reservedPathReason(p)
    if (reserved) return { why: `retires ${JSON.stringify(p)}, which ${reserved}` }
    if (shipped.has(p)) return { why: `retires "${p}", which a layer still ships` }
    if (!retired.includes(p)) retired.push(p)
  }
  return { kit: { kitVersion: raw.kitVersion, layers, retired } }
}

/**
 * A listed kit file must be a regular file reached without a symbolic link: the
 * layer folder, every folder below it and the file are checked with lstat, so a
 * link cannot pull bytes from outside the kit into a repo. Returns null, or the
 * reason, worded to follow "<layer>/<path> ".
 */
export function kitFileProblem(kitDir, layer, path) {
  if (kitSourcePath(kitDir, layer, path) === null) {
    return `is listed in kit.json but ${layer}/${path} is not inside the kit folder ${kitDir}`
  }
  let cur = kitDir
  const parts = [layer, ...path.split('/')]
  for (let i = 0; i < parts.length; i++) {
    cur = join(cur, parts[i])
    let st
    try {
      st = lstatSync(cur)
    } catch {
      return `is listed in kit.json but ${join(kitDir, layer, ...path.split('/'))} is missing`
    }
    const shown = parts.slice(0, i + 1).join('/')
    if (st.isSymbolicLink()) {
      return `is listed in kit.json but ${shown} in the kit folder is a symbolic link (a kit is read without following links)`
    }
    if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) {
      return `is listed in kit.json but ${shown} in the kit folder is not a ${i < parts.length - 1 ? 'folder' : 'file'}`
    }
  }
  return null
}

/** kit.json itself must be a regular file, not a symbolic link. Returns null or the reason. */
export function kitJsonProblem(kitJsonPath) {
  let st
  try {
    st = lstatSync(kitJsonPath)
  } catch {
    return 'missing'
  }
  if (st.isSymbolicLink()) return 'is a symbolic link (a kit is read without following links)'
  if (!st.isFile()) return 'is not a file'
  return null
}
