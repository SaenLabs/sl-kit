import { dirname, join, resolve } from 'node:path'
import { asciiJson, isPortableRelPath, isSafeRelPath } from './kit.mjs'
import { anythingAt, readSaenFile } from './paths.mjs'

// `.saen/process.json`, owned by the repo. Problems are returned as
// printable lines so that `saenlabs-kit check` and the dependency-free
// `.saen/process-kit-check.mjs` say the same words.

export const PROCESS_JSON = '.saen/process.json'

// The required keys, in the order the problems are printed.
export const REQUIRED_KEYS = [
  'schemaVersion',
  'layers',
  'integrationBranch',
  'worktreeRoot',
  'commands.verifyCommit',
  'commands.verifyPr',
  'productRules',
]

export function getKey(data, key) {
  let cur = data
  for (const part of key.split('.')) {
    if (cur && typeof cur === 'object' && !Array.isArray(cur) && Object.prototype.hasOwnProperty.call(cur, part)) {
      cur = cur[part]
    } else {
      return undefined
    }
  }
  return cur
}

/** The repo is the first folder, from `start` upwards, that holds `.saen/process.json`; `start` when none does. */
export function findRepoRoot(start) {
  let dir = resolve(start)
  for (;;) {
    // a link at the settings path counts as found, so that it is refused here rather than skipped for a folder above
    if (anythingAt(join(dir, '.saen', 'process.json'))) return dir
    const up = dirname(dir)
    if (up === dir) return resolve(start)
    dir = up
  }
}

const problem = (kind, subject, line) => ({ kind, subject, line })

export function loadProcessConfig(root) {
  const empty = (problems) => ({ problems, data: null, layers: null, exclude: [] })
  const read = readSaenFile(root, 'process.json')
  if (read.state === 'absent') {
    return empty([problem('file', PROCESS_JSON, `missing: ${PROCESS_JSON}`)])
  }
  if (read.state === 'refused') {
    return empty([problem('file', PROCESS_JSON, `invalid: ${PROCESS_JSON} (${read.reason})`)])
  }
  let data
  try {
    if (read.state !== 'ok') throw new Error('unreadable')
    data = JSON.parse(read.text)
  } catch {
    return empty([problem('file', PROCESS_JSON, `invalid JSON: ${PROCESS_JSON}`)])
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return empty([problem('file', PROCESS_JSON, `invalid: ${PROCESS_JSON} (must be a JSON object)`)])
  }

  const problems = []
  let layers = null
  for (const key of REQUIRED_KEYS) {
    const v = getKey(data, key)
    if (v === undefined || v === null || v === '') {
      problems.push(problem('key', key, `missing key: ${key} in ${PROCESS_JSON}`))
      continue
    }
    if (key === 'schemaVersion') {
      if (v !== 1) {
        problems.push(problem('key', key, `invalid key: ${key} in ${PROCESS_JSON} (must be 1, found ${JSON.stringify(v)})`))
      }
    } else if (key === 'layers') {
      if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string' && x !== '')) {
        layers = v
      } else {
        problems.push(problem('key', key, `invalid key: ${key} in ${PROCESS_JSON} (must be a non-empty list of layer names)`))
      }
    } else if (typeof v !== 'string') {
      problems.push(problem('key', key, `invalid key: ${key} in ${PROCESS_JSON} (must be a string)`))
    }
  }

  const exclude = []
  const rawExclude = data.exclude
  if (rawExclude !== undefined) {
    if (!Array.isArray(rawExclude)) {
      problems.push(problem('key', 'exclude', `invalid key: exclude in ${PROCESS_JSON} (must be a list)`))
    } else {
      rawExclude.forEach((entry, i) => {
        const e = (entry && typeof entry === 'object' ? entry : {})
        const path = e.path
        const reason = e.reason
        if (!isSafeRelPath(path)) {
          problems.push(problem('exclude', `#${i}`, `invalid exclude entry: #${i} (path is required and must be a relative path)`))
        } else if (!isPortableRelPath(path)) {
          // a letter outside ASCII has two Unicode spellings that a Mac disk treats as one
          // file, so an entry could keep the repo's file there and still miss the kit path
          problems.push(
            problem(
              'exclude',
              path,
              `invalid exclude entry: ${asciiJson(path)} (a path part may hold only the ASCII characters A-Z a-z 0-9 . _ @ + -)`,
            ),
          )
        } else if (typeof reason !== 'string' || reason.trim() === '') {
          problems.push(problem('exclude', path, `invalid exclude entry: ${path} (reason is required)`))
        } else {
          exclude.push({ path, reason })
        }
      })
    }
  }
  return { problems, data: data, layers, exclude }
}

/**
 * The problems of `.saen/process.json` that stop a sync before anything is
 * planned: the file itself, the layers, the exclude list and its entries, and a
 * schemaVersion it does not understand. `check` is what enforces the rest of the settings rules.
 * `saenlabs-kit sync` stops on these: an invalid exclude entry is dropped from
 * `exclude`, so planning without it would overwrite the file it meant to keep.
 */
export function syncBlockers(config) {
  return config.problems.filter(
    (p) =>
      p.kind === 'file' ||
      p.kind === 'exclude' ||
      (p.kind === 'key' && p.subject === 'layers') ||
      (p.kind === 'key' && p.subject === 'exclude') ||
      (p.kind === 'key' && p.subject === 'schemaVersion' && p.line.startsWith('invalid key:')),
  )
}
