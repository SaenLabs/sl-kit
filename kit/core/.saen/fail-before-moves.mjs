#!/usr/bin/env node
// fail-before-moves.mjs: fail-before.mjs's probe and the rules that keep its proof honest both ways: a test the epic
// only moved or split from a test on the base needs no proof, a backfilled test is proven by a mutation of the base,
// and a missing import is judged by what is missing, so nothing lets a test that never fails pass the gate.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's opt-in.mjs and run-ledger.mjs beside it (never check-records.mjs, which imports
// it: the test-file rule is passed in). It starts git, from a list of arguments, and the probe's command, no shell.
// Importing it runs nothing; it has no command line.
//
// THE PROBE: `node fail-before.mjs probe <path> [--head=<commit>] [--helper=<path>]... [--mutation <patch>]
// [--report=<file>] -- <command>`, run by the broker in the base worktree (fail-before.mjs THE RUN). Its exits, which
// the record keeps: 0 the command passed; 1 it ended with exit 1 and its output names the file; 4 MOVED; 5 SPLIT;
// 6 BACKFILL; 7 HELPER; 3 not proven (one line on stderr); 127 the command cannot start; a signal again; 2 usage.
// With --head (the epic's commit; fail-before.mjs always gives it) it first reads the test files added or changed
// (A, M) and deleted (D) in <the worktree's HEAD>..<head> (the test-file rule with the default branch's
// checks.testFiles) and, when the file there has the bytes it has at head, judges:
//   MOVED (4)  a file added in place of a deleted test with the same blob, or with only import-specifier lines
//              different (the same number of lines; each other line is an import whose text is the same once its
//              module name is left out). It needs no proof: the command is not run; the record says it by its exit.
//   SPLIT (5)  the old file O is a test on the base that the epic deleted or changed. Its body lines are its lines
//              with blank lines, comments, imports, plain wrappers (a describe/suite/context line of a title and a
//              callback of no parameters that opens a block, a Python `class Test...:`; one with a modifier such as
//              .skip or with options is a body line) and lines of only closing marks left out, trimmed. Its names are
//              the titles of its it/test/describe/suite/context calls and its Python `def test...` and `class Test...`
//              names. The parts are the added or changed test files other than O that hold a name of O (a test changed
//              in place is a changed file, never a part of itself). When every body line of O is found
//              in the parts (counted as a multiset, no count or setting beyond that), a part all of whose names and
//              body lines are O's needs no proof: the command is not run. A part with a name or a line beyond them
//              is a changed file under the normal rule (it runs; stricter-tests.mjs counts it as changed).
// MISSING IMPORTS. When the command ends with an exit other than 0 and its output (colour codes left out) has a
// missing-module line of a runner (MISSING below: node, vitest, jest, pytest), each missing module is judged by
// where it would be (a path relative to the importing file, else to the test; an absolute path in the worktree; a
// Python dotted name from the top or a folder above the test; with the usual JavaScript endings and index files):
//   a non-test file under a test folder (TEST_FOLDER) that HEAD adds: a helper. With --report the probe writes the
//              helpers (a JSON list) there and exits 7; fail-before.mjs brings them in from HEAD and runs the file
//              again (`--helper=<path>` each), and that run's record decides (the real result counts);
//   any other file HEAD adds (code the test needs): as before, exit 1 with the file named counts as failed;
//   a module at neither commit, one already on the base, or a package (a name that is not a path): not proven.
// Without --head a missing module cannot be judged: not proven.
// BACKFILL (`--mutation <patch>`, with --head): a test of code the base already has. The patch is a file in
// docs/epics/<folder>/ with the bytes HEAD's commit has; it touches only non-test files outside test folders (git
// apply --numstat), at most MAX_PATCH_LINES lines added and removed together, and applies to the base. The command
// must pass on the base as it is, then end with exit 1 naming the file with the patch applied (git apply; taken out
// again after), and that failure is not an import or syntax error (BROKEN lines that the first run did not print).
// Then exit 6. The patch is a word of the command, so the record's files hold its path and sha256.
// THE PR RULE (check-chain.mjs perFileLines, through provenBy): a PROBED record with exit 1 proves the file, and one
// with exit 6 when its files hold a file of the epic's folder (the patch); 7 and the rest never. Exits 4 and 5 are not
// taken on the record's word (a probe run by hand with a made-up --head): the rule judges MOVED and SPLIT again from
// git at the PR's base and head (prPairs), and the record proves the file only when that gives the same kind, pure.
// THE BASE WORKTREE (check-records.mjs, through broughtIn): a fail-before probe's --helper paths and its patch may be
// untracked there, each only when HEAD (--head) has it with the bytes in the worktree, the base does not, and a
// helper is a non-test file under a test folder and the patch a file of docs/epics/<folder>/.
//
// Exports: EXITS, MISSING, BROKEN, TEST_FOLDER, MAX_PATCH_LINES, importOnly, bodyOf, covers, pairsOf, testsBetween,
// missingIn, judgeMissing, patchProblem, prPairs, provenBy, claimedBy, broughtIn, helpersFrom, probeWords, probe.
import { lstatSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, posix, relative, resolve, sep } from 'node:path'
import { openRepo, readDefaultChecks } from './opt-in.mjs'
import { safeText } from './run-ledger.mjs'

const NAME = 'fail-before'
export const EXITS = Object.freeze({ moved: 4, split: 5, backfill: 6, helper: 7 })
const NOT_PROVEN = 3
/** A folder whose non-test files are test helpers. */
export const TEST_FOLDER = /(?:^|\/)(?:tests?|__tests__|specs?|__mocks__|testing)\//
export const MAX_PATCH_LINES = 20
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const EPIC_FILE = /^docs\/epics\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/./
const REGULAR = /^1006[0-7]{2}$/
// eslint-disable-next-line no-control-regex
const COLOUR = /\u001b\[[0-9;]*[A-Za-z]/g
const ENDINGS = ['.mjs', '.js', '.cjs', '.ts', '.mts', '.cts', '.tsx', '.jsx', '.json']
const MAX_FOUND = 50
const short = (sha) => String(sha).slice(0, 12)
const why = (error) => (error instanceof Error ? error.message : String(error))
const isRel = (path) => typeof path === 'string' && path !== '' && path.length <= 4096 && safeText(path) === path &&
  !isAbsolute(path) && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')

// ── the missing-module lines of each runner, and the broken-run lines ───────
/** [runner, pattern, (match) => { spec, from, python }]: the first that a line matches counts. */
export const MISSING = Object.freeze([
  ['node', /Cannot find (module|package) '([^']+)' imported from (.+?)\s*$/,
    (m) => ({ spec: m[1] === 'package' ? `package:${m[2]}` : m[2], from: m[3] })],
  ['jest', /Cannot find module '([^']+)' from '([^']+)'/, (m) => ({ spec: m[1], from: m[2] })],
  ['node', /Error: Cannot find module '([^']+)'/, (m) => ({ spec: m[1], from: null })],
  ['vitest', /Failed to load url (\S+) \(resolved id: [^)]*\)(?: in (\S+?)\.?(?=\s|$))?/,
    (m) => ({ spec: m[1], from: m[2] ?? null })],
  ['vitest', /Failed to resolve import "([^"]+)" from "([^"]+)"/, (m) => ({ spec: m[1], from: m[2] })],
  ['pytest', /ModuleNotFoundError: No module named '([^']+)'/, (m) => ({ spec: m[1], from: null, python: true })],
])
/** An import or syntax error: a mutation that only breaks loading or parsing proves nothing. */
export const BROKEN = Object.freeze([/SyntaxError\b/, /\bUnexpected token\b/, /Transform failed with \d+ error/,
  /\bParseError\b/, /\bIndentationError\b/, /\bTabError\b/, /ERR_INVALID_TYPESCRIPT_SYNTAX/,
  /does not provide an export named/, /\bImportError\b/, /\bModuleNotFoundError\b/, /ERR_MODULE_NOT_FOUND/,
  /Cannot find (?:module|package) '/, /Failed to (?:load url|resolve import)/])

/** The missing modules a line names (MISSING). */
export function missingIn(line) {
  for (const [runner, pattern, of] of MISSING) {
    const match = pattern.exec(line.replace(COLOUR, ''))
    if (match) return [{ runner, python: false, ...of(match) }]
  }
  return []
}

// ── moved and split ──────────────────────────────────────────────────────────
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
/** True when `a` and `b` are the same text, or differ only in import-specifier lines. */
export function importOnly(a, b) {
  if (a === b) return true
  const [x, y] = [a.split('\n'), b.split('\n')]
  return x.length === y.length && x.every((line, n) => line === y[n] ||
    (IMPORT.test(line.trim()) && IMPORT.test(y[n].trim()) && masked(line) === masked(y[n])))
}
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
/** git(...args) -> { status, stdout: text }, in `top`. */
const gitIn = (top, system) => (...args) => {
  const r = system.git(top, args)
  return { status: r.status, stdout: String(r.stdout ?? '') }
}
/** { mode, oid } of exactly `path` in `commit`, or null. */
function entryAt(git, commit, path) {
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
  const onBase = new Set(paths.filter((path) => entryAt(git, base, path) !== null))
  const now = new Map(paths.map((path) => [path, text(head, path)]).filter(([, one]) => one !== null))
  const was = new Map([...gone, ...onBase].map((path) => [path, text(base, path)]).filter(([, one]) => one !== null))
  const [pairs, moved] = [new Map(), new Set()] // an old file moves to one place; a copy of it is a new file
  for (const [path, one] of now) {
    const from = onBase.has(path) ? undefined : gone.find((old) => !moved.has(old) && was.has(old) &&
      importOnly(was.get(old), one))
    if (from !== undefined) pairs.set(path, { kind: 'moved', from, pure: true }) && moved.add(from)
  }
  const bodies = new Map([...now].map(([path, one]) => [path, bodyOf(one)]))
  for (const [from, one] of [...was].filter(([old]) => !moved.has(old))) {
    const old = bodyOf(one)
    const parts = [...bodies].filter(([path, body]) => path !== from && pairs.get(path)?.kind !== 'moved' &&
      [...body.names].some((name) => old.names.has(name)))
    if (parts.length === 0 || !covers(old.lines, parts.map(([, body]) => body.lines))) continue
    const lines = new Set(old.lines)
    for (const [path, body] of parts) {
      const pure = [...body.names].every((name) => old.names.has(name)) && body.lines.every((line) => lines.has(line))
      if (!pairs.has(path) || (pure && !pairs.get(path).pure)) pairs.set(path, { kind: 'split', from, pure })
    }
  }
  return pairs
}

// ── what is missing ──────────────────────────────────────────────────────────
/** The repo paths a missing module may be, [] when it is outside the top folder, or null for a package. */
function placesOf(found, top, test) {
  if (found.python) {
    const rel = found.spec.split('.').join('/')
    const roots = ['', ...dirname(test).split('/').map((_, n, all) => `${all.slice(0, n + 1).join('/')}/`)]
      .filter((root) => root !== './')
    return roots.flatMap((root) => [`${root}${rel}.py`, `${root}${rel}/__init__.py`])
  }
  if (found.spec.startsWith('package:')) return null
  const plain = (text) => decodeURIComponent(text.replace(/^file:\/\//, '')).replace(/[?#].*$/, '')
  const inTop = (abs) => relative(top, abs).split(sep).join('/')
  const spec = plain(found.spec)
  let rel
  if (isAbsolute(spec)) rel = inTop(spec)
  else if (/^\.\.?\//.test(spec)) {
    const from = found.from === null ? test : plain(found.from)
    rel = posix.normalize(posix.join(posix.dirname(isAbsolute(from) ? inTop(from) : from), spec))
  } else return null
  if (!isRel(rel)) return []
  return [rel, ...ENDINGS.map((end) => `${rel}${end}`), ...ENDINGS.map((end) => `${rel}/index${end}`)]
}
/** { helpers, why }: the helpers HEAD adds that the run missed, and why the rest are no proof. */
export function judgeMissing(found, { git, top, base, head, isTest }, test) {
  const [helpers, said] = [new Set(), []]
  for (const one of found) {
    const places = placesOf(one, top, test)
    const shown = safeText((one.python ? null : places?.[0]) ?? one.spec.replace(/^package:/, '')).slice(0, 200)
    if (places === null) said.push(`${shown} is a package or a name the kit cannot place`)
    else if (places.some((place) => entryAt(git, base, place) !== null)) said.push(`${shown} is on the base`)
    else {
      const added = places.find((place) => entryAt(git, head, place) !== null)
      if (added === undefined) said.push(`${shown} is at neither commit`)
      else if (TEST_FOLDER.test(added) && !isTest(added)) helpers.add(added)
    }
  }
  return { helpers: [...helpers], why: said }
}

// ── the mutation ─────────────────────────────────────────────────────────────
/** null, or why the patch `path` (relative to `top`) cannot prove a backfill. */
export function patchProblem({ git, top, base, head, isTest }, path) {
  if (!isRel(path) || !EPIC_FILE.test(path)) return 'it must be a file of docs/epics/<folder>/'
  const entry = entryAt(git, head, path)
  if (entry === null || !REGULAR.test(entry.mode)) return `it is not a committed file at ${short(head)}`
  if (!sameBytes(git, top, path, entry.oid)) return `its bytes are not those of ${short(head)}`
  const stat = git('apply', '--numstat', '-z', '--', path)
  if (stat.status !== 0) return 'git cannot read it as a patch'
  const touched = new Set()
  let lines = 0
  for (const field of stat.stdout.split('\0').filter(Boolean)) {
    const row = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(field)
    if (row && (row[1] === '-' || row[2] === '-')) return 'it changes a binary file'
    if (row) lines += Number(row[1]) + Number(row[2])
    if (!row || row[3] !== '') touched.add(row ? row[3] : field)
  }
  const text = readFileSync(resolve(top, path), 'utf8').split('\n')
  for (const [n, line] of text.entries()) {
    const head2 = /^diff --git a\/(\S+) b\/(\S+)$/.exec(line)
    if (head2) touched.add(head2[1]).add(head2[2])
    const named = /^(?:rename|copy) (?:from|to) (.+)$/.exec(line)
    if (named) touched.add(named[1])
    if (/^--- /.test(line) && /^\+\+\+ /.test(text[n + 1] ?? '')) {
      for (const side of [line, text[n + 1]]) {
        const file = side.slice(4).replace(/\t.*$/, '')
        if (file !== '/dev/null') touched.add(file.replace(/^[ab]\//, ''))
      }
    }
  }
  if (touched.size === 0 || lines === 0) return 'it changes no line'
  const test = [...touched].find((file) => isTest(file) || TEST_FOLDER.test(file) || EPIC_FILE.test(file))
  if (test !== undefined) return `it touches ${safeText(test).slice(0, 200)}: only non-test files may be mutated`
  if (lines > MAX_PATCH_LINES) return `it changes ${lines} lines (added and removed); at most ${MAX_PATCH_LINES}`
  if (git('apply', '--check', '--', path).status !== 0) return `it does not apply to the base ${short(base)}`
  return null
}

// ── the PR rule, the base worktree, the run ──────────────────────────────────
/** pairsOf for the PR's base..head (prPairs): the move and split facts the PR rule re-checks from git; throws when
 * git cannot say. git(...args) -> { status, stdout }. */
export function prPairs({ git, base, head, isTest }) {
  const text = (...args) => { const r = git(...args); return { status: r.status, stdout: String(r.stdout ?? '') } }
  return pairsOf({ git: text, base, head, ...testsBetween(text, base, head, isTest) })
}
/** True when a PROBED record's exit proves its file (THE PR RULE at the top); the caller checks what and signal. An exit
 * 4 or 5 holds only when `pair` (prPairs's for the file) is a pure move or a pure split part: never on its word. */
export function provenBy(record, epic, pair) {
  if (record.exit !== EXITS.moved && record.exit !== EXITS.split) return claimedBy(record, epic)
  return pair?.pure === true && pair.kind === (record.exit === EXITS.moved ? 'moved' : 'split')
}
/** What a PROBED record claims by its own exit (1, 4, 5, or 6 with the epic's patch): for fail-before.mjs's own run,
 * which wrote it; the PR rule takes provenBy. */
export function claimedBy(record, epic) {
  if ([1, EXITS.moved, EXITS.split].includes(record.exit)) return true
  return record.exit === EXITS.backfill && Array.isArray(record.files) &&
    record.files.some((file) => String(file.path).startsWith(`docs/epics/${epic}/`))
}
/** True when the file `path` in `top` is a regular file with the blob `oid`. */
function sameBytes(git, top, path, oid) {
  if (!lstatSync(resolve(top, path), { throwIfNoEntry: false })?.isFile()) return false
  const hashed = git('hash-object', '--no-filters', '--', path)
  return hashed.status === 0 && hashed.stdout.trim() === oid
}
/** The probe's options before `--`, or null when they are badly shaped. */
function optionsOf(words) {
  const opts = { head: null, helpers: [], mutation: null, report: null }
  for (let at = 0; at < words.length; at++) {
    const [word, value] = [words[at], words[at].replace(/^--[a-z]+=/, '')]
    if (word.startsWith('--head=') && opts.head === null && COMMIT.test(value)) opts.head = value
    else if (word.startsWith('--helper=') && isRel(value)) opts.helpers.push(value)
    else if (word === '--mutation' && opts.mutation === null && /^[^-]/.test(words[at + 1] ?? '')) {
      opts.mutation = words[++at]
    } else if (word.startsWith('--report=') && opts.report === null && isAbsolute(value)) opts.report = value
    else return null
  }
  return opts
}
/** The probe's facts with --head: { top, git, base, head, isTest }, or null when git cannot give them. */
function contextOf(head, system, isTestFile) {
  const opened = openRepo(system.cwd())
  if (!opened.ok) return null
  const git = gitIn(opened.top, system)
  const base = git('rev-parse', '--verify', 'HEAD^{commit}').stdout.trim()
  if (!COMMIT.test(base) || git('cat-file', '-e', `${head}^{commit}`).status !== 0) return null
  const patterns = readDefaultChecks(opened.top, git).checks?.testFiles ?? []
  return { top: opened.top, git, base, head, isTest: (path) => isTestFile(path, patterns) }
}
/** The paths a fail-before probe may leave untracked in its base worktree: its helpers and its patch, when real (THE
 * BASE WORKTREE at the top). [] for any other command, and when git cannot say. */
export function broughtIn(command, top, isTest, system) {
  const [, script, word, , ...rest] = Array.isArray(command) ? command : []
  if (word !== 'probe' || basename(String(script)) !== 'fail-before.mjs' || !rest.includes('--')) return []
  const opts = optionsOf(rest.slice(0, rest.indexOf('--')))
  if (opts === null || opts.head === null) return []
  const git = gitIn(top, system)
  const fits = (path, rule) => {
    const entry = isRel(path) && rule(path) ? entryAt(git, opts.head, path) : null
    return entry !== null && REGULAR.test(entry.mode) && entryAt(git, 'HEAD', path) === null &&
      sameBytes(git, top, path, entry.oid)
  }
  try {
    return [...opts.helpers.filter((path) => fits(path, (one) => TEST_FOLDER.test(one) && !isTest(one))),
      ...(opts.mutation !== null && fits(opts.mutation, (one) => EPIC_FILE.test(one)) ? [opts.mutation] : [])]
  } catch {
    return []
  }
}
/** fail-before.mjs: the helpers a probe reported (its --report file, removed), as { path, mode, oid, bytes, helper }
 * from HEAD, each a non-test file under a test folder that the base does not have; [] when none. */
export function helpersFrom(report, { top, base, head, isTest }, system) {
  let listed = []
  try {
    listed = JSON.parse(readFileSync(report, 'utf8'))
  } catch {
    return []
  } finally {
    rmSync(report, { force: true })
  }
  const git = gitIn(top, system)
  return (Array.isArray(listed) ? listed : []).slice(0, MAX_FOUND).flatMap((path) => {
    const entry = isRel(path) && TEST_FOLDER.test(path) && !isTest(path) ? entryAt(git, head, path) : null
    if (entry === null || !REGULAR.test(entry.mode) || entryAt(git, base, path) !== null) return []
    const blob = system.git(top, ['cat-file', 'blob', entry.oid], true)
    return blob.status === 0 ? [{ path, ...entry, bytes: blob.stdout, helper: true }] : []
  })
}
/** The probe's words between its path and `--`, for the files brought in (fail-before.mjs). */
export const probeWords = ({ head, brought, report }) => [`--head=${head}`,
  ...brought.filter((one) => one.helper).map((one) => `--helper=${one.path}`),
  ...brought.filter((one) => one.mutation).flatMap((one) => ['--mutation', one.path]), `--report=${report}`]

/** What a run printed: whether it named the file, its missing modules and its BROKEN lines. */
function watcher(path) {
  const names = [...new Set([path, basename(path)])]
  const longest = Math.max(...names.map((one) => one.length))
  const [tails, lines, missing, broken] = [new Map(), new Map(), [], new Set()]
  let named = false
  const line = (text) => {
    if (missing.length < MAX_FOUND) missing.push(...missingIn(text))
    BROKEN.filter((pattern) => pattern.test(text.replace(COLOUR, ''))).forEach((pattern) => broken.add(pattern.source))
  }
  const look = (text, from) => {
    const seen = `${tails.get(from) ?? ''}${text}`
    if (names.some((one) => seen.replace(COLOUR, '').includes(one))) named = true
    tails.set(from, seen.slice(-(longest + 64)))
    const whole = `${lines.get(from) ?? ''}${text}`.split('\n')
    lines.set(from, whole.pop().slice(-65536))
    whole.forEach(line)
  }
  const end = () => [...lines.values()].forEach(line)
  return { look, end, named: () => named, missing, broken }
}
/** `probe <path> [options] -- <command>`: the proof's exit code (THE PROBE at the top). isTestFile(path, patterns):
 * check-records.mjs's rule. system: fail-before.mjs's (cwd, err, pipe, kill, git). */
export async function probe(args, system, isTestFile) {
  const [, path, ...rest] = args
  const opts = rest.includes('--') ? optionsOf(rest.slice(0, rest.indexOf('--'))) : null
  const command = rest.slice(rest.indexOf('--') + 1)
  if (typeof path !== 'string' || path === '' || opts === null || command.length === 0) {
    return system.err(`${NAME}: probe: usage: probe <path> [--head=<commit>] [--helper=<path>]... [--mutation ` +
      '<patch>] [--report=<file>] -- <command>\n'), 2
  }
  const said = (text, code = NOT_PROVEN) => (system.err(`${NAME}: probe: ${safeText(path)}: ${text}\n`), code)
  const unproven = (text) => said(`not proven: ${text}`)
  const ctx = opts.head === null ? null : contextOf(opts.head, system, isTestFile)
  if (opts.head !== null && ctx === null) return unproven(`git cannot read the base or ${short(opts.head)}`)
  const rel = ctx === null ? null : relative(ctx.top, resolve(system.cwd(), path)).split(sep).join('/')
  if (ctx !== null && isRel(rel)) {
    const pair = pairsOf({ ...ctx, ...testsBetween(ctx.git, ctx.base, ctx.head, ctx.isTest) }).get(rel)
    const entry = pair?.pure ? entryAt(ctx.git, ctx.head, rel) : null
    if (entry !== null && sameBytes(ctx.git, ctx.top, rel, entry.oid)) {
      return pair.kind === 'moved' ? said(`moved from ${safeText(pair.from)}: no proof needed`, EXITS.moved)
        : said(`a part of ${safeText(pair.from)}'s split, with only its lines: no proof needed`, EXITS.split)
    }
  }
  const run = async () => {
    const seen = watcher(path)
    const ran = await system.pipe(command[0], command.slice(1), seen.look)
    seen.end()
    const cannot = () => system.err(`${NAME}: probe: the command cannot start: ${safeText(ran.error)}\n`)
    const stop = ran.error !== null ? (cannot(), 127) : ran.signal === null ? null : (system.kill(ran.signal), 129)
    return { ...ran, seen, stop }
  }
  if (opts.mutation !== null) {
    if (ctx === null) return unproven('--mutation needs --head')
    const patch = relative(ctx.top, resolve(system.cwd(), opts.mutation)).split(sep).join('/')
    const problem = attemptText(() => patchProblem(ctx, patch))
    if (problem !== null) return unproven(`the mutation ${safeText(patch)}: ${problem}`)
    const first = await run()
    if (first.stop !== null) return first.stop
    if (first.code !== 0) return unproven(`a backfill must pass on the base as it is; it ended with exit ${first.code}`)
    if (ctx.git('apply', '--whitespace=nowarn', '--', patch).status !== 0) return unproven('the mutation did not apply')
    let second
    try {
      second = await run()
    } finally {
      if (ctx.git('apply', '-R', '--whitespace=nowarn', '--', patch).status !== 0) said('the mutation stayed in')
    }
    if (second.stop !== null) return second.stop
    const broke = [...second.seen.broken].filter((one) => !first.seen.broken.has(one))
    if (broke.length > 0) return unproven(`with the mutation it fails by an import or syntax error (${broke[0]})`)
    if (second.code === 1 && second.seen.named()) {
      return said(`backfill: passes on the base and fails with ${safeText(patch)}`, EXITS.backfill)
    }
    const named = second.code === 1 ? ' and its output does not name the file' : ''
    return unproven(`with the mutation it ended with exit ${second.code}${named}; only exit 1 counts`)
  }
  const ran = await run()
  if (ran.stop !== null) return ran.stop
  if (ran.code !== 0 && ran.seen.missing.length > 0) {
    if (ctx === null) return unproven('a missing module cannot be judged without --head')
    const judged = judgeMissing(ran.seen.missing, ctx, isRel(rel) ? rel : path)
    if (judged.helpers.length > 0 && opts.report !== null) {
      writeFileSync(opts.report, JSON.stringify(judged.helpers), { flag: 'wx', mode: 0o600 })
      return said(`missing helpers the epic adds (${judged.helpers.map(safeText).join(', ')}): run again with them`,
        EXITS.helper)
    }
    if (judged.helpers.length > 0) return unproven('a helper the epic adds is missing; fail-before.mjs brings it in')
    if (judged.why.length > 0) return unproven(`a missing module: ${judged.why.join('; ')}`)
  }
  if (ran.code === 0) return 0
  if (ran.code === 1 && ran.seen.named()) return 1
  const text = ran.code === 1 ? 'its output does not name the file' : 'only exit 1 counts'
  return unproven(`the command ended with exit ${ran.code}; ${text}`)
}
const attemptText = (fn) => {
  try {
    return fn()
  } catch (error) {
    return safeText(why(error)).slice(0, 300)
  }
}
