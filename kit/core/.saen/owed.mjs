#!/usr/bin/env node
// owed.mjs: what a batch check owes to the full run at the epic's PR (the OWED record), the PR rule's lines for it, and
// what every heavy run (batch-check.mjs, full-check.mjs) checks and says before it starts: the Node version, the plan.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and the
// kit's scripts beside it. It starts only git, through the system's or the caller's function, from a list of arguments.
// Importing it runs nothing; it has no command line. The system argument of each function is for tests.
//
// A BATCH CHECK NEVER RUNS THE FULL CHAIN (owner, 2026-12-15). Its screens part runs the checks that
// commands.checksForChange names. When that answer is FULL or SHARED, or it cannot be known (no map, or no check named
// for changed code), the part runs the named checks and commands.keyChecks (when set), and everything else is owed:
// one line in the epic's owed record, and the screens line of the batch record (batch-records.mjs) says how many lines
// it wrote (`owed`). With commands.keyChecks not set it runs the named checks only (none: nothing runs, which is green),
// and one line says how to set it. KEY CHECKS FOR CODE (kit 1.9.5, ruling R3): commands.keyChecks also runs, beside
// the named checks, when any changed path is neither a document nor a test file; that case owes nothing (scope names). The screens part gets SAEN_SHARDS: batchWorkers (top-level), fewer only when its
// share of the CPUs is smaller than that many times fullCheck.cpuPerShard.
//
// THE OWED RECORD: `<state folder>/check-records/<repo id>.owed-<epic>.jsonl`, beside the check records, with their
// modes, lock and `prev` chain (check-records.mjs): an edit by hand to any line but the newest breaks the chain, and a
// line taken out shows in the batch records' counts (an edit to the newest line alone leaves no trace). A line, exactly:
//   { v: 1, time, epic, commit, checks, reason }
//   commit   HEAD of the batch check; checks: what it owes, sorted, each once: check names (1 to 200 characters, no
//            leading or trailing white space, no leading dash, no control character), or the one name FULL, which is
//            never a check's name: every browser check; reason: why it was not run there (1 to 300 characters)
//
// THE PR RULE (owedLines; check-gate.mjs pr, under the 1.8.5 rules). An owed line whose commit is in the PR's history is
// covered by a full-run record of the epic (check-records.mjs; never a re-run, whose list is a filter) that is clean, on
// that commit or a later one of the PR's history, and ran every check: it passed, was cut with every cut file cleared
// (check-chain.mjs uncleared), or failed with its complete list (chain-links.mjs redStart), or with its red and cut list
// once every cut file is cleared (red-cut.mjs, kit 1.9.5: until then it ran only the checks that ran). Each owed check
// not covered:
//   checks: owed to the full run: <check, or every browser check> (batch check of <sha 12>: <reason>); run node
//   .saen/full-check.mjs start
// NOTHING OWED IS DROPPED: for each commit whose screens lines say they owe n lines, the owed record must hold at least n
// lines of that commit (two batch checks of one commit at once: whole lines, the larger count once). Fewer, a record
// that is gone, or one that cannot be read, refuse with one line. A 1.8.7 line without `owed` owes nothing.
//
// THE NODE VERSION (nodeCheck). Before any part starts: `.nvmrc` (its first line: a version, compared as ^ that
// version; an alias such as lts/* or node cannot be judged) and package.json engines.node (a range: || sets of
// comparators with >=, >, <, <=, =, ^, ~, x and *, and hyphen ranges). A Node outside one refuses with one line naming
// the Node found and the range; one that cannot be judged gives one line, and the run goes on. Then (119.15) tool-check.mjs
// toolCheck: its tools line comes first in the notes, and its refusal is this one; then, only with checks.worktreeReady
// true on the default refs, worktree-setup.mjs setupRefusal: a worktree never set up, or stale, is refused. A part that ends in under
// 10 s with exit 1 or 127, with no test result in its log, adds "check `node --version`" (nodeHint).
//
// THE PLAN LINE (batchPlan, fullPlan): one line at the start: the planned time (for each part the mean of its last 3
// runs, the slowest part counting; or "no earlier run"), and the CPUs and shards of each part.
//
// Exports: OWED_ALL, SYSTEM, screensPlan, shardsOf, batchPlan, fullPlan, nodeCheck, nodeFits, nodeHint, isOwed,
// appendOwed, readOwed, owedLines.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { readBatches } from './batch-records.mjs'
import { redStart } from './chain-links.mjs'
import { uncleared } from './check-chain.mjs'
import { appendChained, chained, read as readRecords, storeName, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { openState, safeText } from './run-ledger.mjs'
import { summarize } from './test-summary.mjs'
import { SYSTEM as TOOLS, toolCheck } from './tool-check.mjs'
import { setupRefusal } from './worktree-setup.mjs'

export const OWED_ALL = 'FULL'
const KEYS = ['v', 'time', 'epic', 'commit', 'checks', 'reason']
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/ // eslint-disable-line no-control-regex
const MAX_NAME = 200
const MAX_REASON = 300
const HINT_MS = 10_000
const RUNS = 3
const short = (sha) => String(sha).slice(0, 12)
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const at = (top, system) => ({ ...system, cwd: () => top })
const storeOf = (system, epic) => storeName(system, `.owed-${epic}.jsonl`)
const minutes = (seconds) => `${(seconds / 60).toFixed(1)} min`

/** check-records.mjs's system (git, state folder, uid, wall clock, repo id). Tests pass their own. */
export const SYSTEM = Object.freeze({ ...RECORDS_SYSTEM })

// ── the screens part ─────────────────────────────────────────────────────────
/**
 * What the screens part runs: { scope (names | shared), names, key (run commands.keyChecks), said (lines), owed (null,
 * or { checks, reason }) }. rest: null when the named checks are all it needs, else why the rest is not known. code:
 * the change touches a path that is neither a document (change-map.mjs isDocument) nor a test file (ruling R3, kit
 * 1.9.5): then commands.keyChecks runs beside the named checks too, with scope names and nothing owed.
 */
export function screensPlan({ rest, names, keyChecks, code = false }) {
  if (rest === null) {
    const key = code === true && keyChecks !== null
    return { scope: 'names', names, key, owed: null,
      said: [key ? `${names.length} checks and commands.keyChecks (the change touches code)` : `${names.length} checks`] }
  }
  const key = keyChecks !== null
  const ran = key ? `${names.length} named checks and commands.keyChecks`
    : names.length > 0 ? `the ${names.length} named checks only` : 'no check here'
  const said = [`${ran}; every other browser check is owed to the full run at the PR (${rest})`]
  if (!key) {
    said.push('set commands.keyChecks in .saen/process.json to the command that runs the key journeys, so that a ' +
      'batch check runs them when a shared file changes')
  }
  return { scope: key || names.length === 0 ? 'shared' : 'names', names, key, said,
    owed: { checks: [OWED_ALL], reason: rest } }
}

/** The shards of the screens part: { shards, fewer (null, or why fewer than batchWorkers) }. */
export function shardsOf(settings, share) {
  const [workers, per] = [settings.checks.batchWorkers, settings.fullCheck.cpuPerShard]
  const shards = Math.min(workers, Math.max(1, Math.floor(share / per)))
  const fewer = shards < workers ? `fewer than batchWorkers ${workers}: ${share} CPUs at ${per} a shard` : null
  return { shards, fewer }
}

/** "about <m> min (...)" from each part's earlier run times in seconds, or "no earlier run". */
function planned(times) {
  if (times.length === 0 || times.some((list) => list.length === 0)) return 'no earlier run'
  const means = times.map((list) => list.slice(-RUNS).reduce((a, b) => a + b, 0) / list.slice(-RUNS).length)
  const most = Math.min(RUNS, ...times.map((list) => list.length))
  return `about ${minutes(Math.max(...means))} (the mean of the last ${most === 1 ? 'run' : `${most} runs`})`
}

/** The batch check's plan line. lines: the repo's batch records (readBatches), oldest first. */
export function batchPlan({ parts, share, shards, lines }) {
  const times = parts.map((part) => lines.filter((one) => one.part === part && one.signal === null).map((one) => one.ranS))
  const each = parts.map((part) => (part !== 'screens' ? `${part} ${share} CPUs`
    : `screens ${share} CPUs and ${shards.shards} shards${shards.fewer === null ? '' : ` (${shards.fewer})`}`))
  return `plan: ${planned(times)}; ${each.join('; ')}`
}

/** The full run's plan line. plan: full-check-results.mjs planOf; runs: the repo's earlier full-run records. */
export function fullPlan({ plan, runs }) {
  const time = planned([runs.filter((one) => one.signal === null).map((one) => one.ranS)])
  if (!plan.on || plan.cpu === undefined) {
    const no = plan.on ? 'the CPUs the broker grants' : 'the CPUs the broker grants, no SAEN_SHARDS (commands.unitAll is not set)'
    return `plan: ${time}; the full run: ${no}`
  }
  const { min, max } = plan.cpu
  const cpus = max === undefined || max === min ? `${min}${max === undefined ? ' or more' : ''}` : `${min} to ${max}`
  const shards = Math.max(1, Math.floor(min / plan.perShard))
  return `plan: ${time}; the full run: ${cpus} CPUs, ${shards} shards or more (${plan.perShard} CPUs a shard)`
}

// ── the Node version ─────────────────────────────────────────────────────────
const PARTIAL = /^v?(\d+)(?:\.(\d+|[xX*]))?(?:\.(\d+|[xX*]))?$/
/** [major, minor, patch], null for a part not given or a wildcard (and every part after it); null when not a version. */
function partial(text) {
  const m = PARTIAL.exec(text)
  if (m === null) return null
  const parts = [m[1], m[2], m[3]].map((one) => (one === undefined || /^[xX*]$/.test(one) ? null : Number(one)))
  const cut = parts.indexOf(null)
  return cut === -1 ? parts : [...parts.slice(0, cut), null, null].slice(0, 3)
}
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const filled = (parts) => parts.map((one) => one ?? 0)
const bump = (v, i) => (i === 0 ? [v[0] + 1, 0, 0] : i === 1 ? [v[0], v[1] + 1, 0] : [v[0], v[1], v[2] + 1])
const TESTS = { '>=': (c) => c >= 0, '>': (c) => c > 0, '<': (c) => c < 0, '<=': (c) => c <= 0 }

/** One comparator as bounds [[op, version]], or null when it cannot be judged. */
function bounds(token) {
  if (/^[xX*]?$/.test(token)) return []
  const [, op = '=', rest] = /^(>=|<=|>|<|=|\^|~>?)?(.*)$/.exec(token)
  const parts = partial(rest)
  if (parts === null) return null
  const known = parts.filter((one) => one !== null).length
  const low = filled(parts)
  const last = known - 1
  if (op === '>=') return [['>=', low]]
  if (op === '<') return [['<', low]]
  if (op === '>') return known === 3 ? [['>', low]] : [['>=', bump(low, last)]]
  if (op === '<=') return known === 3 ? [['<=', low]] : [['<', bump(low, last)]]
  if (op === '=') return known === 3 ? [['>=', low], ['<=', low]] : [['>=', low], ['<', bump(low, last)]]
  if (op.startsWith('~')) return [['>=', low], ['<', bump(low, known === 1 ? 0 : 1)]]
  const first = low.slice(0, known).findIndex((one) => one > 0) // ^
  return [['>=', low], ['<', bump(low, first === -1 ? last : first)]]
}

/** True when the Node version `found` fits the range, false when not, null when the range cannot be judged. */
export function nodeFits(found, range) {
  const version = partial(String(found))
  if (version === null || version.includes(null) || typeof range !== 'string') return null
  const sets = range.split('||').map((set) => {
    const text = set.trim().replace(/(>=|<=|>|<|=|\^|~>?)\s+/g, '$1')
    const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(text)
    const tokens = hyphen ? [`>=${hyphen[1]}`, `<=${hyphen[2]}`] : text.split(/\s+/)
    const all = tokens.map(bounds)
    return all.includes(null) ? null : all.flat()
  })
  if (sets.includes(null)) return null
  return sets.some((set) => set.every(([op, v]) => TESTS[op](compare(version, v))))
}

/** Reads a small file of the work tree as text, or null. */
const textOf = (top, name) => attempt(() => readFileSync(join(top, name), 'utf8').slice(0, 64 * 1024))

/** { refuse } (one line: the Node is outside a range the repo names) or { notes } (lines; none when all is well). */
export function nodeCheck(top, found = process.versions.node, system = { tools: TOOLS, setup: undefined }) {
  const asks = []
  const nvmrc = textOf(top, '.nvmrc')
  if (nvmrc !== null) {
    const text = nvmrc.split('\n')[0].trim()
    asks.push({ from: '.nvmrc', text, range: /^v?\d+(?:\.\d+){0,2}$/.test(text) ? `^${text.replace(/^v/, '')}` : null })
  }
  const engines = attempt(() => JSON.parse(textOf(top, 'package.json'))?.engines?.node)
  if (typeof engines === 'string') asks.push({ from: 'package.json engines.node', text: engines.trim(), range: engines })
  const notes = []
  for (const { from, text, range } of asks) {
    const shown = safeText(text).slice(0, 100)
    const fits = range === null ? null : nodeFits(found, range)
    if (fits === false) {
      return { refuse: `this is Node ${found}, and ${from} asks for ${shown}: switch to a Node in that range (nvm use), ` +
        'then run again. Nothing ran' }
    }
    if (fits === null) notes.push(`${from} holds ${shown}, which cannot be judged here; the run goes on with Node ${found}`)
  }
  const tools = toolCheck(top, { ...system.tools, node: () => ({ version: found, path: process.execPath }) }) // 119.15
  if (tools.refuse) return { refuse: tools.refuse }
  const unset = setupRefusal(top, system.setup) // only with checks.worktreeReady true on the default refs
  return unset ? { refuse: unset } : { notes: [...tools.notes, ...notes] }
}

const RESULT_LINE = /^\s*(?:(?:not )?ok \d+|[✓✔✖×↓] |FAIL\s)/m
/** The hint for a part that ended at once with exit 1 or 127 and whose log shows no test result, or null. */
export const nodeHint = (exit, ms, log = '') => ((exit === 1 || exit === 127) && ms < HINT_MS &&
  !RESULT_LINE.test(log) && summarize(log).counts === null ? 'check `node --version`' : null)

// ── the owed record ──────────────────────────────────────────────────────────
/** Why `name` cannot be an owed check, or null. */
function nameProblem(name) {
  if (typeof name !== 'string' || name === '' || name.length > MAX_NAME) return `is not 1 to ${MAX_NAME} characters`
  if (name.trim() !== name) return 'has white space at its start or end'
  if (name.startsWith('-')) return 'starts with a dash'
  return HIDDEN.test(name) ? 'has a control character' : null
}

/** True when `value` is an owed line of the shape at the top of this file, with exactly its keys (without `prev`). */
export function isOwed(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (Object.keys(value).length !== KEYS.length || !KEYS.every((key) => Object.hasOwn(value, key))) return false
  const { v, time, epic, commit, checks, reason } = value
  const text = (one, shape) => typeof one === 'string' && shape.test(one)
  return v === 1 && text(time, TIME) && !Number.isNaN(Date.parse(time)) && text(epic, EPIC) && text(commit, COMMIT) &&
    Array.isArray(checks) && checks.length > 0 &&
    checks.every((one, n) => nameProblem(one) === null && (n === 0 || checks[n - 1] < one)) &&
    typeof reason === 'string' && reason.length > 0 && reason.length <= MAX_REASON && !HIDDEN.test(reason)
}

/** Adds an owed line for the working folder's repo: the sha256 of the stored line. Throws why it cannot, naming a bad
 * check. */
export function appendOwed({ epic, commit, checks, reason }, system = SYSTEM) {
  for (const name of checks) {
    const problem = nameProblem(name)
    if (problem !== null) throw new Error(`the owed check ${JSON.stringify(safeText(String(name)))} ${problem}`)
  }
  const line = { v: 1, time: new Date(system.wall()).toISOString(), epic, commit, checks: [...new Set(checks)].sort(),
    reason: safeText(String(reason)).slice(0, MAX_REASON) }
  if (!isOwed(line)) throw new Error('the owed line is not of the owed shape')
  return appendChained(line, system, storeOf(system, epic), isOwed)
}

/** The owed lines of an epic, oldest first; [] when there are none. Throws when the record cannot be read. */
export function readOwed({ epic }, system = SYSTEM) {
  return chained(openState(system), storeOf(system, epic), isOwed).map((one) => one.record)
}

/** The PR rule's lines for what the epic owes (see the top of this file). t: check-chain.mjs tools; failureList: the
 * default refs' commands.failureList hash, or null. git doubts are thrown as t throws them. */
export function owedLines({ top, epic, head, t, failureList = null }, system = SYSTEM) {
  const own = at(top, system)
  let [owed, batches, records] = [[], [], []]
  try {
    owed = readOwed({ epic }, own)
  } catch (error) {
    return [`checks: the owed record of ${epic} cannot be read (${why(error)}): nothing owed may be dropped; run ` +
      'node .saen/full-check.mjs start, and ask the owner about the record']
  }
  try {
    batches = readBatches({ epic }, own)
  } catch (error) {
    return [`checks: the batch records cannot be read: ${why(error)}`]
  }
  const lines = []
  const need = new Map()
  for (const line of batches) {
    if (line.part === 'screens' && (line.owed ?? 0) > 0) need.set(line.commit, Math.max(need.get(line.commit) ?? 0, line.owed))
  }
  for (const [commit, n] of need) {
    const have = owed.filter((one) => one.commit === commit).length
    if (have < n) {
      lines.push(`checks: the batch check of ${short(commit)} owes ${n} line${n === 1 ? '' : 's'} to the full run and the ` +
        `owed record holds ${have}: it was changed or removed; nothing owed may be dropped, ask the owner`)
    }
  }
  if (owed.length === 0) return lines
  try {
    records = readRecords({ epic }, own).map((record, n) => ({ ...record, n }))
  } catch (error) {
    return [...lines, `checks: check records cannot be read: ${why(error)}`]
  }
  const ranAll = (run) => run.kind === 'full-run' && run.clean === true && t.isAncestor(run.commit, head) &&
    uncleared(run, records).length === 0 && (run.what === 'pass' || run.what === 'cut' || // a red one's cuts too (1.9.5)
      (run.what === 'fail' && failureList !== null && redStart(run, { top, epic, failureList }, system).checks !== undefined))
  const runs = records.filter(ranAll)
  for (const one of owed) {
    if (!t.isAncestor(one.commit, head)) continue // not in the PR's code: its new commits have batch checks of their own
    if (runs.some((run) => t.isAncestor(one.commit, run.commit))) continue
    for (const name of one.checks) {
      const shown = name === OWED_ALL ? 'every browser check' : safeText(name)
      lines.push(`checks: owed to the full run: ${shown} (batch check of ${short(one.commit)}: ${safeText(one.reason)}); ` +
        'run node .saen/full-check.mjs start')
    }
  }
  return [...new Set(lines)]
}
