/**
 * process-kit-brief-gate.test.mjs — story 101.18: the brief is approved before the stories (kit 1.5.0).
 *
 * Each approved text (B1 to B6) is in its named file and section, and exactly once in all kit Markdown (DW-1); the
 * new section sits between "Research before the plan" and "1. Plan", B4 ends "UI and flow first" before the approval
 * gate, and B5 is the first item of the re-ask list (DW-2); the brief template has its approval line and headings
 * (DW-3); the blueprint lists the brief (DW-4); `sl-epic-new` writes the brief and stops before any story (DW-5).
 *
 * Story 107.5 (kit 1.8.1, the owner's ruling R1) changed what this file pins: the brief is written first and approved with
 * the plan, not before the stories. B1 to B6, the brief template (no `**Approved**:` line), the blueprint's table and
 * rule 1, and the `sl-epic-new` brief phase (no stop) hold the new words; the 1.5.0 words are gone.
 *
 * "Joined" text is joined as `process-kit-1-5-rules.test.mjs` joins it: each line trimmed, a leading blockquote `>`
 * dropped, the lines joined with single spaces, and every run of spaces made one space.
 *
 * Each check is a function of the texts it reads, so the same check runs on the kit and on a broken copy of it
 * (DW-6): it passes on the kit and fails on a copy with a text removed, moved to another section, or given twice.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const DOCS = join(KIT, 'core', 'docs')
const PLAN = join(DOCS, 'workflow', 'plan.md')
const BUILD = join(DOCS, 'workflow', 'build.md')
const RULES = join(DOCS, 'process', 'RULES.md')
const BLUEPRINT = join(DOCS, 'epics', 'EPIC-BLUEPRINT.md')
const BRIEF_TEMPLATE = join(DOCS, 'epics', '_brief-template.md')
const STORY_TEMPLATE = join(DOCS, 'epics', '_story-template.md')
const EPIC_NEW = join(KIT, 'skills', '.claude', 'skills', 'sl-epic-new', 'SKILL.md')

const read = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '')
const joined = (text) =>
  text
    .split('\n')
    .map((l) => l.trim().replace(/^>\s?/, ''))
    .join(' ')
    .replace(/ {2,}/g, ' ')
/** The lines after the first line matching `start`, up to the next line matching `end`; '' when no line matches. */
function section(text, start, end) {
  const all = text.split('\n')
  const from = all.findIndex((l) => start.test(l))
  if (from === -1) return ''
  const rest = all.slice(from + 1)
  const to = rest.findIndex((l) => end.test(l))
  return (to === -1 ? rest : rest.slice(0, to)).join('\n')
}
const count = (hay, needle) => hay.split(needle).length - 1
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}
/** Every Markdown file of the kit, as a map of path to text; `overrides` replaces a file's text (a broken copy). */
function corpus(overrides = {}) {
  const map = new Map(walk(KIT).filter((p) => p.endsWith('.md')).map((p) => [p, read(p)]))
  for (const [p, text] of Object.entries(overrides)) map.set(p, text)
  return map
}
const name = (p) => relative(REPO, p)
const headings = (text, prefix = '## ') => text.split('\n').filter((l) => l.startsWith(prefix))
const H2 = /^## /

// ── the approved texts, word for word (story 101.18, "The approved texts") ─────────────────────────────────────────

const B = {
  // Story 107.5 (ruling R1, kit 1.8.1): the brief has no approval of its own; it is approved with the plan. B1 to B6 are
  // the new words; the 1.5.0 words are gone from the kit.
  B1: 'Before any story file is drafted, the coordinator writes the epic\'s brief, `docs/epics/XX-epic-name/BRIEF.md`, from `docs/epics/_brief-template.md`. The summary comes first, two pages at most so it is read in full: the goal, the users, what is in and out of scope, the research conclusions (each citing its `_evidence/` file), the main choices with the alternative not taken, the risks, the open questions (each with the coordinator\'s recommendation) and the rough story list (titles only). When the work adds or changes a screen, the brief lists each new or changed screen and its states, and the mockups follow once the plan is approved: each screen in each state (empty, loading, error, success, no access) and the flow between them, drawn with the product\'s existing theme and components, kept under `_evidence/mockups/` and linked from the brief. When no user sees the work, a short spec takes the mockups\' place: what goes in, what comes out, what it refuses, and the contracts other code relies on. The brief has no approval of its own and is not shown alone: the owner sees it with the stories and the batch plan, as the one plan answer (§ 1, "Approvals").',
  B2: 'The coordinator then drafts the stories and the batch plan from the brief, before the owner is asked anything; each story names the brief items it covers, and the stories carry the detailed behaviour. The plan answer (§ 1, "The approval gate") covers the brief, the stories and the batch plan together. A change after that answer that drops or shrinks what the brief promised comes back to the owner before any story changes; any other change is the coordinator\'s recorded ruling.',
  B3: 'A bug needs no brief: it is a bug-fix story or a fix-lane fix, which states what is wrong, how to reproduce it and what should happen, and starts with a test that fails. A bug fix that changes a screen shows the planned screen before it is built. A bug-fix story\'s one answer, on its plan, is recorded as `Plan approved` (`docs/workflow/bug-path.md`).',
  B4: 'In an epic, the mockups are the second ask, after the plan answer and before "Ready to implement?" (§ 1, "Approvals").',
  // B2 and B5 changed by the owner's rule of 2026-12-08 (PR review B M2): after the answer, only a change that drops or
  // shrinks a promise goes back to the owner; B5 is now an item of the stop-and-ask list.
  B5: 'a change that drops or shrinks what the approved brief promised (a Done When removed or weakened).',
  B6: '**Brief first**: the epic\'s brief is written before its story files, and the owner approves it with the plan, not before it (`docs/WORKFLOW.md`, "The brief"), except where that section exempts the work.',
}

const BRIEF_HEADING = /^## The brief \(written first, approved with the plan\)$/
const UI_FIRST = /^\*\*UI and flow first\.\*\*/
const GATE = /^\*\*The approval gate\.\*\*/
/** "UI and flow first" ends where the batch-plan paragraph starts. */
const AFTER_UI = /^The batch plan, `BATCHES\.md`/
/** Where each text must stand: its file and the lines from `start` to `end`. */
const PLACED = [
  { id: 'B1', file: PLAN, start: BRIEF_HEADING, end: H2 },
  { id: 'B2', file: PLAN, start: BRIEF_HEADING, end: H2 },
  { id: 'B3', file: PLAN, start: BRIEF_HEADING, end: H2 },
  { id: 'B4', file: PLAN, start: UI_FIRST, end: AFTER_UI },
  { id: 'B5', file: PLAN, start: GATE, end: H2 },
  { id: 'B6', file: RULES, start: /^## Story-first gate$/, end: H2 },
]

// ── the checks, each a function of the texts it reads ──────────────────────────────────────────────────────────────

/** DW-1: each text in its file and section, once there, and once in all kit Markdown. */
function placedProblems(texts) {
  const problems = []
  const all = [...texts.values()].map(joined)
  for (const { id, file, start, end } of PLACED) {
    const text = B[id]
    const total = all.reduce((n, t) => n + count(t, text), 0)
    if (total !== 1) problems.push(`${id}: found ${total} times in the kit's Markdown, expected once`)
    const where = joined(section(texts.get(file) || '', start, end))
    if (count(where, text) !== 1) problems.push(`${id}: not once in ${name(file)}, from ${start} to ${end}`)
  }
  return problems
}

/** DW-2: the section's place, B4 at the end of "UI and flow first", B5 in the stop-and-ask list, B6 before item 2. */
function orderProblems(workflow, rules) {
  const problems = []
  const h2 = headings(workflow)
  const at = h2.findIndex((h) => BRIEF_HEADING.test(h))
  if (at === -1 || h2.filter((h) => BRIEF_HEADING.test(h)).length !== 1) problems.push('WORKFLOW.md: "## The brief" is not there exactly once')
  else if (h2[at - 1] !== '## Research before the plan' || !/^## 1\. Plan/.test(h2[at + 1] || '')) problems.push('WORKFLOW.md: "## The brief" is not between "## Research before the plan" and "## 1. Plan"')
  const ui = joined(section(workflow, UI_FIRST, AFTER_UI))
  if (!ui.trimEnd().endsWith(B.B4)) problems.push('WORKFLOW.md: B4 is not the last sentence of "UI and flow first"')
  const plan = joined(section(workflow, /^## 1\. Plan/, H2))
  const b4 = plan.indexOf(B.B4)
  if (b4 === -1 || !(plan.indexOf('**The approval gate.**') > b4)) problems.push('WORKFLOW.md § 1: B4 is not before the approval gate')
  const gate = section(workflow, GATE, H2).split('\n')
  const stop = gate.indexOf('- Stop and ask only for something urgent or critical:')
  const rule = gate.indexOf('- Rule and record instead of asking:')
  const b5 = gate.indexOf(`  - ${B.B5}`)
  if (stop === -1 || rule === -1 || !(stop < b5 && b5 < rule)) problems.push('WORKFLOW.md: B5 is not an item of the stop-and-ask list, before "Rule and record instead of asking:"')
  const story = joined(section(rules, /^## Story-first gate$/, H2))
  const b6 = story.indexOf(B.B6)
  if (b6 === -1 || !(story.indexOf('**Show the epic plan and wait**') > b6)) problems.push('RULES.md: B6 is not before "Show the epic plan and wait"')
  return problems
}

/** DW-3 (changed by story 107.5, R1): the brief template has no approval line of its own; its headings and the Mockups/Spec rule stay. */
const SUMMARY_PARTS = ['### Goal', '### Users', '### In scope', '### Out of scope', '### Research conclusions', '### Main choices', '### Risks', '### Open questions', '### Rough story list']
function templateProblems(template) {
  const problems = []
  if (!template) return ['_brief-template.md: missing']
  const lines = template.split('\n')
  if (lines.some((l) => l.startsWith('**Approved**:'))) problems.push('_brief-template.md: has an `**Approved**:` line of its own')
  if (/no story file is written before then/.test(joined(template))) problems.push('_brief-template.md: still says no story file is written before the approval')
  if (!joined(template).includes('The brief has no approval line of its own')) problems.push('_brief-template.md: does not say the brief has no approval line of its own')
  const h2 = headings(template)
  if (JSON.stringify(h2) !== JSON.stringify(['## Summary', '## Mockups', '## Spec'])) problems.push(`_brief-template.md: the sections are ${h2.join(', ')}`)
  const summary = section(template, /^## Summary$/, H2)
  const h3 = headings(summary, '### ')
  if (JSON.stringify(h3) !== JSON.stringify(SUMMARY_PARTS)) problems.push(`_brief-template.md: the summary's parts are ${h3.join(', ')}`)
  if (!joined(summary).includes('two pages at most')) problems.push('_brief-template.md: the summary does not say "two pages at most"')
  const mockups = joined(section(template, /^## Mockups$/, H2)).toLowerCase()
  for (const part of ['_evidence/mockups/', 'each state', 'the flow', 'theme']) if (!mockups.includes(part)) problems.push(`_brief-template.md "## Mockups": no "${part}"`)
  const spec = joined(section(template, /^## Spec$/, H2))
  for (const part of ['What goes in', 'What comes out', 'What it refuses', 'contracts']) if (!spec.includes(part)) problems.push(`_brief-template.md "## Spec": no "${part}"`)
  const all = joined(template)
  if (!all.includes('Work with screens fills `## Mockups`') || !all.includes('work no user sees fills `## Spec`')) problems.push('_brief-template.md: does not say which work fills Mockups and which fills Spec')
  return problems
}

/** DW-4 (changed by story 107.5): the blueprint lists BRIEF.md in the folder tree and the who-does-what table; rule 1 writes the brief and the stories before the owner is asked. */
function blueprintProblems(blueprint) {
  const problems = []
  if (!/^├── BRIEF\.md /m.test(section(blueprint, /^## Folder structure$/, H2))) problems.push('EPIC-BLUEPRINT.md: the folder structure does not list BRIEF.md')
  const rows = blueprint.split('\n').filter((l) => l.startsWith('| Write the brief (`BRIEF.md`) |'))
  if (rows.length !== 1 || !rows[0].includes("AI writes it first; the owner's plan answer approves it with the stories and the batch plan")) problems.push('EPIC-BLUEPRINT.md: the "Who does what" table has no brief row with "AI writes it first; the owner\'s plan answer approves it"')
  const rule1 = joined(section(blueprint, /^## Rules$/, H2)).split(' 2. ')[0]
  if (!rule1.includes('`BRIEF.md`') || !rule1.includes('before the owner is asked anything')) problems.push('EPIC-BLUEPRINT.md: rule 1 does not say the brief and the stories are written before the owner is asked')
  if (/second answer|approved before any story file/.test(joined(blueprint))) problems.push('EPIC-BLUEPRINT.md: still holds the 1.5.0 two-answer words')
  return problems
}

/** DW-5 (changed by story 107.5, R1): sl-epic-new writes the brief after the research with no stop, then scaffolds the stories. */
const BRIEF_PHASE = '## Phase 2.2: The brief (written first, shown with the plan)'
const STORY_PHASE = '## Phase 2.3: Scaffold the stories'
const SELF_CHECK = '- [ ] BRIEF.md is written from the template and has no approval line of its own'
function skillProblems(skill) {
  const problems = []
  const h2 = headings(skill)
  const research = skill.indexOf('### _evidence/')
  const brief = h2.indexOf(BRIEF_PHASE)
  const stories = h2.indexOf(STORY_PHASE)
  if (brief === -1 || stories === -1 || stories !== brief + 1) problems.push(`sl-epic-new: "${BRIEF_PHASE}" is not directly followed by "${STORY_PHASE}"`)
  if (h2[brief - 1] !== '## Phase 2: Scaffold the epic folder') problems.push('sl-epic-new: the brief phase does not follow the research (Phase 2)')
  if (!(research !== -1 && research < skill.indexOf(BRIEF_PHASE))) problems.push('sl-epic-new: the research does not come before the brief')
  const copy = skill.indexOf('cp "$ROOT/docs/epics/_story-template.md"')
  if (copy === -1 || copy < skill.indexOf(STORY_PHASE)) problems.push('sl-epic-new: a story is scaffolded before the brief phase')
  const body = joined(section(skill, /^## Phase 2\.2: /, /^## Phase/))
  for (const part of ['`docs/epics/_brief-template.md`', 'no approval of its own and no stop here', 'do not ask the owner about it now', '"The brief"']) if (!body.includes(part)) problems.push(`sl-epic-new brief phase: no "${part}"`)
  if (body.includes('**Approved**')) problems.push('sl-epic-new brief phase: still holds an `**Approved**:` line')
  if (skill.includes('HARD STOP before any story')) problems.push('sl-epic-new: the brief phase is still a hard stop before any story')
  const self = section(skill, /^## Self-check before finishing$/, H2).split('\n')
  if (!self.includes(SELF_CHECK)) problems.push('sl-epic-new: the self-check list has no brief item')
  return problems
}

// ── broken copies (DW-6) ─────────────────────────────────────────────────────────────────────────────────────────

/** The text as it stands in the file, whatever its line breaks and indentation. */
const rawPattern = (text) => new RegExp(text.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+'))
function rawOf(file, text) {
  const m = rawPattern(text).exec(read(file))
  if (!m) throw new Error(`${text.slice(0, 40)} not in ${name(file)}`)
  return m[0]
}
const removed = (file, text) => read(file).replace(rawOf(file, text), '')
const twice = (file, text) => read(file).replace(rawOf(file, text), (m) => `${m}\n\n${m}`)
const moved = (file, text) => `${removed(file, text)}\n## Somewhere else\n\n${rawOf(file, text)}\n`

// ── the tests ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('each approved text is in its file and section, once in all kit Markdown (DW-1)', () => {
  const problems = placedProblems(corpus())
  for (const id of Object.keys(B)) {
    it(`${id} is in place, once`, () => {
      const mine = problems.filter((p) => p.startsWith(`${id}:`))
      expect(mine, mine.join('\n')).toEqual([])
    })
  }
})

describe('the brief section, B4, B5 and B6 stand where the story puts them (DW-2)', () => {
  it('"## The brief" is between "Research before the plan" and "1. Plan"; B4 ends "UI and flow first"; B5 is in the stop-and-ask list', () => {
    const problems = orderProblems(read(PLAN), read(RULES))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with the section after "## 1. Plan", B5 moved to the rule-and-record list, or B6 after item 2', () => {
    const w = `${read(PLAN)}\n${read(BUILD)}`
    const body = section(w, BRIEF_HEADING, H2)
    const heading = '## The brief (written first, approved with the plan)'
    const without = w.replace(`${heading}\n${body}\n`, '')
    expect(without).not.toBe(w)
    expect(orderProblems(without.replace('## 2. Run a batch\n', `${heading}\n${body}\n## 2. Run a batch\n`), read(RULES))).not.toEqual([])
    const b5 = `  - ${B.B5}\n`
    const second = w.replace(b5, '').replace('  - a story added to carry out an approved ruling;\n', `  - a story added to carry out an approved ruling;\n${b5}`)
    expect(second).not.toBe(w)
    expect(orderProblems(second, read(RULES))).not.toEqual([])
    const r = read(RULES)
    const raw = rawOf(RULES, B.B6)
    const late = r.replace(raw, '').replace('4. **Only then implement**', `${raw}\n4. **Only then implement**`)
    expect(late).not.toBe(r)
    expect(orderProblems(w, late)).not.toEqual([])
  })
})

describe('the brief template (DW-3)', () => {
  it('has no `**Approved**:` line, the summary\'s parts, `## Mockups` and `## Spec`', () => {
    const problems = templateProblems(read(BRIEF_TEMPLATE))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with an `**Approved**:` line put back, without a summary part, or with the sections out of order', () => {
    const t = read(BRIEF_TEMPLATE)
    expect(templateProblems(t.replace('## Summary', '**Approved**: 2026-01-01, the owner: "yes"\n\n## Summary'))).not.toEqual([])
    expect(templateProblems(t.replace('### Risks\n', ''))).not.toEqual([])
    const spec = `## Spec\n${section(t, /^## Spec$/, H2)}`
    expect(templateProblems(t.replace(spec, '').replace('## Mockups\n', `${spec}\n## Mockups\n`))).not.toEqual([])
  })

  it('the story template is unchanged by this story: it has no brief section', () => {
    expect(headings(read(STORY_TEMPLATE)).some((h) => /brief/i.test(h))).toBe(false)
  })
})

describe('the blueprint (DW-4)', () => {
  it('lists BRIEF.md in the folder tree and the "Who does what" table, and rule 1 puts the brief first', () => {
    const problems = blueprintProblems(read(BLUEPRINT))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without BRIEF.md in the folder tree', () => {
    expect(blueprintProblems(read(BLUEPRINT).replace(/^├── BRIEF\.md .*\n/m, ''))).not.toEqual([])
  })
})

describe('sl-epic-new writes the brief and stops before any story (DW-5)', () => {
  it('has the brief phase after the research and before the stories, with its question and self-check item', () => {
    const problems = skillProblems(read(EPIC_NEW))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without the self-check item or with the stories scaffolded before the brief', () => {
    const s = read(EPIC_NEW)
    expect(skillProblems(s.replace(`${SELF_CHECK}\n`, ''))).not.toEqual([])
    const stories = `${STORY_PHASE}\n${section(s, /^## Phase 2\.3: /, /^## Phase/)}`
    expect(skillProblems(s.replace(stories, '').replace(`${BRIEF_PHASE}\n`, `${stories}${BRIEF_PHASE}\n`))).not.toEqual([])
  })
})

describe('each placement check fails on a broken copy (DW-6)', () => {
  const ids = Object.keys(B)
  const fileOf = (id) => PLACED.find((p) => p.id === id).file

  it('a text removed', () => {
    for (const id of ids) {
      const broken = removed(fileOf(id), B[id])
      expect(placedProblems(corpus({ [fileOf(id)]: broken })).some((p) => p.startsWith(`${id}:`)), id).toBe(true)
    }
  })

  it('a text moved to another section', () => {
    for (const id of ids) {
      const broken = moved(fileOf(id), B[id])
      expect(placedProblems(corpus({ [fileOf(id)]: broken })).some((p) => p.startsWith(`${id}:`)), id).toBe(true)
    }
  })

  it('a text given twice', () => {
    for (const id of ids) {
      const broken = twice(fileOf(id), B[id])
      expect(placedProblems(corpus({ [fileOf(id)]: broken })).some((p) => p.startsWith(`${id}:`)), id).toBe(true)
    }
  })

  it('a text given once more in another kit file', () => {
    const broken = `${read(BLUEPRINT)}\n${B.B6}\n`
    expect(placedProblems(corpus({ [BLUEPRINT]: broken })).some((p) => p.startsWith('B6:'))).toBe(true)
  })

  it('a text one character off', () => {
    const broken = read(PLAN).replace(rawOf(PLAN, B.B3), (m) => m.replace(/\.$/, ''))
    expect(placedProblems(corpus({ [PLAN]: broken })).some((p) => p.startsWith('B3:'))).toBe(true)
  })
})
