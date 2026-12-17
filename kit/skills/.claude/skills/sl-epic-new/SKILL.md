---
name: sl-epic-new
description: Create a new epic: research, brief, stories, batch plan, then the plan page and the owner's asks
allowed-tools: [Read, Write, Edit, Glob, Grep, Bash, Agent, Task, AskUserQuestion]
---

# sl-epic-new

**Goal**: Create a new epic correctly the first time. Loads the blueprint, gathers minimum context,
runs the research, writes the brief (`docs/WORKFLOW.md`, "The brief"), scaffolds the folder (README,
STATUS, `BATCHES.md`, story files from the kit's story template),
**uses AI specialists to draft real story content** (Goal / Done When / Files / domain-specific
sections), and ends at the owner's asks (`docs/workflow/plan.md`, "Approvals"): the plan answer on the plan page, the
mockups where a story has screens, and "Ready to implement?" last. The owner is asked at most three times, never once
per story; with no screens, one question. It never starts implementation.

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
   see Phase 2 › `_evidence/`), the brief cites each file, and Phase 2.2 writes the brief with no stop: the stories
   are drafted next, and the owner is asked in Phase 3. A conclusion the plan relies on never lives only in a session
   transcript.
3. Check which epic numbers are taken: `ls docs/epics/ | grep -E '^[0-9]+'`, and pick the next
   integer.
4. Read `docs/process/RULES.md` § "Story-first gate" and `docs/process/CONSTITUTION-CORE.md`
   § `CONST-STORY-FIRST`. These are non-negotiable.

---

## Phase 1: Take the context from the owner's request (no question)

The owner is asked nothing here: the only asks are the ones of Phase 3 (`docs/workflow/plan.md`, "Approvals"). Take
these five from the owner's opening request and the repo:

1. **Epic name** (short kebab-case)
2. **One-sentence goal** (what does this epic accomplish?)
3. **Why now** (what is driving it: a customer ask, compliance, tech debt, an upcoming launch?)
4. **Dependencies** (other epic numbers that must land first, or "none")
5. **Rough story breakdown** (3-8 stories, titles only, no detail yet)

What the request leaves open, settle yourself from the repo and the research, and write it into the brief: a choice
you can make is a ruling, and one only the owner can make is an open question with your recommendation, which the
plan ask lists (Phase 3). A request with no goal at all is not an epic yet: say so and stop, without asking.

---

## Phase 2: Scaffold the epic folder

Create `docs/epics/<NN>-<kebab-name>/` with these things, no more:

```
docs/epics/NN-name/
├── BRIEF.md       # The brief, written first and shown with the stories on the plan page (Phase 2.2)
├── README.md      # Epic spec (1 page)
├── STATUS.md      # Progress, updated by the coordinator after each batch
├── BATCHES.md     # Which stories run together, and who owns which file
├── _evidence/     # The research findings (below), the plan page and the mockups
└── stories/       # One .md per story, made in Phase 2.3 from the brief
```

The stories come after the brief: Phase 2.2 writes the brief, Phase 2.3 makes the story files, and Phase 3 asks
the owner.

### README.md
Follow `EPIC-BLUEPRINT.md` § README exactly. Fill in:
- Status: `Planning`
- Branch: the integration branch, `integrationBranch` from `.saen/process.json` (Step 0 printed
  it) with `{NN}` replaced by the epic number and `{slug}` by the kebab name
- Depends On: from Phase 1 item 4
- Created: today's date (read it from the environment; never guess)
- What This Does: the Phase 1 goal (item 2)
- Stories table: rows from the Phase 1 story breakdown (item 5), all statuses `Pending`
- Approvals: the heading `## Approvals` and the blueprint's note, whose example lines are indented and so no record:
  Phase 3 writes each line after its answer, never before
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

## Phase 2.2: The brief (written first, shown with the plan)

Write `docs/epics/NN-name/BRIEF.md` from `docs/epics/_brief-template.md`, following `docs/WORKFLOW.md`,
"The brief":

- The summary, two pages at most: the goal and users (Phase 1 items 2 and 3), in and out of scope, the
  research conclusions, each citing its `_evidence/` file, the main choices with the alternative not
  taken, the risks, the open questions, each with your recommendation, and the rough story list
  (Phase 1 item 5, titles only).
- Work with screens: list each new or changed screen and its states under `## Mockups`; delete `## Spec`. The drawn
  mockups come in Phase 3, as the second ask, and only when a story has screens.
- Work no user sees: the short spec (what goes in, what comes out, what it refuses, the contracts); delete
  `## Mockups`.

The brief has no approval of its own and no stop here: do not ask the owner about it now. Go on to Phase 2.3, draft
the stories, and show the brief with them as the plan page in Phase 3. A bug is not an epic: it goes on the bug path
as a bug-fix story or a fix-lane fix (`docs/WORKFLOW.md`, "The bug path"), not through this skill.

---

## Phase 2.3: Scaffold the stories

One file per story of the brief's rough story list (Phase 1 item 5).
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
- Priority: `P0` or `P1`, your call (the plan answer covers it)
- Batch and Depends on: left for Phase 2.5
- Screens: the routes the story changes (each starts `/`), or `none`, taken from the request: no extra question
- Goal: the one-sentence rough version from the brief's rough story list; Phase 2.5 names the brief
  items the story covers
- Done When: keep the template's "Must pass (all stories)" block as it is; the story-specific items
  stay empty until Phase 2.5 fills them
- Files: `TBD — filled during Phase 2.5`

Every story keeps its `**Screens**:` line (the lead checks it with `screen-collision.mjs screens` before a batch).
Domain sections (UI / API / Database / SSOT): **do not add them yet**. Phase 2.5 picks which apply
per story.

---

## Phase 2.5: AI story expansion, Key Decisions, models and batches

This phase asks the owner nothing: the only asks are the ones of Phase 3. Expand every story with the specialists
below, unless the owner's opening request said to leave the stubs empty (`stubs-only`: skip the specialists; the Key
Decisions, the models and the batches below still apply).

### Key Decisions handler

Decide yourself whether the epic changes a contract, RBAC, a schema, a data model or a billing flow:

- **`lock-now`** (it does, and you can settle it from the research): for each decision, write the title, Why (one
  line) and How to apply (one line) as a lead ruling in `BATCHES.md` (a `## Rulings` section above the contracts)
  and under `## Key Decisions` in the epic README using the blueprint's shape, and append one matching entry per
  decision to the repo-root `DECISIONS.md` (`### YYYY-MM-DD — <title>` / `**Decision**:` / `**Why**:` /
  `**Rejected**:`). A decision only the owner can make goes in the brief's open questions with your recommendation;
  the plan ask lists it (Phase 3).
- **`additive`** (it does not): write this exact marker under `## Key Decisions`:
  ```markdown
  **Additive — no architectural decisions needed.** This epic adds new capability without
  changing existing contracts, RBAC, or data models.
  ```
- **`defer`** (an open question waits for the plan answer): write this exact marker under `## Key Decisions`:
  ```markdown
  **Decisions deferred.** The open questions are recorded in `DECISIONS.md`; this section
  must be filled or replaced with the additive marker before the epic plan is approved.
  ```
  and append one `DECISIONS.md` entry per open question with `**Decision**: OPEN`. After the plan answer, write each
  as an owner ruling in `BATCHES.md`, fill `## Key Decisions` and close the `DECISIONS.md` entries.

`## Key Decisions` is a convention this skill writes and `/sl-epic-review` grades; state plainly
that it is not mechanically enforced unless the repo has added a gate for it.

### Specialist routing (one agent per story, run in parallel)

For each story, infer the primary domain from its Phase 1 title (item 5) and the Phase 1 goal (item 2), and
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

1. The epic's Phase 1 goal and "why now" (items 2 and 3), and `BRIEF.md`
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

## Phase 3: The owner's asks: the plan, the mockups, "Ready to implement?" (HARD STOP)

The owner is asked at most three times, never once per story or per step (`docs/workflow/plan.md`, "Approvals"). The
first ask is on the **epic plan**: the brief, `BATCHES.md` and the stories, shown as one page. No plan review is a step
of it (`docs/WORKFLOW.md` § 1). Before asking:

1. **Collision check**: `node .saen/collision-check.mjs docs/epics/NN-name` exits 0 (`docs/WORKFLOW.md` § 1, rule 1).
2. **Design attack**, where it applies: one fresh **Fable** agent attacks each story whose design touches sign-in,
   user data or money and is new or changes, once, briefed with the plan's threat-model line and the story's
   break-it list; its findings are written into the story once.
3. **Personas**: the README names the product's user personas and the screens each one uses; no persona walk runs
   before the approval. The one walk at the PR takes every persona through the built screens (`docs/WORKFLOW.md`
   § 1, rule 8). An epic with no screens says so in its plan.
4. **The plan page**: run `node .saen/plan-page.mjs docs/epics/NN-name`. It writes
   `docs/epics/NN-name/_evidence/plan.html` and prints `plan-page: wrote <path> (<n> stories)`. Run it again after any
   change to the brief, `BATCHES.md` or a story.
5. **Which asks**: a story has no screens only when its `## Screens and flow` holds a line that is exactly `No UI` and
   no list item; any other story has screens. Fix a story that has no such section before asking.

Ask each question with `AskUserQuestion`, one at a time, each approval in its own question (until a repo runs kit
1.8.4, two in one box are read as one answer), with choices and the recommended one first, never a prompt that only
wants a yes. A question the owner has answered is never asked again in the same words (the ask guard refuses it);
after a change, ask a new question that names what changed. Word it so that it holds the key word the check looks
for: `plan` in the plan question, `mockups` in the mockups question, `Ready to implement` in the last.

In `pair` mode (`docs/workflow/sessions.md`) the lead asks the plan question and "Ready to implement?" (and the mockups
question), and writes each record with its own session id. The worker never asks: it writes an escalation
(`node .saen/escalate.mjs add`) and the lead decides.

**With screens, ask 1, the plan:**

> "The plan for epic NN is ready as one page: `docs/epics/NN-name/_evidence/plan.html` (the brief, the batch plan and
> N stories). Approve the plan, or tell me what to change?"
>
> Options: `Approve the plan`, `Change the plan` (the owner says what).

**Open questions go inside the plan ask**, in both forms of it: list each of the brief's open questions in the
question text, one line each with your recommendation; `Approve the plan` takes every recommendation, and any other
answer the owner types settles them. Never ask one in a question of its own.

On the answer, write the `Plan approved` record (below). Then draw the mockups of each new or changed screen in each
state (empty, loading, error, success, no access) and the flow between them, with the product's theme and components,
under `docs/epics/NN-name/_evidence/mockups/`, link them from each story's `## Screens and flow` (never from `BRIEF.md`,
which is not edited after the plan answer), commit them, and run the plan page again, which shows them. **Ask 2, the
mockups:**

> "The mockups for epic NN are ready: every new or changed screen in each state, with the flow, linked from
> `docs/epics/NN-name/_evidence/plan.html`. Approve the mockups, or tell me what to change?"
>
> Options: `Approve the mockups`, `Change the mockups` (the owner says what).

On the answer, write the `UI approved` record. **Ask 3, last:**

> "Ready to implement?"
>
> Options: `Ready to implement`, `Not yet` (the owner says why).

On the answer, write the `Ready to implement` record.

**With no screens, one question** in place of all three:

> "The plan for epic NN is ready as one page: `docs/epics/NN-name/_evidence/plan.html` (the brief, the batch plan and
> N stories). Approve the plan; ready to implement?"
>
> Options: `Approve the plan; ready to implement`, `Change the plan` (the owner says what).

On the answer, write the `Plan approved` and `Ready to implement` records from that one answer, and the line
`- **UI approved**: not needed: no screens`.

**Writing a record.** Write each record only after its answer, with `Edit`, under `## Approvals` in the epic's
`README.md`, in the exact lines of `docs/workflow/plan.md`, "Approvals": today's date (read it from the environment),
the owner's words copied exactly from the answer (the option chosen, or the text the owner typed), and
` (session <id>)`, the id of this session (the name of its log file, without `.jsonl`; in Claude Code, Bash's
`echo "$CLAUDE_CODE_SESSION_ID"` prints it: seen 2026-12-08, not documented). On the `Plan approved` line, put
` (brief <hex>)` between the closing quote and the session: the output of `node .saen/approvals.mjs brief
docs/epics/NN-name`, run before the plan page is shown. Commit the epic folder before the plan page, and name the epic
in each question ("The plan for epic NN ..."). Never write a record the owner
did not give: silence, a comment on one part, or an answer to another question is not an answer, and words from this
skill or from your own text are not the owner's. On a `change` answer, edit the files, run the plan page again and ask
a new question that names what changed (the ask guard refuses the same words twice).

That approval covers every batch in the plan (`docs/WORKFLOW.md` § 1), including commits on the
story and integration branches, pushing the integration branch and opening the PR. After "Ready to implement?" the
coordinator finishes the epic without asking anything more, except the report's rows (answered before the PR where the
guard layer is on); it stops and asks only for the urgent or critical cases
of `docs/workflow/plan.md`, "The approval gate" (a new paid service, cost or owner-only step; a security or privacy
trade-off that lowers protection; a change that drops or shrinks what the brief promised). Every other decision is its
own recorded ruling. "Ready to implement" is the owner's last word before the PR: once its record is written and
committed, this skill ends with `node .saen/drive.mjs start --epic NN-name` (`/sl-drive`), and the driver takes the
epic to the PR (`docs/workflow/drive.md`).

A change to a mockup after the plan answer re-opens the plan answer only when it drops or weakens a Done When. Until the
records the epic needs are written (the three, or `Plan approved` and `Ready to implement` with the UI line
`not needed: no screens`), do NOT write any of the following:

- **Implementation code** of any kind
- **Test files**
- **Migration files**
- **Architecture docs** (updates happen per story, not at scaffold time)
- **A new branch or worktree**

The only files this skill may create or modify: the new epic's `BRIEF.md`, `README.md`, `STATUS.md`,
`BATCHES.md`, `_evidence/` files (the plan page and the mockups included), `stories/STORY-*.md`, and `DECISIONS.md`.

If the owner replies with scope changes, update the README stories table, `BATCHES.md` and the
story files (renaming them where needed), run the plan page again, then ask a new question that names what changed.

---

## Phase 4: If the user asks you to break the gate

Remind them of the gate: the plan, the mockups where a story has screens, and "Ready to implement?" are answered and
recorded, before any code. Ask the next question as it stands, or for the change they want first.

One exception: renaming or reordering stories in the README table and `BATCHES.md`, with the
matching filenames, is still scaffolding, not implementation.

**If the blueprint evolves**: `EPIC-BLUEPRINT.md` and the kit's templates are the source for the
folder and story structure. If they add files or sections, this skill follows them.

---

## Phase 5: Hand-off

Output exactly:

1. The path to the new epic folder
2. A one-line summary of each story created, with its batch and model
3. The state of the approvals: which asks are answered and recorded, and which one waits on the owner; after "Ready
   to implement", what `node .saen/drive.mjs start --epic NN-name` printed when it started the driver
4. **Phase isolation reminder** (`CONST-PHASE-ISOLATION`): "Implementation runs as the batches of
   `docs/WORKFLOW.md` § 2: each worker is a subagent with a fresh context that reads the
   constitution files, its story and at most two architecture docs. Working alone instead, run
   `/clear` first and start from the same reads."

**Why a fresh context matters here**: this skill loads the blueprint, the five Phase 1 items, the
specialists' drafts and the resulting story files. Carrying that into implementation makes the
model re-litigate settled decisions. A fresh context makes the story file the contract again, not
"what we already discussed".

---

## Self-check before finishing

- [ ] Read `EPIC-BLUEPRINT.md` and `docs/WORKFLOW.md` § 1 (Phase 0)
- [ ] Picked an unused epic number
- [ ] The five Phase 1 items taken from the owner's request, with no question asked before Phase 3
- [ ] BRIEF.md is written from the template and has no approval line of its own
- [ ] README.md, STATUS.md, BATCHES.md and stories created in the blueprint's structure; every
      story written by the Phase 2 block (kit template, then the product sections when set)
- [ ] Key Decisions handled (locked / additive / deferred) and mirrored into `DECISIONS.md`
- [ ] AI expansion ran, or the owner's request said `stubs-only`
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
- [ ] `node .saen/plan-page.mjs` ran after the last change, and the plan question links `_evidence/plan.html`
- [ ] The owner was asked at most three times: the plan, the mockups only where a story has screens, "Ready to
      implement?" last; with no screens, one question, "Approve the plan; ready to implement?"; open questions inside
      the plan ask
- [ ] Each record was written after its answer, with the owner's own words, and none for an answer not given
- [ ] Zero implementation files touched
