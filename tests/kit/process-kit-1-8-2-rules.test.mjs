/**
 * process-kit-1-8-2-rules.test.mjs — story 108.10: the texts of kit 1.8.2 (enforced checks and real measurement).
 *
 * The key lines of each new text are pinned once, in their file and section: the record each step needs, its command and
 * the script that refuses without it, each with its `checks.*` setting (DW-1); the builder rules (DW-2); the full run's
 * time scale, the cut list and the repo planner rule (DW-3); the story template (DW-4); the settings rows (DW-5); the
 * reference (DW-6); the check-order sentence and size of `docs/WORKFLOW.md` (DW-7); the 1.8.2 changelog (DW-8). What a
 * text says about a script is also checked against the script (record kinds, ranges and defaults of the settings, hook
 * entries, stage words, usage rows, the full run's environment), so a text cannot drift from the code. The scripts
 * written beside this story (READY records, gates, exemption list) are checked by name once they are in the tree.
 * DW-10: no changed kit text line is over 120 characters (a table row and fenced code are exempt, and so is each line
 * that was already over at kit 1.8.1, named by the first 12 hex digits of its SHA-1). Each check is a function of the
 * texts it reads, so it also runs on a broken in-memory copy; no kit file is changed.
 */
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { KINDS, askProblem } from '../../kit/core/.saen/check-records.mjs'
import { MAX_LIMIT_MINUTES, TIME_DEFAULTS, limitOf, timeEnv } from '../../kit/core/.saen/full-check-time.mjs'
import { readWorkTreeSettings } from '../../kit/core/.saen/opt-in.mjs'
import { GROUPS } from '../../kit/core/.saen/usage.mjs'
import { idleLimit } from '../../kit/core/.saen/watchman-sessions.mjs'
import { INSTRUCTION_FILES } from '../../src/process/drift.mjs'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const DOCS = join(KIT, 'core', 'docs')
const SAEN = join(KIT, 'core', '.saen')
const GUARD = join(KIT, 'guard', '.saen')
const F = {
  WORKFLOW: join(DOCS, 'WORKFLOW.md'),
  BUILD: join(DOCS, 'workflow', 'build.md'),
  FINISH: join(DOCS, 'workflow', 'finish-and-release.md'),
  SETTINGS: join(DOCS, 'workflow', 'settings.md'),
  STORY: join(DOCS, 'epics', '_story-template.md'),
  RULES: join(DOCS, 'process', 'RULES.md'),
  BUILDER: join(KIT, 'skills', '.claude', 'agents', 'sl-builder.md'),
  MERGER: join(KIT, 'skills', '.claude', 'agents', 'sl-merger.md'),
  FAST: join(KIT, 'skills', '.claude', 'skills', 'sl-fast-checks', 'SKILL.md'),
  REFERENCE: join(REPO, 'docs', 'reference.md'),
  CHANGELOG: join(REPO, 'CHANGELOG.md'),
}
const TEXT_FILES = Object.values(F)
const OWN_FILE = new Set([F.REFERENCE, F.CHANGELOG])

const read = (path) => readFileSync(path, 'utf8')
/** Lines trimmed, a leading blockquote `>` dropped, joined with single spaces, runs of spaces made one. */
const joined = (text) => text.split('\n').map((l) => l.trim().replace(/^>\s?/, '')).join(' ').replace(/ {2,}/g, ' ')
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
/** Every Markdown file of the kit, the reference and the changelog: path to text; `overrides` replaces a file's text. */
function corpus(overrides = {}) {
  const map = new Map(walk(KIT).filter((p) => p.endsWith('.md')).map((p) => [p, read(p)]))
  for (const p of [F.REFERENCE, F.CHANGELOG]) map.set(p, read(p))
  for (const [p, text] of Object.entries(overrides)) map.set(p, text)
  return map
}
const name = (p) => relative(REPO, p)
const H2 = /^## /
const H3 = /^#{1,3} /
const S = {
  whole: [/^/, /^\0never$/],
  workers: [/^### Worker rules \(step 3\)$/, H3],
  start: [/^### Start the workers \(step 2\)$/, H3],
  merge: [/^### Merge \(step 4\)$/, H3],
  batch: [/^### Batch gate \(step 5\)$/, H3],
  step8: [/^### While a check runs \(step 8\)$/, H3],
  final: [/^### Final gate$/, H3],
  report: [/^### The release report$/, H3],
  risk: [/^## The model follows the risk$/, H2],
  header: [/^# Story XX\.N: /, /^## Goal$/],
  doneWhen: [/^## Done When$/, H2],
  operational: [/^## Operational rules$/, H2],
  levels: [/^## 1\. When each level runs/, H2],
  records: [/^### Check records and the gates$/, H3],
  usage: [/^### Usage and the token hook$/, H3],
  idle: [/^### Idle sessions, handoffs, repo drift and the exemption list$/, H3],
  log: [/^## 1\.8\.2$/, H2],
}

// ── the pinned key lines: [id, file, section, text] (joined) ─────────────────────────────────────────────────────────────

const PINS = [
  // DW-1 and DW-2: build.md (worker rules, step 4, step 5), the agents, the fast-check skill, the rules
  ['B1', F.BUILD, 'workers', '`node .saen/broker.mjs run --record own-tests --story XX.N --class builder --what <label> -- <command>`, naming each test file you added or changed.'],
  ['B2', F.BUILD, 'workers', '`node .saen/story-ready.mjs` refuses READY without that `own-tests` record, passing, clean and covering your last commit (`checks.ready`)'],
  ['B3', F.BUILD, 'workers', '`node .saen/broker.mjs run --record live-call --story XX.N -- <command>` before READY; `story-ready.mjs` refuses it without that record (`checks.ready`).'],
  ['B4', F.BUILD, 'workers', 'A builder never changes a contract value, a fixed name, a check\'s input, a test\'s expected value or a Done When line to make a check pass: it stops and reports, and the lead rules.'],
  ['B5', F.BUILD, 'merge', 'Where `checks.ready` is on (the default with the `guard` layer; `docs/workflow/settings.md`), run it as `node .saen/story-ready.mjs --story <story file> --base <integration branch>`.'],
  ['B6', F.BUILD, 'merge', 'a named live service with no `live-call` record, or a Done When requirement whose text differs from its copy on the integration branch'],
  ['B7', F.BUILD, 'batch', 'On the merged tip, with a clean tree and the generated files regenerated and committed, run `node .saen/batch-check.mjs --epic <epic folder>`.'],
  // Changed by kit 1.9.2 (story 113.1): the batch rule holds the merge, not the branch.
  ['B8', F.BUILD, 'batch', 'no story branch or worktree of any batch is refused; merges wait.'],
  ['B9', F.BUILD, 'batch', '`merge-story.mjs` refuses a merge, with one line naming what to finish, while a story of an earlier batch is unmerged, or a code commit no green batch check covers is not a merge of this story\'s batch or of a fix story.'],
  ['B10', F.BUILD, 'start', 'Every agent prompt carries one line `Stage: <stage>` (the words are in `docs/reference.md`, "Usage and the token hook");'],
  ['B11', F.BUILD, 'step8', 'no change for `watchman.sessionIdleMinutes` minutes (20 when missing): rule `session-idle`, level `owner`.'],
  ['A1', F.BUILDER, 'whole', '`node .saen/broker.mjs run --record own-tests --story <id> --class builder --what <story>-tests -- <command>`, with each test file you added or changed named in the command.'],
  ['A2', F.BUILDER, 'whole', 'refuses READY without that `own-tests` record, passing, clean and covering your last commit (`docs/workflow/build.md`, worker rules).'],
  ['A3', F.BUILDER, 'whole', '`node .saen/broker.mjs run --record live-call --story <id> -- <command>`.'],
  ['A4', F.BUILDER, 'whole', 'Never change a contract value, a fixed name, a check\'s input, a test\'s expected value or a Done When line to make a check pass. Stop and report it; the lead rules.'],
  ['A5', F.MERGER, 'whole', 'check once, with a clean work tree, as `docs/workflow/build.md`, "Batch gate" sets it (`node .saen/batch-check.mjs --epic <epic folder>`;'],
  ['A6', F.FAST, 'levels', '**Each step leaves a record** (kit 1.8.2). The builder\'s one run is `broker.mjs run --record own-tests --story <id>`, the batch\'s light check `--record light-check --epic <folder>`,'],
  ['A7', F.FAST, 'levels', '**A loaded machine cuts files, it does not pass them.**'],
  ['A8', F.RULES, 'operational', '10. **A check is never changed to pass it.** A builder never changes a contract value, a fixed name, a check\'s input, a test\'s expected value or a Done When line to make a check pass:'],
  // DW-1 and DW-3: finish-and-release.md, "Final gate" and "The release report"
  ['F1', F.FINISH, 'final', '**Each final-gate step leaves a record, and a script refuses the PR without it.** Where `checks.pr` is on (the default where the repo takes the `guard` layer;'],
  ['F2', F.FINISH, 'final', 'which only `fail-before.mjs` writes (its probe: `broker.mjs run --record fail-before --epic <folder> --what \'fail-before probed\'`): the newest one on the base commit whose only test file is that path, with its sha256 at the head, has exit 1 and no signal:'],
  ['F3', F.FINISH, 'final', '`checks: no fail-before run of <path>: run node .saen/fail-before.mjs run --epic <folder> -- <command>`, `checks: <path> passed on the base`, `checks: the fail-before run of <path> is not proven (...)`.'],
  ['F4', F.FINISH, 'final', '`node .saen/full-check.mjs start` is its record.'],
  ['F5', F.FINISH, 'final', '`checks: no full run covering <sha 12> (node .saen/full-check.mjs start)`, `checks: the full run on <sha 12> is <result>`; - every cut file is cleared (below): `checks: cut file not cleared: <path>`.'],
  ['F6', F.FINISH, 'final', 'A record is the proof that a command ran on a commit and how it ended, not that it tested anything: name every test file in the command.'],
  ['T1', F.FINISH, 'final', 'With `fullCheck.timeScale` `"load"` (the default; `"fixed"` keeps the 1.8.1 limit), `full-check.mjs` reads the load and the lease grant once, when the lease is granted,'],
  ['T2', F.FINISH, 'final', 'and sets `scale` = max(1, load per CPU ÷ `workers.maxLoad`) × max(1, CPUs asked ÷ CPUs granted), at most `fullCheck.maxScale` (3 when missing), to two decimals. The time limit is `min(720, ceil(fullCheck.timeoutMinutes × scale))` minutes'],
  ['T3', F.FINISH, 'final', 'The command\'s environment holds `SAEN_TIME_SCALE=<scale>`, `SAEN_DEADLINE=<epoch ms>`, `SAEN_LOADED=1` when the scale is over 1.2, and `SAEN_CUT_FILE`, an empty file in the run folder.'],
  ['T4', F.FINISH, 'final', 'writes one line for it to the file named by `SAEN_CUT_FILE`: a relative path, or `group:<name>` (`parallel-suite.mjs` does this for each group it did not run).'],
  ['T5', F.FINISH, 'final', 'A run that exits 0 with lines in that file has result `cut`, not `passed`:'],
  ['T6', F.FINISH, 'final', 'every cut file is cleared by a `cut-rerun` record: run it as `node .saen/broker.mjs run --record cut-rerun --epic <epic folder> --class final --what <label> -- <command>`'],
  // Changed by kit 1.9.7 (story 118.6): times are saved from a loaded run, with the load noted; a cut or killed file
  // saves nothing; the check map keeps the old rule. settings.md and the Final gate text are both pinned.
  ['T7', F.SETTINGS, 'whole', 'Times: loaded runs count, load noted; cut or killed files do not; the check map takes nothing from a loaded or cut run |'],
  ['T7b', F.FINISH, 'final', 'A check map takes nothing from a loaded or cut run (`SAEN_LOADED=1`, or a line in the cut file);'],
  ['T8', F.FINISH, 'report', 'The report\'s `## Usage by stage` section holds, for each epic, the tables `node .saen/usage.mjs <epic folder>` prints'],
  // DW-4: the story template. DW-7: the check order's sentence
  ['S1', F.STORY, 'header', '**Live service**: none | <name>'],
  ['S2', F.STORY, 'header', '`**Live service**:` names the outside service this story calls for real'],
  ['S3', F.STORY, 'doneWhen', 'The run is made as `node .saen/broker.mjs run --record own-tests --story XX.N -- <command>`, naming each test file: READY needs its `own-tests` record'],
  ['W1', F.WORKFLOW, 'risk', 'Each step\'s record is checked by a script (`docs/workflow/build.md`, steps 4 and 5).'],
  // DW-6: docs/reference.md
  ['R1', F.REFERENCE, 'records', 'Now each step leaves a record, and a script refuses the next step without it.'],
  ['R2', F.REFERENCE, 'records', 'prints `checks: ready on, batch on, pr on (default: guard layer)`.'],
  ['R3', F.REFERENCE, 'records', 'without it the command exits 2 before it runs. A record is written also with `SAEN_BROKER=off` and inside a lease. When it cannot be written, one stderr line says `broker: check record not written (<why>)` and the command keeps its exit code.'],
  ['R4', F.REFERENCE, 'records', '`node .saen/check-records.mjs list [--kind K] [--story S] [--epic E]` prints one line a record, oldest first: `<time> <kind> <story or epic> <commit 12> exit <n> files <n> <clean|dirty>`.'],
  ['R5', F.REFERENCE, 'records', '`story-ready: no own-tests record covering <sha 12> (node .saen/broker.mjs run --record own-tests --story <id> -- <the test command>)`, `story-ready: test file not in the own-tests run: <path>`, `story-ready: no live-call record: <name>`'],
  ['R6', F.REFERENCE, 'records', '`checks: batch merge <sha 12> (<subject, 60 chars>) has no light-check record; run the batch\'s light check: node .saen/broker.mjs run --record light-check --epic <folder> -- <command>`, then the last line'],
  ['R7', F.REFERENCE, 'records', 'Otherwise the lines are `checks: no test file added or changed since <sha 12>: a fail-before run needs one`'],
  ['R8', F.REFERENCE, 'records', '`node .saen/check-gate.mjs batch|pr --epic <folder>` prints the same lines and exits 0 or 1, in a repo without the `guard` layer too; 2 for a bad folder name and 3 for settings in error.'],
  ['R9', F.REFERENCE, 'records', '`command-guard: the check records are written by the broker only`. Reading passes.'],
  ['R10', F.REFERENCE, 'records', 'A run that exits 0 with cut lines has result `cut`, never `passed`;'],
  ['R11', F.REFERENCE, 'usage', '"By stage" (the rows plan, research, build, merge, checks, final, walk, review, fix, release, other, lead and total,'],
  ['R12', F.REFERENCE, 'usage', 'With no token log it prints `usage: no token log for <folder> (turn the hook on: node .saen/watchman.mjs hooks --print)` and exits 1;'],
  ['R13', F.REFERENCE, 'usage', 'The log is written by the token hook: two entries in the repo\'s committed `.claude/settings.json`'],
  ['R14', F.REFERENCE, 'usage', 'or from a `Stage: <stage>` line of the agent\'s first message, with the stage one of `research`, `stories`, `plan`, `design-attack`, `tests`, `build`, `merge`, `checks`, `batch-check`, `final`, `walk`, `security-review`, `final-review`, `fix`, `fix-review`, `diff-review` or `release`; any other word is no stage.'],
  ['R15', F.REFERENCE, 'idle', 'The finding is rule `session-idle`, level `owner`, subject the session id, action `idle <m> min on <branch>: <in flight>`.'],
  ['R16', F.REFERENCE, 'idle', 'The `Handoff:` line of `docs/epics/SESSION-ACTIVE.md` may name `docs/epics/<epic>/HANDOFF.md` or `docs/releases/<slug>/HANDOFF.md`.'],
  ['R17', F.REFERENCE, 'idle', 'it prints `session-guard: the handoff names <folder>/, but this session works on <branch>; point docs/epics/SESSION-ACTIVE.md at this work\'s handoff`'],
  ['R18', F.REFERENCE, 'idle', 'for each line that contradicts a kit rule it knows: `drift: <path>:<line>: <rule id>: contradicts the kit (<kit file, section>): <text>`, with the rule id `builder-suite` (builders run the full suite), `builder-none` (builders run no tests),'],
  ['R19', F.REFERENCE, 'idle', 'lists `"<path>:<rule id>"` in `drift.allow` (up to 100 entries), and the check prints `note: drift allowed: <path>:<rule id>` instead.'],
  ['R20', F.REFERENCE, 'idle', '`saenlabs-kit exempt <folder>` is the owner\'s one way to change `approvalsExempt`'],
  ['R21', F.REFERENCE, 'idle', '`approvals: <folder> is in approvalsExempt but not in the list first seen on this computer; the owner adds it with saenlabs-kit exempt`'],
  ['R22', F.REFERENCE, 'idle', 'Story ids are compared as numbers after lower-casing: `013.1`, `13.01` and `feat/x-13.2A` find 13.1, 13.1 and 13.2a. Full-width digits and look-alike dots are not ids.'],
  ['R23', F.REFERENCE, 'idle', 'is never one: `chore/bump-node-13.1` and `deps/react-13.1` pass, and `feat/login-13.1` is gated.'],
  // DW-8: the changelog
  ['C1', F.CHANGELOG, 'log', 'now each step leaves a record that a script reads, the full run\'s time limit follows the machine'],
  ['C2', F.CHANGELOG, 'log', '2. Add the token hook\'s two entries, `SubagentStop` and `SessionEnd`, to the repo\'s committed `.claude/settings.json`'],
  ['C3', F.CHANGELOG, 'log', '3. Turn AI attribution off in the committed `.claude/settings.json` with `"attribution": false` (Claude Code 2.1.281 or later);'],
  ['C4', F.CHANGELOG, 'log', 'makes it save no times when `SAEN_LOADED=1` or the file named by `SAEN_CUT_FILE` holds a line, and write its map for the files that did finish.'],
]
const pin = (id) => PINS.find((p) => p[0] === id)
const textOf = (id) => pin(id)[3]

/** Each pin once in the kit's Markdown (the reference and the changelog: in their own file), and once in its section. */
function placedProblems(texts, pins = PINS) {
  const problems = []
  const kit = [...texts.entries()].filter(([p]) => !OWN_FILE.has(p)).map(([, t]) => joined(t))
  for (const [id, file, where, text] of pins) {
    const total = OWN_FILE.has(file) ? count(joined(texts.get(file)), text) : kit.reduce((n, t) => n + count(t, text), 0)
    if (total !== 1) problems.push(`${id}: found ${total} times in ${OWN_FILE.has(file) ? name(file) : "the kit's Markdown"}, expected once`)
    if (count(joined(section(texts.get(file), ...S[where])), text) !== 1) problems.push(`${id}: not once in ${name(file)}, section ${where}`)
  }
  return problems
}
const rawPattern = (text) => new RegExp(text.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:\\s|\\n>)+'))
function rawOf(file, text) {
  const m = rawPattern(text).exec(read(file))
  if (!m) throw new Error(`${text.slice(0, 40)} not in ${name(file)}`)
  return m[0]
}

// ── what the texts say about the scripts ─────────────────────────────────────────────────────────────────────────────────

/** Every `--record <kind>` is a kind of check-records.mjs, and each kind has its command with the flag the script asks for. */
function recordProblems(texts) {
  const problems = []
  for (const found of [...texts.values()].join('\n').matchAll(/--record ([a-z][a-z-]*)/g)) if (!KINDS.includes(found[1])) problems.push(`--record ${found[1]} is not a record kind`)
  const workflow = `${texts.get(F.BUILD)}\n${texts.get(F.FINISH)}`
  for (const kind of KINDS) {
    const command = `--record ${kind} --${askProblem({ record: kind, story: '12.1' }) === null ? 'story' : 'epic'}`
    // the fast-check skill names the four a lead runs, not the builder's live call
    const places = [['build.md and finish-and-release.md', workflow], ['docs/reference.md', texts.get(F.REFERENCE)], ...(kind === 'live-call' ? [] : [['sl-fast-checks', texts.get(F.FAST)]])]
    for (const [where, text] of places) if (!text.includes(command)) problems.push(`${where}: no \`${command}\``)
  }
  return problems
}

/** A throwaway git repo; `fn(dir, settingsOf)` where settingsOf(value) is the kit reader's result for `.saen/process.json`. */
function withRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-1-8-2-'))
  try {
    expect(spawnSync('git', ['init', '-q'], { cwd: dir }).status).toBe(0)
    mkdirSync(join(dir, '.saen'))
    return fn(dir, (value) => (writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(value)), readWorkTreeSettings(dir)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** The new settings rows of settings.md, one each, each holding what the contract fixes. */
const ON_ONLY = 'on only with the `guard` layer until set'
const ROWS = {
  'checks.ready': ['`true` or `false`', '`true` when the top-level `layers` holds `guard`, else `false`', '`own-tests`', '`live-call`', 'Done When requirement text', ON_ONLY],
  'checks.batch': ['`true` or `false`', '`true` when `layers` holds `guard`, else `false`', '`light-check`', '`node .saen/check-gate.mjs batch --epic <folder>`', ON_ONLY],
  'checks.pr': ['`true` or `false`', '`true` when `layers` holds `guard`, else `false`', '`gh pr create`', '`fail-before`', '`cut-rerun`', ON_ONLY],
  'checks.testFiles': ['0 to 50 path patterns', '`[]` when missing', '`*.test.<ext>`, `*.spec.<ext>`, `test_*.py`, `*_test.py`', 'harmless until set'],
  'fullCheck.timeScale': ['`"load"` or `"fixed"`', '`"load"` when missing', 'the default is `"load"`'],
  'fullCheck.maxScale': ['a number from 1 to 4 with at most one decimal', '3 when missing', '`min(720, ceil(fullCheck.timeoutMinutes × maxScale))`', 'harmless until set'],
  'watchman.sessionIdleMinutes': ['a whole number from 5 to 240', '20 when missing', '`session-idle`', '(level `owner`)'],
  'drift.allow': ['0 to 100 texts `"<path>:<rule id>"`', '`[]` when missing', '`builder-suite`, `builder-none`, `batch-full`, `approval-per-step`, `ai-trailer` or `attribution`', '`note: drift allowed: <path>:<rule id>`', 'harmless until set'],
}
const SINCE_SENTENCE = 'the date matters only in a repo with no exemption list'
function settingsProblems(settings) {
  const problems = []
  const table = settings.split('\n').filter((l) => l.startsWith('|'))
  const rowOf = (key) => table.filter((l) => l.startsWith(`| \`${key}\` |`))
  for (const [key, needs] of Object.entries(ROWS)) {
    const row = rowOf(key)
    if (row.length !== 1) problems.push(`settings.md: the ${key} row found ${row.length} times, expected once`)
    else for (const need of needs) if (!row[0].includes(need)) problems.push(`settings.md: the ${key} row does not hold: ${need}`)
  }
  const keys = table.slice(2).map((l) => (/^\| `([^`]+)` \|/.exec(l) || [])[1])
  if (keys.at(-1) !== 'tokenWeights') problems.push('settings.md: tokenWeights is not the last row')
  for (const key of Object.keys(ROWS)) if (keys.indexOf(key) <= keys.indexOf('approvals.storyBranch') || keys.indexOf(key) >= keys.length - 1) problems.push(`settings.md: the ${key} row is not between approvals.storyBranch and tokenWeights`)
  if (!rowOf('approvals.since')[0]?.includes(SINCE_SENTENCE)) problems.push(`settings.md: the approvals.since row does not say: ${SINCE_SENTENCE}`)
  return problems
}

/** WORKFLOW.md within its budget, with the sentence once in the Check order bullet. */
function workflowProblems(text) {
  const lines = text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
  const problems = []
  if (lines > 250) problems.push(`WORKFLOW.md: ${lines} lines, over 250`)
  if (Buffer.byteLength(text) > 20480) problems.push(`WORKFLOW.md: ${Buffer.byteLength(text)} bytes, over 20480`)
  if (count(joined(text).match(/- \*\*Check order:\*\*.*?(?= - Never cut:)/)?.[0] ?? '', textOf('W1')) !== 1) problems.push('WORKFLOW.md: the Check order bullet does not hold the record sentence once')
  return problems
}
/** `## 1.8.2` once, directly above `## 1.8.1` (a draft or a final section). */
function changelogProblems(log) {
  const heads = log.split('\n').filter((l) => /^## /.test(l))
  return heads.filter((h) => h === '## 1.8.2').length === 1 && heads.indexOf('## 1.8.2') === heads.indexOf('## 1.8.1') - 1 ? [] : ['CHANGELOG.md: no single "## 1.8.2" heading directly above "## 1.8.1"']
}
/** The scripts the 1.8.2 notes name as new; the last three are written beside this story and checked once in the tree. */
const NEW_SCRIPTS = [['core', 'check-records.mjs'], ['core', 'full-check-time.mjs'], ['core', 'usage.mjs'], ['core', 'watchman-sessions.mjs'], ['guard', 'logs-guard.mjs'], ['guard', 'session-handoff.mjs'],
  ['core', 'check-gate.mjs'], ['core', 'story-ready-records.mjs'], ['core', 'approvals-exempt.mjs']]
const SIBLINGS = new Set(['check-gate.mjs', 'story-ready-records.mjs', 'approvals-exempt.mjs'])

// ── DW-10: 120 columns ───────────────────────────────────────────────────────────────────────────────────────────────

const sha = (line) => createHash('sha1').update(line).digest('hex').slice(0, 12)
/** Lines over 120 characters at kit 1.8.1 and not changed by 1.8.2, by file. */
const KNOWN_LONG = {
  'kit/core/docs/epics/_story-template.md': ['e73da35d7437', 'f49a49b5f55d', '544a077e6b9f', '017b00d26d92', '08ac89a1d9b5', '9f0afd598341', 'f7e29b732e6e'],
  'kit/skills/.claude/agents/sl-merger.md': ['498d91e25cb6'],
  'kit/skills/.claude/skills/sl-fast-checks/SKILL.md': ['b5083c0c454f'],
  'docs/reference.md': ['7b3ff24d561d', '81e1d75aedac', '8f8c94a4d5d4', '56e72d16235f', 'e6b44cc8999d', 'f017cfd5ce0a', 'f2b95ae18f53', '5fc8d2b33b28', 'e854c1c70582', 'c248dc51a2f0', 'b1577927f884', '90f0d191ad8e', '7d35a0ca5259', '88124615e498', 'aa13f9f58abd'],
  'CHANGELOG.md': ['e4cbd73ceaf1', 'cc9e8f1f79f8', '3827a6f49cfe', 'bbbddb5622bd', '4b041b6b2fa7', '38c23aecd1fd', 'bf8f0fdbcdd7', 'c6279faaf1e4', 'd2344e594a51', 'd7c30f944fb3'],
}
/** The lines over 120 characters (counted as characters) outside fenced code and tables, unless known from before 1.8.2. */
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

// ── the tests ────────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('each 1.8.2 key line is in its file and section, once (DW-1 to DW-8)', () => {
  const problems = placedProblems(corpus())
  for (const [id, file, where] of PINS) {
    it(`${id} is in ${name(file)}, section ${where}, once`, () => {
      const mine = problems.filter((p) => p.startsWith(`${id}:`))
      expect(mine, mine.join('\n')).toEqual([])
    })
  }

  it('fails on a copy with a line removed, given twice, moved to another section, or one word off', () => {
    for (const id of ['B1', 'F2', 'T6', 'A1', 'W1', 'C3']) {
      const [, file, where, text] = pin(id)
      const [raw, body] = [rawOf(file, text), read(file)]
      const found = (copy) => placedProblems(corpus({ [file]: copy })).some((p) => p.startsWith(`${id}:`))
      expect(found(body.replace(raw, '')), `${id} removed`).toBe(true)
      expect(found(body.replace(raw, (m) => `${m}\n\n${m}`)), `${id} twice`).toBe(true)
      if (where !== 'whole') expect(found(`${body.replace(raw, '')}\n## Somewhere else\n\n${raw}\n`), `${id} moved`).toBe(true)
    }
    for (const [id, from, to] of [['B1', '--record own-tests', '--record own-test'], ['F4', 'is its record', 'is not its record'], ['T7', 'the check map takes nothing from a loaded', 'the check map takes times from a loaded'], ['T7', 'cut or killed files do not', 'cut or killed files count'], ['T7b', 'takes nothing from a loaded', 'takes times from a loaded']]) {
      const [, file, , text] = pin(id)
      expect(placedProblems(corpus({ [file]: read(file).replace(rawOf(file, text), (m) => m.replace(from, to)) })).some((p) => p.startsWith(`${id}:`)), id).toBe(true)
    }
  })
})

describe('the texts name the records the scripts write (DW-1)', () => {
  it('every record kind of check-records.mjs has its command, with the flag the script asks for, in the workflow, reference and fast-check texts', () => {
    expect(KINDS).toEqual(['own-tests', 'light-check', 'fail-before', 'cut-rerun', 'live-call', 'rule-units', 'merge-readers'])
    const problems = recordProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with a record kind misspelled or its flag swapped', () => {
    const build = read(F.BUILD)
    expect(recordProblems(corpus({ [F.BUILD]: build.replaceAll('--record own-tests', '--record own-test') }))).not.toEqual([])
    expect(recordProblems(corpus({ [F.BUILD]: build.replaceAll('--record light-check --epic', '--record light-check --story') }))).not.toEqual([])
    expect(recordProblems(corpus({ [F.FINISH]: read(F.FINISH).replaceAll('--record cut-rerun --epic', '--record cut-rerun --story') }))).not.toEqual([])
  })

  it('the reference table names the script that refuses each record, with its setting', () => {
    const all = joined(read(F.REFERENCE))
    for (const text of ['`story-ready.mjs`, at READY | `checks.ready`', '`check-gate.mjs batch` | `checks.batch`', '`release-report.mjs check`; `check-gate.mjs pr` | `checks.pr`', '| the same three | `checks.pr`']) expect(all, text).toContain(text)
  })
})

describe('the stage words, the usage rows and the full run\'s texts are the scripts\' (DW-3, DW-6)', () => {
  it('the reference\'s Stage: words are the stages agent-runs.mjs knows, but "other"; its rows are the groups of usage.mjs', () => {
    const known = (/const STAGES = \[([^\]]*)\]/.exec(read(join(GUARD, 'agent-runs.mjs')))?.[1] ?? '').match(/'([a-z-]+)'/g).map((s) => s.slice(1, -1)).filter((s) => s !== 'other').sort()
    expect(known.length).toBeGreaterThan(10)
    expect([...(/`research`.*?`release`/.exec(textOf('R14'))?.[0] ?? '').matchAll(/`([a-z-]+)`/g)].map((m) => m[1]).sort()).toEqual(known)
    expect(GROUPS.map(([g]) => g)).toEqual(['plan', 'research', 'build', 'merge', 'checks', 'final', 'walk', 'review', 'fix', 'release',
      'other', 'lead'])
    expect(textOf('R11')).toContain(`the rows ${GROUPS.map(([g]) => g).join(', ').replace(', lead', ', lead and total')}`)
  })

  it('the defaults, the limit, the environment and the loaded threshold are full-check-time.mjs\'s', () => {
    expect(TIME_DEFAULTS).toEqual({ timeScale: 'load', maxScale: 3 })
    expect([MAX_LIMIT_MINUTES, limitOf(240, 3), limitOf(100, 1.5)]).toEqual([720, 720, 150])
    const env = (scale) => timeEnv({ SAEN_LOADED: '1' }, { scale, deadline: 5, cutFile: '/run/cut.txt' })
    expect(Object.keys(env(1.2)).sort()).toEqual(['SAEN_CUT_FILE', 'SAEN_DEADLINE', 'SAEN_TIME_SCALE'])
    expect(env(1.21).SAEN_LOADED).toBe('1')
    const words = `${textOf('T2')} ${textOf('T3')}`
    for (const key of ['SAEN_TIME_SCALE', 'SAEN_DEADLINE', 'SAEN_LOADED=1', 'SAEN_CUT_FILE', 'over 1.2', 'min(720, ceil(fullCheck.timeoutMinutes × scale))', '(3 when missing)']) expect(words, key).toContain(key)
  })
})

describe('the settings table has a row for each new setting, and the reader takes the contract\'s values (DW-5)', () => {
  it('each row holds its range and its default, between approvals.storyBranch and tokenWeights; approvals.since says when the date matters', () => {
    const problems = settingsProblems(read(F.SETTINGS))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without a row, with a default changed, with a row after tokenWeights or without the date sentence', () => {
    const settings = read(F.SETTINGS)
    const rowLine = (key) => settings.split('\n').find((l) => l.startsWith(`| \`${key}\` |`))
    expect(settingsProblems(settings.replace(`${rowLine('checks.pr')}\n`, ''))).not.toEqual([])
    expect(settingsProblems(settings.replace(rowLine('fullCheck.maxScale'), rowLine('fullCheck.maxScale').replace('3 when missing', '4 when missing')))).not.toEqual([])
    expect(settingsProblems(settings.replace(`${rowLine('drift.allow')}\n`, '').replace(rowLine('tokenWeights'), `${rowLine('tokenWeights')}\n${rowLine('drift.allow')}`))).not.toEqual([])
    expect(settingsProblems(settings.replace(SINCE_SENTENCE, 'the date matters'))).not.toEqual([])
  })

  it('opt-in.mjs reads the ranges and defaults the rows give, and `show` prints the checks line the reference quotes', () => {
    withRepo((dir, settingsOf) => {
      const base = settingsOf({})
      expect(base.ok).toBe(true)
      expect(base.settings.checks).toEqual({ ready: false, batch: false, pr: false, testFiles: [], batchWorkers: 6 }) // 112.3
      expect([base.settings.fullCheck.timeScale, base.settings.fullCheck.maxScale, base.settings.watchman.sessionIdleMinutes, base.settings.drift.allow]).toEqual(['load', 3, 20, []])
      expect(settingsOf({ layers: ['core', 'guard'] }).settings.checks).toMatchObject({ ready: true, batch: true, pr: true })
      expect(settingsOf({ layers: ['core', 'guard'], checks: { batch: false } }).settings.checks).toMatchObject({ ready: true, batch: false, pr: true })
      const [list, good] = [(n, f) => Array.from({ length: n }, (_, i) => f(i)), (value) => settingsOf(value).ok]
      expect([good({ checks: { testFiles: list(50, (i) => `checks/${i}.mjs`) } }), good({ checks: { testFiles: list(51, (i) => `checks/${i}.mjs`) } })]).toEqual([true, false])
      expect([1, 4, 4.1, 0.9, 2.55].map((maxScale) => good({ fullCheck: { maxScale } }))).toEqual([true, true, false, false, false])
      expect(['load', 'fixed', 'slow'].map((timeScale) => good({ fullCheck: { timeScale } }))).toEqual([true, true, false])
      expect([5, 240, 4, 241].map((sessionIdleMinutes) => good({ watchman: { sessionIdleMinutes } }))).toEqual([true, true, false, false])
      const row = read(F.SETTINGS).split('\n').find((l) => l.startsWith('| `drift.allow` |'))
      for (const id of ['builder-suite', 'builder-none', 'batch-full', 'approval-per-step', 'ai-trailer', 'attribution']) {
        expect(good({ drift: { allow: [`CLAUDE.md:${id}`] } }), id).toBe(true)
        expect(row, id).toContain(`\`${id}\``)
      }
      expect([good({ drift: { allow: ['CLAUDE.md:other'] } }), good({ drift: { allow: list(100, (i) => `docs/${i}.md:ai-trailer`) } }), good({ drift: { allow: list(101, (i) => `docs/${i}.md:ai-trailer`) } })]).toEqual([false, true, false])
      settingsOf({ layers: ['core', 'guard'] })
      const shown = spawnSync('node', [join(SAEN, 'opt-in.mjs'), 'show'], { cwd: dir, encoding: 'utf8' })
      expect(shown.status).toBe(0)
      expect(shown.stdout.split('\n')).toContain('checks: ready on, batch on, pr on (default: guard layer)')
      expect(joined(read(F.REFERENCE))).toContain(textOf('R2').slice(7, -1))
    })
  })
})

describe('the reference matches the scripts it describes (DW-6)', () => {
  it('the two token-hook entries are the ones `watchman.mjs hooks --print` prints', () => {
    const block = /```json\n([\s\S]*?)```/.exec(section(read(F.REFERENCE), ...S.usage))?.[1]
    const shown = spawnSync('node', [join(SAEN, 'watchman.mjs'), 'hooks', '--print'], { encoding: 'utf8' })
    expect(shown.status).toBe(0)
    const [printed, mine] = [JSON.parse(shown.stdout), JSON.parse(`{${block}}`)]
    expect(Object.keys(mine)).toEqual(['SubagentStop', 'SessionEnd'])
    expect([mine.SubagentStop, mine.SessionEnd]).toEqual([printed.SubagentStop, printed.SessionEnd])
  })

  it('the session-idle limits, the handoff line and the instruction files are the scripts\'', async () => {
    expect([idleLimit({}), idleLimit({ watchman: { sessionIdleMinutes: 5 } }), idleLimit({ watchman: { sessionIdleMinutes: 240 } }), idleLimit({ watchman: { sessionIdleMinutes: 4 } })]).toEqual([20, 5, 240, 20])
    expect(joined(read(F.REFERENCE))).toContain('(5 to 240; 20 when missing)')
    // the guard layer's script sits beside opt-in.mjs in a repo; here a copy of both in a folder of their own
    const lab = mkdtempSync(join(tmpdir(), 'kit-1-8-2-handoff-'))
    let otherWork
    try {
      for (const [from, to] of [[join(GUARD, 'session-handoff.mjs'), 'session-handoff.mjs'], [join(SAEN, 'opt-in.mjs'), 'opt-in.mjs']]) copyFileSync(from, join(lab, to))
      otherWork = (await import(pathToFileURL(join(lab, 'session-handoff.mjs')).href)).otherWork
    } finally {
      rmSync(lab, { recursive: true, force: true })
    }
    const line = otherWork('docs/epics/11-x/HANDOFF.md', 'feature/epic-09-y').replace('docs/epics/11-x', '<folder>').replace('feature/epic-09-y', '<branch>')
    expect(textOf('R17')).toContain(`\`${line}\``)
    expect(otherWork('docs/releases/2026-12-x/HANDOFF.md', 'release/z')).toBeNull()
    expect(INSTRUCTION_FILES).toHaveLength(5)
    for (const file of INSTRUCTION_FILES) expect(section(read(F.REFERENCE), ...S.idle), file).toContain(`\`${file}\``)
  })
})

describe('the check order of WORKFLOW.md says each step\'s record is checked by a script (DW-7)', () => {
  it('stays at or under 250 lines and 20,480 bytes, with the sentence once in the Check order bullet', () => {
    const problems = workflowProblems(read(F.WORKFLOW))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with the sentence missing, twice, or 251 lines', () => {
    const text = read(F.WORKFLOW)
    const raw = rawOf(F.WORKFLOW, textOf('W1'))
    for (const copy of [text.replace(raw, ''), text.replace(raw, (m) => `${m} ${m}`), `${text}\nextra line\n`]) expect(workflowProblems(copy)).not.toEqual([])
  })
})

describe('the changelog has a 1.8.2 section above 1.8.1 (DW-8)', () => {
  it('holds "## 1.8.2" once, directly above "## 1.8.1", and fails on a copy without it, with it twice or below', () => {
    const log = read(F.CHANGELOG)
    expect(changelogProblems(log)).toEqual([])
    expect(changelogProblems(log.replace('## 1.8.2\n', '## 1.8.3\n'))).not.toEqual([])
    expect(changelogProblems(log.replace('## 1.8.1\n', '## 1.8.2\n\n## 1.8.1\n'))).not.toEqual([])
    expect(changelogProblems(log.replace('## 1.8.2\n', '## 1.8.0\n').replace('## 1.8.1\n', '## 1.8.1\n\n## 1.8.2\n'))).not.toEqual([])
  })

  it('names every new script, each in the tree (the three written beside this story once they are there), every record kind and the template line', () => {
    const notes = joined(section(read(F.CHANGELOG), ...S.log))
    for (const [layer, file] of NEW_SCRIPTS) {
      expect(notes, file).toContain(`\`.saen/${file}\``)
      if (!SIBLINGS.has(file) || existsSync(join(KIT, layer, '.saen', file))) expect(existsSync(join(KIT, layer, '.saen', file)), `${layer}/${file}`).toBe(true)
    }
    expect(notes).toContain('`**Live service**: <name>`, new in the story template')
    const added = ['rule-units', 'merge-readers'] // kit 1.9.0's kinds are named in the 1.9.0 section
    const news = joined(section(read(F.CHANGELOG), /^## 1\.9\.0\b/, H2))
    for (const kind of KINDS) expect(added.includes(kind) ? news : notes, kind).toContain(`\`${kind}\``)
  })
})

describe('the changed kit texts keep to 120 columns (DW-10)', () => {
  it('no line of the changed texts is over 120 characters, outside a table and fenced code, except the lines that were over before 1.8.2', () => {
    const long = longLines(textFiles())
    expect(long, long.join('\n')).toEqual([])
  })

  it('fails on a copy with one long line, a known old long line changed by a character; passes a long table row, a long code line and 120 characters of 2 bytes each', () => {
    for (const file of TEXT_FILES) {
      const long = longLines(textFiles({ [file]: `${read(file)}\n${'x'.repeat(121)}\n` }))
      expect(long, name(file)).toHaveLength(1)
      expect(long[0]).toContain(name(file))
    }
    const rules = read(F.RULES)
    expect(longLines(textFiles({ [F.RULES]: `${rules}\n${'x'.repeat(120)}\n| ${'y'.repeat(300)} |\n\`\`\`\n${'z'.repeat(300)}\n\`\`\`\n${'é'.repeat(120)}\n` }))).toEqual([])
    expect(longLines(textFiles({ [F.RULES]: `${rules}\n${'é'.repeat(121)}\n` }))).toHaveLength(1)
    const reference = read(F.REFERENCE)
    const old = reference.split('\n').find((l) => !l.startsWith('|') && [...l].length > 120 && !l.includes('```') && KNOWN_LONG['docs/reference.md'].includes(sha(l)))
    expect(old).toBeTruthy()
    expect(longLines(textFiles({ [F.REFERENCE]: reference.replace(old, `${old} x`) }))).toHaveLength(1)
  })
})
