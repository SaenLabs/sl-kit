---
name: sl-epic-new
description: Create a new epic following EPIC-BLUEPRINT. Research, the brief the owner approves before any story, scaffold, BATCHES.md, AI story expansion, then the owner's second answer, on the epic plan, before any code (one answer for both in an epic of three stories or fewer)
allowed-tools: [Read, Write, Edit, Glob, Grep, Bash, Agent, Task, AskUserQuestion]
---

# sl-epic-new

**Goal**: Create a new epic correctly the first time. Loads the blueprint, gathers minimum context,
runs the research, writes the brief and waits for the owner's approval of it (`docs/WORKFLOW.md`,
"The brief"), scaffolds the folder (README, STATUS, `BATCHES.md`, story files from the kit's story
template),
**uses AI specialists to draft real story content** (Goal / Done When / Files / domain-specific
sections), and ends at the owner's second answer, the approval of the epic plan (`docs/WORKFLOW.md` § 1).
The owner answers twice, the brief and then the plan, except in an epic of three stories or fewer. It never starts
implementation.

**Design note**: The story-first gate exists because "silence after a plan" is historically misread
as "go implement". It stays. What this skill adds is leverage: domain experts draft the story
contents; the owner edits and approves. The owner is not the sole author anymore, but is still the
one who approves.

---

## Step 0. Load the process settings (do this FIRST; never hardcode another repo's facts)

Read this repo's process settings from `.saen/process.json` through the kit reader,
`node .saen/read-process.mjs <key>` (`docs/process/RULES.md`), and, only when the repo takes an extra
layer (one a distributor adds to this kit), the product identity from `.saen/product.json`. Each Bash call starts a fresh shell,
so run a later block in the same call as this one (paste this block above it).

```bash
# Repo root: git first, then walk up to the folder that holds .saen/process.json.
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || { d="$PWD"; while [ "$d" != / ] && [ ! -e "$d/.saen/process.json" ]; do d="$(dirname "$d")"; done; echo "$d"; })"
cd "$ROOT" || exit 1   # the reader walks up from the current folder, so start it at the root
# A required key that is missing stops here: the reader names the key (exit 1) or the file (exit 2).
# `exit 1` inside $(…) ends only the subshell, so every required read ends with `|| exit 1`.
INTEGRATION="$(node "$ROOT/.saen/read-process.mjs" integrationBranch)" || exit 1
LAYERS="$(node "$ROOT/.saen/read-process.mjs" layers)" || exit 1
PRODUCT_RULES="$(node "$ROOT/.saen/read-process.mjs" productRules)" || exit 1
# optional keys: an explicit fallback, never `|| exit 1`
PRODUCT_CONSTITUTION="$(node "$ROOT/.saen/read-process.mjs" productConstitution 2>/dev/null)" || PRODUCT_CONSTITUTION=""
SECTIONS="$(node "$ROOT/.saen/read-process.mjs" storyProductSections 2>/dev/null)" || SECTIONS=""
# An extra layer is one that .saen/process.json names and this kit does not ship (a distributor adds it).
EXTRA="$(printf '%s' "$LAYERS" | node -e 'const k=["core","checkpoint","skills","guard"];process.stdout.write(JSON.parse(require("fs").readFileSync(0,"utf8")).some((l)=>!k.includes(l))?"yes":"no")')" || exit 1
# Only with an extra layer: the product identity file, read with read_cfg (a missing key exits 1).
if [ "$EXTRA" = yes ]; then
  [ -f "$ROOT/.saen/product.json" ] || { echo "ERROR: layers include an extra layer, but .saen/product.json is missing" >&2; exit 1; }
  read_cfg(){ node "$ROOT/.saen/read-config.mjs" "$1" || { echo "ERROR: '$1' missing in .saen/product.json" >&2; exit 1; }; }
  CODES_JSON="$(read_cfg archDocCodes)" || exit 1 # every architecture doc THIS repo declares, by short code
fi
echo "root: $ROOT · integration branch: $INTEGRATION · product rules: $PRODUCT_RULES · extra layer: $EXTRA"
echo "story product sections: ${SECTIONS:-none}"
```

With an extra layer, where a phase below tells a specialist to "read the relevant architecture doc"
by short code, resolve the real path with `read_cfg archDocCodes.<CODE>` using only the codes THIS
repo declares. Every code this repo has is in `$CODES_JSON`; never cite a code that is not there.
Without an extra layer there are no codes: name docs by path. The specialist roster lives in
`.claude/agents/` (not in any settings file); pick agents by the Phase 2.5 routing table, and only
agents that exist in that folder.

## Phase 0: Preflight

1. Read `docs/epics/EPIC-BLUEPRINT.md` in full. It is the spec for the folder layout, the README,
   STATUS and BATCHES files, and the sections each story must contain. All output below must match
   it exactly.
2. Read `docs/WORKFLOW.md` § 1 (planning, the batch rules and the plan's approval) and its sections
   "Research before the plan", "The brief", "The model follows the risk" and "Which model runs each stage".
   Research comes before the brief, and the brief before the stories: Phase 2 runs the research and writes
   the findings under the epic's `_evidence/` folder (`docs/epics/NN-name/_evidence/research-<topic>.md`,
   see Phase 2 › `_evidence/`), the brief cites each file, and Phase 2.2 waits for the owner's approval of
   the brief before any story is drafted. A conclusion the plan relies on never lives only in a session
   transcript.
3. Check which epic numbers are taken: `ls docs/epics/ | grep -E '^[0-9]+'`, and pick the next
   integer.
4. Read `docs/process/RULES.md` § "Story-first gate" and `docs/process/CONSTITUTION-CORE.md`
   § `CONST-STORY-FIRST`. These are non-negotiable.

---

## Phase 1: Gather context from the user

Use `AskUserQuestion` to collect these in ONE batched call:

1. **Epic name** (short kebab-case)
2. **One-sentence goal** (what does this epic accomplish?)
3. **Why now** (what is driving it: a customer ask, compliance, tech debt, an upcoming launch?)
4. **Dependencies** (other epic numbers that must land first, or "none")
5. **Rough story breakdown** (3-8 stories, titles only, no detail yet)

Do NOT proceed until all 5 answers are received. A vague goal produces vague stories: ask
follow-ups.

---

## Phase 2: Scaffold the epic folder

Create `docs/epics/<NN>-<kebab-name>/` with these things, no more:

```
docs/epics/NN-name/
├── BRIEF.md       # The brief, approved by the owner before any story (Phase 2.2)
├── README.md      # Epic spec (1 page)
├── STATUS.md      # Progress, updated by the coordinator after each batch
├── BATCHES.md     # Which stories run together, and who owns which file
├── _evidence/     # The research findings (below), when the plan needs research
└── stories/       # One .md per story, made in Phase 2.3 after the brief is approved
```

The stories come last: Phase 2.2 writes the brief and waits for the owner, and Phase 2.3 makes the story files.

### README.md
Follow `EPIC-BLUEPRINT.md` § README exactly. Fill in:
- Status: `Planning`
- Branch: the integration branch, `integrationBranch` from `.saen/process.json` (Step 0 printed
  it) with `{NN}` replaced by the epic number and `{slug}` by the kebab name
- Depends On: from Phase 1 Q4
- Created: today's date (read it from the environment; never guess)
- What This Does: the Phase 1 Q2 answer
- Stories table: rows from Phase 1 Q5, all statuses `Pending`
- Key Decisions: see the handler below
- Key Files Created: filled as stories complete

### STATUS.md
Follow `EPIC-BLUEPRINT.md` § STATUS exactly. Initial state: `Current: Batch 1`, `Blockers: None`,
all stories `Pending`.

### BATCHES.md
Copy `docs/epics/_batches-template.md` and fill it in Phase 2.5, once the stories have their
`## Files`: the rules line, the contracts the stories of one batch share, the plan's `**Threat model:**`
line (what the epic trusts and what it does not, each list filled in for this epic) and its
`**Design attack:**` line, and one block per batch with its table (story, `Model`, the paths it owns,
what it depends on) and its batch gate line.
The rules are `docs/WORKFLOW.md` § 1: no path in two stories of one batch, dependencies point only
to earlier batches, except a same-batch `(follows the tip)` dependency with no shared file.

### _evidence/
Phase 2 runs the research, after the folder exists and before Phase 2.2 writes the brief. List what the
plan needs to know (`docs/WORKFLOW.md`, "Research before the plan"), start one research agent per topic
on the model `docs/WORKFLOW.md` § "Which model runs each stage" gives for research, and write each
agent's findings, with their file paths, line numbers or links, to
`docs/epics/NN-name/_evidence/research-<topic>.md`. Draw the conclusions yourself, and cite each file
in the brief's research conclusions and in the README. When the epic needs no research, the brief and
the README say so in one line, with the reason (`EPIC-BLUEPRINT.md` § "`_evidence/` (per epic)").

---

## Phase 2.2: The brief (HARD STOP before any story)

Write `docs/epics/NN-name/BRIEF.md` from `docs/epics/_brief-template.md`, following `docs/WORKFLOW.md`,
"The brief":

- The summary, two pages at most: the goal and users (Phase 1 Q2 and Q3), in and out of scope, the
  research conclusions, each citing its `_evidence/` file, the main choices with the alternative not
  taken, the risks, the open questions, each with your recommendation, and the rough story list
  (Phase 1 Q5, titles only).
- Work with screens: the mockups of each new or changed screen in each state and the flow between
  them, drawn with the product's existing theme and components, saved under `_evidence/mockups/` and
  linked from `## Mockups`; delete `## Spec`.
- Work no user sees: the short spec (what goes in, what comes out, what it refuses, the contracts);
  delete `## Mockups`.

Then show the owner the brief and ask with `AskUserQuestion`:

> "The brief for epic NN is ready at `docs/epics/NN-name/BRIEF.md`: the summary and its mockups (or its
> spec). Approve it, or tell me what to change?"
>
> Options: `approve`, `change` (the owner says what).

On `approve`, fill the `**Approved**:` line with today's date (read it from the environment) and the
owner's words. On `change`, edit the brief and ask again. Do not scaffold any story until the
`**Approved**:` line is filled; silence, or a comment on one part, is not an approval.

The exemptions are the ones "The brief" names. A bug is not an epic: it goes on the bug path as a
bug-fix story or a fix-lane fix (`docs/WORKFLOW.md`, "The bug path"), not through this skill. In an epic of
three stories or fewer the stories may be drafted before the brief is approved; the owner's one answer
approves the brief and the plan together. So such an epic may skip this stop: write the brief, go on to
Phase 2.3, and in Phase 3 show the brief first and then the plan, for that one answer, which also fills the
`**Approved**:` line.

---

## Phase 2.3: Scaffold the stories

One file per story of the approved brief's rough story list (Phase 1 Q5, as the owner left it).
Filename: `STORY-NN.M-kebab-title.md`, matching `EPIC-BLUEPRINT.md` § "Story File". Each story is written by the block below, in the same call as
Step 0, with `STORY_FILE` set to the new file's path relative to the repo root: it copies the kit's
story template and, when `storyProductSections` is set in `.saen/process.json`, appends that file
unchanged after the template's last section. Never hand-type a story's sections: the template is
what the repo's gates check stories against.

```bash
: "${STORY_FILE:?set STORY_FILE to the path of the new story, e.g. docs/epics/NN-name/stories/STORY-NN.M-title.md}"
[ ! -e "$ROOT/$STORY_FILE" ] || { echo "ERROR: $STORY_FILE already exists; not overwriting it" >&2; exit 1; }
mkdir -p "$(dirname "$ROOT/$STORY_FILE")" || exit 1
cp "$ROOT/docs/epics/_story-template.md" "$ROOT/$STORY_FILE" || exit 1
if [ -n "$SECTIONS" ]; then
  [ -f "$ROOT/$SECTIONS" ] || { echo "ERROR: storyProductSections names $SECTIONS, which does not exist" >&2; exit 1; }
  [ -z "$(tail -c 1 "$ROOT/$STORY_FILE")" ] || printf '\n' >> "$ROOT/$STORY_FILE"   # end the template's last line
  printf '\n' >> "$ROOT/$STORY_FILE"                                                 # one blank line between
  cat "$ROOT/$SECTIONS" >> "$ROOT/$STORY_FILE" || exit 1
fi
echo "wrote $STORY_FILE"
```

Then, at **scaffold time only**, fill the shell with Edit:
- Status: `Pending`
- Priority: `P0` or `P1` (ask if unclear)
- Batch and Depends on: left for Phase 2.5
- Goal: the one-sentence rough version from the brief's rough story list; Phase 2.5 names the brief
  items the story covers
- Done When: keep the template's "Must pass (all stories)" block as it is; the story-specific items
  stay empty until Phase 2.5 fills them
- Files: `TBD — filled during Phase 2.5`

Domain sections (UI / API / Database / SSOT): **do not add them yet**. Phase 2.5 picks which apply
per story.

---

## Phase 2.5: AI story expansion, Key Decisions, models and batches

Use a SINGLE `AskUserQuestion` call to batch TWO confirmations (avoid two consecutive blocking
prompts):

**Question 1, AI expansion**:
> "Scaffold done at `docs/epics/NN-name/`. I can dispatch domain specialists to draft each story's
> Goal / Done When / Files / domain sections in parallel; you then review and edit. Or I can hand
> off the empty stubs for you to fill manually. Which?"
>
> Options: `expand` (default, recommended), `stubs-only` (go straight to the batches and Phase 3).

**Question 2, Key Decisions**:
> "Does this epic have architectural decisions that need locking (RBAC, schema, billing flow,
> etc.), or is it purely additive?"
>
> Options:
>  1. `lock-now`: prompt for each decision (title + Why + How to apply); the content lands in
>     `## Key Decisions` AND as a `DECISIONS.md` entry.
>  2. `additive`: write the additive marker.
>  3. `defer`: write the deferred marker and record the open question in `DECISIONS.md` so it
>     cannot be silently forgotten.

If the user picks `stubs-only` for Q1, skip the specialists; the Q2 outcome, the models and the
batches below still apply.

### Key Decisions handler

- **`lock-now`**: for each decision, collect the title, Why (one line) and How to apply (one line)
  via a follow-up `AskUserQuestion`. Write them under `## Key Decisions` in the epic README using
  the blueprint's shape, and append one matching entry per decision to the repo-root `DECISIONS.md`
  (`### YYYY-MM-DD — <title>` / `**Decision**:` / `**Why**:` / `**Rejected**:`).
- **`additive`**: write this exact marker under `## Key Decisions`:
  ```markdown
  **Additive — no architectural decisions needed.** This epic adds new capability without
  changing existing contracts, RBAC, or data models.
  ```
- **`defer`**: write this exact marker under `## Key Decisions`:
  ```markdown
  **Decisions deferred.** The open questions are recorded in `DECISIONS.md`; this section
  must be filled or replaced with the additive marker before the epic plan is approved.
  ```
  and append one `DECISIONS.md` entry per open question with `**Decision**: OPEN`.

`## Key Decisions` is a convention this skill writes and `/sl-epic-review` grades; state plainly
that it is not mechanically enforced unless the repo has added a gate for it.

### Specialist routing (one agent per story, run in parallel)

For each story, infer the primary domain from the Phase 1 Q5 title and the Phase 1 Q2 goal, and
pick ONE specialist. When a story spans domains, pick the specialist whose artifacts dominate (for
example "API route + one SQL migration" → `backend-specialist`).

| Story signal | Primary specialist |
|---|---|
| React / Next.js / component / page / hook | `frontend-specialist` |
| Layout / theme / accessibility / visual polish | `ui-ux-specialist` |
| API route / auth / RBAC / HMAC / database client | `backend-specialist` |
| Migration / RLS / schema / enum / index | `sql-specialist` |
| Multi-tenant isolation / org scoping / cross-tenant bug | `multi-tenancy-architect` |
| CI / GitHub Actions / deployment / secrets / hosting | `devops-infrastructure-specialist` |
| E2E / QA / release gate | `qa-release-specialist` |
| Profiling / N+1 / bundle size / latency | `performance-scalability-specialist` |
| Architecture docs / doc debt | `documentation-specialist` |
| Cross-domain / unclear / mixed | `epic-orchestrator` |

Use a name from this table only where `.claude/agents/<name>.md` exists in this repo; otherwise
dispatch the built-in `general-purpose` agent with the same brief. A name that is not on disk is a
silent no-op.

Dispatch the specialists **in parallel** (one message, several `Agent` calls). Start each one with
the model `docs/WORKFLOW.md` § "Which model runs each stage" gives for story files drafted from the plan. Each agent gets:

1. The epic's Phase 1 Q2 goal and Q3 "why now", and the approved `BRIEF.md`
2. The specific story title and rough goal
3. All sibling story titles (for scope context)
4. Explicit instructions:
   - Read `docs/epics/EPIC-BLUEPRINT.md` § "Story File" first; keep the story file's structure
     (it was written from the kit's template)
   - Read the relevant architecture doc for this story's domain (by short code with an extra
     layer, else by path)
   - Draft `Goal` (one crisp sentence that names the brief items the story covers), `Done When` (concrete, testable checkboxes, each provable
     with one command or one browser check), `Files` (Create/Modify with full paths; verify that
     existing files exist via `Glob`/`Grep`), and ONLY the domain sections that apply
   - Reference concrete file paths and line numbers from the current codebase, not generic advice
   - A story that sends values to an outside service gets the Done When of `docs/epics/EPIC-BLUEPRINT.md` that every
     value sent is one the service accepts, with an audit table; a story that compares its output with an earlier
     epic's says `exact match` or `listed differences`; a story that changes a limit the plan lists names the test that
     pins it.
   - Do NOT write implementation code
   - Return a single `Edit` to the story file; do not use `Write` (the file already exists)
5. A hard constraint: "You may only edit `docs/epics/<NN>-<name>/stories/STORY-NN.M-*.md`; NO other
   files."

After all specialists return:
- Verify each story file has Goal / Done When / Files filled in
- Verify no story file references a path that does not exist (`Glob` each "Modify:" path; flag misses)
- Build a summary table: story title | specialist used | Done When item count | Files touched count

### Models

Fill each story's `**Model**:` and `**Risk**:` lines by `docs/WORKFLOW.md` § "The model follows the
risk": `opus`, with the reason, and `risky` when the story changes how saved user data is stored,
migrated or deleted, or touches money, auth or RLS, a migration, untrusted input, uploads, response
headers, a command that writes or deletes files or runs scripts, or a file other stories share;
otherwise `sonnet` and `none`. A risky story's `## Break-it list` holds its attack cases, written
now. A story whose design touches sign-in, user data or money, and is new or changes, gets the
design attack before the approval question (Phase 3); other risky stories get none.

### Batches

Fill `BATCHES.md` from the stories' `## Files`, `**Depends on**:` and `**Model**:` lines, and write
each story's `**Batch**:` line to match. Check the rules of `docs/WORKFLOW.md` § 1 before showing
it: no path in two stories of one batch, shared files with one owner per batch, dependencies
pointing only to earlier batches (or a same-batch `(follows the tip)` dependency with no shared
file). Run `node .saen/collision-check.mjs docs/epics/NN-name` for the
first and the last, and record its date and last lines under "Checked mechanically"; run it again
whenever a story's `## Files` or `**Batch**:` line changes.

Show the summary, the batch plan and the epic folder path, then go to Phase 3.

---

## Phase 3: The epic plan approval (HARD STOP)

The approval unit is the **epic plan**: the README, `BATCHES.md` and the stories. With the brief
approved in Phase 2.2, this is a short check that the stories match the brief. No plan review is a
step of it (`docs/WORKFLOW.md` § 1). Before asking:

1. **Collision check**: `node .saen/collision-check.mjs docs/epics/NN-name` exits 0 (`docs/WORKFLOW.md` § 1, rule 1).
2. **Design attack**, where it applies: one fresh **Fable** agent attacks each story whose design touches sign-in,
   user data or money and is new or changes, once, briefed with the plan's threat-model line and the story's
   break-it list; its findings are written into the story once.
3. **Personas**: the README names the product's user personas and the screens each one uses; no persona walk runs
   before the approval. The one walk at the PR takes every persona through the built screens (`docs/WORKFLOW.md`
   § 1, rule 8). An epic with no screens says so in its plan.

Then show the owner the epic README, `BATCHES.md` and the stories, and ask for the owner's second answer
(the brief's was the first; in an epic of three stories or fewer this is the one answer), once, with
`AskUserQuestion`:

> "The epic plan is ready at `docs/epics/NN-name/`: README, `BATCHES.md` and N stories, drafted from
> the approved brief and checked by the collision check and, where one applies, the design attack.
> Ready to implement?"

That approval covers every batch in the plan (`docs/WORKFLOW.md` § 1), including commits on the
story and integration branches, pushing the integration branch and opening the PR. Ask again only
when:

- the brief's goal, scope, mockups or spec would change (`docs/WORKFLOW.md` § 1, the approval gate paragraph);
- a story's Goal or Done When has to change;
- a new external service, paid dependency or owner step appears;
- a security or privacy trade-off is needed;
- a failure survives two fix attempts.

Until the owner answers yes to that question, do NOT write any of the following (silence, or a
comment on one story, is not a yes):

- **Implementation code** of any kind
- **Test files**
- **Migration files**
- **Architecture docs** (updates happen per story, not at scaffold time)
- **A new branch or worktree**

The only files this skill may create or modify: the new epic's `BRIEF.md`, `README.md`, `STATUS.md`,
`BATCHES.md`, `_evidence/` files, `stories/STORY-*.md`, and `DECISIONS.md`.

If the owner replies with scope changes, update the README stories table, `BATCHES.md` and the
story files (renaming them where needed), then ask again.

---

## Phase 4: If the user asks you to break the gate

Remind them of the gate: the brief and then the epic plan are approved, before any code. Ask for the approval of
the plan as it stands, or for the change they want first.

One exception: renaming or reordering stories in the README table and `BATCHES.md`, with the
matching filenames, is still scaffolding, not implementation.

**If the blueprint evolves**: `EPIC-BLUEPRINT.md` and the kit's templates are the source for the
folder and story structure. If they add files or sections, this skill follows them.

---

## Phase 5: Hand-off

Output exactly:

1. The path to the new epic folder
2. A one-line summary of each story created, with its batch and model
3. The state of the approval: asked and approved, or waiting on the owner's "Ready to implement?"
4. **Phase isolation reminder** (`CONST-PHASE-ISOLATION`): "Implementation runs as the batches of
   `docs/WORKFLOW.md` § 2: each worker is a subagent with a fresh context that reads the
   constitution files, its story and at most two architecture docs. Working alone instead, run
   `/clear` first and start from the same reads."

**Why a fresh context matters here**: this skill loads the blueprint, the user's 5 answers, the
specialists' drafts and the resulting story files. Carrying that into implementation makes the
model re-litigate settled decisions. A fresh context makes the story file the contract again, not
"what we already discussed".

---

## Self-check before finishing

- [ ] Read `EPIC-BLUEPRINT.md` and `docs/WORKFLOW.md` § 1 (Phase 0)
- [ ] Picked an unused epic number
- [ ] All 5 context questions answered
- [ ] BRIEF.md has its **Approved** line, or the epic is exempt
- [ ] README.md, STATUS.md, BATCHES.md and stories created in the blueprint's structure; every
      story written by the Phase 2 block (kit template, then the product sections when set)
- [ ] Key Decisions handled (locked / additive / deferred) and mirrored into `DECISIONS.md`
- [ ] AI expansion either ran or was explicitly declined
- [ ] If expansion ran: every story file has filled Goal / Done When / Files
- [ ] If expansion ran: every named agent exists in `.claude/agents/`, or `general-purpose` was used
- [ ] If expansion ran: "Modify:" paths validated via Glob; missing paths flagged
- [ ] Every story has a `**Model**:` line, and `BATCHES.md` a `Model` column
- [ ] Phase 2 ran the research and saved each finding under the epic's `_evidence/` folder
      (`research-<topic>.md`), cited by the brief and the README before the stories were drafted, or
      they say in one line why no research was needed
- [ ] Every story has a `**Risk**:` line, and each risky story a `## Break-it list`
- [ ] The collision check exited 0, and the design attack ran where a story's design touches
      sign-in, user data or money
- [ ] The README names the personas and their screens (or the plan says the epic has no screens)
- [ ] The owner was asked once on the plan, "Ready to implement?"
- [ ] Zero implementation files touched
