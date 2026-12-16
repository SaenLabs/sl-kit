// broker-builder.mjs: the size of a builder's broker run, and the end time of its lease.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs (the
// options) and broker-run.mjs (the check); it has no command line. It uses Node built-ins and git only. Importing it
// runs nothing; the system argument of each function is for tests.
//
// WHAT A BUILDER MAY RUN. In a `broker.mjs run --class builder` command, the story's OWN check or test files are those
// its branch added or changed (against the merge base with the integration branch; the work tree and untracked files
// count), and the tests that affected-tests.mjs gives as readers of those changed files. The run is refused (exit 2) when
//   (a) it is a test run (vitest, jest, mocha, pytest, `playwright test`, `node --test`, or a package script whose
//       name is or starts with test, check or e2e, but not a type, lint or format check such as check-types or
//       check:lint) that names none of those files (a whole-suite run); in a test run a folder, a glob, or a filter
//       word that fits another test file also counts as another file; or
//   (b) a file it names, or a list file it names, holds a check or test file that is not one of them.
// Any other command that names no such file (a build, a stack, a server) passes. THE UNIT SUITES. A run that is exactly
// commands.unitAll or commands.unitShared (its words joined by one space, or `bash|sh -c` and the text) of the settings
// committed at THE BASE (opt-in.mjs readCommitSettings: never HEAD or the work tree, so a branch cannot allow a command;
// no base, no pass) passes (a) and (b), logged as a `why` line with the setting's name; never a browser or e2e run
// (playwright, cypress and the like, an e2e word, --browser), even when the setting holds one. A file is a check or
// test file by check-records.mjs isTestFile (with checks.testFiles) or, here only, a code file under a folder e2e,
// checks, journeys or browser (never a *.config.*, a .d.ts or in node_modules; in a command or a list only when on
// disk; not as a word of git, cat, a linter and the like). Shell text (`bash -c`) is split into its commands, each
// measured, with `cd` followed; `:<line>` and `::<name>` after a path are dropped.
// THE BASE: the nearest, by commits, local or remote branch other than the current one that fits the settings'
// integrationBranch or `feature/epic-*`, or is `main`, `master`, `develop`, `trunk` or a remote's HEAD. With no such
// branch, or outside a git repo, a test run and a run that names a check or test file are refused (they cannot be
// measured). git runs in the top folder, without GIT_DIR and the like from the environment. LIST FILES. An argument
// that ends in .txt, .list or .lst, or starts with `@`, and names a file on disk is a list file when at least one line
// of it (at most the first 1 MiB; blank lines and `#` lines skipped) is the path of a check or test file; its lines are
// then the files the command names, and another line among them is refused. A file with no such line is no list. A link
// or an unreadable file is refused. THE WAY OUT: `--why "<text>"`, 10 to 300 characters that name an owner ruling (an
// `R<n>` number, or the word owner then a date or a quote). A run it lets through is written to the broker's event log
// (broker-log.mjs, type `why`); when that line cannot be written the run is refused. ONLY AN EXPLICIT `--class builder`
// is measured and gets an end: a run with no --class (builder by default) is as before. THE LEASE END.
// `--for <minutes>` (1 to 240; default 30) on a builder run: the lease records `ends` (ISO, the grant time plus the
// minutes), and `broker status` prints it. Nothing here ends a lease that passes it (watchman reports it). KNOWN GAPS.
// A run inside another live lease, or with SAEN_BROKER=off, is not measured. A script that ignores the files it is
// given (a package script or a shell file) is not seen into.
//   askProblem(asked)        null, or the usage text for a bad --why or --for (exit 2); both need --class builder
//   forOf(spec), endsOf(minutes, since)  a builder lease's minutes (spec.for) or undefined; { ends: ISO } from ms, or {}
//   check(asked, system, state, run)  the refusal text, or null; state() makes the state folder before a --why line
//   allowedFiles(cwd, patterns, system, integration)  { files: Set (paths from the top folder), others: [test files
//                            not in it], readers: bool, top (null outside a git repo), based: bool, base (commit) }
//   unitSuiteOf(command, top, base, system)  'unitAll', 'unitShared' or null. See THE UNIT SUITES
//   SYSTEM                   { git, affected, read, settingsAt }: what a test replaces
import { spawnSync } from 'node:child_process'
import { closeSync, fstatSync, lstatSync, openSync, readSync, constants } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as LOG from './broker-log.mjs'
import { safeText } from './run-ledger.mjs'
import { isTestFile } from './check-records.mjs'
import { readCommitSettings } from './opt-in.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
export const FOR_DEFAULT = 30
const WHY_MIN = 10
const WHY_MAX = 300
const LIST_MAX = 1024 * 1024
const LIST_NAME = /\.(?:txt|list|lst)$/
const RULING = /\bR\d{1,3}\b|\bowner\b[^.]{0,60}?(?:\b\d{4}-\d{2}-\d{2}\b|[\s:(]["'“‘]\S)/i
const BASES = /^(?:feature\/epic-.+|main|master|develop|trunk)$/
const CHECK_DIR = /(?:^|\/)(?:e2e|checks|journeys|browser)\/(?:[^/]+\/)*[^/]+\.(?:[cm]?[jt]sx?|py)$/ // this limit only
const NOT_CHECK = /(?:^|\/)node_modules\/|^\.\.\/|\.config\.[cm]?[jt]s$|\.d\.[cm]?ts$/
const inCheckDir = (path) => CHECK_DIR.test(path) && !NOT_CHECK.test(path)
const isCheck = (path, patterns) => isTestFile(path, patterns) || inCheckDir(path)
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

/** The environment without what would point git at another repo than the folder's. */
const gitFree = () => {
  const env = { ...process.env, GIT_ALLOW_PROTOCOL: 'none' }
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[name]
  return env
}

export const SYSTEM = Object.freeze({
  git: (cwd, args) => spawnSync('git', args, { cwd, encoding: 'utf8', shell: false, maxBuffer: 1 << 26, env: gitFree() }),
  affected: (cwd, base) => spawnSync(process.execPath, [join(HERE, 'affected-tests.mjs'), '--base', base], { cwd, encoding: 'utf8', shell: false, timeout: 120_000, maxBuffer: 1 << 26, env: gitFree() }),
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
  settingsAt: (top, commit) => readCommitSettings(commit, top),
})

/** The usage text for a bad --why or --for, or null. See the top of this file. */
export function askProblem(asked) {
  if ((asked.why !== undefined || asked.for !== undefined) && !(asked.classGiven && asked.class === 'builder')) return '--why and --for are for --class builder runs'
  if (asked.for !== undefined && !(/^\d{1,3}$/.test(asked.for) && Number(asked.for) >= 1 && Number(asked.for) <= 240)) return '--for must be 1 to 240 minutes'
  if (asked.why !== undefined && !(asked.why.length >= WHY_MIN && asked.why.length <= WHY_MAX && RULING.test(asked.why))) return `--why must be ${WHY_MIN} to ${WHY_MAX} characters that name an owner ruling (R<n>, or the word owner then a date or a quote)`
  return null
}
/** The minutes of a builder lease. See the top of this file. */
export const forOf = (spec) => (spec.class === 'builder' && spec.for !== undefined ? Number(spec.for) : undefined)
/** { ends } for a lease granted at `since`. */
export const endsOf = (minutes, since) => (Number.isFinite(minutes) && Number.isFinite(since) ? { ends: new Date(since + minutes * 60_000).toISOString() } : {})

/** The integration branch template of the settings at HEAD as a pattern, or null. */
function templateOf(text) {
  const template = attempt(() => JSON.parse(text).integrationBranch)
  if (typeof template !== 'string' || template === '') return null
  const plain = template.split(/(\{NN\}|\{slug\})/).map((part) => (part === '{NN}' ? '\\d+' : part === '{slug}' ? '.+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  return new RegExp(`^${plain.join('')}$`)
}

/** The files the story's branch may run and whether its readers were read. See the top of this file. */
export function allowedFiles(cwd, patterns, system = SYSTEM) {
  const top = system.git(cwd, ['rev-parse', '--show-toplevel']).stdout?.trim()
  if (!top) return { files: new Set(), others: [], readers: false, top: null, based: false, base: null }
  const out = (...args) => { const r = system.git(top, args); return r.status === 0 ? r.stdout : null }
  const list = (...args) => (out(...args) ?? '').split('\n').filter(Boolean)
  const current = out('symbolic-ref', '-q', 'HEAD')?.trim().replace(/^refs\/heads\//, '')
  const template = templateOf(out('show', 'HEAD:.saen/process.json'))
  let best = null
  for (const line of list('for-each-ref', '--format=%(refname) %(symref)', 'refs/heads', 'refs/remotes')) {
    const [ref, points] = line.split(' ')
    const remote = ref.startsWith('refs/remotes/')
    const name = (points || ref).replace(/^refs\/(?:heads\/|remotes\/[^/]+\/)/, '')
    if (name === current || !(BASES.test(name) || template?.test(name) || (remote && points))) continue
    const base = out('merge-base', 'HEAD', ref)?.trim()
    const count = base ? Number(out('rev-list', '--count', `${base}..HEAD`)) : NaN
    if (Number.isFinite(count) && (best === null || count < best.count)) best = { base, count }
  }
  const changed = [...list('diff', '--name-only', '--no-renames', best?.base ?? 'HEAD'), ...list('ls-files', '--others', '--exclude-standard')]
  const files = new Set(changed.filter((path) => isCheck(path, patterns)))
  let readers = false
  if (best !== null && changed.length > 0) {
    const result = system.affected(top, best.base)
    // it exits 1 both with a list (no test reaches a code file) and when git failed: only the summary line says read
    if (/^affected-tests: \d+ tests for /m.test(result?.stdout ?? '') && [0, 1].includes(result.status)) {
      readers = true
      for (const line of result.stdout.split('\n')) if (isCheck(line, patterns)) files.add(line)
    }
  }
  const others = list('ls-files', '--cached', '--others', '--exclude-standard').filter((path) => isCheck(path, patterns) && !files.has(path))
  return { files, others, readers, top, based: best !== null, base: best?.base ?? null }
}

// ── the command's words ──────────────────────────────────────────────────────
const SHELLS = /^(?:bash|sh|zsh|dash)$/
const RUNNERS = /^(?:vitest|jest|mocha|pytest|py\.test)$/
const MANAGERS = /^(?:npm|pnpm|yarn|bun|turbo)$/
const SCRIPT = /^(?:test|check|e2e)(?:$|[:_.-])/
// a type, lint or format check by its name (check-types, check:lint): a build step, never a test run
const STATIC = /^check[:_.-](?:types?|typecheck|tsc|ts|lint|eslint|format|fmt|prettier|style)(?:$|[:_.-])/
const NOT_A_RUN = /^(?:echo|printf|grep|rg|cat|ls|which|pkill|pgrep|git|mkdir|rm|cp|mv)$/
const READS_ONLY = /^(?:eslint|prettier|biome|tsc)$/ // as after NOT_A_RUN, their words run no file of a check folder
const INSTALLS = /^(?:install|add|remove|uninstall|i|ci|update|up)$/
const DIRECTED = /^(?:-C|--dir|--prefix|--cwd|--filter|-F|-w|--workspace)$/
// an option whose next word is its own value, never a file or a filter of the run
const VALUED = /^(?:-C|-c|-g|-k|-m|--dir|--root|--rootdir|--prefix|--cwd|--config|--output\w*|--outDir|--junitxml|--reporter|--test-reporter[\w-]*|--exclude|--ignore[\w-]*|--grep|--project|--filter)$/
const nameOf = (word) => basename(word).replace(/\.[cm]?js$/, '')

/** The commands of a shell text, each a list of words with their quotes removed. */
function shellSegments(text) {
  const segments = [[]]
  let [word, quote] = [null, null]
  const push = () => { if (word !== null) segments.at(-1).push(word); word = null }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote !== null) { if (c === quote) quote = null; else word += c }
    else if (c === '"' || c === "'") { quote = c; word ??= '' }
    else if (c === ' ' || c === '\t') push()
    else if (c === '\n' || c === ';' || c === '|' || (c === '&' && text[i - 1] !== '>' && text[i + 1] !== '>')) { push(); segments.push([]) }
    else word = (word ?? '') + c
  }
  push()
  return segments.filter((one) => one.length > 0)
}
/** The commands a command line runs: itself, or those of its `-c` shell text. */
function segmentsOf(argv, depth = 0) {
  const shell = argv.findIndex((word) => SHELLS.test(basename(word)))
  const flag = shell < 0 ? -1 : argv.findIndex((word, i) => i > shell && /^-[a-z]*c$/.test(word))
  if (flag < 0 || argv[flag + 1] === undefined || depth > 3) return [argv]
  return shellSegments(argv[flag + 1]).flatMap((one) => segmentsOf(one, depth + 1))
}
/** The place of the word after which a test run's arguments start, or -1 when the command is no test run. */
function runnerAt(words) {
  const tokens = words.map((word) => word.replace(/^(?:\$?\()+|\)+$/g, ''))
  const first = tokens.find((word) => !/^\w+=/.test(word)) ?? ''
  if (NOT_A_RUN.test(basename(first)) || tokens.some((word, i) => INSTALLS.test(word) && /^(?:pip3?|npm|pnpm|yarn|bun)$/.test(tokens[i - 1] ?? ''))) return -1
  for (let i = 0; i < tokens.length; i++) {
    const name = nameOf(tokens[i])
    if (RUNNERS.test(name) && !DIRECTED.test(tokens[i - 1] ?? '')) return i
    if (name === 'playwright') { const at = tokens.indexOf('test', i + 1); if (at > 0) return at }
    if (name === 'node' && tokens.some((word, at) => at > i && /^--test(?:=|$)/.test(word))) return i
    if (MANAGERS.test(name)) {
      const at = tokens.findIndex((word, n) => n > i && !DIRECTED.test(tokens[n - 1] ?? '') && ((SCRIPT.test(word) && !STATIC.test(word)) || (name === 'npm' && word === 't')))
      if (at > 0) return at
    }
  }
  return -1
}

/** What a command names: { named, problems, wide, unnamed } (paths from the top folder). See the top of this file. */
function namedBy(command, cwd, top, others, patterns, system) {
  const [named, problems, wide] = [new Set(), new Set(), new Set()]
  let [at, runs, unnamed, piped, quiet] = [cwd, 0, 0, false, false]
  const shown = (word) => safeText(word).slice(0, 80)
  const rel = (word) => relative(top, isAbsolute(word) ? word : resolve(at, word))
  const stat = (word) => attempt(() => lstatSync(resolve(at, word), { throwIfNoEntry: false }))
  const isNamed = (word) => isTestFile(rel(word), patterns) || (inCheckDir(rel(word)) && stat(word)?.isFile() === true)
  /** The check or test files of one word; true when it named any. */
  const read = (raw) => {
    const word = raw.replace(/^-[^=]*=/, '').replace(/^(?:\$?\()+|^['"]|['";&|)]+$/g, '').replace(/::.*$/, '').replace(/(?::\d+)+$/, '')
    if (word === '' || word.startsWith('-') || /[*?{]/.test(word)) return false
    if (quiet ? isTestFile(rel(word), patterns) : isNamed(word)) return named.add(rel(word)), true
    const listed = word.replace(/^@/, '')
    if (!(word.startsWith('@') || LIST_NAME.test(word)) || stat(listed) === undefined) return false
    const got = system.read(resolve(at, listed), LIST_MAX)
    if (got.problem) return problems.add(`${shown(word)} is ${got.problem}`), false
    const entries = got.text.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'))
    const tests = entries.filter((line) => !/\s/.test(line) && isNamed(line))
    if (tests.length === 0) return false
    if (tests.length !== entries.length) problems.add(`${shown(word)} is not a list of check or test files only`)
    for (const line of tests) named.add(rel(line))
    return true
  }
  for (const words of segmentsOf(command)) {
    if (words[0] === 'cd' && words[1] !== undefined) { at = resolve(at, words[1]); continue }
    const head = words.filter((word) => !/^\w+=/.test(word)).slice(0, 3).map(nameOf)
    quiet = NOT_A_RUN.test(head[0] ?? '') || head.some((word) => READS_ONLY.test(word))
    const found = words.flatMap((word) => (/\s/.test(word) ? [word, ...word.split(/\s+/)] : [word])).map(read)
    const start = runnerAt(words)
    if (words.some((word) => basename(word) === 'xargs')) piped = true
    if (start < 0) continue
    runs += 1
    if (!found.includes(true)) unnamed += 1
    for (let i = start + 1; i < words.length; i++) {
      const [word, before] = [words[i], words[i - 1]]
      if (word.startsWith('-') || VALUED.test(before) || /[<>]/.test(word)) continue
      if (/[*{]/.test(word) || (/[?[]/.test(word) && word.includes('/')) || stat(word)?.isDirectory()) wide.add(shown(word))
      else if (!before.startsWith('-') && word.length > 1 && !/^(?:run|test|watch|related)$/.test(word) && stat(word) === undefined) {
        const hit = others.find((path) => path.includes(word))
        if (hit !== undefined) wide.add(`${shown(word)} (${hit})`)
      }
    }
  }
  // `cat list | xargs <runner>`: the files are named by another command of the line
  if (piped && named.size > 0) unnamed = 0
  return { named: [...named], problems: [...problems], wide: [...wide], runs, unnamed }
}

// a browser or e2e run by its words: never one of the unit suites
const BROWSER = /^(?:playwright|cypress|wdio|testcafe|nightwatch|puppeteer)$|(?:^|[^a-z0-9])e2e(?:$|[^a-z0-9])|^--browser(?:=|$)/i
/** The settings' name of the unit suite this command is exactly, at the base, or null. See THE UNIT SUITES. */
export function unitSuiteOf(command, top, base, system = SYSTEM) {
  // what an exclude or ignore option holds is left out of the run, not a browser run
  const left = (word, before = '') => /^--(?:exclude|ignore)/.test(word) || /^--(?:exclude|ignore)[\w-]*$/.test(before)
  const browser = (words) => words.some((word, i) => BROWSER.test(nameOf(word)) && !left(word, words[i - 1]))
  if (top === null || !base || segmentsOf(command).some(browser)) return null
  const read = attempt(() => system.settingsAt(top, base))
  if (!read?.ok) return null
  const shell = command.length === 3 && SHELLS.test(basename(command[0])) && command[1] === '-c' ? command[2] : null
  return ['unitAll', 'unitShared'].find((name) => {
    const text = read.settings.commands?.[name]
    return typeof text === 'string' && text.trim() !== '' && (text === shell || text === command.join(' '))
  }) ?? null
}

/** The refusal text for a builder run, or null when it may run. See the top of this file. */
export function check(asked, system, state, run = SYSTEM) {
  if (asked.class !== 'builder' || !asked.classGiven) return null // a run with no --class is the old default: not measured
  const cwd = system.cwd()
  const patterns = attempt(() => system.settings(cwd).settings.checks?.testFiles, []) ?? []
  const { files, others, readers, top, based, base } = allowedFiles(cwd, patterns, run)
  const { named, problems, wide, runs, unnamed } = namedBy(asked.command, cwd, top ?? cwd, others, patterns, run)
  const bad = [...problems, ...named.filter((path) => !files.has(path)), ...wide]
  const measured = runs > 0 || named.length > 0 || problems.length > 0
  let line = null
  if (measured && (top === null || !based)) line = `${top === null ? 'not in a git repo' : 'no integration branch found'}, so the run cannot be measured`
  else if (bad.length > 0) line = `${bad.length} check or test file${bad.length === 1 ? '' : 's'} outside this branch's own and the readers of its changed files: ${bad.slice(0, 3).join(', ')}`
  else if (unnamed > 0) line = 'no check file named (a whole-suite run), count 0'
  if (line === null) return null
  const suite = unitSuiteOf(asked.command, top, base, run) // THE UNIT SUITES: logged as a why line, with the name
  const why = suite !== null ? `commands.${suite}` : asked.why
  if (why !== undefined) {
    try {
      state()
      LOG.write({ type: 'why', class: 'builder', what: asked.what, why: safeText(why), files: suite !== null ? [] : bad.slice(0, 20) }, system)
      return null
    } catch (error) {
      return `builder run refused: the ${suite !== null ? why : '--why'} line could not be written to the broker log (${safeText(String(error?.message ?? error))})`
    }
  }
  const unread = top !== null && based && !readers ? ' (the readers of the changed files were not read)' : ''
  return `builder run refused: ${line}${unread}; run only the story's own checks, or add --why "<text>" that names an owner ruling`
}
