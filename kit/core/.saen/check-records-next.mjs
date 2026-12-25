// check-records-next.mjs: the second check record store, for everything 1.9.0 adds to a record.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// The store every worktree and clone of a repo shares is also read by 1.8.x, which takes one record with any other key
// or kind as a broken chain. So the main store keeps 1.8.7's keys and kinds exactly, and what is new goes to
// `<repo id>.v19.jsonl`, with a chain of its own that 1.8.x never reads:
//   { of, log?, summary? }   the log and counts of the main-store record whose line has the sha256 `of`
//   a whole record           of a kind only 1.9.0 has (rule-units, merge-readers), `result: not-checked` included,
//                            and `reason` (why it was accepted)
//   a release run (1.9.8)    { v: 1, time, kind: 'release-run', version, commit, clean, what, run, lease }: the full
//                            run of a release (full-run-rule.mjs, written by full-check's runner at its end), commit the
//                            release start commit, what pass, fail, cut or incomplete (RELEASE_RUN), run the run's id,
//                            lease the lease id or null; release-checks.mjs tick and close read it (isReleaseRun)
// check-records.mjs owns the chain and the record shape and passes them in as `store` ({ chained, appendChained,
// storeName, isRecord }), so this file imports nothing from it. Importing it runs nothing.
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { openRepo } from './opt-in.mjs'
import { openState, safeText } from './run-ledger.mjs'

export const NEW_KINDS = Object.freeze(['rule-units', 'merge-readers'])
export const OPTIONAL = Object.freeze(['log', 'summary', 'result', 'reason'])
export const SUFFIX = '.v19.jsonl'
const HEX64 = /^[0-9a-f]{64}$/
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const isCount = (n) => Number.isSafeInteger(n) && n >= 0

/** The optional keys: `log` a path, `summary` null or counts, `result` only `not-checked`, only of a new kind (never
 * exit 0, with files), so no reader of an older kind can take it for a run; `reason` 10 to 300 characters, only of a
 * new kind. */
export function isOptionalOk({ kind, log, summary, result, reason, exit, files }) {
  const counts = summary === undefined || summary === null || (typeof summary === 'object' &&
    Object.keys(summary).join() === 'pass,fail,skip' && Object.values(summary).every(isCount))
  return counts && (log === undefined || (typeof log === 'string' && log.length <= 4096 && !HIDDEN.test(log))) &&
    (result === undefined || (result === 'not-checked' && NEW_KINDS.includes(kind) && exit > 0 &&
      Array.isArray(files) && files.length > 0)) &&
    (reason === undefined || (NEW_KINDS.includes(kind) && typeof reason === 'string' && !HIDDEN.test(reason) &&
      [...reason].length >= 10 && [...reason].length <= 300))
}
export const RELEASE_RUN = Object.freeze(['pass', 'fail', 'cut', 'incomplete']) // a release run's what
const RUN_KEYS = ['v', 'time', 'kind', 'version', 'commit', 'clean', 'what', 'run', 'lease']
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-[0-9A-Za-z.]{1,40})?$/ // as release-checks-file.mjs takes a version
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const RUN_ID = /^w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8}$/ // as full-check.mjs names a run
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
/** True when `value` is a release-run record of the shape at the top of this file, with exactly its keys. */
export function isReleaseRun(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (Object.keys(value).length !== RUN_KEYS.length || !RUN_KEYS.every((key) => Object.hasOwn(value, key))) return false
  const { v, time, kind, version, commit, clean, what, run, lease } = value
  const text = (one, shape) => typeof one === 'string' && shape.test(one)
  return v === 1 && kind === 'release-run' && text(time, TIME) && !Number.isNaN(Date.parse(time)) &&
    text(version, VERSION) && text(commit, COMMIT) && typeof clean === 'boolean' && RELEASE_RUN.includes(what) &&
    text(run, RUN_ID) && (lease === null || text(lease, UUID))
}
const shapeOf = (isRecord) => (value) => {
  if (value === null || typeof value !== 'object') return false
  if (!Object.hasOwn(value, 'of')) return (isRecord(value) && NEW_KINDS.includes(value.kind)) || isReleaseRun(value)
  return Object.keys(value).every((key) => ['of', 'log', 'summary'].includes(key)) &&
    typeof value.of === 'string' && HEX64.test(value.of) && isOptionalOk(value)
}
/** Adds a checked record to the store it belongs to; the sha256 of its stored line (of the main store's for a record
 * that is in both). */
export function writeRecord(record, system, store) {
  const second = (line) => store.appendChained(line, system, store.storeName(system, SUFFIX), shapeOf(store.isRecord))
  if (record.result !== undefined || NEW_KINDS.includes(record.kind)) return second(record)
  const { log, summary, ...main } = record
  const id = store.appendChained(main, system, store.storeName(system), store.isRecord)
  if (log !== undefined || summary !== undefined) {
    try {
      second({ of: id, ...(log === undefined ? {} : { log }), ...(summary === undefined ? {} : { summary }) })
    } catch (error) {
      system.err?.(`broker: the record's log and counts not written (${safeText(error.message).slice(0, 300)})\n`)
    }
  }
  return id
}
/** Adds a release-run record (isReleaseRun) to the second store: the sha256 of its stored line (its id is the first 12
 * hex). Throws why it cannot. */
export function writeReleaseRun(record, system, store) {
  if (!isReleaseRun(record)) throw new Error('the record is not of the release-run shape')
  return store.appendChained(record, system, store.storeName(system, SUFFIX), shapeOf(store.isRecord))
}
/** Both stores as [{ record, line }]: the main store's, each with its log and counts, then the second store's own.
 * Throws for a broken chain in either. */
export function readBoth(system, store) {
  const state = openState(system)
  const second = store.chained(state, store.storeName(system, SUFFIX), shapeOf(store.isRecord))
  const sides = new Map(second.filter((one) => one.record.of).map(({ record: { of, ...more } }) => [of, more]))
  const main = store.chained(state, store.storeName(system)).map(({ record, line }) =>
    ({ record: { ...record, ...sides.get(sha256(line)) }, line }))
  return [...main, ...second.filter((one) => !one.record.of)]
}
/** What the names of this repo's logs start with: the logs folder is shared by every repo. */
export const logPrefix = (system, store) => `${sha256(store.storeName(system)).slice(0, 12)}-`
/** The epic's integration branch: the committed setting integrationBranch with {NN} and {slug} filled, else
 * feature/epic-<folder>, as merge-check.mjs reads it. */
function integrationOf(settingsText, epic) {
  let template = null
  try { template = JSON.parse(settingsText ?? '').integrationBranch } catch { /* no settings: the default */ }
  const parts = /^(\d+)-(.+)$/.exec(epic)
  if (typeof template !== 'string' || template === '' || !parts) return `feature/epic-${epic}`
  return template.replaceAll('{NN}', parts[1]).replaceAll('{slug}', parts[2])
}
/** For test-summary.mjs's pruneLogs, by a log's name: false (remove) for this repo's logs, unless a red record of an
 * epic whose integration branch exists names it. Another repo's logs are always kept. */
export function keeper(system, store) {
  const top = openRepo(system.cwd())
  const live = new Map()
  const settings = top.ok ? system.git(top.top, ['show', 'HEAD:.saen/process.json']).stdout : null
  const branch = (epic) => live.get(epic) ?? (live.set(epic, top.ok && system.git(top.top,
    ['rev-parse', '--verify', '--quiet', `refs/heads/${integrationOf(settings, epic)}`]).status === 0), live.get(epic))
  const own = logPrefix(system, store)
  const red = readBoth(system, store).map((one) => one.record)
    .filter((one) => one.log && one.exit !== 0 && one.epic !== null && branch(one.epic))
  const keep = new Set(red.map((one) => basename(one.log, '.log')))
  return (id) => !id.startsWith(own) || keep.has(id)
}
