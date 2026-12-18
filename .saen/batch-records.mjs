#!/usr/bin/env node
// batch-records.mjs: the batch records, one line per part of a batch check (batch-check.mjs), and their reader for the
// gates.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's check-records.mjs, opt-in.mjs, run-ledger.mjs and unit-match.mjs beside it. It starts only git,
// from a list of arguments and never through a shell. Importing it runs nothing; it has no command line. The system
// argument of each function is for tests.
//
// THE STORE: `<state folder>/check-records/<repo id>.batches.jsonl`, beside the check records, with their folder and
// file modes, lock, size limit (16 MiB, then `.1`, one kept) and `prev` chain (check-records.mjs THE CHAIN; a line
// that breaks it makes the reader throw). It is a store of its own: a 1.8.4 reader never sees it.
// Every worktree of a repo shares it, and 1.8.x takes a line with any other key as a broken chain, so it keeps the
// keys of 1.8.7 exactly; `owed` (below) goes to `<repo id>.batches.v19.jsonl`, a chain of its own that 1.8.x never
// reads, as `{ of, owed }`: `of` the sha256 of the main store's line. readBatches puts it back on its line.
//
// A LINE: one JSON object, exactly
//   { v: 1, time, epic, commit, base, part, clean, exit, signal, ranS, command, checks, scope } (and `prev`), and on a
//   screens line of kit 1.9.0 also `owed` (written to the second store)
//   time     when the part ended; epic: the epic folder name; commit: HEAD at the start; base: the batch's base
//   part     units (commands.unitAll), units-shared (commands.unitShared) or screens (commands.checksForChange, then
//            commands.runChecks)
//   clean    the tree clean at the start and when the part ended, and HEAD not moved
//   exit     0 only when the part ran to its end and passed; signal: the signal that ended it, or null
//   ranS     the seconds its command ran, without its wait for a lease
//   command  commandHash(part, commands): the sha256 of the settings' texts that the part runs
//   checks   screens: how many checks were named to commands.runChecks, null when it was asked for all; null for units
//   scope    units: full. screens: names (only the named checks), shared (the named ones and commands.keyChecks when
//            set; from 1.8.8 the rest is owed) or full (every browser check; 1.8.8 writes it no more)
//   owed     screens only, optional (ruling R11): how many lines this batch check wrote to the epic's owed record
//            (owed.mjs). A line without it (kit 1.8.7) owes nothing
//
// GREEN: the newest line of every part that is set, on the same commit, has exit 0, no signal and clean true, and is no
// selection that ran nothing (scope names with 0 checks).
//
// ONE MATCHER (1.9.4, story 115.2): every gate that reads these lines (chain-links.mjs batchFacts for check-gate,
// check-chain and rerun; full-check-results.mjs for the full check) asks lineWhy whether a line ran the default refs'
// commands (`commands`: chain-links.mjs batchCommands, with the unit texts and the pool). A line counts when its
// `command` is their commandHash; a units or units-shared line also when it is the commandHash of its own commit's
// text and unit-match.mjs widerWhy takes that text (WIDER LISTS: a stack list that only adds stacks). The reason a
// line does not count names the difference. Every other value is read from the default refs, as before.
//
// Exports:
//   SYSTEM, PARTS, SCOPES, isBatchLine(value)
//   commandsAt(top, commit, system)  { ok, errors, settings, commands } from that commit's .saen/process.json; commands:
//                                    { unitAll, unitShared, keyChecks, checksForChange, runChecks }, null when not set
//   partsOf(commands)                the parts that are set: [] without unitAll (the 1.8.4 rules apply)
//   commandHash(part, commands)      see `command` above
//   stackNames(settings)             broker.stacks.names, [] when not set
//   lineWhy(line, commands, top, system), lineWhys(commands, top, system)   ONE MATCHER below
//   appendPart(line, system)         adds a line; the sha256 of it as stored; throws why it cannot
//   readBatches(filter, system)      the lines of the working folder's repo, oldest first, filter { epic?, commit? }
//   batchState(lines, commit, parts) { green, parts: [{ part, state: green | red | missing, line, why }] }
import { createHash } from 'node:crypto'
import { appendChained, chained, storeName, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { readCommitSettings } from './opt-in.mjs'
import { openState } from './run-ledger.mjs'
import { widerWhy } from './unit-match.mjs'

export const PARTS = Object.freeze(['units', 'units-shared', 'screens'])
export const SCOPES = Object.freeze(['names', 'shared', 'full'])
const SUFFIX = '.batches.jsonl'
const SECOND = '.batches.v19.jsonl'
const SETTINGS_FILE = '.saen/process.json'
const KEYS = ['v', 'time', 'epic', 'commit', 'base', 'part', 'clean', 'exit', 'signal', 'ranS', 'command', 'checks',
  'scope']
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/ // as rerun-records.mjs
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const HEX64 = /^[0-9a-f]{64}$/
const SIGNAL = /^SIG[A-Z0-9]{1,12}$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const isText = (value, shape) => typeof value === 'string' && shape.test(value)
const isCount = (n) => Number.isSafeInteger(n) && n >= 0
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/** check-records.mjs's system (git, state folder, uid, wall clock, repo id). Tests pass their own. */
export const SYSTEM = Object.freeze({ ...RECORDS_SYSTEM })

/** True when `value` is a line of the shape at the top of this file, with exactly its keys (without `prev`). */
export function isBatchLine(value) {
  if (!isObject(value)) return false
  const keys = Object.keys(value)
  const owes = Object.hasOwn(value, 'owed')
  if (keys.length !== KEYS.length + Number(owes) || !KEYS.every((key) => Object.hasOwn(value, key))) return false
  const { v, time, epic, commit, base, part, clean, exit, signal, ranS, command, checks, scope, owed } = value
  if (owes && (part !== 'screens' || !isCount(owed))) return false
  return v === 1 && isText(time, TIME) && !Number.isNaN(Date.parse(time)) && isText(epic, EPIC) &&
    isText(commit, COMMIT) && isText(base, COMMIT) && PARTS.includes(part) && typeof clean === 'boolean' &&
    isCount(exit) && (signal === null || isText(signal, SIGNAL)) && typeof ranS === 'number' &&
    Number.isFinite(ranS) && ranS >= 0 && isText(command, HEX64) && (checks === null || isCount(checks)) &&
    SCOPES.includes(scope) && (part === 'screens' || (scope === 'full' && checks === null))
}

/** A line of the second store: { of, owed }. */
const isOwedLine = (value) => isObject(value) && Object.keys(value).join() === 'of,owed' && isText(value.of, HEX64) &&
  isCount(value.owed)

/** The settings and the batch check's commands at a commit. See the top of this file. */
export function commandsAt(top, commit, system = SYSTEM) {
  const { ok, errors, settings } = readCommitSettings(commit, top)
  const commands = { unitAll: null, unitShared: null, keyChecks: null, checksForChange: null, runChecks: null }
  if (!ok) return { ok, errors, settings, commands }
  for (const key of ['unitAll', 'unitShared', 'keyChecks']) commands[key] = settings.commands[key]
  // the other two are open keys, which opt-in.mjs does not check: read as rerun.mjs reads them
  const shown = system.git(top, ['cat-file', 'blob', `${commit}:${SETTINGS_FILE}`])
  let raw
  try {
    if (shown.status !== 0) throw new Error()
    raw = JSON.parse(shown.stdout).commands ?? {}
  } catch {
    return { ok: false, errors: [`${SETTINGS_FILE} cannot be read`], settings, commands }
  }
  const wrong = []
  for (const key of ['checksForChange', 'runChecks']) {
    const value = Object.hasOwn(raw, key) ? raw[key] : null
    if (value === null || (typeof value === 'string' && value.trim() === '')) continue
    if (typeof value !== 'string') wrong.push(`commands.${key}: must be text`)
    else if (/\{(?:story|port)\}/.test(value)) wrong.push(`commands.${key}: {story} and {port} cannot be filled here`)
    else commands[key] = value
  }
  for (const [set, other] of [['checksForChange', 'runChecks'], ['runChecks', 'checksForChange']]) {
    if (wrong.length > 0 || commands[set] === null || commands[other] !== null) continue
    wrong.push(`commands.${other}: missing; it is required when commands.${set} is set`)
  }
  return { ok: wrong.length === 0, errors: wrong, settings, commands }
}

/** The parts of a batch check that these commands set; none without unitAll. */
export function partsOf(commands) {
  if (typeof commands?.unitAll !== 'string') return []
  return PARTS.filter((part) => part === 'units' || (part === 'units-shared' && commands.unitShared !== null) ||
    (part === 'screens' && commands.checksForChange !== null && commands.runChecks !== null))
}

/** The sha256 of the settings' texts that a part runs. */
export function commandHash(part, commands) {
  const { unitAll, unitShared, checksForChange, runChecks, keyChecks } = commands
  const text = part === 'units' ? unitAll : part === 'units-shared' ? unitShared
    : [checksForChange, runChecks, keyChecks ?? ''].join('\0')
  return createHash('sha256').update(text).digest('hex')
}

/** broker.stacks.names of these settings, [] when not set. */
export const stackNames = (settings) => (Array.isArray(settings?.broker?.stacks?.names) ? settings.broker.stacks.names : [])

/** null when a line ran the default refs' command of its part, else why not (ONE MATCHER above). */
export function lineWhy(line, commands, top, system = SYSTEM) {
  if (commands.hashes[line.part] === line.command) return null
  const other = 'ran other commands than the default branch sets'
  const key = { units: 'unitAll', 'units-shared': 'unitShared' }[line.part]
  const exact = key === undefined || typeof commands.texts?.[line.part] !== 'string' || !(commands.pool?.length > 0)
  if (exact) return other // no pool on the default refs: only their exact command counts, as before 1.9.4
  const own = commandsAt(top, line.commit, system)
  const text = own.commands[key]
  if (!own.ok || typeof text !== 'string' || commandHash(line.part, own.commands) !== line.command) return other
  const wider = widerWhy(commands.texts[line.part], text, commands.pool, stackNames(own.settings))
  return wider === null ? null : `${other}: ${wider}`
}

/** lineWhy for these commands, read once for each commit, part and command. */
export function lineWhys(commands, top, system = SYSTEM) {
  const whys = new Map()
  return (line) => {
    const key = `${line.commit} ${line.part} ${line.command}`
    if (!whys.has(key)) whys.set(key, lineWhy(line, commands, top, system))
    return whys.get(key)
  }
}

/** Adds a part's line of the working folder's repo: the sha256 of its stored line; throws why it cannot. */
export function appendPart(line, system = SYSTEM) {
  if (!isBatchLine(line)) throw new Error('the line is not of the batch record shape')
  const { owed, ...main } = line
  const id = appendChained(main, system, storeName(system, SUFFIX), isBatchLine)
  if (owed !== undefined) appendChained({ of: id, owed }, system, storeName(system, SECOND), isOwedLine)
  return id
}

/** The lines of the working folder's repo, oldest first; [] when there is no store; throws when it cannot be read. */
export function readBatches(filter = {}, system = SYSTEM) {
  const state = openState(system)
  const owed = new Map(chained(state, storeName(system, SECOND), isOwedLine).map(({ record }) => [record.of, record.owed]))
  const sha256 = (text) => createHash('sha256').update(text).digest('hex')
  return chained(state, storeName(system, SUFFIX), isBatchLine)
    .map(({ record, line }) => (owed.has(sha256(line)) ? { ...record, owed: owed.get(sha256(line)) } : record))
    .filter((line) => ['epic', 'commit'].every((key) => filter[key] === undefined || line[key] === filter[key]))
}

/** Why a part's line is not green, or null. */
function redBecause(line) {
  if (line.signal !== null) return `stopped by ${line.signal}`
  if (line.exit !== 0) return `exit ${line.exit}`
  if (!line.clean) return 'the tree was not clean or HEAD moved'
  return line.scope === 'names' && line.checks === 0 ? 'no check ran' : null
}

/** Whether the batch check of `commit` is green for `parts` (partsOf). `lines`: readBatches, oldest first. */
export function batchState(lines, commit, parts) {
  const states = parts.map((part) => {
    const line = lines.findLast((one) => one.commit === commit && one.part === part) ?? null
    const why = line === null ? 'no record' : redBecause(line)
    return { part, state: line === null ? 'missing' : why === null ? 'green' : 'red', line, why }
  })
  return { green: states.length > 0 && states.every((one) => one.state === 'green'), parts: states }
}
