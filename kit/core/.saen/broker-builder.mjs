// broker-builder.mjs: the size of a builder's broker run, and the end time of its lease.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs (the
// options) and broker-run.mjs (the check); it has no command line. It uses Node built-ins and git only. Importing it
// runs nothing; the system argument of each function is for tests.
//
// WHAT A BUILDER MAY RUN. A `broker.mjs run --class builder` command may name only these check or test files: those
// the story's branch added or changed (against the merge base with the integration branch: the nearest local or
// origin branch of `feature/epic-*`, `main` or `master`, by commits; the work tree and untracked files count), and the
// tests that affected-tests.mjs gives as readers of those changed files. A file is a check or test file by
// check-records.mjs isTestFile (with checks.testFiles). The command's words are read as they are and also split at
// white space (so `bash -c "vitest run a.test.mjs"` is seen); a word may be `--flag=<path>` and a path is read
// from the command's folder. A run that names another such file, or none at all (a whole-suite run: `npm test`), is
// refused (exit 2) unless it carries `--why "<text>"`: 10 to 300 characters that name an owner ruling (an `R<n>`
// number, or the word owner). The refusal names the first three such files (or `no check file named`) and the count.
// A passing `--why` is added to `builder-why.jsonl` in the state folder (the time, the lease's class and what, the
// repo, the text).
// LIST FILES. An argument that ends in .txt, .list or .lst, or starts with `@`, and names a file on disk is a list
// file when every line of it (at most the first 1 MiB; blank lines and `#` lines skipped) is the path of a check or
// test file; its lines are then the files the command names. A link, an unreadable file or one with another line is
// refused as such (a file that is a list only in name is no list: it is refused, not passed).
// ONLY AN EXPLICIT `--class builder` is measured and gets an end: a run with no --class (builder by default) is as before,
// so every older run and test goes on unchanged. THE LEASE END. `--for <minutes>` (1 to 240; default 30) on a builder run: the lease records `ends` (ISO, the grant
// time plus the minutes), and `broker status` prints it. Nothing here ends a lease that passes it (watchman reports it).
//
//   askProblem(asked)        null, or the usage text for a bad --why or --for (exit 2); --why and --for need the
//                            builder class
//   forOf(spec)              the minutes of a builder lease (spec.for), or undefined
//   endsOf(minutes, since)   { ends: ISO } for a lease granted at `since` (ms), or {}
//   check(asked, system, state)  a promise of the refusal text, or null; logs a passing --why through state()
//   allowedFiles(cwd, patterns, system)  { files: Set (paths from the top folder), readers: bool, top (null outside a git repo, where `check` lets the run go) } for the story's branch
//   SYSTEM                   { git(cwd, args), affected(cwd, base), read(path, max) } and what a test replaces
import { spawnSync } from 'node:child_process'
import { closeSync, fstatSync, lstatSync, openSync, readSync, constants } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { appendLine, safeText } from './run-ledger.mjs'
import { isTestFile } from './check-records.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const FOR_DEFAULT = 30
const WHY_MIN = 10
const WHY_MAX = 300
const LIST_MAX = 1024 * 1024
const LIST_NAME = /\.(?:txt|list|lst)$/
const RULING = /\b(?:R\d{1,3}|owner)\b/i
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

export const SYSTEM = Object.freeze({
  git: (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, maxBuffer: 1 << 26, env: { ...process.env, GIT_ALLOW_PROTOCOL: 'none' } }),
  affected: (cwd, base) => spawnSync(process.execPath, [join(HERE, 'affected-tests.mjs'), '--base', base], { cwd, encoding: 'utf8', shell: false, timeout: 120_000, maxBuffer: 1 << 26 }),
  /** The first `max` bytes of a regular file that is no link: { text } or { problem }. */
  read: (path, max) => {
    let fd = null
    try {
      if (lstatSync(path).isSymbolicLink()) return { problem: 'a link' }
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      if (!fstatSync(fd).isFile()) return { problem: 'not a file' }
      const bytes = Buffer.alloc(max)
      return { text: bytes.subarray(0, readSync(fd, bytes, 0, max, 0)).toString('utf8') }
    } catch {
      return { problem: 'unreadable' }
    } finally {
      if (fd !== null) closeSync(fd)
    }
  },
})

/** The usage text for a bad --why or --for, or null. See the top of this file. */
export function askProblem(asked) {
  if ((asked.why !== undefined || asked.for !== undefined) && asked.class !== 'builder') return '--why and --for are for --class builder runs'
  if (asked.for !== undefined && !(/^\d{1,3}$/.test(asked.for) && Number(asked.for) >= 1 && Number(asked.for) <= 240)) return '--for must be 1 to 240 minutes'
  if (asked.why !== undefined && !(asked.why.length >= WHY_MIN && asked.why.length <= WHY_MAX && RULING.test(asked.why))) return `--why must be ${WHY_MIN} to ${WHY_MAX} characters that name an owner ruling (R<n>, or the word owner)`
  return null
}
/** The minutes of a builder lease. See the top of this file. */
export const forOf = (spec) => (spec.class === 'builder' && spec.for !== undefined ? Number(spec.for) : undefined)
/** { ends } for a lease granted at `since`. */
export const endsOf = (minutes, since) => (Number.isFinite(minutes) && Number.isFinite(since) ? { ends: new Date(since + minutes * 60_000).toISOString() } : {})

/** The files the story's branch may run and whether its readers were read. See the top of this file. */
export function allowedFiles(cwd, patterns, system = SYSTEM) {
  const git = (...args) => system.git(cwd, args)
  const out = (...args) => { const r = git(...args); return r.status === 0 ? r.stdout : null }
  const top = out('rev-parse', '--show-toplevel')?.trim()
  if (!top) return { files: new Set(), readers: false, top: null }
  const heads = out('for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes/origin') ?? ''
  let best = null
  for (const name of heads.split('\n').filter((one) => /^(?:origin\/)?(?:feature\/epic-.+|main|master)$/.test(one))) {
    const base = out('merge-base', 'HEAD', name)?.trim()
    const count = base ? Number(out('rev-list', '--count', `${base}..HEAD`)) : NaN
    if (Number.isFinite(count) && (best === null || count < best.count)) best = { base, count }
  }
  const against = best?.base ?? 'HEAD'
  const changed = [...(out('diff', '--name-only', '--no-renames', against) ?? '').split('\n'), ...(out('ls-files', '--others', '--exclude-standard') ?? '').split('\n')].filter(Boolean)
  const files = new Set(changed.filter((path) => isTestFile(path, patterns)))
  let readers = false
  if (best !== null && changed.length > 0) {
    const result = system.affected(top, best.base)
    if (typeof result?.stdout === 'string' && [0, 1].includes(result.status)) {
      readers = true
      for (const line of result.stdout.split('\n')) if (isTestFile(line, patterns)) files.add(line)
    }
  }
  return { files, readers, top }
}

/** The check or test files a command names: { named: [path], problems: [text] } (paths from the top folder). */
function namedBy(command, cwd, top, patterns, system) {
  const [named, problems] = [[], []]
  const rel = (word) => relative(top, isAbsolute(word) ? word : resolve(cwd, word))
  const words = command.flatMap((arg) => [arg, ...arg.split(/\s+/)]).flatMap((word) => [word, word.replace(/^-[^=]*=/, ''), word.replace(/^['"]|['"]$/g, '')])
  for (const word of new Set(words.filter((one) => one !== '' && !one.startsWith('-') || one.includes('=')))) {
    const listed = word.startsWith('@') ? word.slice(1) : word
    if (isTestFile(rel(word), patterns)) named.push(rel(word))
    else if ((word.startsWith('@') || LIST_NAME.test(word)) && lstatSync(resolve(cwd, listed), { throwIfNoEntry: false }) !== undefined) {
      const got = system.read(resolve(cwd, listed), LIST_MAX)
      if (got.problem) { problems.push(`${safeText(word).slice(0, 80)} is ${got.problem}`); continue }
      const lines = got.text.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'))
      if (lines.length === 0 || !lines.every((line) => isTestFile(rel(line), patterns))) problems.push(`${safeText(word).slice(0, 80)} is not a list of check or test files`)
      else named.push(...lines.map(rel))
    }
  }
  return { named: [...new Set(named)], problems }
}

/** The refusal text for a builder run, or null when it may run. See the top of this file. */
export function check(asked, system, state, run = SYSTEM) {
  if (asked.class !== 'builder' || !asked.classGiven) return null // a run with no --class is the old default: not measured
  const cwd = system.cwd()
  const patterns = attempt(() => system.settings(cwd).settings.checks?.testFiles, []) ?? []
  const { files, readers, top } = allowedFiles(cwd, patterns, run)
  if (top === null) return null // not in a git repo: there is no story branch to measure
  const { named, problems } = namedBy(asked.command, cwd, top, patterns, run)
  const outside = named.filter((path) => !files.has(path))
  const bad = [...problems, ...outside]
  let line = null
  if (bad.length > 0) line = `${bad.length} check or test file${bad.length === 1 ? '' : 's'} outside this branch's own and the readers of its changed files: ${bad.slice(0, 3).join(', ')}`
  else if (named.length === 0) line = 'no check file named (a whole-suite run), count 0'
  if (line === null) return null
  if (asked.why !== undefined) {
    attempt(() => appendLine(state(), 'builder-why.jsonl', { time: new Date(system.wall()).toISOString(), class: 'builder', what: asked.what, why: safeText(asked.why), files: bad.slice(0, 20) }))
    return null
  }
  return `builder run refused: ${line}${readers ? '' : ' (the readers of the changed files were not read)'}; run only the story's own checks, or add --why "<text>" that names an owner ruling`
}
