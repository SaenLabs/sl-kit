// tool-check.mjs: the Node and the Python a check uses, named before it starts, and the Python checked against what the
// repo asks (story 119.15).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and the
// kit's opt-in.mjs beside it. It starts only the Python it names, from a list of arguments (`--version`), for at most
// 5 s, and only when the repo asks for a Python. Importing it runs nothing; it has no command line.
//
// WHAT THE REPO ASKS. The first line of `.python-version` in the top folder: `3`, `3.12` or `3.12.1` asks for that
// version and any later patch of it (`3` any 3.x); any other text (`system`, `pypy3.10`) cannot be judged. Without the
// file, `requires-python` of `pyproject.toml`: comparators of >=, >, <, <=, == and ~= joined by commas; any other text
// cannot be judged. With neither, there is no Python check.
// THE PYTHON FOUND. tools.python of the default refs (opt-in.mjs readDefaultChecks) when set: a path, or a word looked
// up on PATH; else `python3` on PATH. Its version is what `<it> --version` prints.
//
// toolCheck(top, system) -> { notes } or { refuse }:
//   notes   always first: `tools: node <version> (<node's path>), python <version> (<path>)`, or `, python: not asked`;
//           then a note for a Python outside what the repo asks, one that cannot be found, or a text that cannot be
//           judged. The callers print them at once (owed.mjs nodeCheck)
//   refuse  one line, only when checks.worktreeReady is true and tools.python is set on the default refs, and the
//           Python found is outside the range (or does not answer)
//
// Exports: SYSTEM, toolCheck, pythonAsks, pythonFits.
import { spawnSync } from 'node:child_process'
import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { readDefaultChecks } from './opt-in.mjs'

const PROBE_MS = 5_000
const VERSION = /^(\d{1,4})(?:\.(\d{1,4}))?(?:\.(\d{1,4}))?$/
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g // eslint-disable-line no-control-regex
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const safe = (text) => String(text).replace(HIDDEN, '?').slice(0, 200)

export const SYSTEM = Object.freeze({
  node: () => ({ version: process.versions.node, path: process.execPath }),
  env: () => process.env,
  settings: (top) => attempt(() => readDefaultChecks(top), { error: 'the default refs cannot be read' }),
  read: (path) => attempt(() => readFileSync(path, 'utf8')),
  runnable: (path) => attempt(() => statSync(path).isFile() && (accessSync(path, constants.X_OK), true), false),
  version: (path) => {
    const ran = spawnSync(path, ['--version'], { encoding: 'utf8', timeout: PROBE_MS, shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    if (ran.error || ran.status !== 0) return null
    return /\bPython (\d+\.\d+(?:\.\d+)?)\b/.exec(`${ran.stdout ?? ''}${ran.stderr ?? ''}`)?.[1] ?? null
  },
})

const parts = (version) => version.split('.').map(Number)
/** -1, 0 or 1, the shorter padded with zeros. */
function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i] ?? 0, b[i] ?? 0]
    if (x !== y) return x < y ? -1 : 1
  }
  return 0
}

/** What the repo asks: { from, text, test } (test null: cannot be judged), or null when it asks nothing. */
export function pythonAsks(top, system = SYSTEM) {
  const pinned = system.read(join(top, '.python-version'))
  if (pinned !== null) {
    const text = pinned.split('\n')[0].trim()
    const m = VERSION.exec(text)
    const want = m ? parts(text) : null
    const kept = want?.slice(0, 2) // 3.12.1: 3.12 with patch 1 or later; 3.12 and 3: any patch (and minor)
    return { from: '.python-version', text, test: want && ((v) => compare(v.slice(0, kept.length), kept) === 0 && compare(v, want) >= 0) }
  }
  const toml = system.read(join(top, 'pyproject.toml'))
  const range = toml === null ? null : /^\s*requires-python\s*=\s*(["'])([^"'\n]*)\1/m.exec(toml)?.[2]
  if (range === null || range === undefined) return null
  return { from: 'pyproject.toml', text: range.trim(), test: rangeTest(range) }
}

/** A test of a requires-python range, or null when it cannot be judged. */
function rangeTest(range) {
  const tests = []
  for (const one of range.split(',')) {
    const m = /^\s*(>=|<=|==|~=|>|<)\s*(\d{1,4}(?:\.\d{1,4}){0,2})\s*$/.exec(one)
    if (!m) return null
    const [, op, text] = m
    const want = parts(text)
    if (op === '~=' && want.length < 2) return null
    tests.push((v) => {
      const c = compare(v, want)
      if (op === '>=') return c >= 0
      if (op === '>') return c > 0
      if (op === '<=') return c <= 0
      if (op === '<') return c < 0
      if (op === '==') return c === 0
      return c >= 0 && compare(v.slice(0, want.length - 1), want.slice(0, want.length - 1)) === 0 // ~=
    })
  }
  return tests.length === 0 ? null : (v) => tests.every((test) => test(v))
}

/** true, false, or null when the asked text cannot be judged. */
export const pythonFits = (version, asks) => (asks.test === null ? null : asks.test(parts(version)))

/** The Python found: { path, version } (version null: it did not answer), or { path: null } when none is found. */
function pythonFound(name, system) {
  const path = isAbsolute(name) ? name
    : (system.env().PATH ?? '').split(delimiter).filter((dir) => isAbsolute(dir)).map((dir) => join(dir, name)).find((p) => system.runnable(p)) ?? null
  return path === null ? { path: null } : { path, version: system.version(path) }
}

/** { notes } or { refuse }. See the top of this file. */
export function toolCheck(top, system = SYSTEM) {
  const node = system.node()
  const head = `tools: node ${node.version} (${safe(node.path)})`
  const asks = pythonAsks(top, system)
  if (asks === null) return { notes: [`${head}, python: not asked`] }
  const read = system.settings(top)
  const set = read.error ? undefined : read.tools?.python
  const strict = !read.error && read.checks?.worktreeReady === true && set !== undefined
  const found = pythonFound(set ?? 'python3', system)
  const shown = safe(asks.text)
  if (found.path === null || found.version === null) {
    const what = found.path === null ? `no ${safe(set ?? 'python3')} on PATH` : `${safe(found.path)} did not answer --version`
    if (strict) return { refuse: `${what}, and ${asks.from} asks for ${shown}: put a Python in that range first on PATH, or set tools.python, then run again. Nothing ran` }
    return { notes: [`${head}, python: not found (${what})`] }
  }
  const notes = [`${head}, python ${found.version} (${safe(found.path)})`]
  const fits = pythonFits(found.version, asks)
  if (fits === false && strict) {
    return { refuse: `this is Python ${found.version} (${safe(found.path)}), and ${asks.from} asks for ${shown}: put a Python in that range first on PATH, or set tools.python, then run again. Nothing ran` }
  }
  if (fits === false) notes.push(`this is Python ${found.version} (${safe(found.path)}), and ${asks.from} asks for ${shown}; the run goes on`)
  if (fits === null) notes.push(`${asks.from} holds ${shown}, which cannot be judged here; the run goes on with Python ${found.version}`)
  return { notes }
}
