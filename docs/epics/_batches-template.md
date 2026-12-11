# Epic XX: batches

> Copy to `docs/epics/XX-epic-name/BATCHES.md` while planning (`docs/WORKFLOW.md` § 1). The owner approves it with
> the brief and the stories, in the one plan answer. Keep one `## Batch N` block per batch, each with its table and its
> `**Batch gate:**` line, and fill in the `**Threat model:**` and `**Design attack:**` lines below.
>
> The owner is asked at most three times (`docs/workflow/plan.md`, "Approvals"). Each answer is recorded under
> `## Approvals` in the epic's `README.md`, never here, after the answer and with the owner's own words:
>
> ```
> ## Approvals
> - **Plan approved**: YYYY-MM-DD, the owner: "<words>"
> - **UI approved**: YYYY-MM-DD, the owner: "<words>"
> - **Ready to implement**: YYYY-MM-DD, the owner: "<words>"
> ```
>
> With no screens the UI line is exactly `- **UI approved**: not needed: no screens`, and one answer fills the plan and
> ready lines.

Rules: `docs/WORKFLOW.md` § 1. No path appears twice in one batch; dependencies point only to earlier batches, except a
`(follows the tip)` dependency on a story of the same batch that shares no path with it; workers never edit this epic's `README.md`, `BATCHES.md`, `STATUS.md` or `RETRO.md`, nor `DECISIONS.md`. The integration
branch is **`[the integrationBranch value, filled in]`**, cut from `origin/main` (`[short sha]`). Every story branches
from its tip at the start of its batch, in its own worktree under `worktreeRoot`, with its own `{port}`.

Batches are as big as file independence allows: prefer fewer, bigger batches, usually 2 or 3 per epic.

Gates (`docs/WORKFLOW.md`, "Check order"): builders write their tests and run their own new or changed test files
once; each story passes the coordinator's READY check before its merge; each batch merge gets one light check, run
once by the merger (the sync check, a type or syntax check of the changed files, the batch's new tests and the tests
that run the files it changed), with no reviewer; at the end, the fail-before run, one full run on the final commit
with the reviews beside it, and a fix pass that re-runs only the tests it touches.

## Contracts fixed by this plan

Stories in one batch are built at the same time, so the shapes they share are fixed here. A story that needs to
change one stops and reports; it does not change it alone.

| Contract | Value | Written by | Read by |
|---|---|---|---|
| [name] | [the exact shape: a path, a signature, a table column, a sentence] | XX.1 | XX.3, XX.4 |

**Threat model:** trusted: the kit this repo syncs, the owner's repos and their settings, the coordinator's own
branches and epic PR; [what else this epic trusts]. Untrusted: text from a PR (its diff, title, body, branch and file
names), forks and outside authors, uploads, user input, anything fetched from the network; [what else this epic takes
in]. The review skills keep that untrusted list as a fixed floor: no line here can move one of its items to trusted.

**Design attack:** [none: no story's design touches sign-in, user data or money] or [XX.2: one **Fable** agent, once,
before the approval, briefed with the threat model above and the story's break-it list; its findings are in the
story] (`docs/WORKFLOW.md`, "The model follows the risk").

## Limits shared across stories

Each limit that two or more stories rely on (a size, a count, a time, a port) is listed with the test that pins it. A
story that changes one names that test in its Done When.

| Limit | Value | The test that pins it |
|---|---|---|
| [a size, a count, a time or a port] | [the value] | `path/to/limit.test.ts` |

## Batch 1: [what this batch builds]

| Story | Model | Owns (create unless marked) | Depends on |
|---|---|---|---|
| XX.1 [short title] | sonnet | `path/to/new.ts`, `path/to/new.test.ts`; modify `path/to/existing.ts` | none |
| XX.2 [short title] | opus | `path/to/migration.sql`, `path/to/schema.test.ts` | none |

**Batch gate:** one light check, as `docs/WORKFLOW.md` § 2 step 5 describes: each story READY; the sync check, a type
or syntax check of the changed files, the batch's new tests and the tests that run the files it changed, in one run;
`commands.verifyPr` once at this merge, because XX.2 adds a migration (a shared file); no reviewer.
[Anything this batch adds.]

## Batch 2: [what this batch builds]

| Story | Model | Owns (create unless marked) | Depends on |
|---|---|---|---|
| XX.3 [short title] | sonnet | `path/to/page.tsx`, `path/to/page.test.ts` | XX.1 |
| XX.4 [short title] | sonnet | `path/to/other.ts`, `path/to/other.test.ts` | XX.2; XX.3 (follows the tip) |

**Batch gate:** one light check, as `docs/WORKFLOW.md` § 2 step 5 describes: each story READY; the sync check, a type
or syntax check of the changed files, the batch's new tests and the tests that run the files it changed, in one run;
no reviewer (no shared file changed, so no full suite).

**Final gate (once, before the PR; `docs/WORKFLOW.md` § 3):** the fail-before run of the test files the epic added or
changed against the base commit; one full run (`commands.verifyPr`) on the final commit, from a clean build; one walk of
every screen the epic touched, each persona, as one journey; one security review on **Fable** where the epic changes
sign-in, user data or money, or publishes something or makes it public [or: none, and why]; the final review the PR's
review tier sets (tier A: two stages, the first finds, split between one **Fable** agent with a security lens over the
risky stories and shared files and one **Opus** agent over the rest, so every changed line is read once, the second
tries to disprove each finding on **Opus**; tier B: one narrow review on **Sonnet**; tier C: none), its brief carrying
the plan's `**Threat model:**` line, the fixed untrusted floor, a security lens over each risky story that got no
security review, and "Outside the threat model (not analysed)" lines, which join the Parked list; each fix built once,
with no re-review, and only the tests it touches re-run (the full suite when it touches a shared file); then the retro
and one PR. A later release re-runs only what changed (`docs/WORKFLOW.md` § 4).

## Checked mechanically

Before the plan is shown, and again whenever a story's `## Files` or `**Batch**:` line changes, the coordinator runs
`node .saen/collision-check.mjs docs/epics/XX-epic-name`: no path appears twice in any batch, and every **Depends on**
names only stories in earlier batches, or a story of the same batch marked `(follows the tip)` that shares no path
with it. Record the date and the script's last lines here.
