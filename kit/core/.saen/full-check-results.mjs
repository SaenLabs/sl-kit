#!/usr/bin/env node
// full-check-results.mjs: the parts of full-check.mjs before and after the run: whether a full run may start and with
// how much room, its record, and what it leaves for the steps after it (the list of every failed check, and its map).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git, from a list of arguments, and /bin/bash
// with the repo's own commands.failureList (never with any other text). Importing it runs nothing; it has no command
// line. The system argument of each function is for tests.
//
// WHEN. All of this needs commands.unitAll in the settings of the run's commit; without it full-check.mjs does as kit
// 1.8.4 did, and only THE RECORD is used.
//
// BEFORE THE RUN (planOf). A full run is refused
//   - when the unit parts of the batch check (commands.unitAll, and commands.unitShared when set) are not green on the
//     run's commit, or on one it only follows with documents of its epic's folder or docs/releases/. The newest batch
//     line of each part counts (batch-records.mjs). This holds for an epic when the settings at the merge base of the
//     commit and the default branch set commands.unitAll (no default branch: when the commit's own do); an epic that
//     began before that keeps the older rule. When they do and the commit's own do not: merge the default branch. A line
//     made with another command than the default refs set does not count, unless its commit's own unit text only
//     widens their stack list (batch-records.mjs ONE MATCHER, 1.9.4); the refusal names the difference
//   - when the epic's newest full run in this history passed, or was red with its complete list, and re-runs can carry
//     it to this commit (check-chain.mjs noNewRun): fix, then rerun.mjs. `--again "<reason>"` starts one all the same.
//     What cannot be read never holds a full run back
//   - inside a live lease (SAEN_LEASE) with fewer CPUs than a full run needs.
// THE REVIEW RULE (kit 1.9.7, after the rules above, with or without unitAll): review-gate.mjs reviewRule; `noReview`
// (--no-review) starts a run anyway, recorded by the runner (`run`). start and plan print the `review rule:` line. The
// plan keeps `review` (id, `no-review` or null; closeRun puts it in the result) and `label` (the lease's, labelOf).
// THE PASS RECORD (kit 1.9.7): after a run that passed, closeRun saves local-gate.mjs's pass record through verify's own
// checks (passFor) when verify runs the same commands.verifyPr; the result keeps `passRecord` (`saved`, or `not saved:
// <why>`, also for a run that changed). wait and status print `review: <id>` and `local-gate pass record: <...>`.
// THE ROOM. It needs fullCheck.minShards x fullCheck.cpuPerShard CPUs, or all beside the reserve on a smaller computer
// (one line says so), and its own lease waits until it has them. With SAEN_BROKER=off, or a broker that refuses, there
// is no grant: it runs without SAEN_SHARDS, as full-check.mjs says.
//
// THE COMMAND'S ENVIRONMENT (envOf), besides what full-check.mjs gives every run:
//   SAEN_SHARDS         the CPUs granted / fullCheck.cpuPerShard, rounded down, at least 1; fixed for the whole run
//   SAEN_KEEP_GOING     1: go on after a red part, so that one run finds every failure
//   SAEN_MAP_DIR        an empty folder for the map of which checks a change touches (change-map.mjs); none, and an
//                       inherited one removed, when a saved map stands for the run's own code (age 0): `map: kept
//                       from <commit>`
//   SAEN_RUN_DIR        an empty folder for the results of the parts; commands.failureList gets the same one. It stays
//   SAEN_COMPLETE_FILE  a file that is not there: the command writes the one line `complete` in it after every part and
//                       shard ran, red or green. Without it the run is not complete
//
// AFTER THE RUN (closeRun).
//   red     a run that ended by itself with the result `failed`: commands.failureList is run (2 minutes at most), its
//           names are saved (THE SAVED LIST) and added to the failure log (at most 200). The list is complete, and a
//           chain of re-runs may start from it, only when all of these hold: SAEN_COMPLETE_FILE says `complete`, no
//           file was cut, the tree was clean and HEAD had not moved, nothing was left running, the run has its record,
//           and the list has a name in it and fits. Else one line says why, and that a new full run is needed
//   red and cut (kit 1.9.5, red-cut.mjs): when cut files alone keep the list from complete, and each is a path that
//           can be named to commands.runChecks (no `group:` line), the list is saved `complete: false` as before and
//           the cut files go in the second store: the result gets `redCut: true`, and its lines say to clear each cut
//           file with a cut-rerun on the run's commit, then to fix and re-run (each re-run runs them again)
//   maps    a run that passed while the computer was not loaded keeps its map for every reader; a red one with a
//           complete list keeps it for its own chain only; no other run keeps one (a red and cut run's map is partial)
// A run that was stopped, timed out or ended by a signal leaves neither. Any run: its times and end report (file-times.mjs)
// and its CPU starvation (shard-demand.mjs; envOf starts the watch, closeRun ends it, SAEN_SHARDS_SUGGESTED in envOf).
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
// THE SECOND STORE (kit 1.9.5): `<repo id>.fullfails.v195.jsonl` (red-cut.mjs CUT_SUFFIX), with the same modes, lock
// and chain, which kit 1.9.2 to 1.9.4 never read: one line `{ of, cut }` for a red and cut run's list (of: the sha256
// of its stored line). readList puts `cut` back on that line.
//
// Exports:
//   SYSTEM, MAX_NAMES, MAX_NAME, isFailList(value)
//   epicOfRun, appendRunRecord, planOf, logAgain, envOf, closeRun, linesOf   for full-check.mjs; see each
//   saveList(entry, system)            entry: { epic, commit, run, record, complete, checks, failureList }, as a line
//                                      has them (checks in any order, repeated or not), and `cut`: a red and cut
//                                      run's cut files. Adds the line of the working folder's repo and returns it,
//                                      without `prev`, with `cut` when its second line was written; throws why not
//   readList({ epic, record }, system) the newest line of that epic and full-run line, without `prev`, with `cut` when
//                                      it has a second line; null when there is none; throws when a store cannot be
//                                      read
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, mkdirSync, openSync, readFileSync, readSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { batchState, lineWhys, readBatches } from './batch-records.mjs'
import { classRange, leastCpus, reserveOf } from './broker-caps.mjs'
import { roomNote } from './broker-full-only.mjs'
import { grantOf } from './broker.mjs'
import { batchCommands } from './chain-links.mjs'
import { defaultRefCommits, noNewRun } from './check-chain.mjs'
import { findMap, saveMap } from './change-map.mjs'
import { appendChained, chained, covers, storeName, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { addFailure } from './failure-log.mjs'
import { gitEnv, readCommitSettings } from './opt-in.mjs'
import * as TIMES from './file-times.mjs'
import { CUT_SUFFIX, cutNames, isCutList } from './red-cut.mjs'
import * as DEMAND from './shard-demand.mjs'
import { parseFailureList } from './rerun.mjs'
import { logOverride, SYSTEM as LEASE_SYSTEM } from './require-lease.mjs'
import { labelOf, reviewRule } from './review-gate.mjs'
import { appendLine, openState, safeText } from './run-ledger.mjs'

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
const LEASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const INTEGRATION = 'feature/epic-{NN}-{slug}'
// the full run's record (R14 M2): its `what` for each result; refused ran nothing and writes none
const RECORD_WHAT = { passed: 'pass', cut: 'cut', changed: 'changed', incomplete: 'incomplete', failed: 'fail', 'timed-out': 'fail', 'over-memory': 'fail', cancelled: 'fail' }
const STOP_SIGNAL = { cancelled: 'SIGTERM', 'timed-out': 'SIGTERM', 'over-memory': 'SIGKILL' }
const REMOTE_REFS = ['origin/HEAD', 'origin/main', 'origin/master'].map((name) => `refs/remotes/${name}`)
const LOCAL_REFS = ['refs/heads/main', 'refs/heads/master']
const HISTORY = 1000 // how far back a green unit part is looked for
const LIST_MS = 120_000
const MAX_OUTPUT = 16 * 1024 * 1024
const LOG_NAMES = 200 // as failure-log.mjs takes them
const FILES = { map: 'map', out: 'out', complete: 'complete.txt' } // in the run's folder
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)
const short = (commit) => commit.slice(0, 12)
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
export function saveList({ epic, commit, run, record, complete, checks, failureList, cut }, system = SYSTEM) {
  const names = [...new Set(checks)].sort()
  const time = new Date(system.wall()).toISOString()
  const whole = { v: 1, time, epic, commit, run, record, complete: complete === true && names.length > 0,
    checks: names, failureList }
  const short = names.every((name) => typeof name !== 'string' || name.length <= MAX_NAME)
  const fits = names.length <= MAX_NAMES && short && Buffer.byteLength(JSON.stringify(whole)) <= MAX_LINE
  const line = fits ? whole : { ...whole, complete: false, checks: [] }
  if (!isFailList(line)) throw new Error('the failure list is not of the saved shape')
  const id = appendChained(line, system, storeName(system, SUFFIX), isFailList)
  const files = cut === undefined || line.complete || line.checks.length === 0 ? null : cutNames(cut)
  const second = files === null ? null : { of: id, cut: files } // a red and cut run (red-cut.mjs)
  if (second === null || Buffer.byteLength(JSON.stringify(second)) > MAX_LINE) return line
  appendChained(second, system, storeName(system, CUT_SUFFIX), isCutList)
  return { ...line, cut: files }
}

/** A full run's list. See the top of this file. */
export function readList({ epic, record }, system = SYSTEM) {
  const state = openState(system)
  const cuts = new Map(chained(state, storeName(system, CUT_SUFFIX), isCutList).map((one) => [one.record.of,
    one.record.cut]))
  const found = chained(state, storeName(system, SUFFIX), isFailList)
    .findLast((one) => one.record.epic === epic && one.record.record === record)
  if (found === undefined) return null
  const cut = cuts.get(sha256(found.line))
  return cut === undefined ? found.record : { ...found.record, cut }
}

// ── the full run's record (kit 1.8.2, R14 M2) ────────────────────────────────

/**
 * The epic folder of the run: --epic, else the one HEAD's branch names through the commit's integrationBranch
 * (`feature/epic-{NN}-{slug}` when not set): `<NN>-<slug>`, or with no {slug} the one docs/epics/<NN>-* of the commit.
 * { epic } or { why }.
 */
export function epicOfRun(asked, top, commit, system) {
  if (asked !== undefined) return { epic: asked }
  const branch = system.git(top, ['symbolic-ref', '-q', '--short', 'HEAD'])
  const name = branch.ok ? branch.stdout.toString('utf8').trim() : ''
  const shown = system.git(top, ['cat-file', 'blob', `${commit}:.saen/process.json`])
  const set = shown.ok ? attempt(() => JSON.parse(shown.stdout.toString('utf8'))?.integrationBranch, null) : null
  const template = typeof set === 'string' && set.includes('{NN}') ? set : INTEGRATION
  const escaped = template.replace(/[.*+?^$()|[\]\\]/g, '\\$&')
  const body = escaped.replace(/\{NN\}/, '(?<nn>\\d{1,4})').replace(/\{slug\}/, '(?<slug>[^/]+)')
  const found = new RegExp(`^${body}$`).exec(name)
  const none = { why: 'no epic: pass --epic <folder> to start, or run it on the epic\'s integration branch' }
  if (found === null) return none
  const { nn, slug } = found.groups
  if (slug !== undefined) return EPIC.test(`${nn}-${slug}`) ? { epic: `${nn}-${slug}` } : none
  const listed = system.git(top, ['ls-tree', '-d', '--name-only', `${commit}:docs/epics`])
  const isOne = (name) => EPIC.test(name) && Number(/^(\d+)-/.exec(name)?.[1]) === Number(nn)
  const folders = listed.ok ? listed.stdout.toString('utf8').split('\n').filter(isOne) : []
  return folders.length === 1 ? { epic: folders[0] } : none
}

/**
 * Appends the full run's record to the check-record store (check-records.mjs append), the only full-run evidence the
 * PR rule trusts: { kind: 'full-run', epic, story: null, commit, clean, files (the cut files, with the sha256 of
 * each one's bytes at the commit; a group line or a path the commit lacks: of the line), exit, signal, ranS, lease,
 * what (pass, cut, changed, incomplete or fail), argv (the sha256 of the command) }. { hash } (the sha256 of its stored
 * line, as append returns it) when written, else { why }.
 */
export function appendRunRecord(facts, system) {
  const { top, commit, epicAsked, result, same, exit, seconds, leaseId, cut, command } = facts
  const what = RECORD_WHAT[result]
  if (what === undefined) return { hash: null }
  const epic = epicOfRun(epicAsked, top, commit, system)
  if (epic.why !== undefined) return epic
  const files = [...new Set(cut ?? [])].sort().map((path) => {
    const blob = path.startsWith('group:') ? null : system.git(top, ['cat-file', 'blob', `${commit}:${path}`])
    return { path, sha256: blob?.ok ? sha256(blob.stdout) : sha256(path) }
  })
  const record = {
    v: 1, time: new Date(system.wall()).toISOString(), kind: 'full-run', story: null, epic: epic.epic, commit,
    clean: same === true, files, exit: Number.isSafeInteger(exit?.code) && exit.code >= 0 ? exit.code : 1,
    signal: STOP_SIGNAL[result] ?? (typeof exit?.signal === 'string' ? exit.signal : null),
    ranS: Math.max(0, Math.round(seconds * 1000) / 1000),
    lease: typeof leaseId === 'string' && LEASE_ID.test(leaseId) ? leaseId : null, what, argv: sha256(command ?? ''),
  }
  try {
    return { hash: system.appendRecord(record, top, system) ?? null }
  } catch (error) {
    return { why: error instanceof Error ? error.message : String(error) }
  }
}

// ── before the run ───────────────────────────────────────────────────────────
/** The system of the kit's stores, for the repo at `top`, from full-check.mjs's own. */
const storesOf = (top, { stateDir, wall }) => ({ ...SYSTEM, stateDir, wall, cwd: () => top, err: () => {} })

/** Whether the unit parts must be green first: the settings at a merge base with the default branch set unitAll. */
function unitsFirst(top, commit, own, stores) {
  const resolve = (refs) => refs.map((ref) => stores.git(top, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]))
    .filter((ran) => ran.status === 0).map((ran) => ran.stdout.trim())
  const remote = resolve(REMOTE_REFS)
  const tips = [...new Set(remote.length > 0 ? remote : resolve(LOCAL_REFS))]
  const bases = tips.map((tip) => stores.git(top, ['merge-base', tip, commit]).stdout.trim())
    .filter((id) => COMMIT.test(id))
  if (bases.length === 0) return own
  return bases.some((base) => {
    const { ok, settings } = readCommitSettings(base, top)
    return ok ? typeof settings.commands.unitAll === 'string' : own
  })
}

/** Why the unit parts are not green for `commit`, one text a part; [] when they are. */
function unitProblems(top, commit, epic, parts, stores) {
  const listed = stores.git(top, ['rev-list', `--max-count=${HISTORY}`, commit, '--'])
  const history = new Set(listed.status === 0 ? listed.stdout.split('\n') : [])
  const folders = [...(epic === undefined ? [] : [`docs/epics/${epic}`]), 'docs/releases']
  const known = new Map()
  const counts = (line) => {
    const at = line.commit
    if (!known.has(at)) known.set(at, history.has(at) && covers({ commit: at }, commit, folders, top, stores))
    return known.get(at)
  }
  const refs = defaultRefCommits((...args) => stores.git(top, args))
  const commands = refs.length === 0 ? null : batchCommands(top, refs, stores)
  if (commands?.line !== undefined) return [commands.line.replace(/^checks: /, '')]
  const whyOf = commands === null ? () => null : lineWhys(commands, top, stores) // batch-records.mjs ONE MATCHER
  const lines = readBatches({}, stores)
  return parts.flatMap((part) => {
    const on = (one) => one.part === part && counts(one)
    const line = lines.findLast((one) => on(one) && whyOf(one) === null)
    if (line === undefined) {
      const newest = lines.findLast(on)
      return [`${part}: ${newest === undefined ? 'no record' : whyOf(newest)}`]
    }
    const { state, why: red } = batchState([line], line.commit, [part]).parts[0]
    return state === 'green' ? [] : [`${part}: ${red} on ${short(line.commit)}`]
  })
}

/**
 * Whether a full run of `commit` may start, and with how much room: { on: false } with no commands.unitAll, { refused }
 * (the reason), or { on: true, perShard, cpu, note }: cpu the range its own lease asks for, note the line for a
 * computer too small for it, or null. `settings`: the commit's; again: the reason for a run that is not needed. See
 * BEFORE THE RUN at the top of this file.
 */
export function planOf(asked, system) {
  const plan = unitPlan(asked, system)
  if (plan.refused !== undefined) return plan
  const { top, commit, noReview, run } = asked
  const rule = reviewRule({ top, commit, noReview, run, via: 'full-check' }, storesOf(top, system))
  if (rule.refused !== undefined) return { refused: rule.refused }
  if (run === undefined) attempt(() => system.out(`${rule.line}\n`)) // start and plan say it; the runner does not
  return { ...plan, review: rule.review ?? (rule.noReview === undefined ? null : 'no-review'), label: labelOf(rule, run) }
}

/** planOf without THE REVIEW RULE. */
function unitPlan({ settings, top, commit, epicAsked, again }, system) {
  const { unitAll, unitShared } = settings.commands ?? {}
  const on = typeof unitAll === 'string'
  const stores = storesOf(top, system)
  if (unitsFirst(top, commit, on, stores)) {
    if (!on) {
      return { refused: 'commands.unitAll is set where this branch began and not in HEAD: merge the default branch' }
    }
    const { epic } = epicOfRun(epicAsked, top, commit, system)
    const parts = ['units', ...(typeof unitShared === 'string' ? ['units-shared'] : [])]
    let problems
    try {
      problems = unitProblems(top, commit, epic, parts, stores)
    } catch (error) {
      return { refused: `the batch records cannot be read: ${why(error)}` }
    }
    const command = `node .saen/batch-check.mjs --epic ${epic ?? '<epic folder>'} --parts ${parts.join(',')}`
    const said = `the unit tests are not green on ${short(commit)} (${problems.join('; ')}); run first: ${command}`
    if (problems.length > 0) return { refused: said }
    const needless = again !== undefined || epic === undefined ? null
      : noNewRun({ top, epic, head: commit, commands: commandsOf(top, commit, stores) }, stores)
    if (needless !== null) return { refused: needless }
  }
  if (!on) return { on }
  const perShard = settings.fullCheck.cpuPerShard
  const cpus = attempt(() => system.cpus())
  if (!Number.isInteger(cpus) || cpus < 1) return { on, perShard, note: null } // the broker says so itself
  const [range, env] = [classRange('final', settings, cpus), system.env()]
  const least = Math.min(cpus - reserveOf(settings, cpus, 0).reserveCpu, leastCpus(settings))
  const min = Math.max(range.min, least)
  const cpu = { min, max: range.max === undefined ? undefined : Math.max(min, range.max) }
  if (env.SAEN_BROKER === 'off') return { on, perShard, cpu, note: null }
  const outer = env.SAEN_LEASE === undefined ? null : attempt(() => grantOf(env.SAEN_LEASE, system))
  if (outer === null) return { on, perShard, cpu, note: roomNote({ class: 'final' }, { settings, cpus }) }
  if (outer.cpu >= least) return { on, perShard, cpu, note: null }
  const few = `inside lease ${safeText(env.SAEN_LEASE)}, which has ${outer.cpu} CPUs; a full run needs ${least}`
  return { refused: `${few} (fullCheck.minShards x cpuPerShard): start it outside broker.mjs run` }
}

/** Writes the reason of `--again` to the override log (require-lease.mjs): a promise of true, or false. */
export const logAgain = (top, reason, state) => logOverride('full-check start --again', reason, { ...LEASE_SYSTEM,
  cwd: () => top, append: async (value) => appendLine(state, 'guard-overrides.jsonl', value) })

/**
 * What the command gets besides full-check.mjs's own variables; makes its folders in the run's folder `dir`. With
 * `top`, `commit` and `system` (116.2): when the map a reader would choose (change-map.mjs findMap) stands for the
 * same code as `commit` (age 0), SAEN_MAP_DIR is undefined, so that full-check-time.mjs timeEnv removes an inherited
 * one, no map folder is made, and plan.reused is { map: 'kept from <commit 12>' } for the run's result.
 */
export function envOf(plan, dir, lease, top, commit, system) {
  const suggested = DEMAND.watch(lease, dir, top, commit, system) // 118.10: the CPU watch; SAEN_SHARDS_SUGGESTED
  if (!plan.on) return {}
  const found = top === undefined ? {} : findMap({ top, base: commit, head: commit, maxCommits: 0 }, storesOf(top, system))
  if (found.commit !== undefined) plan.reused = { map: `kept from ${short(found.commit)}` }
  for (const name of [...(plan.reused ? [] : [FILES.map]), FILES.out]) mkdirSync(join(dir, name), { mode: 0o700 })
  return { ...suggested, SAEN_SHARDS: lease === null ? undefined : String(Math.max(1, Math.floor(lease.cpu.grant / plan.perShard))),
    SAEN_KEEP_GOING: '1', SAEN_MAP_DIR: plan.reused ? undefined : join(dir, FILES.map),
    SAEN_RUN_DIR: join(dir, FILES.out), SAEN_COMPLETE_FILE: join(dir, FILES.complete) }
}

// ── after the run ────────────────────────────────────────────────────────────
/** True when the command wrote the one line `complete` in its file: this user's regular file, read through no link. */
function saysComplete(path) {
  return attempt(() => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const bytes = Buffer.alloc(16)
      const size = fstatSync(fd).isFile() ? readSync(fd, bytes, 0, bytes.length, 0) : 0
      return /^complete\n?$/.test(bytes.toString('latin1', 0, size))
    } finally {
      closeSync(fd)
    }
  }, false)
}

/** The commands of a commit's settings, as they are there; {} when they cannot be read. */
const commandsOf = (top, commit, stores) =>
  attempt(() => JSON.parse(stores.git(top, ['cat-file', 'blob', `${commit}:.saen/process.json`]).stdout).commands) ?? {}

/** Runs the commit's commands.failureList: { command, names, bad }, bad null or why the list is not known. */
function readFailures(top, commit, dir, stores) {
  const command = commandsOf(top, commit, stores).failureList ?? ''
  const none = (bad) => ({ command: String(command), names: [], bad })
  if (typeof command !== 'string' || command.trim() === '') return none('commands.failureList is not set')
  if (/\{(?:story|port)\}/.test(command)) return none('commands.failureList: {story} and {port} cannot be filled here')
  const env = gitEnv({ SAEN_RUN_DIR: join(dir, FILES.out) })
  const ran = spawnSync('/bin/bash', ['-c', command], { cwd: top, env, shell: false, maxBuffer: MAX_OUTPUT,
    stdio: ['ignore', 'pipe', 'ignore'], timeout: LIST_MS, killSignal: 'SIGKILL' })
  if (ran.error || ran.status !== 0) {
    return none(`commands.failureList failed (${ran.error?.code ?? ran.signal ?? `exit ${ran.status}`})`)
  }
  try {
    const names = [...new Set(parseFailureList(ran.stdout))].sort()
    return { command, names, bad: names.length === 0 ? 'commands.failureList named no check' : null }
  } catch (error) {
    return none(why(error).replace(/; no check was run$/, ''))
  }
}

/** Saves a red run's failures: { failed, complete, notComplete, and redCut: true for a red and cut run }. */
function saveFailures(facts, stores) {
  const { top, commit, epic, runId, dir, same, cut, left, record } = facts
  const { command, names, bad } = readFailures(top, commit, dir, stores)
  const said = saysComplete(join(dir, FILES.complete))
  const ran = left !== null && left.length === 0 && same === true // nothing left running, the tree as it was
  let notComplete = bad ?? (!said ? 'the command did not say that every part ran'
    : cut === null || cut.length > 0 ? 'files were cut by a time limit'
      : left === null || left.length > 0 ? 'something was left running'
        : same !== true ? 'the tree was not clean or HEAD moved' : null)
  const cutOnly = bad === null && said && ran && Array.isArray(cut) && cut.length > 0 // red and cut (red-cut.mjs)
  let redCut = false
  try {
    if (typeof record !== 'string') throw new Error('the run has no check record')
    const line = saveList({ epic, commit, run: runId, record, complete: notComplete === null, checks: names,
      failureList: sha256(command), ...(cutOnly ? { cut } : {}) }, stores)
    if (line.checks.length < names.length) notComplete = 'the list is too long to be saved'
    redCut = line.cut !== undefined && line.checks.length === names.length
  } catch (error) {
    notComplete = `the list was not saved: ${why(error)}`
  }
  const complete = notComplete === null
  addFailure({ epic, story: null, source: 'run', what: `full run: ${names.length} failed checks`, commit, complete,
    checks: names.filter((name) => name.length <= MAX_NAME).slice(0, LOG_NAMES) }, stores)
  return { failed: names, complete, notComplete, ...(redCut ? { redCut } : {}) }
}

/**
 * What a run leaves: the keys to add to its result (failed, complete, notComplete for a red one; map when there was one
 * to keep). `facts`: { top, commit, epic, runId, dir, result, ended (it ended by itself and failed), same, cut, left,
 * loaded, record }. Never throws. See AFTER THE RUN at the top of this file.
 */
export async function closeRun(plan, facts, system) {
  const review = plan.review == null ? {} : { review: plan.review }
  return { ...closeUnits(plan, facts, system), ...review, ...(await passAfter(facts, system)), ...TIMES.afterRun(facts, system), ...DEMAND.afterRun(facts, system) }
}

/** THE PASS RECORD: { passRecord: 'saved' | 'not saved: <why>' } for a run that passed or changed, else {}.
 * local-gate.mjs is loaded here, never at the top: its own top-level await loads workers.mjs, which loads this file. */
async function passAfter({ top, commit, result, dir }, system) {
  if (result === 'changed') return { passRecord: 'not saved: HEAD, its tree or the clean state changed during the run' }
  if (result !== 'passed') return {}
  try {
    const { passFor, SYSTEM: GATE_SYSTEM } = await import('./local-gate.mjs')
    const { commit: head, command: judged, save } = passFor(top, { ...GATE_SYSTEM, out: () => {}, err: () => {} })
    const shown = storesOf(top, system).git(top, ['cat-file', 'blob', `${commit}:.saen/process.json`])
    if (head !== commit) return { passRecord: `not saved: HEAD is not ${short(commit)}` }
    if (judged !== attempt(() => JSON.parse(shown.stdout).commands.verifyPr)) { // the text the run ran
      return { passRecord: "not saved: verify runs another commands.verifyPr (the merge base's, optIn.judgeFromMain)" }
    }
    const at = JSON.parse(readFileSync(join(dir, 'started'), 'utf8')).at
    save(Math.max(0, (system.wall() - at) / 60_000))
    return { passRecord: 'saved' }
  } catch (error) {
    return { passRecord: `not saved: ${why(error)}` }
  }
}

/** closeRun's part for the unit parts (AFTER THE RUN). */
function closeUnits(plan, facts, system) {
  if (!plan.on) return {}
  const { top, commit, dir, result, ended, loaded } = facts
  const stores = storesOf(top, system)
  const source = join(dir, FILES.map)
  try {
    const red = ended ? saveFailures(facts, stores) : {}
    if (result !== 'passed' && red.complete !== true) return red
    if (result === 'passed' && loaded) return { map: 'not kept: the computer was loaded' }
    const chain = result !== 'passed'
    const kept = saveMap(source, commit, stores, { chain })
    const said = chain ? 'kept for the re-runs of this run only' : 'kept'
    const not = `not kept: ${kept.why?.replace(/^the map was not kept: /, '')}`
    return { ...red, map: kept.why === undefined ? said : not }
  } catch (error) {
    return { failed: [], complete: false, notComplete: why(error) }
  } finally {
    attempt(() => rmSync(source, { recursive: true, force: true }))
  }
}

/** The lines that wait and status print after a run's others: every failed check, never only the first. */
export function linesOf({ path, record, result }) {
  const lines = [...(typeof result?.review === 'string' ? [`review: ${result.review}`] : []),
    ...(typeof result?.passRecord === 'string' ? [`local-gate pass record: ${result.passRecord}`] : []),
    ...(typeof result?.map === 'string' ? [`map: ${result.map}`] : []), ...TIMES.linesOf(result), ...DEMAND.linesOf(result)]
  if (!Array.isArray(result?.failed)) return lines
  const rerun = `node .saen/rerun.mjs --run ${join(path, FILES.out)} --since ${short(record?.commit ?? '')}`
  const cut = `clear each of the ${result.cut?.length} cut files with a cut-rerun on ${short(record?.commit ?? '')} ` +
    `(node .saen/full-check.mjs cut --run ${basename(path)}); after the fix: ${rerun}, which runs them again`
  const next = result.complete === true ? `the list is complete; after the fix: ${rerun}`
    : result.redCut === true ? `the list is red and cut: ${cut}`
      : `the list is not complete (${result.notComplete}): a new full run is needed after the fix`
  const names = result.failed.map((name) => `failed: ${name}`)
  return [...lines, `failed checks: ${names.length}; ${next}`, ...names]
}
