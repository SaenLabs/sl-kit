#!/usr/bin/env node
// fail-before.mjs: the fail-before run by one command. Each test file the epic added or changed is run on its own
// against the merge base, in a worktree of the base that holds only that file of the epic, through the broker with
// `--record fail-before`.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts git, `node broker.mjs run` (the broker beside this file) with the given command,
// and /bin/bash with the default branch's commands.worktreeSetup; never a shell with any other text.
//
//   node .saen/fail-before.mjs run --epic <folder> [--base <branch>] [--all] [--backfill <file> --mutation <patch>]...
//       -- <command with {file}> [args]
//   node .saen/fail-before.mjs --help
//
// Exit codes: 0 every file run was proven (failed on the base, moved, split or backfilled), skipped, or passed and is
// listed in stricter-tests.json, or no test file added or changed; 1 another file passed on the base, was not proven,
// did not run or was not brought in, the setup failed, a stop by a signal, or a refusal (nothing made); 2 usage; 3
// settings in error. BACKFILL: each --backfill file (a test file added or changed) is run with its --mutation patch, a
// file of docs/epics/<folder>/ at HEAD, brought into the base worktree (fail-before-moves.mjs BACKFILL).
//
// THE COMMAND. `{file}` stands in the command exactly once, as a word of its own; no other word holds it. The words
// are started from a list, with no shell: `{file}` becomes the test file's full path in the base worktree (one word,
// whatever spaces or a leading dash its name has), so the record's `files` names that one test file.
// WHICH FILES. The base is the merge base of HEAD and the default ref (origin/HEAD's target, origin/main,
// origin/master, main, master: the first that resolves, as check-gate.mjs reads it), or the PR's base `--base` names
// when pr-base.mjs takes it (another epic's integration branch on origin); else a first line says why not. The files
// added or changed in base..HEAD that fit the kit's test-file rule (check-records.mjs isTestFile, with the default
// refs' checks.testFiles) are brought in from HEAD's commit, never from the work tree: an added file is written, a
// changed one is written over the base's copy (the epic's version of the test on the base's code). Source is not, nor
// a helper unless the probe finds it missing (below). A file that is a symbolic link or a submodule in HEAD is not
// brought in, and is named. A test file with uncommitted changes refuses the run before anything is made (exit 1).
// SKIPPED. A file whose newest fail-before record of the epic on the base names it alone (among its test files) with
// its sha256 at HEAD, and is a proof (below), is skipped and said; `--all` runs it again.
// MADE STRICTER. A changed test file that passes on the base counts when HEAD's stricter-tests.json lists it; a new one
// never does, and a list in error refuses the run (stricter-tests.mjs). The last lines name each file that passed.
// THE PROOF. The broker runs `node <this file> probe <path> --head=<HEAD> ... -- <command>` (what PROBED,
// check-records.mjs; fail-before-moves.mjs THE PROBE), which runs the command, passes its output on, and ends with
// exit 1 only when the command ended with exit 1 and its output (colour codes left out) names the file (its path or
// its file name) and no module it missed is a package, at neither commit or on the base; 4 moved and 5 a part of a
// split (not run: no proof needed); 6 a backfill proven; 7 a helper missing; exit 0 when the command passed; the
// command's signal again; 127 when it could not start; else exit 3, `not proven`, with one line on stderr. The PR rule
// takes a PROBED record with exit 1 or 6 (with its patch) as proof, and 4 or 5 only when git at the PR's base and head
// holds the move or split (fail-before-moves.mjs provenBy); this run takes the record's word (claimedBy).
// THE RUN. A new private folder (mkdtemp in the temp folder, 0700) holds the base worktree (detached, no git hooks).
// commands.worktreeSetup of the default ref's settings, when set, runs once there before the first file
// (/bin/bash -c, no input); when it fails nothing is recorded, exit 1. Then each file in turn is copied in (and taken
// out again after its run, so the base worktree holds only that one: 110.12) and run with
// `node <this folder>/broker.mjs run --record fail-before --epic <folder> --what 'fail-before probed' -- node <this
// file> probe <path> ... -- <command>` in the worktree, the environment without GIT_*. On exit 7 the helpers it names
// are brought in from HEAD and the file is run again (at most 8 runs). THE LIMIT (1.9.8): each run goes through
// fail-before-limit.mjs runLimited with the default refs' failBefore.fileMinutes (rules-198.mjs; 10 when missing): a
// run over it, or stopped by a signal, is `not proven (limit)` or `not proven (stopped by <signal>)`, whatever its
// exit. Else the record the broker wrote last decides: a
// proof `failed on the base` (or moved, split, backfill); exit 0 `passed on the base`; no record, a signal or exit
// 126 and over `did not run`; any other exit `not proven` (never a failing test). After each run the base worktree is
// put back to the base commit (git reset --hard, git clean -fd: ignored files, such as what commands.worktreeSetup
// installed, are kept), so what one file's run left behind never stops the next. One line a file, then a total. A run
// that runs no file ends with `fail-before: ran no file: <why>` (no test file added or changed; every file skipped, with
// the count; the files not brought in), its exit code unchanged (1.9.8, story 119.19).
// UNFINISHED WORK (work-state.mjs): in the caller's tree, before anything is made, a merge, rebase, am, cherry-pick
// or revert not finished, or a tree not clean, refuses the run (exit 1): `fail-before: refused: <line>; finish it,
// then run again`. In the base worktree the broker refuses the same, except that the one test file brought in may be
// untracked or changed, and its helpers and patch untracked (fail-before-moves.mjs broughtIn). No skip check runs
// here: a file skipped on the base exits 0, `passed on the base`.
// THE END. The worktree and the folder are removed: at the end, after a failure, and after SIGINT, SIGTERM or SIGHUP
// (passed on to the run going, which ends first; no later file is run). Only the folder it made is removed; when it
// cannot be, one line names it. The caller's work tree, index and branch are not changed.
// Importing this file runs nothing. It exports SYSTEM, main and probe; a test passes its own system.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { StringDecoder } from 'node:string_decoder'
import { isTestFile, PROBED, read as readRecords, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { claimedBy, EXITS, helpersFrom, probe as probeOf, probeWords } from './fail-before-moves.mjs'
import { gitEnv, openRepo, readCommitSettings, readDefaultChecks, SAFE_GIT } from './opt-in.mjs'
import { commitOf, defaultCommit, prBase } from './pr-base.mjs'
import { runLimited } from './fail-before-limit.mjs'
import { readDefaultRelease } from './rules-198.mjs'
import { safeText } from './run-ledger.mjs'
import { entryOf, passedLines, stricterPaths } from './stricter-tests.mjs'
import { workState } from './work-state.mjs'

const NAME = 'fail-before'
const USAGE = 'usage: node .saen/fail-before.mjs run --epic <folder> [--base <branch>] [--all] [--backfill <file> ' +
  '--mutation <patch>]... -- <command with {file}> [args]'
const HERE = dirname(fileURLToPath(import.meta.url))
const FILE_WORD = '{file}'
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const NOT_PROVEN = 3
const SAID = { 1: 'failed on the base (exit 1)', [EXITS.moved]: 'moved: no proof needed', [EXITS.split]: 'a part of ' +
  'a split test file: no proof needed', [EXITS.backfill]: 'backfill: passes on the base, fails with its mutation' }
const MAX_GIT_BYTES = 256 * 1024 * 1024
const why = (error) => (error instanceof Error ? error.message : String(error))
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const short = (sha) => String(sha).slice(0, 12)
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

/** What this script reaches outside itself. A test passes its own. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  env: () => process.env,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  tmp: () => tmpdir(),
  broker: join(HERE, 'broker.mjs'),
  /** git in `top` from a list of arguments, hooks off: { status, stdout } (a Buffer when `binary`). */
  git: (top, args, binary = false) => {
    const env = gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' })
    const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, '-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: top, env, encoding: binary ? 'buffer' : 'utf8', maxBuffer: MAX_GIT_BYTES, stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: ran.error ? null : ran.status, stdout: ran.stdout ?? (binary ? Buffer.alloc(0) : '') }
  },
  /** Starts a program from a list of words, no shell, no input: a promise of { code, signal, error }. */
  run: (program, args, cwd, env, onChild) => new Promise((done) => {
    let child
    try {
      child = spawn(program, args, { cwd, env, shell: false, stdio: ['ignore', 'inherit', 'inherit'] })
    } catch (error) {
      return done({ code: null, signal: null, error: why(error) })
    }
    onChild(child)
    child.on('error', (error) => done({ code: null, signal: null, error: why(error) }))
    child.on('close', (code, signal) => done({ code, signal, error: null }))
  }),
  /** Starts a program from a list of words, no shell, no input, its output passed on and shown to `look`. */
  pipe: (program, args, look) => new Promise((done) => {
    let child
    try {
      child = spawn(program, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      return done({ code: null, signal: null, error: why(error) })
    }
    for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
      const text = new StringDecoder('utf8')
      from.on('data', (chunk) => (to.write(chunk), look(text.write(chunk), from)))
    }
    child.on('error', (error) => done({ code: null, signal: null, error: why(error) }))
    child.on('close', (code, signal) => done({ code, signal, error: null }))
  }),
  kill: (signal) => process.kill(process.pid, signal),
  records: (filter, cwd) => readRecords(filter, { ...RECORDS_SYSTEM, cwd: () => cwd }),
  onSignals: (handler) => {
    SIGNALS.forEach((name) => process.on(name, handler))
    return () => SIGNALS.forEach((name) => process.off(name, handler))
  },
})

class Stop extends Error {
  constructor(exit, message) {
    super(message)
    this.exit = exit
  }
}

// ── the arguments ────────────────────────────────────────────────────────────
/** { help } or { epic, all, command }; throws Stop(2) when they are badly shaped. */
function parse(args) {
  if (args.length === 1 && ['--help', '-h', 'help'].includes(args[0])) return { help: true }
  const bad = (text) => new Stop(2, text)
  if (args[0] !== 'run') throw bad('the command must be run')
  const asked = { epic: undefined, base: undefined, all: false, command: [], backfill: new Map() }
  let at = 1
  for (; at < args.length && args[at] !== '--'; at++) {
    if (args[at] === '--all' && !asked.all) asked.all = true
    else if (args[at] === '--epic' && asked.epic === undefined && FOLDER.test(args[at + 1] ?? '')) {
      asked.epic = args[++at]
    }
    else if (args[at] === '--base' && asked.base === undefined && /^[^-]/.test(args[at + 1] ?? '')) {
      asked.base = args[++at]
    } else if (args[at] === '--backfill' && args[at + 2] === '--mutation' && !asked.backfill.has(args[at + 1]) &&
      [args[at + 1], args[at + 3]].every((word) => /^[^-]/.test(word ?? ''))) {
      asked.backfill.set(args[at + 1], args[at + 3])
      at += 3
    }
    else throw bad('the options are --epic <folder name>, --base <branch> and --all, each once, and --backfill ' +
      '<file> --mutation <patch> for each backfilled file, then --')
  }
  if (asked.epic === undefined) throw bad('--epic <folder name> is needed')
  asked.command = args.slice(at + 1)
  if (at >= args.length || asked.command.length === 0 || asked.command[0] === '') {
    throw bad('the command comes after --')
  }
  const exact = asked.command.filter((word) => word === FILE_WORD).length
  const inside = asked.command.filter((word) => word !== FILE_WORD && word.includes(FILE_WORD)).length
  if (exact !== 1 || inside !== 0 || asked.command[0] === FILE_WORD) {
    throw bad(exact === 0 && inside === 0 ? `no ${FILE_WORD} in the test command; in zsh an unquoted ${FILE_WORD} before > is read as a redirection: quote it as '${FILE_WORD}'` : `${FILE_WORD} must stand in the command exactly once, as a word of its own`) // 119.19 DW-7, R34
  }
  return asked
}

// ── git ──────────────────────────────────────────────────────────────────────
function gitOf(top, system) {
  return (...args) => {
    const r = system.git(top, args)
    return { status: r.status, stdout: String(r.stdout) }
  }
}

// ── what to run ──────────────────────────────────────────────────────────────
/** The facts before anything is made; throws Stop. */
function plan(asked, system) {
  const opened = openRepo(system.cwd())
  if (!opened.ok) throw new Stop(1, 'the working folder is not in a git repo')
  const top = opened.top
  const stuck = workState(top)
  if (stuck !== null) throw new Stop(1, `refused: ${stuck}; finish it, then run again`)
  const folder = lstatSync(join(top, 'docs', 'epics', asked.epic), { throwIfNoEntry: false })
  if (!folder?.isDirectory()) throw new Stop(1, `the epic folder docs/epics/${asked.epic} does not exist`)
  const git = gitOf(top, system)
  const head = commitOf(git, 'HEAD')
  if (head === null) throw new Stop(1, 'git cannot read HEAD')
  const main = defaultCommit(git)
  if (main === null) throw new Stop(1, 'no default branch (origin/HEAD, origin/main, origin/master, main, master)')
  const from = prBase({ top, head, asked: asked.base, epic: asked.epic }, system)
  if (from.why !== null) system.out(`${NAME}: ${from.why}\n`)
  const base = from.commit
  if (base === null) throw new Stop(1, `HEAD has no merge base with ${short(main)}`)
  const checks = readDefaultChecks(top, git)
  if (checks.error) throw new Stop(3, `the default branch's settings are in error: ${checks.error}`)
  const patterns = checks.checks.testFiles
  const { error: unset, fileMinutes: minutes } = readDefaultRelease(top) // the default refs' failBefore.fileMinutes (119.11)
  if (unset) throw new Stop(3, `the default branch's settings are in error: ${unset}`)
  let setup = null
  if (git('cat-file', '-e', `${main}:.saen/process.json`).status === 0) {
    const read = readCommitSettings(main, top)
    if (!read.ok) throw new Stop(3, `the default branch's settings are in error: ${read.errors.join('; ')}`)
    // commands is an open group that opt-in.mjs checks but does not keep: its other keys come from the file itself
    const file = attempt(() => JSON.parse(git('cat-file', 'blob', `${main}:.saen/process.json`).stdout))
    const text = file?.commands?.worktreeSetup
    if (text !== undefined && (typeof text !== 'string' || text.trim() === '')) {
      throw new Stop(3, "the default branch's commands.worktreeSetup is not a command")
    }
    setup = text ?? null
  }
  const added = git('diff', '--name-only', '--no-renames', '--diff-filter=AM', '-z', base, head, '--')
  if (added.status !== 0) throw new Stop(1, `git cannot read the files added or changed since ${short(base)}`)
  const tests = added.stdout.split('\0').filter((path) => path !== '' && isTestFile(path, patterns))
  const files = []
  const left = []
  for (const path of tests) {
    const entry = entryOf(git, head, path)
    if (entry === null) throw new Stop(1, `git cannot read ${safeText(path)} in HEAD`)
    if (entry.mode === '120000') left.push(`${safeText(path)}: not brought in: it is a symbolic link`)
    else if (!/^1006[0-7]{2}$/.test(entry.mode)) left.push(`${safeText(path)}: not brought in: it is not a file`)
    else files.push({ path, ...entry })
  }
  if (files.length > 0) {
    const status = system.git(top, ['--literal-pathspecs', 'status', '--porcelain=v1', '-z', '--untracked-files=no',
      '--', ...files.map((f) => f.path)])
    if (status.status !== 0) throw new Stop(1, 'git cannot read the work tree')
    const changed = String(status.stdout).split('\0').filter(Boolean).map((row) => row.slice(3))
    if (changed.length > 0) {
      const named = changed.slice(0, 20).map(safeText).join(', ')
      throw new Stop(1, `refused: test files have uncommitted changes (${named}); commit them, then run again`)
    }
  }
  for (const file of files) {
    const blob = system.git(top, ['cat-file', 'blob', file.oid], true)
    if (blob.status !== 0) throw new Stop(1, `git cannot read ${safeText(file.path)} in HEAD`)
    Object.assign(file, { bytes: blob.stdout, sha256: sha256(blob.stdout) })
  }
  const mutations = new Map()
  for (const [path, patch] of asked.backfill) {
    const entry = patch.startsWith(`docs/epics/${asked.epic}/`) ? entryOf(git, head, patch) : null
    const blob = /^1006[0-7]{2}$/.test(entry?.mode) ? system.git(top, ['cat-file', 'blob', entry.oid], true) : null
    if (!files.some((f) => f.path === path)) throw new Stop(1, `--backfill ${safeText(path)}: not a test file run here`)
    if (blob?.status !== 0) throw new Stop(1, `--mutation ${safeText(patch)}: not a file of docs/epics/${asked.epic}/`)
    mutations.set(path, { path: patch, ...entry, bytes: blob.stdout, mutation: true })
  }
  const stricter = stricterPaths({ top, head, base, epic: asked.epic, paths: files.map((f) => f.path) }, system)
  if (!stricter.ok) throw new Stop(1, `refused: ${stricter.why}`)
  const ctx = { top, base, head, isTest: (path) => isTestFile(path, patterns) }
  return { top, head, base, patterns, setup, files, left, stricter, mutations, ctx, minutes }
}

/** The record that names `path` alone among its test files, with `sum`, on `base`. */
const namesOnly = (record, { path, sha256: sum }, base, patterns) => {
  const files = record.files.filter((f) => isTestFile(f.path, patterns))
  return record.commit === base && files.length === 1 && files[0].path === path && files[0].sha256 === sum
}
const proof = (r, epic) => r.what === PROBED && claimedBy(r, epic) && r.signal === null && r.result === undefined // the PR rule re-checks 4 and 5

// ── the base worktree ────────────────────────────────────────────────────────
/** Makes the private folder and the worktree of the base in it: { folder, tree, ino }; throws Stop. */
function makeBase(facts, system) {
  let folder
  try {
    folder = realpathSync(mkdtempSync(join(system.tmp(), 'saen-fail-before-')))
  } catch (error) {
    throw new Stop(1, `no private folder can be made in the temp folder: ${why(error)}`)
  }
  const made = { folder, tree: join(folder, 'base'), ino: lstatSync(folder).ino, added: false }
  const add = system.git(facts.top, ['worktree', 'add', '--detach', '--quiet', made.tree, facts.base])
  made.added = add.status === 0
  return made
}
/** Removes the worktree and the folder it made, and only those; one line when it cannot. */
function removeBase(made, top, system) {
  const mine = () => {
    const stat = lstatSync(made.folder, { throwIfNoEntry: false })
    return stat !== undefined && stat.isDirectory() && stat.ino === made.ino
  }
  const removed = made.added && system.git(top, ['worktree', 'remove', '--force', '--force', made.tree]).status === 0
  if (mine()) attempt(() => rmSync(made.folder, { recursive: true, force: true }))
  if (made.added && !removed) system.git(top, ['worktree', 'prune'])
  if (mine()) {
    system.err(`${NAME}: the base worktree's folder ${safeText(made.folder)} could not be removed; remove it by hand\n`)
  }
}
/** Writes a file from HEAD into the base worktree; throws why it cannot. No link is followed; only a regular file of
 * the base (a changed test) is written over. */
function bringIn(tree, file) {
  const parts = file.path.split('/')
  let at = tree
  for (const part of parts.slice(0, -1)) {
    at = join(at, part)
    const stat = lstatSync(at, { throwIfNoEntry: false })
    if (stat === undefined) mkdirSync(at, { mode: 0o755 })
    else if (!stat.isDirectory()) throw new Error(`${part} is not a folder in the base`)
  }
  const mode = file.mode === '100755' ? 0o755 : 0o644
  const there = lstatSync(join(tree, file.path), { throwIfNoEntry: false })
  if (there !== undefined && !there.isFile()) throw new Error('it is not a regular file in the base')
  writeFileSync(join(tree, file.path), file.bytes, { flag: there === undefined ? 'wx' : 'w', mode })
}
/** Puts the base worktree back to the base commit; ignored files stay. Throws why it cannot. */
function putBack(tree, system) {
  for (const args of [['reset', '-q', '--hard'], ['clean', '-q', '-f', '-d']]) {
    if (system.git(tree, args).status !== 0) throw new Error(`git ${args[0]} failed`)
  }
}

// ── the run ──────────────────────────────────────────────────────────────────
async function runAll(asked, facts, system) {
  const { top, base, patterns } = facts
  const say = (text) => system.out(`${NAME}: ${text}\n`)
  for (const line of facts.left) say(line)
  if (facts.files.length === 0 && facts.left.length === 0) {
    say(`no test file added or changed since the base ${short(base)}; nothing to run`)
    say('ran no file: no test file added or changed') // 1.9.8 (119.19): a run that runs no file says so last
    return 0
  }
  const listed = () => system.records({ kind: 'fail-before', epic: asked.epic }, top)
  let records
  try {
    records = listed()
  } catch (error) {
    throw new Stop(1, `the check records cannot be read: ${why(error)}`)
  }
  const counts = { failed: 0, kept: 0, passed: 0, unproven: 0, notRun: 0, skipped: 0, left: facts.left.length }
  const todo = []
  for (const file of facts.files) {
    const newest = records.filter((r) => namesOnly(r, file, base, patterns)).at(-1)
    if (!asked.all && newest !== undefined && proof(newest, asked.epic)) {
      say(`${safeText(file.path)}: skipped: it ${newest.exit === 1 ? 'failed' : 'was proven'} on the base at ` +
        `${newest.time} with this content (--all runs it)`)
      counts.skipped++
    } else todo.push(file)
  }
  const passed = []
  let stopped = null
  if (todo.length > 0) {
    let child = null
    const off = system.onSignals((signal) => {
      stopped ??= signal
      attempt(() => child?.kill(signal))
    })
    let made
    try {
      made = makeBase(facts, system)
    } catch (error) {
      off()
      throw error
    }
    try {
      if (!made.added) throw new Stop(1, `git cannot add a worktree of the base ${short(base)}`)
      say(`base ${short(base)} in ${safeText(made.tree)}`)
      say(`each file stops at ${facts.minutes} min (failBefore.fileMinutes of the default branch)`)
      const env = Object.fromEntries(Object.entries(system.env()).filter(([key]) => !key.startsWith('GIT_')))
      const track = (one) => (child = one)
      if (facts.setup !== null && stopped === null) {
        const ran = await system.run('/bin/bash', ['-c', facts.setup], made.tree, env, track)
        if (ran.code !== 0 || stopped !== null) {
          const how = ran.error ?? (ran.signal ? `signal ${ran.signal}` : `exit ${ran.code}`)
          throw new Stop(1, `commands.worktreeSetup failed (${how}); nothing was recorded`)
        }
      }
      const report = join(made.folder, 'helpers.json') // where the probe names the helpers it missed (exit 7)
      for (const file of todo) {
        const brought = [file, ...(facts.mutations.has(file.path) ? [facts.mutations.get(file.path)] : [])]
        let [ran, record, more] = [null, null, []]
        for (let round = 0; round < 8 && stopped === null && (round === 0 || more.length > 0); round++) {
          try {
            brought.push(...more)
            brought.forEach((one) => bringIn(made.tree, one))
          } catch (error) {
            throw new Stop(1, `${safeText(file.path)} cannot be brought in: ${why(error)}`)
          }
          const before = listed().filter((r) => namesOnly(r, file, base, patterns)).length
          const words = asked.command.map((word) => (word === FILE_WORD ? join(made.tree, file.path) : word))
          const args = [system.broker, 'run', '--record', 'fail-before', '--epic', asked.epic, '--what', PROBED, '--',
            process.execPath, fileURLToPath(import.meta.url), 'probe', file.path, ...probeWords({ head: facts.head,
              brought, report }), '--', ...words]
          rmSync(report, { force: true })
          ran = await runLimited({ program: process.execPath, args, cwd: made.tree, env, onChild: track }, facts.minutes) // 119.11
          try {
            putBack(made.tree, system) // the next file's run sees only its own (review L1)
          } catch (error) {
            throw new Stop(1, `the base worktree cannot be put back after ${safeText(file.path)}: ${why(error)}`)
          }
          const mine = attempt(() => listed().filter((r) => namesOnly(r, file, base, patterns)), [])
          record = mine.length > before ? mine.at(-1) : null
          more = record?.exit !== EXITS.helper ? [] : helpersFrom(report, facts.ctx, system)
            .filter((one) => !brought.some((had) => had.path === one.path))
        }
        if (ran === null) break
        const shown = safeText(file.path)
        if (ran.why) counts.unproven++, say(`${shown}: not proven (${ran.why})`) // a limit or a signal is never a proof (119.11)
        else if (record !== null && proof(record, asked.epic)) {
          counts[record.exit === 1 ? 'failed' : 'kept']++
          say(`${shown}: ${SAID[record.exit]}`)
        } else if (record !== null && record.exit === 0 && record.signal === null) {
          counts.passed++
          passed.push(file.path)
          say(`${shown}: passed on the base`)
        } else if (record !== null && record.signal === null && record.exit < 126) {
          counts.unproven++
          say(`${shown}: not proven (exit ${record.exit}): only exit 1 with the file named in the output counts`)
        } else {
          counts.notRun++
          const how = record === null ? `no record was written; the broker ended with ${ran.error ?? (ran.signal
            ? `signal ${ran.signal}` : `exit ${ran.code}`)}` : `exit ${record.exit}${record.signal
            ? `, ${record.signal}` : ''}`
          say(`${shown}: did not run (${how})`)
        }
      }
    } finally {
      removeBase(made, top, system)
      off()
    }
  }
  const run = counts.failed + counts.kept + counts.passed + counts.unproven + counts.notRun
  const notReached = todo.length - run
  say(`${facts.files.length + facts.left.length} test files on the base ${short(base)}: ${counts.failed} failed ` +
    `on the base, ${counts.passed} passed on the base, ${counts.unproven} not proven, ${counts.notRun} did not run, ` +
    `${counts.skipped} skipped, ${counts.left} not brought in${notReached > 0 ? `, ${notReached} not reached` : ''}` +
    `${counts.kept > 0 ? `, ${counts.kept} moved, split or backfilled` : ''}`)
  if (stopped !== null) say(`stopped by ${stopped}; the base worktree is removed`)
  passedLines({ ...facts.stricter, passed, epic: asked.epic }).forEach(say)
  const uncounted = passed.filter((path) => !facts.stricter.counted.has(path)).length
  const bad = uncounted + counts.unproven + counts.notRun + notReached + counts.left
  if (run === 0 && stopped === null) say(`ran no file: ${counts.left === 0 ? `every file skipped (${counts.skipped})` : `${counts.skipped} skipped, ${counts.left} not brought in`}`)
  return bad === 0 && stopped === null ? 0 : 1
}

/** `probe <path> [options] -- <command>`: the proof's exit code (THE PROOF at the top; fail-before-moves.mjs). */
export const probe = (args, system = SYSTEM) => probeOf(args, system, isTestFile)

/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  try {
    if (args[0] === 'probe') return await probe(args, system).catch(() => NOT_PROVEN) // never exit 1 by a fault
    const asked = parse(args)
    if (asked.help) return system.out(`${USAGE}\n`), 0
    return await runAll(asked, plan(asked, system), system)
  } catch (error) {
    if (!(error instanceof Stop)) return system.err(`${NAME}: ${safeText(why(error))}\n`), 1
    system.err(`${NAME}: ${safeText(error.message)}\n${error.exit === 2 ? `${USAGE}\n` : ''}`)
    return error.exit
  }
}
/** How node started this script: 'file', 'text', 'search', or null when imported. As check-records.mjs. */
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
