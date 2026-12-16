// approvals-after-ready.mjs: what changes after the owner's Ready answer (kit 1.9.0, story 112.10): three approvals
// per epic (Plan, UI, Ready) and no new yes for a change that does not weaken what was approved. approvals.mjs and
// approvals-mockups.mjs hold the 1.8.7 rules and call the functions here; this file holds the new ones.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git (through approvals-mockups.mjs), opt-in.mjs and approvals-records.mjs (read only). It
// changes nothing. Importing it runs nothing.
//
// THE BRIEF (briefAfterPlan). The Plan record carries the hash of the BRIEF.md the owner approved. A BRIEF.md that
// differs from it needs a new Plan answer ONLY when a promise weakens: a line of `### In scope` removed or changed, a
// line added to `### Out of scope`, a missing or doubled one of those two headings. Any other change passes and is
// listed in the PR report with the mockups. The approved text is found by its hash in the history of BRIEF.md (at
// most 300 versions); when it is not found the refusal is the 1.8.7 one.
// THE STORIES (afterReadyPlan). After the Ready record, a story file added or removed, or a Done When item (a line
// `- [ ] ...` or `- [x] ...`, its tick ignored) gone, compared with the commit before the Ready answer, needs the plan
// approved again (states.plan).
// THE MOCKUPS (keptFor). A mockup rewritten in place never refused. After the Ready record, a mockup that 1.8.7 would
// refuse as added after the UI answer passes when it is the same file moved to a new path (a changed one, one row in
// changedSince) from a path first committed before the answer, in a story that had screens then. A new mockup, a
// removed one, a story that had no screens, a history whose clocks cannot tell: as 1.8.7.
// THE PR (prMockupCheck). The PR report lists the mockups changed since the UI answer (approvals-mockups.mjs
// changedSince), each line "- `<path>` (story <id>): before ..., after ...", under `## Mockups changed after
// approval`. prMockupCheck recomputes the list at the PR head against the blobs at the UI answer, never the previous
// commit, and refuses a report whose list differs: one line per path, `(missing)` or `(extra)`. 112.24 calls it from
// `check-gate.mjs pr`. The UI answer's time is the one given, else the commit that recorded `UI approved` (uiTimeOf).
// THE REPORT (withMockups). release-report.mjs fills the heading `## Mockups changed after approval` of its template.
//
// Exports: HEADING, NONE, briefAfterPlan, afterReadyPlan, keptFor, mockupLine, uiTimeOf, mockupLines, mockupSection,
// withMockups, prMockupCheck.
import { briefHash, hasScreens } from './approvals-records.mjs'
import { openRepo } from './opt-in.mjs'
import { baselineOf, changedSince, commitOf, firstAdded, git, storiesAt, textsAt } from './approvals-mockups.mjs'

export const HEADING = '## Mockups changed after approval'
export const NONE = 'No mockup changed after approval.'
const MAX_BRIEFS = 300

const lineSet = (lines) => {
  const out = new Map()
  for (const line of lines) out.set(line, (out.get(line) ?? 0) + 1)
  return out
}

/** The non-blank lines under the one `### <name>` heading of a BRIEF.md, or null for none or two such headings. */
function sectionLines(text, name) {
  const lines = String(text).split('\n').map((l) => l.replace(/\r$/, ''))
  const heads = lines.flatMap((l, i) => (l.trimEnd() === `### ${name}` ? [i] : []))
  if (heads.length !== 1) return null
  const rest = lines.slice(heads[0] + 1)
  const end = rest.findIndex((l) => /^#{1,6} /.test(l))
  return (end === -1 ? rest : rest.slice(0, end)).map((l) => l.trimEnd()).filter((l) => l.trim() !== '')
}

const cut = (line) => JSON.stringify(line.trim().slice(0, 60))

/** Why a BRIEF.md now weakens the one approved (a reason), or null when only other lines changed. */
function weakened(approved, now) {
  const [inOld, inNow] = [sectionLines(approved, 'In scope'), sectionLines(now, 'In scope')]
  const [outOld, outNow] = [sectionLines(approved, 'Out of scope'), sectionLines(now, 'Out of scope')]
  if (inOld === null || inNow === null || outOld === null || outNow === null) {
    return 'BRIEF.md has no single "### In scope" or "### Out of scope" heading'
  }
  const [keptIn, wasOut] = [lineSet(inNow), lineSet(outOld)]
  for (const [line, n] of lineSet(inOld)) if ((keptIn.get(line) ?? 0) < n) return `an In scope line was removed or changed: ${cut(line)}`
  for (const [line, n] of lineSet(outNow)) if ((wasOut.get(line) ?? 0) < n) return `a line was added to Out of scope: ${cut(line)}`
  return null
}

/**
 * Called by approvals.mjs when BRIEF.md's hash is not the Plan record's. Returns null when the change passes (it is
 * listed in the PR report), else the refusal `message` (with the reason when a promise weakened).
 */
export function briefAfterPlan(found, plan, text, top, message) {
  const commit = commitOf(found.copy)
  if (commit === null || typeof top !== 'string') return message
  const path = `docs/epics/${found.folder}/BRIEF.md`
  const log = git(top, ['log', '--full-history', '--format=%H', '-n', String(MAX_BRIEFS), commit, '--', path])
  const shas = log.ok ? log.out.split('\n').filter((l) => /^[0-9a-f]{40,64}$/.test(l)) : []
  const texts = shas.length === 0 ? null : textsAt(top, shas, path)
  const hit = texts === null ? -1 : texts.findIndex((t) => t !== null && briefHash(t) === plan.brief)
  if (hit === -1) return message
  const why = weakened(texts[hit], text)
  return why === null ? null : `${message}; ${why}`
}

/** The Done When items of a story: each `- [ ]` or `- [x]` line with the tick left out. */
const items = (text) => {
  const lines = String(text).split('\n').map((l) => l.replace(/\r$/, ''))
  const start = lines.findIndex((l) => /^## Done When[ \t]*$/.test(l))
  if (start === -1) return []
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => /^#{1,2} /.test(l))
  return (end === -1 ? rest : rest.slice(0, end)).filter((l) => /^- \[[ xX]\] /.test(l)).map((l) => l.replace(/^- \[[ xX]\] /, '').trimEnd())
}

/**
 * Sets `states.plan` when, after the Ready record, a story file was added or removed or a Done When item removed
 * (THE STORIES). `ctx`: mockupState's { found, top, scope, states }. Does nothing when the words were not read.
 */
export function afterReadyPlan({ found, top, scope, states }) {
  const ready = scope.chosen?.find((c) => c.key === 'ready')
  if (!ready || states.plan) return
  const at = baselineOf(found, top, ready.message.time)
  if (at === null || at.base === null) return
  const [was, now] = [storiesAt(top, at.base, found.folder), storiesAt(top, at.head, found.folder)]
  if (was === null || now === null) {
    states.plan = 'the stories at the Ready answer cannot be read from git, so a change to them cannot be told'
    return
  }
  const names = (map) => [...map.keys()].sort().join(', ')
  if (names(was) !== names(now)) {
    states.plan = `the stories changed after Ready (was ${names(was)}; now ${names(now)}); show the owner the plan page again`
    return
  }
  for (const [id, text] of was) {
    const left = lineSet(items(now.get(id)))
    for (const [item, n] of lineSet(items(text))) {
      if ((left.get(item) ?? 0) < n) {
        states.plan = `story ${id} lost a Done When item after Ready: ${cut(item)}; show the owner the plan page again`
        return
      }
    }
  }
}

/**
 * For mockupState: a predicate `(path under the epic folder, story id) -> boolean`, true when the mockup is a changed
 * one that passes after Ready (THE MOCKUPS): the same file moved to this path since the UI answer, from a path first
 * committed before the answer's second, in a story that had screens then. `ctx`: { top, found, uiTime (ms), ready }.
 * It trusts no commit's clock but the first commit of the old path, which is what 1.8.7 reads for a mockup's age.
 */
export function keptFor({ top, found, uiTime, ready }) {
  let at
  return (path, id) => {
    if (!ready) return false
    at ??= (() => {
      const base = baselineOf(found, top, uiTime)?.base ?? null
      return { rows: base === null ? null : changedSince(found, top, uiTime), stories: base === null ? null : storiesAt(top, base, found.folder) }
    })()
    const move = at.rows?.find((row) => row.after === path && row.before !== null && row.before !== path)
    if (!move || at.stories === null || hasScreens(at.stories.get(id) ?? '') !== true) return false
    const old = firstAdded(top, null, commitOf(found.copy), `docs/epics/${found.folder}/${move.before}`, null)
    return old !== null && old < Math.floor(uiTime / 1000) * 1000
  }
}

// ── the PR report ────────────────────────────────────────────────────────────

const clean = (text) => String(text).replace(/[^\x20-\x7e]/g, '?').replace(/[`|\\[\]<>]/g, '?').slice(0, 100)
const shown = (path, id) => (path === null ? 'none' : `\`${clean(path)}\` (${String(id).slice(0, 8)})`)

/** The report line of one changed mockup (HEADING above). */
export const mockupLine = (row) =>
  `- \`${clean(row.path)}\` (story ${row.story === null ? 'none' : clean(row.story)}): before ${shown(row.before, row.beforeId)}, after ${shown(row.after, row.afterId)}`

/**
 * The time (ms, a second after the commit) of the first commit that recorded `UI approved` with a date in the epic's
 * README, so the mockups of that commit count as approved; null when none (a "not needed" record, or no record).
 */
export function uiTimeOf(top, commit, folder) {
  const r = git(top, ['log', '--reverse', '--format=%ct', '-G', '^- \\*\\*UI approved\\*\\*: [0-9]{4}', commit, '--', `docs/epics/${folder}/README.md`])
  const first = r.ok ? r.out.split('\n').find((l) => /^\d+$/.test(l)) : undefined
  return first === undefined ? null : (Number(first) + 1) * 1000
}

/** The changed-mockup lines of epics `epics` at `commit`: { lines, unread } (HEADING above). */
export function mockupLines(top, commit, epics) {
  const lines = []
  const unread = []
  for (const epic of epics) {
    const time = uiTimeOf(top, commit, epic)
    const rows = time === null ? [] : changedSince({ copy: { commit }, folder: epic }, top, time)
    if (rows === null) unread.push(epic)
    else lines.push(...(epics.length > 1 && rows.length > 0 ? [`**${clean(epic)}**`] : []), ...rows.map(mockupLine))
  }
  return { lines: lines.length > 0 ? lines : [NONE], unread }
}

/** The section's text for the PR report of epics `epics` at HEAD. */
export function mockupSection(top, epics) {
  const head = git(top, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
  if (!head.ok) return NONE
  const { lines, unread } = mockupLines(top, head.out.trim(), epics)
  return [...lines, ...unread.map((epic) => `The mockups of ${clean(epic)} could not be read from git.`)].join('\n')
}

/** `report` with the list written under its HEADING line (the template carries the heading); no heading, no change. */
export function withMockups(report, top, epics) {
  return report.replace(/^## Mockups changed after approval[ \t]*$/m, (heading) => `${heading}\n\n${mockupSection(top, epics)}`)
}

/** The paths listed under HEADING in a PR report: [path], or null when it has no such section. */
function listedPaths(report) {
  const lines = String(report).split('\n').map((l) => l.replace(/\r$/, ''))
  const start = lines.findIndex((l) => /^## Mockups changed after approval[ \t]*$/.test(l))
  if (start === -1) return null
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => /^#{1,2} /.test(l))
  return (end === -1 ? rest : rest.slice(0, end)).flatMap((l) => {
    const m = /^- `([^`]+)`/.exec(l)
    return m ? [m[1]] : []
  })
}

/**
 * The PR-head check (R21, DW-8): `{ repo, folder, head, report, approvalTime? }`. Recomputes changedSince at `head`
 * against the blobs at the UI answer and compares it with the list in `report`. Returns { ok, lines }; a refusal is
 * one line per path: `refused: the PR report's changed-mockup list differs at <commit 12>: <path> (missing|extra)`.
 */
export function prMockupCheck({ repo, folder, head, report, approvalTime }) {
  const opened = openRepo(repo)
  const id = opened.ok ? git(opened.top, ['rev-parse', '--verify', '-q', `${head}^{commit}`]) : { ok: false }
  if (!opened.ok || !id.ok) return { ok: false, lines: [`refused: the PR head ${clean(head)} cannot be read from git`] }
  const commit = id.out.trim()
  const time = approvalTime ?? uiTimeOf(opened.top, commit, folder)
  const rows = time === null ? [] : changedSince({ copy: { commit }, folder }, opened.top, time)
  if (rows === null) return { ok: false, lines: [`refused: the changed mockups cannot be read at ${commit.slice(0, 12)}`] }
  const listed = listedPaths(report)
  if (listed === null) return { ok: false, lines: [`refused: the PR report has no "${HEADING}" section`] }
  const [want, have] = [rows.map((row) => clean(row.path)), new Set(listed)]
  const differs = [
    ...want.filter((p) => !have.has(p)).map((p) => `${p} (missing)`),
    ...listed.filter((p) => !want.includes(p)).map((p) => `${p} (extra)`),
  ]
  const lines = differs.map((d) => `refused: the PR report's changed-mockup list differs at ${commit.slice(0, 12)}: ${d}`)
  return { ok: lines.length === 0, lines }
}
