#!/usr/bin/env node
// check-records.mjs: the check records, one line per check run that `broker.mjs run --record <kind>` started, and the
// reader the gates use.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and starts only git, from a list of arguments and never through a shell. Importing it runs
// nothing; the system argument of each function is for tests.
//
//   node .saen/check-records.mjs list [--kind K] [--story S] [--epic E]
//       one line a record of this repo, oldest first:
//       `<time> <kind> <story or epic> <commit 12> exit <n> files <n> <clean|dirty> skips <state>`, the state of the
//       record's skip line (skipped-tests.mjs), `skips: not checked (no skip line)` for a record with none (1.8.3's); a
//       full-run record has `result <its what>` before `skips`
// Exit codes: 0 listed (also none); 1 the store cannot be read; 2 bad arguments, or not started from its file.
//
// THE STORE: `<state folder>/check-records/<repo id>.jsonl` (the state folder as run-ledger.mjs's openState; the
// repo id as broker-log.mjs repoOf(cwd).repo); the folder 0700, the file 0600, each line added with run-ledger.mjs
// appendLine (one write, so two runs that end at once add two whole lines). Before a line that would take the file
// past 16 MiB it moves to `<repo id>.jsonl.1` (one kept). A store that is a link, another user's file or looser than
// 0600 is not written. Records are a guard against mistakes, not a security boundary: an agent with this user's
// rights can write the file; the command guard refuses the plain ways.
// THE CHAIN (review A, R14): each stored line is the record with one more key, `prev`, the sha256 of the line before
// it (its bytes without the line break; `.1`'s last line for the file's first; 64 zeros for the first line of a store
// that never moved). Appends take `<repo id>.lock` (made with O_EXCL, one older than 10 s is taken over) so two runs
// that end at once chain one after the other. A line that is not a chained record of the shape below, or whose prev
// is not the line before's, breaks the chain: read then throws (`the check records' chain is broken at <file> line
// <n>`), so every gate that reads the store prints its "cannot be read" line. Only `.1`'s first line may name a line
// that is gone.
//
// A RECORD: one JSON object, exactly
//   { v: 1, time, kind, story, epic, commit, clean, files: [{ path, sha256 }], exit, signal, ranS, lease, what, argv }
//   kind     own-tests, light-check, fail-before, cut-rerun, live-call, rule-units or merge-readers (KINDS, the kinds `broker.mjs run --record`
//            takes), or full-run (ALL_KINDS; never through --record)
//   story    <epic>.<n>[a-z] or null; epic: an epic folder name or null (with a story: the one docs/epics/<NN>-*)
//   commit   HEAD of the command's top folder at the start; clean: the tree clean at the start and at the end
//            (work-state.mjs treeClean: CLEAN as full-check.mjs has it, the token log excused), and HEAD did not move
//            (or only forward on its branch, by notes commits: onlyNotes; commit stays the one at the start)
//   files    each argument of the command that names a regular file inside the top folder (relative to the working
//            folder, or absolute; no link anywhere on its path; no control character), relative, sorted, with the
//            sha256 of its bytes at the start; at most 2000
//   exit     the run's exit code; signal: the signal that ended the command, or null; ranS: the command's seconds
//   lease    the lease it ran in, or null (SAEN_BROKER=off); what: the --what label
//   argv     the sha256 of the command's words joined by NUL: the words themselves are never stored
//   optional (1.9.0): log (the log's path), summary ({ pass, fail, skip } or null), result (`not-checked`: only of
//   rule-units and merge-readers, with exit over 0 and files naming what no check read, so it is never green), reason
//   (10 to 300 characters, only of those two kinds)
// THE SECOND STORE (1.9.0): the store above keeps 1.8.7's keys and kinds; what is new is in check-records-next.mjs's.
// A full-run record (review A M2, lead contract: written by full-check.mjs's runner through append, never by
// --record): the same keys, with story null, epic required, commit the run's commit, clean true only when the tree
// was clean at it, files the cut files ([] when none), what one of pass, cut, changed, incomplete, fail (FULL_RUN),
// argv the sha256 of the command. The PR rule reads full runs from these only.
// Reading: `.1` then the file, oldest first; a line over 1 MiB, or of any other shape, is skipped. A line that would
// be over 1 MiB is not written (2000 files fit unless their paths are long).
//
// FOR THE OTHER KIT SCRIPTS:
//   KINDS, ALL_KINDS, FULL_RUN, PROBED, isRecord(value), recordId(line), readAll, logKeeper(system), logName(system)
//   askProblem(asked)        null, or why --record, --story and --epic of `broker.mjs run` are wrong (exit 2)
//   begin(asked, system)     the facts at the start: { record } (all but exit, signal, ranS, lease), or { why }
//   finish(started, code, ended, system)  writes the record of a run that ended (ended: runCommand's { signal,
//                            ranS, lease }); a record not written prints `broker: check record not written (<why>)`
//   recorded(asked, system, run)  begin, run(system with `ended`), finish, which prints `broker: record <recordId>`;
//                            returns run's exit code. Before anything
//                            runs it refuses (exit 1, no record, `broker: refused: <line>; finish it, then run
//                            again`) a merge, rebase, am, cherry-pick or revert not finished, or a tree not clean
//                            (work-state.mjs; for fail-before the one test file of the command may be untracked,
//                            or changed when the base has it). A fail-before run labelled PROBED whose command is
//                            not `node <...>/fail-before.mjs probe ...` is refused (exit 2): fail-before.mjs makes it.
//                            own-tests, light-check and cut-rerun get SAEN_REPORT_DIR and their skip check
//                            (skipped-tests.mjs): a refused one makes a run that exited 0 exit 1, in the record too
//   append(record, system)   adds a record of the working folder's repo and returns the sha256 of its stored line;
//                            throws why it cannot
//   read(filter, system)     the records of the working folder's repo, filter { kind?, story?, epic? }; [] when there
//                            is no store; throws when the store cannot be read
//   isTestFile(path, patterns)  the kit's test-file rule (as affected-tests.mjs has it), or one of `patterns`
//                            (opt-in.mjs matchesPath; checks.testFiles)
//   covers(record, tip, allowPaths, repo, system)  true when the record's commit is `tip`, or an ancestor of it and
//                            every path changed since is under one of `allowPaths` (folders); false when git cannot say
//   storeName, chained, appendChained, headState  the store's parts, for rerun-records.mjs's store of its own
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { repoOf } from './broker-log.mjs'
import { isOptionalOk, keeper, logPrefix, OPTIONAL, readBoth, writeRecord } from './check-records-next.mjs'
import { broughtIn } from './fail-before-moves.mjs'
import { gitEnv, isCommitName, matchesPath, openRepo, readCommitSettings, readDefaultChecks, SAFE_GIT } from './opt-in.mjs'
import { appendLine, openState, safeText, saveOnce, SYSTEM as LEDGER_SYSTEM } from './run-ledger.mjs'
import { closeSkips, skipCheck, skipStates } from './skipped-tests.mjs'
import { poolStacks, unitArgvs } from './unit-match.mjs'
import { treeClean, workState } from './work-state.mjs'

const NAME = 'check-records'
export const KINDS = Object.freeze(['own-tests', 'light-check', 'fail-before', 'cut-rerun', 'live-call', 'rule-units',
  'merge-readers'])
export const ALL_KINDS = Object.freeze([...KINDS, 'full-run'])
export const FULL_RUN = Object.freeze(['pass', 'cut', 'changed', 'incomplete', 'fail']) // a full-run record's what
/** The what of a fail-before record that fail-before.mjs's probe ran: the only kind the PR rule takes as proof. */
export const PROBED = 'fail-before probed'
/** The labels merge-check.mjs writes itself, never through --record: its summary and its --accept. */
const MERGE_OWN = ['merge-readers summary', 'merge-readers accept']
const ZERO = '0'.repeat(64)
const LOCK_MS = 3000
const STALE_MS = 10_000
const NEEDS_STORY = ['own-tests', 'live-call']
const FOLDER_NAME = 'check-records'
const MAX_STORE = 16 * 1024 * 1024
const MAX_LINE = 1024 * 1024 // as run-ledger.mjs appendLine's own limit
const MAX_FILES = 2000
const MAX_GIT_BYTES = 64 * 1024 * 1024
const STORY = /^(\d{1,4})\.\d{1,3}[a-z]?$/
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const HEX64 = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const WHAT = /^[A-Za-z0-9 ._()-]{1,64}$/ // as broker.mjs takes --what
const SIGNAL = /^SIG[A-Z0-9]{1,12}$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const KEYS = ['v', 'time', 'kind', 'story', 'epic', 'commit', 'clean', 'files', 'exit', 'signal', 'ranS', 'lease',
  'what', 'argv']
// the kit's test-file rule, as affected-tests.mjs has it (a test pins the two equal)
const JS = ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'mts', 'cts']
const TEST_FILE = new RegExp(`(?:^|/)(?:[^/]+\\.(?:test|spec)\\.(?:${JS.join('|')})|test_[^/]*\\.py|[^/]+_test\\.py)$`)
const USAGE = 'usage: node .saen/check-records.mjs list [--kind K] [--story S] [--epic E]'
const why = (error) => (error instanceof Error ? error.message : String(error))
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** run-ledger.mjs's system (state folder, uid, cwd, out, err) and what this file needs. Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...LEDGER_SYSTEM,
  repo: (cwd) => repoOf(cwd),
  wall: () => Date.now(),
  maxStoreBytes: MAX_STORE,
  /** git in the top folder `top`, from a list of arguments: { status, stdout } (status null when it could not run). */
  git: (top, args) => {
    const env = gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' })
    const options = { cwd: top, env, encoding: 'utf8', maxBuffer: MAX_GIT_BYTES, stdio: ['ignore', 'pipe', 'ignore'] }
    const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], options)
    return { status: ran.error ? null : ran.status, stdout: ran.stdout ?? '' }
  },
})

// ── the shape ────────────────────────────────────────────────────────────────
const isRelPath = (path) =>
  typeof path === 'string' && path !== '' && path.length <= 4096 && !HIDDEN.test(path) && !isAbsolute(path) &&
  path.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
const isFileEntry = (entry) =>
  entry !== null && typeof entry === 'object' && Object.keys(entry).join() === 'path,sha256' && isRelPath(entry.path) &&
  HEX64.test(entry.sha256)
const isText = (value, shape) => typeof value === 'string' && shape.test(value)
const isOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key)
const isCount = (n) => Number.isSafeInteger(n) && n >= 0
/** The id of a stored record: the first 12 hex of the sha256 of its line (what `append` returns). */
export const recordId = (line) => sha256(line).slice(0, 12)
const STORE = { chained, appendChained, storeName, isRecord } // for check-records-next.mjs, the 1.9.0 store
/** Both stores' records as [{ record, line }]: check-records-next.mjs's readBoth. */
export const readAll = (system = SYSTEM) => readBoth(system, STORE)
export const logKeeper = (system = SYSTEM) => keeper(system, STORE)
export const logName = (system = SYSTEM) => logPrefix(system, STORE)
/** True when `value` is a record of the shape at the top of this file, with exactly its keys. */
export function isRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (!KEYS.every((key) => isOwn(value, key))) return false
  if (Object.keys(value).some((k) => !KEYS.includes(k) && !OPTIONAL.includes(k))) return false
  if (!isOptionalOk(value)) return false
  const run = value.kind === 'full-run'
  if (run && (value.story !== null || value.epic === null || !FULL_RUN.includes(value.what))) return false
  const { v, time, kind, story, epic, commit, clean, files, exit, signal, ranS, lease, what, argv } = value
  return v === 1 && isText(time, TIME) && !Number.isNaN(Date.parse(time)) && ALL_KINDS.includes(kind) &&
    (story === null || isText(story, STORY)) && (epic === null || isText(epic, FOLDER)) && isText(commit, COMMIT) &&
    typeof clean === 'boolean' && Array.isArray(files) && files.length <= MAX_FILES && files.every(isFileEntry) &&
    isCount(exit) && (signal === null || isText(signal, SIGNAL)) && typeof ranS === 'number' && Number.isFinite(ranS) &&
    ranS >= 0 && (lease === null || isText(lease, UUID)) && isText(what, WHAT) && isText(argv, HEX64)
}

// ── the store ────────────────────────────────────────────────────────────────
/** The store's name in the state folder, for the working folder's repo (`suffix`: rerun-records.mjs's own store);
 * throws outside a repo. */
export function storeName(system, suffix = '.jsonl') {
  const id = attempt(() => system.repo(system.cwd()).repo)
  if (typeof id !== 'string' || id === '') throw new Error('the working folder is not in a git repo')
  return `${FOLDER_NAME}/${id}${suffix}`
}
/** The store's lines, `.1` then the file, its chain checked: [{ record, line }]. Throws for a broken chain. `valid`:
 * the shape of a record (rerun-records.mjs passes its own). */
export function chained(state, name, valid = isRecord) {
  const out = []
  let prev = null // null: `.1`'s first line may name a line that is gone
  for (const [n, one] of [`${name}.1`, name].entries()) {
    const bytes = state.read(one) // null when missing; throws for a link, another user's file, a looser mode
    if (bytes === null) continue
    if (n === 1 && prev === null) prev = ZERO
    const lines = bytes.toString('utf8').split('\n')
    for (const [at, line] of lines.entries()) {
      if (line === '' && at === lines.length - 1) continue
      const value = Buffer.byteLength(line) > MAX_LINE ? null : attempt(() => JSON.parse(line))
      const { prev: named, ...record } = value !== null && typeof value === 'object' ? value : {}
      if (!isText(named, HEX64) || (prev !== null && named !== prev) || !valid(record)) {
        throw new Error(`the check records' chain is broken at ${one.split('/').at(-1)} line ${at + 1}`)
      }
      prev = sha256(line)
      out.push({ record, line })
    }
  }
  return out
}
/** Takes the store's lock: the release function. Throws when it is not free within LOCK_MS. */
function lock(state, name, system) {
  const lockName = name.replace(/\.jsonl$/, '.lock')
  const path = join(state.path, lockName)
  const until = Date.now() + LOCK_MS
  for (;;) {
    if (saveOnce(state, lockName, `${process.pid}\n`)) return () => attempt(() => unlinkSync(path))
    const stat = lstatSync(path, { throwIfNoEntry: false })
    const stale = stat?.isFile() && stat.uid === system.uid && Date.now() - stat.mtimeMs > STALE_MS
    if (stale) attempt(() => unlinkSync(path))
    else if (Date.now() > until) throw new Error('the check records are locked by another run')
    else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
  }
}
/** Adds a record of the working folder's repo: the sha256 of its stored line. Throws why it cannot (a link, another
 * user's file, a looser mode, a broken chain). */
export function append(record, system = SYSTEM) {
  if (!isRecord(record)) throw new Error('the record is not of the record shape')
  if (Buffer.byteLength(`${JSON.stringify({ ...record, prev: ZERO })}\n`) > MAX_LINE) {
    throw new Error(`the record is over 1 MiB (${record.files.length} files)`)
  }
  return writeRecord(record, system, STORE)
}
/** Adds a checked record to the store `name` (storeName) with its lock, size limit and chain: the sha256 of its stored
 * line. Throws why it cannot, and what `check(lines)` (given the store's [{ record, line }] under the lock) throws. */
export function appendChained(record, system, name, valid, check = (lines) => lines) {
  const probe = Buffer.byteLength(`${JSON.stringify({ ...record, prev: ZERO })}\n`)
  if (probe > MAX_LINE) throw new Error('the record is over 1 MiB')
  const state = openState(system)
  const release = lock(state, name, system)
  try {
    const last = check(chained(state, name, valid)).at(-1) // a use-once rule (review-store.mjs) judged under the lock
    const path = join(state.path, name)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    // one kept: the file moves aside before a line that would take it past the limit (a link or another user's file
    // is never moved: appendLine refuses it below)
    const full = stat?.isFile() && stat.size + probe > (system.maxStoreBytes ?? MAX_STORE)
    if (full && stat.uid === system.uid && (stat.mode & 0o177) === 0) {
      renameSync(path, `${path}.1`)
    }
    const stored = { ...record, prev: last === undefined ? ZERO : sha256(last.line) }
    appendLine(state, name, stored)
    return sha256(JSON.stringify(stored))
  } finally {
    release()
  }
}
/** The records of the working folder's repo, oldest first, that fit `filter`. See the top of this file. */
export function read(filter = {}, system = SYSTEM) {
  const fits = (value) => ['kind', 'story', 'epic'].every((key) => filter[key] === undefined ||
    value[key] === filter[key])
  return readAll(system).map((one) => one.record).filter(fits)
}

// ── the rules the gates share ────────────────────────────────────────────────
/** True for a test or check file: the kit's rule, or one of `patterns` (checks.testFiles). */
export function isTestFile(path, patterns = []) {
  if (typeof path !== 'string') return false
  return TEST_FILE.test(path) || (Array.isArray(patterns) && patterns.some((pattern) => matchesPath(pattern, path)))
}
/** True when the record's commit is `tip`, or an ancestor of `tip` and every path changed since is under allowPaths. */
export function covers(record, tip, allowPaths, repo, system = SYSTEM) {
  try {
    if (!COMMIT.test(record?.commit ?? '') || typeof tip !== 'string' || !isCommitName(tip)) return false
    const opened = openRepo(repo)
    if (!opened.ok) return false
    const git = (...args) => system.git(opened.top, args)
    const resolved = git('rev-parse', '--verify', `${tip}^{commit}`)
    const at = resolved.stdout.trim()
    if (resolved.status !== 0 || !COMMIT.test(at)) return false
    if (at === record.commit) return true
    if (git('merge-base', '--is-ancestor', record.commit, at).status !== 0) return false
    const diff = git('diff', '--name-only', '--no-renames', '-z', record.commit, at, '--')
    if (diff.status !== 0) return false
    const folders = (Array.isArray(allowPaths) ? allowPaths : []).filter((one) => typeof one === 'string' && one !== '')
      .map((one) => (one.endsWith('/') ? one : `${one}/`))
    return diff.stdout.split('\0').filter(Boolean).every((path) => folders.some((folder) => path.startsWith(folder)))
  } catch {
    return false
  }
}

// ── writing a record (broker.mjs run --record) ───────────────────────────────
/** null when --record, --story and --epic are good together, else what is wrong. */
export function askProblem({ record, story, epic }) {
  if (record === undefined) return story === undefined && epic === undefined ? null : '--story and --epic need --record'
  if (!KINDS.includes(record)) return `--record must be ${KINDS.join(', ')}`
  if (story !== undefined && !STORY.test(story)) return '--story must be a story id, <epic>.<n> with an optional letter'
  if (epic !== undefined && !FOLDER.test(epic)) return '--epic must be an epic folder name: letters, digits, . _ and -'
  if (NEEDS_STORY.includes(record) && story === undefined) return `--record ${record} needs --story`
  if (!NEEDS_STORY.includes(record) && epic === undefined) return `--record ${record} needs --epic`
  return null
}
/** The epic folder of a story: the one `docs/epics/<NN>-*` folder of its epic number, else null. */
function epicOf(story, top) {
  const number = Number(STORY.exec(story)[1])
  const found = (attempt(() => readdirSync(join(top, 'docs', 'epics'), { withFileTypes: true }), []) ?? [])
    .filter((entry) => entry.isDirectory() && FOLDER.test(entry.name))
    .filter((entry) => Number(/^(\d+)-/.exec(entry.name)?.[1]) === number)
  return found.length === 1 ? found[0].name : null
}
const NOTE = /^:(?:000000|100644) (?:000000|100644) \S+ \S+ [AMD]\0docs\/epics\/[^\0]+\.(?:md|jsonl|txt)$/
/** True when `to` is ahead of `from` by at most 100 commits, none a merge or empty, each touching only notes: plain Markdown,
 * JSONL or text files under docs/epics. Each commit is read by itself, so a change taken back again still counts. */
function onlyNotes(top, from, to, system) {
  if (system.git(top, ['merge-base', '--is-ancestor', from, to]).status !== 0) return false
  const list = system.git(top, ['rev-list', '--parents', '--max-count=101', `${from}..${to}`])
  const commits = list.stdout.split('\n').filter(Boolean).map((line) => line.split(' '))
  if (list.status !== 0 || commits.length === 0 || commits.length > 100) return false
  return commits.every((ids) => {
    if (ids.length !== 2) return false
    const diff = system.git(top, ['diff-tree', '-r', '--raw', '--no-renames', '--no-commit-id', '-z', ids[0], '--'])
    const parts = diff.stdout.split('\0').slice(0, -1) // pairs: modes and status, then the path
    return diff.status === 0 && parts.length > 0 && parts.length % 2 === 0 &&
      parts.every((part, at) => at % 2 === 1 || NOTE.test(`${part}\0${parts[at + 1]}`))
  })
}
/** HEAD, its branch (null: detached) and whether the work tree is clean, or null when git cannot say. With `since` (an
 * earlier answer), commit is since's when HEAD is on the same branch and moved on by notes commits only. */
export function headState(top, system, since = null) {
  const head = system.git(top, ['rev-parse', '--verify', 'HEAD^{commit}'])
  let commit = head.stdout.trim()
  if (head.status !== 0 || !COMMIT.test(commit)) return null
  const ref = system.git(top, ['symbolic-ref', '--quiet', 'HEAD'])
  const branch = ref.status === 0 ? ref.stdout.trim() : ref.status === 1 ? null : undefined
  const kept = since !== null && commit !== since.commit && branch !== undefined && branch === since.branch &&
    onlyNotes(top, since.commit, commit, system)
  if (kept) commit = since.commit
  return { commit, branch, clean: treeClean(top, system) === true } // work-state.mjs: the token log is excused
}
/** Each word that names a regular file inside `top` (no link on its path), relative, sorted, at most 2000. */
export function filesOf(words, cwd, top) {
  const [realTop, realCwd, out] = [realpathSync(top), realpathSync(cwd), new Map()]
  for (const word of new Set(words)) {
    if (typeof word !== 'string' || word === '' || word.length > 4096 || HIDDEN.test(word)) continue
    const path = resolve(realCwd, word)
    const stat = attempt(() => lstatSync(path))
    if (!stat?.isFile() || attempt(() => realpathSync(path)) !== path) continue // a link, or a link on the way
    const rel = relative(realTop, path)
    if (rel === '' || isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`)) continue
    const posix = rel.split(sep).join('/')
    if (!isRelPath(posix) || out.has(posix)) continue
    const bytes = attempt(() => readFileSync(path))
    if (bytes !== null) out.set(posix, sha256(bytes))
  }
  return [...out.keys()].sort().slice(0, MAX_FILES).map((path) => ({ path, sha256: out.get(path) }))
}
/** The facts at the start of a recorded run: { record, top } (all but exit, signal, ranS, lease), or { why }. */
export function begin(asked, system = SYSTEM) {
  try {
    const opened = openRepo(system.cwd())
    if (!opened.ok) return { why: 'the working folder is not in a git repo' }
    const at = headState(opened.top, system)
    if (at === null) return { why: 'git cannot read HEAD' }
    const story = asked.story ?? null
    const record = {
      v: 1, time: new Date(system.wall()).toISOString(), kind: asked.record, story,
      epic: asked.epic ?? (story === null ? null : epicOf(story, opened.top)), commit: at.commit, clean: at.clean,
      files: filesOf(asked.command, system.cwd(), opened.top), exit: 0, signal: null, ranS: 0, lease: null,
      what: asked.what,
      argv: sha256(asked.command.join('\0')),
    }
    return { record, top: opened.top, at }
  } catch (error) {
    return { why: why(error) }
  }
}
/** Writes the record of a run that ended: the sha256 of its stored line, or null. See the top of this file. */
export function finish(started, code, ended, system = SYSTEM) {
  const fail = (text) => (system.err(`broker: check record not written (${safeText(text).slice(0, 300)})\n`), null)
  if (started.why !== undefined) return fail(started.why)
  if (ended === null) return fail('the command did not run')
  try {
    const now = headState(started.top, system, started.at)
    const clean = started.record.clean && now !== null && now.clean && now.commit === started.record.commit
    const lease = typeof ended.lease === 'string' && UUID.test(ended.lease) ? ended.lease : null
    const signal = typeof ended.signal === 'string' && SIGNAL.test(ended.signal) ? ended.signal : null
    const ranS = Number.isFinite(ended.ranS) && ended.ranS >= 0 ? Math.round(ended.ranS) : 0
    const kept = ended.log === undefined ? {} : { log: ended.log, summary: ended.summary ?? null }
    return append({ ...started.record, clean, exit: isCount(code) ? code : 1, signal, ranS, lease, ...kept }, system)
  } catch (error) {
    return fail(why(error))
  }
}
/** The paths a fail-before run may leave untracked or changed: the one test file its command names (the kit's rule or
 * the default branch's checks.testFiles), else none. */
function untrackedAllowed(asked, top, system) {
  if (asked.record !== 'fail-before') return []
  const patterns = attempt(() => readDefaultChecks(top).checks?.testFiles, []) ?? []
  const tests = (attempt(() => filesOf(asked.command, system.cwd(), top), []) ?? [])
    .filter((file) => isTestFile(file.path, patterns))
  return tests.length === 1 ? [tests[0].path, ...broughtIn(asked.command, top, (p) => isTestFile(p, patterns), system)] : []
}
function unitBelowTop(argv, cwd, top) { // top, when argv is a unit command in a form unit-match.mjs counts, run below it
  const read = attempt(() => realpathSync(cwd) !== realpathSync(top)) ? readCommitSettings('HEAD', top) : null
  const texts = read?.ok ? [read.settings.commands.unitAll, read.settings.commands.unitShared].filter(Boolean) : []
  return texts.some((text) => unitArgvs(text, attempt(() => poolStacks(top, (...args) => SYSTEM.git(top, args)), []))
    .has(sha256(argv.join('\0')))) ? top : null
}
/** The refusal for unfinished work, begin, run(system with `ended`), the skip check, finish; the exit code. */
export async function recorded(asked, given, run) {
  const system = { git: SYSTEM.git, maxStoreBytes: MAX_STORE, ...given }
  const [, script, word] = asked.command ?? []
  if (asked.record === 'fail-before' && asked.what === PROBED && (word !== 'probe' ||
    basename(String(script)) !== 'fail-before.mjs')) {
    return system.err(`broker: refused: --what ${PROBED} is fail-before.mjs's own label\n`), 2
  }
  if (MERGE_OWN.includes(asked.what)) {
    return system.err(`broker: refused: --what ${asked.what} is merge-check.mjs's own label\n`), 2
  }
  const opened = openRepo(system.cwd())
  const root = opened.ok ? unitBelowTop(asked.command, system.cwd(), opened.top) : null
  if (root !== null) return system.err(`broker: refused: the unit suite counts only from the top folder; run it from ${safeText(root)}\n`), 1
  const stuck = opened.ok ? workState(opened.top, { allow: untrackedAllowed(asked, opened.top, system) }) : null
  if (stuck !== null) return system.err(`broker: refused: ${stuck}; finish it, then run again\n`), 1
  const started = begin(asked, system)
  const skips = started.why === undefined ? skipCheck({ top: started.top, commit: started.record.commit,
    epic: started.record.epic, of: asked.record, env: system.env?.() ?? {} }) : null
  let ended = null
  const off = system.env?.().SAEN_BROKER === 'off'
  const env = skips === null ? given.env : () => ({ ...(given.env?.() ?? {}), ...skips.env() })
  let code = await run({ ...given, env, ended: (facts) => (ended = { ...facts, ...(off ? { lease: null } : {}) }) })
  const checked = skips?.finish(ended === null ? null : code) ?? null
  const verdict = ended === null ? null : checked // a command that did not run: no record, no skip line
  if (verdict?.state === 'refused' && code === 0) code = 1
  const record = finish(started, code, ended, system)
  if (record !== null) system.err(`broker: record ${record.slice(0, 12)}\n`) // recordId of the stored line
  const facts = { of: asked.record, record, commit: started.record?.commit }
  for (const line of verdict === null ? [] : closeSkips(verdict, facts, system)) system.err(`${line}\n`)
  return code
}

// ── the command line ─────────────────────────────────────────────────────────
/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  const [command, ...rest] = args
  const filter = {}
  const bad = (text) => (system.err(`${NAME}: ${text}\n${USAGE}\n`), 2)
  if (command !== 'list') return bad('the command must be list')
  const shapes = { '--kind': (v) => ALL_KINDS.includes(v), '--story': (v) => STORY.test(v),
    '--epic': (v) => FOLDER.test(v) }
  for (let at = 0; at < rest.length; at += 2) {
    const [option, value] = [rest[at], rest[at + 1]]
    const key = typeof option === 'string' ? option.slice(2) : ''
    if (!Object.hasOwn(shapes, option) || value === undefined || filter[key] !== undefined || !shapes[option](value)) {
      return bad('the arguments are missing, unknown, repeated or badly shaped')
    }
    filter[key] = value
  }
  let [records, skips] = [null, null]
  try {
    records = readAll(system).filter(({ record }) => Object.keys(filter)
      .every((key) => record[key] === filter[key]))
    skips = skipStates(system)
  } catch (error) {
    system.err(`${NAME}: the check records cannot be read: ${safeText(why(error))}\n`)
    return 1
  }
  for (const { record: r, line } of records) {
    const state = skips.get(sha256(line))
    const facts = r.kind === 'release-run' ? `${r.version} ${r.run} ${r.clean ? 'clean' : 'dirty'} result ${r.what}` : `exit ${r.exit} files ${r.files.length} ${r.clean ? 'clean' : 'dirty'}` +
      (r.kind === 'full-run' ? ` result ${r.what}` : '')
    const shown = state === undefined ? 'skips: not checked (no skip line)' : `skips ${state}`
    system.out(`${r.time} ${r.kind} ${safeText(r.story ?? r.epic ?? '-')} ${r.commit.slice(0, 12)} ${facts} ${shown}\n`)
  }
  return 0
}
/** How node started this script: 'file', 'text', 'search', or null when imported. As workers.mjs. */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'search' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') process.exitCode = await main(process.argv.slice(2))
else if (started !== null) {
  const how = 'start this script from its file, by its full name, not from a folder, through stdin or with -e'
  process.exitCode = (process.stderr.write(`${NAME}: ${how}\n${USAGE}\n`), 2)
}
