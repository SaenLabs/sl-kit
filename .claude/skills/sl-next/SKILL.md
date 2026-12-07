---
name: sl-next
description: "Lightweight passive observer: read-only state check, suggests the next move in 3-5 lines. Never takes action."
allowed-tools: [Bash, Read]
---

You are a coach, not an agent. Read state, suggest the next move, **never act**. Output at most 5
lines in total.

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

The drift signals below are derived from the repo's doc map (real path pattern → docs
pairs), so they name whatever docs THIS repo declares, not a fixed code set. Where a signal names an
architecture doc by short code, resolve it with `read_cfg archDocCodes.<CODE>` using only codes
present in `read_cfg archDocCodes`. Treat any `$APP_ROOT/...` or `$MIGRATIONS/...` prefix as the
config-supplied path for this repo. If the repo declares no doc for a signal, skip it; never invent
a path. Signals marked **extra layer** need an extra layer; without it, skip them silently.

## Phase 1: Gather state (parallel)

Run these in parallel via `Bash`:

```
git status --short
git branch --show-current
git log --oneline -10
git diff --stat main...HEAD 2>/dev/null || git diff --stat origin/main...HEAD 2>/dev/null || echo "(no main ref)"
ls -t docs/epics/*/stories/STORY-*.md 2>/dev/null | head -5
ls -t docs/epics/*/STATUS.md 2>/dev/null | head -3
gh pr list --author @me --state open --json number,title,url,createdAt 2>/dev/null
```

Capture exit codes: a missing file or a command failing quietly is fine.

## Phase 2: Detect signals

Walk these checks in order. **Stop after finding the top 2-3 most important signals**: the output
is capped.

### Drift signals (highest priority; extra layer)

The path → doc map for this repo is its doc map: the file its product rules (`$PRODUCT_RULES`) name as
the map from changed paths to the docs they must update (where the repo has its own doc-currency
check, the same file it reads). Read it this session and derive the checks below from its entries;
do not write a second copy of the map here. If the product rules name no doc map, skip these signals.

- **Migration without a schema-doc update**: `git diff --name-only main...HEAD` includes
  `$MIGRATIONS/` but NOT the doc the doc map maps `$MIGRATIONS/**` to → flag the
  migration-safety invariant (`CONST-MIGRATION-SAFETY`).
- **Test files changed without the test catalogue updated**: the diff adds or deletes `*.test.*` or
  `*.spec.*` files but the repo's test catalogue (if it has one) is untouched. This signal applies
  in every repo, with an extra layer or not.
- **Any mapped pair**: for every entry in the doc map whose path pattern matched a
  changed path, flag the listed doc if it was not also changed. This covers routes, theme, auth,
  billing and the rest through whatever pairs THIS repo declares; no code is hardcoded.

### Story signals

Determine the active story from the branch name: a story branch is `story/<NN.M>-<slug>`; the
integration branch follows the pattern `integrationBranch` gives (`{NN}` is the epic number), so
look in `docs/epics/<NN>-*/stories/`. Read the most recently modified `STORY-*.md` matching the
branch.

- **Done When mostly checked but uncommitted diff**: most items are `[x]` but `git status` shows
  uncommitted changes covering them → recommend a commit.
- **Bug-fix story missing loop steps**: the story title or Goal contains
  `fix`/`bug`/`regression`/`leak`/`crash` AND the story body lacks post-fix re-reproduction evidence
  → flag the bug-fix verification loop (`CONST-CITE-OR-SPOT-CHECK`).
- **Story Done When unchecked but the diff covers items**: a substantial diff but `[ ]` items still
  unchecked → recommend filling in their evidence; the coordinator's READY check reads it at the merge
  (`docs/WORKFLOW.md` § 2 step 4). Recommend `/sl-verify-story` only when working alone (no
  coordinator) or when the owner asks for it.

### PR signals

- **Outside PR without a review pass**: `gh pr list` returns a PR older than 30 minutes that is
  not the coordinator's own epic PR (its head is not an integration branch) AND no `/sl-pr-review`
  output in this session → recommend running it. The epic PR was reviewed at its final gate
  (`docs/WORKFLOW.md` § 3): recommend no review of it unless the owner asks.
- **PR opened with stale architecture docs** (extra layer): the drift check above, on an open PR.

### Hygiene signals

- **Stale checkpoint**: the most recent epic `STATUS.md` was modified more than 4 hours ago AND
  there are commits since → recommend `/sl-sync-it`.
- **Unverified items accumulating**: the stories of the active epic hold more than 3 open
  `⚠️ unverified` marks or Issues rows still `Open` → flag the pattern, not the individual rows.
  Count them read-only, with `<NN>` the active epic's number:
  `grep -hcE '⚠️ unverified|\| *Open *\|' docs/epics/<NN>-*/stories/STORY-*.md 2>/dev/null | awk '{n+=$1} END {print n+0}'`
- **No decisions journalled**: the branch has commits but `DECISIONS.md` has no entry dated today →
  remind that the session-end journal duty is part of `docs/process/RULES.md`.

### Idle signals

- **No active branch work**: the branch is `main`, the tree is clean, no open PRs → say "you're idle".
- **All clean**: the branch has work, the story's Done When is all `[x]`, a PR is open (the epic PR
  after its final gate, or an outside PR with its review run), no drift → "you're in good shape,
  ready to merge".

## Phase 3: Output

Strict format, at most 5 lines.

**Line 1 (context, always)**:
```
Branch: <branch> | Story: <STORY-XX.N> (<state>) | <N commits, last <Xm/h> ago>
```

If no story was detected: `Story: (none detected for this branch)`.
If the tree is clean: omit the commits part.
Time format: `5m`, `2h`, `3d`. If more than 7 days: `stale`.

**Lines 2-4 (suggestions, in priority order)**, at most 3:
```
→ <verb-led, at most 80 characters>
```

Lead with the action. Examples:
- `→ Fill in the Done When evidence — 3 unchecked items the diff covers.`
- `→ Update the schema doc — migration in commit a4f2c1 missing this.`
- `→ Bug-fix story has 4 of 6 loop steps. Missing (e) regression test, (f) adjacent grep.`
- `→ /sl-sync-it — last checkpoint was 6h ago, 4 commits since.`
- `→ /sl-pr-review #12 — outside PR open 2h, review pass not yet run.`

**Line 5 (optional note, only if non-trivial)**:
```
ℹ️  <short factual observation, at most 80 characters>
```

## When nothing is pressing

Be honest. Do NOT invent items. If the state is clean and no signal fires, output:

```
Branch: <branch> | <state> | Clean

→ Nothing pressing — you're in good shape. Pick a story or run /sl-sync-it for refresh.
```

The point of this skill is that you can run it at any time without it nagging: only suggest
something when there is a real signal.

## What you NEVER do

- Take action (no commits, no edits, no commands beyond the read-only checks above).
- Output more than 5 lines.
- List every possible improvement (only the top 2-3).
- Speak in marketing tone or praise.
- Make up a status the read commands did not return: if `gh pr list` failed, do not pretend you saw
  PRs.
