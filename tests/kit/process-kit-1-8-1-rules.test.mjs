/**
 * process-kit-1-8-1-rules.test.mjs — story 107.5: the texts of kit 1.8.1 (approvals before any build), and the
 * 120-column test for them.
 *
 * Each text of the new order (at most three asks, the plan page, the records under `## Approvals`, the bug lane, the
 * settings, the gate's refusal and override, the two hook entries, the adoption note) is pinned once: in its file and
 * section (DW-1 to DW-6). The record lines, the hook entries, the refusal line and the settings defaults are also
 * checked against the scripts that read or print them (`approvals.mjs`, `opt-in.mjs`), so a text cannot drift from the
 * code. The old 1.5.0 wording of two answers is gone from the kit.
 *
 * DW-7: no changed kit text line is over 120 characters (a table row and a fenced code line are exempt, and so is each
 * line that was already over the limit before 1.8.1, named by the first 12 hex digits of its SHA-1), and no kit text
 * holds a name from the private names file (read only when PUBLIC_SAFE_NAMES_FILE points at it, never printed).
 *
 * Each check is a function of the texts it reads, so the same check runs on the kit and on a broken copy of it. The
 * broken copies live in memory only; no kit file is changed.
 */
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { checkFiles, NAMES_FILE_VARIABLE, parseNames } from '../../scripts/check-public-safe.mjs'
import { hasScreens, parseRecords, refusalLines } from '../../kit/core/.saen/approvals.mjs'
import { approvalSettings } from '../../kit/core/.saen/opt-in.mjs'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const DOCS = join(KIT, 'core', 'docs')
const SAEN = join(KIT, 'core', '.saen')
const F = {
  PLAN: join(DOCS, 'workflow', 'plan.md'),
  BUILD: join(DOCS, 'workflow', 'build.md'),
  BUG: join(DOCS, 'workflow', 'bug-path.md'),
  SETTINGS: join(DOCS, 'workflow', 'settings.md'),
  WORKFLOW: join(DOCS, 'WORKFLOW.md'),
  RULES: join(DOCS, 'process', 'RULES.md'),
  BLUEPRINT: join(DOCS, 'epics', 'EPIC-BLUEPRINT.md'),
  BATCHES: join(DOCS, 'epics', '_batches-template.md'),
  STORY: join(DOCS, 'epics', '_story-template.md'),
  BRIEF: join(DOCS, 'epics', '_brief-template.md'),
  EPICNEW: join(KIT, 'skills', '.claude', 'skills', 'sl-epic-new', 'SKILL.md'),
  REFERENCE: join(REPO, 'docs', 'reference.md'),
  README: join(REPO, 'README.md'),
  CHANGELOG: join(REPO, 'CHANGELOG.md'),
  CONTRACT: join(REPO, 'tests', 'fixtures', 'kit', 'opt-in', 'settings-contract.md'),
}
/** The kit texts this story writes (DW-7). */
const TEXT_FILES = [F.PLAN, F.BUILD, F.BUG, F.SETTINGS, F.WORKFLOW, F.RULES, F.BLUEPRINT, F.BATCHES, F.STORY, F.BRIEF, F.EPICNEW, F.REFERENCE, F.CHANGELOG]

const read = (path) => readFileSync(path, 'utf8')
/** Lines trimmed, a leading blockquote `>` dropped, joined with single spaces, runs of spaces made one. */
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
const walk = (dir) => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]))
/** Every Markdown file of the kit, `docs/reference.md`, the README and the changelog: path to text; `overrides` replaces a file's text. */
function corpus(overrides = {}) {
  const map = new Map(walk(KIT).filter((p) => p.endsWith('.md')).map((p) => [p, read(p)]))
  for (const p of [F.REFERENCE, F.README, F.CHANGELOG]) map.set(p, read(p))
  for (const [p, text] of Object.entries(overrides)) map.set(p, text)
  return map
}
const name = (p) => relative(REPO, p)
const H2 = /^## /
const NEXT = /^#{1,3} /
const WHOLE = [/^/, /^\0never$/]
const S = {
  whole: WHOLE,
  approvals: [/^### Approvals$/, NEXT],
  brief: [/^## The brief /, H2],
  gate: [/^## 1\. Plan /, H2],
  prepare: [/^### Prepare \(step 1\)$/, NEXT],
  phase22: [/^## Phase 2\.2: /, /^## Phase/],
  phase3: [/^## Phase 3: /, /^## Phase/],
  screens: [/^## Screens and flow$/, H2],
  readme: [/^## README\.md/, /^## STATUS\.md/],
  rules: [/^## Rules$/, H2],
  refGate: [/^### The approvals gate$/, /^#{1,3} /],
  log: [/^## 1\.8\.1$/, H2],
}

// ── the record lines, as `docs/epics/<folder>/README.md` holds them (the epic's BATCHES, "Record lines") ───────────────

const RECORD_LINES = [
  '- **Plan approved**: YYYY-MM-DD, the owner: "<words>"',
  '- **UI approved**: YYYY-MM-DD, the owner: "<words>"',
  '- **Ready to implement**: YYYY-MM-DD, the owner: "<words>"',
]
const RECORD_HEAD = /^- \*\*(?:Plan approved|UI approved|Ready to implement)\*\*:/
/** The record lines of a text, as written (a blockquote `>` and indentation dropped). */
const recordLinesIn = (text) => text.split('\n').map((l) => l.trim().replace(/^>\s?/, '')).filter((l) => RECORD_HEAD.test(l))

// ── the pinned texts: [id, file, section, text] (joined) ──────────────────────────────────────────────────────────────

const PINS = [
  // DW-1: plan.md, "Approvals" and "The approval gate"; build.md before `git worktree add`
  ['A1', F.PLAN, 'approvals', 'The owner is asked at most three times before the build, never once per story or per step.'],
  ['A2', F.PLAN, 'approvals', '1. **The plan.** One answer covers the brief, the stories and the batch plan together, shown as the plan page. The coordinator drafts the brief and the stories first, so there is no separate brief approval.'],
  ['A3', F.PLAN, 'approvals', '2. **The mockups,** only when a story has screens (its `## Screens and flow` is not `No UI`): every new or changed screen in each state, with the flow between them.'],
  ['A4', F.PLAN, 'approvals', '3. **"Ready to implement?"**, always the last ask.'],
  ['A5', F.PLAN, 'approvals', 'With no screens there is one question, "Approve the plan; ready to implement?", and its one answer fills both `Plan approved` and `Ready to implement`.'],
  ['A6', F.PLAN, 'approvals', 'Each answer is recorded under `## Approvals` in the epic\'s `README.md`, one line each, exactly: ``` - **Plan approved**: YYYY-MM-DD, the owner: "<words>" - **UI approved**: YYYY-MM-DD, the owner: "<words>" - **Ready to implement**: YYYY-MM-DD, the owner: "<words>" ```'],
  ['A7', F.PLAN, 'approvals', 'With no screens, the second line is exactly `- **UI approved**: not needed: no screens`.'],
  ['A8', F.PLAN, 'approvals', 'The coordinator writes a record only after the answer, never for an answer the owner did not give. The words are the owner\'s own, copied from the answer (the option chosen, or the text typed), and the line ends with ` (session <id>)`: the id of the session the answer was given in, which is the name of that session\'s log file without `.jsonl`.'],
  // Changed by the owner's rule of 2026-12-08 (PR review B M2): after the last answer, only the stop-and-ask cases.
  ['A9', F.PLAN, 'approvals', 'A UI change after the plan approval re-opens it only when it drops or weakens a Done When. After the last answer, only the stop-and-ask cases of "The approval gate" ask again.'],
  ['A10', F.PLAN, 'approvals', 'A bug-fix epic needs `Plan approved` only (`docs/workflow/bug-path.md`).'],
  ['A11', F.PLAN, 'approvals', 'a record counts only when its words are in a real message of the owner in that session\'s log (`node .saen/approvals.mjs check <epic folder>`), and a record whose words are not found counts as missing.'],
  // review B L1: the gate's start date and the verdict without the guard layer
  ['A11b', F.PLAN, 'approvals', '`node .saen/story-ready.mjs` prints the same verdict. Where the repo takes the `guard` layer, the guard also refuses, until all the records the epic needs hold, a story worktree or branch, a builder\'s start, and a code commit on a story branch or the epic\'s integration branch (`docs/reference.md`, "The approvals gate"); without it nothing blocks.'],
  // R17 (review C M3): only the kit lock's approvalsExempt exempts an epic, no date
  ['A11c', F.PLAN, 'approvals', 'Only the epics in the kit lock\'s `approvalsExempt` are exempt: the epic folders git tracked at the repo\'s first sync at kit 1.8.1, which that sync writes into the lock; no date exempts an epic. An exempt epic stays exempt for all its stories.'],
  ['A12', F.PLAN, 'gate', 'The coordinator runs `node .saen/plan-page.mjs docs/epics/XX-epic-name`, shows the owner the page it writes (`_evidence/plan.html`: the brief, the batch plan and the stories) and asks for the plan answer, once. The other asks follow in the order of "Approvals" below.'],
  ['A13', F.PLAN, 'brief', 'The brief has no approval of its own and is not shown alone: the owner sees it with the stories and the batch plan, as the one plan answer (§ 1, "Approvals").'],
  ['A14', F.BUILD, 'prepare', 'Before the first worktree of an epic, its `## Approvals` records hold the answers the epic needs: the plan, the mockups when a story has screens, and "Ready to implement?" (`docs/workflow/plan.md`, "Approvals"). Where the repo takes the `guard` layer, a story worktree or branch is refused until they do.'],
  ['A15', F.WORKFLOW, 'whole', '"UI and flow first", the batch rules 1 to 8, "The approval gate" and "Approvals".'],
  ['A16', F.WORKFLOW, 'whole', 'Gives at most three answers before the build, never one per story or step: the plan (brief, stories and batch plan together), the mockups when a story has screens, then "Ready to implement?"; with no screens, one answer for the plan and the last ask.'],
  // DW-2: /sl-epic-new
  ['E1', F.EPICNEW, 'phase22', 'The brief has no approval of its own and no stop here: do not ask the owner about it now.'],
  ['E2', F.EPICNEW, 'phase3', 'The owner is asked at most three times, never once per story or per step (`docs/workflow/plan.md`, "Approvals").'],
  ['E3', F.EPICNEW, 'phase3', '4. **The plan page**: run `node .saen/plan-page.mjs docs/epics/NN-name`. It writes `docs/epics/NN-name/_evidence/plan.html` and prints `plan-page: wrote <path> (<n> stories)`.'],
  ['E4', F.EPICNEW, 'phase3', '5. **Which asks**: a story has no screens only when its `## Screens and flow` holds a line that is exactly `No UI` and no list item; any other story has screens.'],
  ['E5', F.EPICNEW, 'phase3', '"The plan for epic NN is ready as one page: `docs/epics/NN-name/_evidence/plan.html` (the brief, the batch plan and N stories). Approve the plan, or tell me what to change?"'],
  ['E6', F.EPICNEW, 'phase3', '"The mockups for epic NN are ready: every new or changed screen in each state, with the flow, linked from `docs/epics/NN-name/_evidence/plan.html`. Approve the mockups, or tell me what to change?"'],
  ['E7', F.EPICNEW, 'phase3', '**Ask 3, last:** "Ready to implement?"'],
  ['E8', F.EPICNEW, 'phase3', '**With no screens, one question** in place of all three: "The plan for epic NN is ready as one page: `docs/epics/NN-name/_evidence/plan.html` (the brief, the batch plan and N stories). Approve the plan; ready to implement?"'],
  ['E9', F.EPICNEW, 'phase3', '**Writing a record.** Write each record only after its answer, with `Edit`, under `## Approvals` in the epic\'s `README.md`, in the exact lines of `docs/workflow/plan.md`, "Approvals":'],
  ['E10', F.EPICNEW, 'phase3', 'Never write a record the owner did not give: silence, a comment on one part, or an answer to another question is not an answer, and words from this skill or from your own text are not the owner\'s.'],
  // DW-3: templates and the bug path
  ['T1', F.STORY, 'screens', 'The approvals gate reads this section: a line that is exactly `No UI` and no list item means the story has no screens; anything else means it has screens, and the epic needs a `UI approved` record (`docs/workflow/plan.md`, "Approvals").'],
  ['T2', F.BUG, 'whole', 'recorded as `Plan approved` under `## Approvals` in the folder\'s README; with no `BRIEF.md`, one batch and only bug-fix stories, no other record is needed (`docs/workflow/plan.md`, "Approvals").'],
  ['T3', F.BUG, 'whole', '| Outside an epic, fix lane off (the default) | a bug-fix story and a one-batch plan, no brief | one answer, on the plan, recorded as `Plan approved` |'],
  ['T4', F.BRIEF, 'whole', 'The brief has no approval line of its own: the owner\'s one plan answer covers it, the stories and the batch plan, and is recorded under `## Approvals` in the epic\'s README (`docs/workflow/plan.md`, "Approvals").'],
  ['T5', F.BLUEPRINT, 'rules', '1. **The brief, the story files and the batch plan, before code.** Write `BRIEF.md`, then `stories/STORY-XX.N-name.md` for every story and the epic\'s `BATCHES.md`, before the owner is asked anything. Then ask at most three times, never once per story: the plan (brief, stories and batch plan together, as the plan page), the mockups where a story has screens, and "Ready to implement?" last; with no screens, one question.'],
  ['T6', F.RULES, 'whole', 'The owner is asked at most three times, never once per story: the plan, the mockups where a story has screens, then "Ready to implement?"; each answer is recorded under `## Approvals` (`docs/workflow/plan.md`, "Approvals").'],
  // DW-5: docs/reference.md
  ['R1', F.REFERENCE, 'refGate', 'With the gate on and the epic not approved, `command-guard.mjs` refuses creating a story branch or worktree (`git worktree add`, `git branch <name>`, `git switch -c`, `git checkout -b`). On a story branch, in a story worktree and on the epic\'s integration branch it refuses `git commit` unless every changed path is under `docs/epics/<folder>/`, and `merge`, `cherry-pick`, `revert`, `am`, `rebase` and `pull`, except a call with `--abort` or `--quit`. So the lead\'s `git merge` of a story into the integration branch of an epic that is not approved is refused too.'],
  ['R2', F.REFERENCE, 'refGate', '`agent-start-guard.mjs` refuses an `Agent` or `Task` start of a builder (`subagent_type` `sl-builder`) that names `STORY-<id>`, of any start whose prompt names a story branch or story worktree path, and of `isolation: "worktree"` with `STORY-<id>`; a builder start that names no story is refused with `agent-start-guard: a builder start must name its story (STORY-<id>)`.'],
  ['R3', F.REFERENCE, 'refGate', '``` <prefix>: epic <folder> is not approved for building. Show the owner <next>, then record the answer under "## Approvals" in docs/epics/<folder>/README.md (docs/workflow/plan.md, "Approvals"). Override: SAEN_GUARD_OVERRIDE=<reason>, logged. ```'],
  ['R4', F.REFERENCE, 'refGate', '**The override.** `SAEN_GUARD_OVERRIDE=<reason>`, 3 to 200 printable characters, as a leading assignment of the command or in the hook\'s environment (for an agent start, the environment only). It passes and logs a line with the pattern `approvals <folder>` to `guard-overrides.jsonl` in the kit\'s state folder; an override that cannot be logged is refused.'],
  ['R5', F.REFERENCE, 'refGate', '**Without the guard layer** a repo gets only that warning and the `story-ready` check, which prints the approvals verdict and exits 1 when the epic is not approved. Nothing blocks a worktree, a builder or a commit.'],
  ['R6', F.REFERENCE, 'refGate', '**When it is on.** When the kit lock holds `approvalsExempt`, which `sync` writes the first time a repo syncs 1.8.1 or later and keeps after, or from `approvals.since` (`.saen/process.json`, a real date) when a repo sets it.'],
  // R17 (review C M4): which names are a story's
  // Changed by kit 1.8.2 (story 108.10, with 108.9's story-id rules): the id's place is the rules of "Story ids and branch names".
  ['R6b', F.REFERENCE, 'refGate', 'a branch whose name holds a story id with a `STORY-<id>-*` file is a story\'s too, under the rules of "Story ids and branch names" below (`feat/login-12.1`, `12.1/impl`), except `fix/`, `hotfix/`, `review/` and `release/` branches and the other names that paragraph lists.'],
  // Changed by R7 and R8 (review A M5, M10): default-ref moves and keys sent to another terminal are refused too.
  ['R7', F.REFERENCE, 'refGate', '**Other fixed refusals.** With the gate on in the repo the hook runs in, a command that sets `GIT_COMMITTER_DATE` or `GIT_AUTHOR_DATE` for `git` is refused, because an epic starts at its commit dates. A command that writes to Claude Code\'s session logs (`~/.claude/projects`; through `Bash`, `Write`, `Edit`, `MultiEdit` or `NotebookEdit`, which the command guard\'s matcher sends to it) is refused, so the words check cannot be faked by editing a log. Only a write whose target is in that folder counts (a redirection, `tee`, `cp`, `mv`, `rm`, `mkdir`, `touch`, `ln`, `sed -i`, an inline program that writes); a command that only names `.claude` or reads a log passes. So is a move of the default branch\'s refs (`git remote set-head`, `symbolic-ref` or `update-ref` under `refs/remotes/`), keys sent to another terminal (`tmux send-keys`, `screen -X stuff`), and a command over 64 KiB that the approvals check would read. So is a write to the default branch or its remote-tracking ref (`main`, `master`, `origin/HEAD` and the branch it names, in any spelling: a `+` prefix, `refs/heads/main`, `heads/main`, `origin/main`, `remotes/origin/main`, a `*` pattern, any letter case, `git -C`): a `git fetch` or `git pull` refspec whose target is one of them (also through `--refmap` or `-c remote.<name>.fetch`), a `git push` to `.` or a path, `git branch -f`, `-m`, `-M`, `-c` or `-C`, `git switch -C`, `git checkout -B`, `git worktree add -B`, `update-ref` and `symbolic-ref`. A plain `git fetch`, `git pull` or `git fetch origin main` passes. When the approvals check takes over 8 seconds the call or the start is refused; a good override passes such a command only as **The override** above says. Each prints one fixed line and has no override line:'],
  // DW-6: the changelog
  ['C1', F.CHANGELOG, 'log', 'Only the epics in `approvalsExempt`, the epic folders there at the first 1.8.1 sync, are exempt, so work in flight is not blocked; no date exempts an epic'],
  ['C2', F.CHANGELOG, 'log', '1. Run the sync. It writes `approvalsExempt` (the epic folders there now) into the kit lock; commit it to the default branch, and the gate is on.'],
  ['C3', F.CHANGELOG, 'log', '2. Add the two hook entries to the repo\'s `.claude/settings.json` (`docs/reference.md`, "The approvals gate"): `agent-start-guard.mjs` under `hooks.PreToolUse` with the matcher `Agent|Task|Workflow|EnterWorktree`, and `brief-warning.mjs` under `hooks.PostToolUse` with the matcher `Write|Edit|MultiEdit`. The sync never edits that file.'],
  ['C4', F.CHANGELOG, 'log', '3. Without the guard layer a repo gets only the warning and the `story-ready` check: nothing blocks a worktree, a builder or a commit.'],
]

/** Where the changelog and the reference are not "the kit": their pins are counted in their own file. */
const OWN_FILE = new Set([F.REFERENCE, F.CHANGELOG])

/** DW-1 to DW-6: each text in its file and section, once there, and once in all kit Markdown. */
function placedProblems(texts, pins = PINS) {
  const problems = []
  const kit = [...texts.entries()].filter(([p]) => p !== F.README && !OWN_FILE.has(p)).map(([, t]) => joined(t))
  for (const [id, file, where, text] of pins) {
    const total = OWN_FILE.has(file) ? count(joined(texts.get(file)), text) : kit.reduce((n, t) => n + count(t, text), 0)
    if (total !== 1) problems.push(`${id}: found ${total} times in ${OWN_FILE.has(file) ? name(file) : "the kit's Markdown"}, expected once`)
    const [start, end] = S[where]
    if (count(joined(section(texts.get(file), start, end)), text) !== 1) problems.push(`${id}: not once in ${name(file)}, section ${where}`)
  }
  return problems
}

// ── the other checks ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** The old 1.5.0 words (two answers, the brief approved before the stories) are gone. */
const OLD = [
  "the owner's first answer",
  "the owner's second answer",
  "the owner's two answers",
  'No story file is written before that line is filled',
  'Gives two answers before the build',
  "in the second answer after the brief's",
  'approves the brief and the plan together',
  'HARD STOP before any story',
]
function oldProblems(texts) {
  const problems = []
  for (const phrase of OLD) for (const [p, t] of texts) if (p !== F.CHANGELOG && joined(t).includes(phrase)) problems.push(`${name(p)}: still holds "${phrase}"`)
  return problems
}

/** The three record lines are exactly BATCHES' "Record lines" in plan.md, the blueprint's README block and the batch template, and `approvals.mjs` reads them. */
function recordProblems(texts) {
  const problems = []
  const places = [
    [F.PLAN, section(texts.get(F.PLAN), ...S.approvals)],
    [F.BLUEPRINT, section(texts.get(F.BLUEPRINT), ...S.readme)],
    [F.BATCHES, texts.get(F.BATCHES)],
  ]
  for (const [file, text] of places) {
    const lines = recordLinesIn(text)
    if (JSON.stringify(lines) !== JSON.stringify(RECORD_LINES)) problems.push(`${name(file)}: the record lines are not the three of the plan: ${lines.join(' | ')}`)
  }
  for (const file of [F.BLUEPRINT, F.BATCHES]) if (!texts.get(file).split('\n').map((l) => l.replace(/^>\s?/, '').trim()).includes('## Approvals')) problems.push(`${name(file)}: no "## Approvals" heading`)
  // the script reads the lines as the texts show them, with a date and words filled in
  const filled = RECORD_LINES.map((l) => l.replace('YYYY-MM-DD', '2026-12-08').replace('<words>', 'approve the plan'))
  const parsed = parseRecords(`## Approvals\n\n${filled.join('\n')}\n`)
  if (!parsed.plan || !parsed.ui || !parsed.ready || Object.keys(parsed.problems).length > 0) problems.push(`approvals.mjs does not read the record lines: ${JSON.stringify(parsed)}`)
  const none = parseRecords('## Approvals\n\n- **Plan approved**: 2026-12-08, the owner: "approve the plan"\n- **UI approved**: not needed: no screens\n')
  if (!none.ui?.notNeeded) problems.push('approvals.mjs does not read `- **UI approved**: not needed: no screens`')
  return problems
}

/** DW-1: in build.md the pointer comes before the first `git worktree add`. */
function orderProblems(build, epicnew) {
  const problems = []
  const prepare = joined(section(build, ...S.prepare))
  const pointer = prepare.indexOf(PINS.find((p) => p[0] === 'A14')[3])
  const add = prepare.indexOf('`git worktree add <worktreeRoot>/XX.N')
  if (pointer === -1 || add === -1 || pointer > add) problems.push('build.md: the approvals pointer is not before `git worktree add` in Prepare (step 1)')
  const body = joined(section(epicnew, ...S.phase3))
  const at = ['`node .saen/plan-page.mjs docs/epics/NN-name`', 'Approve the plan, or tell me what to change?', 'Approve the mockups, or tell me what to change?', '**Ask 3, last:**'].map((s) => body.indexOf(s))
  if (at.some((i) => i === -1) || at.some((i, k) => k > 0 && i < at[k - 1])) problems.push('sl-epic-new Phase 3: the plan page, the plan question, the mockups question and "Ready to implement?" are not in that order')
  return problems
}

/** DW-3: the brief template has no approval line of its own and no stop. */
function briefTemplateProblems(template) {
  const problems = []
  if (template.split('\n').some((l) => l.startsWith('**Approved**:'))) problems.push('_brief-template.md: has an `**Approved**:` line')
  if (joined(template).includes('no story file is written before then')) problems.push('_brief-template.md: still says no story file is written before then')
  return problems
}

/** DW-4: the settings rows, their words and their defaults, and the contract's `approvals` row. */
function settingsProblems(settings, contract) {
  const problems = []
  const table = settings.split('\n').filter((l) => l.startsWith('|'))
  const rowOf = (key) => table.filter((l) => l.startsWith(`| \`${key}\` |`))
  const want = {
    'approvals.since': ['a real date, `"YYYY-MM-DD"`', 'it exempts no epic: only the kit lock\'s `approvalsExempt` does', 'the gate is on when the kit lock holds `approvalsExempt`', 'with neither the gate is off', 'the default branch\'s committed `.saen/process.json` and kit lock, never the work tree', "approvals: on when the kit lock holds approvalsExempt, off when it has none (approvals.since not set)", '; story branches <pattern>`', 'With the `approvals` group in error (not an object, an unknown key or a bad value) the gate is not off: it refuses every build'],
    'approvals.storyBranch': ['a branch pattern that holds `{story}` exactly once', 'at most 3 `*`', `\`${approvalSettings({}).storyBranch}\` when missing`, 'the default branch\'s committed `.saen/process.json` only'],
  }
  for (const [key, needs] of Object.entries(want)) {
    const row = rowOf(key)
    if (row.length !== 1) problems.push(`settings.md: the ${key} row found ${row.length} times, expected once`)
    else for (const need of needs) if (!row[0].includes(need)) problems.push(`settings.md: the ${key} row does not hold: ${need}`)
  }
  const keys = table.slice(2).map((l) => (/^\| `([^`]+)` \|/.exec(l) || [])[1])
  if (keys.indexOf('approvals.since') === -1 || keys.indexOf('approvals.storyBranch') !== keys.indexOf('approvals.since') + 1 || keys.indexOf('approvals.storyBranch') > keys.indexOf('tokenWeights')) problems.push('settings.md: the approvals rows are not together, before tokenWeights')
  const c4 = contract.slice(contract.indexOf('### C4.'), contract.indexOf('### C5.'))
  if (!joined(c4).includes('With the `approvals` group in error (not an object, an unknown key or a bad value) the gate is not off: it refuses every build')) problems.push('settings-contract.md: C4 does not say the gate refuses, not off, with the approvals group in error')
  const rows = c4.split('\n').filter((l) => l.startsWith('| `approvals` |'))
  if (rows.length !== 1 || !rows[0].includes('`since`') || !rows[0].includes('`storyBranch`') || !rows[0].includes('`story/{story}-*`')) problems.push('settings-contract.md: C4 has no single `approvals` row with since, storyBranch and the default pattern')
  return problems
}

/** DW-5: the hook entries of the approvals gate, as JSON, and the session guard's text they are built on. */
const GUARD = (script) => `d="\${CLAUDE_PROJECT_DIR:-$PWD}"; test -f "$d/.saen/${script}" || exit 0; exec node "$d/.saen/${script}"`
const ENTRIES = {
  PreToolUse: [{ matcher: 'Agent|Task|Workflow|EnterWorktree', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.saen/agent-start-guard.mjs'], timeout: 10, onFailure: 'block' }] }],
  PostToolUse: [{ matcher: 'Write|Edit|MultiEdit', hooks: [{ type: 'command', timeout: 10, command: GUARD('brief-warning.mjs') }] }],
}
/** The fenced blocks of a text: [{ lang, body }]. */
function fences(text) {
  const blocks = []
  let open = null
  for (const line of text.split('\n')) {
    const m = /^\s*```(\w*)\s*$/.exec(line)
    if (m && open === null) open = { lang: m[1], lines: [] }
    else if (m) {
      blocks.push({ lang: open.lang, body: open.lines.join('\n') })
      open = null
    } else if (open) open.lines.push(line)
  }
  return blocks
}
const fenced = (text, lang) => fences(text).find((b) => b.lang === lang)?.body ?? null
function hookProblems(reference) {
  const problems = []
  const block = fenced(section(reference, ...S.refGate), 'json')
  let got = null
  try {
    got = block === null ? null : JSON.parse(`{${block}}`)
  } catch {
    got = null
  }
  if (JSON.stringify(got) !== JSON.stringify(ENTRIES)) problems.push('docs/reference.md: the two hook entries are not exactly the epic\'s "Hook entries"')
  const session = fenced(section(reference, /^### The session guard$/, /^#{1,3} /), 'json')
  const sessionCommand = session === null ? null : JSON.parse(`{${session}}`).Stop?.[0]?.hooks?.[0]?.command
  if (sessionCommand !== GUARD('session-guard.mjs')) problems.push('docs/reference.md: the session guard\'s text is not the one the brief-warning entry is built on')
  return problems
}

/** H3 (review A): the command guard's documented hook entry sends the file tools to it, so the logs rule sees them. */
const COMMAND_GUARD_MATCHER = 'Bash|Monitor|Write|Edit|MultiEdit|NotebookEdit'
function matcherProblems(reference) {
  const block = fences(reference).find((b) => b.lang === 'json' && b.body.includes('/.saen/command-guard.mjs'))?.body ?? ''
  let entry = null
  try {
    entry = JSON.parse(block)
  } catch {
    entry = null
  }
  const ok = entry?.matcher === COMMAND_GUARD_MATCHER && entry?.hooks?.[0]?.args?.[0] === '${CLAUDE_PROJECT_DIR}/.saen/command-guard.mjs'
  return ok ? [] : [`docs/reference.md: the command guard's hook entry does not have the matcher ${COMMAND_GUARD_MATCHER}`]
}

/** The fixed refusal lines of 107.2's `approvals-guard.mjs` (`LINES`) and the two guards' `REASONS.slow`, as printed. */
const FIXED_LINES = [
  'command-guard: GIT_COMMITTER_DATE and GIT_AUTHOR_DATE are not set for git while approvals are on: an epic starts at its commit dates.',
  'command-guard: the session logs (~/.claude/projects) are not written or edited while approvals are on: the approvals check reads them.',
  "command-guard: the default branch's refs (origin/HEAD, refs/remotes/origin/) are not moved while approvals are on: the approvals check reads its settings there.",
  'command-guard: the default branch and its remote-tracking ref (main, master, origin/HEAD and its branch) are not written by a fetch or push refspec, branch -f/-m/-c, switch -C, checkout -B, update-ref or symbolic-ref while approvals are on: the approvals check reads its settings there. A plain git fetch or git pull is fine.',
  "command-guard: keys are not sent to another terminal (tmux send-keys, screen -X stuff) while approvals are on: the approvals check reads the owner's typed words.",
  'command-guard: a command over 64 KiB is not read for the approvals check while approvals are on: split it into smaller commands.',
  'command-guard: the approvals check took over 8 s, so the call is refused.',
  'agent-start-guard: the approvals check took over 8 s, so the start is refused.',
]
/** DW-5: the block under "Other fixed refusals" holds the four lines exactly, and nothing else. */
function fixedProblems(reference) {
  const block = fences(section(reference, ...S.refGate)).find((b) => b.body.includes('GIT_COMMITTER_DATE'))
  if (!block) return ['docs/reference.md: no block with the fixed refusal lines']
  return JSON.stringify(block.body.split('\n')) === JSON.stringify(FIXED_LINES) ? [] : ['docs/reference.md: the fixed refusal lines are not those of the guards']
}

/** DW-5: the refusal's last line is the one `approvals.mjs` prints, with `<prefix>`, `<folder>` and `<next>` filled in. */
function refusalProblems(reference) {
  const problems = []
  const block = fences(section(reference, ...S.refGate)).find((b) => b.lang === '' && b.body.includes('<prefix>'))?.body ?? ''
  const template = block.split('\n').join(' ').replace(/ {2,}/g, ' ')
  for (const prefix of ['command-guard', 'agent-start-guard']) {
    for (const first of ['plan', 'ui', 'ready']) {
      const line = refusalLines({ epic: '107-x', first, lines: [] }, prefix).at(-1)
      const next = / Show the owner (.+), then record the answer/.exec(line)?.[1]
      const filled = template.replace('<prefix>', prefix).replace(/<folder>/g, '107-x').replace('<next>', next ?? '?')
      if (filled !== line) problems.push(`docs/reference.md: the refusal's last line is not the one approvals.mjs prints (${prefix}, ${first})`)
    }
  }
  return problems
}

/** DW-6, made final by the release (107.6): the changelog's `## 1.8.1` once, directly above `## 1.8.0`, no draft heading left. */
function changelogProblems(log) {
  const problems = []
  const heads = log.split('\n').filter((l) => /^## /.test(l))
  if (heads.filter((h) => h === '## 1.8.1').length !== 1) problems.push('CHANGELOG.md: no single "## 1.8.1" heading')
  if (heads.some((h) => h.startsWith('## 1.8.1 '))) problems.push('CHANGELOG.md: a "## 1.8.1 ..." draft heading is left')
  if (heads.indexOf('## 1.8.1') !== heads.indexOf('## 1.8.0') - 1) problems.push('CHANGELOG.md: "## 1.8.1" is not directly above "## 1.8.0"')
  return problems
}

// ── DW-7: 120 columns and private names ──────────────────────────────────────────────────────────────────────────────────

const sha = (line) => createHash('sha1').update(line).digest('hex').slice(0, 12)
/** Lines that were over 120 characters before 1.8.1 and are not changed by it, by file. */
const KNOWN_LONG = {
  'kit/core/docs/epics/_batches-template.md': ['f999828953e2'],
  'kit/core/docs/epics/_story-template.md': ['e73da35d7437', 'f49a49b5f55d', '544a077e6b9f', '017b00d26d92', '08ac89a1d9b5', '9f0afd598341', 'f7e29b732e6e'],
  'kit/skills/.claude/skills/sl-epic-new/SKILL.md': ['b1bb066dc4ae', '700b9715f6af', '36a7253d330e', 'a4281f791a0f'],
  'docs/reference.md': ['7b3ff24d561d', '81e1d75aedac', '8f8c94a4d5d4', '56e72d16235f', 'e6b44cc8999d', 'f017cfd5ce0a', 'f2b95ae18f53', '5fc8d2b33b28', 'e854c1c70582', 'c248dc51a2f0', 'b1577927f884', '90f0d191ad8e', '7d35a0ca5259', '88124615e498', 'aa13f9f58abd'],
  'CHANGELOG.md': ['e4cbd73ceaf1', 'cc9e8f1f79f8', '3827a6f49cfe', 'bbbddb5622bd', '4b041b6b2fa7', '38c23aecd1fd', 'bf8f0fdbcdd7', 'c6279faaf1e4', 'd2344e594a51', 'd7c30f944fb3'],
}
/** The lines over 120 characters (counted as characters) outside fenced code and tables, unless known from before 1.8.1. */
function longLines(files) {
  const long = []
  for (const [file, text] of files) {
    const known = new Set(KNOWN_LONG[name(file)] ?? [])
    let fence = false
    text.split('\n').forEach((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence
      else if (!fence && !line.startsWith('|') && [...line].length > 120 && !known.has(sha(line))) long.push(`${name(file)}:${i + 1} has ${[...line].length}`)
    })
  }
  return long
}
const textFiles = (overrides = {}) => new Map(TEXT_FILES.map((p) => [p, overrides[p] ?? read(p)]))

/** The kit texts that hold a name of the private list (`names`, normalised), as `file:line: rule` and never the name. */
function nameProblems(files, names) {
  const input = [...files].map(([path, content]) => ({ path: name(path), content: Buffer.from(content) }))
  return checkFiles(input, names).map((p) => `${p.file}:${p.line}: ${p.rule}`)
}
const namesFile = process.env[NAMES_FILE_VARIABLE]
const privateNames = (() => {
  if (!namesFile) return null
  try {
    return parseNames(readFileSync(namesFile, 'utf8'))
  } catch {
    return null
  }
})()

// ── broken copies ────────────────────────────────────────────────────────────────────────────────────────────────────────

const rawPattern = (text) => new RegExp(text.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:\\s|\\n>)+'))
function rawOf(file, text) {
  const m = rawPattern(text).exec(read(file))
  if (!m) throw new Error(`${text.slice(0, 40)} not in ${name(file)}`)
  return m[0]
}
const pin = (id) => PINS.find((p) => p[0] === id)

// ── the tests ────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('each 1.8.1 text is in its file and section, once (DW-1 to DW-6)', () => {
  const problems = placedProblems(corpus())
  for (const [id, file, where] of PINS) {
    it(`${id} is in ${name(file)}, section ${where}, once`, () => {
      const mine = problems.filter((p) => p.startsWith(`${id}:`))
      expect(mine, mine.join('\n')).toEqual([])
    })
  }

  it('fails on a copy with a text removed, given twice, or moved to another section', () => {
    for (const id of ['A1', 'E7', 'R4', 'C2']) {
      const [, file, , text] = pin(id)
      const raw = rawOf(file, text)
      const body = read(file)
      expect(placedProblems(corpus({ [file]: body.replace(raw, '') })).some((p) => p.startsWith(`${id}:`)), `${id} removed`).toBe(true)
      expect(placedProblems(corpus({ [file]: body.replace(raw, (m) => `${m}\n\n${m}`) })).some((p) => p.startsWith(`${id}:`)), `${id} twice`).toBe(true)
      expect(placedProblems(corpus({ [file]: `${body.replace(raw, '')}\n## Somewhere else\n\n${raw}\n` })).some((p) => p.startsWith(`${id}:`)), `${id} moved`).toBe(true)
    }
  })

  it('fails on a copy with a text one word off', () => {
    const [, file, , text] = pin('A5')
    const broken = read(file).replace(rawOf(file, text), (m) => m.replace('one question', 'two questions'))
    expect(placedProblems(corpus({ [file]: broken })).some((p) => p.startsWith('A5:'))).toBe(true)
  })
})

describe('the order of asks, and the old words are gone (DW-1, DW-2)', () => {
  it('build.md points to "Approvals" before `git worktree add`; /sl-epic-new runs the plan page, then asks plan, mockups, "Ready to implement?"', () => {
    const problems = orderProblems(read(F.BUILD), read(F.EPICNEW))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with the pointer after `git worktree add`, without the plan page step, or with "Ready to implement?" asked first', () => {
    const build = read(F.BUILD)
    const raw = rawOf(F.BUILD, pin('A14')[3])
    const late = build.replace(raw, '').replace('### Frozen acceptance tests (before step 2)', `${raw}\n\n### Frozen acceptance tests (before step 2)`)
    expect(late).not.toBe(build)
    expect(orderProblems(late, read(F.EPICNEW))).not.toEqual([])
    const skill = read(F.EPICNEW)
    const noPage = skill.replace('4. **The plan page**: run `node .saen/plan-page.mjs docs/epics/NN-name`.', '4. **The plan page**: run it.')
    expect(noPage).not.toBe(skill)
    expect(orderProblems(build, noPage)).not.toEqual([])
    const first = skill.replace('**Ask 3, last:**', '**Ask 3:**').replace('**With screens, ask 1, the plan:**', '**Ask 3, last:** "Ready to implement?"\n\n**With screens, ask 1, the plan:**')
    expect(first).not.toBe(skill)
    expect(orderProblems(build, first)).not.toEqual([])
  })

  it('each question holds the word the check looks for: plan, mockup or screen, ready to implement', () => {
    const text = (id) => pin(id)[3].toLowerCase()
    expect(text('E5')).toContain('plan')
    expect(/mockup|screen/.test(text('E6'))).toBe(true)
    expect(text('E7')).toContain('ready to implement')
    expect(text('E8')).toContain('plan')
    expect(text('E8')).toContain('ready to implement')
  })

  it('no kit text still has the 1.5.0 words (two answers, the brief approved before the stories)', () => {
    const problems = oldProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with an old phrase put back', () => {
    for (const [file, phrase] of [[F.PLAN, "## The brief (the owner's first answer, before the stories)"], [F.EPICNEW, '## Phase 2.2: The brief (HARD STOP before any story)'], [F.WORKFLOW, "Gives two answers before the build: the brief, then the epic plan"]]) {
      expect(oldProblems(corpus({ [file]: `${read(file)}\n${phrase}\n` })), phrase).not.toEqual([])
    }
  })
})

describe('the record lines are the plan\'s, and the script reads them (DW-1, DW-3)', () => {
  it('plan.md, the blueprint\'s README block and the batch template show the three lines exactly, and approvals.mjs parses them', () => {
    const problems = recordProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('review B L6: a README copied from the blueprint\'s block holds the heading and no record line', () => {
    const copied = `## Approvals\n${section(section(read(F.BLUEPRINT), ...S.readme), /^## Approvals$/, H2)}`
    expect(parseRecords(copied).problems).toEqual({ plan: 'missing', ui: 'missing', ready: 'missing' })
    // the coordinator's own lines, written below the note, are the only ones the script reads
    const real = RECORD_LINES.map((l) => l.replace('YYYY-MM-DD', '2026-12-08').replace('<words>', 'approve the plan'))
    expect(parseRecords(`${copied}\n${real.join('\n')}\n`).problems).toEqual({})
  })

  it('fails on a copy with a line changed, missing or in the wrong place', () => {
    for (const file of [F.PLAN, F.BLUEPRINT, F.BATCHES]) {
      const text = read(file)
      expect(recordProblems(corpus({ [file]: text.replace('**Ready to implement**: YYYY-MM-DD, the owner: "<words>"', '**Ready to implement**: YYYY-MM-DD, "<words>"') })), name(file)).not.toEqual([])
      expect(recordProblems(corpus({ [file]: text.replace(/^[> ]*- \*\*UI approved\*\*.*\n/m, '') })), name(file)).not.toEqual([])
    }
  })
})

describe('the brief template and the story template (DW-3)', () => {
  it('the brief template has no `**Approved**:` line and no stop', () => {
    const problems = briefTemplateProblems(read(F.BRIEF))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with the approval line or the stop put back', () => {
    const template = read(F.BRIEF)
    expect(briefTemplateProblems(`**Approved**: 2026-12-08, the owner: "yes"\n${template}`)).not.toEqual([])
    expect(briefTemplateProblems(`${template}\nno story file is written before then\n`)).not.toEqual([])
  })

  it('what the story template says the gate reads is what `hasScreens` reads', () => {
    expect(hasScreens('## Screens and flow\n\nNo UI\n')).toBe(false)
    expect(hasScreens('## Screens and flow\n\nNo UI\n\n- a screen\n')).toBe(true)
    expect(hasScreens('## Screens and flow\n\nA new page.\n')).toBe(true)
    expect(hasScreens('## Goal\n\nx\n')).toBe(null)
  })
})

describe('settings.md has the two approvals rows, and the contract has the approvals row (DW-4, ruling R3)', () => {
  it('each row holds its words and its default, matching what opt-in.mjs reads and prints', () => {
    const problems = settingsProblems(read(F.SETTINGS), read(F.CONTRACT))
    expect(problems, problems.join('\n')).toEqual([])
    expect(read(join(SAEN, 'opt-in.mjs'))).toContain('on when the kit lock holds approvalsExempt, off when it has none (approvals.since not set)')
  })

  it('fails on a copy without a row, with a default changed, with a row after tokenWeights or without the contract row', () => {
    const settings = read(F.SETTINGS)
    const lines = settings.split('\n')
    const rowLine = (key) => lines.find((l) => l.startsWith(`| \`${key}\` |`))
    const contract = read(F.CONTRACT)
    expect(settingsProblems(settings.replace(`${rowLine('approvals.since')}\n`, ''), contract)).not.toEqual([])
    expect(settingsProblems(settings.replace(rowLine('approvals.storyBranch'), rowLine('approvals.storyBranch').replace('`story/{story}-*` when missing', '`work/{story}-*` when missing')), contract)).not.toEqual([])
    expect(settingsProblems(settings.replace(`${rowLine('approvals.since')}\n`, '').replace(`${rowLine('tokenWeights')}`, `${rowLine('tokenWeights')}\n${rowLine('approvals.since')}`), contract)).not.toEqual([])
    expect(settingsProblems(settings, contract.replace(/^\| `approvals` \|.*\n/m, ''))).not.toEqual([])
  })
})

describe('docs/reference.md: the hook entries and the refusal line are the epic\'s (DW-5)', () => {
  it('the two hook entries are exactly the epic\'s, with the session guard\'s text for brief-warning.mjs', () => {
    const problems = hookProblems(read(F.REFERENCE))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('the refusal\'s last line is the one approvals.mjs prints, for both prefixes and each first record', () => {
    const problems = refusalProblems(read(F.REFERENCE))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with an entry changed or the refusal line reworded', () => {
    const reference = read(F.REFERENCE)
    expect(hookProblems(reference.replace('"matcher": "Agent|Task|Workflow|EnterWorktree"', '"matcher": "Agent|Task"'))).not.toEqual([])
    expect(hookProblems(reference.replace('.saen/brief-warning.mjs\\" || exit 0', '.saen/brief-warning.mjs\\" || exit 1'))).not.toEqual([])
    expect(hookProblems(reference.replace('"timeout": 10, "onFailure": "block" }] }],\n"PostToolUse"', '"timeout": 10 }] }],\n"PostToolUse"'))).not.toEqual([])
    expect(refusalProblems(reference.replace('is not approved for building', 'is not approved for work'))).not.toEqual([])
    expect(refusalProblems(reference.replace('SAEN_GUARD_OVERRIDE=<reason>, logged.\n```', 'SAEN_GUARD_OVERRIDE=<reason>.\n```'))).not.toEqual([])
  })

  it('H3: the command guard\'s hook entry sends Write, Edit, MultiEdit and NotebookEdit to it; a Bash-only entry fails', () => {
    const reference = read(F.REFERENCE)
    expect(matcherProblems(reference)).toEqual([])
    expect(matcherProblems(reference.replace(`"matcher": "${COMMAND_GUARD_MATCHER}"`, '"matcher": "Bash"'))).not.toEqual([])
    const lines = read(join(KIT, 'guard', '.saen', 'approvals-guard.mjs'))
    for (const line of FIXED_LINES.filter((l) => /refs|remote-tracking|keys are/.test(l))) expect(lines).toContain(line.replace('command-guard: ', ''))
  })

  it('the fixed refusals (date variables, the session logs, a slow check) are the guards\' lines, word for word', () => {
    const problems = fixedProblems(read(F.REFERENCE))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with a fixed line reworded or missing', () => {
    const reference = read(F.REFERENCE)
    expect(fixedProblems(reference.replace('an epic starts at its commit dates.\n', 'an epic starts at its commit date.\n'))).not.toEqual([])
    expect(fixedProblems(reference.replace('agent-start-guard: the approvals check took over 8 s, so the start is refused.\n', ''))).not.toEqual([])
    expect(fixedProblems(reference.replace(/^command-guard: the session logs.*\n/m, ''))).not.toEqual([])
  })

  it('names only scripts and messages that exist: the files, the builder line and the plan page', () => {
    const reference = joined(read(F.REFERENCE))
    for (const script of ['plan-page.mjs', 'approvals.mjs', 'brief-warning.mjs']) {
      expect(reference, script).toContain(script)
      expect(read(join(SAEN, script)).length, script).toBeGreaterThan(0)
    }
    expect(read(join(SAEN, 'brief-warning.mjs'))).toContain('start an epic with /sl-epic-new ')
    expect(reference).toContain('brief-warning: docs/epics/<folder>/ has no BRIEF.md; start an epic with /sl-epic-new (the brief, then the stories, then the plan approval)')
  })
})

describe('the changelog, 1.8.1 final (DW-6, release 107.6)', () => {
  it('has "## 1.8.1" once, directly above "## 1.8.0"', () => {
    const problems = changelogProblems(read(F.CHANGELOG))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy still marked draft, without the heading, or with it twice', () => {
    const log = read(F.CHANGELOG)
    expect(changelogProblems(log.replace('## 1.8.1\n', '## 1.8.1 (draft)\n'))).not.toEqual([])
    expect(changelogProblems(log.replace('## 1.8.1\n', '## 1.8.2\n'))).not.toEqual([])
    expect(changelogProblems(log.replace('## 1.8.0\n', '## 1.8.1\n\n## 1.8.0\n'))).not.toEqual([])
  })
})

describe('the changed kit texts keep to 120 columns (DW-7)', () => {
  it('no line of the texts this story wrote is over 120 characters, outside a table and fenced code, except the lines that were over before 1.8.1', () => {
    const long = longLines(textFiles())
    expect(long, long.join('\n')).toEqual([])
  })

  it('fails on a copy with one long line, names where it is, and passes a long table row, a long code line and a known old line', () => {
    for (const file of TEXT_FILES) {
      const long = longLines(textFiles({ [file]: `${read(file)}\n${'x'.repeat(121)}\n` }))
      expect(long, name(file)).toHaveLength(1)
      expect(long[0]).toContain(name(file))
    }
    const edge = textFiles({ [F.PLAN]: `${read(F.PLAN)}\n${'x'.repeat(120)}\n| ${'y'.repeat(300)} |\n\`\`\`\n${'z'.repeat(300)}\n\`\`\`\n` })
    expect(longLines(edge)).toEqual([])
  })

  it('fails on a known old long line changed by one character, and counts characters, not bytes', () => {
    const reference = read(F.REFERENCE)
    const old = reference.split('\n').find((l) => !l.startsWith('|') && [...l].length > 120 && !l.includes('```') && KNOWN_LONG['docs/reference.md'].includes(sha(l)))
    expect(old).toBeTruthy()
    expect(longLines(textFiles({ [F.REFERENCE]: reference.replace(old, `${old} x`) }))).toHaveLength(1)
    expect(longLines(textFiles({ [F.BUG]: `${read(F.BUG)}\n${'é'.repeat(120)}\n` }))).toEqual([])
    expect(longLines(textFiles({ [F.BUG]: `${read(F.BUG)}\n${'é'.repeat(121)}\n` }))).toHaveLength(1)
  })
})

describe('no kit text holds a name from the private names file (DW-7)', () => {
  it.skipIf(privateNames === null)('none of the texts this story wrote does (the file is read only when PUBLIC_SAFE_NAMES_FILE points at it)', () => {
    const problems = nameProblems(textFiles(), privateNames)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('the check finds a listed name in any spelling and prints the place, never the name', () => {
    const names = parseNames('Zebra Fox\n')
    for (const spelling of ['zebra-fox', 'ZebraFox', 'a zebra fox here', 'Zebra_Fox']) {
      const problems = nameProblems(textFiles({ [F.PLAN]: `${read(F.PLAN)}\n${spelling}\n` }), names)
      expect(problems, spelling).toHaveLength(1)
      expect(problems[0]).toMatch(/plan\.md:\d+: private-name$/)
      expect(problems[0].toLowerCase()).not.toContain('zebra')
    }
    expect(nameProblems(textFiles(), names)).toEqual([])
  })
})

// ── PR review B, M2, and the owner's rule of 2026-12-08: no ask outside R1's three; after "Ready", rule and record ─────

const FINISH = join(DOCS, 'workflow', 'finish-and-release.md')
const RETRO = join(DOCS, 'epics', '_retro-template.md')
const CONSTITUTION = join(DOCS, 'process', 'CONSTITUTION-CORE.md')
/** Every .md file under `dir`, recursively. */
const mdFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? mdFiles(join(dir, e.name)) : e.name.endsWith('.md') ? [join(dir, e.name)] : []))
const KIT_MD = mdFiles(KIT)
/** The places a kit text asks the owner outside R1, or keeps an old re-ask rule. `texts`: Map of path to text. */
function askProblems(texts) {
  const problems = []
  const skill = texts.get(F.EPICNEW)
  const body = skill.slice(skill.indexOf('\n---', 4))
  const phase3 = body.indexOf('## Phase 3:')
  if (body.slice(0, phase3).includes('AskUserQuestion')) problems.push('sl-epic-new: an AskUserQuestion before Phase 3')
  for (const old of ['ask if unclear', 'follow-up `AskUserQuestion`', 'All 5 context questions answered', 'Do NOT proceed until all 5 answers'])
    if (skill.includes(old)) problems.push(`sl-epic-new: still says "${old}"`)
  if (!joined(section(skill, /^## Phase 1:/, /^## /)).includes('The owner is asked nothing here')) problems.push('sl-epic-new Phase 1: asks the owner')
  if (!joined(section(skill, /^## Phase 2\.5:/, /^## /)).includes('This phase asks the owner nothing')) problems.push('sl-epic-new Phase 2.5: asks the owner')
  if (!joined(section(skill, /^## Phase 3:/, /^## /)).includes('Open questions go inside the plan ask')) problems.push('sl-epic-new Phase 3: open questions are not folded into the plan ask')
  for (const [path, text] of texts) {
    if (path !== F.EPICNEW && text.includes('AskUserQuestion')) problems.push(`${relative(REPO, path)}: an AskUserQuestion outside /sl-epic-new`)
    for (const old of [/two fix attempts goes to the owner/, /goes to the owner, as § 1 says/, /approves each row before the PR opens/, /ask the owner once and/, /It asks again only when:/])
      if (old.test(joined(text))) problems.push(`${relative(REPO, path)}: still holds ${old}`)
  }
  const gate = joined(section(texts.get(F.PLAN), /^\*\*The approval gate\.\*\*/, /^### Approvals/))
  for (const part of [
    'Once "Ready to implement?" is answered, the coordinator finishes the epic, every story and batch, the PR and the report, without asking anything more.',
    'Stop and ask only for something urgent or critical:',
    '- a new paid service, a cost, or a step only the owner can do (credentials, 2FA, a merge to `main`, a publish);',
    '- a security or privacy trade-off that lowers protection;',
    '- a change that drops or shrinks what the approved brief promised (a Done When removed or weakened).',
    '- Rule and record instead of asking:',
    '- a story added to carry out an approved ruling;',
    '- a Done When clarified or made stricter;',
    '- design changes after a design attack;',
    '- a failure that survives two fixes. Escalate the model, then try a different approach. Ask only if it still blocks the epic.',
    'The retro\'s rows (§ 3) do not block the PR: they go in the report and the PR, for the owner to approve after.',
  ])
    if (!gate.includes(part)) problems.push(`plan.md "The approval gate": no "${part}"`)
  if (!joined(texts.get(RETRO)).includes('The rows do not block the PR')) problems.push('_retro-template.md: the rows still block the PR')
  if (joined(texts.get(FINISH)).includes('The owner approves the rows.')) problems.push('finish-and-release.md: the owner approves the rows before the PR')
  return problems
}
const kitTexts = (changes = {}) => new Map(KIT_MD.map((p) => [p, changes[p] ?? read(p)]))

describe('the owner is asked only R1\'s three asks, and after "Ready to implement?" only for urgent or critical cases (PR review B, M2)', () => {
  it('the kit holds no other ask: /sl-epic-new asks nothing before Phase 3, and plan.md holds the stop-and-ask list', () => {
    const problems = askProblems(kitTexts())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('finds a Phase 1 question, a lock-now follow-up, an old re-ask line and a retro row that blocks the PR', () => {
    const skill = read(F.EPICNEW)
    const broken = {
      [F.EPICNEW]: skill.replace('## Phase 2: Scaffold', 'Use `AskUserQuestion` to collect these.\n\n## Phase 2: Scaffold').replace('- Priority: `P0` or `P1`, your call', '- Priority: `P0` or `P1` (ask if unclear)'),
      [F.PLAN]: read(F.PLAN).replace('- a security or privacy trade-off that lowers protection;', '- a security or privacy trade-off is needed;'),
      [F.BUG]: `${read(F.BUG)}\nA failure that survives two fix attempts goes to the owner.\n`,
      [RETRO]: read(RETRO).replace('The rows do not block the PR', 'The owner approves each row before the PR opens'),
      [CONSTITUTION]: read(CONSTITUTION),
    }
    const problems = askProblems(kitTexts(broken))
    expect(problems).toEqual(expect.arrayContaining([
      'sl-epic-new: an AskUserQuestion before Phase 3',
      'sl-epic-new: still says "ask if unclear"',
      'plan.md "The approval gate": no "- a security or privacy trade-off that lowers protection;"',
      'kit/core/docs/workflow/bug-path.md: still holds /two fix attempts goes to the owner/',
      'kit/core/docs/epics/_retro-template.md: still holds /approves each row before the PR opens/',
      '_retro-template.md: the rows still block the PR',
    ]))
  })
})
