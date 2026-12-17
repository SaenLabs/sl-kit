// approvals-after-ready.mjs: what changes after the owner's Ready answer (kit 1.9.0, story 112.10): three approvals
// per epic (Plan, UI, Ready) and no new yes for a change that does not weaken what was approved. approvals.mjs and
// approvals-mockups.mjs hold the 1.8.7 rules and call the functions here; this file holds the new ones.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git (through approvals-mockups.mjs), opt-in.mjs and approvals-records.mjs (read only). It
// changes nothing. Importing it runs nothing.
//
// THE BRIEF (briefAfterPlan). The Plan record carries the hash of the BRIEF.md the owner approved. A BRIEF.md that
// differs from it needs a new Plan answer when a line under `### In scope` or `### Out of scope` is added, removed or
// changed, or one of those two headings is missing or doubled. Such a section ends at the next heading of level 1 to 3
// outside a code fence. Any other change passes and is listed in the PR report with the mockups. The approved text is
// found by its hash in the history of BRIEF.md (at most 300 versions); when it is not found the refusal is the 1.8.7 one.
// THE STORIES (afterReadyPlan, storyChanges). After the Ready record, a story file removed, a non-blank line of a `## Done
// When` section gone (ticks and the unverified mark ignored; a struck line is gone), or that heading gone or doubled, compared
// with the stories before the Ready answer, needs the plan approved again (states.plan). So does a history from which
// that commit cannot be told. R107: a story added with a `**Fixes batch check**` line or naming a ruling of the epic's
// BATCHES.md passes, and so does a reworded Done When line (no fewer lines) whose section names a new ruling; an epic
// whose Ready answer is older than the 1.9.0 lock on a default ref is spared. The PR report lists each change
// (storySection, under `## Stories changed after Ready`). The Ready record is the one HEAD's README holds, read at the
// first commit that held it (1.9.1), never an older one: stories split before a new Ready answer are not "removed".
// THE MOCKUPS (keptFor). A mockup rewritten in place never refused. After the Ready record, a mockup that 1.8.7 would
// refuse as added after the UI answer passes when it is the same file moved to a new path (a changed one, one row in
// changedSince) from a path first committed before the answer, in a story that had screens then. A new mockup, a
// removed one, a story that had no screens, a history whose clocks cannot tell: as 1.8.7.
// THE PR (prMockupCheck). The PR report lists the mockups changed since the UI answer (approvals-mockups.mjs
// changedSince), each line "- `<path>` (story <id>): before ..., after ...", under `## Mockups changed after
// approval`. prMockupCheck recomputes the list at the PR head against the blobs at the UI answer, never the previous
// commit, and refuses a report whose rows differ: one line per row, `(missing)` or `(extra)`. In a report of several
// epics it reads the rows under the epic's `**<folder>**` line. 112.24 calls it from `check-gate.mjs pr`. The UI
// answer's time is the one given, else the time of the owner's message, read from the session log by the gate itself
// (answerTime), so every move the gate let through is listed; a message that cannot be read is "could not be read".
// With approvals off, or the epic exempt, nothing is tracked: the report says NOT_TRACKED and the check never refuses.
// THE REPORT (withMockups). release-report.mjs fills the heading `## Mockups changed after approval` of its template.
//
// Exports: HEADING, NONE, NOT_TRACKED, briefAfterPlan, storyChanges, afterReadyPlan, keptFor, mockupLine, uiTimeOf, answerTime,
// mockupLines, mockupSection, withMockups, prMockupCheck, STORIES_HEADING, storySection.
import { gate, SYSTEM } from './approvals.mjs'
import { EXEMPT_WHY } from './approvals-exempt.mjs'
import { briefHash, hasScreens } from './approvals-records.mjs'
import { openRepo } from './opt-in.mjs'
import { baselineOf, byHand, changedSince, commitOf, firstAdded, git, kitStart, storiesAt, textsAt } from './approvals-mockups.mjs'

export const HEADING = '## Mockups changed after approval'
export const NONE = 'No mockup changed after approval.'
export const NOT_TRACKED = 'approvals off (or exempt): mockup and brief changes are not tracked'
const MAX_BRIEFS = 300

const lineSet = (lines) => {
  const out = new Map()
  for (const line of lines) out.set(line, (out.get(line) ?? 0) + 1)
  return out
}

const linesOf = (text) => String(text).split('\n').map((l) => l.replace(/\r$/, '').trimEnd())

/**
 * The sections of `text` under the headings `head` matches, outside code fences: { count, lines }, `lines` the non-blank
 * lines of the first, up to the next heading `end` matches.
 */
function section(text, head, end) {
  let [fence, count, open] = [null, 0, false]
  const lines = []
  for (const line of linesOf(text)) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence === null) {
      if (head.test(line)) {
        open = ++count === 1
        continue
      }
      if (end.test(line)) open = false
      if (mark) fence = mark
    } else if (mark?.startsWith(fence) && line.trim() === mark) fence = null
    if (open && line !== '') lines.push(line)
  }
  return { count, lines }
}

/** The non-blank lines under the one `### <name>` heading of a BRIEF.md, or null for none or two such headings. */
function sectionLines(text, name) {
  const found = section(text, new RegExp(`^### ${name}$`), /^#{1,3} /)
  return found.count === 1 ? found.lines : null
}

/** A line of `from` that `to` holds fewer times, or undefined. */
function lost(from, to) {
  const kept = lineSet(to)
  for (const [line, n] of lineSet(from)) if ((kept.get(line) ?? 0) < n) return line
  return undefined
}

/** The lines of `from` that `to` holds fewer times, each once per missing copy. */
function without(from, to) {
  const left = lineSet(to)
  return from.filter((line) => {
    const n = left.get(line) ?? 0
    left.set(line, n - 1)
    return n <= 0
  })
}

const cut = (line) => JSON.stringify(line.trim().slice(0, 60))

/** Why a BRIEF.md now needs a new yes (a reason), or null when both scope sections hold the same lines. */
function scopeChanged(approved, now) {
  for (const name of ['In scope', 'Out of scope']) {
    const [was, is] = [sectionLines(approved, name), sectionLines(now, name)]
    if (was === null || is === null) return 'BRIEF.md has no single "### In scope" or "### Out of scope" heading'
    const gone = lost(was, is)
    if (gone !== undefined) return `a line under ${name} was removed or changed: ${cut(gone)}`
    const added = lost(is, was)
    if (added !== undefined) return `a line was added under ${name}: ${cut(added)}`
  }
  return null
}

/**
 * Called by approvals.mjs when BRIEF.md's hash is not the Plan record's. Returns null when the change passes (it is
 * listed in the PR report), else the refusal `message` (with the reason when a scope section changed).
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
  const why = scopeChanged(texts[hit], text)
  return why === null ? null : `${message}; ${why}`
}

/** The Done When section of a story: { count (of headings), lines }: a tick or sl-verify-story's `[⚠️ unverified — …]`
 * mark reads as `[ ]`, and a line with struck text (`~~…~~`) is a removed line. */
function doneWhen(text) {
  const found = section(text ?? '', /^## Done When$/, /^#{1,2} /)
  const lines = found.lines.filter((l) => !/~~[^~]+~~/.test(l))
  return { count: found.count, lines: lines.map((l) => l.replace(/^(\s*- )\[(?:[xX ]|\u26a0\ufe0f? ?unverified[^\]]*)\] /, '$1[ ] ')) }
}

/** The ruling ids BATCHES.md records, each an item that starts `- **R<n>` (R107). */
const rulingsOf = (text) => new Set([...String(text ?? '').matchAll(/^\s*- \*\*(R\d{1,4}[a-z]?)\b/gm)].map((m) => m[1]))
/** The rulings of `rulings` a text names. */
const namedIn = (text, rulings) => [...new Set(String(text).match(/(?<![A-Za-z0-9])R\d{1,4}[a-z]?(?![A-Za-z0-9])/g) ?? [])].filter((r) => rulings.has(r))

/**
 * The story changes after Ready (THE STORIES, R107): `was` the approved stories and `now` the present ones (Map id ->
 * text), `rulings` from BATCHES.md. Rows { id, kind (added, removed, heading, changed), line?, why }: why is the reason a
 * change passes, null for one that needs the plan approved again. An added story passes when it has a `**Fixes batch
 * check**` line or names a ruling; a changed Done When line passes when the section has as many lines as before and
 * names a ruling it did not name at Ready; a story removed, a line removed and a heading gone or doubled never pass.
 */
export function storyChanges(was, now, rulings) {
  const rows = []
  for (const [id, text] of now) {
    if (was.has(id)) continue
    const ruled = namedIn(text, rulings)
    rows.push({ id, kind: 'added', why: /^\*\*Fixes batch check\*\*:/m.test(text) ? '**Fixes batch check**' : ruled.length > 0 ? `ruling ${ruled.join(', ')}` : null })
  }
  for (const [id, text] of was) {
    if (!now.has(id)) {
      rows.push({ id, kind: 'removed', why: null })
      continue
    }
    const [old, next] = [doneWhen(text), doneWhen(now.get(id))]
    if (old.count > 1 || next.count > 1 || next.count < old.count) {
      rows.push({ id, kind: 'heading', why: null })
      continue
    }
    const before = namedIn(old.lines.join('\n'), rulings)
    const fresh = namedIn(next.lines.join('\n'), rulings).filter((r) => !before.includes(r))
    const why = next.lines.length >= old.lines.length && fresh.length > 0 ? `ruling ${fresh.join(', ')}` : null
    rows.push(...without(old.lines, next.lines).map((line) => ({ id, kind: 'changed', line, why })))
  }
  return rows
}

/** The dated Ready lines of a README, each without its ` (session <uuid>)` ending (as uiTimeOf reads a record). */
const readyLines = (text) => linesOf(text ?? '').filter((l) => /^- \*\*Ready to implement\*\*: [0-9]{4}/.test(l)).map((l) => l.replace(/ \(session [^)]*\)$/, ''))

/**
 * The first commit of `head`'s history whose README holds a Ready line that `head`'s README holds (kit 1.9.1): the
 * record of the answer being judged, never an older Ready record, so stories split or renamed before a new Ready
 * answer do not count as removed. An old line put back, the same text recorded twice, or a line whose session ending
 * changed, is found at its first commit. Null when `head` holds no Ready line, no commit is found, or git failed.
 */
function readyCommit(top, head, folder) {
  const path = `docs/epics/${folder}/README.md`
  const r = git(top, ['log', '--reverse', '--format=%H', '-G', '^- \\*\\*Ready to implement\\*\\*: [0-9]{4}', head, '--', path])
  const commits = r.ok ? (r.out.match(/^[0-9a-f]{40,64}$/gm) ?? []) : []
  const texts = commits.length === 0 ? null : textsAt(top, [head, ...commits], path)
  if (texts === null) return null
  const want = new Set(readyLines(texts[0]))
  const at = texts.slice(1).findIndex((text) => readyLines(text).some((line) => want.has(line)))
  return at === -1 ? null : commits[at]
}

/** The refusal of the first change that does not pass, or null. */
function changeRefusal(rows, was, now) {
  const names = (map) => [...map.keys()].sort().join(', ')
  const bad = rows.find((row) => row.why === null)
  if (!bad) return null
  if (bad.kind === 'added' || bad.kind === 'removed') return `the stories changed after Ready (was ${names(was)}; now ${names(now)}); show the owner the plan page again`
  if (bad.kind === 'heading') return `story ${bad.id} has no single "## Done When" heading; show the owner the plan page again`
  const hint = doneWhen(now.get(bad.id)).lines.length >= doneWhen(was.get(bad.id)).lines.length ? '; a reworded line passes when the section names the ruling of BATCHES.md that records it' : ''
  return `story ${bad.id} lost a Done When line after Ready: ${cut(bad.line)}; show the owner the plan page again${hint}`
}

/**
 * Sets `states.plan` when, after the Ready record, a story change needs a new yes (THE STORIES, storyChanges). The
 * approved stories are those at the commit before the Ready answer and at the first commit that holds the Ready record
 * HEAD holds (readyCommit).
 * An epic whose Ready answer is older than the 1.9.0 lock on a default ref (approvals-mockups.mjs kitStart) is spared.
 * `ctx`: mockupState's { found, top, scope, stories, states }; the stories are the gate's own (the work tree). Does
 * nothing when the words were not read.
 */
export function afterReadyPlan({ found, top, scope, stories, states }) {
  const ready = scope.chosen?.find((c) => c.key === 'ready')
  if (!ready || states.plan) return
  const at = baselineOf(found, top, ready.message.time)
  const was = at === null || at.base === null ? null : storiesAt(top, at.base, found.folder)
  if (was === null) {
    states.plan = 'the stories at the Ready answer cannot be read from git (git failed, no commit is older than the answer, or the commit clocks disagree), so a change to them cannot be told'
    return
  }
  const recorded = readyCommit(top, at.head, found.folder)
  for (const [id, text] of (recorded === null ? null : storiesAt(top, recorded, found.folder)) ?? []) if (!was.has(id)) was.set(id, text)
  const now = new Map(stories.map((s) => [s.id, s.text]))
  const rulings = rulingsOf(found.copy.read?.(`docs/epics/${found.folder}/BATCHES.md`))
  const why = changeRefusal(storyChanges(was, now, rulings), was, now)
  if (why === null) return
  const start = kitStart(top, [1, 9, 0])
  if (!(Number.isFinite(start) && ready.message.time < start)) states.plan = why // R107: an epic approved before 1.9.0 is spared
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
 * The UI answer at `commit`: { time (ms, a second after the commit that last added a new dated `UI approved` record to
 * the epic's README, so the mockups of that commit count as approved) }, { none: true } when no dated record was ever
 * there (a "not needed" record, or none), { unread: true } when git cannot say.
 */
export function uiTimeOf(top, commit, folder) {
  const path = `docs/epics/${folder}/README.md`
  const r = git(top, ['log', '--reverse', '--format=%H %ct', '-G', '^- \\*\\*UI approved\\*\\*: [0-9]{4}', commit, '--', path])
  if (!r.ok) return { unread: true }
  const rows = r.out.split('\n').map((row) => /^([0-9a-f]{40,64}) (\d+)$/.exec(row)).filter(Boolean)
  const texts = textsAt(top, rows.map((m) => m[1]), path)
  if (texts === null) return { unread: true }
  const seen = new Set()
  let time = null
  rows.forEach((m, i) => {
    for (const line of linesOf(texts[i] ?? '')) {
      if (!/^- \*\*UI approved\*\*: [0-9]{4}/.test(line)) continue
      const record = line.replace(/ \(session [^)]*\)$/, '')
      if (!seen.has(record)) time = (Number(m[2]) + 1) * 1000
      seen.add(record)
    }
  })
  return time === null ? { none: true } : { time }
}

const epicNumber = (folder) => Number(/^\d+/.exec(folder)?.[0])

/** True when the gate is off, or the epic `folder` is exempt from it. */
function untracked(top, folder, given) {
  const r = gate({ repo: top, epic: epicNumber(folder), folder, words: false }, { ...SYSTEM, ...given })
  return r.allowed && (r.why === 'off' || r.why === EXEMPT_WHY)
}

/**
 * The UI answer's time for the report: { off: true } when nothing is tracked (untracked); as uiTimeOf for { none } and { unread }; else { time } of the owner's message
 * the gate picks for the `UI approved` record (by hand: the log the record names, or the caller's), or { unread: true }
 * when the gate reads none.
 */
export function answerTime(top, commit, folder, given = SYSTEM) {
  if (untracked(top, folder, given)) return { off: true }
  const recorded = uiTimeOf(top, commit, folder)
  if (recorded.unread || recorded.none) return recorded
  const system = { ...SYSTEM, ...given }
  let time
  gate({ repo: top, epic: epicNumber(folder), folder }, { ...system, ...byHand(system), picked: (at) => (time = at) })
  return time === undefined ? { unread: true } : { time }
}

/** The changed-mockup lines of epics `epics` at `commit`: { lines, unread } (HEADING above). */
export function mockupLines(top, commit, epics, system) {
  const lines = []
  const unread = []
  for (const epic of epics) {
    const ui = answerTime(top, commit, epic, system)
    const rows = ui.unread ? null : ui.none || ui.off ? [] : changedSince({ copy: { commit }, folder: epic }, top, ui.time)
    if (rows === null) unread.push(epic)
    else {
      const own = ui.off ? [NOT_TRACKED] : rows.map(mockupLine)
      lines.push(...(epics.length > 1 && own.length > 0 ? [`**${clean(epic)}**`] : []), ...own)
    }
  }
  return { lines: lines.length === 0 && unread.length === 0 ? [NONE] : lines, unread }
}

/** The section's text for the PR report of epics `epics` at HEAD. */
export function mockupSection(top, epics, system) {
  const head = git(top, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
  const { lines, unread } = head.ok ? mockupLines(top, head.out.trim(), epics, system) : { lines: [], unread: epics }
  return [...lines, ...unread.map((epic) => `The mockups of ${clean(epic)} could not be read from git.`)].join('\n')
}

/** `report` with the list written under its HEADING line (the template carries the heading); no heading, no change. */
export function withMockups(report, top, epics, system) {
  return report.replace(/^## Mockups changed after approval[ \t]*$/m, (heading) => `${heading}\n\n${mockupSection(top, epics, system)}`)
}

/** The rows of epic `folder` under HEADING in a PR report, or null when it has no such section. */
function listedRows(report, folder) {
  const lines = linesOf(report)
  const start = lines.findIndex((l) => /^## Mockups changed after approval$/.test(l))
  if (start === -1) return null
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => /^#{1,2} /.test(l))
  let epic = null
  return (end === -1 ? rest : rest.slice(0, end)).flatMap((l) => {
    epic = /^\*\*(.+)\*\*$/.exec(l)?.[1] ?? epic
    return /^- `[^`]+`/.test(l) && (epic === null || epic === clean(folder)) ? [l] : []
  })
}

/**
 * The PR-head check (R21, DW-8): `{ repo, folder, head, report, approvalTime?, system? }`. Recomputes changedSince at `head`
 * against the blobs at the UI answer and compares its lines with the rows in `report`. Returns { ok, lines }; a refusal
 * is one line per row: `refused: the PR report's changed-mockup list differs at <commit 12>: <path> (missing|extra)`.
 * A `report` of null (no report names the epic), or one with no such section, passes only when no mockup changed.
 */
export function prMockupCheck({ repo, folder, head, report, approvalTime, system }) {
  const opened = openRepo(repo)
  const id = opened.ok ? git(opened.top, ['rev-parse', '--verify', '-q', `${head}^{commit}`]) : { ok: false }
  if (!opened.ok || !id.ok) return { ok: false, lines: [`refused: the PR head ${clean(head)} cannot be read from git`] }
  const commit = id.out.trim()
  if (untracked(opened.top, folder, system)) return { ok: true, lines: [] }
  const ui = approvalTime === undefined ? answerTime(opened.top, commit, folder, system) : { time: approvalTime }
  const rows = ui.unread ? null : ui.none ? [] : changedSince({ copy: { commit }, folder }, opened.top, ui.time)
  if (rows === null) return { ok: false, lines: [`refused: the changed mockups cannot be read at ${commit.slice(0, 12)}`] }
  const listed = listedRows(report ?? '', folder)
  const want = rows.map(mockupLine)
  // M8: no report naming the epic (null), or one without the section (an older template): refused only when a mockup changed
  if (listed === null && want.length === 0) return { ok: true, lines: [] }
  const none = listed !== null ? [] : [`refused: ${report == null ? 'no PR report names the epic' : `the PR report has no "${HEADING}" section`}, and ${want.length} mockup(s) changed after approval`]
  const path = (line) => /^- `([^`]+)`/.exec(line)[1]
  const differs = [...without(want, listed ?? []).map((l) => `${path(l)} (missing)`), ...without(listed ?? [], want).map((l) => `${path(l)} (extra)`)]
  const lines = [...none, ...differs.map((d) => `refused: the PR report's changed-mockup list differs at ${commit.slice(0, 12)}: ${d}`)]
  return { ok: lines.length === 0, lines }
}

export const STORIES_HEADING = '## Stories changed after Ready'
const KINDS = { added: 'added after Ready', removed: 'removed after Ready', heading: 'its "## Done When" heading is gone or doubled', changed: 'Done When line changed or removed' }

/** The story lines of epic `folder` at `commit` (M5, R107): every change since the first commit that holds the Ready record `commit` holds (readyCommit). */
function storyLines(top, commit, folder, given) {
  if (untracked(top, folder, given)) return [NOT_TRACKED]
  const recorded = readyCommit(top, commit, folder)
  if (recorded === null) return ['No Ready record in git: nothing to compare.']
  const [was, now] = [storiesAt(top, recorded, folder), storiesAt(top, commit, folder)]
  const batches = git(top, ['cat-file', 'blob', `${commit}:docs/epics/${folder}/BATCHES.md`])
  if (was === null || now === null) return [`The stories of ${clean(folder)} could not be read from git.`]
  return storyChanges(was, now, rulingsOf(batches.ok ? batches.out : '')).map((row) =>
    `- story ${clean(row.id)}: ${KINDS[row.kind]}${row.line ? ` "${clean(row.line.trim())}"` : ''}: ${row.why === null ? 'needs a new plan answer' : `passes (${clean(row.why)})`}`)
}

/** The section's text for the PR report of epics `epics` at HEAD: each story added or removed and each Done When line
 * changed since the Ready record, with why it passed (R107), or `No story changed after Ready.` */
export function storySection(top, epics, system) {
  const head = git(top, ['rev-parse', '--verify', '-q', 'HEAD^{commit}'])
  const out = []
  for (const epic of epics) {
    const own = head.ok ? storyLines(top, head.out.trim(), epic, system) : [`The stories of ${clean(epic)} could not be read from git.`]
    out.push(...(epics.length > 1 && own.length > 0 ? [`**${clean(epic)}**`] : []), ...own)
  }
  return out.length === 0 ? 'No story changed after Ready.' : out.join('\n')
}
