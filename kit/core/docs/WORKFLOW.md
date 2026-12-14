# Batch delivery workflow

How epics are built in this repo: one **coordinator** session plans the epic, runs its stories in **batches** of
parallel **workers** (each in its own git worktree), merges them into one integration branch, checks and reviews the
result, and reports to the owner. This file is the process source of truth. `docs/process/CONSTITUTION-CORE.md`
(`CONST-STORY-FIRST`, `CONST-PHASE-ISOLATION`) and `docs/process/RULES.md` point here.

This file is part of the process kit. It is identical in every repo and is not edited in a repo. Where a step needs a
value that differs between repos, it names a key of `.saen/process.json`. Read a key with
`node .saen/read-process.mjs <key>`; a missing required key is an error, never a reason to guess.

<!-- workflow:index -->
## Read this first

This file is the core: every session reads it whole. Each stage has its own file under `docs/workflow/`, read when
that stage starts:

| When this starts | Read |
|---|---|
| Research, the brief, the plan and the owner's approvals (at most three asks) | `docs/workflow/plan.md` |
| A batch: prepare, the workers, the merge, the batch gate, clean-up | `docs/workflow/build.md` |
| The final gate, the retro, the PR, the report and the release | `docs/workflow/finish-and-release.md` |
| A bug, or a fix in the fix lane | `docs/workflow/bug-path.md` |
| A step that names a key of `.saen/process.json` | `docs/workflow/settings.md` |

A citation such as `docs/WORKFLOW.md` § 2 step 4 still holds: the heading of that section below names the file that
holds it, under the same heading.

The keys and what each holds are in `docs/workflow/settings.md`.
<!-- /workflow:index -->

The coordinator fills in `{story}` and `{port}` in any `commands.*` value; this is the only way a port reaches a
command. The local gate fills in neither, so it refuses a `commands.verifyCommit` or `commands.verifyPr` that holds one.

## Roles

| Role | Who | Does | Never does |
|------|-----|------|------------|
| **Owner** | Human | Gives at most three answers before the build, never one per story or step: the plan (brief, stories and batch plan together), the mockups when a story has screens, then "Ready to implement?"; with no screens, one answer for the plan and the last ask. Every question to the owner uses the question box with choices, the recommended one first, and is never asked twice (`docs/workflow/plan.md`). Tries the result. Says "merge". Runs logins and credential commands. | — |
| **Coordinator** | The one main session, started inside the repo, on the model "The model follows the risk" gives it (see "Sessions" below); with `sessions.mode: pair` the lead, and the worker session does the building (`docs/workflow/sessions.md`) | Leads: research conclusions, the epic plan and batch plan, rulings and the report. Creates worktrees, starts the design attack, the workers and the PR's reviewers on the model each stage needs, runs the READY check before each merge, has each batch merged and checked, fixes integration breaks, pushes the integration branch, opens the PR. | Writes feature code in place of a worker; merges to `main`; handles tokens. |
| **Worker** | A subagent with a fresh context, one per story, on the story's `Model:` | Implements exactly one story in its own worktree, writes and commits its tests, runs its own new or changed test files once (never the suite, never zero), records its build start and end times in the story evidence, commits on its story branch, reports back. | Touches files outside its story's `## Files`, other than the story file and companion files, which it reports; pushes; opens PRs; bypasses hooks. |
| **Reviewer** | A subagent with a fresh context | Reviews a diff (correctness, security, scope) and reports findings. | Edits code. |

Workers and reviewers start with a fresh context by construction, which is how this workflow satisfies
`CONST-PHASE-ISOLATION`: implementation and verification never run in the planning context. The READY check
(§ 2 step 4) is not the Verify phase of `CONST-PHASE-ISOLATION`: it checks the worker's evidence and paths in the
coordinator's context; the Verify phase is the PR's final review, by agents with a fresh context (§ 3).

## The model follows the risk

The model names in the kit are tiers. Use the closest model you have:

| Name in the kit | Means |
|---|---|
| **Fable** | the strongest model you have |
| **Opus** | a strong model |
| **Sonnet** | a fast model |

- One coordinator per repo, on **Opus** at medium effort, in one main session. A session handles one repo: its epic
  work, its workflow and its worktrees. The coordinator never builds, reviews, or settles a risky design alone. Its
  own tokens are counted in the release report (§ 4).
- **Risky**: a change to how saved user data is stored, migrated or deleted, money, auth/RLS, a migration, untrusted
  input, uploads, response headers, a command that writes or deletes files or runs scripts, a shared file.
- **Design attack**: only when a story's design touches sign-in (auth, sessions, tokens, secrets), who can read
  or change user data (permissions/RLS), how saved user data is stored, migrated or deleted, or money, and is
  new or changes, one fresh **Fable** agent attacks it once before the approval, briefed with the plan's
  threat-model line and the break-it list; its findings are written into the story once. Other risky stories
  get none. A mid-story change to such a design without one is a violation; a changed Done When returns to the
  owner.
- **Break-it list**: each risky story lists its attack cases at plan time; the worker proves every one.
- Build: **Sonnet**; risky **Opus**. A merge: **Opus** when it conflicts, else **Sonnet** or a script. Research,
  check runs, the walk, mock-ups: **Sonnet** or a script.
- **Security review**: one separate **Fable** security review runs at the final gate when the epic changes sign-in,
  who can read or change user data, how saved user data is stored, migrated or deleted, or money (the design
  attack's list above), and also when the epic publishes something (a package, a release, a site) or makes
  something public (a repo, a page, a file). An epic that does none of these gets none.
- Escalate, do not retry: a Sonnet story that fails its READY check twice is rebuilt on Opus; a Sonnet story
  with a High or Medium at the PR is fixed on Opus; the report says how many escalated.
- **Check order:** builders write and commit their tests, run their own new or changed test and check files once (never
  the whole suite, never zero) and a compile check of the files they changed, and record their build start and end times
  in the story evidence. Each batch merge gets one batch check: all unit tests and the browser tests of the changed
  screens, side by side (the batch rule: `docs/workflow/build.md`, "Batch gate"); never a full browser run at a batch.
  At the end, one fail-before run of the test files the epic added or changed against the base commit (only the tests
  checked out), and one full browser run on the final commit with the unit tests green first (the PR rule:
  `docs/workflow/finish-and-release.md`, "The PR's checks"), with the reviews and the walk on the frozen code beside it
  (§ 3; none per story or per batch); the fix pass re-runs the unit tests and the checks it touches, with no re-review; a
  later re-vendor or release re-runs only what changed; the live-session gate runs once per epic, only for guard or
  hook changes. Each step's record is checked by a script (`docs/workflow/build.md`, steps 4 and 5). The commands and
  variables the checks need: `docs/reference.md`, "The batch check and the full run". What still guards quality:
  `docs/workflow/finish-and-release.md`, "Final gate". A repo that has not set `commands.unitAll` keeps the 1.8.4 rules.
- Never cut: a test for every Done When; the fail-before gate (a new test that passes on the base commit is fixed or
  replaced); the full run; the final review its review tier sets (on tier A, every changed line read once); the
  security review where triggered; no loosened check; a selector that selects nothing fails.

A story **fails review** when one of the PR's reviews (§ 3) returns a High or Medium finding in it; its fix is
built on **Opus** when the story was built on Sonnet.
Every story file carries a `**Model**:` line (`sonnet` or `opus`, with the reason when `opus`) and a
`**Risk**:` line, and the batch plan lists the model. Approval of the epic plan covers both.

## Which model runs each stage

- Coordinator: **Opus**, at medium effort, for every epic.
- Research: **Sonnet**.
- Story files (with `Model:`, `Risk:` and a break-it list if risky): **Opus**; a story of a page or less the
  coordinator may write.
- The walk at the PR, personas included: **Sonnet**; it reads screens and settles no risky design.
- The coach `/sl-next`: **Sonnet**, or a script; it reads state and changes nothing.
- A step the coordinator does itself, without starting an agent (the READY check included), runs on the
  coordinator's own model.
- The test writer, where `optIn.frozenTests` is on: **Sonnet** (§ 2, "Frozen acceptance tests").
- Build: **Sonnet**; **Opus** for a risky story.
- The design attack: **Fable** ("The model follows the risk").
- Small mechanical jobs (status pages, re-reading a one-line fix, describing screenshots): **Sonnet** or a script.
- At the PR (§ 3): the fail-before run and the full run as scripts; the walk on **Sonnet**; the security review on
  **Fable**, where triggered; the final review as the review tier sets it: on tier A, one **Fable** agent with a
  security lens over the risky files and one **Opus** agent over the rest find, so every changed line is read once,
  and the disprove stage runs on **Opus** (**Fable** for a High or a file it read); on tier B, one narrow review on
  **Sonnet**; on tier C, none (§ 3); `/sl-final-PR-check`'s per-file reviewers, on **Opus**, only when the owner asks.
- At a release (§ 4): a re-run of what changed since the final run, as a script, with the harder tests for risky
  code where the repo has the tools.
- The fix lane's one final review, where `optIn.fixLane` is on: one fresh **Opus** agent, in place of the epic's
  final review ("The bug path").
- A fix from the PR: on the story's model; **Opus** for a Sonnet story with a High or Medium.

<!-- workflow:index -->
## Research before the plan

In `docs/workflow/plan.md`, under the same heading.

## The brief (written first, approved with the plan)

In `docs/workflow/plan.md`, under the same heading.

## 1. Plan (coordinator, then the owner's answers)

In `docs/workflow/plan.md`, under the same heading: "UI and flow first", the batch rules 1 to 8, "The approval
gate" and "Approvals".

## 2. Run a batch

In `docs/workflow/build.md`, under the same headings: Prepare (step 1), Frozen acceptance tests (before step 2), Start
the workers (step 2), Worker rules (step 3), Merge (step 4), Batch gate (step 5), Clean up (step 6), One machine,
several sessions (step 7), While a check runs (step 8).

## 3. Finish an epic

In `docs/workflow/finish-and-release.md`, under the same headings: Final gate, The retro, The PR, The report.

## 4. Release

In `docs/workflow/finish-and-release.md`, under the same heading, with The release report.

## The bug path

In `docs/workflow/bug-path.md`, under the same heading, with the fix lane.
<!-- /workflow:index -->

## Keeping documents current

- **Decisions.** One journal entry per decision in `DECISIONS.md`, as `docs/process/RULES.md` § "Journal duty"
  describes. During an epic the coordinator writes the entries at each batch gate; workers never edit the file.
- **Architecture docs** change in the same story as the code they describe, and the story's `## Files` names them.
  The batch gate checks that each document describing code the batch changed was updated.
- **The epic's `STATUS.md`** is updated by the coordinator after each batch, with every `[USER]` step mirrored into it.
- **A document that describes removed code** is updated or removed in the story that removed the code.
- **Kit files** are the paths listed in `.saen/process-kit.lock.json`: this file, `docs/epics/EPIC-BLUEPRINT.md`, the
  story, batch, retro and release report templates, the files under `docs/process/`, the scripts under `.saen/` and
  the process skills the repo takes. A path the repo names under `exclude` is its own, and so is
  `docs/epics/_story-product-sections.md`, where a repo has it. Kit files are not edited in a repo.
  `node .saen/process-kit-check.mjs` fails when one's bytes differ from the lock; one edited together with its
  lock hash is caught by the CLI's `saenlabs-kit check`, which compares it with the kit (and fails when the lock's
  kit version is not the CLI's, unless `--allow-version-mismatch`), and by review. A change to one is made in the
  process kit and synced to every repo. Rules for this repo alone go in the product rules file (`productRules`).

## Context: keep the coordinator thin

- Run any shell loop over several items under `bash -c '…'`. The default macOS shell (zsh) does not split unquoted
  variables, so `for s in "a b c"` and `set -- $s` loops break there.
- Each worker and reviewer runs in **its own context window**. The coordinator receives only the final report, so
  twelve workers add twelve short reports to the coordinator's context, not twelve transcripts.
- Worker reports stay under about 250 words: status, commits, each Done When with its evidence, files changed, open
  questions. The evidence itself lives in the story file, not in the report.
- The coordinator never reads a worker's transcript, and reads code only to resolve a conflict or a finding, or for
  the READY check's one key test.
- **State lives on disk**: the epic's `STATUS.md`, the story files, `DECISIONS.md` and the integration branch's git
  log. If the coordinator's session grows long, it tells the owner, who opens a fresh one ("Sessions"). The fresh
  session resumes by reading `docs/WORKFLOW.md`, the epic's `STATUS.md` and `git log <integration branch>`.

### The agent-run log

The coordinator adds one line to `docs/epics/XX-epic-name/_evidence/agent-runs.jsonl` when an agent finishes, each
time a step repeats, and when a check run ends. Each line is one JSON object with eight keys: `date` (`YYYY-MM-DD`),
`story` (`XX.N`, or `-` for the whole epic), `stage`, `model`, `tokens`, `minutes`, `kind` and `note`. `kind` is
`agent` for an agent's run, `loop` for a repeated step (a story sent back by the READY check, a fix attempt, a
re-run), and `run` for a check run. `stage` is one of `research`, `stories`, `tests`, `build`, `merge`, `checks`,
`walk`, `security-review`, `final-review`, `fix`, `fix-review` and `other`. `model` is the agent's model, or `script`
for a check run. `tokens` and `minutes` are the agent's own completion figures; a figure nobody reported is `null`,
never estimated. The retro's `## Cost` table and the release report are made from this file.

`model` is written as 1 to 64 lower-case letters, digits, `.` and `-` (`sonnet`, `opus`, `fable`, `script`): the
release report names and skips a line whose `model` has any other character, such as `Sonnet 4`.

### Token habits (the coordinator, every session)

1. Brief each agent with the goal, file paths and any break-it list; ask for 200 words, Highs and Mediums
   one line each, details in a file.
2. Use a fresh agent per job; never message one with a long history.
3. Do not poll: arm the watchdog (`docs/workflow/build.md`, step 2) in the turn an agent or a long run starts.
4. Run one-command checks as scripts; read the exit code and tail.
5. At each batch boundary, write `STATUS.md` and its Next Session Notes, then go on; if the session has grown
   long, tell the owner, who opens the next one.
6. Nothing runs in the background except builds, the one final check, and, where agent limits are on,
   `full-check.mjs wait`: no re-verification agents, no agent or timer loop that spends tokens; the watchdog and the
   watchman, both scripts, are allowed; idle local stacks are stopped.
7. **Agent limits (opt-in, a trial).** Where `optIn.agentLimits` is on, an agent writes a short handoff at about 150k
   tokens. This is a trial: the token saving is modelled on one run, not measured, and its effect on quality is
   untested. For a worker or reviewer, the coordinator starts a fresh agent that continues the same job. This is not a
   second review. The coordinator itself tells the owner, who opens the next session ("Sessions"). No agent watches
   the full check. Wherever §§ 2 to 4 and the fix lane call for `commands.verifyPr` on this repo's own branch, never
   on a PR under review, and no skill is running the check, the coordinator starts it with
   `node .saen/full-check.mjs start`, filling in `--story` and `--port` where the command needs them. It then runs
   `node .saen/full-check.mjs wait` once, as a background command that wakes its session, and reads only the short
   result. It opens the log only when the result is not `passed`. Only `passed`, for the exact commit being checked,
   counts; any other result, or none, is not a pass. Nor is a result that says `(state folder overridden)`. A skill's
   own check block runs exactly as that skill says; this rule never replaces it. The check itself, and when it runs,
   do not change.
8. **Post a status while you wait.** While agents or runs go, write the owner one line at least every 10 minutes: what
   runs and what is next. Where the repo takes the `guard` layer and the owner has turned the session guard on, it holds
   a stop once, and never twice within 10 minutes, with `session-guard: post a one-line status (what runs, what is next)
   before waiting again`, when work still runs at the end of a turn that held no message for 10 minutes; the status line
   answers it.

## Sessions

- **The owner opens one main session**, on the coordinator's model ("The model follows the risk"), in the repo, for
  the coordinator. The coordinator session starts inside the repo, so the repo's hooks apply. That session starts
  every worker and reviewer itself, as parallel subagents in their own worktrees. No extra sessions are needed.
- **At each batch boundary** the coordinator writes `STATUS.md` and its Next Session Notes, so a fresh session could
  resume from them, and goes on in the same session. When the session has grown long, it tells the owner, who opens
  the next session: only the owner opens sessions. The coordinator never stops and waits idle for the owner.
- **Clear points.** The coordinator has four: after the owner approves the plan, after each batch merge, after the
  release run's fixes are checked, and after a release report. At each one it first writes the epic's `HANDOFF.md`
  with `/sl-sync-it`, where the repo takes the checkpoint layer; without it, the coordinator writes `HANDOFF.md` by
  hand from `docs/epics/_handoff-template.md`. Then it tells the owner it is safe to run `/clear`, and that the new
  session starts by reading `HANDOFF.md`, `STATUS.md` and `BATCHES.md`, never from memory. It suggests a clear point
  early when its context is large, or when it notices itself repeating or contradicting an earlier fact.
- The owner opens another session only for an interactive login the coordinator cannot do, or to watch a worker live.
  The coordinator says exactly which command to run. In `pair` mode the owner opens both (`docs/workflow/sessions.md`).
- If the owner has opened other sessions, the coordinator hands work to them in the same roles (`ListAgents`,
  `SendMessage`) instead of waiting for them.
- Planning can happen elsewhere. Building always happens in the coordinator session (in `pair` mode, the worker).
