<!-- workflow:index -->
# Workflow: the bug path

Part of `docs/WORKFLOW.md`, which every session reads first; read this file when a bug or a fix-lane fix starts.
The headings and step numbers are the ones `docs/WORKFLOW.md` cites.
<!-- /workflow:index -->

## The bug path

A bug is fixed through a story, like any other change (`CONST-STORY-FIRST`), except where the fix lane below applies.

- A bug in a story's own work, found before the story reports, is fixed by that story's worker within its `## Files`.
- A bug found at a batch gate or at the final gate goes back to the story that caused it. The fix is committed with
  the story's id, and the gate re-checks the fix as its section says (§ 2 step 5; § 3 "After a final-gate
  finding").
- Unless the fix lane below applies, a bug found outside an epic gets a bug-fix story before any code changes
  (`CONST-STORY-FIRST`), written from the story template (its title or Goal says fix, bug or regression). The
  story goes in the epic the code belongs to when that epic is still open; otherwise in a new epic folder, which
  may hold that one story and a one-batch plan. It needs no brief, and the plan page (`node .saen/plan-page.mjs`)
  works without one. The owner gives one answer, on the plan (the table below), recorded as `Plan approved` under
  `## Approvals` in the folder's README; with no `BRIEF.md`, one batch and only bug-fix stories, no other record is
  needed (`docs/workflow/plan.md`, "Approvals"). A bug-fix story with screens also needs the `UI approved` record.
- Every bug fix follows the Bug Fix Loop in `docs/process/RULES.md`: reproduce, state the root cause, fix,
  re-reproduce, add a regression test, adjacent grep. The story's `## Test Evidence`, or the fix note, holds the
  regression test with its failing and passing runs.
- A Sonnet-built story with a High or Medium from the PR's reviews is fixed on Opus (see "The model follows the
  risk"). A failure that survives two fix attempts escalates the model, then tries a different approach, and goes to
  the owner only if it still blocks the epic, as § 1 says.

| The bug | What is written | The owner's answer |
|---|---|---|
| In a story's own work, before the story reports | nothing new: the story's worker fixes it within its `## Files` | none |
| Found at a batch gate or at the final gate | the fix, under the story that caused it | none, unless a Done When or the Goal changes |
| Outside an epic, fix lane off (the default) | a bug-fix story and a one-batch plan, no brief | one answer, on the plan, recorded as `Plan approved` |
| Outside an epic, fix lane on, not risky, at most five files | a fix note | none; the owner merges the PR |
| One that changes a screen | the planned screen in the story's `## Screens and flow`, or in the fix note | approved with the plan; in the fix lane, shown, not approved |

**The fix lane (opt-in).** Only where `optIn.fixLane` is on and `fixLane.riskPaths` is set, both in the merge base with
`origin/main` (`node .saen/opt-in.mjs show --commit "$(git merge-base origin/main HEAD)"`); with only the switch on, the
guard refuses a new fix branch. A bug found outside an epic may be fixed
on a fix note instead of a story when the fix is not risky ("The model follows the risk"; unclear counts as risky) and
changes at most five files. Every changed path counts, tests and generated files included; only the note does not.
Before any code, write `docs/fixes/YYYY-MM-DD-<slug>.md`, at most one page: the goal, the root cause, the failing test
with its command, and the files; by the final commit it also lists the six bug-fix steps with their evidence
(`CONST-CITE-OR-SPOT-CHECK`). One change is never split across several notes to fit the limit. Work on a
`fix/<slug>` branch and follow the Bug Fix Loop. On the final commit, run `node .saen/fix-lane-check.mjs` and put its
result in the PR. Anything but exit 0 with both result lines means: stop and write the story. A yes does not show
that the fix is low risk; that still needs judgement. Run `commands.verifyPr` once on that commit (the lane goes to
`main` and is released on its own). Under the 1.9.8 rules that run is a full run off the default branch, so it takes
an owner ruling: the owner's own words asking for it, holding `full run`, quoted as
`node .saen/full-check.mjs start --owner-ruling "<the words>"` (a fix branch has no epic, so no Ready record is asked;
each message is used once); its pass record then lets the pre-push hook through. A commit that changes only documents
after a passed release run (the release close commit) needs no ruling. Then one fresh **Opus** agent reviews the
whole diff once, as the final review. It checks that the result names this commit, runs the merge base's copies of
`fix-lane-check.mjs` and `opt-in.mjs` together from a temporary folder, with the repo as the working folder
(`git show <merge base>:.saen/<name>` into that folder; if the merge base has no copy of
either script, the lane is off: stop and write the story), and judges the risk itself, and the changed screens are
walked (none: the PR says so). Findings are fixed once, and only the checks, this script included, run again; a
failure that survives two fix attempts escalates the model, then tries a different approach, and goes to the owner
only if it still blocks. If the fix turns out to be risky, or needs a sixth file,
stop and write the story. No fix needs its own approval; only the owner merges.

A fix that changes a screen also follows "UI and flow first" (§ 1). Where `optIn.fixLane` is on, a fix-lane fix that
changes a screen shows the planned change in its fix note, before any code (a mockup or a screenshot of the planned
change), and before/after in the PR; it needs no separate approval, as the lane says.

**In `pair` mode** (`docs/workflow/sessions.md`) the worker makes the `fix/<slug>` branch, in a worktree of its own and
never in its epic's, and runs the fix's checks and review; the lead does not. With no worker open the pair has no path
of its own for a fix: the lead tells the owner, and uses the logged `SAEN_GUARD_OVERRIDE` only when the owner says so in
the lead. An agent start takes it only from the environment the session was opened with.
