# Epic Blueprint

> The canonical structure for every epic. Copy the shapes below; do not invent new ones. `/sl-epic-new` scaffolds
> an epic through this blueprint; the coordinator's READY check (`docs/WORKFLOW.md` § 2 step 4) checks the resulting
> Done-When evidence before each merge, and `/sl-verify-story` walks it more deeply when the owner asks.
>
> This file is the **structure** source of truth. It is part of the process kit: identical in every repo and not
> edited in a repo. The content of any individual epic is yours; the shape is not. How an epic is planned, approved,
> built and merged is in `docs/WORKFLOW.md`.

---

## Folder structure

```
docs/epics/XX-epic-name/
├── BRIEF.md       # The brief, shown with the stories as the plan page (docs/WORKFLOW.md, "The brief")
├── README.md      # What & Why (1 page max)
├── STATUS.md      # What's done (simple table) + [USER] steps
├── BATCHES.md     # Which stories run together, in order (docs/WORKFLOW.md § 1)
├── RETRO.md       # Written at the end: each lesson and the check/skill/rule it became (§ 3)
├── HANDOFF.md     # Written at each clear point, for the next session (docs/WORKFLOW.md, "Sessions")
├── _evidence/     # The agent-run log (agent-runs.jsonl), and research and evidence files the plan cites
└── stories/       # Story files, one per story
```

`BATCHES.md` is written from `docs/epics/_batches-template.md`: one table per batch with each story, its model, the
files it owns and what it depends on, and one gate line per batch, plus the plan's `**Threat model:**` line (what the
epic trusts and what it does not) and its `**Design attack:**` line. No path appears twice in one batch, and
dependencies point only to earlier batches, or to a story of the same batch marked `(follows the tip)` that shares no
path with it: `node .saen/collision-check.mjs` checks both.

`BRIEF.md` is written from `docs/epics/_brief-template.md` after the research and before any story: the summary, then
the mockups (work with screens) or the spec (work no user sees). It has no approval line of its own: the owner's plan
answer covers it, and is recorded under `## Approvals` in the README.

The story file shape lives in one place: `docs/epics/_story-template.md`. Copy that file for every new story rather
than re-deriving it here; a second copy of the story shape is a second thing to keep in sync. See § "Story File" below
for what each of its sections is for.

---

## Who does what

Stories are **specs written for AI agents to execute**. Humans approve scope and judge the experience.

| Phase | Owner | Verifies |
|-------|-------|----------|
| Write the brief (`BRIEF.md`) | AI writes it first; the owner's plan answer approves it with the stories and the batch plan | Goal, scope, research conclusions, mockups or spec |
| Plan epic + write story files | AI drafts the stories before asking; the owner's plan answer approves brief, stories and batch plan together; then the mockups where a story has screens; then "Ready to implement?" (at most three asks) | Scope, dependencies, Done-When criteria, each story's model |
| Implement story | AI (a worker subagent per story, on the story's model) | Code compiles, types check, a test for every Done When (written, and run once with the story's other new or changed tests) |
| Automated checks | AI, locally: `commands.verifyCommit` before a commit, one batch check per batch merge, and before the PR the fail-before run, the batch check on the final commit and the release entries; the full run is the release's (1.9.7: the PR's) (`docs/WORKFLOW.md`, "Check order") | The repo's own checks |
| Functional verification | AI (browser automation where the repo has it) | Feature works end to end, no console errors |
| Experiential verification | Human | Polish, feel, real devices, copy that reads naturally |
| PR review | Human + review agents | Security, scope discipline, regressions |

**Consequences for an AI session reading this file:**

1. Every story is a contract. After the owner approves the epic plan, **implement**; do not ask "should I do this?"
   again.
2. Verify what you can verify. A Done-When that says "the route returns 403 for role X" is yours to prove, not the
   human's.
3. Do not claim what you cannot verify. Aesthetic and real-device items belong in the manual checklist, flagged as
   human items.
4. Never run a command this repo does not declare. Read the repo's declared scripts first. A missing script is a
   wrong command, not a failing check.

---

## README.md (keep it short)

```markdown
# Epic XX: [Name]

**Status**: Planning | In Progress | Complete
**Branch**: [the integrationBranch value of .saen/process.json, filled in]
**Depends On**: Epic YY
**Created**: YYYY-MM-DD

## What This Does
[2-3 sentences. What problem does this solve?]

## Screens and flow
[Approved by the owner before any backend, API, data or middle-layer code is written (`docs/WORKFLOW.md` § 1,
"UI and flow first"): the mockup or storyboard (a link or file) of each screen and each state (empty, loading, error,
success, no access), the flow between them with the user's main paths, and the main UI/UX choices and anything left
open. Or the line `No UI` when the epic changes nothing a user sees.]

## Approvals
[Written by the coordinator after each owner answer, never before (`docs/workflow/plan.md`, "Approvals"): one line
each, in this order, with the owner's own words, and ` (session <id>)` at the end of each line. The lines are
indented here, so that a README copied from this block holds no record line until the coordinator writes one:

    - **Plan approved**: YYYY-MM-DD, the owner: "<words>"
    - **UI approved**: YYYY-MM-DD, the owner: "<words>"
    - **Ready to implement**: YYYY-MM-DD, the owner: "<words>"

With no screens, the UI line is exactly `- **UI approved**: not needed: no screens`, and one answer to "Approve the
plan; ready to implement?" fills the Plan and Ready lines.]

## Stories

| # | Title | Priority | Batch | Model | Status |
|---|-------|----------|-------|-------|--------|
| XX.1 | [Title] | P0 | 1 | sonnet | Pending |
| XX.2 | [Title] | P1 | 1 | opus | Pending |

## Key Decisions
- [Decision]: [Why]

  If the epic genuinely settles nothing architectural, write the additive marker instead:
  **Additive — no architectural decisions needed.**

  Every locked decision here is also appended to the repo-root `DECISIONS.md`, which is the
  running record of intent across the whole product.

## Key Files Created
- `path/to/file.ts` — [purpose]
```

---

## STATUS.md (update after each batch)

The coordinator updates `STATUS.md` after each batch.

```markdown
# Epic XX Status

**Updated**: YYYY-MM-DD
**Current**: Batch N
**Blockers**: None | [description]

## Running now, and what waits on it
- none | [what runs, its id]: [what it is for]; waits on it: [the steps that need its result]

## Progress

| Story | Batch | Status | Completed | Key File |
|-------|-------|--------|-----------|----------|
| XX.1 | 1 | Done | YYYY-MM-DD | `file.ts` |
| XX.2 | 1 | In Progress | — | — |

## Recent Changes
- YYYY-MM-DD: [what changed and why]

## [USER] Steps
- [ ] [USER] [the step only a human can do]

## Next Session Notes
[what the next session needs to know]
```

### The `- [ ] [USER]` convention

Anything only a human can do (flipping a repository setting, publishing a package, changing a production secret,
saying the merge word) is recorded in the epic's `STATUS.md` as a checkbox line beginning with the `[USER]` tag:

```markdown
- [ ] [USER] add the new CI job to the protected-branch required checks
- [x] [USER] approve the package publish
```

Rules:

- The tag is `[USER]`, immediately after the checkbox, at the start of the bullet. `- [ ] [USER] …` counts;
  `- [ ] add the check (USER)` does **not**.
- Tick it to `- [x]` when the human has done it. Never delete the line; the record is the point.
- It lives in `STATUS.md`, not only in the story file. Story files describe one story; `STATUS.md` is what gets
  tallied at epic close.

The exact shape matters because it is machine-counted: a `[USER]` step written any other way is invisible when the
epic closes, which is precisely the failure this convention removes.

---

## Story File (`stories/STORY-XX.N-name.md`)

The story file **shape** is authored once, in `docs/epics/_story-template.md`. Copy that file for each new story. It
is deliberately not reprinted here: two copies of a shape drift, and the copy somebody reads is always the stale one.
When `.saen/process.json` sets `storyProductSections`, `/sl-epic-new` appends that file after the template's last
section; those sections are the repo's own.

What the template gives you, and why it is there:

| Section | Why it is there |
|---|---|
| `**Batch**`, `**Depends on**`, `**Model**`, `**Risk**` | where the story runs, what it waits for, which model builds it, and whether it is risky (`docs/WORKFLOW.md`, "The model follows the risk" and "Which model runs each stage") |
| `## Goal` | one sentence, so scope is arguable before any code exists |
| `## Words for the owner to approve` | optional: the exact words a user will see, approved with the plan rather than after the build |
| `## Screens and flow` | the approved mockup or storyboard, each screen's states, the flow and the UI/UX choices, before any backend code (`docs/WORKFLOW.md` § 1, "UI and flow first"); `No UI` when the story changes nothing a user sees |
| `## Done When` | the contract: each line verifiable with one command (§ "Done When — phrasing guidance") |
| `## Acceptance tests` | where `optIn.frozenTests` is on, the test writer's frozen tests: each test file with its SHA-256 and the Done When items it covers, recorded before the build (`docs/WORKFLOW.md` § 2, "Frozen acceptance tests"); the line `Not used` otherwise |
| `## Platform concerns touched` | forces the promote-or-justify decision where the repo has `platform-concerns.json` (in `.saen/`); elsewhere the answer is `none` with one line of reason |
| `## Break-it list` | a risky story's attack cases, written at plan time and each proved by the worker; `none — not risky` otherwise |
| `## Files` | the boundary; companion files (`docs/workflow/build.md`, worker rules) may change and are reported. Widening it silently mid-implementation is how one story becomes two |
| `## Test Evidence` | required for bug fixes and for money, auth and permission paths |
| `## [USER] steps` | mirrored into `STATUS.md`, which is what gets tallied at epic close |
| `## Issues` · `## What Didn't Work` | so the next session does not retry a dead end |

Where the repo has `platform-concerns.json` (in `.saen/`) and its own pre-push story check, that check BLOCKS the push
(exit 1) when a story file the push ADDS has no valid `## Platform concerns touched` answer. It reads only added story
files, so editing an older story never triggers it.

**Must pass (all stories):** this block is authored once, in `docs/epics/_story-template.md` under `## Done When`.
Copy it verbatim from there instead of retyping it; it names `commands.verifyCommit` rather than any fixed command,
which is what makes it portable.

**The one section the template does not pre-print, and must not.** At each merge, the coordinator's READY check
(`docs/WORKFLOW.md` § 2 step 4) appends a top-level `## Verification Report` heading with its results, committed on
the integration branch after the story's merge;
`/sl-verify-story`, when the owner asks for it, adds `### Deeper check (/sl-verify-story)` under it. A repo's
own pre-push story check, where it has one, greps the pushed story file for exactly that heading, so its
*presence is the signal that verification ran*. Pre-printing an empty one (in this blueprint, in the story template,
or in a new story) would satisfy the grep for every story forever and silence the gate permanently. Let the READY
check write it.

---

## Done When — phrasing guidance

Each `- [ ]` line should be **verifiable with one command** (a `grep`, a `file:line` read, or a declared script),
never an interpretation. A reviewer (human or AI) should be able to confirm or reject the box in seconds.

If you catch yourself writing **"verify"**, **"confirm"**, **"ensure"**, **"updated"**, **"audited"** or
**"no other path"**, restate it as a command. The command IS the test.

| Fuzzy (avoid) | Sharp (prefer) |
|---|---|
| "Docs updated with the new scenarios" | "`<catalogue file>` contains heading `## X` with ≥N steps (prerequisite / action / expected outcome)" |
| "Adjacent grep: no other path bypasses this" | "`grep -rn PATTERN <dir>` returns N matches; each is (a) covered or (b) annotated `// exempt: <reason>`. Enumerate them in the PR" |
| "No hardcoded values" | "`grep -n 'LITERAL' file.tsx` returns 0 hits — the value comes from a prop" |
| "Idempotent" | "Run twice: first run logs `updated N`, second logs `updated 0`. Paste both" |
| "Verify behaviour X" | "Test `should X` in `<path>.test.ts` covers it before, after, and at the edge" |

Generic must-pass lines stay as they are; they are already commands. The guidance applies to the story-specific lines
authored underneath them. Two kinds of story carry a Done When of their own:

- An integration story's Done When says that every value sent to an outside service is one it accepts, with an audit
  table: each value sent, and whether it is valid, mapped or never sent.
- A story that compares its output with an earlier epic's says `exact match` or `listed differences` in its Done When,
  and lists each difference.

**Never reword a Done-When requirement to match what was built.** Append evidence beneath the line as an indented
`- → …` note and leave the requirement text byte-identical, so a reviewer can check the contract rather than only the
claim.

---

## Gates an epic must satisfy

A repo with an extra layer (one a distributor adds to this kit): the gates an epic must satisfy are in the rules file
that layer adds.

Every repo: a worker's commit passes `commands.verifyCommit`, and a PR waits until the fail-before run, a green batch
check on the final commit and the release entries are there; the full run is the release's (1.9.7: the PR waits for one
full run on the final commit) (`docs/WORKFLOW.md`, "Check order"). The repo's own hooks and CI, and
any gate list of its own, are described in its product rules file.

---

## Rules

1. **The brief, the story files and the batch plan, before code.** Write `BRIEF.md`, then `stories/STORY-XX.N-name.md`
   for every story and the epic's `BATCHES.md`, before the owner is asked anything. Then ask at most three times, never
   once per story: the plan (brief, stories and batch plan together, as the plan page), the mockups where a story has
   screens, and "Ready to implement?" last; with no screens, one question. Record each answer under `## Approvals`
   in the README (`docs/workflow/plan.md`, "Approvals"). No story file, no code (`CONST-STORY-FIRST`,
   `docs/WORKFLOW.md` § 1).
2. **Update `STATUS.md` after each batch.** It is how the next session knows what is done.
3. **One source of truth.** Do not duplicate information across README, STATUS and story files.
4. **Archive, do not delete.** Obsolete epic material moves to `_archive/`.
5. **Keep the README under one page.** If it grows past that, the epic is two epics.
6. **Checkpoint before ending a session** and append the session's decisions to the repo-root `DECISIONS.md`.
7. **Shared pieces go in an earlier foundation story.** When two stories in one batch both need a client, a shared
   sentence or a test helper, build it in an earlier batch; parallel stories otherwise drift into copies.
8. **A limit shared across stories** (a size, a count, a time, a port) is listed in `BATCHES.md` with the test that pins
   it. A story that changes one names that test in its Done When; `grep -rn <the value>` finds the other places that
   state it.

---

## Anti-patterns

- Multiple versions of the same document at the repo root.
- Story files outside `stories/`.
- A README of 500+ lines.
- Stale status (last updated weeks ago while work continued).
- Two directories for one epic.

---

## Do not create (unless asked)

Never auto-create `COMPLETION-SUMMARY.md`, `IMPLEMENTATION-GUIDE.md`, a per-story `ARCHITECTURE.md`, any
`*-REPORT.md`, a README inside `stories/`, or separate bug-report files.

**`STATUS.md` IS the completion summary.** If a session creates a document nobody asked for, delete it.

---

## `_evidence/` (per epic)

Every epic keeps its agent-run log here, `_evidence/agent-runs.jsonl`: one JSON line per agent run, repeated step or
check run (`docs/WORKFLOW.md`, "The agent-run log"). The retro's `## Cost` table and the release report are made from
it.

Some work produces artifacts that do not belong inside a story file: research findings, audit matrices, before and
after measurements, screenshots. Put them at:

```
docs/epics/XX-epic-name/_evidence/<story-number>-<slug>.md
docs/epics/XX-epic-name/_evidence/research-<topic>.md
```

Create such a file only when a Done-When asks for an evidence artifact, or when the plan's research needs one
(`docs/WORKFLOW.md`, "Research before the plan"); the plan or the story cites the file. It is not a place for general
notes; those go in the story's `## What Didn't Work` or the epic's `## Recent Changes`.

---

## That's it

**Essential**: BRIEF + README + STATUS + BATCHES + `stories/`, and RETRO at the end.
**Nice to have**: session checkpoints.
**Overkill**: any additional document created without being asked.
