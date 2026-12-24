#!/usr/bin/env node
// fail-before-pairs.mjs: the moved and split facts of fail-before-moves.mjs (which re-exports them): a test the epic
// only moved or split from a test on the base needs no proof, and only such a test.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins only. It starts only git, through the `git(...args)` function its caller gives
// ({ status, stdout }), from a list of arguments. Importing it runs nothing; it has no command line.
//
// For the test files added or changed (A, M) and deleted (D) in base..head (testsBetween), pairsOf judges:
//   MOVED (4)  a file added in place of a deleted test with the same text, or with only import-specifier lines
//              different (the same number of lines; each other line is an import whose text is the same once its
//              module name is left out). Every import line, the same text or not, must name the same modules from
//              the new folder as from the old one (IMPORTS below).
//   SPLIT (5)  the old file O is a test on the base that the epic deleted or changed. Its body lines are its lines
//              with blank lines, comments, imports, plain wrappers (a describe/suite/context line of a title and a
//              callback of no parameters that opens a block, a Python `class Test...:`; one with a modifier such as
//              .skip or with options is a body line) and lines of only closing marks left out, trimmed. Its names are
//              the titles of its it/test/describe/suite/context calls and its Python `def test...` and `class Test...`
//              names. The parts are the added or changed test files other than O that hold a name of O (a test changed
//              in place is a changed file, never a part of itself). When every body line of O is found in the parts
//              (counted as a multiset, no count or setting beyond that), a part all of whose names and body lines are
//              O's, and each of whose imported modules is one O imports (IMPORTS), is pure: it needs no proof. A part
//              with a name, a line or a module beyond them is a changed file under the normal rule (it runs;
//              stricter-tests.mjs counts it as changed).
// IMPORTS. A module is a quoted string of an import line, or a Python module. A relative one (./, ../, a Python name
// with leading dots) is a path from the importing file's folder; any other is a name. Two modules are the same when
// they give the same path or name; or, both paths, when the old one (with the usual JavaScript endings and index
// files, or Python's .py and __init__.py) is a file at base and the new one a file at head, and that is the same
// file, or the same blob and mode that the epic moved (the old path is gone at head; a copy is not a move).
//
// Exports: ENDINGS, entryAt, importOnly, bodyOf, covers, testsBetween, pairsOf.
import { posix } from 'node:path'

const REGULAR = /^1006[0-7]{2}$/
export const ENDINGS = ['.mjs', '.js', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx', '.json']
const short = (sha) => String(sha).slice(0, 12)
const QUOTED = /(['"`])(?:\\.|(?!\1)[^\\])*\1/g
const IMPORT = /^(?:import\b|export\b[^=]*\bfrom\s*['"]|\}\s*from\s*['"]|(?:const|let|var)\s[^=]*=\s*(?:await\s+)?(?:require|import)\s*\(\s*['"]|from\s+\S+\s+import\b)/
const IMPORT_OPEN = /^(?:import|export)\s+(?:type\s+)?\{[^}]*$|^from\s+\S+\s+import\s*\($/
const COMMENT = /^(?:\/\/|\/\*|\*|#)/
const CLOSER = /^[\s})\];,]*$/
// a plain wrapper: a title and a callback of no parameters; one with a modifier (.skip, .only, ...) or options is a body line
const WRAPPER = /^(?:(?:describe|suite|context)\s*\(\s*(['"`])(?:\\.|(?!\1)[^\\])*\1\s*,\s*(?:(?:async\s*)?\(\s*\)\s*=>|(?:async\s+)?function\s*\w*\s*\(\s*\))\s*\{|class\s+Test\w*.*:)$/
const TITLE = /\b(?:it|test|describe|suite|context)(?:\.\w+)*\s*\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/g
const PY_NAME = /^(?:async\s+)?def\s+(test\w*)|^class\s+(Test\w*)/

/** An import line with its module name left out (QUOTED, or a Python module). */
const masked = (line) => {
  const text = line.trim()
  if (/['"`]/.test(text)) return text.replace(QUOTED, '""')
  return text.replace(/^from\s+\S+/, 'from _').replace(/^import\s+\S+/, 'import _')
}
/** True when `a` and `b` are the same text, or differ only in import-specifier lines; each pair of import lines must
 * also be `same(old line, new line)` (pairsOf: they name the same modules). */
export function importOnly(a, b, same = () => true) {
  const [x, y] = [a.split('\n'), b.split('\n')]
  return x.length === y.length && x.every((line, n) => (IMPORT.test(line.trim()) && IMPORT.test(y[n].trim())
    ? masked(line) === masked(y[n]) && same(line, y[n]) : line === y[n]))
}
/** The modules an import line names, [{ spec, python }]: its quoted strings, or a Python module. */
function specsOf(line) {
  const text = line.trim()
  if (/['"`]/.test(text)) return (text.match(QUOTED) ?? []).map((one) => ({ spec: one.slice(1, -1), python: false }))
  const module = /^from\s+(\S+)\s+import\b/.exec(text) ?? (IMPORT_OPEN.test(text) ? null : /^import\s+(\S+)/.exec(text))
  return module ? [{ spec: module[1], python: true }] : []
}
/** Where a module imported by `file` points: { place, paths } (the files it may be), or { place } for a name. */
function placeOf({ spec, python }, file) {
  const dots = python ? /^\.*/.exec(spec)[0].length : 0
  if (python ? dots === 0 : !/^\.\.?\//.test(spec)) return { place: spec }
  const tail = python ? ['../'.repeat(dots - 1), ...spec.slice(dots).split('.')] : [spec]
  const place = posix.normalize(posix.join(posix.dirname(file), ...tail)).replace(/\/$/, '')
  return { place, paths: python ? [`${place}.py`, `${place}/__init__.py`] : [place, ...ENDINGS.map((end) =>
    `${place}${end}`), ...ENDINGS.map((end) => `${place}/index${end}`)] }
}
/** The modules of a file's import lines. */
const importsOf = (text) => text.split('\n').filter((line) => IMPORT.test(line.trim())).flatMap(specsOf)
/** { lines, names } of a test file's text: its body lines (trimmed) and its test names. See SPLIT at the top. */
export function bodyOf(text) {
  const [lines, names] = [[], new Set()]
  let open = null
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (open !== null) {
      if (open.test(line)) open = null
      continue
    }
    if (line === '' || COMMENT.test(line) || CLOSER.test(line)) continue
    if (IMPORT_OPEN.test(line)) open = line.startsWith('from') ? /\)/ : /\bfrom\s*['"]/
    if (open !== null || IMPORT.test(line)) continue
    for (const match of line.matchAll(TITLE)) names.add(match[2])
    const py = PY_NAME.exec(line)
    if (py) names.add(py[1] ?? py[2])
    if (!WRAPPER.test(line)) lines.push(line)
  }
  return { lines, names }
}
/** True when every line of `old` (a multiset) is found in the parts' lines. */
export function covers(old, parts) {
  const count = new Map()
  for (const line of parts.flat()) count.set(line, (count.get(line) ?? 0) + 1)
  return old.every((line) => {
    const left = count.get(line) ?? 0
    return left > 0 && count.set(line, left - 1)
  })
}
/** { mode, oid } of exactly `path` in `commit`, or null. */
export function entryAt(git, commit, path) {
  const r = git('--literal-pathspecs', 'ls-tree', '-z', '--full-tree', commit, '--', path)
  const match = r.status === 0 ? /^(\d{6}) blob ([0-9a-f]{40,64})\t([^\0]*)\0$/.exec(r.stdout) : null
  return match && match[3] === path ? { mode: match[1], oid: match[2] } : null
}
/** { paths: test files added or changed, gone: test files deleted } in base..head; throws when git cannot say. */
export function testsBetween(git, base, head, isTest) {
  const list = (filter) => {
    const r = git('diff', '--name-only', '--no-renames', `--diff-filter=${filter}`, '-z', base, head, '--')
    if (r.status !== 0) throw new Error(`git cannot read the files changed since ${short(base)}`)
    return r.stdout.split('\0').filter((path) => path !== '' && isTest(path))
  }
  return { paths: list('AM'), gone: list('D') }
}
/** Map path -> { kind: 'moved' | 'split', from, pure } for the files of `paths`. See MOVED and SPLIT at the top. */
export function pairsOf({ git, base, head, paths, gone }) {
  const text = (commit, path) => {
    const entry = entryAt(git, commit, path)
    const blob = entry && REGULAR.test(entry.mode) ? git('cat-file', 'blob', entry.oid) : null
    return blob?.status === 0 ? blob.stdout : null
  }
  const found = (commit, places) => {
    for (const path of places) {
      const entry = entryAt(git, commit, path)
      if (entry !== null) return { path, ...entry }
    }
    return null
  }
  // the module `a` of the old file `from` (at base) is `b` of the new file `to` (at head): IMPORTS at the top
  const same = (a, from, b, to) => {
    const [x, y] = [placeOf(a, from), placeOf(b, to)]
    if (x.place === y.place) return true
    const [was, is] = x.paths && y.paths ? [found(base, x.paths), found(head, y.paths)] : [null, null]
    return was !== null && is !== null && (was.path === is.path || (was.oid === is.oid && was.mode === is.mode &&
      entryAt(git, head, was.path) === null))
  }
  const sameLine = (from, to) => (x, y) => {
    const [a, b] = [specsOf(x), specsOf(y)]
    return a.length === b.length && a.every((one, n) => same(one, from, b[n], to))
  }
  const onBase = new Set(paths.filter((path) => entryAt(git, base, path) !== null))
  const now = new Map(paths.map((path) => [path, text(head, path)]).filter(([, one]) => one !== null))
  const was = new Map([...gone, ...onBase].map((path) => [path, text(base, path)]).filter(([, one]) => one !== null))
  const [pairs, moved] = [new Map(), new Set()] // an old file moves to one place; a copy of it is a new file
  for (const [path, one] of now) {
    const from = onBase.has(path) ? undefined : gone.find((old) => !moved.has(old) && was.has(old) &&
      importOnly(was.get(old), one, sameLine(old, path)))
    if (from !== undefined) pairs.set(path, { kind: 'moved', from, pure: true }) && moved.add(from)
  }
  const bodies = new Map([...now].map(([path, one]) => [path, bodyOf(one)]))
  for (const [from, one] of [...was].filter(([old]) => !moved.has(old))) {
    const old = bodyOf(one)
    const parts = [...bodies].filter(([path, body]) => path !== from && pairs.get(path)?.kind !== 'moved' &&
      [...body.names].some((name) => old.names.has(name)))
    if (parts.length === 0 || !covers(old.lines, parts.map(([, body]) => body.lines))) continue
    const [lines, modules] = [new Set(old.lines), importsOf(one)]
    for (const [path, body] of parts) {
      const pure = [...body.names].every((name) => old.names.has(name)) && body.lines.every((line) => lines.has(line)) &&
        importsOf(now.get(path)).every((module) => modules.some((oldOne) => same(oldOne, from, module, path)))
      if (!pairs.has(path) || (pure && !pairs.get(path).pure)) pairs.set(path, { kind: 'split', from, pure })
    }
  }
  return pairs
}
