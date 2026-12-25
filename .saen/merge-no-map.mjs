// merge-no-map.mjs: a story merge on a machine whose map store holds no map at all (kit 1.9.8, story 119.16), and
// which stories of an epic are merged (for collision-check.mjs).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's check-records.mjs, owed.mjs and run-ledger.mjs (merge-check.mjs only by
// import(), for builtIds). It starts git only, from a list of arguments. Importing it runs nothing.
//
// NO MAP ON THIS MACHINE. When change-map.mjs findMap says `none` (the store holds no map: a new machine, or the store
// deleted), a merge cannot know which browser checks read its change. In 1.9.7 that ended as "not checked" with an
// exit 1 summary, a failure-log row at every merge. Now, when nothing else is owed (no red set, no unread file),
// merge-check.mjs readers calls noMapStep, which:
//   - logs the event `no-map` in the merge log: `<state folder>/check-records/<repo id>.merge-log.jsonl`, chained as
//     the check records are (check-records.mjs appendChained), each line exactly
//     { v: 1, time, kind: 'merge-log', event: 'no-map', epic, story, commit } (commit: the merge's);
//   - writes the OWED line for every browser check, as 1.9.7 does (owed.mjs appendOwed, checks [FULL], the map's why);
//   - writes the summary record with the 1.9.7 record's fields, exit 0 and `reason: 'no map on this machine'` (the
//     records' only text key: a `result: 'not-checked'` must have an exit over 0, check-records-next.mjs), so
//     failure-log.mjs, which lists exit 1 summaries, holds no row for it;
//   - prints `readers: no map on this machine: the browser checks are owed to the batch check` and returns exit 0.
//   An event or an OWED line that cannot be written: null, and the 1.9.7 rule (exit 3) stays.
// merge-check.mjs clear treats such a summary as "not checked" (noMapOwed): it passes only because the OWED line
// covers it. merge-story.mjs ends with `merged <id>: readers owed to the batch check (no map on this machine)`
// (noMapDone). batch-check.mjs prints `no map on this machine at <n> story merges of this batch` for the merge log's
// events of the batch's merges (noMapCount); its screens part with no map runs owed.mjs screensPlan with a rest, as
// 1.9.7 does, and so never reports the browser checks as passed. The store is the user's own (threat model): deleting
// it makes a merge owe its browser checks, never pass them, and every such merge is counted at the batch check.
//
// BUILT STORIES. builtIds(folder, ids): the ids of `ids` that merge-check.mjs findMerge finds on the epic's
// integration branch (integrationRef), each with a story/<id>[-...] branch (local or remote) beside it, so a commit
// subject alone never counts. No repo, no integration branch or a git error: an empty set.
//
// Exports: NO_MAP, LOG_SUFFIX, isEvent, noMapStep, noMapOwed, noMapDone, noMapCount, builtIds.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { basename, resolve } from 'node:path'
import { append, appendChained, chained, read, storeName } from './check-records.mjs'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import { appendOwed, OWED_ALL } from './owed.mjs'
import { openState, safeText } from './run-ledger.mjs'

export const NO_MAP = 'no map on this machine'
export const LOG_SUFFIX = '.merge-log.jsonl'
const SUMMARY = 'merge-readers summary'
const KEYS = ['v', 'time', 'kind', 'event', 'epic', 'story', 'commit']
const EPIC = /^\d{1,4}-[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/
const STORY = /^\d{1,4}\.\d{1,3}[a-z]?$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }

/** True for a merge log line (without prev) of the shape above. */
export function isEvent(value) {
  if (value === null || typeof value !== 'object' || Object.keys(value).length !== KEYS.length) return false
  if (!KEYS.every((key) => Object.hasOwn(value, key))) return false
  const { v, time, kind, event, epic, story, commit } = value
  return v === 1 && typeof time === 'string' && TIME.test(time) && kind === 'merge-log' && event === 'no-map' &&
    typeof epic === 'string' && EPIC.test(epic) && typeof story === 'string' && STORY.test(story) &&
    typeof commit === 'string' && COMMIT.test(commit)
}

/**
 * merge-check.mjs readers, after its sets ran: exit 0 for a merge whose only gap is the browser part with no map at
 * all, else null (the 1.9.7 rule). ctx: { id, epic, merge: { commit }, git }; found: findMap's answer with the run's
 * { red, unread, rest, code } (code: the changed files that are not Markdown).
 */
export function noMapStep(ctx, found, system) {
  if (found?.none !== true || found.red || found.unread.length > 0 || found.rest === null || found.code.length === 0) return null
  const time = () => new Date(system.wall()).toISOString()
  const event = { v: 1, time: time(), kind: 'merge-log', event: 'no-map', epic: ctx.epic, story: ctx.id, commit: ctx.merge.commit }
  if (attempt(() => (appendChained(event, system, storeName(system, LOG_SUFFIX), isEvent), true), false) !== true) return null
  const owed = { epic: ctx.epic, commit: ctx.merge.commit, checks: [OWED_ALL], reason: found.rest }
  if (attempt(() => (appendOwed(owed, system), true), false) !== true) return null
  const entry = (path) => ({ path, sha256: sha256(ctx.git('cat-file', 'blob', `${ctx.merge.commit}:${path}`) ?? '') })
  append({ v: 1, time: time(), kind: 'merge-readers', story: ctx.id, epic: ctx.epic, commit: ctx.merge.commit, clean: true,
    files: [...found.code].sort().map(entry), exit: 0, signal: null, ranS: 0, lease: null, what: SUMMARY,
    argv: sha256(SUMMARY), reason: NO_MAP }, system)
  system.out(`merge-readers: ${ctx.id}: readers: ${NO_MAP}: the browser checks are owed to the batch check\n`)
  return 0
}

/** True for a summary that noMapStep wrote: clear judges it as "not checked" (its OWED line must cover it). */
export const noMapOwed = (record) => record?.what === SUMMARY && record.exit === 0 && record.reason === NO_MAP

/** merge-story.mjs, at its end: the last line when the story's newest summary is a no-map one. ctx: { system, epic, id, print }. */
export function noMapDone(ctx) {
  const last = attempt(() => read({ kind: 'merge-readers', epic: ctx.epic, story: ctx.id }, ctx.system)
    .findLast((one) => one.what === SUMMARY))
  if (noMapOwed(last)) ctx.print(`merged ${ctx.id}: readers owed to the batch check (${NO_MAP})`)
}

/** batch-check.mjs, at the end of its report: the no-map merges in base..head. ctx: { top, epic, base, head, system, say }. */
export function noMapCount(ctx) {
  try {
    const { top, epic, base, head, system } = ctx
    const lines = chained(openState(system), storeName(system, LOG_SUFFIX), isEvent).map((one) => one.record)
    const inBatch = (commit) => system.git(top, ['merge-base', '--is-ancestor', commit, head]).status === 0 &&
      system.git(top, ['merge-base', '--is-ancestor', commit, base]).status === 1
    const merges = new Set(lines.filter((one) => one.epic === epic && inBatch(one.commit)).map((one) => `${one.story} ${one.commit}`))
    if (merges.size > 0) ctx.say(`${NO_MAP} at ${merges.size} story merges of this batch`)
  } catch (error) {
    ctx.say(`the merge log cannot be read: ${safeText(error instanceof Error ? error.message : String(error)).slice(0, 300)}`)
  }
}

/** collision-check.mjs: the ids of `ids` merged into the epic's integration branch (BUILT STORIES above). */
export async function builtIds(folder, ids) {
  const run = (cwd, args) => {
    const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], { cwd, encoding: 'utf8',
      env: gitEnv({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }), stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 64 * 1024 * 1024, timeout: 60_000 })
    return r.error || r.status !== 0 ? null : r.stdout
  }
  try {
    const top = run(resolve(folder), ['rev-parse', '--show-toplevel'])?.trim()
    if (!top) return new Set()
    const { findMerge, integrationRef } = await import('./merge-check.mjs')
    const git = (...args) => run(top, args)
    const ref = integrationRef(git, basename(resolve(folder)))
    const branches = (git('for-each-ref', '--format=%(refname)', 'refs/heads/story', 'refs/remotes') ?? '').split('\n')
    const hasBranch = (id) => branches.some((name) => new RegExp(`(^|/)story/${id.replace(/\./g, '\\.')}(-[^/]*)?$`).test(name))
    return new Set(ids.filter((id) => STORY.test(id) && hasBranch(id) && findMerge(git, ref, id) !== null))
  } catch {
    return new Set()
  }
}
