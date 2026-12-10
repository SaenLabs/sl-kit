// approvals-records.mjs: the epic README's `## Approvals` records and the stories' screens, for approvals.mjs.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git and opt-in.mjs, and it changes nothing.
//
// RECORDS, under `## Approvals` of the epic's README.md only, each key once:
//   - **Plan approved**: YYYY-MM-DD, the owner: "<words>" (brief <hex>)
//   - **UI approved**: YYYY-MM-DD, the owner: "<words>"   or exactly   - **UI approved**: not needed: no screens
//   - **Ready to implement**: YYYY-MM-DD, the owner: "<words>"
// each may end ` (session <uuid>)`. The words run from the first `"` after `the owner: ` to the last `"` before the
// line's end, ` (brief` or ` (session`. ` (brief <hex>)` is the Plan record's only: the first 8 hex digits of the
// SHA-256 of BRIEF.md's text (UTF-8, a leading byte-order mark left out), written when the owner approved the plan.
//
// Exports: RECORDS, BUG_WORDS, parseRecords(readme), hasRecord(readme), hasScreens(story),
// isBugLane(copy, folder, stories), briefHash(text), commitReadmes(top, commit) -> [{ folder, text }].
// Importing this file runs nothing.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { approvalSettings, gitEnv, SAFE_GIT } from './opt-in.mjs'
import { normalise, WORDS } from './approvals-transcript.mjs'

export const RECORDS = Object.freeze([['plan', 'Plan approved'], ['ui', 'UI approved'], ['ready', 'Ready to implement']])
const MAX_README = 256 * 1024
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const isDate = (value) => approvalSettings({ since: value }).errors.length === 0

/** The `## Approvals` records of a README: { plan, ui, ready, problems } (RECORDS above). */
export function parseRecords(readme) {
  const out = { plan: null, ui: null, ready: null, problems: {} }
  const seen = new Set()
  let inside = false
  for (const raw of String(readme).split('\n')) {
    const line = raw.replace(/\r$/, '')
    if (/^#{1,2} /.test(line)) inside = /^## Approvals[ \t]*$/.test(line)
    const m = inside ? /^- \*\*(Plan approved|UI approved|Ready to implement)\*\*:(.*)$/.exec(line) : null
    if (!m) continue
    const key = RECORDS.find(([, title]) => title === m[1])[0]
    if (seen.has(key)) {
      out[key] = null
      out.problems[key] = 'twice'
      continue
    }
    seen.add(key)
    const value = recordValue(key, m[2])
    if (value === null) out.problems[key] = 'bad line'
    else out[key] = value
  }
  for (const [key] of RECORDS) if (!seen.has(key)) out.problems[key] = 'missing'
  return out
}

/** True when a README holds a dated record of good shape. */
export const hasRecord = (readme) => {
  const records = parseRecords(readme)
  return RECORDS.some(([key]) => Boolean(records[key]?.words))
}

/** One record's value: { date, words, session, brief? }, { notNeeded: true }, or null for a bad line. */
function recordValue(key, rest) {
  if (key === 'ui' && rest === ' not needed: no screens') return { notNeeded: true }
  const head = /^ (\d{4}-\d{2}-\d{2}), the owner: (".*)$/.exec(rest)
  if (!head || !isDate(head[1])) return null
  let body = head[2]
  let session = null
  const at = body.lastIndexOf(' (session ')
  if (at !== -1) {
    const tail = new RegExp(`^ \\(session (${UUID})\\)$`).exec(body.slice(at))
    if (!tail) return null
    session = tail[1]
    body = body.slice(0, at)
  }
  const brief = key === 'plan' ? /" \(brief ([0-9a-f]{8})\)$/.exec(body) : null
  if (brief) body = body.slice(0, -` (brief ${brief[1]})`.length)
  const last = body.lastIndexOf('"')
  if (last < 1) return null
  const words = body.slice(1, last)
  const length = [...normalise(words)].length
  if (length < WORDS.min || length > WORDS.max) return null
  return brief ? { date: head[1], words, session, brief: brief[1] } : { date: head[1], words, session }
}

/** The 8 hex digits a Plan record carries for this BRIEF.md text. */
export const briefHash = (text) => createHash('sha256').update(String(text).replace(/^﻿/, ''), 'utf8').digest('hex').slice(0, 8)

/** true when a story has screens, false for `No UI` with no list item, null with no `## Screens and flow`. */
export function hasScreens(text) {
  const lines = String(text).split('\n').map((l) => l.replace(/\r$/, ''))
  const start = lines.findIndex((l) => /^## Screens and flow[ \t]*$/.test(l))
  if (start === -1) return null
  const end = lines.findIndex((l, i) => i > start && /^#{1,2} /.test(l))
  const body = lines.slice(start + 1, end === -1 ? undefined : end)
  if (body.some((l) => /^\s*(?:[-*+]|\d+[.)])\s/.test(l))) return true
  return !body.includes('No UI')
}

/** The whole words of a bug fix, in any case (review C L12); brief-warning.mjs holds the same list, a test pins it. */
export const BUG_WORDS = Object.freeze([
  'fix', 'fixes', 'fixed', 'fixing', 'hotfix', 'bug', 'bugs', 'bugfix', 'regression', 'regressions',
])
// whole words: not "fixture" or "Bugle"
const FIX = new RegExp(`(?<![\\p{L}\\p{N}])(?:${BUG_WORDS.join('|')})(?![\\p{L}\\p{N}])`, 'iu')

/** The bug lane: no BRIEF.md, one batch in BATCHES.md, and every story a fix. */
export function isBugLane(copy, folder, stories) {
  if (copy.read(`docs/epics/${folder}/BRIEF.md`) !== null || stories.length === 0) return false
  const batches = copy.read(`docs/epics/${folder}/BATCHES.md`) ?? ''
  if ((batches.match(/^## Batch \d+\b/gm) ?? []).length !== 1) return false
  return stories.every(({ text }) => {
    const title = /^# .*$/m.exec(text)?.[0] ?? ''
    const goal = /^## Goal[ \t]*\r?\n([\s\S]*?)(?=^#{1,2} |(?![\s\S]))/m.exec(text)?.[1] ?? ''
    return FIX.test(title) || FIX.test(goal)
  })
}

const run = (top, args, input) => spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
  cwd: top, env: gitEnv({ LC_ALL: 'C' }), input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
  maxBuffer: 64 * 1024 * 1024, timeout: 5000,
})

/** Every `docs/epics/<folder>/README.md` of a commit that holds `## Approvals`, in two git calls: [{ folder, text }]. */
export function commitReadmes(top, commit) {
  const listed = run(top, ['ls-tree', '-r', '-z', commit, '--', 'docs/epics/'])
  if (listed.status !== 0 || listed.error) return []
  const wanted = []
  for (const row of listed.stdout.toString('utf8').split('\0')) {
    const m = /^100(?:644|755) blob ([0-9a-f]{40,64})\tdocs\/epics\/([^/]+)\/README\.md$/s.exec(row)
    if (m) wanted.push({ id: m[1], folder: m[2] })
  }
  if (wanted.length === 0) return []
  const got = run(top, ['cat-file', '--batch'], `${wanted.map((w) => w.id).join('\n')}\n`)
  if (got.status !== 0 || got.error) return []
  const out = []
  let at = 0
  for (const { folder } of wanted) {
    const end = got.stdout.indexOf(0x0a, at)
    if (end === -1) break
    const size = Number(/^\S+ blob (\d+)$/.exec(got.stdout.subarray(at, end).toString('utf8'))?.[1] ?? NaN)
    if (!Number.isSafeInteger(size)) {
      at = end + 1
      continue
    }
    const text = got.stdout.subarray(end + 1, end + 1 + size).toString('utf8')
    if (size <= MAX_README && /^## Approvals[ \t]*\r?$/m.test(text)) out.push({ folder, text })
    at = end + 1 + size + 1
  }
  return out
}
