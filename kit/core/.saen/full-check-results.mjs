#!/usr/bin/env node
// full-check-results.mjs: what a full run (full-check.mjs) leaves for the steps after it: its list
// of every failed check.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. Importing it runs nothing; it has no command line. The system
// argument of each function is for tests.
//
// THE SAVED LIST: `<state folder>/check-records/<repo id>.fullfails.jsonl`, beside the check records, with their folder
// and file modes, lock, size limit (16 MiB, then `.1`, one kept) and `prev` chain (check-records.mjs THE CHAIN; a line
// that breaks it makes the reader throw). The chain of re-runs reads a red full run's failures only from here.
// A LINE: one JSON object, exactly
//   { v: 1, time, epic, commit, run, record, complete, checks, failureList } (and `prev`)
//   time         when it was saved; epic: the epic folder name; commit: the commit the run was on, a full id
//   run          the run folder's id; record: the sha256 of the run's full-run line (check-records.mjs append)
//   complete     true only when a chain of re-runs may start from this list: the run finished every part and shard, and
//                `checks` is every failed check of it. Never true with no checks
//   checks       the names, sorted by code unit, each once
//   failureList  the sha256 of the text of commands.failureList
// A LIST THAT DOES NOT FIT is never cut: with more than 5,000 names, one of more than 500 characters, or a line over
// 1 MiB, the line is saved with `checks: []` and `complete: false`.
//
// Exports:
//   SYSTEM, MAX_NAMES, MAX_NAME, isFailList(value)
//   saveList(entry, system)            entry: { epic, commit, run, record, complete, checks, failureList }, as a line
//                                      has them (checks in any order, repeated or not). Adds the line of the working
//                                      folder's repo and returns it, without `prev`; throws why it cannot
//   readList({ epic, record }, system) the newest line of that epic and full-run line, without `prev`; null when there
//                                      is none; throws when the store cannot be read
import { appendChained, chained, storeName, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { openState } from './run-ledger.mjs'

export const MAX_NAMES = 5000
export const MAX_NAME = 500
const SUFFIX = '.fullfails.jsonl'
const MAX_LINE = 1024 * 1024 - 100 // check-records.mjs's limit, less the `prev` it adds
const KEYS = ['v', 'time', 'epic', 'commit', 'run', 'record', 'complete', 'checks', 'failureList']
const EPIC = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/ // as check-records.mjs takes an epic folder
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const HEX64 = /^[0-9a-f]{64}$/
const RUN_ID = /^w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8}$/ // as full-check.mjs names a run
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const isText = (value, shape) => typeof value === 'string' && shape.test(value)
const isName = (value) => typeof value === 'string' && value.trim() !== '' && value.length <= MAX_NAME
const inOrder = (names) => names.every((name, at) => at === 0 || names[at - 1] < name)

/** check-records.mjs's system (git, state folder, uid, wall clock, repo id). Tests pass their own. */
export const SYSTEM = Object.freeze({ ...RECORDS_SYSTEM })

// ── the saved list ───────────────────────────────────────────────────────────
/** True when `value` is a line of the shape at the top of this file, with exactly its keys (without `prev`). */
export function isFailList(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const keys = Object.keys(value)
  if (keys.length !== KEYS.length || !KEYS.every((key) => Object.hasOwn(value, key))) return false
  const { v, time, epic, commit, run, record, complete, checks, failureList } = value
  return v === 1 && isText(time, TIME) && !Number.isNaN(Date.parse(time)) && isText(epic, EPIC) &&
    isText(commit, COMMIT) && isText(run, RUN_ID) && isText(record, HEX64) && typeof complete === 'boolean' &&
    Array.isArray(checks) && checks.length <= MAX_NAMES && checks.every(isName) && inOrder(checks) &&
    (!complete || checks.length > 0) && isText(failureList, HEX64)
}

/** Saves a red full run's list. See the top of this file. */
export function saveList({ epic, commit, run, record, complete, checks, failureList }, system = SYSTEM) {
  const names = [...new Set(checks)].sort()
  const time = new Date(system.wall()).toISOString()
  const whole = { v: 1, time, epic, commit, run, record, complete: complete === true && names.length > 0,
    checks: names, failureList }
  const short = names.every((name) => typeof name !== 'string' || name.length <= MAX_NAME)
  const fits = names.length <= MAX_NAMES && short && Buffer.byteLength(JSON.stringify(whole)) <= MAX_LINE
  const line = fits ? whole : { ...whole, complete: false, checks: [] }
  if (!isFailList(line)) throw new Error('the failure list is not of the saved shape')
  appendChained(line, system, storeName(system, SUFFIX), isFailList)
  return line
}

/** A full run's list. See the top of this file. */
export function readList({ epic, record }, system = SYSTEM) {
  const lines = chained(openState(system), storeName(system, SUFFIX), isFailList).map((one) => one.record)
  return lines.findLast((line) => line.epic === epic && line.record === record) ?? null
}
