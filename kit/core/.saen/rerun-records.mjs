#!/usr/bin/env node
// rerun-records.mjs: the re-run records, one line per re-run of rerun.mjs that got as far as a verdict, and their
// reader. check-chain.mjs reads them for the PR rule's chain and for the light check.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's check-records.mjs, approvals.mjs and run-ledger.mjs beside it. It starts only
// git, from a list of arguments and never through a shell. Importing it runs nothing; it has no command line. The
// system argument of each function is for tests.
//
// THE STORE: `<state folder>/check-records/<repo id>.reruns.jsonl`, beside the check records, with their folder and
// file modes, lock, size limit (16 MiB, then `.1`, one kept) and `prev` chain (check-records.mjs THE CHAIN; a line that
// breaks it makes the reader throw). It is a store of its own: a 1.8.3 reader of the check records stops at a kind it
// does not know, and one store serves every worktree of a repo. The command guard refuses a plain write to the folder.
//
// A RECORD: one JSON object, exactly
//   { v: 1, time, kind: 'rerun', epic, since, commit, clean, verdict, failed, touched, commands, exit, signal, ranS }
//   time      when the re-run ended; epic: the epic folder name (--epic, else the one the integration branch names)
//   since     the --since commit; commit: HEAD at the start (full ids); clean: the tree clean and HEAD unmoved from
//             the start to the end
//   verdict   pass (commands.runChecks exited 0), fail (it did not), full (commands.checksForChange said FULL;
//             nothing ran), empty (no check to run; nothing ran)
//   failed, touched  how many check names came from the failure list and from the change
//   commands  { failureList, checksForChange, runChecks }: the sha256 of each command's text
//   exit      rerun.mjs's exit code; signal: the signal that ended commands.runChecks, or null; ranS: seconds
// A re-run refused before a verdict writes none. A record that cannot be written prints one line and never changes
// rerun.mjs's exit code.
// UNFINISHED WORK AND SKIPS (110.12): the recorder reads work-state.mjs at its start; `note.stuck` is then the line
// rerun.mjs refuses with before any command runs. commands.runChecks gets SAEN_REPORT_DIR (`note.env()`), and a re-run
// that passed asks commands.skipList for its skipped tests (skipped-tests.mjs): a refused verdict makes it `fail`,
// exit 1. A re-run that ran no check is `not-checked`. The skip line names the re-run record; its `skipped tests:`
// line is the last line.
//
// Exports: SYSTEM, EPIC, VERDICTS, COMMAND_KEYS, isRerun, commandHashes, readReruns, rerunLines, appendRerun, epicOf,
// recorder; for rerun.mjs its Refusal, refuse, utf8, HIDDEN, and parseFailureList and parseChecks, which read the two lists.
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { readSettings } from './approvals.mjs'
import { appendChained, chained, headState, storeName, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { openState, safeText } from './run-ledger.mjs'
import { closeSkips, skipCheck } from './skipped-tests.mjs'
import { workState } from './work-state.mjs'

export const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
export const VERDICTS = Object.freeze(['pass', 'fail', 'full', 'empty'])
export const COMMAND_KEYS = Object.freeze(['failureList', 'checksForChange', 'runChecks'])
const SUFFIX = '.reruns.jsonl'
const KEYS = ['v', 'time', 'kind', 'epic', 'since', 'commit', 'clean', 'verdict', 'failed', 'touched', 'commands',
  'exit', 'signal', 'ranS']
const INTEGRATION = 'feature/epic-{NN}-{slug}'
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const HEX64 = /^[0-9a-f]{64}$/
const SIGNAL = /^SIG[A-Z0-9]{1,12}$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const why = (error) => (error instanceof Error ? error.message : String(error))
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const MAX_NAME = 1024
// a control character, or one that changes how text is shown
// eslint-disable-next-line no-control-regex
export const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u
const isCount = (n) => Number.isSafeInteger(n) && n >= 0
const isText = (value, shape) => typeof value === 'string' && shape.test(value)
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

// ── the two lists of checks (rerun.mjs, FAILURE LIST) ────────────────────────
/** A re-run that is refused: nothing ran. */
export class Refusal extends Error {}
export const refuse = (text) => {
  throw new Refusal(text)
}
export const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)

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
  if (name.trim().startsWith('-')) return 'a check name that starts with a dash'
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

/** True when a line of commands.checksForChange is `FULL`. */
const isFull = (line) => line.replace(/^\uFEFF/, '').trim().toUpperCase() === 'FULL'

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

// ── the store ────────────────────────────────────────────────────────────────
/** check-records.mjs's system (git, state folder, uid, wall clock, repo id). Tests pass their own. */
export const SYSTEM = Object.freeze({ ...RECORDS_SYSTEM })

/** True when `value` is a re-run record of the shape at the top of this file, with exactly its keys. */
export function isRerun(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== KEYS.length || !KEYS.every((key) => Object.hasOwn(value, key))) return false
  const { v, time, kind, epic, since, commit, clean, verdict, failed, touched, commands, exit, signal, ranS } = value
  const hashes = commands !== null && typeof commands === 'object' && !Array.isArray(commands) &&
    Object.keys(commands).join() === COMMAND_KEYS.join() && COMMAND_KEYS.every((key) => isText(commands[key], HEX64))
  return v === 1 && isText(time, TIME) && !Number.isNaN(Date.parse(time)) && kind === 'rerun' && isText(epic, EPIC) &&
    isText(since, COMMIT) && isText(commit, COMMIT) && typeof clean === 'boolean' && VERDICTS.includes(verdict) &&
    isCount(failed) && isCount(touched) && hashes && isCount(exit) && (signal === null || isText(signal, SIGNAL)) &&
    typeof ranS === 'number' && Number.isFinite(ranS) && ranS >= 0
}

/** { failureList, checksForChange, runChecks }: the sha256 of each command text (null for one that is not a text). */
export function commandHashes(commands) {
  return Object.fromEntries(COMMAND_KEYS.map((key) => [key, typeof commands?.[key] === 'string'
    ? sha256(commands[key]) : null]))
}

/** The re-run records of the working folder's repo, oldest first, that fit filter { epic? }; [] when there is no
 * store; throws when it cannot be read (a broken chain, a link, another user's file, a looser mode). */
export function readReruns(filter = {}, system = SYSTEM) {
  return chained(openState(system), storeName(system, SUFFIX), isRerun).map((one) => one.record)
    .filter((record) => filter.epic === undefined || record.epic === filter.epic)
}
/** The same, each with `hash`, the sha256 of its stored line, which its line in the links store names. */
export function rerunLines(filter = {}, system = SYSTEM) {
  return chained(openState(system), storeName(system, SUFFIX), isRerun)
    .map(({ record, line }) => ({ ...record, hash: sha256(line) }))
    .filter((record) => filter.epic === undefined || record.epic === filter.epic)
}

/** Adds a re-run record of the working folder's repo: the sha256 of its stored line; throws why it cannot. */
export function appendRerun(record, system = SYSTEM) {
  if (!isRerun(record)) throw new Error('the record is not of the re-run record shape')
  return appendChained(record, system, storeName(system, SUFFIX), isRerun)
}

/** A real folder docs/epics/<name> of `top`. */
const isEpicFolder = (top, name) => EPIC.test(name) &&
  attempt(() => lstatSync(join(top, 'docs', 'epics', name)).isDirectory(), false) === true

/** The branch HEAD is on, or null. */
function branchOf(top, system) {
  const r = system.git(top, ['symbolic-ref', '-q', '--short', 'HEAD'])
  return r.status === 0 ? r.stdout.trim() : null
}

/**
 * The epic of a re-run: `given` (--epic), else the one docs/epics/<NN>-* folder of the epic number the integration
 * branch names (the integrationBranch setting, `feature/epic-{NN}-{slug}` when not set) when HEAD is on it.
 * { epic } or { why } (no record is written then).
 */
export function epicOf(top, given, system = SYSTEM) {
  if (given !== undefined) {
    return isEpicFolder(top, given) ? { epic: given } : { why: `docs/epics/${safeText(given)} is not a folder` }
  }
  const branch = branchOf(top, system)
  if (branch === null) return { why: 'no --epic, and HEAD is on no branch' }
  const setting = attempt(() => readSettings(top).integrationBranch)
  const template = typeof setting === 'string' && setting.includes('{NN}') ? setting : INTEGRATION
  const body = template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace('\\{NN\\}', '(\\d{1,4})')
    .replace('\\{slug\\}', '[^/]+')
  const number = new RegExp(`^${body}$`).exec(branch)?.[1]
  const none = { why: `no --epic, and the branch ${safeText(branch).slice(0, 200)} is no integration branch` }
  if (number === undefined) return none
  const names = attempt(() => readdirSync(join(top, 'docs', 'epics')), []) ?? []
  const found = names.filter((name) => isEpicFolder(top, name) && Number(/^(\d+)-/.exec(name)[1]) === Number(number))
  return found.length === 1 ? { epic: found[0] } : { why: `no one folder docs/epics/${number}-* for ${branch}` }
}

/**
 * Starts a re-run's record: call it before the commands run. asked: { top, epic (--epic or undefined), since (full
 * id), commands (the three texts), out, err }. Returns note({ verdict, failed, touched, exit, signal }), which runs
 * the skip check, writes the record, prints one line (that it was written, or that no record was written and why) and
 * the skip lines, and returns the exit code. note.stuck: null, or the refusal for unfinished work; note.env(): the
 * environment commands.runChecks gets besides its own. written({ epic, since, commit, rerun }): called when a record of
 * a re-run that passed was written (rerun: the sha256 of its stored line); what it throws is said, and no more.
 */
export function recorder({ top, epic, since, commands, out, err, written }, system = SYSTEM) {
  const started = system.wall()
  const at = attempt(() => headState(top, system))
  const found = attempt(() => epicOf(top, epic, system), { why: 'the epic cannot be read' })
  const hashes = commandHashes(commands)
  const stuck = workState(top)
  const facts = { top, commit: at?.commit, epic: found.epic ?? null, of: 'rerun', env: process.env }
  const skips = stuck === null && at !== null ? skipCheck(facts) : null
  const note = (asked) => {
    const ran = asked.verdict === 'pass' || asked.verdict === 'fail'
    const checked = skips?.finish(ran ? asked.exit : null) ?? null
    const refused = checked?.state === 'refused' && asked.exit === 0
    const { verdict, exit } = refused ? { verdict: 'fail', exit: 1 } : asked
    const hash = write({ ...asked, verdict, exit })
    const lines = checked === null ? [] : closeSkips(checked, { of: 'rerun', record: hash, commit: at.commit },
      { ...system, cwd: () => top })
    for (const line of lines) (checked.state === 'refused' ? err : out)(`${line}\n`)
    return exit
  }
  const addLink = (link) => {
    try {
      written?.(link)
    } catch (error) {
      err(`rerun: its list of checks was not written, so the PR rule cannot use it (${safeText(why(error)).slice(0, 300)})\n`)
    }
  }
  const write = ({ verdict, failed, touched, exit, signal = null }) => {
    const notWritten = (text) => (err(`rerun: no re-run record written (${safeText(text).slice(0, 300)})\n`), null)
    if (found.why !== undefined) return notWritten(found.why)
    try {
      if (at === null) throw new Error('git cannot read HEAD')
      const now = headState(top, system)
      const ended = system.wall()
      const clean = at.clean && now !== null && now.clean && now.commit === at.commit
      const record = {
        v: 1, time: new Date(ended).toISOString(), kind: 'rerun', epic: found.epic, since, commit: at.commit, clean,
        verdict, failed, touched, commands: hashes, exit, signal: isText(signal, SIGNAL) ? signal : null,
        ranS: Math.max(0, Math.round((ended - started) / 1000)),
      }
      const hash = appendRerun(record, { ...system, cwd: () => top })
      out(`rerun: re-run record written (epic ${found.epic}, ${verdict}${clean ? '' : ', dirty tree'})\n`)
      if (verdict === 'pass') addLink({ epic: found.epic, since, commit: at.commit, rerun: hash })
      return hash
    } catch (error) {
      return notWritten(why(error))
    }
  }
  return Object.assign(note, { stuck: stuck === null ? null : `${stuck}; finish it, then run again`,
    env: () => skips?.env() ?? {} })
}
