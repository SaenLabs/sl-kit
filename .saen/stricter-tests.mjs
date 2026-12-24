#!/usr/bin/env node
// stricter-tests.mjs: reads an epic's list of tests that were only made stricter. Such a test passes on the base and is
// still right; it is named once, with a reason, and the owner answers for it in the PR report.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git, from a list of arguments and never
// through a shell. Importing it runs nothing; it has no command line.
//
// THE FILE. docs/epics/<epic>/stricter-tests.json, as committed; the work tree's copy is never read:
//   { "v": 1, "tests": [{ "path": "tests/a.test.mjs", "story": "12.1", "reason": "one more case of the same rule" }] }
// Exactly these keys. path: a path in the repo, each once. story: a story of this epic. reason: one line of at most 500
// characters. A link, a file over 256 KiB or any entry in error refuses the whole file, so nothing counts by half.
// WHAT AN ENTRY DOES. It counts only for a test file that is also on the base (a changed one), or that was moved or
// split from a test on the base (the pairs fail-before-moves.mjs pairsOf finds, with the default branch's
// checks.testFiles; a part with a name or a line beyond the old file's is such a changed file). A new test file must
// fail on the base. An entry for a file that is not among the changed test files is refused.
//
// Exports:
//   SYSTEM                            check-records.mjs's; only `git(top, args)` -> { status, stdout } is used
//   readStricter(top, commit, epic, system)
//                                     { ok: true, tests: [{ path, story, reason }] } (no file: an empty list) or
//                                     { ok: false, why }, one line. It never throws
//   entryOf(git, commit, path)        { mode, oid } of exactly this path in the commit, or null.
//                                     git: (...args) -> { status, stdout }
//   stricterPaths({ top, head, base, epic, paths, pairs }, system)
//                                     for fail-before.mjs. paths: the test files added or changed; pairs: pairsOf's
//                                     map (found here when not given). { ok: true, counted: Map path -> story, changed:
//                                     Set of the paths on the base, or paired with one } or { ok: false, why }
//   passedLines({ passed, counted, changed, epic })
//                                     the last lines of a run: each file that passed on the base, and whether it
//                                     counts, may be listed or may not
import { isTestFile, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { pairsOf, testsBetween } from './fail-before-moves.mjs'
import { isCommitName, readDefaultChecks } from './opt-in.mjs'
import { safeText } from './run-ledger.mjs'

const MAX_BYTES = 256 * 1024
const MAX_REASON = 500
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const STORY = /^(\d{1,4})\.\d{1,3}[a-z]?$/
const REGULAR = /^1006[0-7]{2}$/

/** check-records.mjs's system. Tests pass their own. */
export const SYSTEM = Object.freeze({ ...RECORDS_SYSTEM })

const gitOf = (top, system) => (...args) => {
  const { status, stdout } = system.git(top, args)
  return { status, stdout: String(stdout) }
}
const fileOf = (epic) => `docs/epics/${epic}/stricter-tests.json`

/** The tree entry of exactly `path`, null when there is none; throws when git cannot say. */
function findEntry(git, commit, path) {
  const r = git('--literal-pathspecs', 'ls-tree', '-z', '--full-tree', commit, '--', path)
  if (r.status !== 0) throw new Error(`git cannot read ${safeText(path)} in ${safeText(String(commit)).slice(0, 12)}`)
  const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t([^\0]*)\0$/.exec(r.stdout)
  return match && match[4] === path ? { mode: match[1], oid: match[3] } : null
}
export function entryOf(git, commit, path) {
  try {
    return findEntry(git, commit, path)
  } catch {
    return null
  }
}

const hasKeys = (value, keys) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).sort().join() === keys
const isLine = (text) => typeof text === 'string' && text.trim() !== '' && safeText(text) === text
const isPath = (path) => isLine(path) && path.length <= 4096 &&
  path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')

/** What is wrong with an entry, or null. */
function entryProblem(one, epic, seen) {
  if (!hasKeys(one, 'path,reason,story')) return 'needs exactly path, story and reason'
  if (!isPath(one.path)) return 'its path is not a path in the repo'
  const shown = safeText(one.path).slice(0, 200)
  if (seen.has(one.path)) return `${shown} is listed twice`
  const [, number] = STORY.exec(typeof one.story === 'string' ? one.story : '') ?? []
  if (number === undefined) return `${shown}: its story is not a story id`
  if (Number(number) !== Number(/^(\d+)-/.exec(epic)?.[1])) {
    return `${shown}: story ${one.story} is not of this epic`
  }
  if (!isLine(one.reason) || one.reason.length > MAX_REASON) {
    return `${shown}: needs a reason, one line of at most ${MAX_REASON} characters`
  }
  return null
}

/** The epic's list at `commit`. See the top of this file. */
export function readStricter(top, commit, epic, system = SYSTEM) {
  const refused = (text) => ({ ok: false, why: `stricter-tests.json: ${text}` })
  try {
    if (typeof epic !== 'string' || !FOLDER.test(epic)) return refused('the epic folder is not a folder name')
    if (!isCommitName(commit)) return refused('the commit is not a commit name')
    const git = gitOf(top, system)
    const entry = findEntry(git, commit, fileOf(epic))
    if (entry === null) return { ok: true, tests: [] }
    if (!REGULAR.test(entry.mode)) return refused('it is not a regular file')
    const size = git('cat-file', '-s', entry.oid)
    if (size.status !== 0 || !/^\d+\n?$/.test(size.stdout)) return refused('git cannot read it')
    if (Number(size.stdout) > MAX_BYTES) return refused('it is over 256 KiB')
    const blob = git('cat-file', 'blob', entry.oid)
    if (blob.status !== 0) return refused('git cannot read it')
    let list
    try {
      list = JSON.parse(blob.stdout)
    } catch {
      return refused('it is not JSON')
    }
    if (!hasKeys(list, 'tests,v') || list.v !== 1 || !Array.isArray(list.tests)) {
      return refused('it must be { "v": 1, "tests": [...] }')
    }
    const seen = new Set()
    for (const [n, one] of list.tests.entries()) {
      const problem = entryProblem(one, epic, seen)
      if (problem !== null) return refused(`entry ${n + 1}: ${problem}`)
      seen.add(one.path)
    }
    return { ok: true, tests: list.tests.map(({ path, story, reason }) => ({ path, story, reason })) }
  } catch (error) {
    return refused(safeText(error instanceof Error ? error.message : String(error)).slice(0, 300))
  }
}

export function stricterPaths({ top, head, base, epic, paths, pairs }, system = SYSTEM) {
  const read = readStricter(top, head, epic, system)
  if (!read.ok) return read
  const changed = new Set()
  try {
    const git = gitOf(top, system)
    const patterns = readDefaultChecks(top, git).checks?.testFiles ?? []
    const isTest = (path) => isTestFile(path, patterns)
    const paired = pairs ?? pairsOf({ git, base, head, paths, gone: testsBetween(git, base, head, isTest).gone })
    for (const path of paths) {
      const was = paired.get(path)?.from ?? path // a file moved or split from a test on the base is a changed one
      if (REGULAR.test(findEntry(git, base, was)?.mode ?? '')) changed.add(path)
    }
  } catch (error) {
    return { ok: false, why: safeText(error instanceof Error ? error.message : String(error)).slice(0, 300) }
  }
  const run = new Set(paths)
  const other = read.tests.find((one) => !run.has(one.path))
  if (other !== undefined) {
    const text = `${safeText(other.path).slice(0, 200)} is not among the test files added or changed since the base`
    return { ok: false, why: `stricter-tests.json: ${text}` }
  }
  return { ok: true, changed, counted: new Map(read.tests.filter((one) => changed.has(one.path))
    .map((one) => [one.path, one.story])) }
}

export function passedLines({ passed, counted, changed, epic }) {
  if (passed.length === 0) return []
  const rows = passed.map((path) => {
    if (counted.has(path)) return `  ${safeText(path)}: counts: listed for story ${counted.get(path)}`
    if (changed.has(path)) return `  ${safeText(path)}: may be listed: a changed test file`
    return `  ${safeText(path)}: may not be listed: a new test file must fail on the base`
  })
  const open = passed.some((path) => changed.has(path) && !counted.has(path))
  const how = `one that was only made stricter goes in ${fileOf(epic)} with its story and a reason; then commit and ` +
    'run again; the owner answers for each in the PR report'
  return ['passed on the base:', ...rows, ...(open ? [how] : [])]
}
