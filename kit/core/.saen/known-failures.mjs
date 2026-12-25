#!/usr/bin/env node
// known-failures.mjs: the repo's register of known failures. Every failure of a full run that is not fixed the same
// day is written down with a ruling and a fix story; a full run passes only when each of its failures is on the list,
// and an old or unruled entry fails the run again, so known failures cannot pile up unseen.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts git (through opt-in.mjs, to find the repo) and, for `check` only, /bin/bash with
// the repo's own commands.failureList (never with any other text). It changes nothing.
//
//   node .saen/known-failures.mjs check --run <dir> --chain-exit <code>
//                                    says whether every failure of that run is a known one (see CHECK)
//   node .saen/known-failures.mjs release
//                                    says whether every entry is accepted, with its story (see RELEASE)
//   node .saen/known-failures.mjs show
//                                    prints the entries, oldest first
//
// Exit codes: 0 passed, every entry accepted, or shown; 1 a failure that no live entry matches, an entry that is not
// live, a failed chain with no failure named, an entry that is not accepted or has no story (release), the register
// or the settings in error, or commands.failureList missing, failing or printing a malformed line; 2 bad arguments,
// or the script was not started from its file but as a folder, through stdin or with -e.
//
// THE REGISTER is `.saen/known-failures.json` in the top folder of the repo: the repo's own file, not a kit file. It
// is read from disk (`check` runs inside commands.verifyPr, on a clean tree, so the disk copy is the commit's; the
// local gate refuses a register that is on disk but not committed). A missing file is an empty register. Its shape,
// strictly:
//   { "batch": 3,                                          the current batch, a whole number from 1 (see THE BATCH)
//     "entries": [
//       { "id": "login-timeout",                           1 to 64 of A-Z a-z 0-9 . _ -, unique in the file
//         "check": "e2e",                                  the check's name as commands.failureList prints it
//         "line": "FAIL tests/login.spec.ts > signs in",   the exact failure line, compared as a whole string
//         "firstSeen": { "date": "2026-12-01", "commit": "4f2a9c1" },
//                                                          a real YYYY-MM-DD date; a commit name git would take
//         "batch": 2,                                      the batch it was recorded in, from 1 to the current one
//         "ruling": "fix",                                 "fix" or "accepted"
//         "by": "the owner",                               who ruled, for either ruling
//         "story": "STORY-12.4"                            the fix story; an entry without one is never live
//       } ] }
// Errors, each named (exit 1): a file that is a symbolic link, sits behind one (`.saen`), is not a regular file, is
// over 1 MiB, is not UTF-8 or not JSON; a key given twice in one object; a top level that is not an object with the
// two keys `batch` (a whole number from 1) and `entries` (a list); an entry that is not an object, has an unknown
// key, misses a field, or has a value of the wrong shape; an entry whose `batch` is later than the register's; a
// duplicate id; a `check` that is blank or holds a tab or another control character; a `line` that is blank, holds
// only `*` (and spaces), or holds a control character other than a tab; two entries with the same check and line;
// `by` that is not text or is blank; `story` that is not text. `story` may be missing; a blank one counts as missing.
//
// WHO RULES. Only the owner or the coordinator adds an entry, and only the owner rules one `accepted`; a builder
// never adds one. `by` names who ruled. This script cannot check that `by` is the owner, or who wrote the file: the
// commit history of the register is the record, and the PR's diff shows every entry it adds.
//
// THE BATCH. The register's `batch` is the current batch: the coordinator raises it by one at every batch close, and
// it never restarts, also across epics (the next epic's first batch is one more than the last one before it). It is
// not an argument, so commands.verifyPr's text never changes for it.
//
// CHECK. Reads commands.failureList from `.saen/process.json` on disk (missing or blank: exit 1, naming the key) and
// runs it with /bin/bash -c in the top folder, with no input, its stderr shown, and the caller's environment without
// git's GIT_* variables plus SAEN_RUN_DIR=<the run folder, as a full path>. The run folder must exist and be a
// folder, not a symbolic link. The command prints the run's failures, one `<check><TAB><failure line>` a line, a
// line for every failed step (lint, type-check, build and the rest, not only tests), and exits non-zero when the run
// is incomplete or cannot be read. Any exit but 0 fails the check. So does a malformed line: not UTF-8, no tab, a
// blank check or failure line, a blank line, or a control character other than the tab after the first (strip
// colours in the command). --chain-exit is the chain's own exit code (0 to 255): when it is not 0 and the list is
// empty, the check fails ("the chain failed, but commands.failureList names no failure"), so a step the command
// does not read, or a stale run folder, cannot turn a red chain green. An empty list with the chain at 0 means the
// run had no failures. Then, at the register's batch N:
//   - an entry is live when it has a story and either its ruling is `accepted`, or N <= its batch + 1: a `fix` entry
//     lasts to the end of the batch after the one it was recorded in, and an accepted one stays. Every entry that is
//     not live fails the check, whether this run printed its line or not: an entry for a fixed failure is removed,
//     an older one is ruled again;
//   - a failure matches an entry when the check and the line are each exactly equal (no substring, no pattern);
//   - a failure that no live entry matches fails the check, also when another line of the same check has one;
//   - the same line printed twice for one check is two failures; an entry that matches two or more failure lines of
//     one check is an error (make the lines differ), because one entry would cover a new failure that looks the same.
// It prints `passed with K known failures: <ids>` (`passed: no failures` when the run had none) and exits 0, or one
// line per unmatched failure, per entry that is not live and per entry that matched more than one line, and exits
// 1. A live entry that matched nothing is named in one more line: remove it once its failure is fixed.
// A repo's commands.verifyPr uses the register by running its chain, keeping its exit code and ending with the check:
//   <chain>; code=$?; node .saen/known-failures.mjs check --run <its run folder> --chain-exit "$code"
// in place of the chain's own exit code. Its run must not stop at the first failure, and the run folder is emptied
// at the start of each run and is ignored by git or outside the work tree. What this does not cover: a failureList
// that prints a line for some failed steps and not for another passes on the lines it prints; one that exits 0 with
// no lines for a crashed run passes when the chain also exits 0. The command's contract above forbids both; a command
// that does not keep it is the repo's risk.
//
// RELEASE. Exits 1 while any entry is not `accepted`, or has no story (check never counts it as live), and prints
// each one; 0 for an empty register or when every entry is accepted with its story. It does not run by itself: the
// repo adds it to its own release checklist.
//
// THE PLATFORM LIST (1.9.8): a failure no entry matches passes when the default refs' .saen/skips-by-platform.json knows
// its line on this platform; release lists those items too (skips-by-platform.mjs, which says what a file in error does).
//
// SHOW. One line per entry, oldest first (by firstSeen.date, then batch, then the file's order).
//
// Every printed value has its control characters and direction marks escaped. No value from the register or from
// commands.failureList ever reaches a shell. Importing this file runs nothing. It exports main, checkRegister,
// parseFailureList and isLive, for its tests.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, isCommitName, openRepo } from './opt-in.mjs'
import { platformKnownStep, platformRelease } from './skips-by-platform.mjs'
import { safeText } from './run-ledger.mjs'

const NAME = 'known-failures'
const REGISTER_FILE = '.saen/known-failures.json'
const SETTINGS_FILE = '.saen/process.json'
const MAX_BYTES = 1024 * 1024
const MAX_OUTPUT = 64 * 1024 * 1024
const FAILURE_LIST_TIMEOUT_MS = 30 * 60_000
const ID = /^[A-Za-z0-9._-]{1,64}$/
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const CHAIN_EXIT = /^(?:0|[1-9][0-9]{0,2})$/
const ENTRY_KEYS = ['id', 'check', 'line', 'firstSeen', 'batch', 'ruling', 'by', 'story']
const REQUIRED = ['id', 'check', 'line', 'firstSeen', 'batch', 'ruling', 'by']
const RULINGS = ['fix', 'accepted']
// a control character (C0, DEL, C1); the tab is allowed in a failure line only
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u // eslint-disable-line no-control-regex
const CONTROL_BUT_TAB = /[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/u // eslint-disable-line no-control-regex
const USAGE = [
  'usage: node .saen/known-failures.mjs check --run <dir> --chain-exit <code>',
  '       node .saen/known-failures.mjs release',
  '       node .saen/known-failures.mjs show',
].join('\n')

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(why)
}
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isText = (value) => typeof value === 'string' && value.trim() !== ''

// ── the register ─────────────────────────────────────────────────────────────

/**
 * The first key that is in the same object twice, or null. `text` must be valid JSON: there, a string followed by a
 * colon is always a key, and a bracket outside a string is always a real one (as in opt-in.mjs).
 */
function repeatedKey(text) {
  const open = []
  for (const [token, colon] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?|[{}[\]]/g)) {
    if (token === '{' || token === '[') open.push(new Set())
    else if (token === '}' || token === ']') open.pop()
    else if (colon) {
      const key = JSON.parse(token.slice(0, -colon.length))
      const keys = open[open.length - 1]
      if (keys.has(key)) return key
      keys.add(key)
    }
  }
  return null
}

/** True when the text is a real calendar date, YYYY-MM-DD. */
function isDate(value) {
  const match = typeof value === 'string' ? DATE.exec(value) : null
  if (match === null) return false
  const [, y, m, d] = match.map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

/** One entry's problems, each a text; [] when it is good. */
function entryProblems(entry) {
  if (!isObject(entry)) return ['is not an object']
  const problems = []
  for (const key of Object.keys(entry)) {
    if (!ENTRY_KEYS.includes(key)) problems.push(`unknown key "${key}"; the keys are ${ENTRY_KEYS.join(', ')}`)
  }
  for (const key of REQUIRED) if (!Object.hasOwn(entry, key)) problems.push(`the field "${key}" is missing`)
  const has = (key) => Object.hasOwn(entry, key)
  if (has('id') && (typeof entry.id !== 'string' || !ID.test(entry.id))) problems.push('id must be 1 to 64 of A-Z a-z 0-9 . _ -')
  if (has('check') && (!isText(entry.check) || CONTROL.test(entry.check))) {
    problems.push('check must be text that is not blank, with no tab or other control character')
  }
  if (has('line')) {
    if (!isText(entry.line)) problems.push('line must be text that is not blank')
    else if (/^[\s*]+$/.test(entry.line)) problems.push('line holds only `*`: it must be the exact failure line, not a pattern')
    else if (CONTROL_BUT_TAB.test(entry.line)) problems.push('line holds a control character other than a tab, so it can match no line')
  }
  if (has('firstSeen')) {
    const seen = entry.firstSeen
    if (!isObject(seen)) problems.push('firstSeen must be { "date", "commit" }')
    else {
      for (const key of Object.keys(seen)) if (key !== 'date' && key !== 'commit') problems.push(`firstSeen: unknown key "${key}"`)
      if (!Object.hasOwn(seen, 'date')) problems.push('firstSeen: the field "date" is missing')
      else if (!isDate(seen.date)) problems.push('firstSeen.date must be a real date, YYYY-MM-DD')
      if (!Object.hasOwn(seen, 'commit')) problems.push('firstSeen: the field "commit" is missing')
      else if (!isCommitName(seen.commit)) problems.push('firstSeen.commit must be a commit name')
    }
  }
  if (has('batch') && !(Number.isSafeInteger(entry.batch) && entry.batch >= 1)) problems.push('batch must be a whole number from 1')
  if (has('ruling') && !RULINGS.includes(entry.ruling)) problems.push('ruling must be "fix" or "accepted"')
  if (has('by') && !isText(entry.by)) problems.push('by must be who ruled, as text that is not blank')
  if (has('story') && typeof entry.story !== 'string') problems.push('story must be text')
  return problems
}

/**
 * The register's text, checked: { errors, batch, entries }. `errors` are texts, not yet escaped; `batch` is the
 * current batch and `entries` the list (null and empty when there are errors). See THE REGISTER at the top of this
 * file.
 */
export function checkRegister(text) {
  let value
  try {
    value = JSON.parse(text)
  } catch {
    return { errors: [`${REGISTER_FILE} is not valid JSON`], batch: null, entries: [] }
  }
  const errors = []
  const repeated = repeatedKey(text)
  if (repeated !== null) errors.push(`the key "${repeated}" is in one object twice`)
  if (!isObject(value)) return { errors: [...errors, `${REGISTER_FILE} must be an object: { "batch": <N>, "entries": [ ... ] }`], batch: null, entries: [] }
  for (const key of Object.keys(value)) if (key !== 'batch' && key !== 'entries') errors.push(`unknown top-level key "${key}"; the keys are batch and entries`)
  const batch = Object.hasOwn(value, 'batch') ? value.batch : undefined
  const batchGood = Number.isSafeInteger(batch) && batch >= 1
  if (batch === undefined) errors.push('the top-level "batch" is missing: the current batch, a whole number from 1')
  else if (!batchGood) errors.push('the top-level "batch" must be a whole number from 1')
  if (!Array.isArray(value.entries)) return { errors: [...errors, '"entries" must be a list'], batch: null, entries: [] }
  const ids = new Map()
  const pairs = new Map()
  value.entries.forEach((entry, i) => {
    const name = isObject(entry) && typeof entry.id === 'string' && ID.test(entry.id) ? `entries[${i}] (${entry.id})` : `entries[${i}]`
    const problems = entryProblems(entry)
    for (const problem of problems) errors.push(`${name}: ${problem}`)
    if (!isObject(entry)) return
    if (batchGood && Number.isSafeInteger(entry.batch) && entry.batch > batch) {
      errors.push(`${name}: batch ${entry.batch} is later than the register's batch ${batch}`)
    }
    if (typeof entry.id === 'string') {
      if (ids.has(entry.id)) errors.push(`${name}: the id is also entries[${ids.get(entry.id)}]'s`)
      else ids.set(entry.id, i)
    }
    if (typeof entry.check === 'string' && typeof entry.line === 'string') {
      const pair = JSON.stringify([entry.check, entry.line])
      if (pairs.has(pair)) errors.push(`${name}: the same check and line as ${pairs.get(pair)}`)
      else pairs.set(pair, name)
    }
  })
  return errors.length > 0 ? { errors, batch: null, entries: [] } : { errors, batch, entries: value.entries }
}

/**
 * True when the entry (from a register that checkRegister passed) is live at batch `batch`: it has a story, and it is
 * accepted or batch <= its batch + 1. An accepted entry does not expire.
 */
export function isLive(entry, batch) {
  if (!isText(entry.story)) return false
  if (entry.ruling === 'accepted') return true
  return batch <= entry.batch + 1
}

/** A file of the repo's .saen folder, read without following a link: its text, or null when it is missing. */
function readSaenFile(top, file) {
  const folder = lstatSync(join(top, '.saen'), { throwIfNoEntry: false })
  if (folder === undefined) return null
  if (folder.isSymbolicLink()) refuse(`${file} is behind a symbolic link (.saen)`)
  if (!folder.isDirectory()) refuse('.saen is not a folder')
  let fd
  try {
    fd = openSync(join(top, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    if (error.code === 'ELOOP') refuse(`${file} is a symbolic link`)
    refuse(`${file} cannot be read`)
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) refuse(`${file} is not a regular file`)
    if (stat.size > MAX_BYTES) refuse(`${file} is larger than ${MAX_BYTES} bytes`)
    try {
      return utf8(readFileSync(fd))
    } catch {
      refuse(`${file} is not valid UTF-8`)
    }
  } finally {
    closeSync(fd)
  }
}

/** The register: { batch, entries }, batch null for a missing file; refuses, naming every error, when it is in error. */
function readRegister(context) {
  const text = readSaenFile(context.top, REGISTER_FILE)
  if (text === null) return { batch: null, entries: [] }
  const { errors, batch, entries } = checkRegister(text)
  if (errors.length > 0) {
    for (const error of errors) context.system.err(`${NAME}: ${safeText(`${REGISTER_FILE}: ${error}`)}\n`)
    refuse(`${REGISTER_FILE} is in error (${errors.length} ${errors.length === 1 ? 'problem' : 'problems'})`)
  }
  return { batch, entries }
}

// ── check ────────────────────────────────────────────────────────────────────

/**
 * commands.failureList's output: { failures: [{ check, line }], errors }. See CHECK at the top of this file.
 * `bytes` is a Buffer; a last line without a line break is read too.
 */
export function parseFailureList(bytes) {
  let text
  try {
    text = utf8(bytes)
  } catch {
    return { failures: [], errors: ['its output is not valid UTF-8'] }
  }
  if (text === '') return { failures: [], errors: [] }
  const lines = text.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  const failures = []
  const errors = []
  lines.forEach((raw, i) => {
    const tab = raw.indexOf('\t')
    const check = tab < 0 ? '' : raw.slice(0, tab)
    const line = tab < 0 ? '' : raw.slice(tab + 1)
    if (tab < 0) errors.push(`line ${i + 1} has no tab between the check and the failure line`)
    else if (!isText(check) || CONTROL.test(check)) errors.push(`line ${i + 1}: the check is blank or holds a control character`)
    else if (!isText(line) || CONTROL_BUT_TAB.test(line)) errors.push(`line ${i + 1}: the failure line is blank or holds a control character other than a tab`)
    else failures.push({ check, line })
  })
  return { failures, errors }
}

/** commands.failureList from the settings on disk; refuses, naming the key, when it is missing or blank. */
function failureListCommand(top) {
  const text = readSaenFile(top, SETTINGS_FILE)
  if (text === null) refuse(`${SETTINGS_FILE} is missing, so commands.failureList cannot be read`)
  let value
  try {
    value = JSON.parse(text)
  } catch {
    refuse(`${SETTINGS_FILE} is not valid JSON`)
  }
  const command = isObject(value) && isObject(value.commands) && Object.hasOwn(value.commands, 'failureList') ? value.commands.failureList : null
  if (!isText(command)) refuse(`commands.failureList is missing in ${SETTINGS_FILE}: the check needs it to read the run's failures`)
  return command
}

/** The run folder as a full path; refuses when it is missing, a link or not a folder. */
function runFolder(context, dir) {
  const path = resolve(context.system.cwd(), dir)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) refuse(`the run folder ${path} does not exist`)
  if (stat.isSymbolicLink()) refuse(`the run folder ${path} is a symbolic link`)
  if (!stat.isDirectory()) refuse(`the run folder ${path} is not a folder`)
  return path
}

function check(context, dir, chainExit) {
  const { system, top } = context
  const command = failureListCommand(top)
  const { batch, entries } = readRegister(context)
  const run = runFolder(context, dir)
  const ran = system.runFailureList(command, top, run)
  if (ran.error !== null || ran.code !== 0) {
    const how = ran.error !== null ? `it did not finish: ${ran.error}` : ran.signal ? `stopped by ${ran.signal}` : `exit ${ran.code}`
    refuse(`commands.failureList failed (${how}): the run is incomplete or cannot be read, so the check fails`)
  }
  const { failures, errors } = parseFailureList(ran.stdout)
  if (errors.length > 0) {
    for (const error of errors) system.err(`${NAME}: commands.failureList: ${safeText(error)}\n`)
    refuse('commands.failureList printed a malformed line, so the check fails')
  }
  if (chainExit !== 0 && failures.length === 0) {
    refuse(
      `the chain failed, but commands.failureList names no failure (chain exit ${chainExit}): it must print a line ` +
        'for every failed step (lint, type-check, build, tests), from a run folder emptied at the start of the run',
    )
  }

  const live = entries.filter((entry) => isLive(entry, batch))
  const matched = new Map() // id → the number of failure lines it matched
  const outside = []
  for (const failure of failures) {
    const entry = live.find((e) => e.check === failure.check && e.line === failure.line)
    if (entry === undefined) outside.push(failure)
    else matched.set(entry.id, (matched.get(entry.id) ?? 0) + 1)
  }
  // 1.9.8: a line the default refs' .saen/skips-by-platform.json knows on this platform; never written to the register
  const platform = platformKnownStep({ top, unmatched: outside })
  if (platform.refused !== null) refuse(platform.refused)
  const { unmatched } = platform
  for (const line of platform.lines) system.out(`${NAME}: ${line}\n`)
  const problems = []
  for (const failure of unmatched) problems.push(`unmatched failure: ${failure.check}: ${failure.line}`)
  for (const entry of entries) {
    if (isLive(entry, batch)) continue
    if (!isText(entry.story)) problems.push(`entry ${entry.id} has no story, so it is never live: give it its fix story`)
    else problems.push(`entry ${entry.id} expired: recorded in batch ${entry.batch}, live to batch ${entry.batch + 1}, now batch ${batch}; fix it, or rule it again`)
  }
  for (const [id, count] of matched) {
    if (count > 1) problems.push(`entry ${id} matches ${count} failure lines of one check: make the lines differ`)
  }
  if (problems.length > 0) {
    for (const problem of problems) system.err(`${NAME}: ${safeText(problem)}\n`)
    const at = batch === null ? '' : ` at batch ${batch}`
    system.err(`${NAME}: failed: ${problems.length} ${problems.length === 1 ? 'problem' : 'problems'}${at}\n`)
    return 1
  }
  const unseen = live.filter((entry) => !matched.has(entry.id)).map((entry) => entry.id)
  if (unseen.length > 0) system.out(`${NAME}: not in this run: ${unseen.join(', ')} (remove an entry once its failure is fixed)\n`)
  const known = entries.filter((entry) => matched.has(entry.id)).map((entry) => entry.id)
  const ids = [...known, ...(outside.length > 0 ? [`${outside.length} on this platform`] : [])] // here all are platform known
  system.out(failures.length === 0 ? 'passed: no failures\n' : `passed with ${known.length + outside.length} known failures: ${ids.join(', ')}\n`)
  return 0
}

// ── release and show ─────────────────────────────────────────────────────────

function release(context) {
  const { system } = context
  const { entries } = readRegister(context)
  const platform = platformRelease(context.top) // 1.9.8: listed under `platform known:`, never in the register
  if (platform.refused !== null) refuse(platform.refused)
  for (const line of platform.lines) system.out(`${NAME}: ${line}\n`)
  const open = entries.filter((entry) => entry.ruling !== 'accepted' || !isText(entry.story))
  if (open.length > 0) {
    for (const entry of open) {
      if (entry.ruling !== 'accepted') system.err(`${NAME}: not accepted: ${entry.id} (ruling ${entry.ruling}, story ${isText(entry.story) ? safeText(entry.story) : 'none'})\n`)
      else system.err(`${NAME}: no story: ${entry.id} (ruling accepted): check never counts it as live; give it its story\n`)
    }
    system.err(`${NAME}: the release waits: fix each, or have the owner accept it, with its story\n`)
    return 1
  }
  system.out(entries.length === 0 ? 'release: no known failures\n' : `release: every entry is accepted (${entries.length})\n`)
  return 0
}

function show(context) {
  const { system } = context
  const { entries } = readRegister(context)
  if (entries.length === 0) {
    system.out('no known failures\n')
    return 0
  }
  const order = entries.map((entry, i) => ({ entry, i }))
  order.sort((a, b) => a.entry.firstSeen.date.localeCompare(b.entry.firstSeen.date) || a.entry.batch - b.entry.batch || a.i - b.i)
  for (const { entry } of order) {
    const by = ` by ${entry.by}`
    const story = isText(entry.story) ? entry.story : 'no story'
    const text = `${entry.firstSeen.date} ${entry.id} batch ${entry.batch} ${entry.ruling}${by}, ${story}, first seen at ${entry.firstSeen.commit}: ${entry.check}: ${entry.line}`
    system.out(`${safeText(text)}\n`)
  }
  return 0
}

// ── the command line ─────────────────────────────────────────────────────────

/** Everything this script asks of the system besides git and its files. A test passes its own to main. */
const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  /** Runs commands.failureList with /bin/bash -c: { code, signal, error, stdout }; error is null or node's code. */
  runFailureList: (command, cwd, run) => {
    const ran = spawnSync('/bin/bash', ['-c', command], {
      cwd,
      env: gitEnv({ SAEN_RUN_DIR: run }),
      stdio: ['ignore', 'pipe', 'inherit'],
      maxBuffer: MAX_OUTPUT,
      timeout: FAILURE_LIST_TIMEOUT_MS,
      shell: false,
    })
    const error = ran.error === undefined ? null : String(ran.error.code ?? 'an error')
    return { code: ran.status, signal: ran.signal, error, stdout: ran.stdout ?? Buffer.alloc(0) }
  },
})

/** The command and its values, checked; null when they are bad. */
function parse(args) {
  const [command, ...rest] = args
  if (command === 'release' || command === 'show') return rest.length === 0 ? { command } : null
  if (command !== 'check' || rest.length !== 4) return null
  const values = {}
  for (let i = 0; i < rest.length; i += 2) {
    const [flag, value] = [rest[i], rest[i + 1]]
    if ((flag !== '--run' && flag !== '--chain-exit') || Object.hasOwn(values, flag) || value === '' || value.startsWith('-')) return null
    values[flag] = value
  }
  if (!CHAIN_EXIT.test(values['--chain-exit']) || Number(values['--chain-exit']) > 255) return null
  return { command, run: values['--run'], chainExit: Number(values['--chain-exit']) }
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped (--chain-exit is the chain's exit code, 0 to 255)\n${USAGE}\n`)
    return 2
  }
  try {
    const { ok, error, top } = openRepo(system.cwd())
    if (ok !== true || typeof top !== 'string' || !isAbsolute(top)) refuse(error || 'the repo cannot be read')
    const context = { system, top }
    if (asked.command === 'check') return check(context, asked.run, asked.chainExit)
    if (asked.command === 'release') return release(context)
    return show(context)
  } catch (error) {
    if (error instanceof Refusal) system.err(`${NAME}: refused: ${safeText(error.message)}\n`)
    else system.err(`${NAME}: an error: ${safeText(error instanceof Error ? error.message : String(error))}\n`)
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
