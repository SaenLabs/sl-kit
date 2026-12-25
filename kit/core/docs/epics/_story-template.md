# Story XX.N: [Title]

**Status**: Pending | In Progress | Done | Deferred
**Priority**: P0 | P1
**Epic**: XX — [epic name]
**Batch**: N (see the epic's `BATCHES.md`)
**Depends on**: none | STORY-XX.M (earlier batches only) | STORY-XX.M (follows the tip): a story of the same batch that shares no file with this one (`docs/WORKFLOW.md` § 1 rule 6)
**Model**: sonnet | opus | sonnet + opus review (<reason>) — see `docs/WORKFLOW.md`, "The model follows the risk"
**Screens**: none | /route, /other-route
**Risk**: none | risky — [when risky, why: a change to how saved user data is stored, migrated or deleted, money, auth/RLS, a migration, untrusted input, uploads, response headers, a command that writes or deletes files or runs scripts, a shared file]
**Live service**: none | <name>

> Copy this file to `docs/epics/XX-epic-name/stories/STORY-XX.N-<slug>.md` and fill it in
> **before** writing any implementation code (`CONST-STORY-FIRST`). Keep every heading below:
> the sections are read by tooling, not only by people.
>
> **Closing the story adds one more heading, and this template deliberately does not carry it.** The
> coordinator's READY check (`docs/WORKFLOW.md` § 2 step 4) appends a top-level `## Verification Report` heading
> with its three results, and commits it on the integration branch after the story's merge; `/sl-verify-story`,
> when the owner asks for it, appends `### Deeper check (/sl-verify-story)` under it. Where the repo has its
> own pre-push story check, it greps the pushed story file for exactly that heading: a push that
> raises this file's checked Done-When count without it is named in a warning and logged (a soft block; the push
> proceeds). Do **not** add the heading here or in a new story to pre-empt the warning. Its presence *is* the
> signal that verification ran, so an empty one shipped in advance satisfies the grep for every story in the
> repo, permanently, and the gate stops asking. Let the READY check write it.
>
> `**Live service**:` names the outside service this story calls for real (a voice, mail or payment provider, say) or
> `none`; a story that names one needs one real call recorded with
> `node .saen/broker.mjs run --record live-call --story XX.N -- <command>` before READY (`docs/workflow/build.md`).

When `.saen/process.json` sets `storyProductSections`, `/sl-epic-new` appends that file, unchanged, after the last section of this template.

## Goal

[One sentence. What does this accomplish?]

## Words for the owner to approve

Optional: the exact words this story puts in front of a user, for the owner to approve. Delete this section when there are none.

- "[the exact text]" ([where it appears])

## Screens and flow

When the story adds or changes anything a user sees, the owner approves this before any backend, API, data or
middle-layer code is written (`docs/WORKFLOW.md` § 1, "UI and flow first"). In an epic, the owner approves the
mockups as the second ask, after the plan answer: link them here. A mockup is, for example, a plain HTML file that
opens in a browser or a screenshot, kept under the epic's `_evidence/mockups/`. An existing design system is used as
it is. When the story changes nothing a user sees, write the line `No UI` in place of the list.

The approvals gate reads this section: a line that is exactly `No UI` and no list item means the story has no screens;
anything else means it has screens, and the epic needs a `UI approved` record (`docs/workflow/plan.md`, "Approvals").

- The approved mockup or storyboard: [a link or a file]
- Each screen and each state (empty, loading, error, success, no access): [screen: its states]
- The flow: [the flow between them, with the user's main paths]
- The UI/UX choices: [the main UI/UX choices and anything left open]

## Tasks

Required. One builder works the tasks in order, in one context. Each task is small (about 30 minutes) and names
its own files (a subset of `## Files`) and the Done When lines it meets:

- **T1** <title> (~<m> min). Files: `path/to/file.ts`. Meets: DW-1.

## Done When

Check a box only for a criterion you actually executed, and append the evidence beneath it as an
indented `- → …` line. **Never reword a requirement to match what was built.**

**Must pass (all stories):**

- [ ] `commands.verifyCommit` passes in the story's worktree (read the command with
      `node .saen/read-process.mjs commands.verifyCommit`)
- [ ] Each Done When item has a test, written and committed by the builder, who runs its own new or changed test
      files once (never the suite, never zero) and a compile check of the changed files; the new test files, the
      result of that run, the build start and end times and the output of `node .saen/affected-tests.mjs --base
      <integration branch>` are recorded beneath this item, for the runs at the end (`docs/WORKFLOW.md`,
      "Check order"). The run is made as
      `node .saen/broker.mjs run --record own-tests --story XX.N -- <command>`, naming each test file: READY needs
      its `own-tests` record (`docs/workflow/build.md`, worker rules)
- [ ] No new console errors on any page this story touches
- [ ] **Final gate:** This story's new tests fail on the base commit in the fail-before run; the full run passes at
      release, not on the epic's final commit (`docs/WORKFLOW.md` § 3 and § 4; the coordinator runs the fail-before,
      ticks this box at the final gate, and the PR report records the result; `story-ready.mjs --story` skips it at
      READY)
- [ ] **Test catalogue updated**: if this story created or deleted a test file, record it in
      whatever test catalogue this repo declares. If it declares none, say so here rather than
      inventing one.

**Story-specific** (prefix each with a stable ID, `DW-1`, `DW-2`, …, so later sections can
reference them; each names its evidence: `(test: <path>)`, `(screenshot: <path>)`, `(log line: <text>)`,
`(live row R<n>)` or `(manual: <text>)`):

- [ ] **DW-1** [a criterion that is verifiable with ONE command; see `docs/epics/EPIC-BLUEPRINT.md`
      § "Done When — phrasing guidance"] (test: `path/to/test.ts`)
- [ ] **DW-2** …

## Acceptance tests

Where `optIn.frozenTests` is on: the test writer's frozen tests, recorded by the coordinator before the build
(`docs/WORKFLOW.md` § 2, "Frozen acceptance tests"). The builder never changes them. Where it is off, write the line
`Not used`.

| Test file | SHA-256 | Covers |
|---|---|---|
| `path/to/acceptance.test.ts` | `sha256-<64 lower-case hex digits>` | DW-1, DW-2 |

A story-specific Done When item that no test can cover gets a line under the table:
`- DW-N: no test, because <reason>`.

## Platform concerns touched

No extra layer (one a distributor adds to this kit): write `none` and stop reading.

**Required section. Omitting it is not the same as `none`**: a story with no answer here made no
promote-or-justify decision, which is the decision this section exists to force.

Answer with exactly one of:

- `none`: this story implements nothing the platform already owns; or
- one line per concern, taken from the registry, each carrying a **disposition**:

```
- <concern-id> — keep-local: <reason this belongs in the product and not upstream>
- <concern-id> — promote → <the shared package that owns it>
```

A named concern with no disposition is not an answer. The valid concern IDs are the ones in
`platform-concerns.json` (in `.saen/`), which a repo that has the registry reads with:

```bash
node .saen/read-concerns.mjs --ids          # every concern id, one per line
node .saen/read-concerns.mjs rbac           # one concern, in full
node .saen/read-concerns.mjs rbac owner     # the owning package
```

The registry as shipped declares these ids. The command above is the source of truth; this list
is here so the choice is visible while writing:

<!-- platform-concerns:ids -->
- `auth`
- `session`
- `rbac`
- `org-scoping`
- `billing-pricing`
- `credit-case-ledger`
- `service-auth-hmac`
- `domain-data-ssot`
<!-- /platform-concerns:ids -->

Classification is **advisory and high-recall**: a match means "stop and decide whether this
belongs upstream", not "this is a violation". A false positive costs one sentence of
justification; a false negative ships a duplicated platform concern into the product.

**`**Answer:**` is the machine-read marker.** Everything above it is the menu you are choosing
from; everything below it, up to the next `##` heading, is your answer. A repo's own pre-push
story check, where it has one, reads exactly that and names the story when the answer is missing, empty, free text, or a concern
with no disposition, and **this one BLOCKS the push** (exit 1). It is the gate's structural,
spec-time class: a document-shape parse against a closed id set, so there is nothing for it to
guess wrong about, and fixing it is one line here. The gate accepts only the single word `none`
after the marker, so a reason never goes below it.

Two things bound it, both deliberate:

- It reads **only story files a push ADDS.** The decision belongs to the moment the story is
  written, so editing an existing story (a typo, a ticked Done-When box, appending the
  verification report) never triggers it. That is also what lets a repo full of older
  stories adopt the registry without every later edit turning red.
- It is **inert** in a product that ships no `platform-concerns.json` (in `.saen/`), because a product with
  no platform relationship should not be asked a question about one, and it is deferred whole at
  the `prototype` tier.

The gate's *other* class ("you ticked Done-When boxes and there is no verification report")
infers intent from a diff, so that one stays a warning and the push proceeds.

In a repo without `platform-concerns.json` (in `.saen/`), write one line of reason above `**Answer:**` and answer `none`.

**Answer:**

none

## Break-it list

Required when `**Risk**:` says risky, or a `## Files` path matches `riskyPaths` (then a `none` Risk line is refused):
at least 3 attack cases, written at plan time, each proven with a test or a recorded command and naming the design
attack's finding ids against the story (`docs/WORKFLOW.md`, "The model follows the risk"). Cases git or the platform
cannot produce are listed as accepted, with the reason. When the story is not risky, write `none — not risky`.

- [ ] **B-1** [an input, a file or a state that tries to break the design, and what must happen] (finding ids)

## Files

- Create: `path/to/new.ts`
- Modify: `path/to/existing.ts`

List every path the work changes, including the shared test helpers and fixtures its tests use, and the command
line's entry file when a flag or a help line changes. Generated files the coordinator regenerates at each merge
(`docs/WORKFLOW.md` § 2 step 4) are not listed.

The list is a boundary. If the implementation genuinely needs a file that is not listed, stop and
say so; do not widen it silently mid-implementation. Companion files (`docs/workflow/build.md`, worker rules) may
change without stopping; the worker reports each one.

An item that starts `Sync` lists the kit paths a sync changed; an item that starts `Changed test` names a test file and
quotes the `old:` and `new:` lines (`docs/workflow/build.md`, worker rules).

An item that starts `Merger:` lists the rows the merger writes (`kit.json`, a size record).

## Test Evidence

Required when this story is a **bug fix** (title or Goal contains fix / bug / regression /
hotfix), when it touches money, auth, permissions or another security-critical path, or when it
adds a new exported function, API route or table carrying business rules.

**Test files created or modified:**

- `path/to/file.test.ts` — new | modified (what it now covers)

**Regression test** (bug fixes only: the Bug Fix Loop step 5 in `docs/process/RULES.md`,
`CONST-CITE-OR-SPOT-CHECK`):

- Test name: `…`
- Fails on the original code: yes / no (paste the run)
- Passes on the fix: yes / no (paste the run)

Otherwise write `N/A — <reason>` using one of: doc-only · tooling/CI/infra · scaffolding-only ·
other (explain in one sentence). An empty `N/A` is not a reason.

## [USER] steps

Anything only a human can do. Mirror each one into the epic's `STATUS.md` as
`- [ ] [USER] …`; that file is what gets tallied at epic close.

- None.

## Issues

| Issue | Status | Fix |
|-------|--------|-----|
| … | Open / Fixed / Blocked | … |

## What Didn't Work

<!-- Failed approaches, so the next session does not retry them. -->
