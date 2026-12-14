#!/usr/bin/env node
// rerun.mjs: after a red full run, re-runs the checks that failed plus the checks the fix touches, so a fix that
// breaks something else is caught without running the full chain again. Each re-run that reaches a verdict writes a
// re-run record (rerun-records.mjs); the PR rule takes a green full run plus a chain of them (check-chain.mjs).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts git, and /bin/bash with the repo's own commands.failureList,
// commands.checksForChange and commands.runChecks (never with any other text). No check name, failure line, folder
// or commit ever reaches a shell: each value goes to a command only as an environment variable.
//
//   node .saen/rerun.mjs [--run <folder>] --since <commit> [--allow-empty] [--epic <folder>]
//
//   --run <folder>      the folder of the red run. It must exist and be a folder, not a symbolic link.
//                       Not needed under the 1.8.5 rules (THE SAVED LIST); needed under the 1.8.4 rules
//   --since <commit>    the commit the red run was on (any name git knows for one commit, checked with isCommitName)
//   --allow-empty       lets an empty failure list through (see FAILURE LIST)
//   --epic <folder>     the epic of the record (docs/epics/<folder>); without it, the one the integration branch names;
//                       with neither, no record is written and a line says why
//
// Exit codes: 0 the re-run passed, or there was nothing to re-run; 1 it failed, or it was refused (nothing ran);
// 2 bad arguments, or the script was not started from its file but as a folder, through stdin or with -e; 3 the fix
// touches a shared file, so nothing ran: run the full chain.
//
// WHEN. Fix the failures, commit the fix, then run the re-run. Unfinished work (a tree not clean, a merge or the
// like) is refused before any command; runChecks gets SAEN_REPORT_DIR and skips are checked (rerun-records.mjs).
//
// THE SETTINGS. The three commands are read from `.saen/process.json` on disk (the work tree's copy, not HEAD's).
// All three are optional for the repo; this script refuses (exit 1), naming the key, when one is missing or blank,
// before anything runs. It refuses too when the settings are in error (opt-in.mjs), or when a command holds {story}
// or {port}, which nothing here fills.
//   commands.failureList      prints the failures of the run in the folder $SAEN_RUN_DIR, one line each:
//                             `<check><TAB><failure line>`. It must exit non-zero when that run is incomplete or
//                             cannot be read, and never print an empty list for a run that did not finish
//   commands.checksForChange  prints the checks that the diff from the commit $SAEN_BASE (a full id) to the work
//                             tree touches, one name a line, or the line `FULL` when the diff touches a shared file
//                             (a line that is `FULL` once white space around it and a leading BOM are dropped, in any
//                             case: `full`, ` FULL` and `Full ` are FULL too, never a check's name)
//   commands.runChecks        runs the checks named in the file $SAEN_FILES, one name a line, and exits 0 when they
//                             all pass
//
// WHAT IT DOES.
//   1. Runs commands.failureList with SAEN_RUN_DIR set to the run folder's full path. Its output is read (at most
//      16 MiB); what it writes to stderr is shown. A non-zero exit is refused: the run may be incomplete.
//   2. Runs commands.checksForChange with SAEN_BASE set to the commit's full id, read in the same way.
//   3. With `FULL` on any line (as above), it runs no check, says to run the full chain, and exits 3.
//   4. Otherwise it writes the failed checks and the touched ones, together, sorted and once each, to a file in a
//      new private folder in the temp folder (folder 0700, file 0600), and runs commands.runChecks with SAEN_FILES
//      set to that file and its output shown. It prints how many checks came from each source. The folder is
//      deleted afterwards. The exit code is the run's: 0 or 1. Any other exit code, or a signal, is printed and
//      counts as 1. With no check at all to re-run, it runs nothing and exits 0.
// Each command runs with /bin/bash -c in the repo's top folder, with no input, and with the caller's environment
// without git's GIT_* variables and the SAEN_* values named here: each command gets only its own.
//
// THE SAVED LIST (the 1.8.5 rules: chain-links.mjs rulesOf, read at HEAD). The epic must be known, and units and
// units-shared green on HEAD's commit (batch-check.mjs --parts units,units-shared); else it refuses. Without --run the
// failed checks come from the list the full check saved (full-check-results.mjs): --since is then the commit of the
// newest full run in HEAD's history (red with a complete list: every check of it; green: none), or the commit of a
// re-run that passed after it (none: they are green by now). commands.checksForChange also gets SAEN_MAP_DIR
// (change-map.mjs). No map, an old one, or no check named for changed code counts as FULL. A re-run that passed adds
// the checks it ran to the links store (chain-links.mjs), which the PR rule needs.
// `SHARED` from commands.checksForChange counts as FULL under both sets of rules: after a full run, a change that every
// screen uses needs a new one.
//
// FAILURE LIST. Only the check names are used; the failure lines are not read. Every line must hold a tab, and the
// check name before it must not be blank, must be at most 1024 characters and must hold no control character (so
// no carriage return). A line that is not so refuses the whole list: nothing runs. The same holds for each line of
// commands.checksForChange (where a tab is a control character). The last line may end without a line break. Output
// that is not UTF-8 is refused. An empty failure list is refused unless --allow-empty is given: a crashed run can
// print nothing and exit 0 when the repo's command is wrong.
//
// WHICH REPO. opt-in.mjs's openRepo chooses it from the working folder; git runs in its top folder with SAFE_GIT and
// gitEnv. A relative --run is read from the working folder.
//
// WHAT THIS DOES NOT COVER. It trusts the repo's three commands: what they print is what runs, and a
// commands.checksForChange that misses a check the fix touches lets that check go unrun. A re-run is never a pass
// record: the local gate (local-gate.mjs) counts only commands.verifyPr on the final commit. It
// trusts the `git`, `node` and `/bin/bash` that PATH and the system give, and every process of this user (the run
// folder can change between the check and the command). A re-run stopped by a signal (Ctrl-C) can leave its
// private folder in the temp folder. It runs on Linux and macOS only: it needs /bin/bash and POSIX file modes.
//
// Importing this file runs nothing. It exports main, parseFailureList and parseChecks, for its tests.
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, constants, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { findMap, isDocument } from './change-map.mjs'
import { newRules } from './check-chain.mjs'
import { appendLink, Doubt, linkOf, newestRun, redStart, unitsLines } from './chain-links.mjs'
import { isTestFile, read } from './check-records.mjs'
import { gitEnv, isCommitName, openRepo, readWorkTreeSettings, SAFE_GIT } from './opt-in.mjs'
import { commandHashes, EPIC, epicOf, recorder, rerunLines, SYSTEM } from './rerun-records.mjs'
import { safeText } from './run-ledger.mjs'

const NAME = 'rerun'
const SETTINGS_FILE = '.saen/process.json'
const KEYS = ['failureList', 'checksForChange', 'runChecks']
const PASSED_IN = ['SAEN_RUN_DIR', 'SAEN_BASE', 'SAEN_FILES', 'SAEN_REPORT_DIR', 'SAEN_MAP_DIR']
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
// a control character, or one that changes how text is shown
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u // eslint-disable-line no-control-regex
const MAX_NAME = 1024
const MAX_OUTPUT = 16 * 1024 * 1024
const MAX_SETTINGS = 1024 * 1024
const GIT_TIMEOUT_MS = 60_000
const USAGE = 'usage: node .saen/rerun.mjs [--run <folder>] --since <commit> [--allow-empty] [--epic <folder>]'

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(why)
}
class BadArguments extends Error {}

const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// ── the arguments ────────────────────────────────────────────────────────────

/** { run, since, allowEmpty }, checked; throws BadArguments. */
function parse(args) {
  const found = {}
  const bad = () => {
    throw new BadArguments()
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--allow-empty') {
      if (found.allowEmpty) bad()
      found.allowEmpty = true
    } else if (arg === '--run' || arg === '--since' || arg === '--epic') {
      const key = arg.slice(2)
      if (Object.hasOwn(found, key) || i + 1 >= args.length) bad()
      found[key] = args[(i += 1)]
    } else {
      bad()
    }
  }
  if (found.run !== undefined && (found.run === '' || HIDDEN.test(found.run))) bad()
  if (!isCommitName(found.since) || (found.epic !== undefined && !EPIC.test(found.epic))) bad()
  return { run: found.run, since: found.since, allowEmpty: found.allowEmpty === true, epic: found.epic }
}

// ── the repo and its settings ────────────────────────────────────────────────

function git(top, args) {
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: GIT_TIMEOUT_MS,
  })
  return { ok: !ran.error && ran.status === 0, stdout: ran.stdout ?? Buffer.alloc(0) }
}

/** The repo's top folder. */
function openTop(cwd) {
  const { ok, error, top } = openRepo(cwd)
  if (ok !== true || typeof top !== 'string' || !isAbsolute(top)) refuse(error || 'the repo cannot be read')
  return top
}

/** The commit's full id; refuses when the name is not exactly one commit. */
function commitOf(top, name) {
  const ran = git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`])
  const id = ran.ok ? ran.stdout.toString('latin1').trim() : ''
  if (!COMMIT.test(id)) refuse('--since does not name a commit in this repo')
  return id
}

/** The settings file on disk, read without following a link (readWorkTreeSettings has already checked it). */
function settingsText(top) {
  let fd
  try {
    fd = openSync(join(top, SETTINGS_FILE), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const bytes = readFileSync(fd)
    if (bytes.length > MAX_SETTINGS) refuse(`${SETTINGS_FILE} is larger than ${MAX_SETTINGS} bytes`)
    return utf8(bytes)
  } catch (error) {
    if (error instanceof Refusal) throw error
    refuse(`${SETTINGS_FILE} cannot be read`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** The three commands from the settings on disk. Refuses, naming the key, when one cannot be used. */
function readCommands(top) {
  const { ok, errors, settings } = readWorkTreeSettings(top)
  if (ok !== true) refuse(`the settings are in error: ${errors.join('; ')}`)
  let value
  try {
    value = JSON.parse(settingsText(top))
  } catch (error) {
    if (error instanceof Refusal) throw error
    refuse(`${SETTINGS_FILE} is not valid JSON`)
  }
  const commands = isObject(value) && isObject(value.commands) ? value.commands : {}
  const found = {}
  for (const key of KEYS) {
    const command = Object.hasOwn(commands, key) ? commands[key] : null
    if (typeof command !== 'string' || command.trim() === '') refuse(`commands.${key} is missing in ${SETTINGS_FILE}`)
    for (const holder of ['{story}', '{port}']) {
      if (command.includes(holder)) refuse(`commands.${key} needs ${holder}, which the re-run cannot fill`)
    }
    found[key] = command
  }
  return { commands: found, settings }
}

/** The run folder's full path; refuses when it is missing, a symbolic link or not a folder. */
function runFolder(cwd, given) {
  const path = resolve(cwd, given)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) refuse('the run folder does not exist')
  if (stat.isSymbolicLink()) refuse('the run folder is a symbolic link')
  if (!stat.isDirectory()) refuse('the run folder is not a folder')
  return path
}

// ── the commands ─────────────────────────────────────────────────────────────

/** The environment of a command: the caller's without GIT_* and SAEN_* values passed in, then `extra`. */
function commandEnv(extra) {
  const env = gitEnv()
  for (const name of PASSED_IN) delete env[name]
  return { ...env, ...extra }
}

/** How a command ended, in words. */
const ending = (ran) => (ran.signal ? `signal ${ran.signal}` : `exit ${ran.status}`)

/** Runs a command whose output is read: its stdout as bytes. Refuses when it fails or prints too much. */
function readCommand(top, key, extra) {
  const ran = spawnSync('/bin/bash', ['-c', key.command], {
    cwd: top,
    env: commandEnv(extra),
    stdio: ['ignore', 'pipe', 'inherit'],
    maxBuffer: MAX_OUTPUT,
    shell: false,
  })
  if (ran.error?.code === 'ENOBUFS') refuse(`commands.${key.name} printed more than 16 MiB; no check was run`)
  if (ran.error) refuse(`commands.${key.name} could not be started with /bin/bash; no check was run`)
  if (ran.status !== 0) refuse(`commands.${key.name} failed (${ending(ran)}); no check was run`)
  return ran.stdout
}

/** The lines of a command's output: UTF-8, the last line break optional. Refuses for anything else. */
function lines(bytes, key) {
  let text
  try {
    text = utf8(bytes)
  } catch {
    refuse(`commands.${key} printed text that is not UTF-8; no check was run`)
  }
  if (text === '') return []
  return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')
}

/** Null when `name` is a check name this script accepts, or what is wrong with it. */
function nameProblem(name) {
  if (name.trim() === '') return 'an empty check name'
  if (name.length > MAX_NAME) return `a check name of more than ${MAX_NAME} characters`
  if (HIDDEN.test(name)) return 'a check name with a control character'
  return null
}

/** The check names of commands.failureList's output (FAILURE LIST at the top of this file). Throws a Refusal. */
export function parseFailureList(bytes) {
  return lines(bytes, 'failureList').map((line, i) => {
    const tab = line.indexOf('\t')
    if (tab === -1) refuse(`commands.failureList line ${i + 1} has no tab; no check was run`)
    const problem = nameProblem(line.slice(0, tab))
    if (problem !== null) refuse(`commands.failureList line ${i + 1} has ${problem}; no check was run`)
    return line.slice(0, tab)
  })
}

/** True when a line of commands.checksForChange is `FULL`: white space around it, its case and a leading BOM aside. */
const isWord = (line, word) => line.replace(/^\uFEFF/, '').trim().toUpperCase() === word
const isFull = (line) => isWord(line, 'FULL')

/** commands.checksForChange's output: 'FULL', or the check names. Throws a Refusal. */
export function parseChecks(bytes) {
  const all = lines(bytes, 'checksForChange')
  if (all.some(isFull)) return 'FULL'
  return all.map((line, i) => {
    const problem = nameProblem(line)
    if (problem !== null) refuse(`commands.checksForChange line ${i + 1} has ${problem}; no check was run`)
    return line
  })
}

/** Writes the list to a file in a new private folder, runs commands.runChecks with it, and deletes the folder. */
function runList(top, command, names, more) {
  const folder = mkdtempSync(join(tmpdir(), 'saen-rerun-'))
  try {
    chmodSync(folder, 0o700)
    const file = join(folder, 'checks.txt')
    const fd = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      const bytes = Buffer.from(`${names.join('\n')}\n`)
      if (writeSync(fd, bytes) !== bytes.length) throw new Error('the list was not written whole')
    } finally {
      closeSync(fd)
    }
    return spawnSync('/bin/bash', ['-c', command], {
      cwd: top,
      env: commandEnv({ SAEN_FILES: file, ...more }),
      stdio: ['ignore', 'inherit', 'inherit'],
      shell: false,
    })
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

// ── the re-run ───────────────────────────────────────────────────────────────

/** The 1.8.5 rules' facts at HEAD: null under the 1.8.4 rules, else { epic, head, full (the full run the chain starts
 * from, or null), failed (from the saved list, or null with --run) }. Refuses for a doubt. */
function chainFacts(top, base, asked, commands) {
  const system = { ...SYSTEM, cwd: () => top }
  const git = (...args) => system.git(top, args)
  const head = commitOf(top, 'HEAD')
  const found = epicOf(top, asked.epic, system)
  const rules = newRules({ git, top, epic: found.epic ?? '0-none', tip: head }, system)
  if (rules.now === false) return null
  if (rules.line) refuse(rules.line.replace(/^checks: /, ''))
  if (found.why !== undefined) refuse(found.why)
  const { t } = rules
  const units = unitsLines(t, rules.facts, head)
  if (units.length > 0) refuse(units[0].replace(/^checks: /, ''))
  const full = (said) => refuse(`${said}; run the full check`)
  const runs = read({ epic: found.epic }, system).map((r, n) => ({ ...r, n }))
    .filter((r) => r.kind === 'full-run' && t.isAncestor(r.commit, head))
  const F = runs.length === 0 ? null : newestRun(runs, t)
  const facts = { epic: found.epic, head, full: F, failed: null }
  if (asked.run !== undefined) return facts
  if (F === null) full("no full run of the epic is in this branch's history")
  if (t.covers(F.commit, base)) {
    if (F.what === 'pass' || F.what === 'cut') return { ...facts, failed: [] }
    if (F.what !== 'fail') full(`the full run on ${F.commit.slice(0, 12)} is ${F.what}`)
    const start = redStart(F, { top, epic: found.epic, failureList: commandHashes(commands).failureList }, system)
    if (start.line) refuse(start.line.replace(/^checks: /, ''))
    return { ...facts, failed: start.checks }
  }
  const last = rerunLines({ epic: found.epic }, system).findLast((r) => r.commit === base)
  const passed = last?.verdict === 'pass' && last.clean && rules.links !== null && linkOf(rules.links, last) !== undefined
  if (passed && t.isAncestor(F.commit, base)) return { ...facts, failed: [] }
  return refuse(`--since is neither the newest full run's commit nor a passing re-run after it: use --since ` +
    F.commit.slice(0, 12))
}

/** What the fix touches: 'FULL', or the checks, with the 1.8.5 rules' map and their rule for an empty answer. */
function touchedBy(top, base, commands, settings, chain, err) {
  const ask = (extra) => parseChecks(readCommand(top, { name: 'checksForChange', command: commands.checksForChange },
    { SAEN_BASE: base, ...extra }))
  const full = (said) => (err(`${NAME}: ${said}, so run the full chain; no check was run\n`), 'FULL')
  const said = 'commands.checksForChange says FULL: the fix touches a shared file'
  const shared = (all) => (all === 'FULL' ? full(said) : !all.some((line) => isWord(line, 'SHARED')) ? all
    : full('commands.checksForChange says SHARED: the fix touches something every screen uses'))
  if (chain === null) return shared(ask({}))
  const system = { ...SYSTEM, cwd: () => top }
  const map = findMap({ top, base, head: chain.head, maxCommits: settings.batchCheck.mapMaxCommits,
    ...(chain.full === null ? {} : { chain: chain.full.commit }) }, system)
  if (map.why !== undefined) return full(`the checks for the fix cannot be told: ${map.why}`)
  const all = shared(ask({ SAEN_MAP_DIR: map.dir }))
  if (all === 'FULL' || all.length > 0) return all
  const diff = git(top, ['diff', '--name-only', '--no-renames', '-z', base, chain.head, '--'])
  const isCode = (path) => !isDocument(path) && !isTestFile(path, settings.checks.testFiles)
  const code = !diff.ok || diff.stdout.toString('utf8').split('\0').filter(Boolean).some(isCode)
  return code ? full('commands.checksForChange named no check for changed code') : all
}

function rerun(cwd, asked, out, err) {
  const top = openTop(cwd)
  const run = asked.run === undefined ? null : runFolder(cwd, asked.run)
  const base = commitOf(top, asked.since)
  const { commands, settings } = readCommands(top)
  let names = []
  const note = recorder({ top, epic: asked.epic, since: base, commands, out, err,
    written: (link) => chain !== null && appendLink({ ...link, checks: names }, { ...SYSTEM, cwd: () => top }) })
  if (note.stuck) refuse(note.stuck)
  const chain = chainFacts(top, base, asked, commands)
  if (chain === null && run === null) throw new BadArguments()
  const verdict = (name, code, touched = 0, signal = null) =>
    note({ verdict: name, failed: failed.length, touched, exit: code, signal })
  const failed = chain?.failed ?? [...new Set(parseFailureList(readCommand(top, { name: 'failureList', command: commands.failureList }, { SAEN_RUN_DIR: run })))]
  if (run !== null && failed.length === 0 && !asked.allowEmpty) {
    refuse(
      'commands.failureList printed no failure; if the run really had none, give --allow-empty (a run that did not ' +
        'finish must make commands.failureList exit non-zero); no check was run',
    )
  }
  const touched = touchedBy(top, base, commands, settings, chain, err)
  if (touched === 'FULL') return verdict('full', 3)
  const all = [...new Set([...failed, ...touched])].sort(byCodeUnit)
  names = all
  const both = new Set(touched).size + failed.length - all.length
  out(
    `${NAME}: ${failed.length} failed in the run, ${new Set(touched).size} touched by the fix (${both} of them in both): ` +
      `${all.length} checks in all\n`,
  )
  if (all.length === 0) {
    out(`${NAME}: nothing to re-run; no check was run\n`)
    return verdict('empty', 0)
  }
  out(`${NAME}: running commands.runChecks\n`)
  const ran = runList(top, commands.runChecks, all, note.env())
  if (ran.error) {
    err(`${NAME}: commands.runChecks could not be started with /bin/bash\n`)
    return verdict('fail', 1, new Set(touched).size)
  }
  if (ran.status === 0) {
    out(`${NAME}: commands.runChecks passed\n`)
    return verdict('pass', 0, new Set(touched).size)
  }
  err(`${NAME}: commands.runChecks failed (${ending(ran)})${ran.status === 1 ? '' : '; counted as a failure'}\n`)
  return verdict('fail', 1, new Set(touched).size, ran.signal)
}

/** Returns the exit code. */
export async function main(args, { cwd = process.cwd(), out = (t) => process.stdout.write(t), err = (t) => process.stderr.write(t) } = {}) {
  let asked
  try {
    asked = parse(args)
  } catch {
    err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`) // never a value
    return 2
  }
  try {
    return rerun(cwd, asked, out, err)
  } catch (error) {
    if (error instanceof BadArguments) return err(`${NAME}: --run <folder> is needed (1.8.4 rules)\n${USAGE}\n`), 2
    if (error instanceof Doubt) err(`${NAME}: refused: ${safeText(error.message)}; run the full check\n`)
    else if (error instanceof Refusal) err(`${NAME}: refused: ${safeText(error.message)}\n`)
    else err(`${NAME}: an error: ${safeText(error instanceof Error ? error.message : String(error))}\n`)
    return 1
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it (`node <folder>`, or `node x` for
 * x.js); null when it was not started but imported. (As in full-check.mjs.)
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
