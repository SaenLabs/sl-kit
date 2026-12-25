#!/usr/bin/env node
// chain-links.mjs: the parts of the batch rule and the PR rule that kit 1.8.5 added, for check-gate.mjs,
// check-chain.mjs and rerun.mjs: which rules an epic has, what a batch line proves, the red full run that may start a
// chain of re-runs, the facts of each link, and the fix stories.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and the
// kit's scripts beside it. It starts only git, through the `git(...args)` function its caller gives ({ status, stdout
// }) or the system's, from a list of arguments. Importing it runs nothing; it has no command line. EVERY DOUBT
// REFUSES: what git or a store cannot answer is a line or a Doubt, never a pass.
//
// WHICH RULES (rulesOf). The 1.8.5 rules apply when `.saen/process.json` at the merge base of the epic's tip and the
// default ref sets commands.unitAll; else the 1.8.4 rules. When the default branch sets it and the tip does not, each
// refusal also says to merge the default branch.
// A BATCH LINE (batch-records.mjs) counts only when its `command` is commandHash of the default refs' commands, or for
// a unit part the text of its commit that only widens the stack list (batch-records.mjs lineWhy, 1.9.4). A
// green `screens` line covers the commits after its base up to its commit; with scope full, every ancestor of its
// commit. A clean full run that passed counts as such a line of scope full, at its time among them; the units are still
// asked for. The newest line of a part on a commit decides there. `units` and `units-shared` are green on a commit when
// the newest line on it, or on a commit it only follows with documents, is green.
// THE BATCH RULE (batchLines): every commit since the base, on a merged branch too, that changes more than documents
// needs a green screens line (when the repo sets that part) or a passing link that covers it; and the units parts must
// be green on the tip. Documents: docs/epics/<epic>/, docs/releases/, and another epic's documents that are as they
// are on the default branch (check-chain.mjs tools). A red full run that may start a chain (below) ran the screens too
// (kit 1.8.8, ruling R7): it covers every ancestor of its own commit, never a later one (redRuns); a red and cut one
// only once every cut file is cleared (red-cut.mjs uncleared, kit 1.9.5).
// A FIX FOR A RED BATCH (fixProblem). While the batch check of commit R is red, a story may start when its file,
// committed on the integration tip, has the one line `**Fixes batch check**: <first 12 of R>`, and the story has no
// file in R's tree. R must be the tip, or the tip only follows it with documents; its red part ran to its end on a
// clean tree (no signal, an exit code under 126). One story at a time: no other story names such a commit on the tip,
// nor named one since R while a branch of it is still there.
// THE MERGE GATE (kit 1.9.2, mergeProblem; check-gate.mjs mergeGate states it): the code commits after the newest
// green commit are merges of the merging story's batch or of fix stories, and the story holds that green commit's code.
// A RED FULL RUN THAT MAY START A CHAIN (redStart): it ended by itself (what `fail`, no signal, an exit code under
// 126) on a clean tree, and full-check-results.mjs has its complete list, or its red and cut list (red-cut.mjs listWhy),
// read with the default refs' commands.failureList.
// A FIX STORY AFTER IT (builtBefore, namedFix): a story with a green own-tests record on an ancestor of F, written
// before F's, or one with no file in F's tree whose committed file has the line `**Fixes full run**: <first 12 of F>`.
//
// THE LINKS STORE: `<state folder>/check-records/<repo id>.links.jsonl`, beside the check records, with their modes,
// lock and `prev` chain. rerun.mjs adds one line for each re-run that passed under the 1.8.5 rules, exactly
//   { v: 1, time, epic, since, commit, rerun, checks }
//   rerun    the sha256 of the re-run's line as stored (rerun-records.mjs); since, commit: as there
//   checks   every check it gave to commands.runChecks, sorted, each once
// A re-run without its line here is no link under the 1.8.5 rules.
import { createHash } from 'node:crypto'
import { isDocument } from './change-map.mjs'
import { batchState, commandHash, commandsAt, lineWhys, partsOf, readBatches, stackNames } from './batch-records.mjs'
import { appendChained, chained, isTestFile, read as readRecords, storeName,
  SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { readList } from './full-check-results.mjs'
import { defaultCommit } from './pr-base.mjs'
import { listWhy, uncleared } from './red-cut.mjs'
import { openState, safeText } from './run-ledger.mjs'

const SETTINGS = '.saen/process.json'
const SUFFIX = '.links.jsonl'
const FULL = 'run the full check'
const UNITS = ['units', 'units-shared']
const MAX_COMMITS = 10_000
const MAX_LINES = 20
const KEYS = ['v', 'time', 'epic', 'since', 'commit', 'rerun', 'checks']
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const HEX64 = /^[0-9a-f]{64}$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const STORY_FILE = /^STORY-(\d{1,4})\.(\d{1,3})([a-z]?)(?:-[^/]*)?\.md$/i
export const FIXES_BATCH = 'Fixes batch check'
export const FIXES_FULL = 'Fixes full run'
const short = (sha) => String(sha).slice(0, 12)
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const isText = (value, shape) => typeof value === 'string' && shape.test(value)
const at = (top, system) => ({ ...system, cwd: () => top })

/** check-records.mjs's system. Tests pass their own. */
export const SYSTEM = Object.freeze({ ...RECORDS_SYSTEM })

/** Git could not answer a question a rule needs: the caller refuses. */
export class Doubt extends Error {}

/** git's output; throws a Doubt when it failed. */
function ask(git, what, ...args) {
  const r = git(...args)
  if (r.status !== 0) throw new Doubt(`git cannot read ${what}`)
  return r.stdout
}

// ── which rules ──────────────────────────────────────────────────────────────
/** True when a commit's settings set commands.unitAll; throws a Doubt when they cannot be read. */
function setsUnitAll(git, commit) {
  const what = `the settings of ${short(commit)}`
  if (ask(git, what, 'ls-tree', '--full-tree', '--name-only', commit, '--', SETTINGS).trim() === '') return false
  const text = ask(git, what, 'cat-file', 'blob', `${commit}:${SETTINGS}`)
  try {
    return (JSON.parse(text)?.commands?.unitAll ?? null) !== null
  } catch {
    throw new Doubt(`the settings of ${short(commit)} are not JSON`)
  }
}
/** Which rules the epic at `tip` has; main: the default ref's commit, or null. { now (the 1.8.5 rules), advice (a line
 * for a refusal, or null) } or { line } when that cannot be read. */
export function rulesOf({ git, tip, main }) {
  if (main === null) return { now: false, advice: null }
  try {
    const merged = git('merge-base', tip, main)
    if (merged.status !== 0 && merged.status !== 1) throw new Doubt(`git cannot compare ${short(tip)} with the default`)
    const now = setsUnitAll(git, merged.status === 0 ? merged.stdout.trim() : main)
    let behind = false
    try {
      behind = setsUnitAll(git, main) && !setsUnitAll(git, tip)
    } catch { /* advice only */ }
    return { now, advice: behind ? 'checks: the default branch sets commands.unitAll and this branch does not: merge ' +
      'the default branch, then run node .saen/batch-check.mjs' : null }
  } catch (error) {
    if (error instanceof Doubt) return { line: `checks: ${safeText(error.message)}: merge the default branch` }
    throw error
  }
}
/** For release-report.mjs: whether the epic has the 1.8.5 rules at the commit `tip` (a full id) in the repo `top`:
 * { now } or { line } when it cannot be read. */
export function epicRules({ top, tip }, system = SYSTEM) {
  const git = (...args) => system.git(top, args)
  return rulesOf({ git, tip, main: defaultCommit(git) })
}

// ── the batch lines ──────────────────────────────────────────────────────────
/** The default refs' batch commands: { parts, hashes, texts (of the unit parts), pool (unit-match.mjs poolStacks) },
 * or { line }. refs: the default refs' commits. */
export function batchCommands(top, refs, system) {
  const sets = []
  for (const commit of refs) {
    const listed = system.git(top, ['ls-tree', '--full-tree', '--name-only', commit, '--', SETTINGS])
    if (listed.status === 0 && listed.stdout.trim() === '') continue // no settings file there: it sets none
    const { ok, errors, settings, commands } = commandsAt(top, commit, system)
    if (!ok) return { line: `checks: the default branch's ${SETTINGS} is in error: ${why(errors.join('; '))}` }
    const parts = partsOf(commands)
    sets.push({ parts, hashes: Object.fromEntries(parts.map((part) => [part, commandHash(part, commands)])),
      texts: { units: commands.unitAll, 'units-shared': commands.unitShared }, pool: stackNames(settings) })
  }
  if (!sets.some((one) => one.parts.length > 0)) {
    return { line: 'checks: the default branch no longer sets commands.unitAll: merge the default branch', none: true } // none: epic-pr-rules.mjs's own line
  }
  if (new Set(sets.map((one) => JSON.stringify(one.hashes))).size !== 1) {
    return { line: 'checks: the default branches set different batch check commands: make them the same' }
  }
  const pools = sets.length < refs.length ? [[]] : sets.map((one) => one.pool) // a ref with no settings has no pool
  return { ...sets[0], pool: pools.reduce((all, one) => all.filter((name) => one.includes(name))) }
}
/** The lines with a `screens` line for each commit whose newest full run is clean and passed: each after every batch
 * line from before it, so that a later one still decides. A store that cannot be read adds none. */
function withFullRuns(lines, { top, epic, command }, system) {
  let runs = []
  try {
    runs = readRecords({ kind: 'full-run', epic }, at(top, system))
  } catch { /* the lines alone decide */ }
  const all = [...lines]
  for (const run of new Map(runs.map((one) => [one.commit, one])).values()) {
    if (run.what !== 'pass' || !run.clean || run.exit !== 0 || run.signal !== null) continue
    const { v, time, commit, clean, exit, signal, ranS } = run
    const before = all.findLastIndex((line) => Date.parse(line.time) < Date.parse(time))
    all.splice(before + 1, 0, { v, time, epic, commit, base: commit, part: 'screens', clean, exit, signal, ranS,
      command, checks: null, scope: 'full' })
  }
  return all
}
/** What the batch rules read: { epic, parts, lines (those with the default refs' commands, oldest first), other (the
 * lines with other commands) }, or { line }. */
export function batchFacts({ top, epic, refs }, system = SYSTEM) {
  const commands = batchCommands(top, refs, system)
  if (commands.line) return commands
  try {
    const all = readBatches({ epic }, at(top, system))
    const whyOf = lineWhys(commands, top, system)
    const { parts, hashes } = commands
    const own = all.filter((line) => whyOf(line) === null)
    const lines = parts.includes('screens') ? withFullRuns(own, { top, epic, command: hashes.screens }, system) : own
    return { epic, parts, lines, other: all.flatMap((one) => (whyOf(one) === null ? [] : [{ ...one, why: whyOf(one) }])) }
  } catch (error) {
    return { line: `checks: the batch records cannot be read: ${why(error)}` }
  }
}
const stateOf = (line) => batchState([line], line.commit, [line.part]).parts[0]

/** The line when units or units-shared is not green on `commit`, else []. */
export function unitsLines(t, facts, commit) {
  const open = UNITS.filter((part) => facts.parts.includes(part)).flatMap((part) => {
    const on = (line) => line.part === part && t.covers(line.commit, commit)
    const newest = facts.lines.findLast(on)
    if (newest !== undefined) return stateOf(newest).state === 'green' ? [] : [`${part}: ${stateOf(newest).why}`]
    return [`${part}: ${facts.other.findLast(on)?.why ?? 'no record'}`]
  })
  if (open.length === 0) return []
  return [`checks: the unit tests are not green on ${short(commit)} (${open.join('; ')}): run node ` +
    `.saen/batch-check.mjs --epic ${facts.epic} --parts ${UNITS.join(',')}`]
}

/** Every commit since `base` (null: the whole history) up to `tip`, newest first: { id, parent, merge, first (on the
 * first-parent history), code }. No commit text is read here, so none can pass for a commit. */
function historyOf(git, t, tip, base) {
  const out = ask(git, `the history of ${short(tip)}`, 'log', '--topo-order', '--diff-merges=first-parent',
    '--name-only', '--no-renames', '--no-ext-diff', `--max-count=${MAX_COMMITS}`, '-z', '--format=%x1e%H %P', tip,
    ...(base === null ? [] : [`^${base}`]), '--')
  let next = tip
  const found = out.split('\x1e').filter((one) => one.replace(/[\0\n]/g, '') !== '').map((entry) => {
    const [head, ...rest] = entry.split('\0')
    const [id, ...parents] = head.trim().split(' ')
    const known = [id, ...parents].every((one) => COMMIT.test(one))
    if (!known) throw new Doubt(`git cannot read the history of ${short(tip)}`)
    const first = id === next
    if (first) next = parents[0]
    const paths = rest.map((path) => path.replace(/^\n/, '')).filter((path) => path !== '')
      .sort((a, b) => Number(a.startsWith('docs/epics/')) - Number(b.startsWith('docs/epics/'))) // code is seen first
    return { id, parent: parents[0], merge: parents.length > 1, first, code: paths.some((path) => !t.isDoc(path, id)) }
  })
  if (found.length >= MAX_COMMITS) throw new Doubt(`the history of ${short(tip)} is over ${MAX_COMMITS} commits`)
  return found
}

/** The batch rule's lines for `tip`. t: check-chain.mjs tools; base: where the epic's (or the PR's) commits start, or
 * null; links: the passing links (check-chain.mjs lightLinks) that have their line in the links store; ran: null, or the
 * full run's commit when the chain from it has lines of its own: the commits after it are the chain's to name. */
export function batchLines({ git, t, tip, base, facts, links, ran = null }) {
  const history = historyOf(git, t, tip, base)
  const code = history.filter((one) => one.code)
  if (code.length === 0) return []
  const known = new Set(history.map((one) => one.id))
  const since = (from, to) => new Set(ask(git, `the commits up to ${short(to)}`, 'rev-list', to,
    ...[from, base].filter((one) => one !== null).map((one) => `^${one}`), '--').split('\n').filter(Boolean))
  let open = facts.parts.includes('screens') ? code : []
  const newest = [...new Map(facts.lines.filter((line) => line.part === 'screens' && known.has(line.commit))
    .map((line) => [line.commit, line])).values()].reverse()
  for (const line of newest) {
    if (open.length === 0) break
    if (stateOf(line).state !== 'green' || !t.isAncestor(line.base, line.commit)) continue
    const covered = since(line.scope === 'full' ? null : line.base, line.commit)
    open = open.filter((one) => !covered.has(one.id))
  }
  for (const ran of open.length === 0 ? [] : facts.redRuns ?? []) { // R7: no extra batch check after it
    if (!t.isAncestor(ran, tip)) continue
    const covered = since(null, ran)
    open = open.filter((one) => !covered.has(one.id))
  }
  for (const link of open.length === 0 ? [] : links) {
    if (!t.isAncestor(link.commit, tip)) continue
    const covered = since(link.since, link.commit)
    const merged = (one) => one.parent !== undefined && t.isAncestor(link.since, one.parent) &&
      t.covers(link.commit, one.id) // the merge that brought the fix in, with nothing else
    open = open.filter((one) => !covered.has(one.id) && !merged(one))
  }
  if (ran !== null) open = open.filter((one) => t.isAncestor(one.id, ran))
  const shown = (open.some((one) => one.first) ? open.filter((one) => one.first) : open).reverse() // oldest first
  const done = new Set(facts.lines.map((line) => line.commit).filter((sha) => sha !== tip && known.has(sha) &&
    batchState(facts.lines, sha, facts.parts).green))
  const passedBy = shown.length > 0 && base !== null && [...done].some((sha) => t.isAncestor(shown[0].id, sha))
  const from = passedBy ? ` --base ${short(base)}` : '' // the batch check's own base would leave the commit out
  const lines = shown.slice(0, MAX_LINES).map((one) => {
    const red = newest.find((line) => stateOf(line).state === 'red' && t.isAncestor(one.id, line.commit))
    const said = ask(git, short(one.id), 'log', '-1', '--format=%s', one.id, '--')
    const subject = safeText(said.split('\n')[0]).slice(0, 60)
    const reason = red === undefined ? '' : ` (on ${short(red.commit)}: ${stateOf(red).why})`
    return `checks: batch ${one.merge ? 'merge' : 'commit'} ${short(one.id)} (${subject}) has no green batch check` +
      `${reason}; run node .saen/batch-check.mjs --epic ${facts.epic}${from}`
  })
  if (shown.length > MAX_LINES) lines.push(`checks: … and ${shown.length - MAX_LINES} more batch commits`)
  return [...lines, ...unitsLines(t, facts, tip)]
}

// ── the fix stories ──────────────────────────────────────────────────────────
const idOf = (path) => {
  const m = STORY_FILE.exec(path.slice(path.lastIndexOf('/') + 1))
  return m === null ? null : `${Number(m[1])}.${Number(m[2])}${m[3].toLowerCase()}`
}
/** A story id in the one form its numbers have (`012.05A` is 12.5a), or null. */
export const storyId = (story) => idOf(`STORY-${story}.md`)
const folderOf = (epic) => `docs/epics/${epic}/stories/`

/** The story files of a commit: Map id -> paths. */
function storyFiles(git, commit, epic) {
  const found = new Map()
  const out = ask(git, `the stories of ${short(commit)}`, '--literal-pathspecs', 'ls-tree', '-r', '-z', '--full-tree',
    '--name-only', commit, '--', folderOf(epic))
  for (const path of out.split('\0').filter((one) => one !== '' && idOf(one) !== null)) {
    found.set(idOf(path), [...(found.get(idOf(path)) ?? []), path])
  }
  return found
}
/** The stories whose committed file has the line `**<label>**: <12 hex>`: Map id -> what each such line names (null for
 * one that is badly shaped). */
export function namedIn(git, commit, epic, label) {
  const r = git('--literal-pathspecs', 'grep', '-a', '-z', '-G', '--no-color', '--full-name', '-e',
    `^\\*\\*${label}\\*\\*:`, commit, '--', folderOf(epic))
  if (r.status === 1) return new Map()
  if (r.status !== 0) throw new Doubt(`git cannot read the stories of ${short(commit)}`)
  const found = new Map()
  for (const row of r.stdout.split('\n').filter(Boolean)) {
    const [path, text = ''] = row.split('\0')
    const id = idOf(path)
    if (id === null) continue
    const named = /^\*\*[^*]+\*\*: ?`?([0-9a-f]{12})`?\s*$/.exec(text)?.[1] ?? null
    found.set(id, [...(found.get(id) ?? []), named])
  }
  return found
}
/** Why the committed file of `story` at `tip` is no fix of the commit `red`, or null when it is one. */
function notNamed(git, { tip, epic, story, red, label }) {
  const id = storyId(story)
  const line = `**${label}**: ${short(red)}`
  const files = id === null ? [] : storyFiles(git, tip, epic).get(id) ?? []
  if (files.length !== 1) return 'it has no one committed story file'
  const named = namedIn(git, tip, epic, label).get(id) ?? []
  if (named.length !== 1 || named[0] !== short(red)) return `its committed story file needs the one line ${line}`
  return storyFiles(git, red, epic).has(id) ? `its story file was already there on ${short(red)}` : null
}
export const namedFix = (git, { head, epic, story, full }) =>
  notNamed(git, { tip: head, epic, story, red: full.commit, label: FIXES_FULL }) === null

/** True when `story` has no file in the tree of the full run `full`: it may be its fix. */
export const newStory = (git, { epic, story, full }) => storyId(story) !== null &&
  !storyFiles(git, full.commit, epic).has(storyId(story))

/** Whether `story` may start while the batch check is red: null (yes), a line why not, or undefined when no red check
 * is on record for this code. hasBranch(id): a branch of that story is there. */
export function fixProblem({ git, t, tip, facts, story, hasBranch }) {
  const epic = facts.epic
  const isRed = ({ state, line }) => state === 'red' && line.signal === null && line.clean && line.exit > 0 &&
    line.exit < 126
  const reds = [...new Set(facts.lines.map((line) => line.commit))].reverse()
    .filter((sha) => batchState(facts.lines, sha, facts.parts).parts.some(isRed) && t.covers(sha, tip))
  if (reds.length === 0) return undefined
  const no = (text) => `checks: story ${safeText(story)} may not start as the fix of the red batch check: ${text}`
  const own = (namedIn(git, tip, epic, FIXES_BATCH).get(storyId(story)) ?? [])[0]
  const red = reds.find((sha) => short(sha) === own) ?? reds[0]
  const wrong = notNamed(git, { tip, epic, story, red, label: FIXES_BATCH })
  if (wrong !== null) return no(wrong)
  const names = new Set(reds.map(short))
  const others = (commit) => [...namedIn(git, commit, epic, FIXES_BATCH)]
    .filter(([id, named]) => id !== storyId(story) && named.some((one) => names.has(one))).map(([id]) => id)
  const earlier = new Set(reds.flatMap((sha) => ask(git, `the commits since ${short(sha)}`, 'rev-list',
    '--full-history', tip, `^${sha}`, '--', folderOf(epic)).split('\n').filter(Boolean)))
  const now = others(tip)
  const before = [...earlier].flatMap(others).filter((id) => hasBranch(id))
  const other = [...now, ...before][0]
  return other === undefined ? null : no(`story ${other} is its fix already, one story at a time (take the line out ` +
    'of that story and delete its branch when it is given up)')
}

// ── the merge gate (kit 1.9.2) ───────────────────────────────────────────────
const MERGED_ID = /(?<![\d.])\d{1,4}\.\d{1,3}[a-z]?(?![\w])/ // the first story id of a merge's subject (merge-check.mjs)
const MAX_WALK = 500
/** The first `**Batch**:` label of each story committed at `commit`: Map id -> label, or null (none, or two files). */
export function batchLabels(git, commit, epic) {
  const found = new Map()
  for (const [id, paths] of storyFiles(git, commit, epic)) {
    const text = paths.length === 1 ? ask(git, `the story ${id}`, 'cat-file', 'blob', `${commit}:${paths[0]}`) : ''
    found.set(id, /^\*\*Batch(?:es)?\*\*:\s*([0-9]+[a-z]?)\b/m.exec(text)?.[1] ?? null)
  }
  return found
}
/** The fix stories committed at `commit`: Map id -> the 12 hex its one `**Fixes batch check**:` line names. */
export const fixIds = (git, commit, epic) => new Map([...namedIn(git, commit, epic, FIXES_BATCH)]
  .filter(([, named]) => named.length === 1 && named[0] !== null).map(([id, named]) => [id, named[0]]))
/** A batch label's order: its number, then its letter. */
const rank = (label) => { const m = /^(\d+)([a-z]?)$/.exec(label); return Number(m[1]) * 27 + (m[2] ? m[2].charCodeAt(0) - 96 : 0) }

/** check-gate.mjs mergeGate's rule (the top of that file): null when `story` (tip `tip`) may merge into `head`, else its
 * one line. holds(c): the batch rule holds at c; red(c): a batch check that ran to its end is red at c; joined(c,
 * parents, id): why the merge c is no clean merge of story id with its units green, or null; base: the merge base with
 * the default ref, or null; t: tools. */
export function mergeProblem({ git, t, holds, red, joined, head, base, epic, story, tip, into, run }) {
  const id = storyId(story)
  const out = ask(git, `the history of ${short(head)}`, 'rev-list', '--first-parent', head,
    ...(base === null ? [] : [`^${base}`]), '--')
  const chain = out.split('\n').filter(Boolean) // newest first
  const at = chain.slice(0, MAX_WALK).findIndex(holds)
  if (at === -1 && chain.length > MAX_WALK) throw new Doubt(`no green commit in the last ${MAX_WALK} of ${short(head)}`)
  const open = at === -1 ? chain : chain.slice(0, at)
  const parents = (c) => ask(git, short(c), 'log', '-1', '--format=%P', c, '--').trim().split(' ').filter(Boolean)
  const isCode = (c) => parents(c).length === 0 || !t.covers(parents(c)[0], c)
  const subjectOf = (c) => safeText(ask(git, short(c), 'log', '-1', '--format=%s', c, '--').split('\n')[0]).slice(0, 60)
  const mergedId = (c) => (parents(c).length > 1 ? storyId(MERGED_ID.exec(subjectOf(c))?.[0] ?? '') : null)
  const labels = batchLabels(git, head, epic)
  const named = fixIds(git, head, epic)
  // a fix: its line names a red commit after the newest green one, and its file is not in that commit's tree
  const isFix = (one) => named.has(one) && open.some((c) => short(c) === named.get(one) && red(c) &&
    !storyFiles(git, c, epic).has(one))
  const mine = labels.get(id) ?? null
  if (isFix(id)) return null // a fix story is never held
  const merged = new Set(chain.map(mergedId).filter(Boolean))
  const earlier = [...labels].filter(([other, label]) => other !== id && label !== null && mine !== null &&
    rank(label) < rank(mine) && !named.has(other) && !merged.has(other)).sort(([a], [b]) => (a < b ? -1 : 1))
  if (earlier.length > 0) {
    return `checks: story ${id} may not merge yet: story ${earlier[0][0]} of the earlier batch ${earlier[0][1]} is not ` +
      'merged; merges keep the batch order'
  }
  for (const c of open.filter(isCode).reverse()) { // oldest first
    const other = mergedId(c)
    const wrong = other === null ? null : joined(c, parents(c), other)
    if (other !== null && wrong !== null) return `checks: story ${id} may not merge yet: merge ${short(c)} ${wrong}`
    if (other !== null && (isFix(other) || (mine !== null && labels.get(other) === mine))) continue
    const what = other === null ? `${parents(c).length > 1 ? 'merge' : 'commit'} ${short(c)} (${subjectOf(c)})`
      : `merge ${short(c)} of story ${other}`
    const label = other === null ? null : labels.get(other) ?? null
    return `checks: story ${id} may not merge yet: ${what} has no green batch check; finish ` +
      `${label === null ? 'its batch' : `batch ${label}`} first: ${run}`
  }
  if (at === -1) return null
  const green = chain.slice(at).find(isCode) // the code of the newest green commit
  if (green === undefined || t.isAncestor(green, tip)) return null
  return `checks: story ${id} does not hold the green integration commit ${short(green)}: merge ${safeText(into)} into ` +
    'the story in its worktree (a conflict goes back to a builder), then record its own tests and units on the new tip'
}

// ── a red full run ───────────────────────────────────────────────────────────
/** The full run that counts: on the newest commit that has one, the last written there. runs: not empty, each with its
 * store index n. */
export const later = (a, b) => (Date.parse(a.time) - Date.parse(b.time)) || (a.n - b.n) // > 0: a is the later record
export function newestRun(runs, t) {
  const last = runs.filter((r) => !runs.some((o) => o.commit !== r.commit && t.isAncestor(r.commit, o.commit)))
  return last.reduce((a, b) => (later(b, a) > 0 ? b : a))
}
/** The sha256 of a check record's stored line: the n-th of the epic's. Throws when the store does not hold it there. */
function storedHash({ n, ...record }, top, epic, system) {
  const all = chained(openState(system), storeName(at(top, system))).filter((one) => one.record.epic === epic)
  if (JSON.stringify(all[n]?.record) !== JSON.stringify(record)) throw new Error('its record is not where it was')
  return sha256(all[n].line)
}
/** { checks (every check that failed in the red full run F), cut (its cut files: [] unless red and cut) }, or { line }
 * when F starts no chain. F: a check record with its index n among the epic's; failureList: the sha256 of the default
 * refs' commands.failureList. */
export function redStart(F, { top, epic, failureList }, system = SYSTEM) {
  const no = (text) => ({ line: `checks: the full run on ${short(F.commit)} was red and ${text}: ${FULL}` })
  if (F.signal !== null) return no(`was stopped by ${F.signal}`)
  if (!(F.exit > 0 && F.exit < 126)) return no(`ended with exit ${F.exit}, so it did not end by itself`)
  if (!F.clean) return no('ran on a dirty tree')
  let list
  try {
    list = readList({ epic, record: storedHash(F, top, epic, system) }, at(top, system))
  } catch (error) {
    return no(`its list of failed checks cannot be read (${why(error)})`)
  }
  if (list === null) return no('has no saved list of failed checks')
  const bad = listWhy(list, F) // a complete list, or a red and cut one (red-cut.mjs)
  if (bad !== null) return no(bad)
  if (list.commit !== F.commit) return no('its list of failed checks is of another commit')
  if (list.failureList !== failureList) return no('its list came from another commands.failureList than the default')
  return { checks: list.checks, cut: list.cut ?? [] }
}
/** The commits of the epic's red full runs that may start a chain (redStart) and ran every check, the screens too: a
 * red and cut one once its cut files are cleared. failureList: the default refs' hash, or null (then none). A store
 * that cannot be read gives none. */
export function redRuns({ top, epic, failureList }, system = SYSTEM) {
  if (failureList === null) return []
  try {
    const records = readRecords({ epic }, at(top, system)).map((record, n) => ({ ...record, n }))
    return records.filter((r) => r.kind === 'full-run' && r.what === 'fail' && uncleared(r, records).length === 0 &&
      redStart(r, { top, epic, failureList }, system).checks !== undefined).map((r) => r.commit)
  } catch {
    return []
  }
}
/** True when a re-run that ran no check needed none: nothing failed, nothing was touched, and every path that changed
 * since its start is a document or a test file (patterns: the default refs' checks.testFiles). */
export function onlyTests(git, t, { since, commit, failed, touched, exit, signal }, patterns) {
  if (failed !== 0 || touched !== 0 || exit !== 0 || signal !== null || !t.isAncestor(since, commit)) return false
  return ask(git, `the change up to ${short(commit)}`, 'diff', '--name-only', '--no-renames', '--no-ext-diff', '-z',
    since, commit, '--').split('\0').filter(Boolean).every((path) => isDocument(path) || isTestFile(path, patterns))
}
/** True when `story` was built before the full run F: a green own-tests record on an ancestor of it, written first. */
export const builtBefore = (records, story, F, t) => records.some((r) => r.kind === 'own-tests' && r.story === story &&
  r.exit === 0 && r.signal === null && r.clean && r.n < F.n && t.isAncestor(r.commit, F.commit))

// ── the links store ──────────────────────────────────────────────────────────
/** True when `value` is a line of the shape at the top of this file, with exactly its keys (without `prev`). */
export function isLink(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  if (Object.keys(value).length !== KEYS.length || !KEYS.every((key) => Object.hasOwn(value, key))) return false
  const { v, time, epic, since, commit, rerun, checks } = value
  return v === 1 && isText(time, TIME) && !Number.isNaN(Date.parse(time)) && isText(epic, EPIC) &&
    isText(since, COMMIT) && isText(commit, COMMIT) && isText(rerun, HEX64) && Array.isArray(checks) &&
    checks.length > 0 &&
    checks.every((one, n) => typeof one === 'string' && one !== '' && (n === 0 || checks[n - 1] < one))
}
/** Adds a link's line of the working folder's repo; throws why it cannot. */
export function appendLink({ epic, since, commit, rerun, checks }, system = SYSTEM) {
  const line = { v: 1, time: new Date(system.wall()).toISOString(), epic, since, commit, rerun,
    checks: [...new Set(checks)].sort() }
  if (!isLink(line)) throw new Error('the link is not of the link shape')
  return appendChained(line, system, storeName(system, SUFFIX), isLink)
}
/** The links of an epic: Map rerun -> line. Throws when the store cannot be read. */
export function readLinks({ top, epic }, system = SYSTEM) {
  const lines = chained(openState(system), storeName(at(top, system), SUFFIX), isLink).map((one) => one.record)
  return new Map(lines.filter((line) => line.epic === epic).map((line) => [line.rerun, line]))
}
/** The line of a re-run (with its `hash`), or undefined when there is none that fits it. */
export function linkOf(links, rerun) {
  const line = links.get(rerun.hash)
  return line?.since === rerun.since && line.commit === rerun.commit ? line : undefined
}
