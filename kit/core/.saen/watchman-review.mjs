// watchman-review.mjs: the watchman's rule `full-before-review` (kit 1.9.7), and the status line that says when the
// installed watcher is older than the rules of 1.9.7.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by watchman.mjs; it
// has no command line, and importing it runs nothing. It uses Node built-ins and the kit's review-gate.mjs,
// review-record.mjs, check-records.mjs, watchman-rules.mjs and watchman-version.mjs. It writes no file and starts no
// program of its own: it reads the review store and the check records of each known repo, the broker's event log
// (the pass's broker-log.mjs history), and git through the pass's read-only git (rev-parse, cat-file, merge-base) and
// review-gate.mjs reviewRule (which only reads: symbolic-ref, for-each-ref, cat-file, ls-tree, rev-parse, merge-base,
// diff). A lease's run is judged with HEAD's branch and every branch whose tip is its commit (final review #3), so a
// detached HEAD at an integration branch's tip is judged as that branch.
//
//   review(ctx, known, system)  the pass's check (full passes only): ctx.find('full-before-review', findings), at most
//                       one finding a run; a store that cannot be read is a note (ctx.notes), not a finding
//   olderWatcher(system)  for `watchman.mjs status`: [] or one note, when <state>/watchman/installed.json names a kit
//                       version older than RULES_VERSION (watchman-version.mjs installedVersion; its x.y.z part) and
//                       that version's copy (<state>/watchman/<version>/) has no watchman-review.mjs
//   RULE, RULES_VERSION, SYSTEM (what tests replace: reviewRule, integrationName, readLines, readRecords)
//
// THE RUNS. Each live `final` lease (its worktree's HEAD; start: the lease's since), each `full-run` check record of
// the last 24 h whose commit the epic's integration branch holds (refs/heads/<review-gate.mjs integrationName of the
// commit's .saen/process.json>; start: its time less ranS), and each `no-review` line of the review store of the last
// 24 h. A run's name is its full-check run id (the first word of its lease's label, `<run> review <id>` or
// `<run> no-review`, read from the broker's `grant` event for a record), else `lease <id>`, else its commit and time.
// THE RULE: a run on an epic's integration branch (reviewRule not `off`) gets one finding, the first that fits:
//   1. it was started with --no-review (its label, or a no-review line of the store): the reason
//   2. reviewRule refuses its commit (no done final review covers it, or the records cannot be read): the reason
//   3. a review of its epic (final or security) started at or before the run's start, under 3 h before it, and had
//      no done by then, and no later review of the same kind and epic was done by then (an abandoned start): that review
//   4. the review that covers it (reviewRule's) was done after the run started: that review
// Subject: `run <id>`, `lease <id>` or `full run of <time>`; repo: the run's; the action names the run, its epic and
// commit, and the reason or the review. The finding is open while the
// run is live or its record or line is under 24 h old; the watchman closes it after that (watchman-rules.mjs update).
import { lstatSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { read as readRecords, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { integrationName, reviewRule } from './review-gate.mjs'
import { readLines, reviewsOf, STALE_MS } from './review-record.mjs'
import { openState, safeText } from './run-ledger.mjs'
import { behind } from './watchman-rules.mjs'
import { installedVersion } from './watchman-version.mjs'

export const RULE = 'full-before-review'
export const RULES_VERSION = '1.9.7'
const DAY_MS = 24 * 60 * 60_000
const MAX_RUNS = 20
const RUN = /^(w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8})(?: |$)/ // full-check.mjs's run id, first in its lease's label
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 160)
const short = (commit) => commit.slice(0, 12)
const iso = (ms) => new Date(ms).toISOString()

/** What this file reads through; a test passes its own. */
export const SYSTEM = Object.freeze({ reviewRule, integrationName, readLines, readRecords })

/** The name of a run: its full-check run id, else its lease, else its commit and time. */
function nameOf(label, lease, time) {
  const run = RUN.exec(String(label ?? ''))?.[1]
  if (run !== undefined) return `run ${run}`
  return typeof lease === 'string' && lease !== '' ? `lease ${lease}` : `full run of ${time}`
}

/** The stores of one repo (its review lines and full-run records) through `folder`, a folder of that repo. */
function storesOf(ctx, repo, folder, system) {
  const own = { ...RECORDS_SYSTEM, stateDir: ctx.system.stateDir, wall: () => ctx.now, cwd: () => folder, repo: () => ({ repo }) }
  return { lines: system.readLines(own), records: system.readRecords({ kind: 'full-run' }, own) }
}

/** The branch of `epic` that holds `commit` (its integration branch), or null. */
function branchOf(ctx, folder, commit, epic, system) {
  const git = (args) => attempt(() => ctx.system.git(folder, args), { ok: false, text: '' })
  const settings = git(['cat-file', 'blob', `${commit}:.saen/process.json`])
  const branch = system.integrationName(settings.ok ? settings.text : '', epic)
  const tip = git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`])
  const at = tip.ok ? tip.text.trim() : ''
  if (!COMMIT.test(at)) return null
  return at === commit || git(['merge-base', '--is-ancestor', commit, at]).ok ? branch : null
}

/** The finding's action for one run, or null when the run keeps the rule (THE RULE at the top of this file). */
function actionOf(run, rule, reviews) {
  const at = `${run.name} (${rule.epic}, ${short(run.commit)})`
  if (run.noReview !== undefined) return `${at} was started with --no-review: ${run.noReview}`
  if (rule.refused !== undefined) {
    const reason = /integration branch: (.*?); record the review/.exec(rule.refused)?.[1] ?? rule.refused
    return `${at} has no passing review decision (${reason})`
  }
  const open = reviews.find((one) => one.epic === rule.epic && Date.parse(one.start) <= run.start &&
    run.start - Date.parse(one.start) <= STALE_MS && (one.done === null || Date.parse(one.done.time) > run.start) &&
    !reviews.some((later) => later.epic === one.epic && later.kind === one.kind && Date.parse(later.start) > Date.parse(one.start) &&
      later.done !== null && Date.parse(later.done.time) <= run.start)) // final review #17: an abandoned start a later review replaced
  if (open !== undefined) return `${at} started ${iso(run.start)} while ${open.kind} review ${open.id} was open (started ${open.start})`
  const covering = reviews.find((one) => one.id === rule.review)
  if (covering?.done && Date.parse(covering.done.time) > run.start) {
    return `${at} started ${iso(run.start)}, before review ${covering.id} was done (${covering.done.time})`
  }
  return null
}

/** The pass's check. See the top of this file. */
export function review(ctx, known, system = SYSTEM) {
  ctx.notes ??= []
  const since = ctx.now - DAY_MS
  const grants = attempt(() => ctx.mods.log?.history?.({ type: 'grant' }, ctx.sys(ctx.mods.log)), []) ?? []
  const labelOf = new Map(grants.filter((one) => typeof one?.lease === 'string').map((one) => [one.lease, one.what]))
  const stores = new Map() // repo -> { folder, lines, records }
  for (const [repo, folders] of known) {
    const folder = [...folders].find((path) => isAbsolute(path) && attempt(() => ctx.system.exists(path), false))
    if (folder === undefined) continue
    try {
      stores.set(repo, { folder, ...storesOf(ctx, repo, folder, system) })
    } catch (error) {
      ctx.notes.push(`${RULE}: the review or check records of ${repo} cannot be read (${why(error)})`)
    }
  }
  const judged = new Map()
  const judge = (top, commit, branch) => {
    const key = `${top}\0${commit}\0${branch ?? ''}`
    if (!judged.has(key)) judged.set(key, attempt(() => system.reviewRule({ top, commit, branch }, { stateDir: ctx.system.stateDir, wall: () => ctx.now }), { off: 'error' }))
    return judged.get(key)
  }
  const found = new Map() // subject -> finding
  const consider = (run, rule) => {
    if (found.has(run.name) || rule.off !== undefined || typeof rule.epic !== 'string') return
    const store = stores.get(run.repo)
    const said = store?.lines.find((one) => one.op === 'no-review' && `run ${one.run}` === run.name)
    if (said !== undefined) run.noReview = said.reason
    else if (/ no-review$/.test(String(run.label ?? ''))) run.noReview = 'its reason is not in the review store'
    const action = actionOf(run, rule, reviewsOf(store?.lines ?? [], ctx.now))
    if (action !== null) found.set(run.name, { rule: RULE, subject: run.name, repo: run.repo, action })
  }
  // the live final leases
  for (const lease of ctx.snap.leases) {
    if (lease?.class !== 'final' || typeof lease.worktree !== 'string' || !isAbsolute(lease.worktree)) continue
    const head = attempt(() => ctx.system.git(lease.worktree, ['rev-parse', '--verify', 'HEAD^{commit}']))
    const commit = head?.ok ? head.text.trim() : ''
    if (!COMMIT.test(commit)) continue
    const run = { name: nameOf(lease.what, lease.id), repo: lease.repo, label: lease.what, commit, start: lease.since }
    consider(run, judge(lease.worktree, commit))
  }
  // the full-run records and the no-review lines of the last 24 h
  for (const [repo, store] of stores) {
    const recent = store.records.filter((one) => Date.parse(one.time) >= since && COMMIT.test(one.commit)).slice(-MAX_RUNS)
    for (const record of recent.reverse()) {
      const label = labelOf.get(record.lease)
      const run = { name: nameOf(label, record.lease, record.time), repo, label, commit: record.commit,
        start: Date.parse(record.time) - record.ranS * 1000 }
      if (found.has(run.name)) continue
      const branch = branchOf(ctx, store.folder, record.commit, record.epic, system)
      if (branch !== null) consider(run, judge(store.folder, record.commit, branch))
    }
    const reviews = reviewsOf(store.lines, ctx.now)
    for (const line of store.lines.filter((one) => one.op === 'no-review' && Date.parse(one.time) >= since).slice(-MAX_RUNS)) {
      const run = { name: `run ${line.run}`, repo, commit: line.commit, start: Date.parse(line.time), noReview: line.reason }
      if (!found.has(run.name)) found.set(run.name, { rule: RULE, subject: run.name, repo, action: actionOf(run, { epic: line.epic }, reviews) })
    }
  }
  ctx.find(RULE, [...found.values()])
}

/** For `watchman.mjs status`. See the top of this file. */
export function olderWatcher(system) {
  const installed = attempt(() => installedVersion(system))
  const core = /^(\d+\.\d+\.\d+)(?:-|$)/.exec(installed ?? '')?.[1]
  if (core === undefined || !behind(core, [RULES_VERSION])) return []
  // a copy numbered older that holds this file (a build of these rules before its version moved) has them
  const copy = attempt(() => join(openState(system).path, 'watchman', installed, 'watchman-review.mjs'))
  if (copy !== null && attempt(() => lstatSync(copy).isFile(), false)) return []
  return [`the installed watcher (${installed}) is older than ${RULES_VERSION}: it does not check ${RULE} or prod-touched; run node .saen/watchman.mjs install`]
}
