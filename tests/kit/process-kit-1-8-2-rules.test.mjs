/**
 * process-kit-1-8-2-rules.test.mjs — story 108.10: the texts of kit 1.8.2 (enforced checks and real measurement), and
 * the 120-column test for them.
 *
 * Each text of the new check order is pinned once, in its file and section: the record each step needs, the command that
 * makes it and the script that refuses without it, each with its `checks.*` setting (DW-1); the builder rules (DW-2);
 * the full run's time scale, the cut list and the repo planner rule (DW-3); the story template's `**Live service**:`
 * line and the first box's record (DW-4); the settings rows (DW-5); the reference (DW-6); the check-order sentence of
 * `docs/WORKFLOW.md` and its size (DW-7); and the changelog's 1.8.2 section (DW-8). What a text says about a script is
 * also checked against that script (the record kinds, the settings' ranges and defaults, the hook entries, the stage
 * words, the rows of the usage table, the environment of the full run), so a text cannot drift from the code. The
 * three scripts written beside this story (the READY records, the gates, the exemption list) are checked from their
 * stories' contracts, and by name once they are in the tree.
 *
 * DW-10: no changed kit text line is over 120 characters (a table row and a fenced code line are exempt, and so is each
 * line that was already over the limit at kit 1.8.1, named by the first 12 hex digits of its SHA-1).
 *
 * Each check is a function of the texts it reads, so the same check runs on the kit and on a broken copy of it. The
 * broken copies live in memory only; no kit file is changed.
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
/** The kit texts this story changes (DW-10). */
const TEXT_FILES = Object.values(F)
const OWN_FILE = new Set([F.REFERENCE, F.CHANGELOG])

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
/** Every Markdown file of the kit, `docs/reference.md` and the changelog: path to text; `overrides` replaces a file's text. */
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
  idle: [/^### Idle sessions, handoffs, repo drift and the exemption list$/, /^#{1,3} /],
  log: [/^## 1\.8\.2$/, H2],
}

// ── the pinned texts: [id, file, section, text] (joined) ──────────────────────────────────────────────────────────────

const PINS = [
  // DW-1: build.md, worker rules, "Merge (step 4)", "Batch gate (step 5)"; finish-and-release.md, "Final gate"
  ['B1', F.BUILD, 'workers', 'Commit your code and tests, keep the work tree clean, then run your own test files as `node .saen/broker.mjs run --record own-tests --story XX.N --class builder --what <label> -- <command>`, naming each test file you added or changed.'],
  ['B2', F.BUILD, 'workers', '`node .saen/story-ready.mjs` refuses READY without that `own-tests` record, passing, clean and covering your last commit (`checks.ready`); only the story\'s evidence may change after it.'],
  ['B3', F.BUILD, 'workers', 'A story whose header has `**Live service**: <name>` (not `none`) makes one real call to it through `node .saen/broker.mjs run --record live-call --story XX.N -- <command>` before READY; `story-ready.mjs` refuses it without that record (`checks.ready`).'],
  ['B4', F.BUILD, 'workers', 'A builder never changes a contract value, a fixed name, a check\'s input, a test\'s expected value or a Done When line to make a check pass: it stops and reports, and the lead rules.'],
  ['B5', F.BUILD, 'merge', 'Where `checks.ready` is on (the default with the `guard` layer; `docs/workflow/settings.md`), run it as `node .saen/story-ready.mjs --story <story file> --base <integration branch>`.'],
  ['B6', F.BUILD, 'merge', 'It then also refuses a story with no passing, clean `own-tests` record that covers its tip and holds each new or changed test file, a named live service with no `live-call` record, or a Done When requirement whose text differs from its copy on the integration branch (`docs/reference.md`, "Check records and the gates", lists its lines).'],
  ['B7', F.BUILD, 'batch', 'The light check is a record: run it as `node .saen/broker.mjs run --record light-check --epic <epic folder> --what <batch>-check -- <command>` on the merged tip with a clean work tree (commit the regenerated files first).'],
  ['B8', F.BUILD, 'batch', 'Where `checks.batch` is on, the command guard refuses the next story branch or worktree while a merge commit of the integration branch has no passing, clean `light-check` record on it or after it: `checks: batch merge <sha 12> (<subject, 60 chars>) has no light-check record; ...`, then the last line `command-guard: epic <folder> waits for its batch check. Override: SAEN_GUARD_OVERRIDE=<reason>, logged.`'],
  ['B9', F.BUILD, 'batch', 'The merge itself is never refused. `node .saen/check-gate.mjs batch --epic <folder>` prints the same lines for a repo without the `guard` layer.'],
  ['B10', F.BUILD, 'start', 'Every agent prompt carries one line `Stage: <stage>` (the words are in `docs/reference.md`, "Usage and the token hook"); the token hook logs it with the agent\'s real totals, and `node .saen/usage.mjs <epic folder>` prints them by stage.'],
  ['B11', F.BUILD, 'step8', 'It also reports a main session with work in flight and no change for `watchman.sessionIdleMinutes` minutes (20 when missing): rule `session-idle`, level `owner`.'],
  ['F1', F.FINISH, 'final', '**Each final-gate step leaves a record, and a script refuses the PR without it.** Where `checks.pr` is on (the default where the repo takes the `guard` layer; `docs/workflow/settings.md`), the command guard refuses `gh pr create` on the epic branch, `node .saen/release-report.mjs check` fails, and `node .saen/check-gate.mjs pr --epic <folder>` prints the same lines (for a repo without the `guard` layer), until:'],
  ['F2', F.FINISH, 'final', 'the fail-before run is a record: start it as `node .saen/broker.mjs run --record fail-before --epic <epic folder> --class final --what <label> -- <command>` in the detached base worktree, with each new test file named in the command.'],
  ['F3', F.FINISH, 'final', 'The record is on the base commit (the merge base of the branch and the default branch), holds every test file the epic added with the hash it has on the branch, and has a non-zero exit: `checks: no fail-before record for <sha 12>`, `checks: fail-before run passed on the base: every new test passed there`, `checks: fail-before run misses <path>`;'],
  ['F4', F.FINISH, 'final', 'a full run covers the final commit: `node .saen/full-check.mjs start` is its record.'],
  ['F5', F.FINISH, 'final', '`checks: no full run covering <sha 12> (node .saen/full-check.mjs start)`, `checks: the full run on <sha 12> is <result>`; - every cut file is cleared (below): `checks: cut file not cleared: <path>`.'],
  ['F6', F.FINISH, 'final', 'These lines print before `release-report.mjs`\'s own. `SAEN_GUARD_OVERRIDE=<reason>` passes them and is logged, as for the approvals gate. A record is the proof that a command ran on a commit and how it ended, not that it tested anything: name every test file in the command.'],
  // DW-3: the time scale, the cut list and the repo planner rule
  ['T1', F.FINISH, 'final', '**The full run\'s time follows the machine.** With `fullCheck.timeScale` `"load"` (the default; `"fixed"` keeps the 1.8.1 limit), `full-check.mjs` reads the load and the lease grant once, when the lease is granted,'],
  ['T2', F.FINISH, 'final', 'and sets `scale` = max(1, load per CPU ÷ `workers.maxLoad`) × max(1, CPUs asked ÷ CPUs granted), at most `fullCheck.maxScale` (3 when missing), to two decimals. The time limit is `min(720, ceil(fullCheck.timeoutMinutes × scale))` minutes, and `started` records `scale`, `limitMinutes`, `load` and `grantCpus`.'],
  ['T3', F.FINISH, 'final', 'The command\'s environment holds `SAEN_TIME_SCALE=<scale>`, `SAEN_DEADLINE=<epoch ms>`, `SAEN_LOADED=1` when the scale is over 1.2, and `SAEN_CUT_FILE`, an empty file in the run folder.'],
  ['T4', F.FINISH, 'final', '**A time limit cuts files, and a cut file is never a pass.** A runner that did not finish a file or a group because of the time limit writes one line for it to the file named by `SAEN_CUT_FILE`: a relative path, or `group:<name>` (`parallel-suite.mjs` does this for each group it did not run).'],
  ['T5', F.FINISH, 'final', 'A run that exits 0 with lines in that file has result `cut`, not `passed`: `wait` and `status` exit 1 and print `cut: <m> files (node .saen/full-check.mjs cut --run <id>)`, and `node .saen/full-check.mjs cut [--run ID]` prints each line, then `cut: <m> files on <commit 12>`.'],
  ['T6', F.FINISH, 'final', 'Before the PR, every cut file is cleared by a `cut-rerun` record: run it as `node .saen/broker.mjs run --record cut-rerun --epic <epic folder> --class final --what <label> -- <command>`, with the cut file named in the command (for a `group:<name>` line, `--what <name>`), on a commit that covers the run\'s.'],
  ['T7', F.FINISH, 'final', '**A repo\'s own planner follows the same signals.** A repo\'s own planner or time file (a `--save-times` option, a check map) must not save times from a loaded or cut run: no times are saved when `SAEN_LOADED=1` or the cut file holds a line, and the map data is written for the files that did finish.'],
  ['T8', F.FINISH, 'report', 'The report\'s `## Usage by stage` section holds, for each epic, the tables `node .saen/usage.mjs <epic folder>` prints (`--json` prints the same figures as one object): the real time and tokens (output, new input, cache read) by stage and by story, and the epic\'s check runs.'],
  // DW-2 and DW-1: the agents, the fast-check skill and the rules
  ['A1', F.BUILDER, 'whole', 'Make that one run a record: commit your code and tests first and keep the work tree clean, then run `node .saen/broker.mjs run --record own-tests --story <id> --class builder --what <story>-tests -- <command>`, with each test file you added or changed named in the command.'],
  ['A2', F.BUILDER, 'whole', '`node .saen/story-ready.mjs` refuses READY without that `own-tests` record, passing, clean and covering your last commit (`docs/workflow/build.md`, worker rules).'],
  ['A3', F.BUILDER, 'whole', 'A story whose header has `**Live service**: <name>` (not `none`) needs one real call to it before READY: `node .saen/broker.mjs run --record live-call --story <id> -- <command>`.'],
  ['A4', F.BUILDER, 'whole', 'Never change a contract value, a fixed name, a check\'s input, a test\'s expected value or a Done When line to make a check pass. Stop and report it; the lead rules.'],
  ['A5', F.MERGER, 'whole', 'After the merges, regenerate and commit the companion and generated files the batch plan names. Then run the light check once, through the broker, as a record (`node .saen/broker.mjs run --record light-check --epic <epic folder> --what <batch>-check -- <command>`, with a clean work tree; where `checks.batch` is on, the next story branch or worktree is refused without it):'],
  ['A6', F.FAST, 'levels', '**Each step leaves a record** (kit 1.8.2). The builder\'s one run is `broker.mjs run --record own-tests --story <id>`, the batch\'s light check `--record light-check --epic <folder>`, the fail-before run `--record fail-before --epic <folder>`, and a re-run of a cut file `--record cut-rerun --epic <folder>`.'],
  ['A7', F.FAST, 'levels', '**A loaded machine cuts files, it does not pass them.** The full run\'s time limit grows with the load (the command gets `SAEN_TIME_SCALE`, `SAEN_DEADLINE` and, over 1.2, `SAEN_LOADED=1`). A file or group the limit cuts goes to `SAEN_CUT_FILE`; the run is then result `cut`, and each cut file is re-run with `--record cut-rerun` before the PR'],
  ['A8', F.RULES, 'operational', '10. **A check is never changed to pass it.** A builder never changes a contract value, a fixed name, a check\'s input, a test\'s expected value or a Done When line to make a check pass: it stops and reports (`docs/workflow/build.md`, worker rules). Each step of the check order leaves a record that a script reads before the next step (`docs/WORKFLOW.md`, "Check order").'],
  // DW-4: the story template
  ['S1', F.STORY, 'header', '**Live service**: none | <name>'],
  ['S2', F.STORY, 'header', '`**Live service**:` names the outside service this story calls for real (a voice, mail or payment provider, say) or `none`; a story that names one needs one real call recorded with `node .saen/broker.mjs run --record live-call --story XX.N -- <command>` before READY (`docs/workflow/build.md`).'],
  ['S3', F.STORY, 'doneWhen', '"Check order"). The run is made as `node .saen/broker.mjs run --record own-tests --story XX.N -- <command>`, naming each test file: READY needs its `own-tests` record (`docs/workflow/build.md`, worker rules)'],
  // DW-7: the check order's sentence
  ['W1', F.WORKFLOW, 'risk', 'Each step\'s record is checked by a script (`docs/workflow/build.md`, steps 4 and 5).'],
  // DW-6: docs/reference.md
  ['R1', F.REFERENCE, 'records', 'Now each step leaves a record, and a script refuses the next step without it. A record shows that a command ran on a commit and how it ended, not that it tested anything, and an agent with your rights can write the file itself: name every test file in the command, and read the diff.'],
  ['R2', F.REFERENCE, 'records', '| `own-tests` | `node .saen/broker.mjs run --record own-tests --story <id> -- <test command>` | `story-ready.mjs`, at READY | `checks.ready` |'],
  ['R3', F.REFERENCE, 'records', '| `live-call` | `node .saen/broker.mjs run --record live-call --story <id> -- <command>` | `story-ready.mjs`, for a story with `**Live service**: <name>` | `checks.ready` |'],
  ['R4', F.REFERENCE, 'records', '| `light-check` | `node .saen/broker.mjs run --record light-check --epic <folder> -- <check command>` | the command guard, at the next story branch or worktree; `check-gate.mjs batch` | `checks.batch` |'],
  ['R5', F.REFERENCE, 'records', '| `fail-before` | `node .saen/broker.mjs run --record fail-before --epic <folder> -- <command>` | the command guard, at `gh pr create`; `release-report.mjs check`; `check-gate.mjs pr` | `checks.pr` |'],
  ['R6', F.REFERENCE, 'records', '| `cut-rerun` | `node .saen/broker.mjs run --record cut-rerun --epic <folder> -- <command>` | the same three | `checks.pr` |'],
  ['R7', F.REFERENCE, 'records', 'Unset, each is `true` when the top-level `layers` holds `guard` and `false` otherwise, and `node .saen/opt-in.mjs show` prints `checks: ready on, batch on, pr on (default: guard layer)`.'],
  ['R8', F.REFERENCE, 'records', '`own-tests` and `live-call` need `--story <epic>.<n>`; the other kinds need `--epic <folder>`; without it the command exits 2 before it runs. A record is written also with `SAEN_BROKER=off` and inside a lease. When it cannot be written, one stderr line says `broker: check record not written (<why>)` and the command keeps its exit code.'],
  ['R9', F.REFERENCE, 'records', '`node .saen/check-records.mjs list [--kind K] [--story S] [--epic E]` prints one line a record, oldest first: `<time> <kind> <story or epic> <commit 12> exit <n> files <n> <clean|dirty>`.'],
  ['R10', F.REFERENCE, 'records', '`story-ready: no own-tests record covering <sha 12> (node .saen/broker.mjs run --record own-tests --story <id> -- <the test command>)`, `story-ready: test file not in the own-tests run: <path>`, `story-ready: no live-call record: <name>`, `story-ready: Done When changed: DW-n`, `... removed: DW-n`, `... added: DW-n`, `story-ready: Done When id twice: DW-n` and `story-ready: check records cannot be read: <why>`.'],
  ['R11', F.REFERENCE, 'records', 'Otherwise the command guard refuses with `checks: batch merge <sha 12> (<subject, 60 chars>) has no light-check record; run the batch\'s light check: node .saen/broker.mjs run --record light-check --epic <folder> -- <command>`, then the last line `command-guard: epic <folder> waits for its batch check. Override: SAEN_GUARD_OVERRIDE=<reason>, logged.`'],
  ['R12', F.REFERENCE, 'records', 'Otherwise the lines are `checks: no fail-before record for <sha 12>`, `checks: fail-before run passed on the base: every new test passed there`, `checks: fail-before run misses <path>`, `checks: no full run covering <sha 12> (node .saen/full-check.mjs start)`, `checks: the full run on <sha 12> is <result>` and `checks: cut file not cleared: <path>`;'],
  ['R13', F.REFERENCE, 'records', '`node .saen/check-gate.mjs batch|pr --epic <folder>` prints the same lines and exits 0 or 1, in a repo without the `guard` layer too; 2 for a bad folder name and 3 for settings in error.'],
  ['R14', F.REFERENCE, 'records', '`command-guard: the check records are written by the broker only`. Reading passes.'],
  ['R15', F.REFERENCE, 'records', 'The check command gets `SAEN_TIME_SCALE`, `SAEN_DEADLINE`, `SAEN_LOADED=1` when the scale is over 1.2, and `SAEN_CUT_FILE`, a file in the run folder where a runner writes one line (a relative path, or `group:<name>`) for each file or group the time limit cut. A run that exits 0 with cut lines has result `cut`, never `passed`;'],
  ['R16', F.REFERENCE, 'usage', '`node .saen/usage.mjs <epic folder> [--json]` reads the epic\'s `_evidence/agent-runs.jsonl` and the record store and prints three tables: "By stage" (the rows plan, build, batch check, final, review, fix, release, other, lead and total,'],
  ['R17', F.REFERENCE, 'usage', 'With no token log it prints `usage: no token log for <folder> (turn the hook on: node .saen/watchman.mjs hooks --print)` and exits 1; it exits 2 for a bad folder name, a link or a log over 5 MiB. The release report carries the same tables under `## Usage by stage`.'],
  ['R18', F.REFERENCE, 'usage', 'The log is written by the token hook: two entries in the repo\'s committed `.claude/settings.json` (`node .saen/watchman.mjs hooks --print` prints them with the guard layer\'s others; `release-report.mjs check` also accepts `.claude/settings.local.json` or `~/.claude/settings.json`). Add them to `hooks`, keeping what is there; the hook does nothing until they are there:'],
  ['R19', F.REFERENCE, 'usage', 'Each line holds the agent\'s real totals (output, input, cache read and cache write tokens, never a context size), its model, its minutes, `start` and `end` (the first and last time of its transcript) and its stage.'],
  ['R20', F.REFERENCE, 'usage', 'or from a `Stage: <stage>` line of the agent\'s first message, with the stage one of `research`, `stories`, `plan`, `design-attack`, `tests`, `build`, `merge`, `checks`, `batch-check`, `final`, `walk`, `security-review`, `final-review`, `fix`, `fix-review` or `release`; any other word is no stage.'],
  ['R21', F.REFERENCE, 'idle', 'The finding is rule `session-idle`, level `owner`, subject the session id, action `idle <m> min on <branch>: <in flight>`.'],
  ['R22', F.REFERENCE, 'idle', '**The handoff slot.** The `Handoff:` line of `docs/epics/SESSION-ACTIVE.md` may name `docs/epics/<epic>/HANDOFF.md` or `docs/releases/<slug>/HANDOFF.md`.'],
  ['R23', F.REFERENCE, 'idle', 'it prints `session-guard: the handoff names <folder>/, but this session works on <branch>; point docs/epics/SESSION-ACTIVE.md at this work\'s handoff` with the 5th-prompt reminder and holds the Stop once for that line.'],
  ['R24', F.REFERENCE, 'idle', 'prints a problem line, and exits 1, for each line that contradicts a kit rule it knows: `drift: <path>:<line>: <rule id>: contradicts the kit (<kit file, section>): <text>`, with the rule id `builder-suite` (builders run the full suite), `builder-none` (builders run no tests), `batch-full` (every check at each batch merge), `approval-per-step` (an owner approval for each story) or `ai-trailer` (an AI trailer in commits). The id `attribution` is the committed `.claude/settings.json` without `"attribution": false`.'],
  ['R25', F.REFERENCE, 'idle', 'An owner who accepts a line lists `"<path>:<rule id>"` in `drift.allow` (up to 100 entries), and the check prints `note: drift allowed: <path>:<rule id>` instead.'],
  ['R26', F.REFERENCE, 'idle', '`saenlabs-kit exempt <folder>` is the owner\'s one way to change `approvalsExempt`: it adds an existing folder of `docs/epics/` to the kit lock\'s list and to the record the gate keeps for this computer (`<state folder>/approvals/<repo id>.json`, written the first time the gate reads a list), and writes who (git `user.name`) and when in the lock\'s `approvalsExemptLog`;'],
  ['R27', F.REFERENCE, 'idle', '`approvals: <folder> is in approvalsExempt but not in the list first seen on this computer; the owner adds it with saenlabs-kit exempt`.'],
  ['R28', F.REFERENCE, 'idle', '**Story ids and branch names** (kit 1.8.2). Story ids are compared as numbers after lower-casing: `013.1`, `13.01` and `feat/x-13.2A` find 13.1, 13.1 and 13.2a. Full-width digits and look-alike dots are not ids.'],
  ['R29', F.REFERENCE, 'idle', 'and a branch that starts `chore/`, `deps/`, `docs/`, `dependabot/`, `fix-` or `release-` is never one: `chore/bump-node-13.1` and `deps/react-13.1` pass, and `feat/login-13.1` is gated.'],
  // DW-8: the changelog
  ['C1', F.CHANGELOG, 'log', 'Enforced checks and real measurement. The check order of 1.8.1 was text; now each step leaves a record that a script reads, the full run\'s time limit follows the machine, and every epic can print its real time and tokens by stage.'],
  ['C3', F.CHANGELOG, 'log', '1. Run the sync. Where the repo takes the `guard` layer, `checks.ready`, `checks.batch` and `checks.pr` are on by default:'],
  ['C4', F.CHANGELOG, 'log', '2. Add the token hook\'s two entries, `SubagentStop` and `SessionEnd`, to the repo\'s committed `.claude/settings.json` (`docs/reference.md`, "Usage and the token hook"; `node .saen/watchman.mjs hooks --print` prints them), and put one `Stage: <stage>` line in every agent prompt the lead writes, so `usage.mjs` has figures to print.'],
  ['C5', F.CHANGELOG, 'log', '3. Turn AI attribution off in the committed `.claude/settings.json` with `"attribution": false` (Claude Code 2.1.281 or later);'],
  ['C6', F.CHANGELOG, 'log', '4. A repo with its own planner or time file (a `--save-times` option, a check map) makes it save no times when `SAEN_LOADED=1` or the file named by `SAEN_CUT_FILE` holds a line, and write its map for the files that did finish.'],
]

/** Where the changelog and the reference are not "the kit": their pins are counted in their own file. */
function placedProblems(texts, pins = PINS) {
  const problems = []
  const kit = [...texts.entries()].filter(([p]) => !OWN_FILE.has(p)).map(([, t]) => joined(t))
  for (const [id, file, where, text] of pins) {
    const total = OWN_FILE.has(file) ? count(joined(texts.get(file)), text) : kit.reduce((n, t) => n + count(t, text), 0)
    if (total !== 1) problems.push(`${id}: found ${total} times in ${OWN_FILE.has(file) ? name(file) : "the kit's Markdown"}, expected once`)
    const [start, end] = S[where]
    if (count(joined(section(texts.get(file), start, end)), text) !== 1) problems.push(`${id}: not once in ${name(file)}, section ${where}`)
  }
  return problems
}

// ── the broken copies ────────────────────────────────────────────────────────────────────────────────────────────────

const rawPattern = (text) => new RegExp(text.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:\\s|\\n>)+'))
function rawOf(file, text) {
  const m = rawPattern(text).exec(read(file))
  if (!m) throw new Error(`${text.slice(0, 40)} not in ${name(file)}`)
  return m[0]
}
const pin = (id) => PINS.find((p) => p[0] === id)
const textOf = (id) => pin(id)[3]

// ── what the texts say about the scripts ─────────────────────────────────────────────────────────────────────────────────

/** DW-1: every `--record <kind>` in the kit texts is a kind of check-records.mjs, and each kind names its flag as the script asks. */
function recordProblems(texts) {
  const problems = []
  const all = [...texts.values()].join('\n')
  for (const found of all.matchAll(/--record ([a-z][a-z-]*)/g)) if (!KINDS.includes(found[1])) problems.push(`--record ${found[1]} is not a record kind`)
  const workflow = `${texts.get(F.BUILD)}\n${texts.get(F.FINISH)}`
  for (const kind of KINDS) {
    const flag = askProblem({ record: kind, story: '12.1' }) === null ? 'story' : 'epic'
    const command = `--record ${kind} --${flag}`
    // the workflow files and the reference name all five; the fast-check skill names the four a lead runs, not the builder's live call
    const places = [['build.md and finish-and-release.md', workflow], ['docs/reference.md', texts.get(F.REFERENCE)], ...(kind === 'live-call' ? [] : [['sl-fast-checks', texts.get(F.FAST)]])]
    for (const [where, text] of places) if (!text.includes(command)) problems.push(`${where}: no \`${command}\``)
  }
  return problems
}

/** A throwaway git repo with `.saen/process.json` holding `settings`; the result of the kit's reader. */
function settingsOf(dir, settings) {
  mkdirSync(join(dir, '.saen'), { recursive: true })
  writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(settings))
  return readWorkTreeSettings(dir)
}
function withRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'kit-1-8-2-'))
  try {
    expect(spawnSync('git', ['init', '-q'], { cwd: dir }).status).toBe(0)
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** DW-5: the new settings rows of settings.md, one each, each holding what the contract fixes. */
const ROWS = {
  'checks.ready': ['`true` or `false`', '`true` when the top-level `layers` holds `guard`, else `false`', '`own-tests`', '`live-call`', 'Done When requirement text', 'on only with the `guard` layer until set'],
  'checks.batch': ['`true` or `false`', '`true` when `layers` holds `guard`, else `false`', '`light-check`', '`node .saen/check-gate.mjs batch --epic <folder>`', 'on only with the `guard` layer until set'],
  'checks.pr': ['`true` or `false`', '`true` when `layers` holds `guard`, else `false`', '`gh pr create`', '`fail-before`', '`cut-rerun`', 'on only with the `guard` layer until set'],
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
  const first = keys.indexOf('approvals.storyBranch')
  for (const key of Object.keys(ROWS)) if (keys.indexOf(key) <= first || keys.indexOf(key) >= keys.length - 1) problems.push(`settings.md: the ${key} row is not between approvals.storyBranch and tokenWeights`)
  const since = rowOf('approvals.since')
  if (since.length !== 1 || !since[0].includes(SINCE_SENTENCE)) problems.push(`settings.md: the approvals.since row does not say: ${SINCE_SENTENCE}`)
  return problems
}

/** DW-7: WORKFLOW.md within its budget. */
const CORE_MAX = { lines: 250, bytes: 20480 }
const lineCount = (text) => text.split('\n').length - (text.endsWith('\n') ? 1 : 0)
function workflowProblems(text) {
  const problems = []
  if (lineCount(text) > CORE_MAX.lines) problems.push(`WORKFLOW.md: ${lineCount(text)} lines, over ${CORE_MAX.lines}`)
  if (Buffer.byteLength(text) > CORE_MAX.bytes) problems.push(`WORKFLOW.md: ${Buffer.byteLength(text)} bytes, over ${CORE_MAX.bytes}`)
  const bullet = joined(text).match(/- \*\*Check order:\*\*.*?(?= - Never cut:)/)?.[0] ?? ''
  if (count(bullet, textOf('W1')) !== 1) problems.push('WORKFLOW.md: the Check order bullet does not hold the record sentence once')
  return problems
}

/** DW-8: `## 1.8.2` once, directly above `## 1.8.1`, a draft or final heading; with an "Adopting:" paragraph. */
function changelogProblems(log) {
  const problems = []
  const heads = log.split('\n').filter((l) => /^## /.test(l))
  if (heads.filter((h) => h === '## 1.8.2').length !== 1) problems.push('CHANGELOG.md: no single "## 1.8.2" heading')
  if (heads.indexOf('## 1.8.2') !== heads.indexOf('## 1.8.1') - 1) problems.push('CHANGELOG.md: "## 1.8.2" is not directly above "## 1.8.1"')
  return problems
}
/** The scripts the 1.8.2 notes name as new, where they live. */
const NEW_SCRIPTS = [
  ['core', 'check-records.mjs'], ['core', 'check-gate.mjs'], ['core', 'full-check-time.mjs'], ['core', 'usage.mjs'], ['core', 'story-ready-records.mjs'],
  ['core', 'watchman-sessions.mjs'], ['core', 'approvals-exempt.mjs'], ['guard', 'logs-guard.mjs'], ['guard', 'session-handoff.mjs'],
]
/** Written beside this story (batch 2): checked once they are in the tree. */
const SIBLINGS = new Set(['check-gate.mjs', 'story-ready-records.mjs', 'approvals-exempt.mjs'])

// ── DW-10: 120 columns ───────────────────────────────────────────────────────────────────────────────────────────────

const sha = (line) => createHash('sha1').update(line).digest('hex').slice(0, 12)
/** Lines that were over 120 characters at kit 1.8.1 and are not changed by 1.8.2, by file. */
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

describe('each 1.8.2 text is in its file and section, once (DW-1 to DW-8)', () => {
  const problems = placedProblems(corpus())
  for (const [id, file, where] of PINS) {
    it(`${id} is in ${name(file)}, section ${where}, once`, () => {
      const mine = problems.filter((p) => p.startsWith(`${id}:`))
      expect(mine, mine.join('\n')).toEqual([])
    })
  }

  it('fails on a copy with a text removed, given twice, or moved to another section', () => {
    for (const id of ['B1', 'F2', 'T6', 'A1', 'W1', 'C5']) {
      const [, file, , text] = pin(id)
      const raw = rawOf(file, text)
      const body = read(file)
      expect(placedProblems(corpus({ [file]: body.replace(raw, '') })).some((p) => p.startsWith(`${id}:`)), `${id} removed`).toBe(true)
      expect(placedProblems(corpus({ [file]: body.replace(raw, (m) => `${m}\n\n${m}`) })).some((p) => p.startsWith(`${id}:`)), `${id} twice`).toBe(true)
      // a text of a file with no section of its own (a whole file) cannot be moved out of it
      if (pin(id)[2] !== 'whole') expect(placedProblems(corpus({ [file]: `${body.replace(raw, '')}\n## Somewhere else\n\n${raw}\n` })).some((p) => p.startsWith(`${id}:`)), `${id} moved`).toBe(true)
    }
  })

  it('fails on a copy with a text one word off', () => {
    for (const [id, from, to] of [['B1', '--record own-tests', '--record own-test'], ['F4', 'a full run covers', 'a full run may cover'], ['T7', 'must not save times', 'may save times']]) {
      const [, file, , text] = pin(id)
      const raw = rawOf(file, text)
      expect(placedProblems(corpus({ [file]: read(file).replace(raw, (m) => m.replace(from, to)) })).some((p) => p.startsWith(`${id}:`)), id).toBe(true)
    }
  })
})

describe('the texts name the records the scripts write (DW-1)', () => {
  it('every record kind of check-records.mjs has its command, with the flag the script asks for, in the build, finish, reference and fast-check texts', () => {
    const problems = recordProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
    expect(KINDS).toEqual(['own-tests', 'light-check', 'fail-before', 'cut-rerun', 'live-call'])
  })

  it('fails on a copy with a record kind misspelled or its flag swapped', () => {
    const build = read(F.BUILD)
    expect(recordProblems(corpus({ [F.BUILD]: build.replaceAll('--record own-tests', '--record own-test') }))).not.toEqual([])
    expect(recordProblems(corpus({ [F.BUILD]: build.replaceAll('--record light-check --epic', '--record light-check --story') }))).not.toEqual([])
    expect(recordProblems(corpus({ [F.FINISH]: read(F.FINISH).replaceAll('--record cut-rerun --epic', '--record cut-rerun --story') }))).not.toEqual([])
  })

  it('each script named as the one that refuses is named with its setting: story-ready and checks.ready, the guard and checks.batch, check-gate, release-report and checks.pr', () => {
    const all = joined([...corpus().values()].join('\n'))
    for (const text of [
      '`story-ready.mjs`, at READY | `checks.ready`',
      '`check-gate.mjs batch` | `checks.batch`',
      '`release-report.mjs check`; `check-gate.mjs pr` | `checks.pr`',
      '| the same three | `checks.pr`',
    ]) expect(all, text).toContain(text)
  })
})

describe('the stage words and the usage rows are the scripts\' (DW-6)', () => {
  const stagesOf = (text) => [...(/`research`.*?`release`/.exec(text)?.[0] ?? '').matchAll(/`([a-z-]+)`/g)].map((m) => m[1]).sort()
  const source = read(join(GUARD, 'agent-runs.mjs'))
  const known = (/const STAGES = \[([^\]]*)\]/.exec(source)?.[1] ?? '').match(/'([a-z-]+)'/g).map((s) => s.slice(1, -1)).filter((s) => s !== 'other').sort()

  it('the Stage: words of the reference are the stages agent-runs.mjs knows, but "other"', () => {
    expect(known.length).toBeGreaterThan(10)
    expect(stagesOf(textOf('R20'))).toEqual(known)
  })

  it('the rows of the usage table are the groups of usage.mjs, then total', () => {
    expect(GROUPS.map(([g]) => g)).toEqual(['plan', 'build', 'batch check', 'final', 'review', 'fix', 'release', 'other', 'lead'])
    expect(textOf('R16')).toContain(`the rows ${GROUPS.map(([g]) => g).join(', ').replace(', lead', ', lead and total')}`)
  })
})

describe('the full run\'s texts match full-check-time.mjs (DW-3)', () => {
  it('the defaults, the limit, the environment and the loaded threshold are the script\'s', () => {
    expect(TIME_DEFAULTS).toEqual({ timeScale: 'load', maxScale: 3 })
    expect(MAX_LIMIT_MINUTES).toBe(720)
    expect(limitOf(240, 3)).toBe(720)
    expect(limitOf(100, 1.5)).toBe(150)
    const env = (scale) => timeEnv({ SAEN_LOADED: '1' }, { scale, deadline: 5, cutFile: '/run/cut.txt' })
    expect(Object.keys(env(1.2)).sort()).toEqual(['SAEN_CUT_FILE', 'SAEN_DEADLINE', 'SAEN_TIME_SCALE'])
    expect(env(1.21).SAEN_LOADED).toBe('1')
    const words = joined(`${textOf('T2')} ${textOf('T3')}`)
    for (const key of ['SAEN_TIME_SCALE', 'SAEN_DEADLINE', 'SAEN_LOADED=1', 'SAEN_CUT_FILE']) expect(words, key).toContain(key)
    expect(words).toContain('over 1.2')
    expect(words).toContain('min(720, ceil(fullCheck.timeoutMinutes × scale))')
    expect(words).toContain(`(${TIME_DEFAULTS.maxScale} when missing)`)
  })
})

describe('the settings table has a row for each new setting, and the reader takes the contract\'s values (DW-5)', () => {
  it('each row holds its range and its default, the rows stand between approvals.storyBranch and tokenWeights, and approvals.since says when the date matters', () => {
    const problems = settingsProblems(read(F.SETTINGS))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without a row, with a default changed, with a row after tokenWeights or without the date sentence', () => {
    const settings = read(F.SETTINGS)
    const lines = settings.split('\n')
    const rowLine = (key) => lines.find((l) => l.startsWith(`| \`${key}\` |`))
    expect(settingsProblems(settings.replace(`${rowLine('checks.pr')}\n`, ''))).not.toEqual([])
    expect(settingsProblems(settings.replace(rowLine('fullCheck.maxScale'), rowLine('fullCheck.maxScale').replace('3 when missing', '4 when missing')))).not.toEqual([])
    expect(settingsProblems(settings.replace(`${rowLine('drift.allow')}\n`, '').replace(rowLine('tokenWeights'), `${rowLine('tokenWeights')}\n${rowLine('drift.allow')}`))).not.toEqual([])
    expect(settingsProblems(settings.replace(SINCE_SENTENCE, 'the date matters'))).not.toEqual([])
  })

  it('opt-in.mjs reads the ranges and defaults the rows give', () => {
    withRepo((dir) => {
      const base = settingsOf(dir, {})
      expect(base.ok).toBe(true)
      expect(base.settings.checks).toEqual({ ready: false, batch: false, pr: false, testFiles: [] })
      expect(base.settings.fullCheck.timeScale).toBe('load')
      expect(base.settings.fullCheck.maxScale).toBe(3)
      expect(base.settings.watchman.sessionIdleMinutes).toBe(20)
      expect(base.settings.drift.allow).toEqual([])
      expect(settingsOf(dir, { layers: ['core', 'guard'] }).settings.checks).toMatchObject({ ready: true, batch: true, pr: true })
      expect(settingsOf(dir, { layers: ['core', 'guard'], checks: { batch: false } }).settings.checks).toMatchObject({ ready: true, batch: false, pr: true })
      const patterns = (n) => Array.from({ length: n }, (_, i) => `checks/${i}.mjs`)
      const good = (value) => settingsOf(dir, value).ok
      expect([good({ checks: { testFiles: patterns(50) } }), good({ checks: { testFiles: patterns(51) } })]).toEqual([true, false])
      expect([good({ fullCheck: { maxScale: 1 } }), good({ fullCheck: { maxScale: 4 } }), good({ fullCheck: { maxScale: 4.1 } }), good({ fullCheck: { maxScale: 0.9 } }), good({ fullCheck: { maxScale: 2.55 } })]).toEqual([true, true, false, false, false])
      expect([good({ fullCheck: { timeScale: 'load' } }), good({ fullCheck: { timeScale: 'fixed' } }), good({ fullCheck: { timeScale: 'slow' } })]).toEqual([true, true, false])
      expect([good({ watchman: { sessionIdleMinutes: 5 } }), good({ watchman: { sessionIdleMinutes: 240 } }), good({ watchman: { sessionIdleMinutes: 4 } }), good({ watchman: { sessionIdleMinutes: 241 } })]).toEqual([true, true, false, false])
      const ids = ['builder-suite', 'builder-none', 'batch-full', 'approval-per-step', 'ai-trailer', 'attribution']
      for (const id of ids) expect(good({ drift: { allow: [`CLAUDE.md:${id}`] } }), id).toBe(true)
      expect(good({ drift: { allow: ['CLAUDE.md:other'] } })).toBe(false)
      const entries = (n) => Array.from({ length: n }, (_, i) => `docs/${i}.md:ai-trailer`)
      expect([good({ drift: { allow: entries(100) } }), good({ drift: { allow: entries(101) } })]).toEqual([true, false])
      const row = read(F.SETTINGS).split('\n').find((l) => l.startsWith('| `drift.allow` |'))
      for (const id of ids) expect(row, id).toContain(`\`${id}\``)
    })
  })

  it('opt-in.mjs show prints the checks line the reference quotes', () => {
    withRepo((dir) => {
      mkdirSync(join(dir, '.saen'), { recursive: true })
      writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ layers: ['core', 'guard'] }))
      const shown = spawnSync('node', [join(SAEN, 'opt-in.mjs'), 'show'], { cwd: dir, encoding: 'utf8' })
      expect(shown.status).toBe(0)
      expect(shown.stdout.split('\n')).toContain('checks: ready on, batch on, pr on (default: guard layer)')
      expect(joined(read(F.REFERENCE))).toContain('`checks: ready on, batch on, pr on (default: guard layer)`')
    })
  })
})

describe('the reference matches the scripts it describes (DW-6)', () => {
  const fenced = (text) => {
    const m = /```json\n([\s\S]*?)```/.exec(text)
    return m ? m[1] : null
  }
  it('the two token-hook entries are the ones `watchman.mjs hooks --print` prints', () => {
    const block = fenced(section(read(F.REFERENCE), ...S.usage))
    expect(block).not.toBeNull()
    const shown = spawnSync('node', [join(SAEN, 'watchman.mjs'), 'hooks', '--print'], { encoding: 'utf8' })
    expect(shown.status).toBe(0)
    const printed = JSON.parse(shown.stdout)
    const mine = JSON.parse(`{${block}}`)
    expect(Object.keys(mine)).toEqual(['SubagentStop', 'SessionEnd'])
    expect(mine.SubagentStop).toEqual(printed.SubagentStop)
    expect(mine.SessionEnd).toEqual(printed.SessionEnd)
    expect(mine.SubagentStop[0].hooks[0].command).toBe(printed.SessionEnd[0].hooks[0].command)
  })

  it('the session-idle default and limits, the handoff line and the instruction files are the scripts\'', async () => {
    expect([idleLimit({}), idleLimit({ watchman: { sessionIdleMinutes: 5 } }), idleLimit({ watchman: { sessionIdleMinutes: 240 } })]).toEqual([20, 5, 240])
    expect(idleLimit({ watchman: { sessionIdleMinutes: 4 } })).toBe(20)
    const reference = joined(read(F.REFERENCE))
    expect(reference).toContain('(5 to 240; 20 when missing)')
    // the guard layer's script sits beside opt-in.mjs in a repo; here a copy of both in a folder of their own
    const lab = mkdtempSync(join(tmpdir(), 'kit-1-8-2-handoff-'))
    let otherWork
    try {
      for (const [from, to] of [[join(GUARD, 'session-handoff.mjs'), 'session-handoff.mjs'], [join(SAEN, 'opt-in.mjs'), 'opt-in.mjs']]) copyFileSync(from, join(lab, to))
      otherWork = (await import(pathToFileURL(join(lab, 'session-handoff.mjs')).href)).otherWork
    } finally {
      rmSync(lab, { recursive: true, force: true })
    }
    const line = otherWork('docs/epics/11-x/HANDOFF.md', 'feature/epic-09-y')
    expect(line.replace('docs/epics/11-x', '<folder>').replace('feature/epic-09-y', '<branch>')).toBe(
      'session-guard: the handoff names <folder>/, but this session works on <branch>; point docs/epics/SESSION-ACTIVE.md at this work\'s handoff',
    )
    expect(otherWork('docs/releases/2026-12-x/HANDOFF.md', 'release/z')).toBeNull()
    const files = INSTRUCTION_FILES.map((f) => `\`${f}\``)
    expect(files).toHaveLength(5)
    const drift = section(read(F.REFERENCE), ...S.idle)
    for (const file of files) expect(drift, file).toContain(file)
  })
})

describe('the check order of WORKFLOW.md says each step\'s record is checked by a script (DW-7)', () => {
  it('stays at or under 250 lines and 20,480 bytes, with the sentence once in the Check order bullet', () => {
    const problems = workflowProblems(read(F.WORKFLOW))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with the sentence missing, twice, or 251 lines', () => {
    const text = read(F.WORKFLOW)
    expect(workflowProblems(text.replace(rawOf(F.WORKFLOW, textOf('W1')), ''))).not.toEqual([])
    expect(workflowProblems(text.replace(rawOf(F.WORKFLOW, textOf('W1')), (m) => `${m} ${m}`))).not.toEqual([])
    expect(workflowProblems(`${text}\nextra line\n`)).not.toEqual([])
  })
})

describe('the changelog has a 1.8.2 section above 1.8.1 (DW-8)', () => {
  it('holds "## 1.8.2" once, directly above "## 1.8.1"', () => {
    const problems = changelogProblems(read(F.CHANGELOG))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without the heading, with it twice or below 1.8.1', () => {
    const log = read(F.CHANGELOG)
    expect(changelogProblems(log.replace('## 1.8.2\n', '## 1.8.3\n'))).not.toEqual([])
    expect(changelogProblems(log.replace('## 1.8.1\n', '## 1.8.2\n\n## 1.8.1\n'))).not.toEqual([])
    expect(changelogProblems(log.replace('## 1.8.2\n', '## 1.8.0\n').replace('## 1.8.1\n', '## 1.8.1\n\n## 1.8.2\n'))).not.toEqual([])
  })

  it('names every new script, each in the tree (the three written beside this story once they are there), and the story-template line', () => {
    const notes = joined(section(read(F.CHANGELOG), ...S.log))
    for (const [layer, file] of NEW_SCRIPTS) {
      expect(notes, file).toContain(`\`.saen/${file}\``)
      if (SIBLINGS.has(file) && !existsSync(join(KIT, layer, '.saen', file))) continue
      expect(existsSync(join(KIT, layer, '.saen', file)), `${layer}/${file}`).toBe(true)
    }
    expect(notes).toContain('`**Live service**: <name>`, new in the story template')
    for (const kind of KINDS) expect(notes, kind).toContain(`\`${kind}\``)
  })
})

describe('the changed kit texts keep to 120 columns (DW-10)', () => {
  it('no line of the texts this story wrote is over 120 characters, outside a table and fenced code, except the lines that were over before 1.8.2', () => {
    const long = longLines(textFiles())
    expect(long, long.join('\n')).toEqual([])
  })

  it('fails on a copy with one long line, names where it is, and passes a long table row, a long code line and a known old line', () => {
    for (const file of TEXT_FILES) {
      const long = longLines(textFiles({ [file]: `${read(file)}\n${'x'.repeat(121)}\n` }))
      expect(long, name(file)).toHaveLength(1)
      expect(long[0]).toContain(name(file))
    }
    const edge = textFiles({ [F.RULES]: `${read(F.RULES)}\n${'x'.repeat(120)}\n| ${'y'.repeat(300)} |\n\`\`\`\n${'z'.repeat(300)}\n\`\`\`\n` })
    expect(longLines(edge)).toEqual([])
  })

  it('fails on a known old long line changed by one character, and counts characters, not bytes', () => {
    const reference = read(F.REFERENCE)
    const old = reference.split('\n').find((l) => !l.startsWith('|') && [...l].length > 120 && !l.includes('```') && KNOWN_LONG['docs/reference.md'].includes(sha(l)))
    expect(old).toBeTruthy()
    expect(longLines(textFiles({ [F.REFERENCE]: reference.replace(old, `${old} x`) }))).toHaveLength(1)
    expect(longLines(textFiles({ [F.RULES]: `${read(F.RULES)}\n${'é'.repeat(120)}\n` }))).toEqual([])
    expect(longLines(textFiles({ [F.RULES]: `${read(F.RULES)}\n${'é'.repeat(121)}\n` }))).toHaveLength(1)
  })
})
