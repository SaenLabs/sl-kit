#!/usr/bin/env node
// review-record.mjs: the review records (kit 1.9.7): when an epic's final review, and its security review where sign-in,
// data or money changed, started and ended, on which commit, with which findings, and which commits fixed them.
// review-gate.mjs reads them before every run of commands.verifyPr on an epic's integration branch.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's batch-records.mjs, check-records.mjs and run-ledger.mjs beside it. It starts only git, from a list of
// arguments and never through a shell. Importing it runs nothing; the system argument of each function is for tests.
//
//   node .saen/review-record.mjs start --epic <folder> --commit <sha> --kind final|security
//       records that a review of <commit> starts (a commit of this repo that holds docs/epics/<folder>); one line, then
//       the new review id alone as the last line
//   node .saen/review-record.mjs done --id <id> --findings <ids|none>
//       records its end and its findings (a comma list of ids such as H1,M2, or none). A review whose start is over 3 h
//       old with no end is stale: it counts as ended, and `done` refuses it (start a new one)
//   node .saen/review-record.mjs fixed --id <id> --commit <sha>
//       binds the fix range <review commit>..<sha> to that review (done first; <sha> must hold the review's commit).
//       Only when there is something to fix (final review #5): the review, or a done review of its epic on the same
//       commit, has findings (hasFindings), or a red full run of the epic (a full-run check record, what fail or cut)
//       or a red units part of its batch check (batch-records.mjs, units or units-shared, exit over 0 or a signal) is
//       on a commit that holds the review's commit and that <sha> holds: the driver binds the fix of a red units:1 or
//       a red full run to both reviews (docs/workflow/drive.md). Else refused, with the reason
//   node .saen/review-record.mjs status [--epic <folder>]
//       one line a review, oldest first: `<id> <kind> <epic> <commit 12> <state>`, the state `open since <time>`,
//       `stale (started <time>, no done in 3 h)` or `done <time>, findings <ids|none>, <attested>`, then its fix
//       ranges; then each --no-review run of full-check.mjs
// Exit codes: 0 done; 1 refused, or the store cannot be read or written; 2 bad arguments, or not started from its file.
//
// THE GUARD LAYER. Where the repo has .saen/agent-runs.mjs (the guard layer's token log hook), `done` needs a line of
// the token log with the stage of the review (final-review; security-review for a security review) whose `time` is at
// or after the start: the review agent's own run. The token logs read: docs/epics/<epic>/_evidence/agent-runs.jsonl of
// this worktree and of the main worktree, and <git common folder>/saen/agent-runs.jsonl (as agent-runs.mjs writes
// them; a link, or a file over 64 MiB, is not read). It is a mistake guard: the log is the user's file. Without the
// guard layer `done` says `self-attested`, and the record keeps `attested: self`.
//
// THE STORE: `<state folder>/check-records/<repo id>.reviews.jsonl`, beside the check records, with their folder and
// file modes, lock, size limit (16 MiB, then `.1`, one kept) and `prev` chain (check-records.mjs THE CHAIN: a line that
// breaks it makes the reader throw). It is a store of its own: the check-record stores keep 1.9.6's keys and kinds, so
// a 1.9.6 reader reads them as before, and one store serves every worktree of a repo.
// A LINE: one JSON object, exactly one of these (and `prev`)
//   { v: 1, time, op: 'start', id, epic, kind, commit }         kind: final or security; commit: a full id
//   { v: 1, time, op: 'done', id, findings, attested }           findings: sorted ids, [] for none; attested: token-log
//                                                                or self
//   { v: 1, time, op: 'fixed', id, commit }                      the fix range is the start's commit..commit
//   { v: 1, time, op: 'no-review', epic, commit, run, reason }   a full run started with --no-review (review-gate.mjs)
//   id: `r` and 12 hex digits; time: when it was written, ISO.
//
// Exports: SYSTEM, STALE_MS, ID, isLine, readLines(system), reviewsOf(lines, now), hasFindings, appendReview(line, system),
// recordNoReview(facts, system), noReviewText(top, epics, system) (release-report.mjs), main(args, system).
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { readBatches } from './batch-records.mjs'
import { appendChained, chained, read as readRecords, storeName, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { openRepo } from './opt-in.mjs'
import { openState, repoPath, safeText } from './run-ledger.mjs'

const NAME = 'review-record'
const SUFFIX = '.reviews.jsonl'
export const STALE_MS = 3 * 60 * 60 * 1000
export const ID = /^r[0-9a-f]{12}$/
const EPIC = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/ // as check-records.mjs takes an epic folder
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const SHA_ARG = /^[0-9a-f]{7,64}$/
const FINDING = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/
const RUN_ID = /^w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8}$/ // as full-check.mjs names a run
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
export const REASON = /^[^\p{C}\p{Zl}\p{Zp}]{10,300}$/u // as full-check.mjs takes --again: printable
const KINDS = ['final', 'security']
const STAGE = { final: 'final-review', security: 'security-review' } // agent-runs.mjs's stages
const MAX_FINDINGS = 200
const MAX_LOG = 64 * 1024 * 1024
const KEYS = {
  start: ['v', 'time', 'op', 'id', 'epic', 'kind', 'commit'],
  done: ['v', 'time', 'op', 'id', 'findings', 'attested'],
  fixed: ['v', 'time', 'op', 'id', 'commit'],
  'no-review': ['v', 'time', 'op', 'epic', 'commit', 'run', 'reason'],
}
const USAGE = [
  'usage: node .saen/review-record.mjs start --epic <folder> --commit <sha> --kind final|security',
  '       node .saen/review-record.mjs done --id <id> --findings <ids|none>',
  '       node .saen/review-record.mjs fixed --id <id> --commit <sha>',
  '       node .saen/review-record.mjs status [--epic <folder>]',
].join('\n')
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isText = (value, shape) => typeof value === 'string' && shape.test(value)
const short = (commit) => commit.slice(0, 12)
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)

/** check-records.mjs's system (git, state folder, repo id, wall clock), and out, err and the random id. Tests pass
 * their own. */
export const SYSTEM = Object.freeze({
  ...RECORDS_SYSTEM,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  newId: () => `r${randomBytes(6).toString('hex')}`,
})

class Refusal extends Error {}
const refuse = (text) => {
  throw new Refusal(text)
}

// ── the store ────────────────────────────────────────────────────────────────
/** True when `value` is a line of one of the shapes at the top of this file, with exactly its keys (without `prev`). */
export function isLine(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (typeof value.op !== 'string' || !Object.hasOwn(KEYS, value.op)) return false
  const keys = KEYS[value.op]
  if (Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) return false
  if (value.v !== 1 || !isText(value.time, TIME) || Number.isNaN(Date.parse(value.time))) return false
  const { op, id, epic, kind, commit, findings, attested, run, reason } = value
  if (op !== 'no-review' && !isText(id, ID)) return false
  if (op === 'start') return isText(epic, EPIC) && KINDS.includes(kind) && isText(commit, COMMIT)
  if (op === 'fixed') return isText(commit, COMMIT)
  if (op === 'done') {
    return ['token-log', 'self'].includes(attested) && Array.isArray(findings) && findings.length <= MAX_FINDINGS &&
      findings.every((one, n) => isText(one, FINDING) && (n === 0 || findings[n - 1] < one))
  }
  return isText(epic, EPIC) && isText(commit, COMMIT) && isText(run, RUN_ID) && isText(reason, REASON)
}

/** The review lines of the working folder's repo, oldest first; [] when there is no store. Throws when it cannot be
 * read (a broken chain, a link, another user's file). */
export const readLines = (system = SYSTEM) =>
  chained(openState(system), storeName(system, SUFFIX), isLine).map((one) => one.record)

/** Adds a line to the store of the working folder's repo; throws why it cannot. */
export function appendReview(line, system = SYSTEM) {
  if (!isLine(line)) throw new Error('the review record is not of a review record shape')
  return appendChained(line, system, storeName(system, SUFFIX), isLine)
}

/** The reviews the lines describe, oldest first: { id, epic, kind, commit, start, done, fixes, state } (done: the
 * done line or null; fixes: the fix commits; state: open, stale or done at `now`, ms). */
export function reviewsOf(lines, now) {
  const found = new Map()
  for (const line of lines) {
    if (line.op === 'start' && !found.has(line.id)) {
      found.set(line.id, { id: line.id, epic: line.epic, kind: line.kind, commit: line.commit, start: line.time, done: null, fixes: [] })
    }
    const one = found.get(line.id)
    if (one === undefined) continue
    if (line.op === 'done' && one.done === null) one.done = line
    if (line.op === 'fixed' && !one.fixes.includes(line.commit)) one.fixes.push(line.commit)
  }
  return [...found.values()].map((one) => ({
    ...one,
    state: one.done !== null ? 'done' : now - Date.parse(one.start) > STALE_MS ? 'stale' : 'open',
  }))
}

/** True when `review` (done) has findings, or a done review of the same epic on the same commit has (a security
 * review's fixes then bind to the final review too): when review-gate.mjs's refusal names `fixed` (final review #5). */
export const hasFindings = (review, reviews) => reviews.some((one) => one.state === 'done' && one.done.findings.length > 0 &&
  one.epic === review.epic && one.commit === review.commit)

/** Text from the store for a Markdown report: escaped so it makes no link, code, cell or tag. */
const md = (text) => safeText(text).replace(/[\\`|[\]]/g, '\\$&').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** For release-report.mjs's runs section (final review #9): the --no-review full runs of `epics` in the review store of
 * the repo at `top`, each with its run, commit, time and reason, or `None.`; a store that cannot be read is said.
 * Never throws. system: its stateDir is used. */
export function noReviewText(top, epics, system = SYSTEM) {
  const head = '#### Full runs started with --no-review\n\n'
  let lines
  try {
    lines = readLines({ ...SYSTEM, stateDir: system.stateDir ?? SYSTEM.stateDir, cwd: () => top })
  } catch (error) {
    return `${head}The review store cannot be read: ${md(why(error))}`
  }
  const runs = lines.filter((one) => one.op === 'no-review' && epics.includes(one.epic))
  if (runs.length === 0) return `${head}None.`
  return head + runs.map((one) => `- \`${one.run}\` on \`${short(one.commit)}\` (${md(one.epic)}), ${one.time}: ${md(one.reason)}`).join('\n')
}

/** Adds the line of a full run started with --no-review (review-gate.mjs); throws why it cannot. */
export const recordNoReview = ({ epic, commit, run, reason }, system = SYSTEM) =>
  appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'no-review', epic, commit, run, reason }, system)

// ── the commands ─────────────────────────────────────────────────────────────
const OPTIONS = { start: ['--epic', '--commit', '--kind'], done: ['--id', '--findings'], fixed: ['--id', '--commit'], status: ['--epic'] }
const GOOD = {
  '--epic': (value) => EPIC.test(value),
  '--commit': (value) => SHA_ARG.test(value),
  '--kind': (value) => KINDS.includes(value),
  '--id': (value) => ID.test(value),
  '--findings': (value) => value === 'none' || (value.split(',').length <= MAX_FINDINGS && value.split(',').every((one) => FINDING.test(one))),
}

/** The command and its options, or null when anything is missing, unknown or badly shaped. */
function parse([command, ...args]) {
  const allowed = Object.hasOwn(OPTIONS, command) ? OPTIONS[command] : null
  if (allowed === null) return null
  const asked = { command }
  for (let at = 0; at < args.length; at += 2) {
    const [name, value] = [args[at], args[at + 1]]
    if (!allowed.includes(name) || value === undefined || !GOOD[name](value) || Object.hasOwn(asked, name.slice(2))) return null
    asked[name.slice(2)] = value
  }
  return command === 'status' || allowed.every((name) => Object.hasOwn(asked, name.slice(2))) ? asked : null
}

/** The top folder of the working folder's repo; refuses outside one. */
function topOf(system) {
  const opened = openRepo(system.cwd())
  if (opened.ok !== true || typeof opened.top !== 'string') refuse('the working folder is not in a git repo')
  return opened.top
}

/** The full id of a commit named by hex digits; refuses when it is no commit of this repo. */
function commitOf(top, sha, system) {
  const ran = system.git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${sha}^{commit}`])
  const full = ran.status === 0 ? ran.stdout.trim() : ''
  if (!COMMIT.test(full)) refuse(`${sha} is not a commit of this repo`)
  return full
}

const holds = (top, a, b, system) => a === b || system.git(top, ['merge-base', '--is-ancestor', a, b]).status === 0

/** The review `id`, read from the store; refuses when there is none. */
function reviewOf(id, system) {
  const one = reviewsOf(readLines(system), system.wall()).find((review) => review.id === id)
  if (one === undefined) refuse(`there is no review ${id}: start one with node .saen/review-record.mjs start`)
  return one
}

/** The token logs agent-runs.mjs writes for `epic` (THE GUARD LAYER at the top of this file), as paths. */
function tokenLogs(top, epic) {
  const common = attempt(() => repoPath(top))
  const main = common?.is === 'read' && basename(common.path) === '.git' ? dirname(common.path) : null
  const evidence = (root) => join(root, 'docs', 'epics', epic, '_evidence', 'agent-runs.jsonl')
  return [...new Set([evidence(top), ...(main === null ? [] : [evidence(main)]),
    ...(common?.is === 'read' ? [join(common.path, 'saen', 'agent-runs.jsonl')] : [])])]
}

/** True when a token log holds a run of `stage` whose time is at or after `since` (ms). */
function loggedRun(paths, stage, since) {
  for (const path of paths) {
    const stat = attempt(() => lstatSync(path, { throwIfNoEntry: false }))
    if (!stat?.isFile() || stat.size > MAX_LOG) continue
    const text = attempt(() => readFileSync(path, 'utf8'), '')
    for (const line of text.split('\n')) {
      const value = line.trim() === '' ? null : attempt(() => JSON.parse(line))
      if (value?.stage === stage && typeof value.time === 'string' && Date.parse(value.time) >= since) return true
    }
  }
  return false
}

function start(asked, top, system) {
  const commit = commitOf(top, asked.commit, system)
  if (system.git(top, ['cat-file', '-e', `${commit}:docs/epics/${asked.epic}`]).status !== 0) {
    refuse(`${short(commit)} has no docs/epics/${asked.epic}: name the epic's folder and a commit of its branch`)
  }
  const id = system.newId()
  if (!ID.test(id)) throw new Error('no review id could be made')
  appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'start', id, epic: asked.epic, kind: asked.kind, commit }, system)
  system.out(`started: ${asked.kind} review of ${asked.epic} on ${short(commit)}; when it ends: node .saen/review-record.mjs done --id ${id} --findings <ids|none>\n`)
  system.out(`${id}\n`)
  return 0
}

function done(asked, top, system) {
  const review = reviewOf(asked.id, system)
  if (review.state === 'done') refuse(`review ${review.id} is done already (${review.done.time})`)
  if (review.state === 'stale') refuse(`review ${review.id} is stale: it started ${review.start} and had no done within 3 h; start a new one`)
  const stage = STAGE[review.kind]
  let attested = 'self'
  if (existsSync(join(top, '.saen', 'agent-runs.mjs'))) {
    if (!loggedRun(tokenLogs(top, review.epic), stage, Date.parse(review.start))) {
      refuse(`the guard layer is on, and the token log has no run of stage ${stage} since review ${review.id} started (${review.start}): run the review agent, then done`)
    }
    attested = 'token-log'
  }
  const findings = asked.findings === 'none' ? [] : [...new Set(asked.findings.split(','))].sort()
  appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'done', id: review.id, findings, attested }, system)
  const said = attested === 'self' ? 'self-attested (no guard layer: no token log was read)' : `the token log holds its ${stage} run`
  system.out(`done: ${review.id}, ${review.kind} review of ${review.epic} on ${short(review.commit)}; findings: ${findings.join(', ') || 'none'}; ${said}\n`)
  return 0
}

/** True when a red full run of the review's epic (a full-run check record whose what is fail or cut), or a red units
 * part of its batch check (a batch line of units or units-shared with an exit over 0 or a signal), is on a commit that
 * holds the review's commit and that `commit` holds: the fix round of a red run (final review #5). */
function redRunBetween(top, review, commit, system) {
  const between = (one) => isText(one.commit, COMMIT) && holds(top, review.commit, one.commit, system) && holds(top, one.commit, commit, system)
  return readRecords({ kind: 'full-run', epic: review.epic }, system).some((one) => ['fail', 'cut'].includes(one.what) && between(one)) ||
    readBatches({ epic: review.epic }, system).some((one) => ['units', 'units-shared'].includes(one.part) &&
      (one.exit !== 0 || one.signal !== null) && between(one))
}

function fixed(asked, top, system) {
  const review = reviewOf(asked.id, system)
  if (review.state !== 'done') refuse(`review ${review.id} is not done: record its end first (done --id ${review.id} --findings <ids|none>)`)
  const commit = commitOf(top, asked.commit, system)
  if (commit === review.commit || !holds(top, review.commit, commit, system)) {
    refuse(`${short(commit)} does not come after the review's commit ${short(review.commit)}: a fix range is <review commit>..<fix commit>`)
  }
  if (!hasFindings(review, reviewsOf(readLines(system), system.wall())) && !redRunBetween(top, review, commit, system)) {
    refuse(`review ${review.id} found nothing (nor did a review of ${review.epic} on ${short(review.commit)}), and no red full run or units part of ${review.epic} ` +
      `is on a commit from ${short(review.commit)} to ${short(commit)}: there is nothing to fix, so a later commit needs a new review`)
  }
  if (review.fixes.includes(commit)) refuse(`${short(review.commit)}..${short(commit)} is bound to review ${review.id} already`)
  appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'fixed', id: review.id, commit }, system)
  system.out(`fixed: ${short(review.commit)}..${short(commit)} is bound to review ${review.id}\n`)
  return 0
}

/** The status lines of the reviews (of one epic when given). */
export function statusLines(lines, now, epic) {
  const reviews = reviewsOf(lines, now).filter((one) => epic === undefined || one.epic === epic)
  const out = []
  for (const one of reviews) {
    const findings = one.done?.findings.join(', ') || 'none'
    const state = one.state === 'done' ? `done ${one.done.time}, findings ${findings}, ${one.done.attested === 'self' ? 'self-attested' : 'token log'}`
      : one.state === 'stale' ? `stale (started ${one.start}, no done in 3 h)` : `open since ${one.start}`
    out.push(`${one.id} ${one.kind} ${one.epic} ${short(one.commit)} ${state}`)
    for (const fix of one.fixes) out.push(`  fix range: ${short(one.commit)}..${short(fix)}`)
  }
  for (const line of lines.filter((one) => one.op === 'no-review' && (epic === undefined || one.epic === epic))) {
    out.push(`no-review: full run ${line.run} on ${short(line.commit)} (${line.epic}), ${line.time}: ${line.reason}`)
  }
  return out.length > 0 ? out : ['no review records']
}

/** Returns the exit code. A test passes its own system. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`) // never a value
    return 2
  }
  try {
    const top = topOf(system)
    const own = { ...system, cwd: () => top }
    if (asked.command === 'start') return start(asked, top, own)
    if (asked.command === 'done') return done(asked, top, own)
    if (asked.command === 'fixed') return fixed(asked, top, own)
    statusLines(readLines(own), own.wall(), asked.epic).forEach((line) => system.out(`${safeText(line)}\n`))
    return 0
  } catch (error) {
    system.err(`${NAME}: ${error instanceof Refusal ? 'refused: ' : 'the review records cannot be read or written: '}${why(error)}\n`)
    return 1
  }
}

/** How node started this script: 'file', 'text' (stdin, -e), 'search' (`node <folder>`), or null when imported. */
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
else if (started !== null) process.exitCode = (process.stderr.write(`${NAME}: start this script from its file, by its full name\n${USAGE}\n`), 2)
