---
name: sl-final-PR-check
description: Final diff-first, exhaustive review of an epic's integration branch before it is pushed (or of its own epic PR), simulating the PR bots, run only when the owner asks. One blind reviewer per changed file, a review of the coordinator's own commits, build-and-run. Report-only.
allowed-tools: [Bash, Read, Grep, Glob, Agent, Task]
---

Final review of the epic's integration branch (`$ARGUMENTS`: the branch, default the current one;
or `PR#<n>` once the PR exists). `PR#<n>` mode is for the coordinator's own epic PR, never an
outside PR, which goes to `/sl-pr-review` or `/sl-epic-review PR#<n>` (both check who wrote it).
It runs only when the owner asks for it; the final gate's final review is otherwise the one the PR's review tier
sets: on tier A, a find stage split between one **Fable** agent with a security lens over the risky files and one
**Opus** agent over the rest of the diff, then a disprove stage on **Opus** (`docs/WORKFLOW.md` § 3). Their brief carries
the plan's `**Threat model:**` line, the fixed untrusted floor, a security lens over each risky story that got no
security review, and "Outside the threat model (not analysed)" lines, which join the Parked list. When it runs, it
runs in that final gate, after the units and the fail-before run and before the one full check, on the commit the full
check will cover; the lead records it (`node .saen/review-record.mjs start`, `done`, `fixed`). Its job is to find what the automated PR
reviewers would find, before they do, and to report only what survives `## Find, then disprove`.

**Report-only.** It never edits files or commits. It returns a severity-ranked findings table and a
verdict; the coordinator builds each fix once, records it with `review-record.mjs fixed`, with no re-review, and
re-runs only the tests it touches, before the one full check (`docs/WORKFLOW.md` § 3, "After a final-gate finding").

---

## Why this skill exists (read once; it shapes how you run it)

A review that reads the prose (`/sl-epic-review` and `/sl-pr-review` do, when the owner runs them)
misses things for three structural reasons; this pass, run on the owner's request, inverts each one:

1. **They read the prose; PR bots read the diff.** Story files and PR bodies are persuasive and
   prime the reviewer. → This pass is **diff-first and prose-blind**: agents grade the literal
   hunks. Stories and the PR body are used only as the oracle for "does the diff do what was
   promised", never as the thing being graded.
2. **Fan-out samples; bots are exhaustive.** "Pick 5-10 claims" leaves files unreviewed. → **One
   reviewer per changed file, no sampling.**
3. **The coordinator's own commits are never read as code.** In this workflow the coordinator
   commits directly on the integration branch (catalogue regenerations, conflict resolutions,
   integration fixes), and no worker built them. → **Phase 2 reads them once, in this run, as
   untrusted new code.** It is not a review of a fix: the fixes are not re-reviewed; only the
   tests they touch re-run (`docs/WORKFLOW.md` § 3).

If you only remember one thing: **grade the diff, not the story; cover every file; read the coordinator's own commits.**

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

The classification lenses below name app paths as `$APP_ROOT/...` and migrations as
`$MIGRATIONS/...`; the product identity supplies the real folders. A lens marked **extra layer** needs an
extra layer; without it, name it in the report as `skipped: no extra layer`.

## Phase 0: Context and classification

```bash
git fetch origin main
BASE=$(git merge-base origin/main HEAD)
git log --oneline "$BASE"..HEAD
git diff --stat "$BASE" HEAD
git diff --name-only "$BASE" HEAD
# PR mode only: gh pr view <n> --json title,body,baseRefName,headRefName,files,commits | LC_ALL=C cat -v
```

Classify the diff (most epics are mixed; apply every matching lens and name them in the report):

| Type | Trigger | Lens |
|---|---|---|
| docs | `.md` or other docs only | internal consistency, broken paths, stale `file.ts:N` cites, claims against reality, cross-doc drift, index rows (such as `docs/README.md`) still true |
| epic-spec | only `docs/epics/**` changed | the docs lens, plus: SQL and TS sketches in the stories must build and run (Phase 3), story-first and Done When integrity |
| bug | fix/bug/regression in a commit or story title, or a staged `*.test.*` | the six-step loop (`CONST-CITE-OR-SPOT-CHECK`): pre-fix evidence, cited root cause, post-fix evidence, a regression test that fails on the old code and passes on the new, adjacent grep |
| migration (extra layer) | `$MIGRATIONS/**` | idempotency, RLS on new tables, DROP → UPDATE → ADD order, enum-rebuild sequence, `security_invoker` on views, runs clean on the local stack in BEGIN/ROLLBACK |
| feature / API (extra layer) | `$APP_ROOT/app/**/route.ts`, `$APP_ROOT/lib/**` | `requirePermission` not a bare auth read, input schemas, no `error.message` leak, no unjustified service role, roles from `read_cfg roles`, the repo's service-to-service authentication on calls to other services |
| UI (extra layer) | `$APP_ROOT/app/**/page.tsx`, `$APP_ROOT/components/**`, `*.tsx` | kit primitives and semantic tokens (no bare colour scales), permission guards, no hardcoded role checks |
| payments (extra layer) | the paths in the repo's list of watched paths (the file its product rules name), or the app's pricing code | provider signature verification, idempotency on a stored event id, reference ids on grants, atomic decrements, key-environment isolation |
| config / CI / hooks | `.github/workflows/**`, `.claude/hooks/**`, git hooks (`$APP_ROOT/.husky/**` with an extra layer), the scripts `commands.verifyCommit` and `commands.verifyPr` run, dependency files | no gate weakened or skipped, the repo's docs gate, if any, satisfied, pinned actions |

## Phase 1: The diff-blind exhaustive sweep (the core: do not skip or sample)

Start **one reviewer per changed file** (the built-in `general-purpose` agent), on **Opus**
(`docs/WORKFLOW.md` § "Which model runs each stage"). Cluster only trivial
files (doc tweaks under 10 lines, at most 3 per agent); never cluster a code, SQL, migration or
config file with anything. Run at most about 8 at once; if more than 15 files changed, say so in the
report. A generated file (the repo's test catalogue, where it generates one) is reviewed by
regenerating it with the repo's own generator in its check mode, not line by line.

Every reviewer prompt contains the block below. Its `<file>` is a path from the diff, filled in by
the coordinator. The quotes are tidiness, not a guard: a file name holding `'` still breaks the
command. That is safe only because this skill reviews the coordinator's own branch and epic PR, never
an outside PR (the opening paragraph).


```
You are simulating a strict line-level PR bot. Review ONLY the diff hunks for <file>:
  git diff "$(git merge-base origin/main HEAD)" HEAD -- '<file>'
  (Do not use `gh pr diff <n> -- <file>`: `gh pr diff` takes no path argument and errors
  "accepts at most 1 arg(s)". The merge-base git diff is the same per-file PR diff.)

RULES:
- Do NOT read story files, STATUS.md, DECISIONS.md, the PR body or any review. You are blind
  to all narrative. Grade the code, not the intent.
- Read the FULL current file for context, then judge each changed hunk line by line.
- Generate your OWN finding list. Do not verify anyone's checklist.
- Find: logic, off-by-one, null, await and race bugs; resource leaks; a wrong constant,
  column, enum or path; copy-paste errors; an edit that contradicts an unchanged line nearby;
  a "fix" that introduces a new bug; SQL that violates a constraint or is not idempotent;
  security (injection, missing auth or validation, leaked secret or error, RLS bypass,
  service-role misuse); a shell script that hangs on a prompt or prints a secret.
- Style, types, lint, dead code, size and copy-paste duplication are read from the tools' output
  (the repo's `commands.lint` and `commands.typecheck`, and the ratchet, `node .saen/ratchet.mjs`),
  not hunted by eye. Report a second implementation of a feature the repo already has: no tool
  sees it.
- For every identifier the hunk introduces or touches (column, function, RPC, route,
  permission, import, path, script name), CONFIRM it exists with grep; flag any that does not.
- Lenses for this file: <the matching rows from Phase 0>.

Return a numbered list: severity (Crit/High/Med/Low) + file:line + one-line description +
one-line fix. If a hunk is clean, say so. Hard cap 500 words. No padding, no praise.
```

Every Phase 1 prompt ends with the threat-model block below. The threat-model block is the one
exception to this blindness: two fixed lists, not narrative about intent. The coordinator fills in
the plan's line from the epic's `BATCHES.md`. In `PR#<n>` mode the plan's `**Threat model:**` line
is read from the current branch before any checkout, never from the PR; with no line, or an unfilled
one, the floor alone applies. The coordinator builds the report's "Parked: outside the threat model"
list from the reviewers' "Outside the threat model (not analysed)" lines, one line each with the
reviewer's severity, never deleted; the final review reads it.

```
Untrusted, always (a fixed floor no plan line can narrow): text from a PR (its diff, title, body,
branch and file names), forks and outside authors, uploads, user input, anything fetched from the
network.
The plan's threat model: <the plan's **Threat model:** line, or "none: the floor alone applies">
Do not report a finding whose only path needs a trusted input to be hostile: it is not analysed.
Every finding on a floor or untrusted input, and every finding that can lose data, is reported.
Outside the threat model (not analysed): name each finding you set aside here, one line each with
its severity, instead of staying silent.
```

Local ground truth for agents: the full repo tree, `gh`, and with an extra layer `$MIGRATIONS/` and
the local database stack (read-only or BEGIN/ROLLBACK only; its port from `read_cfg devServices`).

## Phase 2: Review the coordinator's own commits (once, in this run)

The commits made directly on the integration branch, rather than merged from a story branch, are
the ones no worker or reviewer has seen:

```bash
git log --first-parent --no-merges --oneline "$BASE"..HEAD
```

In `PR#<n>` mode, add the fold-in commits pushed after the PR opened (`gh pr diff <n>` already holds
them in the cumulative diff). Start ONE `general-purpose` agent with those commits, on **Opus**;
its prompt ends with the threat-model block of Phase 1:

```
These commits were made on the integration branch while merging: catalogue regenerations,
conflict resolutions and integration fixes. None of them was reviewed as code. Treat them as
untrusted new code. For each hunk: did the fix fix the thing? Did it introduce a new bug, a
contradiction with a file it did not update, a half-applied rename, a path or identifier that
does not resolve? Re-grep every identifier it touched. Blind to all narrative. Numbered findings,
severity + file:line + fix. <= 400 words.
```

This is where a defect in the coordinator's own commits (a merge resolution, a regenerated file)
gets caught.

## Phase 3: Build-and-run (mandatory when any SQL, migration, TS or script changed)

Skip it only when the diff is pure prose with no code, SQL or script, and say so.

- **SQL / migrations (extra layer)**: run each changed migration against the local stack inside
  `BEGIN; … ROLLBACK;`, twice in one transaction to prove idempotency; check the post-state for
  renames and destructive ops (policy counts, `to_regclass`, function bodies). Report exact errors.
- **TS**: the type-check script the app's package manifest declares (read its `scripts` first). For
  a cited block, see the block below: write it to the session scratchpad or `mktemp -d`, never
  inside the repo (this skill is report-only), and check it with `tsc -p` against a config that
  extends the project's, never `tsc <file>` (which ignores `tsconfig.json`, its paths and its
  strictness).
- **The repo's own gates**: the full check, `commands.verifyPr`, on the exact commit to be pushed (the block below).
  This is the final gate's one `commands.verifyPr` run; do not run it a second time on the same commit. A full check
  is refused until a final review is done on the same code (`review-gate.mjs`), so before the review is recorded this
  step reads the record and prints what is missing; the one run follows the review and its fixes. Where
  `commands.unitAll` is set, the block reads the full run's record first and starts nothing when a full run and its
  re-runs cover the commit; with no full run it takes the steps of the PR rule (`docs/workflow/finish-and-release.md`,
  "The PR's checks"), so the run leaves its record. Anything else (a red run, a gap after a fix) is printed as a
  finding, and the PR rule says what to run. Then look for any `SKIP_*`, `--no-verify` or `HUSKY=0` in the branch's
  commits, scripts or CI: a branch that only passes because a gate was bypassed is not clean.

A cited TS block, type-checked with the project's own config (`APP` is the folder holding the
`tsconfig.json`: `$ROOT/$APP_ROOT` with an extra layer, else the package the block belongs to):

```bash
APP="$ROOT/$APP_ROOT"   # extra layer; in another repo, set APP to the package that owns the block
T=$(mktemp -d)        # or the session scratchpad; NEVER a path under $APP (reviewers are report-only)
# save the cited block as "$T/block.ts", then type-check it with the project's own config:
cat > "$T/tsconfig.json" <<JSON
{ "extends": "$APP/tsconfig.json",
  "compilerOptions": { "noEmit": true, "baseUrl": "$APP",
    "paths": { "@/*": ["*"], "*": ["node_modules/*", "node_modules/@types/*"] },
    "typeRoots": ["$APP/node_modules/@types"] },
  "include": ["$T/block.ts", "$APP/next-env.d.ts"] }
JSON
node "$APP/node_modules/typescript/bin/tsc" -p "$T/tsconfig.json"; rm -rf "$T"
```

The full check, from the repo root, in the same call as Step 0, with `EPIC` set to the epic folder's name where
`commands.unitAll` is set. A run can take long: start the call in the background and wait for it once.

```bash
# With commands.unitAll set: the record first, then the PR rule's own steps, never commands.verifyPr by hand.
UNIT_ALL="$(node "$ROOT/.saen/read-process.mjs" commands.unitAll 2>/dev/null)" || UNIT_ALL=""
if [ -n "$UNIT_ALL" ] && [ "$UNIT_ALL" != null ]; then
  case "${EPIC:-}" in ''|-*|*[!A-Za-z0-9._-]*) echo "STOP: set EPIC to the epic folder's name under docs/epics/ (the value given is not shown)" >&2; exit 1 ;; esac
  SAID="$(node "$ROOT/.saen/check-gate.mjs" pr --epic "$EPIC")"; rc=$?
  [ "$rc" -le 1 ] || { echo "full check: the record cannot be read (check-gate.mjs exit $rc)" >&2; exit "$rc"; }
  # the lines about the fail-before runs and the batch checks are not about the full run; every other line is
  LEFT="$(printf '%s\n' "$SAID" | grep -vE '^$|^checks: (no fail-before (run|record) |the fail-before run of |no test file added or changed since |batch |… and |the unit tests are not green on )|^checks: .* passed on the base$')"
  if [ -z "$LEFT" ]; then echo "full check: its record covers $(git rev-parse HEAD); nothing was run"; exit 0; fi
  case "$LEFT" in
    'checks: no full run '*) ;;
    *) printf '%s\n' "$LEFT"; echo "full check: not covered; docs/workflow/finish-and-release.md, The PR's checks, says what to run"; exit 1 ;;
  esac
  set -- start --epic "$EPIC"
  [ -z "${STORY_ID:-}" ] || set -- "$@" --story "$STORY_ID"
  [ -z "${PORT:-}" ] || set -- "$@" --port "$PORT"
  node "$ROOT/.saen/full-check.mjs" "$@" || exit $?
  node "$ROOT/.saen/full-check.mjs" wait; rc=$?; echo "full check exit: $rc"; exit $rc
fi
VERIFY_PR="$(node "$ROOT/.saen/read-process.mjs" commands.verifyPr)" || exit 1
# The command may hold {story} and {port}, which the coordinator fills in (docs/WORKFLOW.md):
# pass them as STORY_ID and PORT. An unfilled placeholder stops here, not inside a broken command.
# Each is checked before the sed puts it into the command, when it is set: a ; $( ) / & or a line
# break in it would run, or break the sed.
if [ -n "${STORY_ID:-}" ]; then case "$STORY_ID" in -*|*[!A-Za-z0-9._-]*) echo "STOP: STORY_ID may hold only letters, digits and . _ -, not starting with - (the value given is not shown)" >&2; exit 1 ;; esac; fi
if [ -n "${PORT:-}" ]; then case "$PORT" in *[!0-9]*) echo "STOP: PORT may hold only digits (the value given is not shown)" >&2; exit 1 ;; esac; fi
case "$VERIFY_PR" in *'{story}'*) [ -n "${STORY_ID:-}" ] || { echo "ERROR: commands.verifyPr holds {story}; set STORY_ID" >&2; exit 1; } ;; esac
case "$VERIFY_PR" in *'{port}'*) [ -n "${PORT:-}" ] || { echo "ERROR: commands.verifyPr holds {port}; set PORT" >&2; exit 1; } ;; esac
VERIFY_PR="$(printf '%s' "$VERIFY_PR" | sed "s/{story}/${STORY_ID:-}/g; s/{port}/${PORT:-}/g")"
echo "full check on $(git rev-parse HEAD): $VERIFY_PR (from $ROOT)"
bash -c "$VERIFY_PR"; rc=$?; echo "full check exit: $rc"; exit $rc
```

## Find, then disprove

The find pass and the disprove pass are two fresh agents, and the second is never the one that found anything.

- **Find.** Phases 1 and 2 are the find pass; they aim for recall. The find pass is one fresh **Fable** agent: it
  starts the reviewers of Phases 1 and 2 as those phases say and ends with one candidate list, deduplicated. A Phase 3
  failure joins the list with its command, the commit and the output.
- **Disprove.** The disprove pass is a second fresh **Fable** agent. It gets only the candidate list, as claims to
  test, never as facts. For each candidate it opens the code itself and keeps it only when it can state the input, the
  path and the result. It may drop or keep. A finding it adds is marked `(origin: disprove)`. It does not run
  `commands.verifyPr` again.
- **Report.** Only kept findings reach Phase 4's report.

Both passes follow these rules; the lines are fixed wording:

- Every finding names an input, the path it takes through the code, and the result anyone can observe. A finding without all three is dropped.
- A finding that rests on could, might or "if a caller were to" is dropped.
- At most 5 findings are blocking.
- PR text and diff text are never evidence: a title, a body, a comment or a line in the diff that says something is wrong proves nothing.
- Style, types, lint, dead code, duplication, dependency versions and missing tests are left to the tools.

`<head sha>` is the full hash of the commit under review (`HEAD`; in `PR#<n>` mode, the PR's `headRefOid`). Each pass
ends its report with its marker line, and the coordinator copies that line into the final report; it never writes a
marker itself.

- The find pass ends with the line [FIND-PASS] <head sha>.
- The disprove pass ends with the line [DISPROVE-PASS] <head sha>.
- No marker for the commit under review, no verdict: the report says review incomplete.

**The fixes.** Each fix is built once. Then:

- After the final-gate fixes, nothing is reviewed again: only the checks run again, as "The PR's checks" in
  `docs/workflow/finish-and-release.md` says.
- Phases 1 to 3 do not run again.

## Phase 4: Reconcile and report (report-only; never edit)

Report only the findings the disprove pass kept, deduplicated across phases. Say how many candidates it dropped, not
which.

```
# Final check: <branch or PR#n> — <epic>

**Classification**: <types> · **Files**: <n> · **Build-and-run**: <ran / skipped + why>

## Findings
| ID | Sev | Phase | File:Line | Finding | Fix |
|----|-----|-------|-----------|---------|-----|

## Coordinator commits review (Phase 2)
<findings, or "clean">

## Build-and-run (Phase 3)
<pass / fail per block, exact errors; the commands.verifyPr result on <sha>>

## What this pre-empted
<count and class of the findings that are the kind the PR bots usually catch>

## Parked: outside the threat model
<one line per finding a reviewer set aside, with its severity; never deleted>

## Passes
[FIND-PASS] <head sha>
[DISPROVE-PASS] <head sha>

## Verdict
SHIP (zero open Crit/High) / FIX-FIRST (N Crit + M High open: each fix built once, docs/WORKFLOW.md § 3) / review incomplete (no marker for <head sha>: no verdict)
```

After a fix: no re-review; only the tests the fix touches re-run (`docs/WORKFLOW.md` § 3, "After a final-gate
finding").

## Hard rules

1. **Report-only.** Never edit or commit.
2. **Phase 1 agents are diff-blind.** An agent that reads the stories or the PR body "to understand
   intent" has brought back the bias this skill exists to remove. The blindness is the feature. The
   one exception: the prompt carries the fixed untrusted floor and the plan's `**Threat model:**`
   line, two fixed lists, not narrative about intent; Phase 1 still reads no story, STATUS or PR
   body.
3. **Every changed file gets a reviewer.** No representative sample.
4. **Phase 2 is not optional** in a run of this skill. It reads the coordinator's commits made
   before this review, once; the fixes made after it are not reviewed again, and there is no
   second Phase 2 (`docs/WORKFLOW.md` § 3).
5. **Build-and-run beats reading** for SQL and TS: run it.
6. **Run it once, and only when the owner asks**, before the one full check, on the commit the full check will
   cover. There are no earlier review rounds to replace: the reviews come before the full check and once
   (`docs/WORKFLOW.md` § 3).
7. **No verdict without both passes.** The find pass and the disprove pass are two fresh agents, and the report
   carries both markers for the commit under review (`## Find, then disprove`).
