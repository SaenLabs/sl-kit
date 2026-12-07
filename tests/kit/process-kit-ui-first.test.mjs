/**
 * process-kit-ui-first.test.mjs — story 99.21: UI and flow first (kit 1.3.0).
 *
 * The owner's words of 2026-12-02 are in WORKFLOW.md § 1, once (DW-1); the story template has a `## Screens and flow`
 * section and the epic blueprint asks for the same at the epic level (DW-2); the bug path points a fix that changes a
 * screen to the rule, after the fix lane's paragraph, which keeps its approved words (DW-3).
 *
 * "Joined" text is joined as `process-kit-1-3-rules.test.mjs` joins it (each line trimmed, a leading blockquote `>`
 * dropped, the lines joined with single spaces), and then every run of spaces is one space: the rule spans a
 * paragraph, a list and a paragraph, and the blank lines between them never decide a match.
 *
 * Each check is a function of the file's text, so the same check runs on the kit file and on a broken copy of it
 * (DW-4): it passes on the kit and fails on the copy.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const CORE = join(KIT, 'core')
const PLAN = join(CORE, 'docs', 'workflow', 'plan.md')
const BUG_PATH = join(CORE, 'docs', 'workflow', 'bug-path.md')
const STORY_TEMPLATE = join(CORE, 'docs', 'epics', '_story-template.md')
const BLUEPRINT = join(CORE, 'docs', 'epics', 'EPIC-BLUEPRINT.md')

const read = (path) => readFileSync(path, 'utf8')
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
/** Every Markdown file of the kit: the rule text, the templates and the skills. */
const kitTexts = () => walk(KIT).filter((p) => p.endsWith('.md'))

// ── the owner's words (story 99.21, "Words for the owner to approve"), joined ─────────────────────────────────────

const UI_FIRST =
  '**UI and flow first.** When an epic, story or fix adds or changes anything a user sees (a screen, a page, a form, a message, a flow), the plan shows it before any backend, API, data or middle-layer code is written: - a mockup or storyboard of each screen and each state (empty, loading, error, success, no access); - the flow between them, with the user\'s main paths; - the main UI/UX choices and anything left open. The owner approves it, and the story records the approved version (a link or file). Only then does building start. An existing design system is used as it is. Work that changes nothing a user sees says "No UI" in the story. A fix-lane fix that changes a screen shows the planned change before it is built, and before/after in the PR.'
/** How the template and the blueprint cite the rule. */
const CITE = '`docs/WORKFLOW.md` § 1, "UI and flow first"'
/** The bug path's pointer, the paragraph after the fix lane's (the coordinator's ruling U3: where a lane fix shows it). */
const POINTER =
  'A fix that changes a screen also follows "UI and flow first" (§ 1). Where `optIn.fixLane` is on, a fix-lane fix that changes a screen shows the planned change in its fix note, before any code (a mockup or a screenshot of the planned change), and before/after in the PR; it needs no separate approval, as the lane says.'
const LANE_START = '**The fix lane (opt-in).**'
const APPROVAL_GATE = '**The approval gate.**'

// ── the checks, each a function of the text it reads ──────────────────────────────────────────────────────────────

/** DW-1: the words once in WORKFLOW.md, in § 1, before the approval gate; nowhere else in the kit. */
function ruleProblems(workflow, others) {
  const problems = []
  const all = joined(workflow)
  if (count(all, UI_FIRST) !== 1) problems.push(`WORKFLOW.md: the words found ${count(all, UI_FIRST)} times, expected once`)
  const plan = joined(section(workflow, /^## 1\. Plan/, /^## /))
  if (count(plan, UI_FIRST) !== 1) problems.push('WORKFLOW.md § 1: the words are not in "1. Plan"')
  else if (!(plan.indexOf(APPROVAL_GATE) > plan.indexOf(UI_FIRST))) problems.push('WORKFLOW.md § 1: the words do not come before the approval gate')
  for (const [name, text] of others) if (joined(text).includes(UI_FIRST)) problems.push(`${name}: holds the words too`)
  return problems
}

/** DW-2: the story template's `## Screens and flow` section. */
function templateProblems(template) {
  const problems = []
  const headings = template.split('\n').filter((l) => l === '## Screens and flow')
  if (headings.length !== 1) return [`_story-template.md: ${headings.length} "## Screens and flow" headings, expected one`]
  const body = joined(section(template, /^## Screens and flow$/, /^## /))
  for (const part of [
    CITE,
    'approved mockup or storyboard',
    'a link or a file',
    'empty, loading, error, success, no access',
    'the flow between them',
    'the main UI/UX choices and anything left open',
    'write the line `No UI`',
  ]) {
    if (!body.includes(part)) problems.push(`_story-template.md "## Screens and flow": no "${part}"`)
  }
  // it comes before the Done When, which the build is checked against
  const lines = template.split('\n')
  if (!(lines.indexOf('## Done When') > lines.indexOf('## Screens and flow'))) problems.push('_story-template.md: "## Screens and flow" is not before "## Done When"')
  return problems
}

/** DW-2: the blueprint asks for the same at the epic level, citing the rule, and names the template's section. */
function blueprintProblems(blueprint) {
  const problems = []
  // the README shape is a fenced block with headings of its own: it runs up to the STATUS.md shape
  const readme = section(blueprint, /^## README\.md/, /^## STATUS\.md/)
  const screens = joined(section(readme, /^## Screens and flow$/, /^## /))
  if (!readme.split('\n').includes('## Screens and flow')) problems.push('EPIC-BLUEPRINT.md: the README shape has no "## Screens and flow"')
  for (const part of [CITE, 'mockup or storyboard', 'empty, loading, error, success, no access', 'the flow', 'UI/UX choices', '`No UI`']) {
    if (!screens.includes(part)) problems.push(`EPIC-BLUEPRINT.md README "## Screens and flow": no "${part}"`)
  }
  const row = blueprint.split('\n').filter((l) => l.startsWith('| `## Screens and flow` |'))
  if (row.length !== 1) problems.push(`EPIC-BLUEPRINT.md: ${row.length} story-section rows for "## Screens and flow", expected one`)
  else if (!joined(row[0]).includes(CITE)) problems.push('EPIC-BLUEPRINT.md: the "## Screens and flow" row does not cite the rule')
  return problems
}

/** DW-3: in the bug path, the paragraph after the fix lane's is the pointer; the lane's paragraph does not hold it. */
function pointerProblems(workflow) {
  const paragraphs = section(workflow, /^## The bug path$/, /^## /)
    .split(/\n\s*\n/)
    .map((p) => joined(p).trim())
    .filter((p) => p !== '')
  const lane = paragraphs.findIndex((p) => p.startsWith(LANE_START))
  if (lane === -1) return ['WORKFLOW.md "The bug path": no fix-lane paragraph']
  const problems = []
  if (paragraphs[lane].includes('UI and flow first')) problems.push('WORKFLOW.md: the fix lane\'s paragraph was changed to hold the pointer')
  if (paragraphs[lane + 1] !== POINTER) problems.push(`WORKFLOW.md "The bug path": the paragraph after the fix lane's is not the pointer: ${paragraphs[lane + 1]}`)
  if (count(joined(workflow), POINTER) !== 1) problems.push('WORKFLOW.md: the pointer is not there exactly once')
  // the pointer cites the rule in § 1, where the rule is
  if (!joined(section(workflow, /^## 1\. Plan/, /^## /)).includes('**UI and flow first.**')) problems.push('WORKFLOW.md § 1: no "UI and flow first" for the pointer to cite')
  return problems
}

const others = () => kitTexts().filter((p) => p !== PLAN).map((p) => [relative(REPO, p), read(p)])

// ── the tests ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('UI and flow first: the owner\'s words are in WORKFLOW.md § 1, once (DW-1)', () => {
  it('the kit holds the words once, in "1. Plan", before the approval gate', () => {
    const problems = ruleProblems(read(PLAN), others())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with one word changed', () => {
    const broken = read(PLAN).replace('The owner approves it,', 'The owner sees it,')
    expect(broken).not.toBe(read(PLAN))
    expect(ruleProblems(broken, [])).not.toEqual([])
  })
})

describe('the story template and the blueprint ask for the screens and the flow (DW-2)', () => {
  it('the story template has a "## Screens and flow" section that cites the rule', () => {
    const problems = templateProblems(read(STORY_TEMPLATE))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('the blueprint asks for the same at the epic level, citing the rule', () => {
    const problems = blueprintProblems(read(BLUEPRINT))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a template copy without the section, and on a blueprint copy without the citation', () => {
    const template = read(STORY_TEMPLATE).replace('## Screens and flow\n', '')
    expect(template).not.toBe(read(STORY_TEMPLATE))
    expect(templateProblems(template)).not.toEqual([])
    const blueprint = read(BLUEPRINT).split(CITE).join('`docs/WORKFLOW.md` § 1')
    expect(blueprint).not.toBe(read(BLUEPRINT))
    expect(blueprintProblems(blueprint)).not.toEqual([])
  })
})

describe('the bug path points a fix that changes a screen to the rule (DW-3)', () => {
  it('the paragraph after the fix lane\'s is the pointer, and the lane\'s paragraph does not hold it', () => {
    const problems = pointerProblems(`${read(PLAN)}\n${read(BUG_PATH)}`)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without the pointer', () => {
    const broken = `${read(PLAN)}\n${read(BUG_PATH)}`.replace('also follows "UI and flow first" (§ 1).', 'also follows the plan.')
    expect(broken).not.toBe(`${read(PLAN)}\n${read(BUG_PATH)}`)
    expect(pointerProblems(broken)).not.toEqual([])
  })
})
