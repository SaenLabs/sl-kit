# Constitution: the core invariants

> **The invariants that are never allowed to be wrong, in every repo.**
> **Read this file first at every implementation start.** Then load the story file and one or two relevant
> architecture docs. Do not load the planning conversation.
> Each item below: (a) the principle, (b) **why** (the risk it guards), (c) **when it fires**, (d) **verification**
> (the executable check or process step), (e) **banned bypasses**.
>
> This file is part of the process kit: it is identical in every repo and is not edited in a repo. An extra
> layer that a distributor adds may add its own `docs/process/CONSTITUTION-*.md`. A repo's own invariants live in the
> file that `.saen/process.json` names as `productConstitution`, when set; that file may add an invariant or be
> stricter, never restate or weaken one here.
>
> It changes only when an incident reveals a missing invariant or a decision commits a new principle, never for a
> feature, a bug fix or a refactor. A convention or a gotcha does not belong here.

## Stable IDs: how to check this file without diffing prose

Each invariant's stable ID is its heading, and again the line after it as `**ID**: \`CONST-<NAME>\``. Cite invariants
by ID, never by a section number: an ID survives renumbering, rewording and reordering. To check that the file still
carries the full set without comparing prose, grep for the IDs:

```bash
grep -c '^\*\*ID\*\*: `CONST-' docs/process/CONSTITUTION-CORE.md          # -> the number of invariants present
grep -o '`CONST-[A-Z-]*`' docs/process/CONSTITUTION-CORE.md | sort -u     # -> the exact set, for a diff
```

| ID | Invariant |
|---|---|
| `CONST-STORY-FIRST` | Story-first gate |
| `CONST-CITE-OR-SPOT-CHECK` | Cite-or-spot-check (including the bug-fix verification loop) |
| `CONST-PHASE-ISOLATION` | Phase isolation (`/clear`) |
| `CONST-QUALITY-GATES` | Quality gates are not bypassed |

Adding an invariant means adding a row here **and** a new section below. Retiring one means removing both.

---

## CONST-STORY-FIRST

**ID**: `CONST-STORY-FIRST`

**Principle**: No implementation file is touched until `docs/epics/<epic>/stories/STORY-XX.N-<name>.md` exists with
`## Goal`, `## Done When` and `## Files` sections filled in. The one exception, in a repo that turns on
`optIn.fixLane`, is a fix that meets every condition of the fix lane (`docs/WORKFLOW.md`, "The bug path"): its fix
note comes first, in place of the story.

**Why**: Stories are the contract. Without them there is no definition of done, no scope boundary, and no way for
review to check whether what was built matches what was specified. Drift traces back to implementation that started
before the story existed.

**When it fires**: Any time you are about to edit any implementation file inside an epic's scope. Also when you are
tempted to "just make this small fix" without writing a story first.

**Verification**:
- Self-check: before any code edit, confirm the `STORY-XX.N-*.md` file, or the fix note, exists on disk.
- Where the repo's hooks carry a story-file gate, it blocks commits that stage code files on an epic branch when no
  matching `STORY-*.md` exists.

**Banned bypasses**:
- "It's a tiny fix." Write the story first, unless every condition of the fix lane is met; then write its fix note
  first.
- "I'll write the story afterward." No. The story is the spec, not the receipt.
- Plan approval ≠ implementation approval. The approval unit is the **epic plan** (the stories plus
  `BATCHES.md`): once it is written, ask the owner (at most three asks, `docs/workflow/plan.md`, "Approvals") and
  **wait**. That approval covers every batch in the plan; after "Ready to implement?", stop and ask only for the urgent
  or critical cases of `docs/workflow/plan.md`, "The approval gate"; every other decision is a recorded ruling.

---

## CONST-CITE-OR-SPOT-CHECK

**ID**: `CONST-CITE-OR-SPOT-CHECK`

**Principle**: Any claim about a file path, line number, function name, schema or behaviour must either (a) be cited
from a read in the current session as `file:NNN`, or (b) be marked `⚠️ unverified` if it came from a subagent,
prior-session memory or inference.

**Why**: Subagent findings are reports, not first-hand observations. Passing them on as if first-hand wastes
implementation time chasing wrong line numbers and misdiagnosed root causes.

**When it fires**:
- After receiving any subagent report.
- When recalling something from memory or prior notes.
- When inferring a line number, function name or behaviour without a read in the current session.
- **Bug fixes**: they need full confidence in the root cause and the verification loop below.

**Verification**:
- Spot-check at least one high-decision-weight claim per agent report by reading the actual file before acting on
  the findings.
- Mark unverified claims explicitly: `⚠️ unverified — claim from subagent`.

**Bug-fix verification loop**: every bug-fix story's Done When, or a fix-lane fix note, includes all of:

| Step | What | Evidence form |
|---|---|---|
| (a) **Pre-fix reproduction** | Show the bug actually exists | Failing test and its output, or error log and steps |
| (b) **Root cause cited** | One sentence and the `file:NNN` where the wrong behaviour originates | read in the current session |
| (c) **Fix implemented** | Smallest possible change | Diff with the cited line range |
| (d) **Post-fix re-reproduction** | Run the exact same reproduction from (a) | Test now passes, error gone |
| (e) **Regression test added** | Captures this failure mode so it cannot silently return | Test path and name |
| (f) **Adjacent grep** | The same pattern often exists in two or more places | grep output: `N matches — M fixed` |

**The mistake to never make**: declaring a fix done after only step (c). "I changed the line, so the bug must be
gone" is a guess, not a verification.

**Banned bypasses**:
- "The agent said it, so it must be true."
- Quoting `file:NNN` from memory without a read in the current session.
- Marking a bug-fix story done without the (d) post-fix re-reproduction evidence.

---

## CONST-PHASE-ISOLATION

**ID**: `CONST-PHASE-ISOLATION`

**Principle**: Plan, Implement and Verify never share a context. Implementation starts in a fresh context with only
the constitution files, the story file and one or two relevant architecture docs loaded. The planning conversation is
never carried into implementation. Under the batch workflow (`docs/WORKFLOW.md`) this holds by construction: each
worker and reviewer is a subagent with a fresh context, and the coordinator never implements a story in its planning
context. Working alone, `/clear` between phases.

**Why**: When Plan and Implement share a context, decisions get argued again, the story file becomes "what we already
discussed" instead of the contract, and a large planning transcript degrades attention regardless of the size of the
context window.

**When it fires**:
- After story files are written and approved (the Plan to Implement transition).
- After implementation is complete, before verification (the Implement to Verify transition).

**Verification**:
- Process rule. Self-check at each phase boundary: "Is the planning conversation still in my context?" If yes,
  `/clear`.
- After `/clear`, the first reads are the constitution files, the story file, then one or two architecture docs.

**Banned bypasses**:
- "We already discussed that, let me just keep going." No: `/clear` and read the story again.
- Loading more than two architecture docs at implementation start (a sign the story's scope is too broad).

---

## CONST-QUALITY-GATES

**ID**: `CONST-QUALITY-GATES`

**Principle**: Pre-commit, commit-msg and pre-push hooks are not bypassed. CI gates are not bypassed. Test catalogues
are updated when test files are added or deleted. Secrets live only in the repo's secret manager: never hardcoded,
never committed. The checks that judge a change do not come from that change. A check that did not run has not
passed.

**Why**: Every gate that exists was added because something broke. `--no-verify` short-circuits the safety net.
Committed `.env` files leak secrets.

**When it fires**:
- Every commit (hooks active), every push (pre-push hooks), every PR (CI runs), every story completion (the test
  catalogue and any document-currency check the repo has).

**Verification**:
- The repo's git hooks and its CI workflow gates.
- `commands.verifyCommit` before a commit, a builder's one run of its own new or changed test files, one batch
  check per batch merge (never a full browser run), and before the PR the fail-before run, then the batch check on
  the final commit and the release entries (the full run is the release's; an epic under the 1.9.7 rules runs one
  full run on the final commit before the PR), as `docs/WORKFLOW.md`, "Check order", describes; the quality floor
  (`docs/process/RULES.md`, "The quality floor").
- The batch rule is stated in `docs/workflow/build.md`, "Batch gate".

**Banned bypasses**:
- `git commit --no-verify` / `git push --no-verify`, `HUSKY=0` or `SKIP_*` without the owner's explicit request. Fix
  the root cause.
- `git commit --amend` on pushed commits (it breaks open PRs).
- Adding an AI `Co-Authored-By:` trailer (`docs/process/RULES.md`, commit rule 1, says how to turn it off in Claude
  Code).
- Committing any `.env` file with real secrets.
- Editing a check, its settings, its config or its baseline in the change it judges, to make it pass.
- An agent merging into the default branch or pushing to it.

---

## How to use this file

1. **At every Done When item**: if a constitution item applies, its verification step is part of the evidence.
2. **At every PR**: walk the diff, the story's Done When and this file.
3. **At every post-mortem**: if a constitution item would have prevented it, propose adding or refining one (rare);
   else the fix is in code or in an architecture-doc convention.
