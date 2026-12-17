<!-- workflow:index -->
# Workflow: build

Part of `docs/WORKFLOW.md`, which every session reads first; read this file when a batch starts.
The headings and step numbers are the ones `docs/WORKFLOW.md` cites.
<!-- /workflow:index -->

## 2. Run a batch

```
main ──► integration branch (the integrationBranch value, filled in)
            ├─► story/XX.1-slug  (worktree <worktreeRoot>/XX.1)   ┐
            ├─► story/XX.2-slug  (worktree <worktreeRoot>/XX.2)   ├ one batch, in parallel
            └─► story/XX.3-slug  (worktree <worktreeRoot>/XX.3)   ┘
            ◄── READY check, merge --no-ff each story, then one batch check
        final gate (once: fail-before run, full run, walk, reviews) ──► retro ──► one PR
```

Stories in a batch run in parallel, each on its own worktree and branch. Builds overlap, merges wait: the next batch
builds while the last is checked, merges on green. Two groups of stories that could run at the same time are one batch,
not two parallel batches. The coordinator runs at most `workers.max` builders at once (4 when it is not set). It decides
again before each wave and each new builder: `node .saen/workers.mjs may-start --running <n>` asks the broker whether
one more builder's minimum fits now and prints why when it does not, leaving out the coordinator's own runs named with
`--own <id>`, and the coordinator also asks the other leads it knows of. Holds still count: every full check, every held
turn, every run of `commands.verifyPr` by the local gate and every `workers.mjs hold` takes its share off what the
broker can grant. When it says no, the next builder starts when a running one ends; builders already running are not
stopped.

Every heavy run (a test suite, a build, a browser run) starts through the broker:
`node .saen/broker.mjs run --class <class> --what <label> -- <command>`. The full check takes its own `final` lease:
start it with `node .saen/full-check.mjs start`, never through `broker.mjs run`. The classes, first served first, are
`release`, `final` (the PR or final-gate run), `builder` (when no class is given) and `nightly`. A run that cannot get
its minimum waits in line, by class and then by arrival, and starts the moment enough is free: nobody polls the load,
sleeps or asks again, and a run in line holds nobody back (step 8). The run sizes its workers from its grant: `{cpus}`
in its arguments is replaced by it (`pytest -n {cpus}`, `vitest --maxWorkers={cpus}`), and its environment holds
`SAEN_CPUS` and `SAEN_MEM_GB`. On Linux with user systemd, a lower class gives CPU and memory back while it runs when a
higher class waits, never below its own minimum, and is never stopped. `node .saen/broker.mjs status` shows what runs,
what waits and what is free; a give-back is printed by the run that waited. `SAEN_BROKER=off` runs the command directly.

A shared thing a run needs alone (a shared test stack, a port range, one test database) is named with
`--needs <name>[,<name>]` on `node .saen/broker.mjs run`: one run holds a name at a time, the next in line, by class
and then arrival, starts when it is free, and a run that does not name it never waits for it. A name is
`[a-z0-9-]{1,32}`, a run names at most 8, and a name replaces a lock folder or a sleep loop.

The final-gate and release browser runs start with `--quiet docker`, which keeps Docker still while they run: several
quiet runs overlap, a run marked `--changes docker` and the kit's own container steps (the story database hooks and
container cleanup) wait until the last one ends, and a new quiet run waits while a `--changes docker` run goes.
A run that waits says why: `node .saen/broker.mjs status [<lease>]` shows each lease's class, what it runs, its repo and
age, its progress line and its expected end, and each wait's age and reason. A run stopped with Ctrl-Z that still waits
holds the line: `status` shows its id, and `node .saen/broker.mjs release <id>` frees it.

Rule 6: a lease that gains no CPU time and shows no change in its progress file or output for `broker.idle.reportMin`
minutes is reported, and at `broker.idle.stopMin` minutes a `builder` or `nightly` run is stopped; a `final` or
`release` run is only reported. A stopped run's `broker.mjs run` prints `broker: stopped '<what>' after <m> min idle
(rule 6); do not retry, report it` and exits 75.

A repo may list its heavy commands in `broker.commands`; the command guard then refuses one that runs outside the
broker, with exit 2 and `command-guard: run it through the broker: node .saen/broker.mjs run <flags> -- <command>`. A
repo's browser setup and `commands.stackUp` call `node .saen/require-lease.mjs [--needs <name>[,<name>]]`, which refuses
a run that holds no lease with the same words after `require-lease:`.

Where a repo sets `commands.stackUp`, a run that names `--needs stack` takes a stack from a pool: the broker starts one
with `commands.stackUp` when none is free and there is room, resets it with `commands.stackReset` when the run ends, and
stops one that has sat idle for `broker.stacks.idleStopMin` minutes with `commands.stackDown`.

Builders commit on their story branch and never push it. The lead merges each story locally into the epic branch; only
the epic branch is pushed, once, when the PR opens. The agent lock refuses an agent's push of a story branch. In `pair`
mode (`docs/workflow/sessions.md`) the worker session runs every step of this file and starts its agents; the lead
starts none and runs no heavy check.

### Prepare (step 1)

Before the first worktree of an epic, its `## Approvals` records hold the answers the epic needs: the plan, the mockups
when a story has screens, and "Ready to implement?" (`docs/workflow/plan.md`, "Approvals"). Where the repo takes the
`guard` layer, a story worktree or branch is refused until they do.
For each story in the batch, branch from the current integration tip and add a worktree under `worktreeRoot`:
`git worktree add <worktreeRoot>/XX.N -b story/XX.N-slug <integration branch>`. Give each worker its own dev port, the
`{port}` the coordinator fills in, so local checks never collide. When `commands.worktreeSetup` is set, run it inside
the worktree with `{story}` and `{port}` filled in; it prepares the worktree the way this repo needs.

Before the builders start, and before a browser run, the lead runs `node .saen/stack-doctor.mjs [--stack <n>]`: it runs
the repo's own `commands.stackDoctor` hook (the checks are the repo's) and prints `stack-doctor: ok` or `stack-doctor:
commands.stackDoctor failed (exit <c>)` with the last lines of its output. Examples: `docs/workflow/recipes/`. The brief
says which stack a builder uses: after a migration story merges, the lead applies the pending migrations to the shared
stack, or builders use the epic's own stack.

### Frozen acceptance tests (before step 2)

Where `optIn.frozenTests` is on: before a story's builder starts, a separate **Sonnet** agent, the test writer, writes
the story's acceptance tests from its Done When. It works in the story's worktree, reads only the story and the code
as it is, and commits the tests on the story branch. Each test fails on the code as it is. The coordinator records
each test file, its SHA-256 and the Done When items it covers in the story's `## Acceptance tests`, and merges the
tests and the story into the integration branch before the build, so the check reads the frozen table from the base.
Then the coordinator checks the coverage itself: every story-specific Done When item has a test that fails without
it, or a line that says why no test can cover it. A gap goes back to the test writer once. Only then does the builder
start. The builder never changes a frozen test. A builder that finds one wrong stops and reports it; the test writer
fixes it, the coordinator records the new SHA-256; a change that removes or weakens a Done When item goes to the owner,
and one that clarifies it or makes it stricter is the coordinator's recorded ruling.

### Start the workers (step 2)

Start the workers in parallel, one per story, in a single message, each on its story's `Model:`. Each brief contains:
the worktree path, the story path, the constitution files, the port, and the worker rules below. It carries no
load or CPU numbers: the broker sizes each run.

In the same turn it starts a background agent or a long run, the lead arms `node .saen/watch-agent.mjs <output-file>
<done-file> [--stale 15m]`. It prints one line and ends: `STALE <file> <m> min` when the output file has been silent
that long, `DONE <file>` when the done file exists, or `INCIDENT <id>` when the repo opens an incident for the lead or
the owner; the lead wakes on those and on nothing else. Each brief carries a wall-clock budget: past N minutes the agent
writes what it has and stops. Each brief says that the commit-msg hook rejects AI trailers, whatever a global reminder
says. Agents use own scratch folders.

Every agent prompt carries one line `Stage: <stage>` (the words are in `docs/reference.md`, "Usage and the token hook");
the token hook logs it with the agent's real totals, and `node .saen/usage.mjs <epic folder>` prints them by stage.

Start an agent of the kit's type for its stage: `sl-builder` builds, `sl-reviewer` reviews, `sl-walker` walks and
`sl-merger` merges; each pins its model and tools. `sl-reviewer` and `sl-walker` keep Bash to run checks, so their tool
list stops the edit tools and not a shell write; the release report's model check and the READY check of the diff
against `## Files` are the backstop. `node .saen/model-check.mjs --epic <folder>` checks each token line's model against
the stage table and the story's `**Model**:` line, and exits 1 for Fable outside the design attack, the security
review and the final review, and for a missing or unreadable token log.

### Worker rules (step 3)

- Read `docs/process/CONSTITUTION-CORE.md`, the repo's other constitution files (any other
  `docs/process/CONSTITUTION-*.md`, such as one an extra layer adds, and the file `productConstitution` names, when
  set), the story, and at most two architecture docs. Nothing else from the plan.
- Touch only the story's `## Files`, the story file itself and companion files. If the work needs a source file that
  is not listed, stop and report it; never widen the list alone.
- **A companion file may change without stopping.** It is a file that always comes along with a change:
  `tests/fixtures/**`, `**/__snapshots__/**`, `**/size-budget.json`, `**/*.lock.json`, `**/kit-hashes.json`,
  `package-lock.json`, `pnpm-lock.yaml`, an added `files` entry in `kit/kit.json`, and the patterns of the repo's
  `story.companions` setting. Report each one you changed, with the reason. After you commit,
  `node .saen/story-scope.mjs --story <story file> --base <integration branch>` prints each as `companion:` and any
  other file outside the list as `outside:`.
- **A builder's runs are bounded.** An explicit `--class builder` run is refused (exit 2) when a test run (a test runner
  or a test, check or e2e script) names none of the story's own test files (changed ones and their readers), or names a
  test or check file or list holding another. Builds, servers, stacks pass. `--why "<text>"` (an owner ruling) lets one
  through, logged; `--for <minutes>` (1 to 240, 30 when missing) sets the lease's end. A run that is exactly
  `commands.unitAll` or `commands.unitShared` where the branch began passes, logged; never a browser or e2e one.
- **Stop your own server with `node .saen/stop-server.mjs <port>`:** only your listener there, in your work tree.
  It refuses a Claude program, an ancestor of one and a standing service, and reads the process again before the
  signal. An alert is not permission to stop a process: a watchman `stray-server` item says "look at it", and names
  the stop command only when the run ledger shows a kit run started that process. Stop only what
  you started; tell the lead about the rest.
- **An owner edits a judge file** only while no agent is at work in that folder, or with the commit in the same
  command: the judge-file watch puts back a change made during an agent's call.
- Write the tests and run your own new or changed test and check files once, through the broker: never the whole
  suite, and never zero runs. Every Done When item has a test the worker writes and commits; the fail-before run
  and the full run come once, at the end (`docs/WORKFLOW.md`, "Check order"). Also run a seconds-long compile check of
  only the files you changed (`node --check`, `tsc --noEmit`).
- A story that changes a shared risky file (the command guard, the approvals scripts, the broker, `full-check.mjs`,
  the lock and sync scripts, the schema, a migration, the router, the store, the app shell) runs its own tests once,
  through the broker, before it is merged (`docs/workflow/finish-and-release.md`, "What still guards quality", item
  8). Every other story runs its own new or changed test files once, and the compile check.
- Record under the Done When item for the story's own tests the new test files and the output of
  `node .saen/affected-tests.mjs --base <integration branch>` (the tests of every file that imports, runs or copies a
  file you changed), so the end run knows what to run. Record there too your build start and end times (UTC, from
  `date -u`) and the result of your one run of your own test files.
- **Your one run is a record.** Commit your code and tests, keep the work tree clean, then run your own test files as
  `node .saen/broker.mjs run --record own-tests --story XX.N --class builder --what <label> -- <command>`, naming each
  test file you added or changed. `node .saen/story-ready.mjs` refuses READY without that `own-tests` record, passing,
  clean and covering your last commit (`checks.ready`); only the story's evidence may change after it.
- **Last, record all unit tests** (`unitsBeforeReady`), fixes too.
- A story whose header has `**Live service**: <name>` (not `none`) makes one real call to it through `node
  .saen/broker.mjs run --record live-call --story XX.N -- <command>` before READY; `story-ready.mjs` refuses it without
  that record (`checks.ready`).
- **Never change a check to pass it.** A builder never changes a contract value, a fixed name, a check's input, a test's
  expected value or a Done When line to make a check pass: it stops and reports, and the lead rules.
- Start each heavy run (a build, a browser run) as
  `node .saen/broker.mjs run --class builder --what <label> -- <command>`, and give its workers `{cpus}`
  (`pytest -n {cpus}`). It waits for its grant by itself: never check the load, sleep or ask again.
- Checks run in parallel. A lock or a turn is only for a shared service a check writes to, such as one local test
  database; the others run side by side, each on its own port. A builder never runs another story's checks.
- The full chain uses the machine: it runs in shards sized to its grant (`SAEN_CPUS`), and a single-worker setting
  carries a written reason beside it. When `commands.verifyPr` takes over 30 minutes, the next epic plans a story to
  make it faster (`sl-fast-checks`) before the local gate is turned on.
- Never add to `.saen/known-failures.json` (owner or coordinator only, § 3). Name a base failure's commit.
- **Never edit a script while a run of it is going:** bash reads a script as it runs, so an edit can break the run. Copy
  the script and edit the copy.
- **A shared test database is named:** a command that needs it alone starts with `--needs <name>` (§ 2). `node
  .saen/turn.mjs run <name> -- <command>` stays for repos that already use it: first come first served, with a gap
  between holds, until each shard and builder has its own database (`sl-fast-checks`). Where `commands.storyDbUp` is
  set, each story gets its own: `node .saen/run-ledger.mjs db-up --story XX.N` creates it once, and `node
  .saen/run-ledger.mjs finish --story XX.N` runs `commands.storyDbDown`, so that story needs no name or turn for it.
- **A shared thing is named, not locked:** a command that needs a shared test stack, a port range or one test database
  alone starts with `--needs <name>` (§ 2), and a command that starts or stops containers starts with
  `--changes docker`, so it waits while a final-gate or release browser run keeps Docker still. The kit's own story
  database hooks and container cleanup already wait.
- Before reporting, open every page you touched in a browser on your port: it renders and has no console errors.
- A story that touches a page other stories share lists every test that opens that page, for the end run.
- Tests are durable specs beside the code or in the repo's test folders, never one-off check scripts. A test never
  accepts a "page not built yet" 404 as a pass: it checks the redirect or status at the HTTP level instead.
- Fill in the story's Done When evidence. Never reword a requirement.
- Commit on your story branch with hooks on. Never `--no-verify`, `HUSKY=0` or `SKIP_*`.
- A builder's or fixer's commit carries no AI trailer (`Co-Authored-By:` or a session link):
  `docs/process/RULES.md`, commit rule 1.
- Do not push and do not open a PR.
- Where `optIn.runLedger` is on: Before it reports, the worker runs `node .saen/run-ledger.mjs finish --story XX.N`.
  The story is not READY without its `0 left running` line, or when that line says `(state folder overridden)`. Two
  exceptions: the list operational rule 8 asks for, on a system the script does not support; and something `finish`
  counts as left running that the owner has decided to leave, with the owner's words recorded beside the `finish`
  output. A `skipped: shared with <story>` line is READY only while that story is still being built in this epic;
  otherwise the coordinator runs `finish` for that story too.
- When you end a turn to wait for a run, leave one line: `Waiting: <lease> for <Done When n>, <progress>, ends ~HH:MM
  UTC; then <next>`, with the end time from `node .saen/broker.mjs status <lease>`.
- Exit 75 from `broker.mjs run` means rule 6 stopped the run for being idle: report it and do not retry.
- The scope check reads two kinds of `## Files` item. An item starting `Sync` lists the kit paths a sync changed, which
  must match `.saen/process-kit.lock.json`. An item starting `Changed test` names a test file and quotes its `old:` and
  `new:` lines: those are then the only lines of it that may change. A file added to split a listed file that got too
  long is a companion when its text moved out of that file, which shrank by at least what moved (at most 10 lines of its
  own). A `Changed test` item with no quoted lines is a listed path.
- Browser tests wait for a navigation with `toHaveURL`, never with a one-time `page.url()` read after a client-side
  navigation.
- Report: the commits, each Done When with its evidence, what you could not verify, and last the builder's return block
  (`STATUS`, `COMMIT`, `FILES`, `CHECKS`, `OPEN`; `sl-builder`).

### Merge (step 4)

**The merger's one command** (`sl-merger`; the lead runs none by hand): `node .saen/merge-story.mjs` runs
`builder-return.mjs check` (so nobody reads a log), the unit record check, `screen-collision.mjs none`,
`rule-units.mjs units`, `rule-units.mjs no-save`, the merge, `merge-check.mjs readers` and `clear`. A story marked
`**Model**: sonnet + opus review (<reason>)` (risky) also gets one **Opus** agent that reads the story and its diff
only, before READY; Sonnet fixes each finding once; nothing is re-reviewed.

**The READY check comes first**, before each merge, by the coordinator without an agent:

1. every ticked Done When item has its evidence, each new test named and committed with the result of the builder's one
   run, the builder's build start and end times, and the output of `node .saen/affected-tests.mjs --base <integration
   branch>`; the coordinator asks for no run (the fail-before and full runs come at the end);
2. `node .saen/story-scope.mjs --story <story file> --base <integration branch>`, run in the story's worktree, prints
   `listed: <path>`, `companion: <path> (<why>)` or `outside: <path>` for each changed path and exits 0 when nothing is
   outside the story's `## Files`; exit 1 means a file outside the list (the story file itself and generated files
   excepted), and the coordinator rules on each: the story goes back to the worker, or the ruling is recorded in the
   story; exit 2 means the check could not run;
3. the coordinator reads the one key test behind the story's riskiest item and checks it asserts what the item says.

Run `node .saen/story-ready.mjs --story <story file>` before those three checks: it prints `story-ready: unticked:
<ID>`, `story-ready: no evidence: <ID>` or `story-ready: missing: <path> (<ID>)` for each finding, or `story-ready:
ready (<n> items)`, and a story with a finding is not READY. An item marked `**Final gate:**` is skipped at READY and
ticked at the final gate. A lead that commits in a builder's worktree names the file, `git commit -- <file>`, so what
the builder staged is not swept in. At READY, also run `node .saen/token-collect.mjs --epic <epic folder>`.

Where `checks.ready` is on (the default with the `guard` layer; `docs/workflow/settings.md`), run it as `node
.saen/story-ready.mjs --story <story file> --base <integration branch>`. It then also refuses a story with no passing,
clean `own-tests` record that covers its tip and holds each new or changed test file, a named live service with no
`live-call` record, or a Done When requirement whose text differs from its copy on the integration branch
(`docs/reference.md`, "Check records and the gates", lists its lines).

Where `optIn.frozenTests` is on, the READY check also runs
`node .saen/frozen-tests.mjs check <story file> --base <integration branch>` for the story. It counts from the merge
base of the integration branch and the story branch, so the other stories' tests merged since do not count. It fails
when a frozen test's SHA-256 is not the one the story records, and on a new skip, only or todo marker in any test file.
The check stays strict: the coordinator rules on each such case at the READY check and records the ruling in the story.

Not READY: the story goes back to the same worker, with the gap named. READY: the coordinator appends a top-level `##
Verification Report` to the story: the date, "READY check by the coordinator", the three results and the key test's
path. A repo's pre-push story check greps that heading only. The coordinator commits it on the integration branch after
the story's merge, never on the story branch. `/sl-verify-story` is optional; it appends `### Deeper check
(/sl-verify-story)`, never a second `## Verification Report`. With the token hook set up, READY needs the story's token
line (by hand: a note), else `story-ready: token line not checked: ...`. A check run refuses mid-merge or on an unclean
tree (`<script>: refused: <why>`); an unlisted skip (`skips-allowed.json`) fails.

Each READY story is merged into the integration branch with `git merge --no-ff`, in story order. The merge keeps git's
default message, which names the story branch (`Merge branch 'story/XX.N-slug' into …`), or uses a message that names
`STORY-XX.N`: the final review finds each story's changes through it. A story merged a second time (a fix) is merged the
same way. Any file the repo's product rules say is generated (a test catalogue, for example; where the repo keeps them,
its synced copies of the process kit with their locks and any record of the kit's hashes) is then regenerated and
committed by the coordinator, at each merge. No story lists a generated file in its `## Files`, so two stories in one
batch never share one. A conflict
that is mechanical is resolved at the merge. Anything else goes back to the worker with the conflict attached.

A story that follows the tip (§ 1 rule 6) is merged after the story it follows, once it has
re-vendored from the tip that merge made.

The agent lock refuses moving an integration branch to another commit
(`git branch -f`, `git update-ref`, `git checkout -B`, `git switch -C`, or a fetch or push into it), the coordinator's
own commands too. A history rewrite of an integration branch goes onto a new branch name, or the owner runs it.

### Batch gate (step 5)

Each batch merge gets one batch check, run by the coordinator or the merger, never by builders. It has four parts:

1. Each story is READY (step 4).
2. **The batch rule** (stated here only; every other file points here). Screens run on `batchWorkers` shards (a
   top-level key; 6 when not set), and a `planned time` line prints first. On the merged tip, with a clean tree and the
   generated files regenerated and committed, run `node .saen/batch-check.mjs --epic <epic folder>`. All unit tests
   (`commands.unitAll`, and `commands.unitShared` for those that need the shared stack) and the browser tests of the
   changed screens (`commands.checksForChange`, then `commands.runChecks`) run side by side, with one record for each
   part. The target is about 10 minutes (`batchCheck.targetMinutes`: printed, never a limit; no test is dropped). What
   the repo's commands must do: `docs/reference.md`, "The batch check and the full run".
   - Green: every part is green on that commit. The next batch merges only on green. Its last line names the gaps.
   - Red: fix everything together, then run the same complete check again, never one part alone. Fix stories (file new
     since the red commit, with `**Fixes batch check**: <first 12 of that>`; one per group of failures sharing no file)
     are built side by side, on `story/` or `fix/<name>` branches (`merge-story.mjs --branch`), merged first.
   - Never the full browser run at a batch, and none in the middle of an epic. A change to something every screen uses,
     or one the map cannot place, runs the named screens and `commands.keyChecks`; the rest is written as OWED, and
     the PR's one full run must cover it.
   A failure goes back to the story's worker. A timing failure is compared with the last release before it is called
   load: the same command at the previous release tag, three runs, their median beside the failure; "flaky" without
   that comparison is not accepted (`docs/workflow/finish-and-release.md`, "What still guards quality", item 7).
3. Never the full suite at a batch merge. No reviewer, no security review, no walk and no verification agent run at a
   batch merge (`docs/WORKFLOW.md`, "Check order"). The next batch merges once parts 1 and 2 pass. Without
   `commands.unitAll`: the 1.8.4 light check (`broker.mjs run --record light-check --epic <epic folder>`).
4. The coordinator runs `node .saen/token-collect.mjs --epic <epic folder>`, explains each failure that `node
   .saen/failure-log.mjs list --epic <epic folder> --open` lists, writes the journal and `STATUS.md`, and checks that
   each document describing code the batch changed was updated. The batch report names each story built on a red
   tip and each one reworked after the fix.

Where `checks.batch` is on, a story branch or worktree is never refused for a batch check that runs or is red; the
merge waits instead. `merge-story.mjs` refuses a story's merge, with one line naming the batch to finish, while a code
commit of the integration branch that no green batch check covers is not a merge of a story with this story's
`**Batch**` label (read from the integration branch) or of a fix story (with no `commands.unitAll`: a passing
`light-check` record). A story cut before the newest green commit has that commit (or the tip) merged in once, in its
worktree, by its builder or the merger (a conflict goes back to a builder), then its unit and own-tests records made
on the new tip; nothing is carried over, and later merges of its batch need no new merge-in.

Where `optIn.localGate` is on, a push of a branch that fits `localGate.lightBranches` is a light push: it runs
`commands.verifyCommit`, then `commands.lint`, then `commands.typecheck`, on the work tree, each when it is set and not
the same text as a command that already ran, and the first that fails stops the push, so a lint or type error does not
wait for the full check. `/sl-epic-review` `plan` and `batch` run only at the owner's explicit request, on **Opus**
(**Fable** where sign-in, user data or money is in scope), and Phase B is not re-run after fixes.

### Clean up (step 6)

Remove the batch's worktrees and story branches. A next-batch story built before the check went green takes the green
commit in before its merge (step 5), so it merges onto checked work. A fix found later (at a later batch gate or at
the final gate) recreates the story branch from the current integration tip,
`git worktree add <worktreeRoot>/XX.N -b story/XX.N-slug <integration branch>`, and is merged as step 4 says. The lead
fills free lanes and acts on finished background runs in the same turn.

Where `optIn.runLedger` is on: The batch notes in `STATUS.md` and the PR report include the output of `node
.saen/run-ledger.mjs report`.

### One machine, several sessions (step 7)

Stop processes by your own PID or port, never by name. Before a check that uses a shared local service (a local
database, for example), tell the other sessions. The gate branch (the branch a gate's checks run on: the integration
branch, or a local branch the coordinator cuts from it for one gate run) is always a named local branch, so another
session can take it over. A heavy run that goes through none of `full-check.mjs`, `turn.mjs` and the local gate (a
suite, a build or a stress run started by hand) is started as
`node .saen/broker.mjs run --class <class> --what <label> -- <command>`, so other sessions see it and it waits its turn.

### While a check runs (step 8)

A full check (`commands.verifyPr`, `full-check.mjs`, the local gate's `verify`, or CI on a pushed branch) never holds
the coordinator. Before it starts one, it writes in the handoff's "Running now" list what waits on the result: only the
steps that need the check to pass, such as the push, the PR, the release, or the merge of the fix the run checks. Then
it starts every step that does not need the result: the next batch, the reviews and the walk of the same commit, the
retro, the release notes, the adoption work in another repo. When the run fails, the fix goes to the story that
caused it, and only what the fix changes is redone: the final-gate fixes re-run only the tests they touch, with no
re-review (§ 3), and a later story merges the fix when it touches the same files. Nothing else is redone.

The watchman is one script for the whole computer, `node .saen/watchman.mjs`. It is off until a repo sets
`watchman.enabled` and runs the adoption step `node .saen/watchman.mjs install`, which sets up one user timer. It spends
no tokens while all is well: it checks leases, waits, stacks, memory, disk and silent agents, and fixes only what
`watchman.fix` allows (`kit-owned` by default, `off` only reports, `all` fixes every safe row). At the start of a turn
the session guard prints `watchman: <n> open; newest <id>: rule <rule>, <level>, open <m> min; see node
.saen/watchman.mjs status`. The lead takes an incident up and acknowledges it with `node .saen/watchman.mjs ack <id>`;
an incident open 30 minutes and not acknowledged goes to the owner. `node .saen/watchman.mjs hooks --print` prints the
hook entries a repo's `.claude/settings.json` needs. It also reports a main session with work in flight and no change
for `watchman.sessionIdleMinutes` minutes (20 when missing): rule `session-idle`, level `owner`.
