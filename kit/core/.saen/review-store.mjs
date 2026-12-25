// review-store.mjs: the review records' store, its line shapes and readers (kit 1.9.8; moved out of review-record.mjs
// by the 119.20 fix pass of live proof row 41). THE STORE and A LINE are described at the top of review-record.mjs,
// whose commands write it; plan-gate.mjs, plan-spec.mjs, review-gate.mjs, rereview-gate.mjs, full-run-rule.mjs,
// release-report.mjs, watchman-review.mjs and watchman-release.mjs read it from here.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and the
// kit's check-records.mjs, run-ledger.mjs and review-fix.mjs (the fix-review line shapes). Importing it runs nothing.
//
// It is its own file so that no module review-record.mjs loads imports review-record.mjs back: `node
// .saen/review-record.mjs start --kind fix-review` import()s full-run-rule.mjs and rereview-gate.mjs (review-fix.mjs)
// while review-record.mjs is the entry program still in its top-level await; an import of review-record.mjs from them
// would wait for that await, which waits for them (Node exits 13, "unsettled top-level await"). Neither this file nor
// any file it imports imports review-record.mjs.
//
// Exports: SYSTEM, STALE_MS, ID, REASON, EPIC, COMMIT, FINDING, KINDS, VERSION, AGENT, MAX_FINDINGS, isText, isLine,
// readLines(system), reviewsOf(lines, now), hasFindings, appendReview(line, system), recordNoReview(facts, system),
// recordRuling(facts, system), recordWhy, usedFor(line), noReviewText(top, epics, system).

import { randomBytes } from 'node:crypto'
import process from 'node:process'
import { appendChained, chained, storeName, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { openState, safeText } from './run-ledger.mjs'
import { fixLine } from './review-fix.mjs'

const SUFFIX = '.reviews.jsonl'
export const STALE_MS = 3 * 60 * 60 * 1000
export const ID = /^r[0-9a-f]{12}$/
export const EPIC = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/ // as check-records.mjs takes an epic folder
export const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
export const FINDING = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/
const RUN_ID = /^w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8}$/ // as full-check.mjs names a run
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
export const REASON = /^[^\p{C}\p{Zl}\p{Zp}]{10,300}$/u // as full-check.mjs takes --again: printable
export const KINDS = ['final', 'security', 'design-attack', 'release', 'fix-review']
export const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,40})?$/ // as release-checks-file.mjs takes a version
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const AGENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
export const MAX_FINDINGS = 200
const KEYS = {
  start: ['v', 'time', 'op', 'id', 'epic', 'kind', 'commit'],
  done: ['v', 'time', 'op', 'id', 'findings', 'attested'],
  fixed: ['v', 'time', 'op', 'id', 'commit'],
  'no-review': ['v', 'time', 'op', 'epic', 'commit', 'run', 'reason'],
  ruling: ['v', 'time', 'op', 'epic', 'commit', 'run', 'session', 'offset'],
}
const RELEASE_START = ['v', 'time', 'op', 'id', 'kind', 'version', 'commit']
const BUILDER_WHY = ['v', 'time', 'op', 'kind', 'what', 'session', 'offset', 'hex']
export const isText = (value, shape) => typeof value === 'string' && shape.test(value)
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

// ── the store ────────────────────────────────────────────────────────────────
/** True when `value` is a line of one of the shapes at the top of review-record.mjs, with exactly its keys (without `prev`). */
export function isLine(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (typeof value.op !== 'string' || !Object.hasOwn(KEYS, value.op)) return false
  const fix = fixLine(value) // 119.20: the fix-review start and the ruling lines of review-fix.mjs
  if (fix !== null) return fix
  const release = value.op === 'start' && value.kind === 'release'
  const asWhy = value.op === 'ruling' && value.kind === 'builder-why'
  const keys = value.op === 'done' && Object.hasOwn(value, 'agent') ? [...KEYS.done, 'agent'] : release ? RELEASE_START : asWhy ? BUILDER_WHY : KEYS[value.op]
  if (Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) return false
  if (value.v !== 1 || !isText(value.time, TIME) || Number.isNaN(Date.parse(value.time))) return false
  const { op, id, epic, kind, commit, findings, attested, run, reason } = value
  if (Object.hasOwn(value, 'agent') && !isText(value.agent, AGENT)) return false
  if (asWhy) return isText(value.what, AGENT) && isText(value.session, SESSION) && Number.isSafeInteger(value.offset) && value.offset >= 0 && isText(value.hex, /^[0-9a-f]{8}$/)
  if (op === 'ruling') {
    return isText(epic, EPIC) && isText(commit, COMMIT) && isText(run, RUN_ID) && isText(value.session, SESSION) &&
      Number.isSafeInteger(value.offset) && value.offset >= 0
  }
  if (op !== 'no-review' && !isText(id, ID)) return false
  if (release) return isText(value.version, VERSION) && isText(commit, COMMIT)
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

/** What used an owner message, for a refusal: the builder run, the review a re-review or accept-review ruling is of,
 * or the full run. */
export const usedFor = (line) => (line.kind === 'builder-why' ? `for the builder run '${line.what}'`
  : line.run === undefined ? `for the ${line.kind ?? 'ruling'} of review ${line.id}` : `for full run ${line.run}`)

/** USED ONCE, under the store's lock (S-L3): a ruling line whose owner message (session and offset), or for a builder
 * --why its quote's hex, a ruling line of the store holds already is refused, so two runs that each read the store
 * before either writes cannot both use one message. */
function onceOnly(line, lines) {
  if (line.op !== 'ruling') return lines
  const used = lines.map((one) => one.record).find((one) => one.op === 'ruling' && ((one.session === line.session && one.offset === line.offset) ||
    (line.kind === 'builder-why' && one.hex === line.hex)))
  if (used !== undefined) throw new Error(`that owner message was used ${usedFor(used)} already: each ruling is used once`)
  return lines
}

/** Adds a line to the store of the working folder's repo; throws why it cannot (a used owner message too: onceOnly). */
export function appendReview(line, system = SYSTEM) {
  if (!isLine(line)) throw new Error('the review record is not of a review record shape')
  return appendChained(line, system, storeName(system, SUFFIX), isLine, (lines) => onceOnly(line, lines))
}

/** The reviews the lines describe, oldest first: { id, epic, kind, commit, start, done, fixes, state } (done: the
 * done line or null; fixes: the fix commits; state: open, stale or done at `now`, ms); a release review has epic null
 * and its `version`. */
export function reviewsOf(lines, now) {
  const found = new Map()
  for (const line of lines) {
    if (line.op === 'start' && !found.has(line.id)) {
      found.set(line.id, { id: line.id, epic: line.epic ?? null, kind: line.kind, commit: line.commit, start: line.time, done: null, fixes: [],
        ...(line.kind === 'release' ? { version: line.version } : {}), ...(line.kind === 'fix-review' ? { base: line.base } : {}) })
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
  one.epic === review.epic && one.commit === review.commit && !['design-attack', 'fix-review'].includes(one.kind)) // a plan's findings fix no code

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

/** Adds the line of an owner ruling a full run used (full-run-rule.mjs); throws why it cannot, and when that owner
 * message (session and offset) is used already: each is used once. */
export function recordRuling({ epic, commit, run, session, offset }, system = SYSTEM) {
  const used = readLines(system).find((one) => one.op === 'ruling' && one.session === session && one.offset === offset)
  if (used !== undefined) throw new Error(`that owner message was used ${usedFor(used)} already: each ruling is used once`)
  return appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'ruling', epic, commit, run, session, offset }, system)
}

/** The line of an owner message a builder run's owner-named --why used (full-run-rule.mjs useOwnerWhy, R22). */
export const recordWhy = ({ what, session, offset, hex }, system = SYSTEM) =>
  appendReview({ v: 1, time: new Date(system.wall()).toISOString(), op: 'ruling', kind: 'builder-why', what, session, offset, hex }, system)
