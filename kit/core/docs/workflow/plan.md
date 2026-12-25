<!-- workflow:index -->
# Workflow: plan

Part of `docs/WORKFLOW.md`, which every session reads first; read this file when research, the brief or the plan starts.
The headings and step numbers are the ones `docs/WORKFLOW.md` cites.
<!-- /workflow:index -->

## Research before the plan

- Before writing the plan, the coordinator lists what it needs to know: the code the epic changes, the rules that
  apply, and the outside documentation of any library or service involved.
- Sonnet agents do the reading and searching. Each returns what it found, with file paths and line numbers or links,
  and draws no conclusions.
- The coordinator draws the conclusions. It reads the source of at least one high-weight claim per report itself
  before relying on it (`CONST-CITE-OR-SPOT-CHECK`).
- The findings are saved in the epic's `_evidence/` folder
  (`docs/epics/XX-epic-name/_evidence/research-<topic>.md`, see `docs/epics/EPIC-BLUEPRINT.md`), and the plan cites
  the file. A conclusion the plan relies on never lives only in a session transcript.
- A measurement in the plan says its date.

## The brief (written first, approved with the plan)

Before any story file is drafted, the coordinator writes the epic's brief, `docs/epics/XX-epic-name/BRIEF.md`, from
`docs/epics/_brief-template.md`. The summary comes first, two pages at most so it is read in full: the goal, the users,
what is in and out of scope, the research conclusions (each citing its `_evidence/` file), the main choices with the
alternative not taken, the risks, the open questions (each with the coordinator's recommendation) and the rough story
list (titles only). When the work adds or changes a screen, the brief lists each new or changed screen and its states,
and the mockups follow once the plan is approved: each screen in each state (empty, loading, error, success, no access)
and the flow between them, drawn with the product's existing theme and components, kept under `_evidence/mockups/` and
linked from the brief. When no user sees the work, a short spec takes the mockups' place: what goes in, what comes out,
what it refuses, and the contracts other code relies on. The brief has no approval of its own and is not shown alone:
the owner sees it with the stories and the batch plan, as the one plan answer (§ 1, "Approvals").

Once the plan is approved, the mockups are committed under `_evidence/mockups/` and are
linked from each story's `## Screens and flow`, not from the brief, and the plan page is run again and shows them.
`BRIEF.md` is not edited for them; a later edit is judged as "Approvals" says.

The coordinator then drafts the stories and the batch plan from the brief, before the owner is asked anything; each
story names the brief items it covers, and the stories carry the detailed behaviour. The plan answer (§ 1, "The
approval gate") covers the brief, the stories and the batch plan together. A change after that answer that drops or
shrinks what the brief promised comes back to the owner before any story changes; any other change is the
coordinator's recorded ruling. One that edits an approved story's spec still comes back ("The approval gate").

A bug needs no brief: it is a bug-fix story or a fix-lane fix, which states what is wrong, how to reproduce it and
what should happen, and starts with a test that fails. A bug fix that changes a screen shows the planned screen before
it is built. A bug-fix story's one answer, on its plan, is recorded as `Plan approved` (`docs/workflow/bug-path.md`).

## 1. Plan (coordinator, then the owner's answers)

An epic folder holds the files `docs/epics/EPIC-BLUEPRINT.md` lists: the README, the status file, the batch plan, the
stories and, at the end, the retro. The epics folder is `docs/epics` in every repo.

Each story has a `**Screens**:` line (routes, each starting `/`, or `none`). Before a batch starts, the lead runs
`node .saen/screen-collision.mjs screens docs/epics/XX-epic-name` and `node .saen/collision-check.mjs
docs/epics/XX-epic-name --screens`: two stories of one batch never share a screen, or a page under it.
One builder works a story's tasks in
order, in one context.
Each story is a tight spec written from `docs/epics/_story-template.md`: `## Goal`, `## Done When` (each item provable
with one command or one browser check), `## Files` (Create/Modify), a `**Model**:` line, a `**Risk**:` line and, for a
risky story, its `## Break-it list` ("The model follows the risk"). **`## Files` is the ownership contract**: a
worker may touch only those paths, plus its own story file.

**UI and flow first.** When an epic, story or fix adds or changes anything a user sees (a screen, a page, a form, a
message, a flow), the plan shows it before any backend, API, data or middle-layer code is written:

- a mockup or storyboard of each screen and each state (empty, loading, error, success, no access);
- the flow between them, with the user's main paths;
- the main UI/UX choices and anything left open.

The owner approves it, and the story records the approved version (a link or file). Only then does building start. An
existing design system is used as it is. Work that changes nothing a user sees says "No UI" in the story. A fix-lane
fix that changes a screen shows the planned change before it is built, and before/after in the PR. In an epic, the
mockups are the second ask, after the plan answer and before "Ready to implement?" (§ 1, "Approvals").

The batch plan, `BATCHES.md`, is written from `docs/epics/_batches-template.md`. It lists the batches in order, with
each story's model. It also carries the plan's `**Threat model:**` line: what the epic trusts and what it does not,
each list filled in for this epic. A batch is a set of stories that can be built at the same time. Batches are as big
as file independence allows: prefer fewer, bigger batches, usually 2 or 3 per epic, because each batch merge costs one
batch check (`docs/WORKFLOW.md`, "Check order"). The rules:

1. **No shared files inside a batch.** No two stories in one batch create or modify the same path. If they would,
   split the file, move one story to a later batch, or move the shared part into a foundation story. The
   coordinator runs `node .saen/collision-check.mjs docs/epics/XX-epic-name` before the plan is shown and whenever
   a story's `## Files` or `**Batch**:` line changes: it fails on a path in two stories of one batch and on a
   dependency that does not point backwards (rule 6).
2. **Shared files have one owner per batch.** The package manifest and the lockfile, global styles and theme tokens,
   request middleware, the root layout, the environment contract, the security document and database migrations may
   each appear in at most one story per batch. Foundation work goes in batch 1.
3. **One migration story per batch.** Migrations are created with the database tool's own command in the worktree and
   merged in batch order.
4. **Workers never edit `DECISIONS.md` or `STATUS.md`.** The coordinator records decisions and progress at the end of
   each batch.
5. **Size.** A story is one concern a worker can finish and verify in one run (about ten files at most).
6. **Dependencies point backwards only.** A story may depend on stories in earlier batches, never on one in the same
   batch. One exception: a story whose Depends on line names a story of the same batch with `(follows the tip)` starts
   with that batch and works against the integration branch's latest commit; once the story it follows has merged, it
   re-vendors once from that tip, reaches READY, and is merged after it. The two may share no file. The collision check
   accepts the marker only in that case. A story that writes a column, table or key another story in the same batch
   creates is a dependency too: move it to the next batch.
7. **Shared tests and data are owned.** A spec or fixture that asserts another story's output (an end-to-end test, a
   catalogue test, a route smoke table) is listed in the cell of the one story allowed to change it in that batch.
   Where two stories in a batch meet at a contract, plan a contract test in an earlier batch and an integration story
   at the end of the batch.
8. **Personas are walked once, at the PR.** The plan names the product's user personas and the screens each one
   uses. The one walk of § 3 takes every persona through the built screens. An epic with no screens says so.

Each story's release checks are planned with it: what `release-checks.mjs add` will register for it (§ 4).

**The spec check comes first.** Commit the stories and `BATCHES.md`, then run `node .saen/plan-gate.mjs check --epic
<folder>`: it prints each problem of the tight-spec bar below at HEAD and exits 1 while there is one. Fix them before
the attack, so the attack judges a plan that can pass.

**The design attack is the plan review**, one per epic. After the stories and the batch plan, the spec check and the
collision check (rule 1), one fresh **Fable** agent attacks the whole plan once: the design, whether any builder can
build each story with no design choice of its own, the threat cases of risky stories, limits and numbered risks. Its
brief carries
`Stage: design-attack`. Record it: `node .saen/review-record.mjs start --epic <folder> --commit <plan commit> --kind
design-attack`, then `done --id <id> --findings <ids|none>` (ids `<story id>-<H|M|L><n>` or `E-<H|M|L><n>`), and
`fixed --id <id> --commit <sha>` once for the commit that writes the findings into the stories. The plan is shown after
it.

**The tight-spec bar** (`plan-spec.mjs`, `plan-gate.mjs`). Under the 1.9.8 rules the "Ready to implement?" question is
refused, and a Ready record does not count, until every story passes it and a done design attack covers the **plan
hash**: a hash over each story's Goal, Tasks, Done When (ticks and evidence aside), Files, Risk line, Model line and
Break-it list, and `BATCHES.md`. A later change to any of them needs a new design attack. A story has:

- `## Goal`, `## Tasks`, `## Done When` and `## Files`, each once; a `**Model**:` line (`sonnet`, or `opus` with a
  reason in brackets of 3 or more words); a `**Risk**:` line (`none`, or `risky — <text>`);
- every Done When item `DW-<n>` with its evidence: `(test: <path>)`, `(screenshot: <path>)`, `(log line: <text>)`,
  `(live row R<n>)` or `(manual: <text>)`; the template's five fixed lines need none;
- each task naming `Files:` and `Meets:` DW ids, every DW id met and every Files path in a task;
- Files items `Create:`, `Modify:` or `Delete:` with one backticked path (no `*`, `?`, `...` or trailing `/`);
- no `TBD`, `TODO`, `decide`, `as needed`, `if useful`, `if needed`, `where sensible`, `or similar`, `and so on` or
  `etc` in Goal, Tasks, Done When or Files;
- risky by its `Risk` line or a Files path matching `riskyPaths`: at least 3 break-it items `- [ ] **B-<n>**`, naming
  each finding id the attack recorded against it.

**The approval gate.** The coordinator runs `node .saen/plan-page.mjs docs/epics/XX-epic-name`, shows the owner the page
it writes (`_evidence/plan.html`: the brief, the batch plan and the stories) and asks for the plan answer, once. The
other asks follow in the order of "Approvals" below. The plan approval covers every batch in that plan, including each
story's model, commits on story and integration branches, pushing the integration branch and opening the PR. Between
batches the coordinator writes progress and its Next Session Notes in `STATUS.md` and goes on, in the same session
unless it has grown long ("Sessions"). Once "Ready to implement?" is answered, the coordinator finishes the epic, every
story and batch, the PR and the report, without asking anything more. The one exception is the report's rows, which the
owner answers before the PR opens where the `guard` layer is on. Every other decision is its own researched, recommended
ruling, recorded in `BATCHES.md` or `STATUS.md` and listed in the report.

- Stop and ask only for something urgent or critical:
  - a new paid service, a cost, or a step only the owner can do (credentials, 2FA, a merge to `main`, a publish);
  - a security or privacy trade-off that lowers protection;
  - a change that drops or shrinks what the approved brief promised (a Done When removed or weakened).
  - a change to an approved story's Done When, Files, Risk line, Model line or Break-it list, or to the contracts and
    limits tables of `BATCHES.md` (1.9.8: the commit is refused until the owner answers again, the same one question;
    ticks and `- →` evidence lines do not count).
- Rule and record instead of asking:
  - a story added to carry out an approved ruling;
  - a story added with a `**Fixes batch check**` line;
  - design changes after a design attack;
  - a failure that survives two fixes. Escalate the model, then try a different approach. Ask only if it still
    blocks the epic.
- The retro's rows (§ 3) do not block the PR: they go in the report and the PR, for the owner to approve after.
- Every question to the owner uses the question box with choices, the recommended one first, never a prompt that only
  wants a yes. A question the owner has answered is never asked again in the same words: the ask guard refuses it.
  After a `change` answer or a refusal, ask a new question that names what changed.

### Approvals

The owner is asked at most three times before the build, never once per story or per step. The order:

1. **The plan.** One answer covers the brief, the stories and the batch plan together, shown as the plan page. The
   coordinator drafts the brief and the stories first, so there is no separate brief approval.
2. **The mockups,** only when a story has screens (its `## Screens and flow` is not `No UI`): every new or changed
   screen in each state, with the flow between them.
3. **"Ready to implement?"**, always the last ask.

With no screens there is one question, "Approve the plan; ready to implement?", and its one answer fills both `Plan
approved` and `Ready to implement`. Each answer is recorded under `## Approvals` in the epic's `README.md`, one line
each, exactly:

```
- **Plan approved**: YYYY-MM-DD, the owner: "<words>"
- **UI approved**: YYYY-MM-DD, the owner: "<words>"
- **Ready to implement**: YYYY-MM-DD, the owner: "<words>"
```

With no screens, the second line is exactly `- **UI approved**: not needed: no screens`. The coordinator writes a record
only after the answer, never for an answer the owner did not give. The words are the owner's own, copied from the
answer (the option chosen, or the text typed), and the line ends with ` (session <id>)`: the id of the session the
answer was given in, which is the name of that session's log file without `.jsonl`. Each key is written once.
The words are 3 to 500 characters, and under 12 they must be the whole answer (`yes` fits only an answer that is just
`yes`). The date is the answer's day in UTC or a day either side of it.
When the epic has a `BRIEF.md`, the `Plan approved` line also carries ` (brief <hex>)` between the closing quote and
` (session <id>)`: the 8 hex digits `node .saen/approvals.mjs brief docs/epics/XX-epic-name` prints for the brief the
owner approved. A `BRIEF.md` changed after that refuses the build until the plan is approved again only when a line
under `### In scope` or `### Out of scope` is added, removed or changed, or one of those headings is missing or
doubled; any other change passes and is listed in the PR report with the changed mockups.

Commit the epic folder before you show the plan page: an answer older than the folder's first commit does not count.
An answer counts for a record only when it, or the question it answers, holds the record's key (`plan`; `screen`,
`mockup` or `ui`; `ready to implement`), it does not start with a refusal (`no`, `not`, `don't`, `wait`, `stop`,
`change`, `hold`), it names no other epic, and no other epic's README quotes it: name the epic in the question
("The plan for epic NN is ready..."). With screens, the "Ready to implement?" answer comes after the mockups answer.

A script checks these lines in every repo: a record counts only when its words are in a real message of the owner in
that session's log (`node .saen/approvals.mjs check <epic folder>`), and a record whose words are not found counts as
missing. `node .saen/story-ready.mjs` prints the same verdict. Where the repo takes the `guard` layer, the guard also
refuses, until all the records the epic needs hold, a story worktree or branch, a builder's start, and a code commit on
a story branch or the epic's integration branch (`docs/reference.md`, "The approvals gate"); without it nothing blocks.
Only the epics in the kit lock's `approvalsExempt` are exempt: the epic folders git tracked at the repo's first sync at
kit 1.8.1, which that sync writes into the lock; no date exempts an epic. An exempt epic stays exempt for all its
stories. The gate is on once that lock is on the default branch, or from `approvals.since` when a repo sets it. A
bug-fix epic needs `Plan approved` only (`docs/workflow/bug-path.md`). When one of its stories has screens, it needs `UI
approved` too.

`approvals.mjs check` reads each record's words in the log of the session the record names (a record with no session,
in the caller's session) and exits 1, never "approved", when the words were not checked. The epic folder is committed
before the question. With screens, `UI approved` counts only when every story with screens links a mockup committed
before the owner's answer, so a rebase or amend that rewrites the commit adding a mockup voids it; without the
guard layer that order rests on the committer's dates. Epics the owner approved before kit 1.8.4 reached the default
branch keep the old mockup rule: git's commit times and the session log decide, with no lock field or list. Ask each
approval in its own question: until a repo runs 1.8.4, two asked in one question box are read as one owner message,
and the second is refused.

A UI change after the plan approval re-opens it only when it drops or weakens a Done When. After the last answer,
only the stop-and-ask cases of "The approval gate" ask again. Under the 1.9.8 rules any change to a Done When is one.

**Three approvals, no more.** After the last answer, a change to a mockup the owner approved needs no new yes: rewritten
in place, or the same file moved from a path committed at the `UI approved` answer. The PR report lists each one, with
its before and after, under "Mockups changed after approval", and `check-gate.mjs pr` refuses a report whose list
differs from the PR head. These still need the owner's yes: a line of the brief's `In scope` or `Out of scope`; a story
added or removed; a `## Done When` line removed, or its heading gone or doubled; a new or removed mockup; a story that
had no screens gaining one; under the 1.9.8 rules, any change to an approved story's Done When, Files, Risk, Model or
Break-it list; and the stop-and-ask cases of "The approval gate" (a cost, an owner-only step, a security trade-off,
the merge).

In `pair` mode (`docs/workflow/sessions.md`) the lead asks each question and writes each record with `(session <the
lead's id>)`; the worker never asks, and its log never counts as the owner's.
