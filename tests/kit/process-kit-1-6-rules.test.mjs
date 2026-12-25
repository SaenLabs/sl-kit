/**
 * process-kit-1-6-rules.test.mjs — story 102.1: the 1.6 rules in the kit's words (kit 1.6.0).
 *
 * Each approved text W1 to W25 is in its named file and section, and exactly once in all kit Markdown; W26 is in
 * `docs/reference.md`'s "## After the sync" and exactly once in `docs/reference.md` (DW-1; story 105.2 moved it from `README.md`). The settings row S1 is in the settings
 * table, once, in its place (DW-2). Story 104.1 changed the words of W1, W9, W12, W27 and W28 and of the rows S2
 * (`commands.testGroup`) and S3 (`workers`): they are pinned in `process-kit-1-7-rules.test.mjs` now, with the checks
 * that W9 and W12 end their sections, that W27 and W28 follow W26, and that `workers` is the table's last row.
 * `WORKFLOW.md` § 2 has one "(step 8)" heading, after "(step 7)" and before "## 3. Finish an epic" (DW-3). The old phrases the 1.6 rules replace are gone
 * (DW-4). A handoff whose "Running now" list holds a line in W21's shape is read as running (DW-6).
 *
 * "Joined" text is joined as `process-kit-1-5-rules.test.mjs` joins it: each line trimmed, a leading blockquote `>`
 * dropped, the lines joined with single spaces, and every run of spaces made one space.
 *
 * Each check is a function of the texts it reads, so the same check runs on the kit and on a broken copy of it
 * (DW-5): it passes on the kit and fails on a copy with a text removed, moved to another section, or given twice.
 * The broken copies live in memory only; no kit file is changed.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const DOCS = join(KIT, 'core', 'docs')
const WORKFLOW = join(DOCS, 'WORKFLOW.md')
const SETTINGS = join(DOCS, 'workflow', 'settings.md')
const PLAN = join(DOCS, 'workflow', 'plan.md')
const BUILD = join(DOCS, 'workflow', 'build.md')
const FINISH = join(DOCS, 'workflow', 'finish-and-release.md')
const RULES = join(DOCS, 'process', 'RULES.md')
const STORY_TEMPLATE = join(DOCS, 'epics', '_story-template.md')
const BATCHES_TEMPLATE = join(DOCS, 'epics', '_batches-template.md')
const BLUEPRINT = join(DOCS, 'epics', 'EPIC-BLUEPRINT.md')
const HANDOFF_TEMPLATE = join(DOCS, 'epics', '_handoff-template.md')
const SYNC_IT = join(KIT, 'checkpoint', '.claude', 'skills', 'sl-sync-it', 'SKILL.md')
const EPIC_NEW = join(KIT, 'skills', '.claude', 'skills', 'sl-epic-new', 'SKILL.md')
const EPIC_REVIEW = join(KIT, 'skills', '.claude', 'skills', 'sl-epic-review', 'SKILL.md')
const README = join(REPO, 'docs', 'reference.md') // story 105.2: the long README moved to docs/reference.md
const GUARD = join(KIT, 'guard', '.saen', 'session-guard.mjs')
const OPT_IN = join(KIT, 'core', '.saen', 'opt-in.mjs')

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
/** Every Markdown file of the kit and `docs/reference.md` (the README in story 102.1), as a map of path to text; `overrides` replaces a file's text. */
function corpus(overrides = {}) {
  const map = new Map(walk(KIT).filter((p) => p.endsWith('.md')).map((p) => [p, read(p)]))
  map.set(README, read(README))
  for (const [p, text] of Object.entries(overrides)) map.set(p, text)
  return map
}
const name = (p) => relative(REPO, p)

// ── the approved words (story 102.1, "Words for the owner to approve"), each as one joined string ──────────────────

const W = {
  W2: 'One exception: a story whose Depends on line names a story of the same batch with `(follows the tip)` starts with that batch and works against the integration branch\'s latest commit; once the story it follows has merged, it re-vendors once from that tip, reaches READY, and is merged after it. The two may share no file. The collision check accepts the marker only in that case.',
  // Changed by kit 1.8.1 R11 and R20 (the check order): builders run their own tests once and record their times.
  W3: '- Record under the Done When item for the story\'s own tests the new test files and the output of `node .saen/affected-tests.mjs --base <integration branch>` (the tests of every file that imports, runs or copies a file you changed), so the end run knows what to run. Record there too your build start and end times (UTC, from `date -u`) and the result of your one run of your own test files.',
  W4: '- A builder\'s or fixer\'s commit carries no AI trailer (`Co-Authored-By:` or a session link): `docs/process/RULES.md`, commit rule 1.',
  // Changed by kit 1.8.1 R11 and R20 (the check order): the builder's one run and its times are READY evidence; the coordinator asks for no run.
  W5: '1. every ticked Done When item has its evidence, each new test named and committed with the result of the builder\'s one run, the builder\'s build start and end times, and the output of `node .saen/affected-tests.mjs --base <integration branch>`; the coordinator asks for no run (fail-before: epic end; full run: release, 1.9.7: epic end);',
  W6: 'A story that follows the tip (§ 1 rule 6) is merged after the story it follows, once it has re-vendored from the tip that merge made.',
  W7: 'The agent lock refuses moving an integration branch to another commit (`git branch -f`, `git update-ref`, `git checkout -B`, `git switch -C`, or a fetch or push into it), the coordinator\'s own commands too. A history rewrite of an integration branch goes onto a new branch name, or the owner runs it.',
  // Changed by kit 1.8.1 R11 (the check order): one light check per batch merge.
  // Changed by kit 1.9.2 (story 113.1): builds overlap, merges wait.
  W8: 'The next batch merges once parts 1 and 2 pass.',
  // Changed by kit 1.8.1 R11 (the check order): no fix-diff review, no batch-gate run.
  W10: 'A full check (`commands.verifyPr`, `full-check.mjs`, the local gate\'s `verify`, or CI on a pushed branch) never holds the coordinator. Before it starts one, it writes in the handoff\'s "Running now" list what waits on the result: only the steps that need the check to pass, such as the push, the PR, the release, or the merge of the fix the run checks. Then it starts every step that does not need the result: the next batch, the walk of the same commit, the retro, the release notes, the adoption work in another repo, not the earlier reviews. When the run fails, the fix goes to the story that caused it, and only what the fix changes is redone: the final-gate fixes re-run only the tests they touch, with no re-review (§ 3; the one exception: finish-and-release.md, "The one re-review"), and a later story merges the fix when it touches the same files. Nothing else is redone.',
  W11: 'The fixer also runs every test that `node .saen/affected-tests.mjs --base <the commit before the fix>` lists, and the fix\'s evidence holds that list and its result.',
  W13: 'An older version rejects `false` and skips the whole settings file that holds it, the agent lock\'s entry with it: run `claude --version` before adding it.',
  // Changed by kit 1.8.1 R20 (the check order): builders run their own new or changed test files once.
  W14: '- [ ] Each Done When item has a test, written and committed by the builder, who runs its own new or changed test files once (never the suite, never zero) and a compile check of the changed files; the new test files, the result of that run, the build start and end times and the output of `node .saen/affected-tests.mjs --base <integration branch>` are recorded beneath this item, for the runs at the end (`docs/WORKFLOW.md`, "Check order")',
  W15: '**Depends on**: none | STORY-XX.M (earlier batches only) | STORY-XX.M (follows the tip): a story of the same batch that shares no file with this one (`docs/WORKFLOW.md` § 1 rule 6)',
  W16: 'dependencies point only to earlier batches, except a `(follows the tip)` dependency on a story of the same batch that shares no path with it;',
  W17: 'XX.2; XX.3 (follows the tip)',
  W18: 'and every **Depends on** names only stories in earlier batches, or a story of the same batch marked `(follows the tip)` that shares no path with it.',
  W19: 'dependencies point only to earlier batches, or to a story of the same batch marked `(follows the tip)` that shares no path with it: `node .saen/collision-check.mjs` checks both.',
  W20: '## Running now, and what waits on it - none | [what runs, its id]: [what it is for]; waits on it: [the steps that need its result]',
  W21: '<!-- One line per background agent, shell, check or local stack still running: what it is, its id, what it is for, and what waits on it (the steps that need its result, or "nothing"), for example "full check of 1a2b3c4d (run w1234): the release; waits on it: the push and the PR". Write "- none" only when nothing runs. -->',
  W22: 'Each line also says what waits on it: the steps that need its result, or "nothing". Write the same lines in `STATUS.md`\'s "Running now, and what waits on it" section.',
  W23: 'dependencies point only to earlier batches, except a same-batch `(follows the tip)` dependency with no shared file.',
  W24: 'dependencies pointing only to earlier batches (or a same-batch `(follows the tip)` dependency with no shared file).',
  // The approved text starts "> 2."; the `>` is the skill's blockquote mark, which the joined text drops.
  W25: '2. Dependencies point only to earlier batches, or to a story of the same batch marked `(follows the tip)` that shares no file with it',
  W26: '- A builder or a fixer lists the tests its change affects with `node .saen/affected-tests.mjs --base <integration branch>`: every test of every file that imports, runs or copies a changed file, and a whole test group where it cannot tell. It follows relative imports, workspace packages by name, and `tsconfig.json` `paths` with `baseUrl`; a bundler\'s own aliases are not followed.',
}

/** Where each text goes: its file, and the section it must sit in (from the `start` line up to the `end` line). */
const H2 = /^## /
const NEXT = /^#{2,3} /
const PLACED = [
  { id: 'W2', file: PLAN, start: /^6\. \*\*Dependencies point backwards only\.\*\*/, end: /^7\. / },
  { id: 'W3', file: BUILD, start: /^### Worker rules \(step 3\)$/, end: NEXT },
  // right after the "Commit on your story branch with hooks on." bullet
  { id: 'W4', file: BUILD, start: /^- Commit on your story branch with hooks on\./, end: /^- Do not push/ },
  { id: 'W5', file: BUILD, start: /^\*\*The READY check comes first\*\*/, end: /^2\. `node \.saen\/story-scope\.mjs / },
  // after the paragraph that ends "goes back to the worker with the conflict attached.", before the batch gate
  { id: 'W6', file: BUILD, start: /goes back to the worker with the conflict attached\.$/, end: NEXT },
  { id: 'W7', file: BUILD, start: /goes back to the worker with the conflict attached\.$/, end: NEXT },
  // part 3 of the batch gate
  { id: 'W8', file: BUILD, start: /^3\. Never the full suite at a batch merge/, end: /^4\. / },
  { id: 'W10', file: BUILD, start: /^### While a check runs \(step 8\)$/, end: NEXT },
  { id: 'W11', file: FINISH, start: /^- A High or a Medium:/, end: /^- The fix pass ends with/ },
  { id: 'W13', file: RULES, start: /^1\. \*\*No AI authorship in commits\*\*/, end: /^2\. / },
  { id: 'W14', file: STORY_TEMPLATE, start: /^\*\*Must pass \(all stories\):\*\*$/, end: /^\*\*Story-specific\*\*/ },
  { id: 'W15', file: STORY_TEMPLATE, start: /^\*\*Batch\*\*:/, end: /^\*\*Model\*\*:/ },
  { id: 'W16', file: BATCHES_TEMPLATE, start: /^> Copy to /, end: /^Gates / },
  { id: 'W17', file: BATCHES_TEMPLATE, start: /^## Batch 2:/, end: H2 },
  { id: 'W18', file: BATCHES_TEMPLATE, start: /^## Checked mechanically$/, end: H2 },
  { id: 'W19', file: BLUEPRINT, start: /^`BATCHES\.md` is written from/, end: /^$/ },
  // inside the STATUS.md shape: between the Blockers line and "## Progress"
  { id: 'W20', file: BLUEPRINT, start: /^\*\*Blockers\*\*:/, end: /^## Progress$/ },
  { id: 'W20', file: BLUEPRINT, start: /^## STATUS\.md \(update after each batch\)$/, end: /^### / },
  { id: 'W21', file: HANDOFF_TEMPLATE, start: /^## Running now$/, end: H2 },
  { id: 'W22', file: SYNC_IT, start: /^- \*\*Running now\.\*\*/, end: /^- \*\*/ },
  { id: 'W23', file: EPIC_NEW, start: /^### BATCHES\.md$/, end: NEXT },
  { id: 'W24', file: EPIC_NEW, start: /^### Batches$/, end: NEXT },
  { id: 'W25', file: EPIC_REVIEW, start: /^### A0: Plan auditor/, end: /^### / },
  { id: 'W26', file: README, start: /^## After the sync$/, end: H2 },
]
const IN_README = new Set(['W26'])

// ── the settings rows (story 102.1, "Settings rows"; the shapes are 102.3's and 102.4's) ───────────────────────────

const ROWS = {
  'commands.testGroups': '| `commands.testGroups` | optional: prints the names of the repo\'s test groups, one a line (read by `node .saen/parallel-suite.mjs`) |',
}
/** Runs of keys that must stand next to each other in the table, in this order; `last` must end the table. */
const ROW_RUNS = [
  ['commands.runChecks', 'commands.lint', 'commands.typecheck', 'commands.secrets', 'commands.deps', 'commands.testGroups', 'commands.testGroup'],
]

// ── the old phrases the 1.6 rules replace ("Lines that change so nothing contradicts") ──────────────────────────────

const OLD = [
  { phrase: 'at most four workers at once', where: (p) => p.startsWith(DOCS + '/') },
  { phrase: 'else the story\'s own tests and every existing test that reads a file you changed', where: (p) => p.startsWith(DOCS + '/') },
  { phrase: 'wait for the full run', where: (p) => p.startsWith(KIT + '/') },
  { phrase: 'waits for the full chain', where: (p) => p.startsWith(KIT + '/') },
  { phrase: 'wait on the full check', where: (p) => p.startsWith(KIT + '/') },
]

// ── the checks, each a function of the texts it reads ──────────────────────────────────────────────────────────────

/** DW-1: each text in its file and section, once there, and once in all kit Markdown (W26: once in docs/reference.md). */
function placedProblems(texts) {
  const problems = []
  const kit = [...texts.entries()].filter(([p]) => p !== README).map(([, t]) => joined(t))
  for (const { id, file, start, end } of PLACED) {
    const text = W[id]
    const total = IN_README.has(id) ? count(joined(texts.get(README)), text) : kit.reduce((n, t) => n + count(t, text), 0)
    const scope = IN_README.has(id) ? 'docs/reference.md' : "the kit's Markdown"
    if (total !== 1) problems.push(`${id}: found ${total} times in ${scope}, expected once`)
    const where = joined(section(texts.get(file), start, end))
    if (count(where, text) !== 1) problems.push(`${id}: not once in ${name(file)}, from ${start} to ${end}`)
  }
  return problems
}

/** DW-1 (order): the texts that must stand right after another text. */
function orderProblems(texts) {
  const problems = []
  const merge = joined(section(texts.get(BUILD), /^### Merge \(step 4\)$/, NEXT))
  if (!merge.includes(`the conflict attached. ${W.W6} ${W.W7}`)) problems.push('WORKFLOW.md: W6 and W7 do not follow the conflict paragraph, in that order')
  const part3 = joined(section(texts.get(BUILD), /^### Batch gate \(step 5\)$/, NEXT))
  if (!part3.includes(`"Check order"). ${W.W8}`)) problems.push('WORKFLOW.md: W8 does not follow the batch merge\'s "Check order" sentence')
  const rule1 = joined(section(texts.get(RULES), /^## Commit rules$/, /^2\. /)).trim()
  if (!rule1.endsWith(`2026-12-04. ${W.W13}`)) problems.push('RULES.md: W13 does not follow "as Claude Code\'s settings reference said on 2026-12-04."')
  const sync = joined(section(texts.get(SYNC_IT), /^- \*\*Running now\.\*\*/, /^- \*\*/))
  if (!sync.includes(`with its id and what it is for. ${W.W22}`)) problems.push('sl-sync-it: W22 does not follow "with its id and what it is for."')
  const after = joined(section(texts.get(README), /^## After the sync$/, H2))
  if (!after.includes(`shows the holder and the queue. Linux and macOS only. ${W.W26}`)) problems.push('docs/reference.md: W26 does not follow the turn.mjs bullet')
  return problems
}

/** DW-2: each settings row once, in the settings table, in its place. */
function rowProblems(workflow) {
  const problems = []
  const lines = workflow.split('\n')
  const top = lines.indexOf('| Key | What it holds |')
  if (top === -1) return ['WORKFLOW.md: no settings table']
  const end = lines.findIndex((l, i) => i > top && !l.startsWith('|'))
  const table = lines.slice(top, end === -1 ? undefined : end)
  for (const [key, row] of Object.entries(ROWS)) {
    if (count(workflow, row) !== 1) problems.push(`WORKFLOW.md: the ${key} row found ${count(workflow, row)} times, expected once`)
    if (!table.includes(row)) problems.push(`WORKFLOW.md: the ${key} row is not in the settings table`)
  }
  const keys = table.slice(2).map((l) => (/^\| `([^`]+)` \|/.exec(l) || [])[1])
  for (const run of ROW_RUNS) {
    const at = keys.indexOf(run[0])
    if (at === -1 || run.some((k, i) => keys[at + i] !== k)) problems.push(`WORKFLOW.md: the rows ${run.join(', ')} are not next to each other in that order`)
  }
  return problems
}

/** DW-3: one "(step 8)" heading in § 2, after "(step 7)" and before § 3; "(step 1)" to "(step 7)" once each. */
function headingProblems(workflow) {
  const problems = []
  const lines = workflow.split('\n').filter((l) => /^#{2,3} /.test(l))
  for (let n = 1; n <= 8; n++) {
    const found = lines.filter((h) => h.startsWith('### ') && h.endsWith(`(step ${n})`)).length
    if (found !== 1) problems.push(`WORKFLOW.md: ${found} headings ending "(step ${n})", expected one`)
  }
  const s2 = lines.indexOf('## 2. Run a batch')
  const s7 = lines.findIndex((h) => h.endsWith('(step 7)'))
  const s8 = lines.findIndex((h) => h.endsWith('(step 8)'))
  const s3 = lines.indexOf('## 3. Finish an epic')
  if (!(s2 !== -1 && s2 < s7 && s7 < s8 && s3 === s8 + 1)) problems.push('WORKFLOW.md: the "(step 8)" heading is not right after "(step 7)" in § 2, before "## 3. Finish an epic"')
  return problems
}

/** DW-4: every old phrase is gone from the place named; "(earlier batches only)" only inside W15. */
function oldProblems(texts, all = allKitTexts()) {
  const problems = []
  for (const { phrase, where } of OLD) {
    for (const [p, t] of all) if (where(p) && joined(t).includes(phrase)) problems.push(`${name(p)}: still holds "${phrase}"`)
  }
  const template = joined(texts.get(STORY_TEMPLATE))
  const outside = template.split(W.W15).join(' ')
  if (outside.includes('(earlier batches only)')) problems.push('_story-template.md: "(earlier batches only)" outside W15')
  return problems
}
/** Every text file under kit/ (Markdown and scripts), as a map of path to text. */
function allKitTexts(overrides = {}) {
  const map = new Map(walk(KIT).map((p) => [p, read(p)]))
  for (const [p, text] of Object.entries(overrides)) map.set(p, text)
  return map
}

// ── broken copies (DW-5) ─────────────────────────────────────────────────────────────────────────────────────────

/** The text as it stands in the file, whatever its line breaks, indentation and blockquote marks. */
const rawPattern = (text) =>
  new RegExp(text.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:\\s|\\n>)+'))
function rawOf(file, text) {
  const m = rawPattern(text).exec(read(file))
  if (!m) throw new Error(`${text.slice(0, 40)} not in ${name(file)}`)
  return m[0]
}
const removed = (file, text) => read(file).replace(rawOf(file, text), '')
const twice = (file, text) => read(file).replace(rawOf(file, text), (m) => `${m}\n\n${m}`)
const moved = (file, text) => `${removed(file, text)}\n## Somewhere else\n\n${rawOf(file, text)}\n`

// ── the tests ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('each approved text is in its file and section, once (DW-1)', () => {
  const problems = placedProblems(corpus())
  for (const id of Object.keys(W)) {
    it(`${id} is in place, once`, () => {
      const mine = problems.filter((p) => p.startsWith(`${id}:`))
      expect(mine, mine.join('\n')).toEqual([])
    })
  }

  it('the texts that follow another sentence stand right after it', () => {
    const order = orderProblems(corpus())
    expect(order, order.join('\n')).toEqual([])
  })
})

describe('the settings table (DW-2)', () => {
  it('holds S1 once, right after commands.deps, in the run Epic 101\'s test pins', () => {
    const problems = rowProblems(read(SETTINGS))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without a row, with a row twice, or with a row out of place', () => {
    const w = read(SETTINGS)
    expect(rowProblems(w.replace(`${ROWS['commands.testGroups']}\n`, ''))).not.toEqual([])
    expect(rowProblems(w.replace(ROWS['commands.testGroups'], `${ROWS['commands.testGroups']}\n${ROWS['commands.testGroups']}`))).not.toEqual([])
    // S1 placed between commands.runChecks and commands.lint, which splits the run Epic 101's test pins
    const misplaced = w.replace(`${ROWS['commands.testGroups']}\n`, '').replace('| `commands.lint` |', `${ROWS['commands.testGroups']}\n| \`commands.lint\` |`)
    expect(misplaced).not.toBe(w)
    expect(rowProblems(misplaced)).not.toEqual([])
  })
})

describe('the step headings (DW-3)', () => {
  it('§ 2 has one "(step 8)" heading after "(step 7)" and before § 3; "(step 1)" to "(step 7)" once each', () => {
    const problems = headingProblems(`${read(BUILD)}\n${read(FINISH)}`)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with a second "(step 8)" heading, or with step 8 inside § 3', () => {
    const w = `${read(BUILD)}\n${read(FINISH)}`
    expect(headingProblems(w.replace('### Final gate\n', '### Final gate\n\n### Again (step 8)\n'))).not.toEqual([])
    const block = `### While a check runs (step 8)\n${section(w, /^### While a check runs \(step 8\)$/, NEXT)}`
    const inside = w.replace(block, '').replace('### The retro\n', `${block}\n### The retro\n`)
    expect(inside).not.toBe(w)
    expect(headingProblems(inside)).not.toEqual([])
  })
})

describe('the old phrases are gone (DW-4)', () => {
  it('no old phrase is in the place named, and "(earlier batches only)" stands only inside W15', () => {
    const problems = oldProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with an old phrase put back, or "(earlier batches only)" outside W15', () => {
    const back = `${read(EPIC_NEW)}\n- The coordinator may wait for the full run.\n`
    expect(oldProblems(corpus(), allKitTexts({ [EPIC_NEW]: back }))).not.toEqual([])
    const four = `${read(WORKFLOW)}\nIt runs at most four workers at once.\n`
    expect(oldProblems(corpus(), allKitTexts({ [WORKFLOW]: four }))).not.toEqual([])
    const template = `${read(STORY_TEMPLATE)}\n**Depends on**: none | STORY-XX.M (earlier batches only)\n`
    expect(oldProblems(corpus({ [STORY_TEMPLATE]: template }))).not.toEqual([])
  })
})

describe('each placement check fails on a broken copy (DW-5)', () => {
  const ids = Object.keys(W)
  const fileOf = (id) => PLACED.find((p) => p.id === id).file
  const fails = (id, broken) => placedProblems(corpus({ [fileOf(id)]: broken })).some((p) => p.startsWith(`${id}:`))

  it('a text removed', () => {
    for (const id of ids) expect(fails(id, removed(fileOf(id), W[id])), id).toBe(true)
  })

  it('a text moved to another section', () => {
    for (const id of ids) expect(fails(id, moved(fileOf(id), W[id])), id).toBe(true)
  })

  it('a text given twice', () => {
    for (const id of ids) expect(fails(id, twice(fileOf(id), W[id])), id).toBe(true)
  })

  it('a text given once more in another kit file', () => {
    const broken = `${read(RULES)}\n${W.W3}\n`
    expect(placedProblems(corpus({ [RULES]: broken })).some((p) => p.startsWith('W3:'))).toBe(true)
  })

  it('a text one character off', () => {
    const broken = read(BUILD).replace('so the end run knows what to run.', 'so the end run knows what to run;')
    expect(broken).not.toBe(read(BUILD))
    expect(placedProblems(corpus({ [BUILD]: broken })).some((p) => p.startsWith('W3:'))).toBe(true)
  })

  it('no kit file was changed by the broken copies', () => {
    for (const id of ids) expect(placedProblems(corpus()).filter((p) => p.startsWith(`${id}:`)), id).toEqual([])
  })
})

// ── DW-6: a "Running now" line in W21's shape is read as running ──────────────────────────────────────────────────

const made = []
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})
const ENV = Object.fromEntries(Object.entries(process.env).filter(([n]) => !n.startsWith('GIT_')))

/** A git repo holding the guard and the opt-in.mjs it imports, a pointer, and a fresh handoff with `running` lines. */
function guardRepo(running) {
  const repo = mkdtempSync(join(tmpdir(), 'kit-1-6-rules-'))
  made.push(repo)
  mkdirSync(join(repo, '.saen'))
  copyFileSync(GUARD, join(repo, '.saen', 'session-guard.mjs'))
  copyFileSync(OPT_IN, join(repo, '.saen', 'opt-in.mjs'))
  mkdirSync(join(repo, 'docs', 'epics', '01-one'), { recursive: true })
  writeFileSync(join(repo, 'docs', 'epics', 'SESSION-ACTIVE.md'), '# Active Session\nHandoff: docs/epics/01-one/HANDOFF.md\n')
  const handoff = ['# Epic 01 handoff', '', '## Where we are', '', '- Epic: 01 — one | Batch: 2 | Stage: release', '', '## Running now', '', ...running, '', '## Next steps', '', '1. Push', '']
  writeFileSync(join(repo, 'docs', 'epics', '01-one', 'HANDOFF.md'), handoff.join('\n'))
  const init = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo, env: ENV, encoding: 'utf8' })
  if (init.status !== 0) throw new Error(init.stderr)
  return repo
}
function guardStatus(repo) {
  const env = { ...ENV, HOME: repo, SAEN_STATE_DIR: join(repo, '.state') }
  return spawnSync(process.execPath, [join(repo, '.saen', 'session-guard.mjs'), 'status'], { cwd: repo, env, encoding: 'utf8' })
}

describe('a "Running now" line that names what waits on it is read as running (DW-6)', () => {
  it('session-guard status says compact instead (exit 1), naming the line', () => {
    const line = 'full check of 1a2b3c4d (run w1234): the release; waits on it: the push and the PR'
    const r = guardStatus(guardRepo([`- ${line}`]))
    expect([r.status, r.stdout]).toEqual([1, `compact instead: the handoff lists as running: ${line}\n`])
  })

  it('the same handoff with "- none" says safe to clear, so the line alone made the difference', () => {
    const r = guardStatus(guardRepo(['- none']))
    expect([r.status, r.stdout]).toEqual([0, 'safe to clear\nhandoff: docs/epics/01-one/HANDOFF.md\n'])
  })
})
