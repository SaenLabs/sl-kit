---
name: sl-sync-it
description: Mid-session sync. Checkpoint progress into the epic's STATUS.md and HANDOFF.md, check architecture docs and ADRs, journal decisions, say whether it is safe to clear, enable session resume.
allowed-tools: [Read, Glob, Grep, Bash, Write, Edit, Task]
---

# sl-sync-it

**Every run MUST execute Phases 0 → 1 → 2 → 2B → 3 → 4 → 5 → 5B → 6, in order. Never stop early.**

**Who runs it.** During batch work only the coordinator runs this skill: it writes the epic's
`STATUS.md` and `DECISIONS.md`, which workers never edit (`docs/WORKFLOW.md` § 1). A worker that
wants a checkpoint puts it in its report instead. Working alone, run it at any time. In `pair` mode
(`docs/workflow/sessions.md`) the lead runs it at its clear points and the worker session at each stage.

## Step 0. Load the process settings (do this FIRST; never hardcode another repo's facts)

Before Phase 0, read this repo's process settings from `.saen/process.json` through the kit
reader, `node .saen/read-process.mjs <key>` (`docs/process/RULES.md`), and, only when the repo
takes an extra layer (one a distributor adds to this kit), the product identity from `.saen/product.json`. This is a preflight: it
does NOT replace any of the mandatory phases below. Each Bash call starts a fresh shell, so run a
later block in the same call as this one (paste this block above it).

```bash
# Repo root: git first, then walk up to the folder that holds .saen/process.json.
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || { d="$PWD"; while [ "$d" != / ] && [ ! -e "$d/.saen/process.json" ]; do d="$(dirname "$d")"; done; echo "$d"; })"
cd "$ROOT" || exit 1   # the reader walks up from the current folder, so start it at the root
# A required key that is missing stops here: the reader names the key (exit 1) or the file (exit 2).
# `exit 1` inside $(…) ends only the subshell, so every required read ends with `|| exit 1`.
INTEGRATION="$(node "$ROOT/.saen/read-process.mjs" integrationBranch)" || exit 1
LAYERS="$(node "$ROOT/.saen/read-process.mjs" layers)" || exit 1
PRODUCT_RULES="$(node "$ROOT/.saen/read-process.mjs" productRules)" || exit 1
# An extra layer is one that .saen/process.json names and this kit does not ship (a distributor adds it).
EXTRA="$(printf '%s' "$LAYERS" | node -e 'const k=["core","checkpoint","skills","guard"];process.stdout.write(JSON.parse(require("fs").readFileSync(0,"utf8")).some((l)=>!k.includes(l))?"yes":"no")')" || exit 1
# Only with an extra layer: the product identity file, read with read_cfg (a missing key exits 1).
if [ "$EXTRA" = yes ]; then
  [ -f "$ROOT/.saen/product.json" ] || { echo "ERROR: layers include an extra layer, but .saen/product.json is missing" >&2; exit 1; }
  read_cfg(){ node "$ROOT/.saen/read-config.mjs" "$1" || { echo "ERROR: '$1' missing in .saen/product.json" >&2; exit 1; }; }
  APP_ROOT="$(read_cfg packageLayout.frontendRoot)" || exit 1 # the app root for THIS repo
  MIGRATIONS="$(read_cfg packageLayout.migrationsPath)" || exit 1 # the migrations folder for THIS repo
fi
echo "root: $ROOT · integration branch: $INTEGRATION · product rules: $PRODUCT_RULES · extra layer: $EXTRA"
```

Phases 2 and 2B use the product identity. Without an extra layer they print
`skipped: no extra layer` and the run continues.

The Phase 2 change → doc map (the repo's doc map) already lists architecture docs as full
repo-relative paths, so no code resolution is needed there. Where any step below instead names an
architecture doc by short code, resolve it with `read_cfg archDocCodes.<CODE>` using only the codes
THIS repo declares; if a code is not declared in `archDocCodes`, skip it and never invent a doc
path. Treat any `$APP_ROOT/...` or `$MIGRATIONS/...` path below as the config-supplied path for this
repo.

## Phase 0: Resume check (preamble only; does NOT replace Phases 1-6)

Use Read to check whether `docs/epics/SESSION-ACTIVE.md` exists.
- If found: Read it. Read the epic's `HANDOFF.md` its `Handoff:` line names **first**, then the
  epic's `STATUS.md` and `BATCHES.md`, then print a **brief** resume summary (epic, story or batch,
  current phase; at most 3 lines). Do NOT print the full next-steps list here. What `HANDOFF.md`
  records as checked is the starting point; do not re-derive or re-decide its settled facts. In `pair` mode
  the file is the main worktree's, whichever worktree this is, and also holds the role lines (`Lead:`, `Former lead:`,
  `Worker:`): `node .saen/sessions.mjs show` prints them. Say which role this session's id
  (`echo "$CLAUDE_CODE_SESSION_ID"`) holds, or none.
- If not found: skip. Fresh start.

**CRITICAL**: Phase 0 is only context loading. Always proceed to Phase 1, whether or not a session
was found. Phases 1 through 6 are mandatory every time.

## Phase 1: Detect context

Run these 3 Bash calls **in parallel**:
1. `git status && git branch --show-current`
2. `git log --oneline -10`
3. `git diff --name-only HEAD~5 2>/dev/null || git diff --name-only $(git rev-list --max-parents=0 HEAD)`

From the results, extract:
- **Branch**, and from it the epic and story: a story branch is `story/<NN.M>-<slug>`; the
  integration branch follows the pattern `integrationBranch` gives (Step 0 printed it; `{NN}` is
  the epic number).
- **Changed files** (both uncommitted and in recent commits).
- **Recent narrative** from commit messages.

If the epic or story cannot be inferred from the branch name, Grep recent commit messages for
`story`, `epic` or `NN.` patterns. If it is still unclear, ask the user.

### Parallelism decision

Count the changed files (uncommitted and recent commits):
- **5 or fewer** → run Phases 2, 2B, 3 and 4 **inline, in order** (agent overhead is not worth it).
- **More than 5** → launch Phases 2 and 4 as **parallel Task agents**, and run Phases 2B and 3
  inline at the same time.

Start each Task agent with the model `docs/WORKFLOW.md` § "Which model runs each stage" gives for small mechanical jobs. When launching
parallel agents, pass them the changed-file list, the inferred epic and story, and
the per-agent instructions below. Collect all results before Phase 5.

## Phase 2: Architecture-doc check (only the relevant docs)

Extra layer only; otherwise print `Arch docs: skipped: no extra layer` and go on.

The path → doc mapping is NOT written here. It is the repo's doc map: the file its product rules
(`$PRODUCT_RULES`) name as the map from changed paths to the docs they must update, each entry
pairing a path pattern with its docs. Read it this session. Where the repo's own doc-currency check
(`commands.docCurrency`) reads the same file, this phase and that check can never disagree. For each
entry whose path pattern matches a changed path, the listed docs are the ones to check. If the
product rules name no doc map, print "Arch docs: skipped: no doc map" and go on.

For each matched doc, Read its first 30 lines to get its version or date header. Flag it as stale
if its last-updated date predates the change that touched its domain.

**If no changed path matches any map entry, skip the rest of this phase** and print "No arch docs
affected." If the map has no entries, print "Arch-doc map is empty — nothing to check (an
empty map checks nothing; populate it as the product grows)."

**When running as an agent**: return a list of `{doc, status, action_needed}` objects. Nothing else.

## Phase 2B: Migration ↔ schema-doc sync

Extra layer only; otherwise print `Migration/doc sync: skipped: no extra layer` and go on.

**Trigger**: runs when Phase 1 detects changes under `$MIGRATIONS/` or any `*.sql`, and
unconditionally otherwise (it is cheap).

1. **List migrations on disk**: Glob `$MIGRATIONS/*.sql` → the full filename list.
2. **Resolve and read the schema doc**: the schema doc is whatever
   the repo's doc map maps the migrations path (`$MIGRATIONS/**`) to,
   the docs of the matching entry (the same file Phase 2 reads, so the two never disagree).
   Read that doc and extract every migration filename it mentions. If no map entry covers the
   migrations path, print "No schema doc mapped for migrations — skipping." and skip the rest of
   this phase.
3. **Diff disk against the doc**: list the migrations present on disk but absent from the doc.
4. **For each undocumented migration**: read the first 10 lines of the `.sql` to extract its comment
   header (purpose), the tables it creates or alters, and any epic or story reference.
5. **Update the schema doc**: append one row per undocumented migration to its migrations table, and
   bump the doc's `Last Updated` header. Use **Edit** (not Write) and keep all existing content.
6. **Never invent state**: if the schema doc has no migrations table, report that and stop; do not
   restructure the doc unasked.

**Output**:
```
Migration/doc sync: [N] new migration(s) recorded in <schema-doc path>
- [filename]: [purpose]
```
If nothing is undocumented, print "Schema doc up to date." and move on.

**When running as an agent**: return `{new_migrations: [{file, purpose}], doc_synced: bool}`.
Nothing else.

## Phase 3: ADR assessment

ADRs live in `docs/ADR/` as `ADR-NNN-title.md`. If the repo keeps no `docs/ADR/` folder and its
product rules (the file `productRules` names; Step 0 reads it into `$PRODUCT_RULES`) say where
architecture decisions go instead, follow them and do not create the folder.

Use Glob to find `docs/ADR/ADR-*.md` and count them to determine the next number. If you find an
ADR in `docs/architecture/` or `docs/epics/*/`, move it to `docs/ADR/` first.

An ADR is needed ONLY if this session introduced:
- a new table or column design choice;
- a new architectural pattern, or a break from an existing one;
- a significant technology or library choice;
- a trade-off that was debated.

If none applies, print "No ADR needed" and move on. Do not draft a skeleton unless one is
warranted. If an ADR is needed, create it at `docs/ADR/ADR-NNN-title.md`.

## Phase 4: Story review

1. Glob the story file: `docs/epics/*/stories/STORY-*{story_number}*`.
2. If found: Read it, extract its `## Done When` items and compare them against the git diff to
   assess which are met.
3. If not found: note "No story file found" and move on.

**When running as an agent**: return `{story, criteria_total, criteria_met, gaps[], scope_creep[]}`.
Nothing else.

## Phase 5: Write the checkpoint

Write or update FOUR files, in this order: the handoff is written last, so that nothing the run
writes is newer than it.

**File 1: `docs/epics/SESSION-ACTIVE.md`**, the pointer (always overwrite):
```
# Active Session — Auto-generated by /sl-sync-it
Epic: [N] | Dir: docs/epics/[dir]/ | Branch: [branch] | Synced: [date time]
Handoff: docs/epics/[dir]/HANDOFF.md
```
In `pair` mode the guard refuses any other write of this file: run `node .saen/sessions.mjs pointer --epic <dir>
--branch <branch> --handoff docs/epics/<dir>/HANDOFF.md`. It rewrites these three lines and keeps the role lines.
In `pair` mode files 2 and 4 are the ones in the worktree on the epic's integration branch (`git worktree list`), else
in the main checkout: never write a second copy. The lead keeps the worker's "Stage line" and "Running now" lines.

**File 2: the epic's `STATUS.md`** (`docs/epics/<epic-dir>/STATUS.md`), the full checkpoint.

Its shape is the one `docs/epics/EPIC-BLUEPRINT.md` gives for `STATUS.md`. If the file exists, Read
it first, then Edit only the sections that changed; never remove a section the blueprint gives, and
keep the session log append-only. If it does not exist, create it in the blueprint's shape. In both
cases, keep these checkpoint sections below the blueprint's, adding any that is missing (keep it
tight: no empty sections):

```
## Checkpoint
> Auto-synced: [date time] | Branch: [branch]
Story or batch: [N.X] — [title] | Phase: [planning/implementing/batch gate/final gate]
Last commit: [hash] [message]

### Done
- [concrete completions with file paths]

### In Progress
- [what is unfinished, with file paths and what remains]

### Next Steps
1. [priority-ordered actions]

### Decisions
- [key choices made; prevents re-debating them next session]

### Blockers
- [stuck items or open questions; omit the section if none]

### Working Files
[git status output filtered to relevant files]

### Platform side
[Cross-repo continuity. When an epic ALSO changes the shared platform repo, record its branch,
PR URLs and touched paths, so the checkpoint can be resumed from either repo. Write
"none — product-only epic" otherwise.]
- Branch: [platform branch, or "none — product-only epic"]
- PR(s): [URLs]
- Touched paths: []

### Acceptance Criteria
| # | Criterion | Status |
|---|-----------|--------|
[from the story file; only if Phase 4 found one]

### Stale Docs
[from Phase 2; only if any were flagged]

### Session Log
| Date | Summary |
|------|---------|
| [date] | [one line; append one row per sync, never overwrite] |
```

**File 3: `DECISIONS.md` (repo root)**, the journal duty of `docs/process/RULES.md`.

For every decision surfaced in Phase 3 or captured in the checkpoint's Decisions section, append one
entry:

```
### YYYY-MM-DD — <title>
**Decision**: <what was decided>
**Why**: <the reason, one or two sentences>
**Rejected**: <the alternative that was considered and dropped, or "none considered">
```

Append only: never rewrite or delete an existing entry. If no decision was made this session, add
nothing and say "No decisions to journal."

**File 4: `docs/epics/<epic-dir>/HANDOFF.md`**, the handoff (always overwrite, whole).

Write it from `docs/epics/_handoff-template.md`, section by section, in the template's shape. It
holds the current state only, not a history: the session log stays in `STATUS.md`.
- **Only checked facts.** Never write a fact into `HANDOFF.md` that you have not checked in this
  run: read each commit id with git (`git rev-parse HEAD`, `git log --oneline -1 <ref>`), quote each
  test or check result from its output in this run, and check that each path you name exists.
  Mark anything else "untested", and list it under "Untested".
- **Running now.** Keep the template's "Running now" list current: one line for each background
  agent, background shell, check run and local stack still running, with its id and what it is for.
  Each line also says what waits on it: the steps that need its result, or "nothing". Write the same
  lines in `STATUS.md`'s "Running now, and what waits on it" section. A run started through `node .saen/broker.mjs run`
  has a lease: `node .saen/broker.mjs status` lists it with its id, and a run that waits in line is listed too, so write
  both as running. Remove a line as soon as what it names has finished. Write `- none` only when nothing runs.
- **Stage line.** In `pair` mode the worker fills the template's "Stage line" from its last `node .saen/stage.mjs` line;
  otherwise write `none`.
- **No opinions or narrative.** Open questions go under "Open decisions", rulings and facts the next
  session must not re-derive under "Settled facts", and the exact commands to resume under "Resume
  commands".

**Update rules:**
- A later sync in the same session: Edit Done, In Progress and Next Steps; append to the session log;
  rewrite `HANDOFF.md` whole.
- A new session resuming: Read the existing checkpoint first (Phase 0), then update the current state.
- The epic changed since the last checkpoint: keep the old epic's `STATUS.md` as it is, write the
  new epic's, and update the pointer.

## Phase 5B: Clear point

The coordinator has four clear points (`docs/WORKFLOW.md`, "Sessions"): after the owner approves the
plan, after each batch merge, after the release run's fixes are checked, and after a release report.
Decide from Phase 1 and the checkpoint whether this run is at one of them. If it is not, print
nothing here and go on.

At a clear point, find out whether anything is still running:
1. The "Running now" list you just wrote in `HANDOFF.md`, from the background agents, shells and
   runs you started in this session.
2. The kit's run records. Where `.saen/session-guard.mjs` is present (the guard layer), run
   `node .saen/session-guard.mjs status`: it prints `safe to clear` only when the handoff is fresh,
   its "Running now" list is empty, and the run records show nothing running; otherwise it prints
   `compact instead:` with the reason. Without it, run whichever of these the repo has: `node
   .saen/run-ledger.mjs report` (an open entry that is not `gone` or `down` is running),
   `node .saen/full-check.mjs status` (exit 4 is running) and `node .saen/broker.mjs status` (a lease, or a run in
   line, is running).

Then print exactly one of these lines:
- Nothing is running:
  `Safe to clear: the handoff is in docs/epics/<epic>/HANDOFF.md. Run /clear, then start the new session with: read HANDOFF.md, STATUS.md and BATCHES.md before anything else.`
- Anything is running, or you cannot tell:
  `Not safe to clear: <what is running>. Compact instead.`

Never suggest `/clear` in the middle of a batch: while anything runs, the session compacts, and the
handoff on disk stays the truth either way.

## Phase 6: Report

Print one compact report. **Omit any section where nothing was found; do not print empty tables.**

```
### sl-sync-it — [date]
Branch: [name] | Epic [N] Story [X] | [count] files changed
Checkpoint: docs/epics/[dir]/STATUS.md | Handoff: docs/epics/[dir]/HANDOFF.md

[Only if stale docs were found:]
**Stale Docs**: <doc> (version outdated), <doc> (new routes not listed)

[Only if an ADR is needed:]
**ADR**: Recommend ADR-NNN — [title]. Reason: [why]

[Only if a story file was found:]
**Story [N.X]**: [N/M] criteria met | Gaps: [list] | Scope creep: [none/flagged]

[Only if migrations were undocumented:]
**Migration/doc sync**: [N] migration(s) recorded — [filenames]

[Only if decisions were journalled:]
**DECISIONS.md**: [N] entr(y|ies) appended

**Action Items**:
1. [prioritized: doc updates, tests to run, ADRs to write]

**Health Checks** (suggest only what this repo declares):
- `commands.verifyCommit` from `.saen/process.json` before a commit
- the batch check (`node .saen/batch-check.mjs`) and the release entries before a PR; `commands.verifyPr` from
  `.saen/process.json` at a release (under the 1.9.7 rules: before a push or a PR)
- with an extra layer and SQL changed: the repo's own SQL check script, named by `commands.sqlCheck`
  (`node .saen/read-process.mjs commands.sqlCheck`; read the scripts `$APP_ROOT/package.json` declares
  first, and skip it when unset (none) or absent)
```

End with the Phase 5B line when this run is at a clear point; otherwise end with: **"Checkpoint
saved. Handoff written."**

## Execution rules

- **All phases mandatory**: Phase 0 is context loading only. Phases 1-6 always run. Never stop
  after Phase 0.
- **Conditional parallelism**: 5 files or fewer, run inline. More than 5, launch Phases 2 and 4 as
  parallel Task agents and run Phase 3 inline at the same time. Collect all results before Phase 5.
- **Parallel within phases**: the Phase 1 git calls always run in parallel; the Phase 2 doc reads
  too, when several docs matched.
- **Never run a script or command the repo does not declare**: read the package manifest's
  `scripts` and the commands in `.saen/process.json` before suggesting or running one.
- **Skip aggressively**: do not read docs that are not affected, do not print empty sections, do
  not draft ADR skeletons unless one is warranted.
- **Be factual**: the checkpoint records what happened (from git), not what was planned; the
  handoff holds only facts checked in this run, and "untested" for the rest.
- **Never auto-edit an architecture doc without showing the user first** (the Phase 2B schema-doc
  row is the one exception): flag it and let the user approve.
- **Total time target**: under 30 seconds for the full sync.
