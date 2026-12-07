#!/usr/bin/env node
// judge-check.mjs: a pull request cannot change the checks that judge it. It names every judge file a branch
// changes, and runs a kit script from the base commit's copy, never from the branch's.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and git only, and `node` for the script that `run` names. It does not fetch.
//
//   node .saen/judge-check.mjs changed --base <commit>
//        lists each judge file that differs between the base and HEAD
//   node .saen/judge-check.mjs run --base <commit> <kit script> [args...]
//        runs the base's copy of a kit script (`.saen/<name>.mjs`, or `<name>.mjs` for short) with the arguments,
//        for example: node .saen/judge-check.mjs run --base origin/main .saen/ratchet.mjs check --base origin/main
//
// Exit codes: 0 passed (changed: no judge file changed; run: the script exited 0), or optIn.judgeFromMain is off at
// the base; 1 a finding (changed lists a judge file) or a refusal (nothing ran), and for run any exit code other
// than 0 that the script gives (it passes through) or a signal; 2 bad arguments, or the script was not started from
// its file but as a folder, through stdin or with -e; 3 the base's settings are in error.
//
// THE DEFAULT BRANCH is the branch the remote's HEAD names (refs/remotes/origin/HEAD), or `main` when there is no
// such ref; the default ref is refs/remotes/origin/<that branch>, the exact ref. A missing default ref is refused.
//
// THE BASE. --base must be a name safe to hand to git (opt-in.mjs's isCommitName, and only letters, digits and
// . _ / ~ ^ -, the first a letter or a digit; otherwise exit 2). It is turned into a full commit id once, and every
// later step uses that id. A name that fits more than one thing is refused. The base must be the default ref's
// commit or one before it (git merge-base --is-ancestor): a commit that only the branch has is refused, with "fetch
// the default branch, or pass a commit on it". So is a shallow clone, whose history is cut short: a CI job must fetch
// the default branch with its history.
//
// THE SWITCH. optIn.judgeFromMain is read from the base's copy of .saen/process.json (readCommitSettings), never
// from HEAD's: a branch cannot turn it off. Settings in error at the base: exit 3. Off: one line, exit 0, and run
// runs nothing.
//
// THE JUDGE FILES are the paths that fit one of these patterns (opt-in.mjs's matchesPath: the whole path, `*`
// inside one part, `**` for any number of parts, letter case not counted):
//   - the base's judgeFiles;
//   - HEAD's judgeFiles, when HEAD's settings are good (HEAD can only add);
//   - these, which no setting removes: .saen/process.json, .saen/process-kit.lock.json, .claude/settings.json,
//     .claude/settings.local.json, and every path the base's lock (.saen/process-kit.lock.json) lists.
// A base lock that is there but cannot be read (not a regular file, not UTF-8 JSON, no `files` object) is refused.
//
// CHANGED. `git diff --no-renames -z --name-status --no-ext-diff --no-textconv` from the base to HEAD's commit
// (committed changes only; the work tree is not read), with no submodule ignored. Each path that fits a judge
// pattern is one line on stdout: `<A|D|M|T> <path>`, with control characters and bytes that are not UTF-8 escaped
// (\xNN, \uNNNN) and a backslash written twice. A rename is its delete and its add; a mode change is M; a type change
// (a file to a link or a submodule) is T. A path that is not UTF-8 cannot be matched, so it is always listed. Any
// line: one more line on stderr and exit 1, so the PR shows it. None: `judge-check: no judge file changed`, exit 0.
//
// RUN. The script must be a path `.saen/<name>.mjs` (letters, digits, `.`, `_`, `-`), or the bare `<name>.mjs`,
// read as `.saen/<name>.mjs`; any other shape is exit 2 with the line "name the kit script as .saen/<file>.mjs". It
// must be a path the base's lock lists (otherwise refused). Every `.saen/<name>.mjs` the base's lock lists is copied from the base's
// tree (git cat-file, never the work tree or the index) into `.saen/` in a new private folder in the temp folder
// (folders 0700, files 0600), so the script's own imports (`./opt-in.mjs`) are the base's too. Each must be a
// regular file in the base (mode 100644 or 100755): a link, a submodule or a missing file is refused, "the base has
// no <path>: nothing ran". Then `node <temp>/.saen/<name>.mjs args...` runs with no shell, in the repo's top folder,
// with this process's environment without git's GIT_* variables, and its input and output are this process's. A kit
// script finds the repo from its working folder, never from where its file is. The exit code is the script's; a
// signal counts as 1. The private folder is removed afterwards, also when the script fails or throws.
//
// WHICH REPO. opt-in.mjs's openRepo chooses it from the working folder; every git command runs in its top folder with
// SAFE_GIT, gitEnv and --no-replace-objects.
//
// WHAT THIS DOES NOT COVER. A kit script that starts another kit script finds it in the repo, with one exception:
// `run .saen/process-kit-check.mjs` runs the base's kit check, and that check starts the quality-floor.mjs next to
// itself, so the base's floor (with the base's opt-in.mjs next to it). Both still read the lock, the settings and the
// files on disk, which are the branch's. Run on a developer's computer, this script and the local gate are the checked-out copies:
// a pull request checked out locally runs its own judge-check.mjs. Only a CI job that runs this script from the
// default branch's copy really judges a pull request by main. It judges committed changes, not the work tree. A
// script killed by SIGKILL, or this process killed, can leave its private folder in the temp folder. It trusts the
// `git` and `node` that PATH and the system give, and every process of this user. It runs on Linux and macOS only:
// it needs POSIX file modes.
//
// Importing this file runs nothing. It exports main and SYSTEM, for its tests; a test passes its own system to main.
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, constants, existsSync, fchmodSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, isCommitName, matchesPath, openRepo, readCommitSettings, SAFE_GIT } from './opt-in.mjs'

const NAME = 'judge-check'
const SETTINGS_FILE = '.saen/process.json'
const LOCK_FILE = '.saen/process-kit.lock.json'
const BUILT_IN = [SETTINGS_FILE, LOCK_FILE, '.claude/settings.json', '.claude/settings.local.json']
const KIT_SCRIPT = /^\.saen\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.mjs$/ // one part under .saen: no / and no ..
const SHORT_SCRIPT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\.mjs$/ // the same name without .saen/
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const BRANCH_PART = /^[A-Za-z0-9._/-]{1,200}$/
// a base name: a commit id, a ref name or HEAD~N; nothing a shell would expand
const BASE_NAME = /^[A-Za-z0-9][A-Za-z0-9._/~^-]{0,255}$/
// a control character, or one that changes how text is shown
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu // eslint-disable-line no-control-regex
const MAX_LOCK = 1024 * 1024
const MAX_GIT_BYTES = 256 * 1024 * 1024
const GIT_TIMEOUT_MS = 120_000
const USAGE = [
  'usage: node .saen/judge-check.mjs changed --base <commit>',
  '       node .saen/judge-check.mjs run --base <commit> <kit script> [args...]',
].join('\n')

// ── the system ───────────────────────────────────────────────────────────────

/** Everything this script asks of the system besides git. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  tmp: () => tmpdir(),
  /** Runs node with a script and its arguments, no shell: { code, signal, error }. */
  runNode: (script, args, cwd) => {
    const ran = spawnSync(process.execPath, [script, ...args], { cwd, env: gitEnv(), stdio: 'inherit', shell: false })
    return { code: ran.status, signal: ran.signal, error: ran.error !== undefined }
  },
})

// ── small helpers ────────────────────────────────────────────────────────────

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(why)
}
class SettingsInError extends Error {}
class BadArguments extends Error {}

const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Text safe to print on one line: a backslash twice, a control or hidden character as \xNN or \uNNNN. */
function escapeText(text) {
  return text.replace(/\\/g, '\\\\').replace(HIDDEN, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

/** A path's bytes as text safe to print: { text, utf8 }. Bytes that are not UTF-8 are written \xNN. */
function escapePath(bytes) {
  try {
    return { text: escapeText(utf8(bytes)), utf8: true }
  } catch {
    let text = ''
    for (const byte of bytes) text += byte >= 0x20 && byte < 0x7f && byte !== 0x5c ? String.fromCharCode(byte) : `\\x${byte.toString(16).padStart(2, '0')}`
    return { text, utf8: false }
  }
}

/** Runs git in `top` with SAFE_GIT, gitEnv and no replace refs. */
function git(top, args, extra = {}) {
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', ...extra }),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_GIT_BYTES,
  })
  return {
    ok: !ran.error && ran.status === 0,
    status: ran.error ? null : ran.status,
    stdout: ran.stdout ?? Buffer.alloc(0),
    stderr: (ran.stderr ?? Buffer.alloc(0)).toString('utf8'),
  }
}

// ── the arguments ────────────────────────────────────────────────────────────

/** { command, base, script, args }, checked; throws BadArguments. */
function parse(argv) {
  const [command, flag, base, ...rest] = argv
  const bad = () => {
    throw new BadArguments()
  }
  if (command !== 'changed' && command !== 'run') bad()
  if (flag !== '--base' || !isCommitName(base) || !BASE_NAME.test(base)) bad()
  if (command === 'changed') {
    if (rest.length !== 0) bad()
    return { command, base, script: null, args: [] }
  }
  const [given, ...args] = rest
  const script = typeof given === 'string' && SHORT_SCRIPT.test(given) ? `.saen/${given}` : given
  if (typeof script !== 'string' || !KIT_SCRIPT.test(script) || script.includes('..')) {
    throw new BadArguments('name the kit script as .saen/<file>.mjs, a file the base\'s lock lists')
  }
  return { command, base, script, args }
}

// ── the repo, the default ref and the base ───────────────────────────────────

/** The repo's top folder. Refuses unless openRepo and git agree. */
function openTop(system) {
  const { ok, error, top } = openRepo(system.cwd())
  if (ok !== true || typeof top !== 'string' || !isAbsolute(top)) refuse(error || 'the repo cannot be read')
  return top
}

/** The full id that a name gives, peeled to a commit; null when it is none. Refuses a name that fits more than one thing. */
function commitId(top, name) {
  const ran = git(top, ['-c', 'core.warnAmbiguousRefs=true', 'rev-parse', '--verify', '--end-of-options', `${name}^{commit}`])
  const id = ran.ok ? ran.stdout.toString('latin1').trim() : ''
  if (!COMMIT.test(id)) return null
  if (/is ambiguous/.test(ran.stderr)) refuse(`${escapeText(name)} is the name of more than one thing; give the commit's full id`)
  return id
}

/** The default ref (THE DEFAULT BRANCH at the top of this file): { ref, commit }. Refuses when it is missing. */
function defaultRef(top) {
  const asked = git(top, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])
  let ref = 'refs/remotes/origin/main'
  if (asked.ok) {
    const named = asked.stdout.toString('latin1').trim()
    const branch = named.startsWith('refs/remotes/origin/') ? named.slice('refs/remotes/origin/'.length) : ''
    if (!BRANCH_PART.test(branch) || branch.includes('..') || branch === 'HEAD') refuse('refs/remotes/origin/HEAD names a ref this script cannot use')
    ref = named
  }
  const commit = commitId(top, ref)
  if (commit === null) refuse(`the default branch (${ref}) is not in this repo: fetch the default branch, or pass a commit on it`)
  return { ref, commit }
}

/** The base's full id, once it is checked (THE BASE at the top of this file). */
function checkedBase(top, name) {
  const shallow = git(top, ['rev-parse', '--is-shallow-repository'])
  const answer = shallow.stdout.toString('latin1').trim()
  if (!shallow.ok || (answer !== 'true' && answer !== 'false')) refuse('git cannot say whether this clone is shallow')
  if (answer === 'true') refuse('this clone is shallow, so its history is cut short: fetch the default branch with its history')
  const { ref } = defaultRef(top)
  const base = commitId(top, name)
  if (base === null) refuse(`${escapeText(name)} is not a known commit: fetch the default branch, or pass a commit on it`)
  const ancestor = git(top, ['merge-base', '--is-ancestor', base, ref])
  if (ancestor.status === 1) refuse(`${base} is not on the default branch (${ref}): fetch the default branch, or pass a commit on it`)
  if (!ancestor.ok) refuse(`git cannot say whether ${base} is on the default branch (${ref})`)
  return base
}

/** The base's settings. Throws SettingsInError when they are in error. */
function baseSettings(top, base) {
  const { ok, errors, settings } = readCommitSettings(base, top)
  if (ok !== true) throw new SettingsInError(errors.join('; '))
  return settings
}

/** One entry of a commit's tree: { mode, type, oid } or null when the path is not there. */
function treeEntry(top, commit, path) {
  const listed = git(top, ['--literal-pathspecs', 'ls-tree', '-z', '--full-tree', commit, '--', path])
  if (!listed.ok) refuse(`git cannot read ${path} in ${commit}`)
  const text = listed.stdout.toString('latin1')
  if (text === '') return null
  const match = text.match(/^([0-7]{6}) ([a-z]+) ([0-9a-f]{40,64})\t([^\0]*)\0$/)
  if (match === null || match[4] !== path) return null
  return { mode: match[1], type: match[2], oid: match[3] }
}

/** The bytes of a regular file in a commit; null when the path is not there. Refuses a link, a submodule or a folder. */
function regularBlob(top, commit, path, missing) {
  const entry = treeEntry(top, commit, path)
  if (entry === null) {
    if (missing === 'null') return null
    refuse(`the base has no ${path}: nothing ran`)
  }
  if (entry.type !== 'blob' || (entry.mode !== '100644' && entry.mode !== '100755')) {
    refuse(`the base's ${path} is not a regular file (a symbolic link, a submodule or a folder): nothing ran`)
  }
  const blob = git(top, ['cat-file', 'blob', entry.oid])
  if (!blob.ok) refuse(`git cannot read the base's ${path}: nothing ran`)
  return blob.stdout
}

/** The paths the base's lock lists: [] when the base has no lock. Refuses a lock that cannot be read. */
function lockedPaths(top, base) {
  const bytes = regularBlob(top, base, LOCK_FILE, 'null')
  if (bytes === null) return []
  if (bytes.length > MAX_LOCK) refuse(`the base's ${LOCK_FILE} is larger than ${MAX_LOCK} bytes`)
  let lock
  try {
    lock = JSON.parse(utf8(bytes))
  } catch {
    refuse(`the base's ${LOCK_FILE} is not valid UTF-8 JSON`)
  }
  if (!isObject(lock) || !isObject(lock.files)) refuse(`the base's ${LOCK_FILE} has no files object`)
  return Object.keys(lock.files)
}

// ── changed ──────────────────────────────────────────────────────────────────

/** The judge patterns (THE JUDGE FILES at the top of this file). */
function judgePatterns(top, base, settings) {
  const head = readCommitSettings('HEAD', top)
  const added = head.ok === true ? head.settings.judgeFiles : []
  return [...new Set([...BUILT_IN, ...lockedPaths(top, base), ...settings.judgeFiles, ...added])]
}

/** The lines of `git diff --name-status -z`: a list of { status, bytes }. */
function diffEntries(top, base, head) {
  const ran = git(top, [
    'diff', '--no-renames', '-z', '--name-status', '--no-ext-diff', '--no-textconv', '--no-relative', '--ignore-submodules=none',
    '--no-color', base, head, '--',
  ])
  if (!ran.ok) refuse(`git cannot compare ${base} with HEAD`)
  const out = ran.stdout
  const entries = []
  let at = 0
  while (at < out.length) {
    const end = out.indexOf(0, at)
    if (end < 0) refuse('git gave a list of changes that this script cannot read')
    const status = out.subarray(at, end).toString('latin1')
    const pathEnd = out.indexOf(0, end + 1)
    if (pathEnd < 0 || !/^[ADMT]$/.test(status)) refuse('git gave a list of changes that this script cannot read')
    entries.push({ status, bytes: out.subarray(end + 1, pathEnd) })
    at = pathEnd + 1
  }
  return entries
}

function changed(system, top, base, settings) {
  const head = commitId(top, 'HEAD')
  if (head === null) refuse('git cannot read HEAD')
  const patterns = judgePatterns(top, base, settings)
  const listed = []
  for (const { status, bytes } of diffEntries(top, base, head)) {
    const path = escapePath(bytes)
    const fits = !path.utf8 || patterns.some((pattern) => matchesPath(pattern, utf8(bytes)))
    if (fits) listed.push(`${status} ${path.text}`)
  }
  if (listed.length === 0) {
    system.out(`${NAME}: no judge file changed\n`)
    return 0
  }
  for (const line of listed) system.out(`${line}\n`)
  system.err(
    `${NAME}: ${listed.length} judge file${listed.length === 1 ? '' : 's'} changed since ${base}: ` +
      "this change edits what judges it, so it needs the owner's review\n",
  )
  return 1
}

// ── run ──────────────────────────────────────────────────────────────────────

/** Writes `bytes` to a new file (0600) that must not be there, never through a link. */
function writeNew(path, bytes) {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try {
    fchmodSync(fd, 0o600)
    let done = 0
    while (done < bytes.length) done += writeSync(fd, bytes, done, bytes.length - done)
  } finally {
    closeSync(fd)
  }
}

function run(system, top, base, script, args) {
  const locked = lockedPaths(top, base)
  if (!locked.includes(script)) refuse(`the base's ${LOCK_FILE} does not list ${script}, so it is not a kit script: nothing ran`)
  const copies = locked.filter((path) => KIT_SCRIPT.test(path) && !path.includes('..'))
  // every copy is read before anything is written, so a refusal leaves nothing behind
  const files = copies.map((path) => ({ path, bytes: regularBlob(top, base, path, 'refuse') }))

  const folder = mkdtempSync(join(system.tmp(), 'saen-judge-'))
  try {
    chmodSync(folder, 0o700)
    const saen = join(folder, '.saen')
    mkdirSync(saen, { mode: 0o700 })
    chmodSync(saen, 0o700)
    for (const { path, bytes } of files) writeNew(join(folder, path), bytes)
    system.err(`${NAME}: running ${script} from ${base}\n`)
    const { code, signal, error } = system.runNode(join(folder, script), args, top)
    if (error) {
      system.err(`${NAME}: node could not be started\n`)
      return 1
    }
    if (signal) {
      system.err(`${NAME}: ${script} was stopped by ${signal}\n`)
      return 1
    }
    return typeof code === 'number' ? code : 1
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

// ── the command line ─────────────────────────────────────────────────────────

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(argv, system = SYSTEM) {
  const err = (text) => system.err(`${NAME}: ${escapeText(text)}\n`)
  let asked
  try {
    asked = parse(argv)
  } catch (error) {
    err(error.message || 'the arguments are missing, unknown or badly shaped') // never a value
    system.err(`${USAGE}\n`)
    return 2
  }
  const { command, script, args } = asked
  try {
    const top = openTop(system)
    const base = checkedBase(top, asked.base)
    const settings = baseSettings(top, base)
    if (settings.optIn.judgeFromMain !== true) {
      system.out(`${NAME}: optIn.judgeFromMain is off at the base ${base}, so ${command === 'run' ? 'nothing ran' : 'nothing was checked'}\n`)
      return 0
    }
    if (command === 'changed') return changed(system, top, base, settings)
    return run(system, top, base, script, args)
  } catch (error) {
    if (error instanceof SettingsInError) {
      err(`refused: the base's ${SETTINGS_FILE} is in error: ${error.message}`)
      return 3
    }
    if (error instanceof Refusal) err(`refused: ${error.message}`)
    else err(`an error: ${error instanceof Error ? error.message : String(error)}`)
    return 1
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it (`node <folder>`, or `node x` for
 * x.js); null when it was not started but imported. (As in local-gate.mjs.)
 */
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
if (started === 'file') {
  process.exitCode = await main(process.argv.slice(2))
} else if (started !== null) {
  process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`)
  process.exitCode = 2
}
