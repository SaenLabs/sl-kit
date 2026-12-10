// approvals-exempt.mjs: which epics the approvals gate leaves alone, and which branch names are a story's, for
// approvals.mjs and the saenlabs-kit `exempt` command.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, run-ledger.mjs (the state folder) and broker-log.mjs (the repo id). Importing runs nothing.
//
// THE LIST. The kit lock's `approvalsExempt` (kit 1.8.1, R17): epic folder names, written by the first sync at kit
// 1.8.1 or later. `approvalsExemptLog` (kit 1.8.2) holds one `{ folder, who, when }` for each name the owner added
// with `saenlabs-kit exempt <folder>`; `saenlabs-kit check` accepts a name that log holds and prints each entry.
//
// THE RECORD ON THIS COMPUTER (review D M1). The first time the gate reads a list for a repo, it records the names in
// `<state folder>/approvals/<repo id>.json` (the state folder as run-ledger.mjs's openState; the repo id as
// broker-log.mjs repoOf; folder 0700, file 0600): `{ "v": 1, "repo": "<id>", "time": "<ISO>", "names": [...] }`. A
// name the default ref's list holds and the record does not is not exempt, with one line that names the folder and
// `saenlabs-kit exempt`. A record that cannot be read or written exempts nothing. The record is a mistake guard, not
// a security boundary: deleted, the next read records the default ref's list again.
//
// STORY IDS IN A NAME (review D L1, L2). A name is lower-cased, and an id is `<epic>.<n>` with an optional letter
// (`12.3a`), compared as numbers: `013.1` and `13.01` are 13.1, `13.2A` is 13.2a. Only ASCII digits and the ASCII dot
// make an id: full-width digits (`１３.１`) or a look-alike dot (U+2024) are not one, so such a branch is not gated by
// its name (the merge and the builder's start still are). Off the story branch pattern an id counts only at the start
// of the name or of a part (after `/`, `-` or `_`), or right after a story word (`story`, `stories`, `s`):
// `feat/12.1-x`, `12.1/impl`, `story-12.1`, `feat/login-12.1`, `s12.1-x`; not `feat/v12.1` or `node20.11`. Branches
// that start `fix/`, `hotfix/`, `review/`, `release/`, `chore/`, `deps/`, `docs/`, `dependabot/`, `fix-` or
// `release-` are never a story's.
//
// Exports: SYSTEM, EXEMPT_WHY, MAX_EXEMPT, isExemptList, isExemptLog, recordName, firstSeen, addSeen, exemptCheck,
// storyIds, normalId, sameId, notStory, patternId.
import { randomBytes } from 'node:crypto'
import { renameSync } from 'node:fs'
import { join } from 'node:path'
import { repoOf } from './broker-log.mjs'
import { openState, saveOnce, SYSTEM as LEDGER_SYSTEM } from './run-ledger.mjs'

/** The verdict's reason for an epic the kit lock lists in `approvalsExempt`. */
export const EXEMPT_WHY = "exempt (the kit lock's approvalsExempt lists it)"
export const MAX_EXEMPT = 10000
const EXEMPT_NAME = /^\d{1,4}-[^/\\\0-\x1f\x7f]{1,200}$/
const WHO = /^[^\0-\x1f\x7f]{1,200}$/
const WHEN = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const FOLDER = 'approvals'
const MAX_RECORD = 2 * 1024 * 1024
const ID = /(?<![\d.])(\d{1,4})\.(\d{1,3})([a-z](?![a-z]))?(?![\d.])/g
const STORY_WORD = /(?:^|[/_-])(?:story|stories|s)$/
const NOT_STORY = /^(?:(?:fix|hotfix|review|release|chore|deps|docs|dependabot)\/|(?:fix|release)-)/

/** What this file asks of the system: the state folder's (run-ledger.mjs) and the repo id. A test passes its own. */
export const SYSTEM = Object.freeze({
  ...LEDGER_SYSTEM,
  repo: (top) => repoOf(top).repo,
  now: () => Date.now(),
})

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const why = (error) => String(error?.message ?? error).replace(/[\0-\x1f\x7f]/g, ' ')

/** True for a lock's `approvalsExempt`: a list of epic folder names (R17, M3). */
export const isExemptList = (list) =>
  Array.isArray(list) && list.length <= MAX_EXEMPT && list.every((n) => typeof n === 'string' && EXEMPT_NAME.test(n))

/** True for a lock's `approvalsExemptLog`: [{ folder, who, when }], each an owner's `saenlabs-kit exempt`. */
export const isExemptLog = (log) =>
  Array.isArray(log) && log.length <= MAX_EXEMPT && log.every((e) => isObject(e) && Object.keys(e).length === 3 &&
    typeof e.folder === 'string' && EXEMPT_NAME.test(e.folder) && typeof e.who === 'string' && WHO.test(e.who) &&
    typeof e.when === 'string' && WHEN.test(e.when) && Number.isFinite(Date.parse(e.when)))

// ── the record on this computer ──────────────────────────────────────────────

/** The record's name in the state folder for a repo id. */
export const recordName = (id) => `${FOLDER}/${id}.json`

function stateOf(top, given) {
  const system = { ...SYSTEM, ...given }
  const id = system.repo(top)
  if (typeof id !== 'string' || id === '') throw new Error('the repo id cannot be read')
  return { system, state: openState(system), name: recordName(id), id }
}

/** The record's names, or null when there is none; throws on a record that is not of this shape. */
function readRecord(state, name) {
  const bytes = state.read(name)
  if (bytes === null) return null
  if (bytes.length > MAX_RECORD) throw new Error('the record is too large')
  const data = JSON.parse(bytes.toString('utf8'))
  if (!isObject(data) || data.v !== 1 || !isExemptList(data.names)) throw new Error('the record is not of its shape')
  return data.names
}

const recordText = (id, names, now) =>
  `${JSON.stringify({ v: 1, repo: id, time: new Date(now).toISOString(), names: [...new Set(names)].sort() })}\n`

/**
 * The names first seen on this computer for the repo at `top`: the record's, or `list` recorded now when there is
 * none. { names } or { error }.
 */
export function firstSeen(top, list, given = SYSTEM) {
  try {
    const { system, state, name, id } = stateOf(top, given)
    for (let tries = 0; tries < 3; tries += 1) {
      const names = readRecord(state, name)
      if (names !== null) return { names }
      if (!isExemptList(list)) return { error: 'the list is not a list of epic folder names' }
      if (saveOnce(state, name, recordText(id, list, system.now()))) return { names: [...list] }
    }
    return { error: 'the record changed while it was written' }
  } catch (error) {
    return { error: why(error) }
  }
}

/**
 * Adds `names` to the record (the owner's `saenlabs-kit exempt`); with no record yet, `seed` (the lock's list) and
 * `names` are recorded. Returns the names recorded; throws when the record cannot be read or written.
 */
export function addSeen(top, names, seed = [], given = SYSTEM) {
  const { system, state, name, id } = stateOf(top, given)
  const had = readRecord(state, name) ?? seed
  const all = [...new Set([...had, ...names])].sort()
  if (!isExemptList(all)) throw new Error('the names are not epic folder names')
  const draft = `${FOLDER}/${randomBytes(8).toString('hex')}.draft`
  if (!saveOnce(state, draft, recordText(id, all, system.now()))) throw new Error('a draft of the record is in the way')
  renameSync(join(state.path, ...draft.split('/')), join(state.path, ...name.split('/')))
  return all
}

/**
 * Whether the gate may exempt `folder`, which the default ref's list `list` holds: { exempt: true } when the record
 * holds it too, else { exempt: false, line }.
 */
export function exemptCheck(top, list, folder, given = SYSTEM) {
  const seen = firstSeen(top, list, given)
  if (seen.names?.includes(folder)) return { exempt: true }
  const first = 'the list first seen on this computer'
  const line = seen.error
    ? `approvals: ${folder} is in approvalsExempt, but ${first} cannot be read (${seen.error})`
    : `approvals: ${folder} is in approvalsExempt but not in ${first}; the owner adds it with saenlabs-kit exempt`
  return { exempt: false, line }
}

// ── story ids in a name ──────────────────────────────────────────────────────

/** The canonical id of `<epic>.<n>[letter]` compared as numbers (`013.1` -> `13.1`), or null. */
export function normalId(text) {
  const m = /^(\d{1,4})\.(\d{1,3})([a-z]?)$/.exec(String(text).toLowerCase())
  return m ? `${Number(m[1])}.${Number(m[2])}${m[3]}` : null
}

/** True when two ids are the same story, compared as numbers. */
export const sameId = (a, b) => normalId(a) !== null && normalId(a) === normalId(b)

/** True for a branch name that is never a story's (`chore/`, `deps/`, `fix-` ...). */
export const notStory = (name) => NOT_STORY.test(name)

/** The ids in a name that count off the pattern (STORY IDS above): [{ id, epic }], in order. */
export function storyIds(name) {
  const lower = String(name).toLowerCase()
  const out = []
  for (const m of lower.matchAll(ID)) {
    const before = lower.slice(0, m.index)
    if (before !== '' && !/[/_-]$/.test(before) && !STORY_WORD.test(before)) continue
    const id = normalId(`${m[1]}.${m[2]}${m[3] ?? ''}`)
    if (id !== null && !out.some((o) => o.id === id)) out.push({ id, epic: Number(m[1]) })
  }
  return out
}

/** The story of a name that fits the story branch pattern (in any letter case): { story, epic }, or null. */
export function patternId(storyBranch, name) {
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = escape(storyBranch).replace('\\{story\\}', '(\\d{1,4}\\.\\d{1,3}[a-z]?)').replaceAll('\\*', '[^/]*')
  const fit = new RegExp(`^${pattern}$`, 'i').exec(name)
  const id = fit ? normalId(fit[1]) : null
  return id ? { story: id, epic: Number(id.split('.')[0]) } : null
}
