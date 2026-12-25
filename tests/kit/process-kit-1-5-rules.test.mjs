/**
 * process-kit-1-5-rules.test.mjs — story 101.2: the 1.5 rules in the kit's words (kit 1.5.0).
 *
 * Each approved text (W1 to W19 and the owner's story-branch sentence, DW-14) is in its named file and section, and
 * exactly once in all kit Markdown (DW-1); the texts that depend on a switch start with its condition, and no other
 * line of the eight kit files this story owns names a switched script (DW-2); the settings table holds the new rows
 * (DW-3); the old phrases the 1.5 rules replace are gone (DW-4); the story template, the retro template, the
 * constitution and the blueprint have their new parts (DW-5 to DW-8); the § 2 to § 4 headings stay (DW-9).
 *
 * "Joined" text is joined as `process-kit-ui-first.test.mjs` joins it: each line trimmed, a leading blockquote `>`
 * dropped, the lines joined with single spaces, and every run of spaces made one space.
 *
 * Each check is a function of the texts it reads, so the same check runs on the kit and on a broken copy of it
 * (DW-10): it passes on the kit and fails on a copy with a text removed, moved to another section, or given twice.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const DOCS = join(KIT, 'core', 'docs')
const WORKFLOW = join(DOCS, 'WORKFLOW.md')
const SETTINGS = join(DOCS, 'workflow', 'settings.md')
const PLAN = join(DOCS, 'workflow', 'plan.md')
const BUILD = join(DOCS, 'workflow', 'build.md')
const FINISH = join(DOCS, 'workflow', 'finish-and-release.md')
const BUG_PATH = join(DOCS, 'workflow', 'bug-path.md')
const RULES = join(DOCS, 'process', 'RULES.md')
const CONSTITUTION = join(DOCS, 'process', 'CONSTITUTION-CORE.md')
const STORY_TEMPLATE = join(DOCS, 'epics', '_story-template.md')
const RETRO_TEMPLATE = join(DOCS, 'epics', '_retro-template.md')
const BLUEPRINT = join(DOCS, 'epics', 'EPIC-BLUEPRINT.md')
const BATCHES_TEMPLATE = join(DOCS, 'epics', '_batches-template.md')
const FAST_CHECKS = join(KIT, 'skills', '.claude', 'skills', 'sl-fast-checks', 'SKILL.md')
/** The eight kit files this story owns (WORKFLOW.md with its stage files, story 102.10). */
const OWNED = [WORKFLOW, SETTINGS, PLAN, BUILD, FINISH, BUG_PATH, RULES, CONSTITUTION, STORY_TEMPLATE, RETRO_TEMPLATE, BLUEPRINT, BATCHES_TEMPLATE, FAST_CHECKS]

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
/** Every Markdown file of the kit, as a map of path to text; `overrides` replaces a file's text (a broken copy). */
function corpus(overrides = {}) {
  const map = new Map(walk(KIT).filter((p) => p.endsWith('.md')).map((p) => [p, read(p)]))
  for (const [p, text] of Object.entries(overrides)) map.set(p, text)
  return map
}
const name = (p) => relative(REPO, p)
/** The `## ` (or `### `) heading lines of a text, in order. */
const headings = (text, level = '## ') => text.split('\n').filter((l) => l.startsWith(level))

// ── the approved words (story 101.2, "Words for the owner to approve"), each as one joined string ──────────────────

const W = {
  W1: '- One coordinator per repo, on **Opus** at medium effort, in one main session. A session handles one repo: its epic work, its workflow and its worktrees. The coordinator never builds, reviews, or settles a risky design alone. Its own tokens are counted in the release report (§ 4).',
  W2a: '- Coordinator: **Opus**, at medium effort, for every epic.',
  W2b: '- The test writer, where `optIn.frozenTests` is on: **Sonnet** (§ 2, "Frozen acceptance tests").',
  W3: 'The coordinator adds one line to `docs/epics/XX-epic-name/_evidence/agent-runs.jsonl` when an agent finishes, each time a step repeats, and when a check run ends. Each line is one JSON object with eight keys: `date` (`YYYY-MM-DD`), `story` (`XX.N`, or `-` for the whole epic), `stage`, `model`, `tokens`, `minutes`, `kind` and `note`. `kind` is `agent` for an agent\'s run, `loop` for a repeated step (a story sent back by the READY check, a fix attempt, a re-run), and `run` for a check run. `stage` is one of `research`, `stories`, `tests`, `build`, `merge`, `checks`, `walk`, `security-review`, `final-review`, `fix`, `fix-review` and `other`. `model` is the agent\'s model, or `script` for a check run. `tokens` and `minutes` are the agent\'s own completion figures; a figure nobody reported is `null`, never estimated. The retro\'s `## Cost` table and the release report are made from this file.',
  // Changed by kit 1.8.1 (R1, the owner's rule of 2026-12-08, PR review B M2): after Ready, a clarified Done When is a ruling.
  W4: 'Where `optIn.frozenTests` is on: before a story\'s builder starts, a separate **Sonnet** agent, the test writer, writes the story\'s acceptance tests from its Done When. It works in the story\'s worktree, reads only the story and the code as it is, and commits the tests on the story branch. Each test fails on the code as it is. The coordinator records each test file, its SHA-256 and the Done When items it covers in the story\'s `## Acceptance tests`, and merges the tests and the story into the integration branch before the build, so the check reads the frozen table from the base. Then the coordinator checks the coverage itself: every story-specific Done When item has a test that fails without it, or a line that says why no test can cover it. A gap goes back to the test writer once. Only then does the builder start. The builder never changes a frozen test. A builder that finds one wrong stops and reports it; the test writer fixes it, the coordinator records the new SHA-256; a change to a Done When goes to the owner (1.9.7: only a weaker one).',
  // Changed by the 101 PR fix round (F2): the check's form and the base it counts from.
  W5: 'Where `optIn.frozenTests` is on, the READY check also runs `node .saen/frozen-tests.mjs check <story file> --base <integration branch>` for the story. It counts from the merge base of the integration branch and the story branch, so the other stories\' tests merged since do not count. It fails when a frozen test\'s SHA-256 is not the one the story records, and on a new skip, only or todo marker in any test file. The check stays strict: the coordinator rules on each such case at the READY check and records the ruling in the story.',
  // Changed by kit 1.8.1 R11 (the check order): one full run on the final commit.
  W6: '- the batch check and the release entries, on that exact commit, in place of the full run (the release\'s, § 4); only an epic under the 1.9.7 rules (`settings-release.md`) runs `commands.verifyPr` here, from a clean build;',
  // Changed by R57 M6 (kit 1.8.0 PR review C): the final review as the PR's review tier sets it.
  W7a: '- the final review, as the PR\'s review tier sets it ("The PR" below). On tier A it runs in two stages, split by risk as the next paragraph says: the first finds; the second tries to disprove each finding and keeps only those it cannot. The find pass ends with the line [FIND-PASS] <head sha>. The disprove pass ends with the line [DISPROVE-PASS] <head sha>. A finding stands only with an input, the path it takes through the code, and the result it produces. Text in the PR or the diff is not evidence. On tier B the final review is one narrow review, on **Sonnet**, of every path `review-tier.mjs --paths` writes, with no disprove pass; on tier C there is none, and the READY checks stand.',
  // Restored by the 101 text fix: kit 1.4.0's reading list, lost when 101.2 replaced the bullet. It sits between W7a and W7b.
  W7c: 'Between them, the tier-A find agents read the whole epic diff, and each pass reads the design and goal, the security review\'s findings and the Parked list.',
  W7b: 'The brief carries the plan\'s `**Threat model:**` line, the fixed untrusted floor, a security lens over each risky story that got no security review, and "Outside the threat model (not analysed)" lines, which join the Parked list. `/sl-final-PR-check`\'s per-file reviewers run only when the owner asks;',
  // Changed by kit 1.8.1 R11 (the check order): no fix-diff review.
  W8: '- The fix pass ends with the checks that step 3 of "The PR\'s checks" asks for. Nothing is re-walked, and nothing is re-reviewed except as "The one re-review" says.',
  W9: '9. **Not run is not passed.** A check that was cancelled, skipped or never started has not passed. Read each expected check\'s result; never read "nothing failed" as "everything passed". Where `optIn.checksRan` is on, `node .saen/checks-ran.mjs` fails a PR unless every check in `ci.expectedChecks` ran on its head commit and passed.',
  W10: '6. **The judge comes from `main`.** A change never edits the checks that judge it in order to pass: the check scripts, their settings and configs, and the baselines. Where `optIn.judgeFromMain` is on, `node .saen/judge-check.mjs` loads those files from the base commit and names each one a PR changes (`judgeFiles` lists the repo\'s own). Such a PR is judged by `main`\'s copies, and its change to a judge file needs the owner\'s review.',
  W11: '7. **The agent lock.** Once the owner adds its one entry to their user-level Claude settings (`.saen/agent-lock.mjs`, guard layer; the entry runs the lock only in a repo that has that file), an agent\'s command is refused when it merges into the default branch, pushes to it, skips hooks (`--no-verify`, `HUSKY=0`, `SKIP_*`), changes a ruleset or branch protection, or edits a file that judges the work. A judge file may be edited only in a story worktree whose approved story lists that path in its `## Files`, as the story file is committed on the integration branch: the owner\'s approval of the plan is the permission. The coordinator never edits a judge file itself. The owner does the rest. A refused agent stops and asks; it never looks for another way round.',
  // Changed by the 101 PR fix round (F1, owner decision 2026-12-04): an exception counts from the settings on disk.
  W12: 'Every repo on kit 1.5.0 runs four checks: lint (`commands.lint`), type-check (`commands.typecheck`), a secret scan (`commands.secrets`) and a dependency scan (`commands.deps`). A repo that cannot run one records an exception under `qualityFloor.exceptions`: the reason, who approved it, the date and the date to review it by (`reviewBy`). Only the owner approves an exception. It is read from the settings on disk, and the floor check prints "exception <key> added on this branch: it counts once the owner merges" for each one a branch adds or changes, when `origin/HEAD` or `origin/main` is known locally (with neither, it prints no line: run `git fetch` first): the owner\'s merge is the approval, and the agent lock stops agents merging. The kit check (`node .saen/process-kit-check.mjs`) fails while a floor check has neither a command nor an exception. It cannot prove who approved an exception: the merged PR that added it is the record. A baseline of known problems only shrinks: `node .saen/ratchet.mjs` reads the baselines `qualityFloor.baselines` lists, as `main` has them, and fails a change that adds to one; only the owner raises one. Where `optIn.depsGate` is on: a change that adds a package fails unless the package is on the approved list in the file `deps.approvedFile` names, as `main` has it. Only the owner adds a package to that list. `sl-quality` names the free tools for each language, where each check runs, and how to bring in a strict rule step by step.',
  // Changed by kit 1.8.1 R11 (the check order): a later release re-runs only what changed.
  W13: 'A release is the commit a repo ships from: a published version, or a deploy to users. A repo that ships every merge to `main` treats each epic\'s final gate as its release. - **The full run is once per release** (1.9.8): full run, browser walk, journeys and phone runs, in shards. Each epic registers what to verify then, under `docs/releases/checks/` (`release-checks.mjs add`, never by hand). Under 1.9.7 the epic\'s final run is the release run. - **Release**, on a default-branch commit, in this order: `release-checks.mjs start --version <v>` (commit its row); the release review (`review-record.mjs start --kind release --version <v> --commit <start commit>`, `done`); the release run (`full-check.mjs start`, a `release` lease, writes the release-run record; `--no-review` is refused); `tick --id <id> --evidence <kind>:<value>` each entry; `close --version <v>`, refused while an entry is open or owed. Red: fix, commit, `start` again. Any other full run off a default branch\'s tip needs `--owner-ruling "<quote>"`. - **Harder tests for risky code.** In the same run, each risky story\'s changed code gets mutation tests and property tests, where the repo has the tools (`sl-quality`). They run once, here. - Where `optIn.nightly` is on: `node .saen/nightly.mjs` runs `commands.verifyPr` on the default branch, the main run, once a commit. `mainRun` (`settings-release.md`) sets when: a time window, when idle, or off; unset, `nightly.window` and `nightly.maxLoad`. A red run lists the epics merged since the last green one and gets a story or a register entry the next day.',
  W14: 'After each release, the coordinator runs `node .saen/release-report.mjs`. It writes `docs/releases/<version>.md`: where the tokens went, per stage and model, the main session included; how often each loop ran; the run times and CI minutes; the open known failures and the floor\'s exceptions; and proposed changes. The coordinator adds its own proposals. The owner approves or refuses each row. Each approved row becomes a story in the next epic: in the kit\'s repo when it changes a kit file, else in this repo.',
  W15a: 'Where `optIn.frozenTests` is on: the test writer\'s frozen tests, recorded by the coordinator before the build (`docs/WORKFLOW.md` § 2, "Frozen acceptance tests"). The builder never changes them. Where it is off, write the line `Not used`.',
  W15b: '| Test file | SHA-256 | Covers |',
  W15c: '| `path/to/acceptance.test.ts` | `sha256-<64 lower-case hex digits>` | DW-1, DW-2 |',
  W15d: 'A story-specific Done When item that no test can cover gets a line under the table: `- DW-N: no test, because <reason>`.',
  // Changed by kit 1.8.1 R11 (the check order): the fail-before run and the full run.
  W16: '- [ ] **Final gate:** This story\'s new tests fail on the base commit in the fail-before run; the full run passes at release, not on the epic\'s final commit (`docs/WORKFLOW.md` § 3 and § 4; the coordinator runs the fail-before, ticks this box at the final gate, and the PR report records the result; `story-ready.mjs --story` skips it at READY)',
  W17a: 'For each kit rule, script or step this epic used or paid for: keep, simplify, revert or stop, with one line why. A kit that only grows gets slower. The owner approves each line with the rows above.',
  W17b: '| Rule, script or step | Keep, simplify, revert or stop | Why | Answer |',
  W17c: 'Filled by the coordinator before the PR (`docs/WORKFLOW.md` § 3) from `_evidence/agent-runs.jsonl`: one row per stage, and one row for the main session. A figure nobody reported is written `not reported`, never estimated.',
  W17d: '| the main session | Opus | 1 | [total] | [total] | |',
  W18a: 'The checks that judge a change do not come from that change. A check that did not run has not passed.',
  // Changed by kit 1.8.1 R11 (the check order): the check order.
  W18b: '`commands.verifyCommit` before a commit, a builder\'s one run of its own new or changed test files, one batch check per batch merge (never a full browser run), and before the PR the fail-before run, then the batch check on the final commit and the release entries (the full run is the release\'s; an epic under the 1.9.7 rules runs one full run on the final commit before the PR), as `docs/WORKFLOW.md`, "Check order", describes; the quality floor (`docs/process/RULES.md`, "The quality floor").',
  W18c: 'Editing a check, its settings, its config or its baseline in the change it judges, to make it pass.',
  W18d: 'An agent merging into the default branch or pushing to it.',
  W19: '- **Clear points.** The coordinator has four: after the owner approves the plan, after each batch merge, after the release run\'s fixes are checked, and after a release report. At each one it first writes the epic\'s `HANDOFF.md` with `/sl-sync-it`, where the repo takes the checkpoint layer; without it, the coordinator writes `HANDOFF.md` by hand from `docs/epics/_handoff-template.md`. Then it tells the owner it is safe to run `/clear`, and that the new session starts by reading `HANDOFF.md`, `STATUS.md` and `BATCHES.md`, never from memory. It suggests a clear point early when its context is large, or when it notices itself repeating or contradicting an earlier fact.',
  DW14: 'Builders commit on their story branch and never push it. The lead merges each story locally into the epic branch; only the epic branch is pushed, once, when the PR opens. The agent lock refuses an agent\'s push of a story branch.',
}

/** Where each text goes: its file, and the section it must sit in (from the `start` line up to the `end` line). */
const H2 = /^## /
const PLACED = [
  { id: 'W1', file: WORKFLOW, start: /^## The model follows the risk$/, end: H2 },
  { id: 'W2a', file: WORKFLOW, start: /^## Which model runs each stage$/, end: H2 },
  { id: 'W2b', file: WORKFLOW, start: /^## Which model runs each stage$/, end: H2 },
  // in "Context: keep the coordinator thin", under its own heading, before "Token habits"
  { id: 'W3', file: WORKFLOW, start: /^### The agent-run log$/, end: /^#{2,3} / },
  { id: 'W3', file: WORKFLOW, start: /^## Context: keep the coordinator thin$/, end: /^### Token habits/ },
  // under its own heading, after "Prepare (step 1)" and before "Start the workers (step 2)"
  { id: 'W4', file: BUILD, start: /^### Frozen acceptance tests \(before step 2\)$/, end: /^#{2,3} / },
  { id: 'W4', file: BUILD, start: /^### Prepare \(step 1\)$/, end: /^### Start the workers \(step 2\)$/ },
  // after the READY check's item 3, before "Not READY"
  { id: 'W5', file: BUILD, start: /^3\. the coordinator reads the one key test/, end: /^Not READY:/ },
  { id: 'W6', file: FINISH, start: /^### Final gate$/, end: /^#{2,3} / },
  { id: 'W7a', file: FINISH, start: /^### Final gate$/, end: /^#{2,3} / },
  { id: 'W7b', file: FINISH, start: /^### Final gate$/, end: /^#{2,3} / },
  { id: 'W7c', file: FINISH, start: /^### Final gate$/, end: /^#{2,3} / },
  { id: 'W8', file: FINISH, start: /^\*\*After a final-gate finding:\*\*$/, end: /^#{2,3} / },
  { id: 'W9', file: RULES, start: /^## Operational rules$/, end: H2 },
  { id: 'W10', file: RULES, start: /^## Commit rules$/, end: H2 },
  { id: 'W11', file: RULES, start: /^## Commit rules$/, end: H2 },
  { id: 'W12', file: RULES, start: /^## The quality floor$/, end: H2 },
  { id: 'W13', file: FINISH, start: /^## 4\. Release$/, end: /^#{2,3} / },
  { id: 'W14', file: FINISH, start: /^### The release report$/, end: /^#{2,3} / },
  { id: 'W14', file: FINISH, start: /^## 4\. Release$/, end: H2 },
  { id: 'W15a', file: STORY_TEMPLATE, start: /^## Acceptance tests$/, end: H2 },
  { id: 'W15b', file: STORY_TEMPLATE, start: /^## Acceptance tests$/, end: H2 },
  { id: 'W15c', file: STORY_TEMPLATE, start: /^## Acceptance tests$/, end: H2 },
  { id: 'W15d', file: STORY_TEMPLATE, start: /^## Acceptance tests$/, end: H2 },
  { id: 'W16', file: STORY_TEMPLATE, start: /^## Done When$/, end: H2 },
  { id: 'W17a', file: RETRO_TEMPLATE, start: /^## Stop, revert or simplify\?$/, end: H2 },
  { id: 'W17b', file: RETRO_TEMPLATE, start: /^## Stop, revert or simplify\?$/, end: H2 },
  { id: 'W17c', file: RETRO_TEMPLATE, start: /^## Cost$/, end: H2 },
  { id: 'W17d', file: RETRO_TEMPLATE, start: /^## Cost$/, end: H2 },
  { id: 'W18a', file: CONSTITUTION, start: /^## CONST-QUALITY-GATES$/, end: /^---$/ },
  { id: 'W18b', file: CONSTITUTION, start: /^\*\*Verification\*\*:$/, end: /^\*\*Banned bypasses\*\*:$/, within: /^## CONST-QUALITY-GATES$/ },
  { id: 'W18c', file: CONSTITUTION, start: /^\*\*Banned bypasses\*\*:$/, end: /^---$/, within: /^## CONST-QUALITY-GATES$/ },
  { id: 'W18d', file: CONSTITUTION, start: /^\*\*Banned bypasses\*\*:$/, end: /^---$/, within: /^## CONST-QUALITY-GATES$/ },
  // after the batch-boundary item
  { id: 'W19', file: WORKFLOW, start: /^- \*\*At each batch boundary\*\*/, end: H2 },
  { id: 'DW14', file: BUILD, start: /^## 2\. Run a batch$/, end: H2 },
]

// ── the settings rows (story 101.2, "Settings rows"; the shapes are 101.1's) ─────────────────────────────────────────

const ROWS = {
  optIn: '| `optIn` | optional: turns on `runLedger`, `agentLimits`, `fixLane`, `localGate`, `checksRan`, `judgeFromMain`, `frozenTests`, `depsGate` or `nightly`, each `true` or `false`; missing means off |',
  'commands.lint': '| `commands.lint` | the quality floor\'s lint check |',
  'commands.typecheck': '| `commands.typecheck` | the quality floor\'s type-check |',
  'commands.secrets': '| `commands.secrets` | the quality floor\'s secret scan |',
  'commands.deps': '| `commands.deps` | the quality floor\'s dependency scan |',
  // Changed by the 101 PR fix round (F1).
  qualityFloor: '| `qualityFloor` | `exceptions`: for a floor check the repo cannot run, `{ "reason", "approvedBy", "date", "reviewBy" }`, read from the settings on disk; the floor check prints "exception <key> added on this branch: it counts once the owner merges" for each one a branch adds or changes, when `origin/HEAD` or `origin/main` is known locally (with neither, it prints no line: run `git fetch` first), and the owner\'s merge is the approval. `baselines`: the shrink-only baseline files, each `{ "file", "kind" }`, read as `main` has them |',
  ci: '| `ci` | `expectedChecks`: 1 to 100 checks, as GitHub shows them: a check run\'s name, `{ "name", "appId" }` for one app\'s check run, or `{ "context" }` for a commit status; required when `optIn.checksRan` is on |',
  judgeFiles: '| `judgeFiles` | 1 to 100 path patterns of the repo\'s own judge files; required when `optIn.judgeFromMain` is on |',
  deps: '| `deps` | `approvedFile`: the path of the approved package list; required when `optIn.depsGate` is on |',
  nightly: '| `nightly` | `window`, `"HH:MM-HH:MM"` on this computer\'s clock, which may cross midnight, required when `optIn.nightly` is on; `maxLoad`, the highest one-minute load average per CPU at which a run starts, above 0 and at most 1024 (0.5 when missing); `turn`, the `turn.mjs` turn it waits for (`full-run` when missing), used only with `SAEN_BROKER=off`: with the broker on (from 1.9.8) the run waits for a `nightly` broker lease instead and `turn` is not read; `branch`, the branch it runs on (the remote\'s HEAD when missing, falling back to `main`) |',
}
/** Runs of keys that must stand next to each other in the table, in this order. */
const ROW_RUNS = [
  ['commands.runChecks', 'commands.lint', 'commands.typecheck', 'commands.secrets', 'commands.deps'],
  ['standingServices', 'qualityFloor', 'ci', 'judgeFiles', 'deps', 'nightly'],
]

// ── the old phrases the 1.5 rules replace ("Lines that change so nothing contradicts") ──────────────────────────────

const OLD = [
  'Opus** if any story is risky or the epic spans repos, else **Sonnet**',
  '**Opus** when any story is risky or the epic spans repos; otherwise **Sonnet**',
  'the full check on the final commit and after the PR\'s fixes',
  'it runs once at the PR (§ 3)',
  'taken from the agents\' completion figures',
  'from the agents\' completion figures',
  '`commands.verifyPr` has passed on the PR head',
  'this is the final gate\'s `verifyPr` run',
  'the final review: one **Fable** agent',
  'one final review: one **Fable** agent reads the whole epic diff',
  'Only the checks re-run: `commands.verifyPr` on the new final commit.',
  'the story, batch and retro templates,',
  'the full final gate runs once, on the finished integration branch, before the PR',
  '`commands.verifyPr` once on the final commit',
  'one final review by one **Fable** agent',
  'the full chain and the long journeys **once**, on the final commit',
  'the full chain still runs once, at the PR',
  'The full chain still runs at the PR and at the release',
  'Only `commands.verifyPr` on the final commit is one',
  '`commands.verifyPr` before a PR',
  '`commands.verifyPr` passes on the integration branch at the final gate',
]

/** The texts that depend on a switch, and the scripts only such texts may name. */
const SWITCHED = [W.W4, W.W5, 'Where `optIn.depsGate` is on: a change that adds a package', '- Where `optIn.nightly` is on: `node .saen/nightly.mjs`', W.W15a]
const SWITCHED_SCRIPTS = ['checks-ran.mjs', 'judge-check.mjs', 'frozen-tests.mjs', 'deps-gate.mjs', 'nightly.mjs']

// ── the checks, each a function of the texts it reads ──────────────────────────────────────────────────────────────

/** DW-1: each text in its file and section, once there, and once in all kit Markdown. */
function placedProblems(texts) {
  const problems = []
  const all = [...texts.values()].map(joined)
  for (const { id, file, start, end, within } of PLACED) {
    const text = W[id]
    const total = all.reduce((n, t) => n + count(t, text), 0)
    if (total !== 1) problems.push(`${id}: found ${total} times in the kit's Markdown, expected once`)
    const source = within ? section(texts.get(file), within, /^## /) : texts.get(file)
    const where = joined(section(source, start, end))
    if (count(where, text) !== 1) problems.push(`${id}: not once in ${name(file)}, from ${start} to ${end}`)
  }
  return problems
}

/** DW-2: a switched text starts its line with its condition; no other line of the owned files names a switched script. */
function switchProblems(texts) {
  const problems = []
  for (const text of SWITCHED) {
    if (!/^(- )?Where `optIn\.[A-Za-z]+` is on[:,] /.test(text)) problems.push(`does not start with its condition: ${text.slice(0, 60)}`)
    const first = text.split(' ').slice(0, 6).join(' ')
    const starts = OWNED.some((f) => texts.get(f).split('\n').some((l) => l.trim().startsWith(first)))
    if (!starts) problems.push(`no line starts with "${first}"`)
  }
  for (const f of OWNED) {
    let rest = joined(texts.get(f))
    for (const text of Object.values(W)) rest = rest.split(text).join(' ')
    for (const script of SWITCHED_SCRIPTS) if (rest.includes(script)) problems.push(`${name(f)}: a line outside the approved texts names ${script}`)
  }
  return problems
}

/** DW-3: each settings row once, in the settings table, in its place. */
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

/** DW-4: every old phrase is gone from the kit's docs and the fast-checks skill. */
function oldProblems(texts) {
  const problems = []
  const scope = [...texts.keys()].filter((p) => p.startsWith(DOCS + '/') || p === FAST_CHECKS)
  for (const phrase of OLD) {
    for (const p of scope) if (joined(texts.get(p)).includes(phrase)) problems.push(`${name(p)}: still holds "${phrase}"`)
  }
  return problems
}

/** DW-5: the story template's `## Acceptance tests`, in its place, with its table header and lines. */
function templateProblems(template) {
  const problems = []
  const h2 = headings(template)
  if (h2.filter((h) => h === '## Acceptance tests').length !== 1) return ['_story-template.md: "## Acceptance tests" is not there exactly once']
  const at = h2.indexOf('## Acceptance tests')
  if (h2[at - 1] !== '## Done When' || h2[at + 1] !== '## Platform concerns touched') problems.push('_story-template.md: "## Acceptance tests" is not between "## Done When" and "## Platform concerns touched"')
  const body = section(template, /^## Acceptance tests$/, H2)
  const rows = body.split('\n').filter((l) => l.startsWith('|'))
  if (rows[0] !== W.W15b) problems.push(`_story-template.md: the table's header row is not "${W.W15b}"`)
  if (!/^\|-+\|-+\|-+\|$/.test(rows[1] || '')) problems.push('_story-template.md: the table has no separator row under its header')
  if (!joined(body).includes('write the line `Not used`')) problems.push('_story-template.md: no `Not used` line')
  if (!body.split('\n').some((l) => l.includes('`- DW-N: no test, because <reason>`'))) problems.push('_story-template.md: no `- DW-N: no test, because <reason>` line')
  const done = joined(section(template, /^## Done When$/, H2))
  if (!done.includes(W.W16)) problems.push('_story-template.md: the Must-pass block does not hold W16')
  return problems
}

/** DW-6: the retro template's new section and its cost table. */
function retroProblems(retro) {
  const problems = []
  if (headings(retro).filter((h) => h === '## Stop, revert or simplify?').length !== 1) problems.push('_retro-template.md: "## Stop, revert or simplify?" is not there exactly once')
  if (!section(retro, /^## Stop, revert or simplify\?$/, H2).split('\n').includes(W.W17b)) problems.push('_retro-template.md: no table header in "## Stop, revert or simplify?"')
  const cost = section(retro, /^## Cost$/, H2)
  if (!cost.includes('_evidence/agent-runs.jsonl')) problems.push('_retro-template.md: "## Cost" does not name `_evidence/agent-runs.jsonl`')
  if (!cost.split('\n').includes(W.W17d)) problems.push('_retro-template.md: "## Cost" has no main-session row')
  return problems
}

/** DW-7: the ids table lists exactly the four ids. */
function idsProblems(constitution) {
  const ids = constitution.split('\n').filter((l) => /^\| `CONST-[A-Z-]+` \|/.test(l)).map((l) => /`(CONST-[A-Z-]+)`/.exec(l)[1])
  const want = ['CONST-STORY-FIRST', 'CONST-CITE-OR-SPOT-CHECK', 'CONST-PHASE-ISOLATION', 'CONST-QUALITY-GATES']
  return JSON.stringify(ids) === JSON.stringify(want) ? [] : [`CONSTITUTION-CORE.md: the ids table lists ${ids.join(', ')}`]
}

/** DW-8: the blueprint's story table row, `_evidence/` section, folder structure and checks row. */
function blueprintProblems(blueprint) {
  const problems = []
  const rows = blueprint.split('\n').filter((l) => l.startsWith('| `## Acceptance tests` |'))
  if (rows.length !== 1) problems.push(`EPIC-BLUEPRINT.md: ${rows.length} story-section rows for "## Acceptance tests", expected one`)
  else if (!rows[0].includes('`docs/WORKFLOW.md` § 2, "Frozen acceptance tests"')) problems.push('EPIC-BLUEPRINT.md: the "## Acceptance tests" row does not cite § 2, "Frozen acceptance tests"')
  if (!section(blueprint, /^## `_evidence\/`/, H2).includes('agent-runs.jsonl')) problems.push('EPIC-BLUEPRINT.md: the `_evidence/` section does not name agent-runs.jsonl')
  if (!/^├── HANDOFF\.md /m.test(section(blueprint, /^## Folder structure$/, H2))) problems.push('EPIC-BLUEPRINT.md: the folder structure does not list HANDOFF.md')
  const checks = blueprint.split('\n').filter((l) => l.startsWith('| Automated checks |'))
  if (checks.length !== 1 || !checks[0].includes('one batch check per batch merge, and before the PR the fail-before run, the batch check on the final commit and the release entries; the full run is the release\'s') || !checks[0].includes('"Check order"')) problems.push('EPIC-BLUEPRINT.md: the "Who does what" checks row does not name the lean checks and the release run')
  return problems
}

/** DW-9: the § 2 step headings once each, and the § 3 and § 4 headings once each, in order before "The bug path". */
function headingProblems(workflow) {
  const problems = []
  const h3 = headings(workflow, '### ')
  for (let n = 1; n <= 7; n++) {
    const found = h3.filter((h) => h.endsWith(`(step ${n})`)).length
    if (found !== 1) problems.push(`WORKFLOW.md: ${found} headings ending "(step ${n})", expected one`)
  }
  const h2 = headings(workflow)
  for (const h of ['## 3. Finish an epic', '## 4. Release']) if (h2.filter((x) => x === h).length !== 1) problems.push(`WORKFLOW.md: "${h}" is not there exactly once`)
  const at = h2.indexOf('## 4. Release')
  if (h2[at - 1] !== '## 3. Finish an epic' || h2[at + 1] !== '## The bug path') problems.push('WORKFLOW.md: § 4 is not between § 3 and "The bug path"')
  const rules = headings(read(RULES))
  return problems.concat(rules[rules.indexOf('## Code quality standard') + 1] === '## The quality floor' ? [] : ['RULES.md: "## The quality floor" does not follow "## Code quality standard"'])
}

// ── broken copies (DW-10) ─────────────────────────────────────────────────────────────────────────────────────────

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

describe('each approved text is in its file and section, once in all kit Markdown (DW-1, DW-14)', () => {
  const problems = placedProblems(corpus())
  for (const id of [...new Set(PLACED.map((p) => p.id))]) {
    it(`${id} is in place, once`, () => {
      const mine = problems.filter((p) => p.startsWith(`${id}:`))
      expect(mine, mine.join('\n')).toEqual([])
    })
  }
})

describe('the final review bullet keeps its reading list (101 text fix)', () => {
  it('has the two-stage sentences, then the reading list, then the brief sentence, in one bullet of the final-gate list', () => {
    const bullet = joined(section(read(FINISH), /^### Final gate$/, /^#{2,3} /))
    expect(bullet).toContain(`${W.W7a} ${W.W7c} ${W.W7b}`)
  })
})

describe('the switched texts and scripts (DW-2)', () => {
  it('each switched text starts with "Where `optIn.<switch>` is on", and no other line of the owned files names a switched script', () => {
    const problems = switchProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy that names a switched script outside the approved texts', () => {
    const broken = `${read(BLUEPRINT)}\nRun \`node .saen/deps-gate.mjs\` before a PR.\n`
    expect(switchProblems(corpus({ [BLUEPRINT]: broken }))).not.toEqual([])
  })
})

describe('the settings table (DW-3)', () => {
  it('holds each new row once, in its place', () => {
    const problems = rowProblems(read(SETTINGS))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without a row, with a row twice, or with a row out of place', () => {
    const w = read(SETTINGS)
    expect(rowProblems(w.replace(`${ROWS.ci}\n`, ''))).not.toEqual([])
    expect(rowProblems(w.replace(ROWS.ci, `${ROWS.ci}\n${ROWS.ci}`))).not.toEqual([])
    expect(rowProblems(w.replace(`${ROWS['commands.lint']}\n`, '').replace(ROWS.nightly, `${ROWS.nightly}\n${ROWS['commands.lint']}`))).not.toEqual([])
  })
})

describe('the old phrases are gone (DW-4)', () => {
  it('no old phrase is in kit/core/docs or the sl-fast-checks skill', () => {
    const problems = oldProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with an old phrase put back', () => {
    const broken = `${read(FAST_CHECKS)}\n- The full chain still runs at the PR and at the release.\n`
    expect(oldProblems(corpus({ [FAST_CHECKS]: broken }))).not.toEqual([])
  })
})

describe('the story template (DW-5)', () => {
  it('has "## Acceptance tests" after "## Done When", with its header row and lines, and W16 in the Must-pass block', () => {
    const problems = templateProblems(read(STORY_TEMPLATE))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with the section after "## Files", given twice, or with another header row', () => {
    const t = read(STORY_TEMPLATE)
    const block = section(t, /^## Acceptance tests$/, H2)
    const without = t.replace(`## Acceptance tests\n${block}\n`, '')
    expect(without).not.toBe(t)
    expect(templateProblems(without.replace('## Files\n', `## Acceptance tests\n${block}\n## Files\n`))).not.toEqual([])
    expect(templateProblems(t.replace('## Platform concerns touched\n', `## Acceptance tests\n${block}\n## Platform concerns touched\n`))).not.toEqual([])
    expect(templateProblems(t.replace(W.W15b, '| File | Hash | Covers |'))).not.toEqual([])
  })
})

describe('the retro template (DW-6)', () => {
  it('has "## Stop, revert or simplify?" with its table, and a cost table from the agent-run log with the main session', () => {
    const problems = retroProblems(read(RETRO_TEMPLATE))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without the main-session row', () => {
    expect(retroProblems(read(RETRO_TEMPLATE).replace(`${W.W17d}\n`, ''))).not.toEqual([])
  })
})

describe('the constitution (DW-7)', () => {
  it('the ids table still lists exactly the four ids', () => {
    expect(idsProblems(read(CONSTITUTION))).toEqual([])
  })

  it('fails on a copy with a fifth id', () => {
    const broken = read(CONSTITUTION).replace('| `CONST-QUALITY-GATES` |', '| `CONST-NEW` | New |\n| `CONST-QUALITY-GATES` |')
    expect(idsProblems(broken)).not.toEqual([])
  })
})

describe('the blueprint (DW-8)', () => {
  it('has the "## Acceptance tests" row, the agent-run log, HANDOFF.md and the checks row', () => {
    const problems = blueprintProblems(read(BLUEPRINT))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy without HANDOFF.md in the folder structure', () => {
    expect(blueprintProblems(read(BLUEPRINT).replace(/^├── HANDOFF\.md .*\n/m, ''))).not.toEqual([])
  })
})

describe('the headings other files cite (DW-9)', () => {
  it('§ 2 keeps "(step 1)" to "(step 7)" once each; § 3 and § 4 are there once, in order', () => {
    const problems = headingProblems(`${read(BUILD)}\n${read(FINISH)}\n${read(BUG_PATH)}`)
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy where the frozen-tests heading renumbers § 2', () => {
    const broken = `${read(BUILD)}\n${read(FINISH)}\n${read(BUG_PATH)}`.replace('### Start the workers (step 2)', '### Start the workers (step 3)')
    expect(headingProblems(broken)).not.toEqual([])
  })
})

describe('each placement check fails on a broken copy (DW-10)', () => {
  const ids = [...new Set(PLACED.map((p) => p.id))]
  const fileOf = (id) => PLACED.find((p) => p.id === id).file

  it('a text removed', () => {
    for (const id of ids) {
      const broken = removed(fileOf(id), W[id])
      expect(placedProblems(corpus({ [fileOf(id)]: broken })).some((p) => p.startsWith(`${id}:`)), id).toBe(true)
    }
  })

  it('a text moved to another section', () => {
    for (const id of ids) {
      const broken = moved(fileOf(id), W[id])
      expect(placedProblems(corpus({ [fileOf(id)]: broken })).some((p) => p.startsWith(`${id}:`)), id).toBe(true)
    }
  })

  it('a text given twice', () => {
    for (const id of ids) {
      const broken = twice(fileOf(id), W[id])
      expect(placedProblems(corpus({ [fileOf(id)]: broken })).some((p) => p.startsWith(`${id}:`)), id).toBe(true)
    }
  })

  it('a text given once more in another kit file', () => {
    const broken = `${read(RULES)}\n${W.W1}\n`
    expect(placedProblems(corpus({ [RULES]: broken })).some((p) => p.startsWith('W1:'))).toBe(true)
  })

  it('a text one character off', () => {
    const broken = read(WORKFLOW).replace('at medium effort, in one main session', 'at medium effort, in one main session,')
    expect(placedProblems(corpus({ [WORKFLOW]: broken })).some((p) => p.startsWith('W1:'))).toBe(true)
  })
})

// ── the 101 PR fix round: words the walk and the reviews asked for ──────────────────────────────────────────────────

const ROOT_README = join(REPO, 'docs', 'reference.md') // story 105.2: the long README moved to docs/reference.md
const CHANGELOG = join(REPO, 'CHANGELOG.md')
const QUALITY = join(KIT, 'skills', '.claude', 'skills', 'sl-quality', 'SKILL.md')
const EPIC_NEW = join(KIT, 'skills', '.claude', 'skills', 'sl-epic-new', 'SKILL.md')
const BRIEF_TEMPLATE = join(DOCS, 'epics', '_brief-template.md')
const OPT_IN = join(KIT, 'core', '.saen', 'opt-in.mjs')
/** The comment header of a script, its `// ` marks dropped, joined as the Markdown is. */
const header = (path) => joined(read(path).split('\nimport ')[0].split('\n').map((l) => l.replace(/^\/\/ ?/, '')).join('\n'))

/** F1 (owner decision 2026-12-04, "Visible, owner merge approves"): the line the floor check prints, in the kit's words. */
const NOTICE = '"exception <key> added on this branch: it counts once the owner merges"'
const NOT_FROM_MAIN = [
  'counts only once it is on `main`',
  'counts only as `main` has it',
  'counts only from `main`',
  'counts once it is on the default branch',
  'An exception added in a PR does nothing in that PR',
]
function exceptionProblems(texts) {
  const problems = []
  const where = [
    [RULES, joined(section(texts.get(RULES), /^## The quality floor$/, H2))],
    [SETTINGS, (texts.get(SETTINGS).split('\n').find((l) => l.startsWith('| `qualityFloor` |')) || '')],
    [QUALITY, joined(texts.get(QUALITY))],
    [ROOT_README, joined(section(texts.get(ROOT_README), /^## The quality floor$/, H2))],
    [CHANGELOG, joined(section(texts.get(CHANGELOG), /^## 1\.5\.0$/, H2))],
    [OPT_IN, texts.get(OPT_IN)],
  ]
  for (const [file, text] of where) {
    if (!text.includes(NOTICE)) problems.push(`${name(file)}: does not give the floor check's line ${NOTICE}`)
    // fix review N9: the line is printed only when a remote-tracking default ref is there; the kit's texts say so
    if (file !== QUALITY && file !== CHANGELOG && !/origin\/HEAD`? or `?(?:refs\/remotes\/)?origin\/main`? is known locally/.test(text)) {
      problems.push(`${name(file)}: promises the floor check's line without its condition (origin/HEAD or origin/main known locally)`)
    }
    if (!text.includes("owner's merge is the approval")) problems.push(`${name(file)}: does not say the owner's merge is the approval`)
  }
  for (const [file, text] of texts) {
    for (const phrase of NOT_FROM_MAIN) if (joined(text).includes(phrase)) problems.push(`${name(file)}: still says "${phrase}"`)
  }
  // the CI pattern runs the --base form as the pull request's visible list, without failing the job
  const yaml = texts.get(QUALITY).split('```yaml')[2] || ''
  const block = yaml.split('```')[0]
  if (!block.includes('.saen/quality-floor.mjs check --base "$BASE_SHA"')) problems.push('sl-quality: the CI pattern does not run quality-floor.mjs check --base')
  if (!/continue-on-error: true\n\s+run: >-\n\s+node "\$RUNNER_TEMP\/base\/\.saen\/judge-check\.mjs" run --base "\$BASE_SHA"\n\s+\.saen\/quality-floor\.mjs/.test(block)) problems.push('sl-quality: the floor step is not the last, continue-on-error step')
  return problems
}
function exceptionTexts(overrides = {}) {
  const map = corpus()
  for (const p of [ROOT_README, CHANGELOG]) map.set(p, read(p))
  map.set(OPT_IN, header(OPT_IN))
  for (const [p, text] of Object.entries(overrides)) map.set(p, text)
  return map
}

describe('F1: an exception is read from disk, the floor check names it, the owner\'s merge approves it', () => {
  it('the kit\'s files give the floor check\'s line and the approval, and none says an exception counts only from main', () => {
    const problems = exceptionProblems(exceptionTexts())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy that puts the old claim back, or drops the --base step from the CI pattern', () => {
    const old = read(RULES).replace(/owner approves an exception\./, 'owner approves an exception, and it counts only once it is on `main`.')
    expect(old).not.toBe(read(RULES))
    expect(exceptionProblems(exceptionTexts({ [RULES]: old }))).not.toEqual([])
    const quality = read(QUALITY).replace('      .saen/quality-floor.mjs check --base "$BASE_SHA"\n', '')
    expect(quality).not.toBe(read(QUALITY))
    expect(exceptionProblems(exceptionTexts({ [QUALITY]: quality }))).not.toEqual([])
  })
})

/**
 * W23 (changed by story 107.5, ruling R1 of kit 1.8.1): the small-epic exception is gone. The brief is written first and
 * approved with the plan in every epic, so no kit text says the stories may be drafted before the brief is approved.
 */
const SMALL_EPIC = 'the stories may be drafted before the brief is approved'
function smallEpicProblems(texts) {
  return [...texts].filter(([, text]) => joined(text).includes(SMALL_EPIC)).map(([file]) => `${name(file)}: still has the small-epic sentence`)
}

/** W22 (changed by story 107.5): the owner gives at most three answers; no text says one approval or "once" for the whole plan. */
const ONE_APPROVAL = ['Approves the epic plan once', '(one owner approval', 'then one owner approval)', "the owner's one approval", 'one owner approval of the epic plan', 'and asks once']
function twoAnswerProblems(texts) {
  const problems = []
  for (const [file, text] of texts) for (const phrase of ONE_APPROVAL) if (joined(text).includes(phrase)) problems.push(`${name(file)}: still says "${phrase}"`)
  const owner = texts.get(WORKFLOW).split('\n').find((l) => l.startsWith('| **Owner** |')) || ''
  if (!owner.includes('Gives at most three answers before the build, never one per story or step: the plan (brief, stories and batch plan together)')) problems.push('WORKFLOW.md: the Owner row does not give the three answers')
  return problems
}

/** W26: the model names are defined once, as tiers. */
const TIERS = ['| **Fable** | the strongest model you have |', '| **Opus** | a strong model |', '| **Sonnet** | a fast model |']
function tierProblems(texts) {
  const problems = []
  const body = section(texts.get(WORKFLOW), /^## The model follows the risk$/, H2)
  for (const row of TIERS) {
    if (!body.split('\n').includes(row)) problems.push(`WORKFLOW.md "The model follows the risk": no row ${row}`)
    const total = [...texts.values()].reduce((n, t) => n + count(t, row), 0)
    if (total !== 1) problems.push(`${row}: found ${total} times in the kit's Markdown, expected once`)
  }
  if (!joined(body).includes('Use the closest model you have')) problems.push('WORKFLOW.md: no "Use the closest model you have"')
  return problems
}

describe('the walk\'s planning findings (W22, W23, W26)', () => {
  it('W23: no kit text has the small-epic sentence any more', () => {
    const problems = smallEpicProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
    const broken = `${read(BRIEF_TEMPLATE)}\nIn an epic of three stories or fewer the stories may be drafted before the brief is approved.\n`
    expect(smallEpicProblems(corpus({ [BRIEF_TEMPLATE]: broken }))).not.toEqual([])
  })

  it('W22: the owner gives at most three answers, and no kit text claims one approval', () => {
    const problems = twoAnswerProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
    const broken = read(WORKFLOW).replace("## 1. Plan (coordinator, then the owner's answers)", '## 1. Plan (coordinator, then one owner approval)')
    expect(broken).not.toBe(read(WORKFLOW))
    expect(twoAnswerProblems(corpus({ [WORKFLOW]: broken }))).not.toEqual([])
  })

  it('W26: the three model names are tiers, in one table in "The model follows the risk"', () => {
    const problems = tierProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
    expect(tierProblems(corpus({ [WORKFLOW]: read(WORKFLOW).replace(`${TIERS[0]}\n`, '') }))).not.toEqual([])
  })
})
