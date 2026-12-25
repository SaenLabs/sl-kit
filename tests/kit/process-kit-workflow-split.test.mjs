/**
 * process-kit-workflow-split.test.mjs — `docs/WORKFLOW.md` as a short core and five stage files (story 102.10).
 *
 * The core holds what every session reads; each stage's sections moved into one file under `docs/workflow/`. The key
 * rule lines (the asks, the check order, the exact lines a gate prints) stand once each, in their file (DW-3, kit 1.8.1:
 * key lines only, not every sentence word for word); the normalizer loses no character (DW-4); the headings stand
 * once, at their level (DW-5); the index text is exactly I1 to I10 (DW-6); every citation of `docs/WORKFLOW.md` in the
 * kit, README.md and docs/reference.md still leads to its text (DW-7); and the files keep to their size budgets (DW-1, DW-2).
 *
 * Each check is a function of the texts it reads, so it runs on the kit and on a broken copy of it.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const REPO = fileURLToPath(new URL('../../', import.meta.url))
const KIT = join(REPO, 'kit')
const DOCS = join(KIT, 'core', 'docs')
const WORKFLOW = join(DOCS, 'WORKFLOW.md')
const STAGE_DIR = join(DOCS, 'workflow')
const STAGES = ['settings.md', 'plan.md', 'build.md', 'finish-and-release.md', 'bug-path.md']
/** 1.8.3 (story 109.7): the pair's page, a file of `docs/workflow/` that is no stage file and has no index text; 1.9.2 (113.9): the driver's. */
const EXTRA_PAGES = new Set(['sessions.md', 'drive.md', 'settings-release.md', 'two-machines.md'])
const README = join(REPO, 'README.md')
const REFERENCE_DOC = join(REPO, 'docs', 'reference.md')
/** The story's start commit: the WORKFLOW.md the stage files were cut from. */
const BASE = 'a72f438'

const OPEN = '<!-- workflow:index -->'
const CLOSE = '<!-- /workflow:index -->'
const read = (path) => readFileSync(path, 'utf8')
const squash = (text) => text.split(/\s+/).join(' ').trim()
const lineCount = (text) => text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
const bytes = (text) => Buffer.byteLength(text, 'utf8')

// ── the normalizer ──────────────────────────────────────────────────────────────────────────────────────────────────

const FENCE = /^(```|~~~)/
/**
 * A paragraph's sentences: split after . ! or ? (and any closing marks) where the next word starts a sentence; a list
 * number such as `3.` stays with the sentence after it.
 */
function splitSentences(paragraph) {
  const out = []
  for (const piece of squash(paragraph).split(/(?<=[.!?]["')*`\]]*)\s+(?=[A-Z"(`*[])/)) {
    if (out.length && /^\d+\.$/.test(out[out.length - 1])) out[out.length - 1] += ` ${piece}`
    else out.push(piece)
  }
  return out
}
/**
 * A Markdown text as units: each heading, table row, fenced code line and HTML comment line is a unit; a paragraph
 * or a list item (a line starting `- `, `* `, `+ ` or `N. ` starts a new one) is split into its sentences. Spaces are
 * collapsed to one; no other character changes.
 */
export function units(text) {
  const out = []
  let para = []
  let fence = false
  const flush = () => {
    if (para.length) out.push(...splitSentences(para.join(' ')))
    para = []
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (fence || FENCE.test(line)) {
      flush()
      out.push(squash(line))
      if (FENCE.test(line)) fence = !fence
    } else if (line === '') flush()
    else if (/^#{1,6} /.test(line) || line.startsWith('|') || line.startsWith('<!--')) {
      flush()
      out.push(squash(line))
    } else {
      if (/^([-*+]|\d+\.) /.test(line)) flush()
      para.push(line)
    }
  }
  flush()
  return out.filter((u) => u !== '')
}
const sorted = (list) => [...list].sort()

// ── the index text ──────────────────────────────────────────────────────────────────────────────────────────────────

/** The index blocks of a text (each with its markers), the text without them, and any marker problem. */
function indexOf(text) {
  const problems = []
  const blocks = []
  const outside = []
  let open = null
  for (const line of text.split('\n')) {
    const marker = line.trim()
    if (marker === OPEN) {
      if (open) problems.push('an index marker opened inside another')
      open = [line]
    } else if (marker === CLOSE) {
      if (!open) problems.push('an index marker closed that was never opened')
      else blocks.push([...open, line].join('\n'))
      open = null
      outside.push('')
    } else if (open) open.push(line)
    else outside.push(line)
  }
  if (open) problems.push('an index marker opened and never closed')
  else if (/<!--\s*\/?workflow:index/.test(outside.join('\n'))) problems.push('a marker not on a line of its own')
  return { problems, blocks, outside: outside.join('\n') }
}
const inner = (block) => squash(block.split('\n').slice(1, -1).join('\n'))

// The approved words (story 102.10, "Words for the owner to approve"), each block whitespace-collapsed.
const I1 = squash(`## Read this first This file is the core: every session reads it whole. Each stage has its own file under
\`docs/workflow/\`, read when that stage starts: | When this starts | Read | |---|---|
| Research, the brief, the plan and the owner's approvals (at most three asks) | \`docs/workflow/plan.md\` |
| A batch: prepare, the workers, the merge, the batch gate, clean-up | \`docs/workflow/build.md\` |
| The final gate, the retro, the PR, the report and the release | \`docs/workflow/finish-and-release.md\` |
| A bug, or a fix in the fix lane | \`docs/workflow/bug-path.md\` |
| A step that names a key of \`.saen/process.json\` | \`docs/workflow/settings.md\` |
A citation such as \`docs/WORKFLOW.md\` § 2 step 4 still holds: the heading of that section below names the file that
holds it, under the same heading. The keys and what each holds are in \`docs/workflow/settings.md\`.`)
const I2 = '## Research before the plan In `docs/workflow/plan.md`, under the same heading.'
const I3 = '## The brief (written first, approved with the plan) In `docs/workflow/plan.md`, under the same heading.'
const I4 = squash(`## 1. Plan (coordinator, then the owner's answers) In \`docs/workflow/plan.md\`, under the same heading:
"UI and flow first", the batch rules 1 to 8, "The approval gate" and "Approvals".`)
const I5 = squash(`## 2. Run a batch In \`docs/workflow/build.md\`, under the same headings: Prepare (step 1), Frozen acceptance
tests (before step 2), Start the workers (step 2), Worker rules (step 3), Merge (step 4), Batch gate (step 5), Clean up
(step 6), One machine, several sessions (step 7), While a check runs (step 8).`)
const I6 = '## 3. Finish an epic In `docs/workflow/finish-and-release.md`, under the same headings: Final gate, The retro, The PR, The report.'
const I7 = '## 4. Release In `docs/workflow/finish-and-release.md`, under the same heading, with The release report.'
const I8 = '## The bug path In `docs/workflow/bug-path.md`, under the same heading, with the fix lane.'
const I9 = squash(`# Workflow: settings Part of \`docs/WORKFLOW.md\`, which every session reads first: the keys of
\`.saen/process.json\` its steps name, and what each holds.`)
const I10 = (title, when) =>
  `# Workflow: ${title} Part of \`docs/WORKFLOW.md\`, which every session reads first; read this file when ${when} starts. The headings and step numbers are the ones \`docs/WORKFLOW.md\` cites.`
/** Each file's index blocks, in order. */
const INDEX = {
  'WORKFLOW.md': [I1, [I2, I3, I4, I5, I6, I7, I8].join(' ')],
  'settings.md': [I9],
  'plan.md': [I10('plan', 'research, the brief or the plan')],
  'build.md': [I10('build', 'a batch')],
  'finish-and-release.md': [I10('finish and release', 'the final gate')],
  'bug-path.md': [I10('the bug path', 'a bug or a fix-lane fix')],
}
const MAX_INDEX_BYTES = 4096

/** The six files as a map of short name to text; `overrides` replaces a file's text (a broken copy). */
function files(overrides = {}) {
  const map = new Map([['WORKFLOW.md', read(WORKFLOW)], ...STAGES.map((f) => [f, read(join(STAGE_DIR, f))])])
  for (const [f, text] of Object.entries(overrides)) map.set(f, text)
  return map
}

/** DW-6: the index text is exactly I1 to I10, each in its place; markers balanced, not nested; 4,096 bytes at most. */
function indexProblems(texts) {
  const problems = []
  let total = 0
  for (const [f, text] of texts) {
    const { problems: marks, blocks } = indexOf(text)
    for (const m of marks) problems.push(`${f}: ${m}`)
    total += blocks.reduce((n, b) => n + bytes(b), 0)
    const want = INDEX[f] || []
    const got = blocks.map(inner)
    if (JSON.stringify(got) !== JSON.stringify(want)) problems.push(`${f}: the index text is not the approved text:\n${got.join('\n')}`)
    if (f !== 'WORKFLOW.md' && !text.startsWith(`${OPEN}\n`)) problems.push(`${f}: does not open with its index text`)
  }
  if (total > MAX_INDEX_BYTES) problems.push(`the index text is ${total} bytes, over ${MAX_INDEX_BYTES}`)
  // I1 stands right after the opening paragraphs, where the settings table was
  const core = texts.get('WORKFLOW.md').split('\n')
  const first = core.indexOf(OPEN)
  const before = core.slice(0, first).filter((l) => l.trim() !== '')
  if (!(before.at(-1) || '').endsWith('a missing required key is an error, never a reason to guess.')) problems.push('WORKFLOW.md: I1 does not follow the opening paragraphs')
  return problems
}

// ── the key lines ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * DW-3 (kit 1.8.1, R11): the rule lines a change must not lose, each [file, text], the text whitespace-collapsed. Other
 * wording may change freely; these are the asks, the check order and its safeguards, and the lines a gate prints.
 */
export const KEY_LINES = [
  // the asks
  ['plan.md', 'The owner is asked at most three times before the build, never once per story or per step.'],
  ['plan.md', '3. **"Ready to implement?"**, always the last ask.'],
  ['plan.md', 'With no screens there is one question, "Approve the plan; ready to implement?"'],
  ['plan.md', 'With no screens, the second line is exactly `- **UI approved**: not needed: no screens`.'],
  // the check order
  ['WORKFLOW.md', '**Check order:** builders write and commit their tests, run their own new or changed test and check files once (never the whole suite, never zero) and a compile check of the files they changed, and record their build start and end times in the story evidence.'],
  ['WORKFLOW.md', 'Each batch merge gets one batch check: all unit tests and the browser tests of the changed screens, side by side; never a full browser run at a batch'],
  ['WORKFLOW.md', 'At the epic\'s end: units, one fail-before run of the test files the epic added or changed against the base commit (only the tests checked out), the final review (and any security review), fixes built once, then the batch check on the final commit and the walk of the touched screens (§ 3; `docs/workflow/finish-and-release.md`, "The PR\'s checks"; re-reviewed only per finish-and-release.md).'],
  ['WORKFLOW.md', 'The full run, full browser walk, journeys and phone runs run once per release (§ 4). The live-session gate runs once per epic, only for guard or hook changes.'],
  ['plan.md', 'prefer fewer, bigger batches, usually 2 or 3 per epic'],
  ['build.md', '- Write the tests and run your own new or changed test and check files once, through the broker: never the whole suite, and never zero runs.'],
  ['build.md', 'Also run a seconds-long compile check of only the files you changed (`node --check`, `tsc --noEmit`).'],
  ['build.md', 'Each batch merge gets one batch check, run by the coordinator or the merger, never by builders.'],
  ['build.md', '3. Never the full suite at a batch merge.'],
  ['finish-and-release.md', '- the fail-before run, once: `node .saen/fail-before.mjs run --epic <folder> -- <command with \'{file}\'>` makes a worktree of the base commit and runs each test file the epic added or changed on its own through the broker'],
  ['finish-and-release.md', 'A test that passes on the base commit proves nothing: it is fixed or replaced in the fix pass, never accepted;'],
  ['finish-and-release.md', '- the batch check and the release entries, on that exact commit, in place of the full run (the release\'s, § 4)'],
  ['finish-and-release.md', '- The fix pass ends with the checks that step 3 of "The PR\'s checks" asks for.'],
  // what still guards quality
  ['finish-and-release.md', '**What still guards quality** when builders run only their own tests:'],
  ['finish-and-release.md', '1. Every Done When item still has a test, written by the builder;'],
  ['finish-and-release.md', '2. The fail-before run is a gate: a new test that passes on the base commit is fixed or replaced, never accepted.'],
  ['finish-and-release.md', '3. The full run is from a clean build, with no build output or cache.'],
  ['finish-and-release.md', '4. Every fix is followed by all the unit tests, never only the touched ones, and by the browser tests that "The PR\'s checks" asks for.'],
  ['finish-and-release.md', '5. The reviews come first (security if triggered or a guard changed, then final); findings are fixed with tests, once.'],
  ['finish-and-release.md', '6. A failure that survives two fixes is escalated to a stronger model, then a different approach. It is never skipped, and a test is never weakened.'],
  // the exact lines a gate prints
  ['finish-and-release.md', '`story-ready: open question between <a> and <b>: <text>`'],
]

/** DW-3: each key line stands exactly once in its file, outside the index text. */
function keyLineProblems(texts, keys = KEY_LINES) {
  const problems = []
  for (const [f, line] of keys) {
    const text = squash(indexOf(texts.get(f) ?? '').outside)
    const n = text.split(squash(line)).length - 1
    if (n !== 1) problems.push(`${f}: ${n === 0 ? 'missing' : `${n} times`}: ${line}`)
  }
  return problems
}

/** DW-4: the units' non-space characters, as a multiset, equal the text's. */
function lossProblems(text, normalize = units) {
  const chars = (s) => [...s.replace(/\s+/g, '')].sort().join('')
  return chars(normalize(text).join('')) === chars(text) ? [] : ['the normalizer lost or added a character']
}

// ── the headings and the sizes ──────────────────────────────────────────────────────────────────────────────────────

/** The base file's H2 and H3 headings, in order, and where each now lives. */
const BASE_HEADINGS = [
  ['## Roles', 'WORKFLOW.md'],
  ['## The model follows the risk', 'WORKFLOW.md'],
  ['## Which model runs each stage', 'WORKFLOW.md'],
  ['## Research before the plan', 'plan.md'],
  ['## The brief (written first, approved with the plan)', 'plan.md'],
  ["## 1. Plan (coordinator, then the owner's answers)", 'plan.md'],
  ['### Approvals', 'plan.md'],
  ['## 2. Run a batch', 'build.md'],
  ['### Prepare (step 1)', 'build.md'],
  ['### Frozen acceptance tests (before step 2)', 'build.md'],
  ['### Start the workers (step 2)', 'build.md'],
  ['### Worker rules (step 3)', 'build.md'],
  ['### Merge (step 4)', 'build.md'],
  ['### Batch gate (step 5)', 'build.md'],
  ['### Clean up (step 6)', 'build.md'],
  ['### One machine, several sessions (step 7)', 'build.md'],
  ['### While a check runs (step 8)', 'build.md'],
  ['## 3. Finish an epic', 'finish-and-release.md'],
  ['### Final gate', 'finish-and-release.md'],
  ['### The one re-review', 'finish-and-release.md'],
  ['### The retro', 'finish-and-release.md'],
  ['### The PR', 'finish-and-release.md'],
  ['### The report', 'finish-and-release.md'],
  ['## 4. Release', 'finish-and-release.md'],
  ['### The release report', 'finish-and-release.md'],
  ['## The bug path', 'bug-path.md'],
  ['## Keeping documents current', 'WORKFLOW.md'],
  ['## Context: keep the coordinator thin', 'WORKFLOW.md'],
  ['### The agent-run log', 'WORKFLOW.md'],
  ['### Token habits (the coordinator, every session)', 'WORKFLOW.md'],
  ['## Sessions', 'WORKFLOW.md'],
]
const headingLines = (text) => text.split('\n').filter((l) => /^#{1,6} /.test(l))

/** DW-5: each base heading once outside the index text, at its level, in its file, in base order; each moved H2 once in the core's index text, in base order. */
function headingProblems(texts) {
  const problems = []
  const outside = new Map([...texts].map(([f, t]) => [f, headingLines(indexOf(t).outside)]))
  const all = [...outside.values()].flat()
  for (const [h, f] of BASE_HEADINGS) {
    const n = all.filter((l) => l === h).length
    if (n !== 1) problems.push(`${h}: found ${n} times outside the index text, expected once`)
    if (!outside.get(f).includes(h)) problems.push(`${h}: not in ${f}`)
  }
  const known = new Set(BASE_HEADINGS.map(([h]) => h))
  for (const [f, list] of outside) {
    const want = BASE_HEADINGS.filter(([, g]) => g === f).map(([h]) => h)
    if (JSON.stringify(list.filter((h) => known.has(h))) !== JSON.stringify(want)) problems.push(`${f}: the headings are not in base order`)
    for (const h of list) if (!known.has(h) && h !== '# Batch delivery workflow') problems.push(`${f}: a heading the base does not have, outside the index text: ${h}`)
  }
  const moved = BASE_HEADINGS.filter(([h, f]) => h.startsWith('## ') && f !== 'WORKFLOW.md').map(([h]) => h)
  const index = indexOf(texts.get('WORKFLOW.md')).blocks.flatMap((b) => headingLines(b)).filter((h) => h.startsWith('## '))
  if (JSON.stringify(index) !== JSON.stringify(['## Read this first', ...moved])) problems.push(`WORKFLOW.md: the index headings are not the moved H2s in base order: ${index.join(', ')}`)
  // the whole core, in today's order: what stays, with the index headings where the moved sections were
  const core = headingLines(texts.get('WORKFLOW.md')).filter((h) => !h.startsWith('# '))
  const order = ['## Read this first', ...BASE_HEADINGS.filter(([h, f]) => f === 'WORKFLOW.md' || moved.includes(h)).map(([h]) => h)]
  if (JSON.stringify(core) !== JSON.stringify(order)) problems.push(`WORKFLOW.md: the headings are not in today's order: ${core.join(', ')}`)
  return problems
}

const CORE_MAX = { lines: 250, bytes: 20480 }
const STAGE_MAX = { lines: 350, bytes: 30720 }
/** DW-1, DW-2: the core and each stage file within budget; `docs/workflow/` holds exactly the five files. */
function sizeProblems(texts, names) {
  const problems = []
  if (JSON.stringify(sorted(names)) !== JSON.stringify(sorted(STAGES))) problems.push(`docs/workflow/ holds ${sorted(names).join(', ')}, not the five stage files`)
  for (const [f, text] of texts) {
    const max = f === 'WORKFLOW.md' ? CORE_MAX : STAGE_MAX
    if (lineCount(text) > max.lines) problems.push(`${f}: ${lineCount(text)} lines, over ${max.lines}`)
    if (bytes(text) > max.bytes) problems.push(`${f}: ${bytes(text)} bytes, over ${max.bytes}`)
  }
  return problems
}

// ── the citations ───────────────────────────────────────────────────────────────────────────────────────────────────

const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]))
/** Every Markdown file and script of the kit, README.md and docs/reference.md: path to text. */
function citingTexts(overrides = {}) {
  const map = new Map([...walk(KIT), README, REFERENCE_DOC].filter((p) => /\.(md|mjs|js|cjs|sh)$/.test(p)).map((p) => [relative(REPO, p), read(p)]))
  for (const [p, text] of Object.entries(overrides)) map.set(p, text)
  return map
}
/** A text as paragraphs, each on one line; a script's comment marks are dropped first. */
function paragraphs(path, text) {
  const lines = path.endsWith('.md') ? text.split('\n') : text.split('\n').map((l) => l.replace(/^\s*(\/\/+|\*|#)\s?/, ''))
  return lines.join('\n').split(/\n\s*\n/).map(squash)
}
const CITE = /docs\/WORKFLOW\.md`?/g
const REFERENCE = /^(?:\s*§§\s*(\d+)\s+to\s+(\d+)|\s*§\s*(\d+)((?:\s*,?\s*(?:step|rule)\s+\d+(?:\s+and\s+(?:step|rule)\s+\d+)*)?)(?:\s+and\s+§\s*(\d+))?)?((?:\s*,?\s*(?:§\s*)?"[^"]+"(?:\s+and\s+"[^"]+")*)?)/
/** Every citation of `docs/WORKFLOW.md`: where it is, the sections, steps and rules, and the names it gives. */
function citations(texts) {
  const out = []
  for (const [path, text] of texts) {
    for (const para of paragraphs(path, text)) {
      for (const m of para.matchAll(CITE)) {
        const after = para.slice(m.index + m[0].length)
        if (/^["']/.test(after)) continue // a path inside a string, not a citation
        const r = REFERENCE.exec(after)
        const sections = r[1] ? Array.from({ length: Number(r[2]) - Number(r[1]) + 1 }, (_, i) => Number(r[1]) + i) : [r[3], r[5]].filter(Boolean).map(Number)
        const steps = [...(r[4] || '').matchAll(/step\s+(\d+)/g)].map((x) => Number(x[1]))
        const rules = [...(r[4] || '').matchAll(/rule\s+(\d+)/g)].map((x) => Number(x[1]))
        const names = [...(r[6] || '').matchAll(/"([^"]+)"/g)].map((x) => x[1])
        out.push({ path, text: `docs/WORKFLOW.md${after.slice(0, r[0].length)}`, sections, steps, rules, names })
      }
    }
  }
  return out
}
/** The text of the section that starts at the heading line matching `start`, up to the next heading of its level or higher. */
function sectionOf(text, start) {
  const lines = text.split('\n')
  const from = lines.findIndex((l) => start.test(l))
  if (from === -1) return null
  const level = lines[from].match(/^#+/)[0].length
  const to = lines.findIndex((l, i) => i > from && /^#+ /.test(l) && l.match(/^#+/)[0].length <= level)
  return lines.slice(from, to === -1 ? undefined : to).join('\n')
}
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** A heading named `name` (or `name (…)`), or a bold label `**name.**` or `**name:**`. */
const holdsName = (text, name) =>
  new RegExp(`^#{1,6} ${escape(name)}( \\(.*\\))?$`, 'm').test(text) || text.includes(`**${name}.**`) || text.includes(`**${name}:**`)

/** DW-7: each citation resolves; each `docs/workflow/<f>.md` named exists. Returns the problems and the count resolved. */
function citationProblems(texts, workflowFiles) {
  const problems = []
  const core = workflowFiles.get('WORKFLOW.md')
  const coreIndex = indexOf(core).blocks.join('\n')
  /** The stage file the core's pointer under `heading` names, or null. */
  const pointed = (heading) => {
    const body = sectionOf(coreIndex, heading)
    const named = body && /`docs\/workflow\/([^`]+\.md)`/.exec(body)
    return named ? named[1] : null
  }
  let resolved = 0
  for (const c of citations(texts)) {
    const where = `${c.path}: ${c.text}`
    const before = problems.length
    const files = new Set()
    for (const n of c.sections) {
      const heading = new RegExp(`^## ${n}\\. `)
      const f = pointed(heading)
      const stage = f && workflowFiles.get(f)
      const body = stage && sectionOf(stage, heading)
      if (!body) {
        problems.push(`${where}: § ${n} leads nowhere (${f ? `${f} has no "## ${n}."` : 'no core heading names a stage file'})`)
        continue
      }
      files.add(f)
      for (const s of c.steps) if (!new RegExp(`^### .*\\(step ${s}\\)$`, 'm').test(body)) problems.push(`${where}: no step ${s} in § ${n} of ${f}`)
      for (const r of c.rules) if (!new RegExp(`^${r}\\. `, 'm').test(body)) problems.push(`${where}: no rule ${r} in § ${n} of ${f}`)
    }
    for (const name of c.names) {
      const inCore = holdsName(indexOf(core).outside, name)
      const inNamed = [...files].some((f) => holdsName(workflowFiles.get(f), name))
      const f = pointed(new RegExp(`^## ${escape(name)}( \\(.*\\))?$`))
      const viaIndex = f && workflowFiles.has(f) && holdsName(workflowFiles.get(f), name)
      if (!(inCore || inNamed || viaIndex)) problems.push(`${where}: "${name}" leads nowhere`)
    }
    if (problems.length === before) resolved++
  }
  for (const [path, text] of texts) {
    for (const m of text.matchAll(/docs\/workflow\/([A-Za-z0-9._-]+\.md)/g)) {
      if (!workflowFiles.has(m[1]) && !(EXTRA_PAGES.has(m[1]) && existsSync(join(STAGE_DIR, m[1])))) problems.push(`${path}: names docs/workflow/${m[1]}, which does not exist`)
    }
  }
  return { problems, resolved }
}

// ── the tests ───────────────────────────────────────────────────────────────────────────────────────────────────

{
  const { describe, it, expect } = await import('vitest')
  // 1.8.0: `recipes/` (story 106.8) is the one folder `docs/workflow/` may hold, so it is not a stage file; any other
  // folder or file still counts, and the recipes themselves are checked by process-kit-recipes.test.mjs
  const stageNames = () => readdirSync(STAGE_DIR, { withFileTypes: true }).filter((e) => !EXTRA_PAGES.has(e.name) && (e.isFile() || e.name !== 'recipes')).map((e) => e.name)
  /** The raw text of one sentence in a file, whatever its line breaks. */
  const rawOf = (text, sentence) => {
    const m = new RegExp(sentence.split(' ').map(escape).join('\\s+')).exec(text)
    if (!m) throw new Error(`not found: ${sentence}`)
    return m[0]
  }

  describe('the core and the stage files keep to their budgets (DW-1, DW-2)', () => {
    it('the core is at most 250 lines and 20,480 bytes; docs/workflow/ holds the five files, each at most 350 lines and 30,720 bytes', () => {
      const problems = sizeProblems(files(), stageNames())
      expect(problems, problems.join('\n')).toEqual([])
      // 1.9.2 (113.9): the extra pages are there, and none is a stage file
      expect([...EXTRA_PAGES].map((name) => existsSync(join(STAGE_DIR, name)) && !stageNames().includes(name))).toEqual([true, true, true, true])
    })

    it('fails on a stage file over either limit, the core over either limit, and a sixth file', () => {
      const build = read(join(STAGE_DIR, 'build.md'))
      expect(sizeProblems(files({ 'build.md': build + 'x\n'.repeat(200) }), STAGES)).not.toEqual([])
      expect(sizeProblems(files({ 'build.md': build + 'x'.repeat(20000) }), STAGES)).not.toEqual([])
      const core = read(WORKFLOW)
      expect(sizeProblems(files({ 'WORKFLOW.md': core + 'x\n'.repeat(20) }), STAGES)).not.toEqual([])
      expect(sizeProblems(files({ 'WORKFLOW.md': core + 'x'.repeat(4000) }), STAGES)).not.toEqual([])
      expect(sizeProblems(files(), [...STAGES, 'extra.md'])).not.toEqual([])
    })
  })

  describe('the key rule lines stand once each, in their file (DW-3)', () => {
    it('the asks, the check order, what still guards quality and the printed lines', () => {
      const problems = keyLineProblems(files())
      expect(problems, problems.join('\n')).toEqual([])
    })

    const [file, line] = KEY_LINES.find(([, l]) => l.startsWith('2. The fail-before run is a gate'))
    it('a key line deleted is named, missing', () => {
      const text = read(join(STAGE_DIR, file))
      expect(keyLineProblems(files({ [file]: text.replace(rawOf(text, line), '') }))).toEqual([`${file}: missing: ${line}`])
    })

    it('one word changed is named, missing; the line written twice is named', () => {
      const text = read(join(STAGE_DIR, file))
      expect(keyLineProblems(files({ [file]: text.replace(rawOf(text, line), line.replace('never accepted', 'sometimes accepted')) }))).toEqual([`${file}: missing: ${line}`])
      expect(keyLineProblems(files({ [file]: `${text}\n${line}\n` }))).toEqual([`${file}: 2 times: ${line}`])
    })

    it('a builder told to run its tests again loses the check-order line', () => {
      const core = read(WORKFLOW).replace('whole suite, never zero', 'whole suite, or none')
      expect(core).not.toBe(read(WORKFLOW))
      expect(keyLineProblems(files({ 'WORKFLOW.md': core })).some((p) => p.startsWith('WORKFLOW.md: missing: **Check order:**'))).toBe(true)
    })
  })

  describe('the normalizer loses nothing (DW-4)', () => {
    const base = (() => {
      try {
        return execFileSync('git', ['-C', REPO, 'show', `${BASE}:kit/core/docs/WORKFLOW.md`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      } catch {
        return null
      }
    })()
    it.skipIf(base === null)('on the base file, the units hold every non-space character, headings, table rows and fenced lines included', () => {
      expect(lossProblems(base)).toEqual([])
    })

    it('on each of the six files', () => {
      for (const [f, text] of files()) expect(lossProblems(text), f).toEqual([])
    })

    it('fails for a normalizer that drops a table row, a fenced code line or a heading', () => {
      const text = read(join(STAGE_DIR, 'build.md')) + read(join(STAGE_DIR, 'settings.md'))
      expect(lossProblems(text, (t) => units(t).filter((u) => !u.startsWith('|')))).not.toEqual([])
      expect(lossProblems(text, (t) => units(t).filter((u) => !u.startsWith('```')))).not.toEqual([])
      expect(lossProblems(text, (t) => units(t).filter((u) => !u.startsWith('#')))).not.toEqual([])
    })
  })

  describe('the headings stand once, at their level (DW-5)', () => {
    it('each base H2 and H3 heading once outside the index text, in its file; each moved H2 once in the core\'s index text, in base order', () => {
      const problems = headingProblems(files())
      expect(problems, problems.join('\n')).toEqual([])
    })

    it('fails on a moved heading at another level', () => {
      const build = read(join(STAGE_DIR, 'build.md')).replace('### Merge (step 4)', '## Merge (step 4)')
      expect(headingProblems(files({ 'build.md': build }))).not.toEqual([])
    })
  })

  describe('the index text is exactly I1 to I10 (DW-6)', () => {
    it('each once, in its place; markers balanced and not nested; at most 4,096 bytes in all', () => {
      const problems = indexProblems(files())
      expect(problems, problems.join('\n')).toEqual([])
    })

    it('fails on a rule written inside the index markers', () => {
      const core = read(WORKFLOW).replace(`with the fix lane.\n${CLOSE}`, `with the fix lane.\n\nA new rule.\n${CLOSE}`)
      expect(core).not.toBe(read(WORKFLOW))
      expect(indexProblems(files({ 'WORKFLOW.md': core }))).not.toEqual([])
    })

    it('fails on a marker opened and never closed, and on a nested marker', () => {
      const plan = read(join(STAGE_DIR, 'plan.md'))
      expect(indexProblems(files({ 'plan.md': plan.replace(`${CLOSE}\n`, '') }))).not.toEqual([])
      expect(indexProblems(files({ 'plan.md': plan.replace('# Workflow: plan', `${OPEN}\n# Workflow: plan`) }))).not.toEqual([])
    })
  })

  describe('every citation of docs/WORKFLOW.md still leads to its text (DW-7)', () => {
    it('in kit/**, README.md and docs/reference.md: each § N, step, rule and "Name"; each docs/workflow/<f>.md named exists', () => {
      const { problems, resolved } = citationProblems(citingTexts(), files())
      console.log(`DW-7: ${resolved} citations of docs/WORKFLOW.md resolved`)
      expect(problems, problems.join('\n')).toEqual([])
      expect(resolved).toBeGreaterThan(100)
    })

    it('fails on citations that point nowhere, and names each', () => {
      const broken = [
        'See `docs/WORKFLOW.md` § 2 step 9.',
        'See `docs/WORKFLOW.md` § 5.',
        'See `docs/WORKFLOW.md` § 1 rule 9.',
        'See `docs/WORKFLOW.md`, "No such heading".',
        'See `docs/workflow/missing.md`.',
      ].join('\n\n')
      const { problems } = citationProblems(citingTexts({ 'kit/core/docs/broken.md': broken }), files())
      for (const want of ['step 9', '§ 5', 'rule 9', '"No such heading"', 'docs/workflow/missing.md']) {
        expect(problems.some((p) => p.startsWith('kit/core/docs/broken.md') && p.includes(want)), want).toBe(true)
      }
    })

    it('fails when the § 2 pointer names the wrong file', () => {
      const core = read(WORKFLOW).replace('In `docs/workflow/build.md`, under the same headings', 'In `docs/workflow/plan.md`, under the same headings')
      expect(core).not.toBe(read(WORKFLOW))
      expect(citationProblems(citingTexts(), files({ 'WORKFLOW.md': core })).problems.some((p) => p.includes('§ 2'))).toBe(true)
    })
  })
}
