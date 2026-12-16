// batch-report.mjs: what a batch check says when it ends: each part's test totals, the skipped tests its log shows,
// the stories merged in this batch that nothing read, and, when the browser checks ran less than the changed screens
// need, what was not checked. It keeps the logs of a green run.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and the
// kit's scripts beside it. It starts only git, through the system's function, from a list of arguments. Importing it
// runs nothing; it has no command line.
//
// Everything here is a report: nothing in this file changes a part's result, the exit code or a record.
//
// LOGS. A green run's part logs are copied to `<state folder>/batch-logs/<repo>-<epic>/<time>-<random>/` (folders
// 0700, files 0600) and the temp folder is removed; the newest 5 runs of an epic stay. When they cannot be copied the
// temp folder is removed too, and no half-copied run folder stays. A red run keeps its temp folder.
// TOTALS. test-summary.mjs on each log: the counts line for a green part, all of its lines for a red one.
// SKIPPED. When no skip check judged a part (commands.skipList not set, or the run failed), the names of the skipped
// tests its log shows, at most 40, and how many more there are.
// STORIES. Each story of the epic whose merge is in base..HEAD and has no `merge-readers summary` or `accept` record
// at that merge or a later commit: one warning. It never refuses.
// UNITS. Each of those merged stories with no green unit record of its story tip (the merge's second parent), as
// builder-return.mjs unitsCheck judges it, with its setting and exemptions: one warning. It never refuses.
//
// Exports: KEEP, lessOf, report, readLog (test-summary.mjs's).
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { unitsCheck } from './builder-return.mjs'
import { read } from './check-records.mjs'
// merge-check.mjs imports batch-check.mjs, which imports this file: a cycle, safe while nothing is used at load time.
// It must stay a static import: import() would wait for batch-check.mjs, which waits for this.
import { findMerge } from './merge-check.mjs'
import { openState, safeText } from './run-ledger.mjs'
import { skippedInLog } from './skipped-tests.mjs'
import { readLog, summarize } from './test-summary.mjs'

export { readLog }
export const KEEP = 5
const MAX_SKIPPED = 40
const RUN_NAME = /^\d{8}T\d{9}Z-/
const STORY_FILE = /^STORY-(\d{1,4}\.\d{1,3}[a-z]?)(?:-.*)?\.md$/
const MAP_AGE = /is (\d+) commits old \(most: (\d+)\)/
const NO_MAP = /^(?:there is no map yet|no map's commit|the maps cannot be read|the map's age cannot be read)/ // findMap
const why = (error) => safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)

/** What is said in place of "passed" for a screens part that owes checks to the full run, else null. */
export function lessOf({ owed, key, names }) {
  if (!owed) return null
  const named = `the ${names.length} named check${names.length === 1 ? '' : 's'}`
  const ran = names.length > 0 ? `${named}${key ? ' and the key checks' : ''} only` : key ? 'key checks only' : 'no check run'
  const left = owed.checks.includes('FULL') ? 'every other browser check' : String(owed.checks.length)
  const age = MAP_AGE.exec(owed.reason)
  const because = age ? `map ${age[1]} commits old, limit ${age[2]}` : NO_MAP.test(owed.reason) ? 'no map' : owed.reason
  return `${ran}; not checked: ${left} (${because})`
}

/** Copies the logs of a green run into the state folder: the run's folder. Throws when it cannot. */
function keepLogs({ system, epic, logs }) {
  const repo = createHash('sha256').update(system.repo(system.cwd()).repo).digest('hex').slice(0, 12)
  const folder = join(openState(system).path, 'batch-logs', `${repo}-${epic}`)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const run = mkdtempSync(join(folder, `${new Date(system.wall()).toISOString().replace(/[-:.]/g, '')}-`))
  try {
    for (const { path } of Object.values(logs)) {
      copyFileSync(path, join(run, basename(path)))
      chmodSync(join(run, basename(path)), 0o600)
    }
  } catch (error) {
    rmSync(run, { recursive: true, force: true })
    throw error
  }
  const older = readdirSync(folder, { withFileTypes: true })
    .filter((one) => one.isDirectory() && RUN_NAME.test(one.name) && one.name !== basename(run))
    .map((one) => one.name).sort()
  for (const name of older.slice(0, Math.max(0, older.length - (KEEP - 1)))) {
    rmSync(join(folder, name), { recursive: true, force: true })
  }
  return run
}

/** Prints one part's totals and the skipped tests its log shows. */
function sayPart(say, one, path) {
  const text = readLog(path)
  if (text === null) return say(`${one.part}: the log cannot be read: ${path}`)
  const { lines, counts } = summarize(text, path)
  for (const line of one.ok ? lines.slice(0, 1) : lines) say(`${one.part}: ${line}`)
  if (one.skipState !== 'not-checked') return
  const names = skippedInLog(text)
  const shown = names.slice(0, MAX_SKIPPED)
  for (const name of shown) say(`${one.part}: skipped: ${name}`)
  const more = Math.max(names.length, counts?.skip ?? 0) - shown.length
  if (more > 0) say(`${one.part}: and ${more} more skipped tests${shown.length === 0 ? ', which the log does not name' : ''}`)
}

/** The stories merged in base..head: { git, on(older, newer), stories: [{ id, merge }] }. */
function mergedStories({ top, system, epic, base, head }) {
  const git = (...args) => {
    const ran = system.git(top, args)
    return ran.status === 0 ? ran.stdout : null
  }
  const files = readdirSync(join(top, 'docs', 'epics', epic, 'stories'))
  const ids = [...new Set(files.map((name) => STORY_FILE.exec(name)?.[1]).filter(Boolean))].sort()
  const on = (older, newer) => git('merge-base', '--is-ancestor', older, newer) !== null
  const stories = ids.map((id) => ({ id, merge: findMerge(git, 'HEAD', id)?.commit ?? null }))
    .filter(({ merge }) => merge !== null && !on(merge, base) && on(merge, head))
  return { git, on, stories }
}

/** The ids of those with no merge-readers summary. */
function unread(ctx) {
  const { on, stories } = mergedStories(ctx)
  const records = read({ kind: 'merge-readers', epic: ctx.epic }, ctx.system)
    .filter((one) => one.what === 'merge-readers summary' || one.what === 'merge-readers accept')
  return stories.filter(({ id, merge }) => !records.some((one) => one.story === id && on(merge, one.commit) &&
    on(one.commit, ctx.head))).map(({ id }) => id)
}

/** Those with no green unit record of their tip: [{ id, tip }]. Throws when it cannot be judged. */
function unitless(ctx) {
  const { git, stories } = mergedStories(ctx)
  const records = read({}, ctx.system)
  return stories.flatMap(({ id, merge }) => {
    const parent = git('rev-parse', '--verify', '--quiet', `${merge}^2`)?.trim()
    const [tip, before] = parent ? [parent, `${merge}^1`] : [merge, ctx.base] // no second parent: a fast-forward
    const found = unitsCheck({ top: ctx.top, tip, base: before, story: id, epic: ctx.epic }, ctx.system, records)
    if (found.error !== undefined) throw new Error(`settings in error: ${found.error}`)
    return found.lines.length === 0 ? [] : [{ id, tip }]
  })
}

/**
 * Says what each part ran and which merged stories nothing read, and keeps or leaves the logs. ctx: { top, system,
 * say, epic, base, head, folder (the temp folder), logs: { part: { path } } }. results: { part, ok, none (no command
 * ran), skipState }.
 */
export function report(ctx, results) {
  const { system, say, folder, logs, epic } = ctx
  let kept = null
  const green = results.every((one) => one.ok)
  if (green) {
    try {
      kept = keepLogs(ctx)
    } catch (error) {
      say(`the logs of this run are not kept: they could not be copied to the state folder (${why(error)})`)
    }
  }
  for (const one of results) {
    if (one.none) continue
    try {
      sayPart(say, one, kept === null ? logs[one.part].path : join(kept, basename(logs[one.part].path)))
    } catch (error) {
      say(`${one.part}: no summary of its log: ${why(error)}`)
    }
  }
  if (green) rmSync(folder, { recursive: true, force: true }) // after the summaries, which read it when nothing was kept
  if (kept !== null) say(`logs kept in ${kept} (the newest ${KEEP} runs of ${epic})`)
  try {
    for (const id of unread(ctx)) {
      say(`warning: ${id} was merged in this batch with no merge-readers summary; run node .saen/merge-check.mjs ` +
        `readers --epic ${epic} --story ${id}`)
    }
  } catch (error) {
    say(`warning: the merged stories could not be checked for a merge-readers summary: ${why(error)}`)
  }
  try {
    for (const { id, tip } of unitless(ctx)) {
      say(`warning: ${id} was merged in this batch with no green unit record covering its tip ${tip.slice(0, 12)}`)
    }
  } catch (error) {
    say(`warning: the merged stories could not be checked for a unit record: ${why(error)}`)
  }
}
