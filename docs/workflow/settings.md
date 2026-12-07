<!-- workflow:index -->
# Workflow: settings

Part of `docs/WORKFLOW.md`, which every session reads first: the keys of `.saen/process.json` its steps
name, and what each holds.
<!-- /workflow:index -->

| Key | What it holds |
|---|---|
| `integrationBranch` | the name of an epic's integration branch, with `{NN}` and `{slug}` taken from the epic folder |
| `worktreeRoot` | the folder that holds the story worktrees |
| `commands.verifyCommit` | the check a worker runs before committing |
| `commands.verifyPr` | the full check: the full chain, run once per release (§ 4) and where §§ 2 and 3 call for it |
| `commands.verifyChanged` | optional: the checks a change touches, picked as the repo chooses (a `test:changed`-style script; everything when a shared file changed) |
| `commands.worktreeSetup` | optional: the script that prepares a new worktree |
| `commands.failureList` | optional: prints the failures of the run in the folder `$SAEN_RUN_DIR`, one a line: the check, a tab, the exact failure line, with a line for every failed step (lint, type-check, build and the rest), not only tests; exits non-zero when that run is incomplete or unreadable, never an empty list for a run that did not finish. The run folder is emptied at the start of each run and is ignored by git or outside the work tree (read by `node .saen/rerun.mjs` and `node .saen/known-failures.mjs`) |
| `commands.checksForChange` | optional: prints the checks that the change from the commit `$SAEN_BASE` to the work tree touches, one name a line, or the single line `FULL` when a shared file changed (read by `node .saen/rerun.mjs`) |
| `commands.runChecks` | optional: runs the checks named in the file `$SAEN_FILES`, one name a line, and exits with their result (run by `node .saen/rerun.mjs`) |
| `commands.lint` | the quality floor's lint check |
| `commands.typecheck` | the quality floor's type-check |
| `commands.secrets` | the quality floor's secret scan |
| `commands.deps` | the quality floor's dependency scan |
| `commands.testGroups` | optional: prints the names of the repo's test groups, one a line (read by `node .saen/parallel-suite.mjs`) |
| `commands.testGroup` | optional: runs the test group named in `$SAEN_GROUP` and exits with its result (run by `node .saen/parallel-suite.mjs`: under a broker lease, as many groups side by side as its grant allows; without one, side by side when the load per CPU is under `workers.maxLoad`; `SAEN_SERIAL=1` makes the run serial) |
| `commands.storyDbUp` | optional: the repo's own command that creates a throwaway database or container for one story, with `{story}` (the story id, `XX.N`) and `{port}` replaced (run once by `node .saen/run-ledger.mjs db-up --story XX.N`; the kit ships the hook, not a database) |
| `commands.storyDbDown` | optional: the repo's own command that drops what `commands.storyDbUp` made, with `{story}` and `{port}` replaced (run by `node .saen/run-ledger.mjs finish --story XX.N`, which also removes the containers labelled both `saen.repo=<id>`, the name of the repo's main checkout folder, and `saen.story=XX.N`) |
| `productRules` | the repo's own rules file |
| `productConstitution` | optional: the repo's own constitution file |
| `optIn` | optional: turns on `runLedger`, `agentLimits`, `fixLane`, `localGate`, `checksRan`, `judgeFromMain`, `frozenTests`, `depsGate` or `nightly`, each `true` or `false`; missing means off |
| `fullCheck` | optional: the background full check's limits: `timeoutMinutes` (1 to 720; 240 when missing) and `memoryMaxGb` (1 to 1024; when missing, half of the memory the check can use) |
| `fixLane` | `riskPaths`: path patterns that always need a story; required when `optIn.fixLane` is on |
| `localGate` | optional, for `optIn.localGate` (`node .saen/local-gate.mjs`: the repo's checks run on this computer before each commit and push): `lightBranches` (1 to 100 branch patterns, each with at most 3 `*`, whose push runs `commands.verifyCommit`, then `commands.lint` and `commands.typecheck` when they are set; a pattern that fits the default branch makes it light too) and `warnMinutes` (1 to 720; a longer `commands.verifyPr` run prints a warning) |
| `standingServices` | optional: the ports, names and stack ids of services that no run may stop |
| `qualityFloor` | `exceptions`: for a floor check the repo cannot run, `{ "reason", "approvedBy", "date", "reviewBy" }`, read from the settings on disk; the floor check prints "exception <key> added on this branch: it counts once the owner merges" for each one a branch adds or changes, when `origin/HEAD` or `origin/main` is known locally (with neither, it prints no line: run `git fetch` first), and the owner's merge is the approval. `baselines`: the shrink-only baseline files, each `{ "file", "kind" }`, read as `main` has them |
| `ci` | `expectedChecks`: 1 to 100 checks, as GitHub shows them: a check run's name, `{ "name", "appId" }` for one app's check run, or `{ "context" }` for a commit status; required when `optIn.checksRan` is on |
| `judgeFiles` | 1 to 100 path patterns of the repo's own judge files; required when `optIn.judgeFromMain` is on |
| `deps` | `approvedFile`: the path of the approved package list; required when `optIn.depsGate` is on |
| `nightly` | `window`, `"HH:MM-HH:MM"` on this computer's clock, which may cross midnight, required when `optIn.nightly` is on; `maxLoad`, the highest one-minute load average per CPU at which a run starts, above 0 and at most 1024 (0.5 when missing); `turn`, the `turn.mjs` turn it waits for (`full-run` when missing); `branch`, the branch it runs on (the remote's HEAD when missing) |
| `workers` | optional: `max`, the most builders at once, 1 to 8 (4 when missing); `maxLoad`, the one-minute load per CPU above which the broker grants less to new runs (a running grant is not lowered), and above which `node .saen/parallel-suite.mjs` run without a lease does not run groups side by side, above 0 and at most 1 (0.5 when missing) |
| `broker.reserveCpu` | optional: the CPUs the broker keeps for the owner's own work, a whole number, 0 or more (4 when missing); one that leaves no CPU of the computer is lowered while the broker runs, to leave 1 |
| `broker.reserveMemGb` | optional: the memory in GB the broker keeps for the owner's own work, a number, 0 or more (8 when missing); one that leaves no memory of the computer is lowered while the broker runs, to leave 1 GB |
| `broker.caps` | optional: `auto` (when missing) gives each run a CPU limit, and a memory limit to a run that states `--mem`, and changes them while the run goes, on Linux with user systemd; `off` queues and sizes runs only |
| `story.companions` | optional: 1 to 64 path patterns (`*` and `**`) for the repo's own companion files, the files that always come along with a change; `node .saen/story-scope.mjs` prints a changed file that fits one as `companion:`, not `outside:`; it is read from the merge base's committed `.saen/process.json`, so a branch cannot widen its own scope |
