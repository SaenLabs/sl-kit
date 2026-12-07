<!-- workflow:index -->
# Workflow: plan

Part of `docs/WORKFLOW.md`, which every session reads first; read this file when research, the brief or the plan starts.
The headings and step numbers are the ones `docs/WORKFLOW.md` cites.
<!-- /workflow:index -->

## Research before the plan

- Before writing the plan, the coordinator lists what it needs to know: the code the epic changes, the documents and
  rules that apply, and the outside documentation of any library or service involved.
- Sonnet agents do the reading and searching. Each returns what it found, with file paths and line numbers or links,
  and draws no conclusions.
- The coordinator draws the conclusions. It reads the source of at least one high-weight claim per report itself
  before relying on it (`CONST-CITE-OR-SPOT-CHECK`).
- The findings are saved in the epic's `_evidence/` folder
  (`docs/epics/XX-epic-name/_evidence/research-<topic>.md`, see `docs/epics/EPIC-BLUEPRINT.md`), and the plan cites
  the file. A conclusion the plan relies on never lives only in a session transcript.
- A measurement in the plan says the date it was taken.

## The brief (the owner's first answer, before the stories)

Before any story file is drafted, the coordinator writes the epic's brief, `docs/epics/XX-epic-name/BRIEF.md`, from
`docs/epics/_brief-template.md`, and shows it to the owner. The summary comes first, two pages at most so it is read
in full: the goal, the users, what is in and out of scope, the research conclusions (each citing its `_evidence/`
file), the main choices with the alternative not taken, the risks, the open questions (each with the coordinator's
recommendation) and the rough story list (titles only). When the work adds or changes a screen, the mockups follow:
each new or changed screen in each state (empty, loading, error, success, no access) and the flow between them, drawn
with the product's existing theme and components, kept under `_evidence/mockups/` and linked from the brief. When no
user sees the work, a short spec takes the mockups' place: what goes in, what comes out, what it refuses, and the
contracts other code relies on. The owner approves the summary with its mockups or its spec, or changes them; the
brief records the date and the owner's words on its `**Approved**:` line. No story file is written before that line
is filled.

After the approval, the coordinator drafts the stories and the batch plan from the brief; each story names the brief
items it covers, and the stories carry the detailed behaviour. The plan approval (§ 1, "The approval gate") is then a
short check that the stories match the approved brief. A change to the brief's goal, scope, mockups or spec after its
approval comes back to the owner before any story changes.

A bug needs no brief: it is a bug-fix story or a fix-lane fix, which states what is wrong, how to reproduce it and
what should happen, and starts with a test that fails. A bug fix that changes a screen shows the planned screen before
it is built. In an epic of three stories or fewer the stories may be drafted before the brief is approved; the
owner's one answer approves the brief and the plan together.

## 1. Plan (coordinator, then the owner's second answer)

An epic folder holds the files `docs/epics/EPIC-BLUEPRINT.md` lists: the README, the status file, the batch plan, the
stories and, at the end, the retro. The epics folder is `docs/epics` in every repo.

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
fix that changes a screen shows the planned change before it is built, and before/after in the PR. In an epic, these
mockups are the brief's mockups, so the owner approves them before the stories are drafted.

The batch plan, `BATCHES.md`, is written from `docs/epics/_batches-template.md`. It lists the batches in order, with
each story's model. It also carries the plan's `**Threat model:**` line: what the epic trusts and what it does not,
each list filled in for this epic. A batch is a set of stories that can be built at the same time. The rules:

1. **No shared files inside a batch.** No two stories in one batch create or modify the same path. If they would,
   split the file, move one story to a later batch, or move the shared part into a foundation story. The
   coordinator runs `node .saen/collision-check.mjs docs/epics/XX-epic-name` before the plan is shown and whenever
   a story's `## Files` or `**Batch**:` line changes: it fails on a path in two stories of one batch and on a
   dependency that does not point backwards (rule 6).
2. **Shared files have one owner per batch.** The package manifest and the lockfile, global styles and theme tokens,
   request middleware, the root layout, the environment contract, the security document and database migrations may
   each appear in at most one story per batch. Foundation work (tokens, layout, clients, migrations) goes in batch 1
   so later batches build on it without touching it.
3. **One migration story per batch.** Migrations are created with the database tool's own command inside the
   worktree; the coordinator merges them in batch order.
4. **Workers never edit `DECISIONS.md` or `STATUS.md`.** The coordinator records decisions and progress at the end of
   each batch.
5. **Size.** A story is one concern a worker can finish and verify in one run (roughly up to ten files). Bigger means
   split it.
6. **Dependencies point backwards only.** A story may depend on stories in earlier batches, never on one in the same
   batch. One exception: a story whose Depends on line names a story of the same batch with `(follows the tip)` starts
   with that batch and works against the integration branch's latest commit; once the story it follows has merged, it
   re-vendors once from that tip, reaches READY, and is merged after it. The two may share no file. The collision check
   accepts the marker only in that case. A story that writes a column, table or key another story in the same batch
   creates is a dependency too: move it to the next batch.
7. **Shared tests and data are owned.** A spec or fixture that asserts another story's output (an end-to-end test that
   walks the whole flow, a catalogue test that pins facts, a route smoke table) is listed in the cell of the one story
   allowed to change it in that batch. Where two stories in a batch meet at a contract (one produces a request,
   another accepts it), plan a contract test in an earlier batch and an integration story at the end of the batch.
8. **Personas are walked once, at the PR.** The plan names the product's user personas and the screens each one
   uses. The one walk of § 3 takes every persona through the built screens; no separate persona walk runs before
   the approval. An epic with no screens says so in its plan and skips the walk.

No plan review is a step of § 1: the collision check (rule 1) and the design attack where it applies ("The model
follows the risk") run before the plan is shown.

**The approval gate.** The coordinator shows the owner the epic README, the batch plan and the stories, and asks
for the owner's second answer, on the plan (in an epic of three stories or fewer, the one answer that also approves
the brief). That approval covers every batch in that plan, including each story's model, commits on story and
integration branches, pushing the integration branch and opening the PR. Between batches the coordinator writes
progress and its Next Session Notes in `STATUS.md` and goes on, in the same session unless it has grown long
("Sessions"); it never stops and waits idle for the owner. It asks again only when:

- the approved brief's goal, scope, mockups or spec has to change;
- a story's Goal or Done When has to change;
- a new external service, paid dependency or owner step appears;
- a security or privacy trade-off is needed;
- a failure survives two fix attempts;
- a story is added to the plan. After a design attack, a change to a Done When or the Goal comes back to the owner
  (the first item); any other design change is the coordinator's ruling, recorded in the story;
- the retro's rows are ready (§ 3): the owner approves each row before the PR opens.
