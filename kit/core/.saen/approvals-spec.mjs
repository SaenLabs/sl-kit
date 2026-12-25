// approvals-spec.mjs: the approved spec after the Ready answer (kit 1.9.8, story 119.9, design attack M6 and H11), and
// the text helpers approvals-after-ready.mjs shares with it (section, linesOf, without, cut, rulingsOf, namedIn,
// readyLines, readyCommit, moved here from that file).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git (through approvals-mockups.mjs), approvals-transcript.mjs and plan-spec.mjs (read
// only). It changes
// nothing but the session log reader's cache of byte offsets. Importing it runs nothing.
//
// THE SPEC, for an epic under rules198 (rules-198.mjs; else approvals-after-ready.mjs THE STORIES, the 1.9.7 rule).
//   The approved plan (readyBase) is the stories and BATCHES.md at the first commit whose README holds the Ready line
//   the README of the commit judged holds (readyCommit); when no commit holds one, the commit before the owner's Ready
//   answer (the core gate's fallback). A commit that records a new Ready line together with a story change therefore
//   carries the owner's new answer: the core gate reads that commit as the approved plan (and checks the words); a
//   record that follows an earlier one counts only when the owner answer its words are in is newer than the earlier
//   record's first commit (specPlan), so a new Ready line with an old answer's words does not move the plan.
//   Compared (specOf, tablesOf), for each approved story: its `## Done When`, `## Files` and `## Break-it list` sections
//   (up to the next heading of level 1 or 2, outside code fences) and its `**Risk**:` and `**Model**:` lines; and the
//   table rows (lines that start `|`) under BATCHES.md's `## Contracts fixed by this plan` and `## Limits shared across
//   stories`. A line added, changed (removed and added) or removed, a story removed, or one of those headings gone,
//   added or doubled, is a row that needs the plan approved again (states.plan).
//   The normalisation: `- [ ]`, `- [x]` and sl-verify-story's `[⚠️ unverified — …]` mark read alike; an indented
//   `- → ...` evidence line and the lines indented deeper under it are not compared (plan-spec.mjs dropEvidence);
//   the `## Verification Report` section and its body are cut first; a line with struck text (`~~…~~`) is a removed line; Files lines are a set (trimmed, order ignored), the rest line by line.
//   No reworded line passes (1.9.7's R107 exemption for a section that names a ruling is gone). An added story keeps
//   1.9.7's exemptions (ruling R3): a `**Fixes batch check**` line, or a ruling it names that BATCHES.md at the approved
//   commit records (`- **R<n>`), or one whose item in BATCHES.md now carries a "quote" (12 to 300 characters, straight
//   or curly marks) found in an owner message later than the approved commit and the Ready answer (byQuote; the messages
//   of the Ready record's session, ownerLog, or the guard's own session log). A ruling a builder writes into BATCHES.md after Ready
//   with no owner quote does not count.
//   An edit that reaches the integration branch by merge, cherry-pick or rebase is not seen by the commit guard
//   (approvals-story-edit.mjs reads only `git commit`); the core gate catches it at the next code commit and at READY.
// THE REPORT (specLines): every change since the first Ready record, each with the Ready answer that approved it (the
//   next record's line), and those since the last record with `needs a new plan answer` or why it passes.
//
// Exports: UNREAD, lineSet, linesOf, section, without, cut, rulingsOf, namedIn, readyLines, readyCommit, specOf, tablesOf,
// specChanges, byQuote, ownerLog, readyBase, changeText, specPlan, specLines.
import { byHand, git, storiesAt, textsAt } from './approvals-mockups.mjs'
import { ownerMessages, SYSTEM as LOG_SYSTEM, wordsFit } from './approvals-transcript.mjs'
import { dropEvidence } from './plan-spec.mjs'

const PARTS = ['Done When', 'Files', 'Break-it list']
const TABLES = ['Contracts fixed by this plan', 'Limits shared across stories']
const TICK = /^(\s*- )\[(?:[xX ]|\u26a0\ufe0f? ?unverified[^\]]*)\] /
const READY_G = '^- \\*\\*Ready to implement\\*\\*: [0-9]{4}'
const MAX_ANSWERS = 50
export const UNREAD = 'the stories at the Ready answer cannot be read from git (git failed, no commit is older than the answer, or the commit clocks disagree), so a change to them cannot be told'

// ── the text helpers (from approvals-after-ready.mjs) ────────────────────────

export const lineSet = (lines) => {
  const out = new Map()
  for (const line of lines) out.set(line, (out.get(line) ?? 0) + 1)
  return out
}

export const linesOf = (text) => String(text).split('\n').map((l) => l.replace(/\r$/, '').trimEnd())

/**
 * The sections of `text` under the headings `head` matches, outside code fences: { count, lines }, `lines` the non-blank
 * lines of the first, up to the next heading `end` matches.
 */
export function section(text, head, end) {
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

/** The lines of `from` that `to` holds fewer times, each once per missing copy. */
export function without(from, to) {
  const left = lineSet(to)
  return from.filter((line) => {
    const n = left.get(line) ?? 0
    left.set(line, n - 1)
    return n <= 0
  })
}

export const cut = (line) => JSON.stringify(line.trim().slice(0, 60))

/** The ruling ids BATCHES.md records, each an item that starts `- **R<n>` (R107). */
export const rulingsOf = (text) => new Set([...String(text ?? '').matchAll(/^\s*- \*\*(R\d{1,4}[a-z]?)\b/gm)].map((m) => m[1]))
/** The rulings of `rulings` a text names. */
export const namedIn = (text, rulings) => [...new Set(String(text).match(/(?<![A-Za-z0-9])R\d{1,4}[a-z]?(?![A-Za-z0-9])/g) ?? [])].filter((r) => rulings.has(r))

/** The dated Ready lines of a README, each without its ` (session <uuid>)` ending (as uiTimeOf reads a record). */
export const readyLines = (text) => linesOf(text ?? '').filter((l) => /^- \*\*Ready to implement\*\*: [0-9]{4}/.test(l)).map((l) => l.replace(/ \(session [^)]*\)$/, ''))

/**
 * The first commit of `head`'s history whose README holds a Ready line that `head`'s README holds (kit 1.9.1): the
 * record of the answer being judged, never an older Ready record, so stories split or renamed before a new Ready
 * answer do not count as removed. An old line put back, the same text recorded twice, or a line whose session ending
 * changed, is found at its first commit. Null when `head` holds no Ready line, no commit is found, or git failed.
 */
export function readyCommit(top, head, folder) {
  const path = `docs/epics/${folder}/README.md`
  const r = git(top, ['log', '--reverse', '--format=%H', '-G', READY_G, head, '--', path])
  const commits = r.ok ? (r.out.match(/^[0-9a-f]{40,64}$/gm) ?? []) : []
  const texts = commits.length === 0 ? null : textsAt(top, [head, ...commits], path)
  if (texts === null) return null
  const want = new Set(readyLines(texts[0]))
  const at = texts.slice(1).findIndex((text) => readyLines(text).some((line) => want.has(line)))
  return at === -1 ? null : commits[at]
}

// ── THE SPEC ─────────────────────────────────────────────────────────────────

const unreported = (text) => String(text ?? '').replace(/^## Verification Report[ \t]*\r?$[\s\S]*?(?=^#{1,2} |(?![\s\S]))/gm, '')

/** The compared parts of a story (THE SPEC): Map(part -> { count (of headings), lines }), Files a sorted set. */
export function specOf(text) {
  const [body, out] = [unreported(text), new Map()]
  for (const part of PARTS) {
    const found = section(body, new RegExp(`^## ${part}$`), /^#{1,2} /)
    const lines = dropEvidence(found.lines).filter((l) => !/~~[^~]+~~/.test(l)).map((l) => l.replace(TICK, '$1[ ] ')) // F-H2: an evidence block, deeper lines too
    out.set(part, { count: found.count, lines: part === 'Files' ? [...new Set(lines.map((l) => l.trim()))].sort() : lines })
  }
  for (const part of ['Risk', 'Model']) out.set(part, { count: 1, lines: linesOf(body).filter((l) => l.startsWith(`**${part}**:`)) })
  return out
}

/** The table rows (lines that start `|`) of BATCHES.md's two plan tables: Map(heading -> { count, lines }). */
export function tablesOf(text) {
  return new Map(TABLES.map((part) => {
    const found = section(String(text ?? ''), new RegExp(`^## ${part}$`), /^#{1,2} /)
    return [part, { count: found.count, lines: found.lines.filter((l) => /^\s*\|/.test(l)) }]
  }))
}

/** The rulings of a BATCHES.md text whose item (its line and the lines under it) holds a "quote" `quoted` accepts. */
function quotedRulings(text, quoted) {
  const out = []
  let id = null
  for (const line of linesOf(text ?? '')) {
    const m = /^\s*- \*\*(R\d{1,4}[a-z]?)\b/.exec(line)
    if (m || line === '' || /^\s*(?:- |#)/.test(line)) id = m?.[1] ?? null
    for (const q of id === null ? [] : line.matchAll(/["\u201c]([^"\u201c\u201d]{12,300})["\u201d]/g)) if (quoted?.(q[1]) === true) out.push(id)
  }
  return out
}

/**
 * THE SPEC's rows: `was` the approved stories and `now` the present ones (Map id -> text), `rulings` those of BATCHES.md
 * at the approved commit, `spec` { batches: [BATCHES.md at the approved commit, now], quoted(quote) -> boolean }. Rows
 * { id ('BATCHES.md' for its tables), kind (added, removed, heading, changed), part?, change? (added or removed),
 * line?, why }: why is the reason an added story passes; every other row has why null.
 */
export function specChanges(was, now, rulings, spec) {
  const rows = []
  const ruled = new Set([...rulings, ...quotedRulings(spec.batches[1], spec.quoted)])
  for (const [id, text] of now) {
    if (was.has(id)) continue
    const named = namedIn(text, ruled)
    rows.push({ id, kind: 'added', why: /^\*\*Fixes batch check\*\*:/m.test(text) ? '**Fixes batch check**' : named.length > 0 ? `ruling ${named.join(', ')}` : null })
  }
  const compare = (id, a, b) => {
    for (const [part, old] of a) {
      const next = b.get(part)
      if (next.count > 1 || next.count !== old.count) rows.push({ id, kind: 'heading', part, why: null })
      else for (const [change, lines] of [['removed', without(old.lines, next.lines)], ['added', without(next.lines, old.lines)]]) rows.push(...lines.map((line) => ({ id, kind: 'changed', part, change, line, why: null })))
    }
  }
  for (const [id, text] of was) {
    if (now.has(id)) compare(id, specOf(text), specOf(now.get(id)))
    else rows.push({ id, kind: 'removed', why: null })
  }
  compare('BATCHES.md', tablesOf(spec.batches[0]), tablesOf(spec.batches[1]))
  return rows
}

/** A quote test: true when an owner message later than `since` (ms) holds the words (approvals-transcript.mjs wordsFit). */
export const byQuote = (messages, since) => (quote) => Number.isFinite(since) && messages.some((m) => m.time > since && wordsFit(quote, m))

/** The owner's messages of session `session`'s log, found as `approvals.mjs check` finds it by hand; [] when none. */
export function ownerLog(session, top, system = {}) {
  const found = byHand(system).find(session, top)
  const read = found.why ? null : ownerMessages(found.path, { ...LOG_SYSTEM, ...system })
  return read?.ok ? read.messages : []
}

/** The stories and BATCHES.md text of epic `folder` at `commit`: { stories, batches }, or null when git cannot say. */
function planAt(top, commit, folder) {
  const [stories, batches] = [storiesAt(top, commit, folder), textsAt(top, [commit], `docs/epics/${folder}/BATCHES.md`)]
  return stories === null || batches === null ? null : { stories, batches: batches[0] ?? '' }
}

/**
 * The approved plan at `commit` (THE SPEC): { commit (the Ready record's first commit, else `fallback`), recorded (not
 * the fallback), time (its committer time, ms), session (the record's, or null), stories, batches }; { none: true } when the README there holds
 * no Ready line and there is no `fallback`; null when git cannot say.
 */
export function readyBase(top, commit, folder, fallback = null) {
  const readme = textsAt(top, [commit], `docs/epics/${folder}/README.md`)
  if (readme === null) return null
  if (readyLines(readme[0]).length === 0 && fallback === null) return { none: true }
  const recorded = readyCommit(top, commit, folder)
  const base = recorded ?? fallback
  const time = base === null ? null : commitTime(top, base)
  const plan = time === null ? null : planAt(top, base, folder)
  if (plan === null) return null
  const session = /^- \*\*Ready to implement\*\*: [0-9]{4}.* \(session ([0-9a-f-]{36})\)$/m.exec(String(readme[0] ?? '').replace(/\r/g, ''))?.[1] ?? null
  return { commit: base, recorded: recorded !== null, time, session, ...plan }
}

/** One row of THE SPEC in words. */
export function changeText(row) {
  const who = row.id === 'BATCHES.md' ? 'BATCHES.md' : `story ${row.id}`
  if (row.kind === 'added' || row.kind === 'removed') return `${who} was ${row.kind} after Ready`
  if (row.kind === 'heading') return `${who}: the "## ${row.part}" heading is gone, added or doubled after Ready`
  const part = row.part === 'Risk' || row.part === 'Model' ? `its **${row.part}**: line` : `a line of "## ${row.part}"`
  return `${who}: ${part} was ${row.change} after Ready: ${cut(row.line)}`
}

/**
 * THE SPEC's refusal in the core gate, or null (approvals-after-ready.mjs afterReadyPlan under rules198). `ctx`:
 * mockupState's { found, top, stories, system? }; `ready` the Ready answer checkWords chose; `at` baselineOf's { head,
 * base } for its time. The stories now are the gate's own (the work tree); BATCHES.md is read from the same copy.
 */
export function specPlan({ found, top, stories, system }, ready, at) {
  const base = readyBase(top, at.head, found.folder, at.base)
  if (base === null || base.none) return UNREAD
  // an agent's new Ready line with the words of an older answer does not move the approved plan
  const chain = base.recorded ? answersOf(top, at.head, found.folder) : []
  const prior = chain === null ? null : chain.length < 2 ? 0 : commitTime(top, chain.at(-2).commit)
  if (prior === null) return UNREAD
  if (ready.message.time <= prior) return 'the Ready record changed after an earlier Ready record, but the owner answer its words are in is older than that record; ask the owner the Ready question again'
  const path = `docs/epics/${found.folder}/BATCHES.md`
  const batches = found.copy.read ? found.copy.read(path) ?? '' : textsAt(top, [at.head], path)?.[0] ?? ''
  const spec = { batches: [base.batches, batches], quoted: byQuote(ownerLog(ready.session, top, system), Math.max(base.time, ready.message.time)) }
  const bad = specChanges(base.stories, new Map(stories.map((s) => [s.id, s.text])), rulingsOf(base.batches), spec).find((row) => row.why === null)
  return bad ? `${changeText(bad)}; show the owner the plan page again (a new Ready answer counts once its record is committed with the change)` : null
}

/** A commit's committer time (ms), or null. */
function commitTime(top, commit) {
  const r = git(top, ['log', '-1', '--format=%ct', commit])
  return r.ok && /^\d+$/.test(r.out.trim()) ? Number(r.out.trim()) * 1000 : null
}

/**
 * The Ready records of epic `folder` up to the one `commit`'s README holds: [{ commit (the first that held the line),
 * line }], oldest first, the last that record (readyCommit); null when no commit holds it or git cannot say.
 */
function answersOf(top, commit, folder) {
  const path = `docs/epics/${folder}/README.md`
  const last = readyCommit(top, commit, folder)
  const r = last === null ? null : git(top, ['log', '--reverse', '--format=%H', '-G', READY_G, commit, '--', path])
  const commits = r?.ok ? (r.out.match(/^[0-9a-f]{40,64}$/gm) ?? []) : null
  const texts = commits === null ? null : textsAt(top, commits, path)
  if (texts === null) return null
  const [answers, seen] = [[], new Set()]
  for (const [i, c] of commits.entries()) {
    const fresh = readyLines(texts[i]).filter((line) => !seen.has(line))
    for (const line of fresh) seen.add(line)
    if (fresh.length > 0 && answers.length < MAX_ANSWERS) answers.push({ commit: c, line: fresh[0] })
    if (c === last) break
  }
  return answers.at(-1)?.commit === last ? answers : null
}

const plain = (text) => String(text).replace(/[^\x20-\x7e]/g, '?').replace(/[`|\\[\]<>]/g, '?')

/**
 * THE REPORT's lines of epic `folder` at `commit` (DW-6): [] when nothing changed, null when git cannot say or no
 * commit holds the Ready record. `system` finds the session log of the last Ready record (ownerLog).
 */
export function specLines(top, commit, folder, system) {
  const answers = answersOf(top, commit, folder)
  if (answers === null) return null
  const plans = answers.map((a) => planAt(top, a.commit, folder))
  const [base, now] = [readyBase(top, commit, folder), planAt(top, commit, folder)]
  if (plans.includes(null) || base === null || base.none || now === null) return null
  const out = []
  for (let k = 1; k < plans.length; k++) {
    const spec = { batches: [plans[k - 1].batches, plans[k].batches], quoted: () => false }
    for (const row of specChanges(plans[k - 1].stories, plans[k].stories, rulingsOf(plans[k - 1].batches), spec)) {
      out.push(`- ${plain(changeText(row))}: approved by the answer ${plain(answers[k].line.replace(/^- /, ''))}`)
    }
  }
  const spec = { batches: [base.batches, now.batches], quoted: byQuote(ownerLog(base.session, top, system), base.time) }
  for (const row of specChanges(base.stories, now.stories, rulingsOf(base.batches), spec)) {
    out.push(`- ${plain(changeText(row))}: ${row.why === null ? 'needs a new plan answer' : `passes (${plain(row.why)})`}`)
  }
  return out
}
