---
name: sl-verify-story
description: Walk every Done When item of one story against its evidence, audit the story's diff against the constitution files, and append the story's `## Verification Report` (the heading a repo's own pre-push story check looks for, where it has one)
allowed-tools: [Bash, Read, Edit, Grep, Glob]
---

Verify story `$ARGUMENTS` is actually done: walk every Done When item and demand evidence.

`$ARGUMENTS` is the path to one story file, e.g.
`docs/epics/12-invites/stories/STORY-12.4-invite-hierarchy.md`.

**When it runs**: optional. The coordinator's READY check (`docs/WORKFLOW.md` § 2 step 4) writes
each story's `## Verification Report` and commits it on the integration branch after the story's
merge; this skill runs on the owner's request, or for a story built without a coordinator. The
coordinator starts it **in a fresh context** (a subagent per story, on the story's model, by an
agent that did not build the story), never in the planning context, which is how this satisfies
`CONST-PHASE-ISOLATION`. Working alone, run it after implementation, before the push, after
`/clear`. It is **soft-block**: it writes a report and flags what is unverified; it does not refuse
a commit.

**What it may edit**: the story file only (its Done When marks and evidence, a row in its
`## Issues` table for each unverified item, and the appended `## Verification Report`). It never
edits implementation code, `DECISIONS.md` or the epic's `STATUS.md` (coordinator-owned,
`docs/WORKFLOW.md` § 1), and never a generated file such as the repo's test catalogue.

> **Never install.** Do not install dependencies, and never export the branch to another folder to
> install and build it there: an install in an exported copy can relink the main checkout's
> dependency folder, and deleting the copy leaves dangling links. To build an older commit, use a
> worktree prepared with `commands.worktreeSetup` (when the repo sets it).

> **Where warnings go.** The kit keeps no separate override ledger. An unverified or overridden
> item is written into the story's `## Verification Report` and as a row in its `## Issues` table:
> both are tracked, and the epic retro reads every story's Issues (`docs/WORKFLOW.md` § 3, the
> retro). Never write a warning to a git-ignored `*.log` (`docs/process/RULES.md`, the operational
> rules).

## Steps 0, 1 and 2.5 run as ONE bash file

Each Bash call starts a fresh shell, so variables set in one call are gone in the next. Steps 0 and
1 set `$ROOT`, `$EXTRA`, `$BASE`, `$FILES` and `$RANGES`, and the Step 2.5 check needs them. So copy
the three blocks below, **in order, into one scratch file** (the session scratchpad, never the
repo) and run it once under `bash`:

```
ARGUMENTS=<story path> bash <scratchpad>/verify-story.sh
```

`bash`, not `sh` or zsh: Step 1 relies on word-splitting of unquoted variables, which zsh (the
default macOS shell) does not do, so git fails there. The file prints the ranges, the changed
files, the diff stat and the Step 2.5 check output; the later phases work from that output. If you
need `story_diff` again later (for example `story_diff -- <path>`), re-run the same file with the
extra command appended rather than re-typing a block in a new shell.

### Step 0. Load the process settings (first; never hardcode another repo's facts)

Process values come from `.saen/process.json` through the kit reader,
`node .saen/read-process.mjs <key>` (`docs/process/RULES.md`); the product identity
(`.saen/product.json`) is read only when the repo takes an extra layer (one a distributor adds to this kit).

```bash
set -u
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
# An extra layer is one that .saen/process.json names and this kit does not ship (a distributor adds it).
EXTRA="$(printf '%s' "$LAYERS" | node -e 'const k=["core","checkpoint","skills","guard"];process.stdout.write(JSON.parse(require("fs").readFileSync(0,"utf8")).some((l)=>!k.includes(l))?"yes":"no")')" || exit 1
# Only with an extra layer: the product identity file, read with read_cfg (a missing key exits 1).
if [ "$EXTRA" = yes ]; then
  [ -f "$ROOT/.saen/product.json" ] || { echo "ERROR: layers include an extra layer, but .saen/product.json is missing" >&2; exit 1; }
  read_cfg(){ node "$ROOT/.saen/read-config.mjs" "$1" || { echo "ERROR: '$1' missing in .saen/product.json" >&2; exit 1; }; }
  APP_ROOT="$(read_cfg packageLayout.frontendRoot)" || exit 1 # the app root for THIS repo
  MIGRATIONS="$(read_cfg packageLayout.migrationsPath)" || exit 1 # the migrations folder for THIS repo
  SUPER_ADMIN="$(read_cfg rbacModel.superAdminRole)" || exit 1 # the platform role name for THIS repo
  echo "frontend: $APP_ROOT · migrations: $MIGRATIONS · platform role: $SUPER_ADMIN"
fi
echo "root: $ROOT · integration branch: $INTEGRATION · product rules: $PRODUCT_RULES · extra layer: $EXTRA"
```

The phases and checks marked **extra layer** need an extra layer; without it, the report names each
one as `skipped: no extra layer`.

### Step 1. Find the story's diff

A story's changes are what its branch added on top of the integration branch. Find them, and
**stop with an error if they cannot be found**: an empty or guessed diff would make the scope and
doc checks below pass on nothing.

```bash
ID=$(basename "$ARGUMENTS" | grep -oE '^STORY-[0-9]+\.[0-9]+[a-z]?' | sed 's/^STORY-//')   # e.g. 12.4
EPIC=$(echo "$ID" | cut -d. -f1)                                                           # e.g. 12
# The integration branch is integrationBranch with {NN} = the epic number and any other {…} a wildcard.
PATTERN=$(printf '%s' "$INTEGRATION" | sed "s/{NN}/$EPIC/g; s/{[^}]*}/*/g")
INTEGRATIONS=$(git branch --list "$PATTERN" --format='%(refname:short)')
[ -n "$ID" ] && [ -n "$INTEGRATIONS" ] || { echo "ERROR: no story id in '$ARGUMENTS' or no $PATTERN branch" >&2; exit 1; }
# More than one match would be a guess (the alphabetically first is not necessarily the epic's).
[ "$(printf '%s\n' "$INTEGRATIONS" | wc -l | tr -d ' ')" -eq 1 ] || { echo "ERROR: more than one $PATTERN branch: $(echo $INTEGRATIONS); delete the stale one or ask the coordinator" >&2; exit 1; }
INTEGRATION=$INTEGRATIONS
ID_RE=$(printf '%s' "$ID" | sed 's/\./\\./g')                                                # 12.4 -> 12\.4
# EVERY merge of the story into the integration branch, newest first: a story merged twice (the
# work, then review changes) has two, and verifying only the latest would miss most of its files.
# The message names the branch ("Merge branch 'story/12.4-…'"), the story ("Merge STORY-12.4: …"),
# or is the coordinator's title ("merge: 12.4-invite-hierarchy into epic 12", and a follow-up
# "merge: 12.4 follow-up (…) into epic 12"). [^.0-9] (or end of line) after STORY-<id>, and the
# - or space after the bare id, keep 12.1 from matching 12.10. The braces in ${ID_RE} matter: zsh
# reads "$ID_RE[- ]" as an array subscript.
MERGES=$(git log "$INTEGRATION" --merges --first-parent --format=%H -E \
  --grep="story/${ID_RE}-|STORY-${ID_RE}([^.0-9]|\$)|^merge: ${ID_RE}[- ].* into epic ${EPIC}\$")
RANGES=""; for m in $MERGES; do RANGES="$RANGES $m^1..$m"; done
BASE=""; for m in $MERGES; do BASE="$m^1"; done                                           # before the earliest merge
# On the story branch itself, add what it holds that is not merged yet.
if git branch --show-current | grep -Eq "^story/$ID_RE-" && [ "$(git rev-list --count "$INTEGRATION..HEAD")" -gt 0 ]; then
  RANGES="$RANGES $INTEGRATION...HEAD"; [ -n "$BASE" ] || BASE="$INTEGRATION"
fi
[ -n "$RANGES" ] || { echo "ERROR: no merge of STORY-$ID on $INTEGRATION and no unmerged story-branch commits" >&2; exit 1; }
story_diff(){ for r in $RANGES; do git diff "$@" "$r"; done; }                              # story_diff --name-only, --stat, …
FILES=$(story_diff --name-only | sort -u)                                                  # the union of every range
[ -n "$FILES" ] || { echo "ERROR: the story's diff ($RANGES) is empty; refusing to verify against nothing" >&2; exit 1; }
echo "integration: $INTEGRATION · base: $BASE · ranges:$RANGES"; printf '%s\n' "$FILES"; story_diff --stat
```

If this stops, report the error to the coordinator and verify nothing.

### Step 2.5. Run the repo's doc-currency check (the last block of the same file; extra layer)

```bash
if [ "$EXTRA" = yes ]; then
  # commands.docCurrency is optional: the repo's own doc-currency command, run from the repo root with
  # SAEN_BASE set to the story's base commit. A missing key means the repo has none.
  DOC_CURRENCY="$(node "$ROOT/.saen/read-process.mjs" commands.docCurrency 2>/dev/null)" || DOC_CURRENCY=""
  if [ -z "$DOC_CURRENCY" ]; then
    echo "arch-doc currency: skipped: the repo sets no commands.docCurrency (none)"
  else
    # The command may append to claudedocs/verify-overrides.log, an untracked log this skill must not
    # leave behind (it edits the story file only): remove it afterwards unless it was there before.
    LOG="$ROOT/claudedocs/verify-overrides.log"; [ -e "$LOG" ] && LOG_WAS_THERE=yes || LOG_WAS_THERE=no
    echo "── arch-doc currency on $BASE...HEAD (keep only findings whose path is in the list above) ──"
    (cd "$ROOT" && SAEN_BASE="$BASE" bash -c "$DOC_CURRENCY")
    echo "arch-doc check exit: $?"
    [ "$LOG_WAS_THERE" = yes ] || rm -f "$LOG"
  fi
else
  echo "arch-doc currency: skipped: no extra layer"
fi
```

Phase 2.5 below explains how to read its output.

## Phase 0: Pre-flight (mandatory)

Read, in order: the constitution files (the invariants, by `CONST-*` id:
`docs/process/CONSTITUTION-CORE.md`, any other `docs/process/CONSTITUTION-*.md` an extra layer adds, and
the file `productConstitution` names when it is set), the story `$ARGUMENTS`, and `story_diff`
(every range). Audit against the contract and the diff, not against any planning conversation. If
you arrived here in the context that planned or built the story, stop: start a fresh one
(`CONST-PHASE-ISOLATION`).

## Phase 1a: Detect story type (feature or bug fix)

If the story's title or `## Goal` contains `fix`, `bug`, `regression`, `crash`, `broken`,
`incorrect`, `wrong`, `leak`, `hang`, `freeze`, `error in`, `failing`, `does not work` or
`should not`, it is a **bug-fix story**: apply Phase 1b too.

## Phase 1: Walk the Done When checklist

For EVERY `- [ ]` or `- [x]` item under `## Done When` (both "Must pass" and the story-specific
items, and any nested sub-checklist):

1. **Keep the requirement text verbatim.** Never reword it to match what was built. Evidence goes
   beneath it as an indented `- → …` line (the format `docs/epics/_story-template.md` sets).
2. **Locate evidence**, one of:
   - a `file.ts:NNN` citation where the change lives (Read it this session to confirm);
   - a test name and status, e.g. `__tests__/invites.test.ts › "rejects cross-org invite"`: passing;
   - a command and its exit code, e.g. `commands.verifyCommit` → exit 0 (only commands and scripts
     the repo declares: the commands in `.saen/process.json` and the package manifest's `scripts`;
     read them first);
   - a migration file path and SQL line (extra layer);
   - a browser check: page, width (1280 and 375 px), what was seen, console errors (zero), no
     sideways scroll;
   - a manual QA step and its expected outcome, for a UI item where automation is not feasible.
3. **Mark**:
   - `[x]` only if the evidence is concrete and you read or ran it in this session
     (`CONST-CITE-OR-SPOT-CHECK`), or it is one of the two cited runs below;
   - **a coordinator's gate run**: a passing `commands.verifyPr` that the coordinator ran on an
     integration commit containing the story's last merge counts as evidence for build,
     type-check, tests and e2e, when the report cites that commit's hash and you confirm it holds
     the merge (`git merge-base --is-ancestor <last merge> <cited commit>`). This is the case when
     the coordinator bars you from the build or the browser tests because a gate run is in progress;
   - **a worker's recorded run**: an item whose check needs throwaway commits or side effects (a
     secret-manager setup, a reset database, a dropped test commit) may cite the run the worker
     recorded under it, marked "(worker evidence, not re-run)";
   - never `[x]` from a claim with no run behind it: no cited commit, no recorded output, no
     `file:line` you read;
   - `[⚠️ unverified — <reason>]` when evidence cannot be produced, with a specific reason ("no
     test covers this", "needs the local database stack", "depends on Story X.Y not yet merged"),
     plus a row in the story's `## Issues` table;
   - leave `[ ]` only if the item was descoped, with the reason in `## Issues`.

A claim like "the diff includes the change" without a `file:line` is not evidence. Read the file.
Cite the line.

**Removed assertions.** Compare every assertion the story's diff removes with what replaced it. A
removed assertion with no replacement is a finding, even when every test passes.

## Phase 1b: Bug-fix verification loop (only if Phase 1a says bug fix)

Per `CONST-CITE-OR-SPOT-CHECK`, a bug-fix story carries all six steps as evidence:

| Step | Required evidence | What to check |
|---|---|---|
| (a) Pre-fix reproduction | Failing test + `❌` output, or error log + steps, or screenshot + manual repro | Was the bug captured BEFORE the fix? |
| (b) Root cause cited | `file.ts:NNN — <one sentence>` | Read the file this session; does the line exist? |
| (c) Fix implemented | Diff with cited line range | Smallest change? Flag unrelated refactors folded in |
| (d) Post-fix re-reproduction | The SAME repro from (a), now `✅` | The most-skipped step. "I changed the code" is not evidence |
| (e) Regression test added | Test path + name, fails on the old code, passes on the fix | Run it against both if it is cheap; otherwise cite the run that did |
| (f) Adjacent grep | `grep` output: `N matches — M fixed, N-M unaffected because <reason>` | The same missing pattern usually exists in 2+ places. Demand the output |

Any step missing → `[⚠️ bug-fix loop incomplete — missing step (X)]` and an Issues row.

## Phase 1c: Risk-tier QA gate (is it really done?)

- **Risk class: live role-QA required** (extra layer). The story's `## Files` names a path listed in
  the repo's list of watched paths (the file its product rules name; read it this session; it is the
  source for "money or security story"). Require evidence of a real login as each affected role
  (`read_cfg roles`), on a dev server started from the story's worktree, asserting the outcome (HTTP
  status, DB delta or screenshot), including a negative case (the blocked thing is blocked). If it
  is absent → `[⚠️ unverified — live role-QA missing (risk-class story)]` and an Issues row. If the
  list is empty, print `⏸️ Risk-tier QA — N/A (watchlist empty; add paths as money/security features land)`.
- **UI class: visual required.** The diff changes a rendered screen (with an extra layer:
  `$APP_ROOT/components/**` or `$APP_ROOT/app/**/page.tsx`). Require the browser check of every
  touched page at 1280 and 375 px: renders, zero console errors, no sideways scroll. If it is
  absent → `[⚠️ unverified — visual pass missing]`.
- **Cleanup class: automated only.** Docs, config or refactor with no behaviour change → print
  `⏸️ live/visual QA — N/A (cleanup story)`.

The result feeds the **Story Complete Gate** line in Phase 4.

## Phase 2: Constitution audit on the diff

Invariants are addressed by their stable ID, so this table stays correct whichever file holds them.

| Invariant | When triggered | Audit |
|---|---|---|
| `CONST-STORY-FIRST` | always | the story file exists, and every changed path is in its `## Files`, is the story file itself or is a companion file (`docs/workflow/build.md`, worker rules) |
| `CONST-QUALITY-GATES` | always | no `--no-verify`, `HUSKY=0` or `SKIP_*` in commits or scripts without a canonical reason; when test files were added or deleted, the repo's test catalogue was updated (if the repo has no test catalogue, say so rather than inventing one) |
| `CONST-RBAC` (extra layer) | the diff adds or edits API routes or guarded pages | new routes call `requirePermission`; pages sit behind the permission guard; no hardcoded `profile.role === '<$SUPER_ADMIN>'` |
| `CONST-MIGRATION-SAFETY` (extra layer) | the diff touches `$MIGRATIONS/` | migration minted by the CLI (unique timestamp), idempotent, the schema doc updated (the doc the repo's doc map maps `$MIGRATIONS/**` to) |
| `CONST-RLS` (extra layer) | the diff adds tables | `ENABLE ROW LEVEL SECURITY` and at least one policy |
| `CONST-AUDITED-ATOMIC` (extra layer) | a grant, a counter decrement, a status change | the idempotency check on a stored event id or reference id; atomic `UPDATE … WHERE counter >= n` |

Add a row for each invariant of the repo's own constitution (`productConstitution`) the diff
triggers. `CONST-CITE-OR-SPOT-CHECK` and `CONST-PHASE-ISOLATION` are process rules, met by running
this skill correctly in a fresh context. One PASS / FAIL / N/A line per triggered invariant.

## Phase 2.5: Architecture-doc currency (extra layer)

The path → doc map is the repo's doc map: the file its product rules (`$PRODUCT_RULES`) name as the
map from changed paths to the docs they must update, each entry pairing a path pattern with its docs.
Step 2.5 above already ran the repo's doc-currency command (`commands.docCurrency`) on the story's
range (`SAEN_BASE` is `$BASE`), in the same bash file as Steps 0 and 1, so read its output rather than
re-deriving the map. (A base of the local `main` would be the epic's base, not the story's.) When
Step 2.5 printed `skipped: … (none)`, the repo has no such command: read the doc map yourself and
match it against the `$FILES` list; when the product rules name no doc map either, print
`⏸️ Arch-doc currency — N/A (no doc map)` and move on.

1. The command compares `$BASE...HEAD`; on the integration branch that also holds stories merged after
   this one, so keep only findings whose path is in the `$FILES` list Step 1 printed.
2. Pattern matched but the doc NOT updated → `⚠️ ARCH-DOC-DRIFT`, naming both paths.
3. A doc the story does not own is still a finding: it means the plan gave the doc to no story in
   that batch.
4. **Header-bump check**: for each mapped doc the story DID modify, grep `story_diff -- <doc>` for an
   added `Last Updated` line. A modified body with no header line in the diff → `⚠️ HEADER-STALE`.
   No `Last Updated` line anywhere in the doc → `⚠️ HEADER-MISSING`.
5. If the map has zero entries, print `⏸️ Arch-doc currency — N/A (map empty)` and move on. An empty
   map is a vacuous pass, not a real one.

Report one line per matched doc: `✅` updated with its `**Last Updated**:` line bumped, or the `⚠️`
finding. Every `⚠️` finding also gets an Issues row.

**Why header-bump matters**: `Last Updated` headers are the staleness signal every other tool
relies on. When the body changes but the header does not, the signal lies: the doc *looks* current
while the body has uncovered drift.

## Phase 3: Write back to the story file

1. **Done When**: the `[x]` / `[⚠️ unverified — …]` marks with evidence beneath each item,
   requirement text untouched, no `[ ]` deleted.
2. **Issues**: one row per unverified item, drift finding or deviation.
3. **Manual QA**: each user-visible Done When item as prerequisite (role, page) → action →
   expected outcome, inside the report.
4. **Append the report under the exact top-level heading `## Verification Report`**, at the end
   of the file, once. When the story already has a `## Verification Report` (the READY report),
   append this report under `### Deeper check (/sl-verify-story)` at the end of that report
   instead: one `## Verification Report` per story, never two. A repo's own pre-push story check, where
   it has one, greps for `^## Verification Report` in a story whose `- [x]` count went up. Write the
   heading in every repo, with such a check or not.
   Never pre-print it in a story or template (`docs/epics/_story-template.md` explains why).
5. **Decisions**: if the story settled something worth recording, put the proposed `DECISIONS.md`
   entry in your report for the coordinator; do not write it yourself.

## Phase 4: The report

Write this under `## Verification Report` (or under `### Deeper check (/sl-verify-story)`, as Phase 3
says) and return it to the coordinator:

```
Verified YYYY-MM-DD by /sl-verify-story on <RANGES> (N files)

**Story Complete Gate**: ✅ DONE — build ✓ · type-check ✓ · tests ✓ (N) · [visual ✓ 1280/375] · [live role-QA ✓: <one line>]
                     or ⚠️ NOT DONE — missing <tier or item>

**Diff**: N files, +X / -Y; every path within `## Files` or a companion file: yes / no (<path>)
**Done When**: X / Y verified · Z unverified (Issues rows added) · W descoped
**Constitution**: CONST-STORY-FIRST ✅ · CONST-QUALITY-GATES ✅ · CONST-RBAC ⏸️ N/A · …
**Arch-doc currency**: ✅ / ⚠️ lines from Phase 2.5, ⏸️ no mapped path changed, or skipped: no extra layer or no doc map
**Manual QA**: the steps from Phase 3
**Proposed DECISIONS.md entry**: none / <entry>
```

Emit `✅ DONE` only if every applicable tier from Phase 1c is verified.

## Notes

- Soft-block by design: it flags, the coordinator decides. The human may justify an override in
  writing (an Issues row); the goal is awareness and an audit trail, not paperwork. If the same
  finding recurs across stories, that is a retro row (`docs/epics/_retro-template.md`): harden it
  into a check.
- It is not a CI gate. A repo's own pre-push story check, where it has one, is the mechanical
  complement. Any bypass of it is that repo's own rule, set by the owner; the kit ships none.
