<!-- workflow:index -->
# Workflow: finish and release

Part of `docs/WORKFLOW.md`, which every session reads first; read this file when the final gate starts.
The headings and step numbers are the ones `docs/WORKFLOW.md` cites.
<!-- /workflow:index -->

## 3. Finish an epic

In `pair` mode (`docs/workflow/sessions.md`) the worker runs these steps, from the final gate to the PR and the report,
and the lead tells the owner. The worker stays open until the release check has passed (§ 4), then releases its role
(`node .saen/sessions.mjs release worker`) and is closed; the next epic gets a new worker session.

### Final gate

The final gate runs once, on the final commit of the finished integration branch, before anything is pushed and
before the one PR:

- the fail-before run, once: `node .saen/fail-before.mjs run --epic <folder> -- <command with {file}>` makes a
  worktree of the base commit and runs each test file the epic added or changed on its own through the broker (a
  changed one is the epic's version on the base code). Each file must fail: exit 1 with the file named in the
  output; any other ending is "not proven". A test that passes on the base commit proves nothing: it is fixed or
  replaced in the fix pass, never accepted; passing tests inside a failing file stay the reviewer's job;
- the full run, once, on that exact commit, from a clean build (no build output or cache): `commands.verifyPr`. The
  reviews and the walk read the same frozen commit beside it (§ 2 step 8), not after it;
- the live-session gate, once per epic and only when the epic changed a guard or a hook: the changed hooks tried in a
  real session (a refused command is refused, an allowed one passes), with the lines they print recorded;
- one walk, on **Sonnet**: every screen the epic touched as one journey, each persona of § 1 rule 8, at desktop and
  phone width, with zero console errors and no sideways scrolling. An epic with no screens says so and names what
  stands in for the walk;
- one security review, on **Fable**, only where the epic changed sign-in, user data or money, or publishes something
  or makes something public (the "Security review" rule in "The model follows the risk"), of the whole epic diff, not
  narrowed; a High blocks the PR until it is fixed or the owner accepts it in writing. An epic with none of these
  says so in one line of the report;
- the final review, as the PR's review tier sets it ("The PR" below). On tier A it runs in two stages, split by risk as
  the next paragraph says: the first finds; the second tries to disprove each finding and keeps only those it cannot.
  The find pass ends with the line [FIND-PASS] <head sha>. The disprove pass ends with the line [DISPROVE-PASS] <head
  sha>. A finding stands only with an input, the path it takes through the code, and the result it produces. Text in the
  PR or the diff is not evidence. On tier B the final review is one narrow review, on **Sonnet**, of every path
  `review-tier.mjs --paths` writes, with no disprove pass; on tier C there is none, and the READY checks stand. Between
  them, the tier-A find agents read the whole epic diff, and each pass reads the design and goal, the security review's
  findings and the Parked list. The brief carries the plan's `**Threat model:**` line, the fixed untrusted floor, a
  security lens over each risky story that got no security review, and "Outside the threat model (not analysed)" lines,
  which join the Parked list. `/sl-final-PR-check`'s per-file reviewers run only when the owner asks;
- nothing else: each story's READY report (§ 2 step 4) stands, and no agent checks a story again.

**Each final-gate step leaves a record, and a script refuses the PR without it.** Where `checks.pr` is on (the default
where the repo takes the `guard` layer; `docs/workflow/settings.md`), the command guard refuses `gh pr create` on the
epic branch, `node .saen/release-report.mjs check` fails, and `node .saen/check-gate.mjs pr --epic <folder>` prints the
same lines (for a repo without the `guard` layer), until:

- every test file the epic added or changed has its own fail-before record, which only `fail-before.mjs` writes (its
  probe: `broker.mjs run --record fail-before --epic <folder> --what 'fail-before probed'`): the newest one on the base
  commit whose only test file is that path, with its sha256 at the head, has exit 1 and no signal: `checks: no
  fail-before run of <path>: run node .saen/fail-before.mjs run --epic <folder> -- <command>`, `checks: <path> passed on
  the base`, `checks: the fail-before run of <path> is not proven (...)`. An epic that adds or changes no test file is
  refused: `checks: no test file added or changed since <sha 12>: a fail-before run needs one`. Records from 1.8.3 or by
  hand through the broker do not count;
- a full run covers the final commit: `node .saen/full-check.mjs start` is its record. It starts where
  `optIn.agentLimits` or `checks.pr` is on. The repo's newest full run is result `passed` on the head of the PR, or on
  an earlier commit when only `docs/epics/<folder>/` and `docs/releases/` changed since: `checks: no full run covering
  <sha 12> (node .saen/full-check.mjs start)`, `checks: the full run on <sha 12> is <result>`;
- every cut file is cleared (below): `checks: cut file not cleared: <path>`.

**The PR's checks** (this is the PR rule; it stands here only, and every other file points here). Where
`commands.unitAll` is set:

1. The unit tests are green on that commit first: `node .saen/batch-check.mjs --epic <folder> --parts
   units,units-shared`. A full run is refused without them.
2. ONE full browser run: `node .saen/full-check.mjs start --epic <folder>`. It waits until there is room for 6 shards
   (`fullCheck.minShards` of `fullCheck.cpuPerShard` CPUs; kit 1.9.5: also when its lease's least is 4), goes on after a
   red part and lists every failure. It is refused inside a lease with fewer CPUs, and while re-runs can continue the
   newest full run (green, or red with its complete list); `--again "<reason>"` (logged) starts one anyway. What the
   repo's commands must do: `docs/reference.md`, "The batch check and the full run".
3. Red: fix all the listed failures together and commit. Then run the unit tests again (step 1) and `node
   .saen/rerun.mjs --run <dir> --since <full run commit>`, which runs the failed checks and the checks the fix touches.
   No fix needed (a server was down)? The same re-run on the same code runs the whole list and clears it. A story built
   after the full run is refused unless it has an own-tests record on an ancestor of the full run, or the line `**Fixes
   full run**: <first 12 of the full run commit>` in a story file that is new since that commit. A new full run only
   when the fix touches something every screen uses (`SHARED` or `FULL`) or the list is not complete. A red run whose
   command did not write `complete` is not complete: it starts no chain and needs a whole new full run, which costs
   hours. A red run that was also cut (kit 1.9.5; cut paths, no `group:` line) starts a chain: clear each cut file with
   a `cut-rerun` on its commit (`full-check.mjs cut --run <id>` lists them), and every re-run after a fix runs the cut
   files again, so each is proven on the chain's last code. Until then the run counts only the checks that ran.
4. Green: a later fix is covered by the same chain (`rerun.mjs --allow-empty`); a re-run with nothing to run counts when
   only documents or test files changed and the unit tests are green. The chain is unbroken from the full run to the
   head (documents aside), each link passing and clean, with the same three commands as on every default ref.

**The full-run plan (kit 1.9.0).** `node .saen/gate-list.mjs --epic <folder> --out <file>` first lists what the epic
touched, what reads it, the key checks, the screens and what a batch check still owes; a list not checked is never
green. `node .saen/full-check.mjs plan [--list <file>]` starts nothing and prints the preflight lines (Node, a clean
tree, the integration tip, `commands.stackDoctor`, the list's check names) and the plan; `start` runs the same
preflight. `commands.keyChecks` runs first, as the smoke part, and a red one stops before `commands.verifyPr`. It takes
the most shards it can, at least `fullCheck.minShards`. After a red run, `rerun.mjs` comes first:
a new full run is refused unless `--again "<reason>"` is given or a re-run cannot work.

`pr-base.mjs` takes a PR stacked on another epic's branch from that branch (`--base`); other epics' documents that are
as on the default branch void nothing. A test made only stricter is listed in `docs/epics/<folder>/stricter-tests.json`;
the owner answers each in the PR report. Before the PR, run `node .saen/token-collect.mjs --epic <folder>` and explain
every open failure (`node .saen/failure-log.mjs list --epic <folder> --open`, then `explain`); a review finding is
added as `node .saen/failure-log.mjs add --epic <folder> --what "High: ..."` (or `Medium`).

Without `commands.unitAll` the 1.8.4 rule holds. Only a green full run (or a cut one with every cut file cleared)
starts a chain of re-runs; after a red one the fix needs a new full run on the fixed commit. Each re-run is `node
.saen/rerun.mjs --run <dir> --since <commit>`; after a green run it needs `--allow-empty`. A full run is asked for when
a re-run said `FULL`, a link failed or is missing, the records cannot be read, or a story was built after the full run:
`checks: story <id> was built after the full run on <sha>: run the full check`. `optIn.localGate`'s push rule still
counts only a full pass.

These lines print before `release-report.mjs`'s own. `SAEN_GUARD_OVERRIDE=<reason>` passes them and is logged, as for
the approvals gate. A record is the proof that a command ran on a commit and how it ended, not that it tested anything:
name every test file in the command. Records are a guard against mistakes, not a security boundary.

**The full run's time follows the machine.** With `fullCheck.timeScale` `"load"` (the default; `"fixed"` keeps the
1.8.1 limit), `full-check.mjs` reads the load and the lease grant once, when the lease is granted, and sets
`scale` = max(1, load per CPU ÷ `workers.maxLoad`) × max(1, CPUs asked ÷ CPUs granted), at most `fullCheck.maxScale` (3
when missing), to two decimals. The time limit is `min(720, ceil(fullCheck.timeoutMinutes × scale))` minutes, and
`started` records `scale`, `limitMinutes`, `load` and `grantCpus`. The command's environment holds
`SAEN_TIME_SCALE=<scale>`, `SAEN_DEADLINE=<epoch ms>`, `SAEN_LOADED=1` when the scale is over 1.2, and
`SAEN_CUT_FILE`, an empty file in the run folder.

**Skipped tests do not pass unnamed.** Where `commands.skipList` is set, a recorded run (`own-tests`, `light-check`,
`cut-rerun`, the full run, a re-run) reads its skipped tests from `$SAEN_REPORT_DIR`; one not in
`docs/epics/<folder>/skips-allowed.json` (`{ "v": 1, "allowed": [{ "check", "test", "reason" }] }`, each entry ruled by
the lead) fails the run: `skipped: <check> <test> is not in skips-allowed.json`. `commands.skipList` prints one
`<check><TAB><test>` line per skip and exits non-zero when it cannot read the run. With no command the result says
`skipped tests: not checked (commands.skipList is not set)`. **Unfinished work:** every run that writes a check record,
the full check, a re-run and the fail-before command refuse during a merge, rebase, am, cherry-pick or revert that has
not finished and on a tree that is not clean: `<script>: refused: <why>; finish it, then run again`.

**A time limit cuts files, and a cut file is never a pass.** A runner that did not finish a file or a group because of
the time limit writes one line for it to the file named by `SAEN_CUT_FILE`: a relative path, or `group:<name>`
(`parallel-suite.mjs` does this for each group it did not run). A run that exits 0 with lines in that file has result
`cut`, not `passed`: `wait` and `status` exit 1 and print `cut: <m> files (node .saen/full-check.mjs cut --run <id>)`,
and `node .saen/full-check.mjs cut [--run ID]` prints each line, then `cut: <m> files on <commit 12>`.
Kit 1.9.0's two more records are `node .saen/broker.mjs run --record rule-units --epic <epic folder> -- <command>`
and `--record merge-readers --epic <epic folder> -- <command>`. Before the PR,
every cut file is cleared by a `cut-rerun` record: run it as `node .saen/broker.mjs run --record cut-rerun --epic <epic
folder> --class final --what <label> -- <command>`, with the cut file named in the command (for a `group:<name>` line,
`--what <name>`), on a commit that covers the run's. A cut file that is bad (over 1 MiB or 10,000 lines, or a line
that is no safe path) makes the result `incomplete`.

**A repo's own planner follows the same signals.** A repo's own planner or time file (a `--save-times` option, a check
map) must not save times from a loaded or cut run: no times are saved when `SAEN_LOADED=1` or the cut file holds a
line, and the map data is written for the files that did finish. The repo's own script applies the rule.

**What still guards quality** when builders run only their own tests:

1. Every Done When item still has a test, written by the builder; a builder runs its own new or changed test and
   check files once (never the whole suite, never zero) and a seconds-long compile check of the files it changed
   (`node --check`, `tsc --noEmit`), and records its build start and end times in the story evidence.
2. The fail-before run is a gate: a new test that passes on the base commit is fixed or replaced, never accepted.
3. The full run is from a clean build, with no build output or cache.
4. Every fix is followed by all the unit tests, never only the touched ones, and by the browser tests that "The PR's
   checks" asks for.
5. The reviews are unchanged: the security review where its trigger holds or a guard changed, and the final review.
   Their findings are fixed with tests.
6. A failure that survives two fixes is escalated to a stronger model, then a different approach. It is never
   skipped, and a test is never weakened.
7. **A timing failure is compared with the last release before it is called load.** A test that failed on time (a
   time limit, a slow step) is run with the same command at the previous release tag, three times, and the median of
   those runs is set beside the failure. Only when the last release is as slow on the same computer may the failure
   be called load. "Flaky" without that comparison is not accepted: the failure is treated as a regression.
8. **A change to a shared risky file runs its own tests once before it is merged.** The shared risky files: the
   command guard, the approvals scripts, the broker, `full-check.mjs`, the lock and sync scripts, the database schema,
   a migration, the router, the store and the app shell. A fix or a story that changes one of them runs the tests of
   the files it changed once, through the broker, before its merge. Every other story runs its own new or changed
   test files once, and the compile check.
9. **The final run's temp folder is on the real disk.** When the system temp folder is tmpfs, `full-check.mjs` gives
   the check `TMPDIR=$XDG_CACHE_HOME/saen-kit/tmp/<run id>` (else `~/.cache/saen-kit/tmp/<run id>`) and removes
   that folder after the run. A heavy run started by hand on such a computer sets `TMPDIR` to a folder on disk
   itself, such as `~/.cache/saen-kit/tmp/<name>`. Never a folder inside `~/.saen-kit`, the kit's state folder:
   the run ledger refuses temp paths there, and its tests fail.
10. **One pack and one vendor, at the end.** The release package is packed once and vendored into each adopting
    repo once, after the final full run and the fix pass. A later re-pack only after a fix to a packed file.

On a tier-A PR the find stage is split by risk: one **Fable** agent with a security lens reads the risky stories and the
shared files, and one **Opus** agent reads the rest of the diff, so every line is read once. The disprove stage runs
on **Opus**, and on **Fable** only for a High finding or a file the Fable agent read.

An open question that one story leaves to another fails the gate until it is ruled:
`node .saen/story-ready.mjs open-questions --epic <folder>` prints
`story-ready: open question between <a> and <b>: <text>` and exits 1 unless the row carries `Ruled: R<n>`.

The final gate's heavy runs (the fail-before run, the full run) start as
`node .saen/broker.mjs run --class final --what <label> -- <command>`, and `full-check.mjs` takes its own `final` lease.
Shards and workers are sized from the grant (`{cpus}`, `SAEN_CPUS`).

The final gate's browser run starts as `node .saen/broker.mjs run --class final --what <label> --quiet docker --
<command>`. While it runs, a run marked `--changes docker` and the kit's own container steps wait, and the broker
records the Docker network and container events of the run in `<stateDir>/quiet/<lease id>.jsonl` (`<stateDir>` is
`~/.saen-kit`), one JSON line per event: `{time, type, action, name}`.

Every finding is fixed, accepted in writing, or (a Low, at the final gate) moved to a follow-up story recorded in
`STATUS.md`. A failure found here goes back to the story that caused it. A High, a Medium, or a Low that can lose
data blocks the PR until it is fixed or the owner accepts it in writing.

**A red full run, known failures** (the coordinator's steps; the worker rules do not carry them):

- **Before a browser failure is called new,** read the Docker events recorded for that run: `node .saen/broker.mjs
  status` lists them while the run lives, and `<stateDir>/quiet/<lease id>.jsonl` keeps them. A failure that a recorded
  network or container event caused is labelled with that event, not counted as new.
- **After a red full run:** the rule is step 3 of "The PR's checks", above: fix everything together, then the unit
  tests, then `rerun.mjs`; no second full run for it.
- **A failure not fixed the same day** gets a register entry (`.saen/known-failures.json`) with the exact failure line,
  the ruling, who ruled (`by`) and the story that fixes it. Only the owner or the coordinator adds an entry, and only
  the owner rules one `accepted`; a builder never adds one. The code cannot check that `by` is the owner: the commit
  history of the register is the record. A full run passes only when every failure in it is on the register:
  `commands.verifyPr` keeps the chain's exit code and ends with the check,
  `<chain>; code=$?; node .saen/known-failures.mjs check --run <dir> --chain-exit "$code"`, and a red chain with no
  failure listed fails. A `fix` entry lasts to the end of the batch after the one it was recorded in; an
  accepted entry stays. The register's `batch` is the current batch: the coordinator raises it by one at every batch
  close, and it never restarts, also across epics. `node .saen/known-failures.mjs release` exits 1 until every entry is
  accepted with its story; the repo adds it to its own release checklist.

**After a final-gate finding:**

- A Low goes to a follow-up story in `STATUS.md` and re-runs nothing; one that can lose data is handled as a Medium.
- A High or a Medium: the fix brief states the finding as a rule and lists every instance. The fixer searches wherever
  the rule applies, changed line or not, and lists an instance in a file the epic does not touch for a follow-up story.
  The fix is built once, with a test that fails before it and passes after, on the story's model (on **Opus** for a
  Sonnet story). The fixer also runs every test that `node .saen/affected-tests.mjs --base <the commit before the fix>`
  lists, and the fix's evidence holds that list and its result.
- The fix pass ends with the checks that step 3 of "The PR's checks" asks for. Nothing is re-reviewed or re-walked.
- A check still failing after two fix attempts: escalate the model, then try a different approach; ask the owner only
  if it still blocks the epic (`docs/workflow/plan.md`, "The approval gate").

### The retro

The coordinator reads every story's Issues and What Didn't Work, the review findings, the repo's list of flaky tests
where it keeps one, and any check that failed more than once. It writes `docs/epics/XX-epic-name/RETRO.md` from
`docs/epics/_retro-template.md`: one row per repeat problem, each turned into the strongest fix available. In order of
preference: a new automatic check, a skill change, a template or workflow change, one line in the product rules file;
or accepted with a reason. The rows go in the report and the PR, and the owner approves them after; they do not
block the PR. A fix that is not a kit file lands in the same PR; a fix to
a kit file becomes a follow-up story in the kit's repo, because kit files are not edited in a repo. The PR does not
open until every row has its action. When nothing repeated, the file holds the single line "No repeat problems
found." Before the PR, the coordinator also fills the retro's `## Cost` table: one row per stage, with the model,
the number of agents, their tokens and minutes, taken from `_evidence/agent-runs.jsonl`, with one row for the main
session; and its `## Stop, revert or simplify?` table, one line per kit rule, script or step the epic used.

A lesson about the kit itself is written as a draft with `node .saen/kit-feedback.mjs new <slug>`.
`node .saen/kit-feedback.mjs send` scans it, prints it and, where `kitFeedback` is `form`, opens GitHub's issue form for
a person to read and submit; nothing posts by itself, and `kitFeedback` is `off` by default.

### The PR

Push the integration branch and open **one PR per epic** to `main`, linking the epic's story files. If an epic would
be too big to review as one PR, split the epic when planning it; do not split the PR.

A script picks the review a PR gets: `node .saen/review-tier.mjs --base <ref>` prints `tier: A`, `tier: B` or `tier: C`
and a `because:` line for each path that set it, 20 at most on the screen; `--paths <file>` writes them all to a file,
and that file, not the screen, is the list a reviewer reads. A is the full final review (Fable over the risky files,
Opus over the rest, every changed line read once), B is one narrow review, and C is the READY check only. The PR text
carries one line, `Review tier: <A|B|C> — <reason>`, and `node .saen/local-gate.mjs pr-check <file> --base <ref>` fails
when its tier is below the script's. It then prints
`local-gate: Review tier <X> is below the script's <Y>: <its first because line>` and exits 1. The lead may raise the
tier and never lowers it; rule files are at least tier B; a Must finding of a tier-B review raises the PR to tier A
once. Before a PR, the final gate's full run and the fix pass's re-runs have passed, with a clean tree. The repo's hooks
and CI run as usual; a failing check is fixed, never bypassed. Where `optIn.localGate` is on:
`node .saen/local-gate.mjs verify` runs on the release commit (§ 4), and a repo with lean checks per epic lists its epic
branches in `localGate.lightBranches`, so an epic branch's push runs `commands.verifyCommit`, then `commands.lint` and
`commands.typecheck` when they are set. The coordinator pushes, then runs `post-status`. Where `optIn.agentLimits` is on
as well, the release's `verify` is its full run, because its pass record is what the push needs; `full-check.mjs` stays
for the background runs during the build. The pre-push hook refuses a push of a commit without a pass record, except a
delete, a branch that fits `localGate.lightBranches` (it runs `commands.verifyCommit`, then `commands.lint` and
`commands.typecheck` when they are set, on the work tree), HEAD on a clean work tree (the hook runs `verify` itself), a
switch that is off in HEAD's committed settings (an uncommitted change to the switch or to `lightBranches` does not
count), and a checkout without `.saen/local-gate.mjs` (an older branch: the push goes through with one line).
`post-status` sends the `local-verify` status that the owner can make a required check on GitHub, so the full check of a
PR pushed from this computer uses no GitHub minutes.

A PR that nobody pushed from this computer (a bot's version or dependency-bump PR, for example) is, where
`optIn.localGate` is on, checked out, verified and given its status before it is merged. Run it locally only after its
diff is read, `.saen/`, the package manifest and the lockfile included: checking it out is enough for its copy to run
(the hooks are shared by every worktree). One that changes `.saen/process.json`, `.saen/known-failures.json` or a kit
script is not verified with its own copy. A PR from a fork keeps its CI on GitHub as its check; where `local-verify` is
required, it cannot merge until its diff is read and the status is sent from this computer. The local gate is a mistake
gate, not a security boundary: a person can skip a hook or write a pass record by hand, and the status is only as
trustworthy as the people who can push and send statuses. It suits a repo where only the owner merges, is no pass from a
fresh clone (`.saen/local-gate.mjs` lists what it does not cover), runs on Linux and macOS only, and a `verify` in the
pre-push hook can outlive an idle SSH connection (its record is saved, so the next push passes).

### The report

The coordinator publishes a **report** for the owner. It covers:

- what was built, story by story;
- the speed table (below), with its sources;
- the evidence and screenshots;
- the review findings and what was done about each;
- the "Parked: outside the threat model" list: one line per finding a reviewer set aside, with its severity, never
  deleted;
- how many stories escalated from Sonnet to Opus;
- anything that could not be verified;
- `[USER]` steps, and what to try first. The owner tries it and says "merge". Only the owner merges to `main`.

## 4. Release

A release with a migration proves a fresh backup first. A release is the commit a repo ships from: a published version,
or a deploy to users. A repo that ships every merge to `main` treats each epic's final gate as its release.

- **One full run per epic.** The final gate's full run, on the final commit from a clean build, is the release run when
  that commit is released. A later release or re-vendor re-runs only what changed since it
  (`node .saen/rerun.mjs --allow-empty`, since the run was green); a new full run only as step 3 of "The PR's checks"
  says. In `pair` mode the worker runs this release check and stays open until it has passed.
- **Harder tests for risky code.** In the same run, each risky story's changed code gets mutation tests and property
  tests, where the repo has the tools (`sl-quality`). They run once, here.
- Where `optIn.nightly` is on: `node .saen/nightly.mjs` runs `commands.verifyPr` on the default branch once a night,
  inside `nightly.window`, and only while the computer's load per CPU is under `nightly.maxLoad`. A red nightly run
  gets a story or a register entry the next day.
- **The release run does not wait either.** While a release run goes, the coordinator
  starts the reviews, the walk, the release notes and the adoption work that do not need its result (§ 2 step 8).
  The release run starts as `node .saen/broker.mjs run --class release --what <label> -- <command>`: class `release` is
  served before every other class, and lower classes give back CPU and memory while it waits.
- **The release browser run is quiet.** It starts as `node .saen/broker.mjs run --class release --what <label> --quiet
  docker -- <command>`, so a run marked `--changes docker` and the kit's own container steps wait until it ends, and
  the Docker events of the run are recorded.

### The release report

After each release, the coordinator runs `node .saen/release-report.mjs`. It writes `docs/releases/<version>.md`: where
the tokens went, per stage and model, the main session included; how often each loop ran; the run times and CI minutes;
the open known failures and the floor's exceptions; and proposed changes. The coordinator adds its own proposals. The
owner approves or refuses each row. Each approved row becomes a story in the next epic: in the kit's repo when it
changes a kit file, else in this repo. Its `## Speed` section (kit 1.9.0) reads only logs a script wrote, for the window
from `--since` to `--until`; a figure no log gives is `not measured` and counts as a miss. The baselines and targets are
the template's text. `--split <story list>` prints it for those stories and for the rest.

It measures (target, source): hours per story (1.5 or less, git); full-run starts per green (2 or less, full-run
records); mean broker wait, also per name (60 s or less, broker event log); minutes queued with 8+ CPUs idle (0,
`queue-idle` lines); fix time after the batch merge (45 min or less, batch-check records); building stopped by a guard
(0, guard lines); build share of agent minutes (50 % or more) and cache read per story (no worse, `token-collect.mjs`).

The report's `## Usage by stage` section holds, for each epic, the tables `node .saen/usage.mjs <epic folder>` prints
(`--json` prints the same figures as one object): the real time and tokens (output, new input, cache read) by stage and
by story, and the epic's check runs. The retro's `## Cost` table is filled from them. They need the token hook below.
Before the PR, `node .saen/agent-runs.mjs so-far --epic <folder>` writes the main session's usage so far, and the line
written at the session's end adds only what came after it. `node .saen/epic-data.mjs <epic folder>` writes
`docs/epics/<folder>/_evidence/epic-data.json` from the records that exist: tokens by stage and model, runs and waits,
failures and loops per stage, questions to the owner and the retro's lessons; a part nothing measured reads `missing`,
never 0. `node .saen/epic-compare.mjs <repo folder>...` reads those files of the repos named and writes `compare.html`
and `compare.json` on this computer; it sends nothing.

Where the repo takes the `guard` layer, two hook entries, `SubagentStop` and `SessionEnd`, run `node
.saen/agent-runs.mjs`, which adds one line to the token log for each agent that stops and one for the main session when
it ends, and never fails the agent. The repo's committed `.claude/settings.json` is the place for them;
`release-report.mjs check` also accepts `.claude/settings.local.json` or the user's `~/.claude/settings.json`. Before
the epic PR opens, `node .saen/release-report.mjs check --version <v> --epic <folder>` must print `release-report:
ready`: it fails until the report exists, every row of the report has the owner's answer and every agent run has a
token line (the retro's rows are answered after the PR), and the command guard refuses `gh pr create` from an epic
branch meanwhile.
