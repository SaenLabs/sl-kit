// release-checks-evidence.mjs: what release-checks.mjs tick and close accept (kit 1.9.8, design attack H3, H5, L4).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git, through the caller's system, from a list
// of arguments. Importing it runs nothing; it has no command line.
//
// THE RELEASE RUN (the contract in the epic's BATCHES.md, written by full-check's runner): a check record of kind
// `release-run` { v, time, version, commit, clean, what, run, lease }, its id the first 12 hex of the sha256 of its
// stored line (check-records.mjs recordId). It passes when `what` is pass and `clean` is true, on the start row's
// commit, of the start row's version.
//
// TICK EVIDENCE (`--evidence <kind>:<value>`, given once a kind), each judged by ancestry, never by a clock: a file's
// last commit descends from the commit that added the entry's row (or is it); a test file is the exception (F-H7).
//   run:<record id>                 a passing release run on the start commit; needed by every entry with a route:,
//                                   flow:, screen: or device: item
//   test:<path>                     a tracked test file, not a link (check-records.mjs isTestFile, with the default
//                                   refs' checks.testFiles) that the start commit holds, whenever it was committed (a
//                                   test usually comes before its entry); the release run on the start commit ran it;
//                                   evidence kind test
//   screenshot:<path>               a tracked .png, .jpg or .webp under docs/ (at HEAD); evidence kind screenshot
//   log-line:<record id>:<text>     a passing release run and a text of 8 to 200 characters found in its saved log
//                                   (<state folder>/checks/<repo id>/<run>/log); evidence kind log-line
//   live-row:<row>@<path>           a line holding the row name and the word PASS in a tracked file under docs/ (at
//                                   HEAD); evidence kind live-row
//   quote:<text>                    12 to 300 characters of an owner message (approvals-transcript.mjs ownerMessages,
//                                   of this session's log in this repo's project folder) newer than the start row;
//                                   needed by every entry with a manual: item, and by evidence kind manual; it holds
//                                   the entry's id as a word (S-L4), so the owner's words name the entry they pass
// Every tick also needs a passing release run on the start commit: the order is start, release run, tick, close.
//
// Exports: SYSTEM, EVIDENCE_KINDS, parseEvidence(list), releaseRuns(top, system), passingRuns(runs, start),
// tickProblem({ top, entry, start, given }, system), owedAtClose({ top, start, run, epics }, system).
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { normalise, ownerMessages, SYSTEM as TRANSCRIPT_SYSTEM } from './approvals-transcript.mjs'
import { tools } from './check-chain.mjs'
import { isTestFile, readAll, recordId, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { readDefaultChecks } from './opt-in.mjs'
import { owedLines } from './owed.mjs'
import { openState, repoPath, safeText } from './run-ledger.mjs'
import { findSessionLog, SYSTEM as SESSIONS_SYSTEM } from './session-roles.mjs'
import { HIDDEN } from './release-checks-file.mjs'

export const EVIDENCE_KINDS = Object.freeze(['run', 'test', 'screenshot', 'log-line', 'live-row', 'quote'])
const RECORD = /^[0-9a-f]{12}$/
const RUN_ID = /^w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8}$/ // as full-check.mjs names a run
const ROW_NAME = /^[A-Za-z0-9._-]{1,40}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const NEEDS_RUN = ['route', 'flow', 'screen', 'device']
const NEED_OF = { test: 'test', screenshot: 'screenshot', 'log-line': 'log-line', 'live-row': 'live-row', manual: 'quote' }
const MAX_LOG = 64 * 1024 * 1024
const short = (sha) => String(sha).slice(0, 12)
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const chars = (text) => [...text].length
const fits = (text, min, max) => typeof text === 'string' && !HIDDEN.test(text) && chars(text) >= min && chars(text) <= max

/** The release run's log, as text, or null. */
function runLog(top, record, system) {
  if (!RUN_ID.test(record.run ?? '')) return null
  const repo = repoPath(top)
  if (repo.is !== 'read') return null
  let fd
  try {
    const path = join(openState(system).path, 'checks', sha256(repo.path), record.run, 'log')
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    return info.isFile() && info.size <= MAX_LOG ? readFileSync(fd, 'utf8') : null
  } catch {
    return null
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** check-records.mjs's system (git, state folder, uid, repo id, clock), and what tick reads. Tests pass their own. */
export const SYSTEM = Object.freeze({
  ...RECORDS_SYSTEM,
  env: (name) => process.env[name],
  /** The release-run records of the repo: [{ id, ...record }]. */
  releaseRuns: (top, system) => readAll({ ...system, cwd: () => top })
    .filter(({ record }) => record.kind === 'release-run').map(({ record, line }) => ({ ...record, id: recordId(line) })),
  runLog,
  /** The log of this session (CLAUDE_CODE_SESSION_ID) in this repo's project folder: { path } or { why }. */
  ownerLog: (top, system) => findSessionLog(system.env('CLAUDE_CODE_SESSION_ID'), top, SESSIONS_SYSTEM),
  transcript: TRANSCRIPT_SYSTEM,
})

/** `--evidence` items as { kind: value }, or null when one is not of a kind's shape or a kind is given twice. */
export function parseEvidence(list) {
  const out = {}
  for (const item of list) {
    const at = item.indexOf(':')
    const [kind, value] = [item.slice(0, at), item.slice(at + 1)]
    if (at < 1 || !EVIDENCE_KINDS.includes(kind) || Object.hasOwn(out, kind) || item.includes('|')) return null
    if ((kind === 'run' && !RECORD.test(value)) || (kind === 'quote' && !fits(value, 12, 300))) return null
    if (['test', 'screenshot'].includes(kind) && !fits(value, 1, 4096)) return null
    if (kind === 'log-line' && !(RECORD.test(value.slice(0, 12)) && value[12] === ':' && fits(value.slice(13), 8, 200))) return null
    if (kind === 'live-row' && !(ROW_NAME.test(value.split('@')[0]) && fits(value.slice(value.indexOf('@') + 1), 1, 4096) &&
      value.includes('@'))) return null
    out[kind] = value
  }
  return out
}

/** The release runs (system.releaseRuns), or throws why they cannot be read. */
export const releaseRuns = (top, system) => system.releaseRuns(top, system)
/** The passing release runs of the start row: on its commit, of its version, what pass, clean. */
export const passingRuns = (runs, start) => runs.filter((one) => one.commit === start.commit &&
  one.version === start.version && one.what === 'pass' && one.clean === true)

/** git's answer as { ok, out } in top. */
const gitOf = (top, system) => (...args) => {
  const r = system.git(top, args)
  return { ok: r.status === 0, status: r.status, out: r.stdout ?? '' }
}
const safePath = (path) => path.split('/').every((part) => part !== '' && part !== '.' && part !== '..') &&
  !path.startsWith('/') && !HIDDEN.test(path)

/** Why the file `path` at `commit` is no evidence for an entry added at `added` (null: no ancestry asked, a test), or
 * null. */
function fileProblem(git, path, commit, added) {
  if (!safePath(path)) return `${safeText(path)} is not a path inside the repo`
  const listed = git('ls-tree', '-z', '--full-tree', commit, '--', path)
  const found = /^(\d{6}) blob [0-9a-f]{40,64}\t(.*)\0$/s.exec(listed.out)
  if (!listed.ok || !found || found[2] !== path) return `${safeText(path)} is not a tracked file at ${short(commit)}`
  if (found[1] === '120000') return `${safeText(path)} is a link`
  if (added === null) return null
  const last = git('log', '-1', '--format=%H', commit, '--', path).out.trim()
  const descends = last === added || git('merge-base', '--is-ancestor', added, last).status === 0
  return COMMIT.test(last) && descends ? null
    : `${safeText(path)}'s last commit ${short(last)} does not descend from the entry's commit ${short(added)}`
}

/** Why `given` (parseEvidence's) does not tick `entry` after the start row `start`, or null. */
export function tickProblem({ top, entry, start, given }, system) {
  const git = gitOf(top, system)
  const added = git('log', '--format=%H', '--reverse', `-S${entry.row.hash}`, 'HEAD', '--', entry.path).out.split('\n')[0]
  if (!COMMIT.test(added ?? '')) return `entry ${entry.id}'s row is not committed: commit the checklist first`
  const runs = passingRuns(releaseRuns(top, system), start)
  if (runs.length === 0) {
    return `no passing release run of ${start.version} on ${short(start.commit)}: tick after the release run (start, release run, tick, close)`
  }
  const needs = new Set([NEED_OF[entry.evidence]])
  if (entry.verify.some((item) => NEEDS_RUN.includes(item.split(':')[0]))) needs.add('run')
  if (entry.verify.some((item) => item.startsWith('manual:'))) needs.add('quote')
  const missing = [...needs].filter((kind) => !Object.hasOwn(given, kind))
  if (missing.length > 0) return `entry ${entry.id} needs --evidence ${missing.map((kind) => `${kind}:..`).join(' and ')}`
  const passing = (id) => runs.find((one) => one.id === id)
  if (given.run !== undefined && !passing(given.run)) {
    return `${given.run} is not a passing release run of ${start.version} on ${short(start.commit)}`
  }
  if (given.test !== undefined) {
    const patterns = readDefaultChecks(top).checks?.testFiles ?? []
    if (!isTestFile(given.test, patterns)) return `${safeText(given.test)} is not a test file`
    const problem = fileProblem(git, given.test, start.commit, null)
    if (problem) return problem
  }
  if (given.screenshot !== undefined) {
    if (!/^docs\/.+\.(?:png|jpg|webp)$/.test(given.screenshot)) return `${safeText(given.screenshot)} is not a .png, .jpg or .webp under docs/`
    const problem = fileProblem(git, given.screenshot, 'HEAD', added)
    if (problem) return problem
  }
  if (given['log-line'] !== undefined) {
    const [id, text] = [given['log-line'].slice(0, 12), given['log-line'].slice(13)]
    const run = passing(id)
    if (!run) return `${id} is not a passing release run of ${start.version} on ${short(start.commit)}`
    if (!(system.runLog(top, run, system) ?? '').includes(text)) return `the log of release run ${id} does not hold that text`
  }
  if (given['live-row'] !== undefined) {
    const at = given['live-row'].indexOf('@')
    const [row, path] = [given['live-row'].slice(0, at), given['live-row'].slice(at + 1)]
    if (!path.startsWith('docs/')) return `${safeText(path)} is not under docs/`
    const problem = fileProblem(git, path, 'HEAD', added)
    if (problem) return problem
    const word = new RegExp(`(?:^|[^A-Za-z0-9._-])${row.replace(/[.]/g, '\\.')}(?:[^A-Za-z0-9._-]|$)`)
    const text = git('show', `HEAD:${path}`).out
    if (!text.split('\n').some((line) => word.test(line) && /\bPASS\b/.test(line))) return `${safeText(path)} has no PASS line of ${row}`
  }
  if (given.quote !== undefined) {
    if (!new RegExp(`(?:^|[^0-9A-Za-z-])${entry.id}(?:[^0-9A-Za-z-]|$)`).test(given.quote)) {
      return `the quote does not name entry ${entry.id}: quote owner words that hold the id, e.g. "${entry.id} works"`
    }
    const log = system.ownerLog(top, system)
    if (!log?.path) return `no session log of the owner to read (${safeText(String(log?.why ?? 'none'))})`
    const read = ownerMessages(log.path, system.transcript)
    if (!read.ok) return `the session log cannot be read (${safeText(String(read.why))})`
    const since = Date.parse(start.row.time)
    const quote = normalise(given.quote)
    if (!read.messages.some((one) => one.time > since && normalise(one.text).includes(quote))) {
      return 'no owner message newer than the start row holds that quote'
    }
  }
  return null
}

/** owed.mjs owedLines of each epic in `epics` at the start commit, judged against the release run `run`: an owed check
 * of a commit the run's commit holds is covered by a clean pass. The lines that are left. */
export function owedAtClose({ top, start, run, epics }, system) {
  const git = (...args) => system.git(top, args)
  const t = tools(git, [])
  const covered = run.what === 'pass' && run.clean === true && run.commit === start.commit
  const lines = []
  for (const epic of epics) {
    try {
      lines.push(...owedLines({ top, epic, head: start.commit, t, failureList: null }, { ...system, cwd: () => top })
        .filter((line) => !(covered && line.startsWith('checks: owed to the full run: '))))
    } catch (error) {
      lines.push(`checks: what ${epic} owes cannot be read (${safeText(String(error?.message ?? error)).slice(0, 200)})`)
    }
  }
  return lines
}
