#!/usr/bin/env node
// opt-in.mjs: reads the repo's optional settings: the switches for new rules, and what they need.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and git only, and it changes nothing.
//
//   node .saen/opt-in.mjs show  [--commit <commit>]   prints each value, one `<key>: <value>` line per key
//   node .saen/opt-in.mjs check [--commit <commit>]   says whether the settings are good
//
// Exit codes: 0 the settings are good; 1 they are in error (one line per error on stderr); 2 bad arguments,
// or the script was not started from its file but as a folder (`node <folder>`), or given to node as text,
// through stdin or with -e.
//
// The keys, each with its value when it is missing. All are optional:
//   optIn.runLedger, optIn.fixLane, optIn.agentLimits, optIn.localGate    true or false; false
//   fullCheck.timeoutMinutes    a whole number from 1 to 720; 240
//   fullCheck.memoryMaxGb       a whole number from 1 to 1024; "not set" (the full check works out its own)
//   fixLane.riskPaths           1 to 100 path patterns (see pathPatternProblem); none. Required when the
//                               optIn.fixLane switch is true
//   localGate.lightBranches     1 to 100 branch patterns (see branchPatternProblem); none. A push of a branch
//                               whose name fits one runs commands.verifyCommit only (local-gate.mjs). A pattern
//                               that fits the default branch makes it light too
//   localGate.warnMinutes       a whole number from 1 to 720; "not set". A longer commands.verifyPr run prints a
//                               warning (local-gate.mjs)
//   standingServices            a list of { port, name, stack }, and no other key; none. port is from 1 to 65535.
//                               name is any text that is not blank: it is only ever printed. stack is optional:
//                               the id of a stack, 1 to 64 ASCII letters, digits, `_`, `.` and `-`, the first
//                               one a letter or a digit. No stack can have any other id, so an entry with one
//                               would protect nothing
// The keys of kit 1.5.0. All are optional too; the quality floor reads its keys with no switch:
//   optIn.checksRan, optIn.judgeFromMain, optIn.frozenTests, optIn.depsGate, optIn.nightly    true or false; false
//   ci.expectedChecks           1 to 100 checks; none. An entry is a text, the name of a check run from any app;
//                               exactly { "name", "appId" }, the name of a check run from the GitHub App with that
//                               id (a whole number from 1 to 2147483647); or exactly { "context" }, the context of a
//                               commit status. A name or context is text of 1 to 200 characters, not blank, with no
//                               control character. A check-run name is there once (with or without appId), and a
//                               context once. Required when optIn.checksRan is true
//   judgeFiles                  1 to 100 path patterns (a top-level list); none. Required when optIn.judgeFromMain
//                               is true
//   commands.lint, commands.typecheck, commands.secrets, commands.deps
//                               text of 1 to 4000 characters, not blank, with no control character, and holding
//                               neither {story} nor {port} (nothing fills them); "not set". These four are the
//                               quality floor's commands: what a missing one means is the floor's to say. The
//                               group is open: its other keys (verifyCommit, verifyPr, verifyChanged, worktreeSetup
//                               and the rest) are read by the scripts that read them today, and never checked here.
//                               A key that is nearly one of the four (`Lint`, `type-check`, `secret`) is an error
//   qualityFloor.exceptions     an object; none. Its keys are floor checks: lint, typecheck, secrets, deps. Each
//                               value is exactly { "reason", "approvedBy", "date", "reviewBy" }: reason text of 1 to
//                               500 characters and approvedBy of 1 to 100, both not blank and with no control
//                               character; date and reviewBy real dates, YYYY-MM-DD, reviewBy not before date. See
//                               AN EXCEPTION TO THE QUALITY FLOOR
//   qualityFloor.baselines      1 to 100 entries, each exactly { "file", "kind" }; none. file is a path pattern with
//                               no *, once in the list; kind is eslint, gitleaks, lines or count. ratchet.mjs reads
//                               this list from the base commit
//   deps.approvedFile           one path pattern with no *; "not set". Required when optIn.depsGate is true
//   nightly.window              "HH:MM-HH:MM", 24-hour times on this computer's clock, start and end not the same;
//                               an end before the start crosses midnight; "not set". Required when optIn.nightly
//                               is true
//   nightly.maxLoad             a number above 0 and at most 1024, per CPU: the highest one-minute load average,
//                               divided by the number of CPUs, at which a nightly run may start; 0.5
//   nightly.turn                a turn's name as turn.mjs takes it: 1 to 64 ASCII letters, digits, `.`, `_` and
//                               `-`, not `.` or `..`; "full-run"
//   nightly.branch              one branch name: a branch pattern with no *; "not set" (the remote's HEAD,
//                               refs/remotes/origin/HEAD, falling back to main)
// The keys of kit 1.6.0. All are optional:
//   workers.max                 a whole number from 1 to 8; 4. The most builders an epic's coordinator runs at
//                               once; above four only while the machine is quiet (workers.mjs)
//   workers.maxLoad             a number above 0 and at most 1, per CPU: the one-minute load average divided by
//                               the machine's CPUs (os.cpus()) under which workers.mjs lets more
//                               than four builders run; 0.5
// The keys of kit 1.7.0. All are optional:
//   broker.reserveCpu           a whole number, 0 or more; 4. What the broker (broker.mjs) keeps free for the
//                               owner's own work
//   broker.reserveMemGb         a number, 0 or more; 8. The same for memory, in GB. Neither is compared with this
//                               computer's CPUs or memory: the broker works with what is there when it runs
//   broker.caps                 auto or off; auto. Live caps on the broker's runs where the system allows them
//   commands.storyDbUp, commands.storyDbDown
//                               text of 1 to 4000 characters, not blank, with no control character; "not set".
//                               {story} and {port} are filled by run-ledger.mjs (db-up and finish)
//   story.companions            1 to 64 path patterns (see pathPatternProblem); none. More companion files for
//                               story-scope.mjs, beside its own list: a story's branch may change a file that fits
//                               one without listing it in `## Files`
// The keys of kit 1.8.0. All are optional, and a repo that sets none reads exactly as on 1.7.0:
//   broker.stacks               an object { min, max, idleStopMin, lean }; { 0, "auto", 20, true }. min is a whole
//                               number from 0 to 64: the pool stacks the broker keeps running. max is "auto" or a whole
//                               number from 1 to 64, not under min. idleStopMin is a whole number from 1 to 1440: the
//                               minutes an idle pool stack runs before it stops. lean is true or false. From 1.9.2
//                               (story 113.7), set only when given: names, 1 to 64 names of the repo's own stacks
//                               (a letter, then up to 31 letters, digits, _ or -; one prefix and its numbers from 1 in
//                               order, t1, t2, ...; not more than a whole max), ports, a whole number from 1 to 64: the
//                               ports of broker.ports each pool stack holds,
//                               and oldLeases, a path (/ or ~/, up to 400 characters) with {stack}: the repo's own
//                               lease file of each named stack; the pool adopts no name while one is live. From 1.9.5
//                               (story 116.6), set only when given: sharedNetwork, true or false (broker-names.mjs STACK-BOUND)
//   broker.idle                 { reportMin, stopMin }; { 15, 30 }. Whole numbers from 1 to 1440, stopMin above
//                               reportMin
//   broker.maxWall              an object whose keys are only release, final, builder and nightly, each a whole number
//                               of minutes from 1 to 10080; {} (no limit; a longer run is reported, not stopped)
//   broker.psi                  { holdAvg10, disturbAvg10 }; { 10, 25 }. Numbers above 0 and at most 100
//   broker.commands             at most 64 entries { pattern, needs?, quiet?, changes? }; none. pattern is 1 to 8 words
//                               one space apart, each 1 to 64 of A-Za-z0-9@%+=:,./_- and an optional * at its end (it
//                               matches any word that starts with the rest). needs, quiet and changes are names
//                               ([a-z0-9-]{1,32}) as `broker.mjs run` takes them, a comma list or a list, at most 8 in
//                               all, none both quiet and changes. Any other key is an error
//   broker.classCpu             { final, release }; { "half-3/4", "half-3/4" }. Each is "half-3/4" (half to three
//                               quarters of the CPUs beside the reserve) or a --cpu value: <min> or <min>-<max>, whole
//                               numbers from 1 to 9999, max not under min
//   commands.stackUp, commands.stackDown, commands.stackReset, commands.stackDoctor
//                               as the two database hooks (1 to 4000 characters, not blank, no control character), but
//                               {stack} is the only placeholder: {story} and {port} are errors; "not set". A key that
//                               is nearly one of the four (`stackup`, `stack_down`) is an error
//   reviewTiers                 { tierA, rules }; { [], ["docs/WORKFLOW.md", "docs/workflow/**", "docs/process/**",
//                               ".saen/**", "CLAUDE.md", ".claude/agents/**"] }. Each is
//                               0 to 100 path patterns (see pathPatternProblem)
//   sizeLimit                   { lines, warnAt, include, baseline }; { null, 0.9, ["**/*.{js,mjs,cjs,ts,tsx,jsx,py}"],
//                               ".saen/size-baseline.json" }. lines is null or a whole number from 1 to 100000; warnAt
//                               a number above 0 and at most 1; include 1 to 100 path patterns, in which a {a,b} group
//                               (2 or more names, none empty, none holding /) stands for each of its names, 64 forms at
//                               most, and { } are allowed nowhere else; baseline one path with no *
//   kitFeedback                 off, draft-only or form (ask is an error); off
//   watchman                    { enabled, everyMin, fix }; { false, 5, "kit-owned" }. enabled is true or false,
//                               everyMin a whole number from 1 to 1440, fix is kit-owned, off or all
//   tokenWeights                an object of at most 16 entries; {}. Each key is a model name part (1 to 32 of a-z,
//                               0-9, . and -), each value exactly { in, out, cacheRead, cacheWrite }, numbers from
//                               0 to 1000
// The keys of kit 1.8.1. Both are optional (approvals.mjs reads them from the default ref's committed copy only):
//   approvals.since             a real date, "YYYY-MM-DD"; "not set". The day the approvals gate turns on; it exempts
//                               no epic (the kit lock's approvalsExempt does). Not set: on when the kit lock holds
//                               approvalsExempt, and with none the gate is off. The date matters only in a repo whose
//                               lock has no list: `show` prints `approvals: on (the kit lock's list)` when the lock
//                               beside the settings it read holds one, whatever the date says (review D L3)
//   approvals.storyBranch       a branch pattern (see branchPatternProblem) holding {story} exactly once, which
//                               stands for a story id <epic>.<n>; "story/{story}-*"
// With the approvals group in error (not an object, an unknown key, a bad value) the gate is not off: it refuses
// every build (approvals.mjs, settings in error, exit 3), while `opt-in` reports every switch off.
// The keys of kit 1.8.2. All are optional; the gates and scripts that read them read HEAD's committed copy:
//   checks.ready, checks.batch, checks.pr
//                               true or false; true when the top-level `layers` (another script's key, read here
//                               only for this) is a list that holds "guard", else false. The READY, batch and PR
//                               gates that ask for check records (check-records.mjs)
//   checks.testFiles            0 to 50 path patterns (see pathPatternProblem); none. Files that count as test or
//                               check files too, beside the kit's rule (check-records.mjs isTestFile)
//   fullCheck.timeScale         load or fixed; load. With load, the full run's time limit grows with the machine's load
//   fullCheck.maxScale          a number from 1 to 4 with at most one decimal; 3. The most that limit grows by
//   watchman.sessionIdleMinutes a whole number from 5 to 240; 20. The minutes a session with work in flight may show
//                               no change before the watchman reports it
//   drift.allow                 0 to 100 texts "<path>:<rule id>"; none. path is one path (a path pattern with no
//                               *), rule id one of builder-suite, builder-none, batch-full, approval-per-step,
//                               ai-trailer, attribution: a line of an instruction file that may contradict the kit
// The key of kit 1.8.3. Optional; session-roles.mjs reads it from the default refs' committed copies:
//   sessions.mode               single or pair; single. pair: a lead session and a worker session split the work
//                               (docs/workflow/sessions.md); show adds " (not enforced: no guard layer)" without guard
// The key of kit 1.8.4. Optional; broker.mjs reads it at HEAD. A 1.8.3 reader calls it unknown: set it only once
// every worktree has 1.8.4:
//   broker.ports                "<from>-<to>", whole numbers from 1024 to 65535, from not over to, at most 4096 ports;
//                               "20000-20999" (broker-ports.mjs). The test ports `broker.mjs run --ports <n>` gives out
// The keys of kit 1.8.5. All are optional; an older reader calls all but the commands unknown: set them only once
// every worktree has 1.8.5. Until commands.unitAll is set, a repo keeps the 1.8.4 rules:
//   commands.unitAll, commands.unitShared, commands.keyChecks
//                               text of 1 to 4000 characters, not blank, with no control character, {story}, {port}
//                               or {stack}; "not set". The unit tests that need no shared stack, the few that need
//                               it, and the key journeys (batch-check.mjs)
//   batchCheck.targetMinutes    a whole number from 1 to 720; 10. Printed beside the time taken; never a limit
//   batchCheck.mapMaxCommits    a whole number from 1 to 10000; 60. Commits on the app after which a map is old
//   fullCheck.minShards, fullCheck.cpuPerShard
//                               whole numbers from 1 to 64; 6 and 2. The least room a full run starts with
//   fullCheck.only              0 to 64 command patterns, each as broker.commands' pattern; none. The commands
//                               refused outside full-check.mjs
//   broker.stackHoldMinutes     a whole number from 1 to 1440; 30. After this a holder of a shared name is reported
//   settingsSilenced            an object; {}. Each key is the full name of a setting the repo does not need
//                               ("commands.failureList", "fullCheck.only"), each value the reason, 10 to 300
//                               characters with no control character (settings-advice.mjs). A name that is no setting
//                               of the kit is an error
// The keys of kit 1.9.0 (story 112.20), optional; the only two new ones (ruling R16). A 1.8.x reader passes over
// both; settingsSilenced may not name them, because a 1.8.x reader calls such a name an error:
//   commands.ruleUnits          text as the 1.8.5 commands: the repo's own rule tests, run when a story adds a check, an env name,
//                               a port or an import into scripts/ (rule-units.mjs); "not set"
//   riskyPaths                  an object; none. Its keys are only money, permissions, auth, user data, untrusted input
//                               and migration; each is 1 to 50 repo-relative path patterns (no .., none absolute)
// The keys of kit 1.8.8. All are optional; an older reader calls them unknown: set them only once every worktree has
// 1.8.8:
//   batchWorkers                a whole number from 1 to 64; 6. The shards a batch check's screens part gets
//                               (SAEN_SHARDS), fewer only when its share of the CPUs is smaller (batch-check.mjs).
//                               Top-level, as a 1.8.x reader refuses an unknown key in checks; read as checks.batchWorkers
//   unitsBeforeReady            false: off (top-level)
//   guard.warnAt                a number above 0 and at most 1; 0.5. The share of its time limit after which a guard
//                               check warns
//   context.remindAt            a whole number from 1000 to 10000000; 500000. The context tokens after which a session
//                               is reminded to compact at its next checkpoint
//   alerts.ownerPush            true or false; true. A refusal only the owner can pass tells the session to send the
//                               owner a phone push
// The key of kit 1.9.1 (story 112.43). Optional; broker.mjs reads it at HEAD. An older reader calls it unknown: set it
// only once every worktree has 1.9.1, and settingsSilenced may not name it:
//   broker.lend                 on or off; on (absent from the read settings when not set). on: booked but unused room
//                               is lent to waiting runs (broker.mjs, LENDING); off: the booking rule of 1.9.0
// The keys of kit 1.9.2 (story 113.7). Optional and absent from the read settings when not set; broker.mjs reads them at
// HEAD. An older reader calls them unknown: set them only once every worktree has 1.9.2, and settingsSilenced may not
// name them:
//   broker.shared               1 to 32 names ([a-z0-9-]{1,32}, not stack, no repeats): services that are one by design
//                               (a GPU model server). A run's --needs of one is never a lock: the broker counts its
//                               users (broker-names.mjs SHARED SERVICES)
//   broker.portBlock            a whole number from 1 to 4096; 64. A run's port block: `--ports block` takes that many,
//                               and `--ports <n>` at most that many, and never over 64 (broker-ports.mjs)
//   drive.maxUsd, drive.maxHours  whole numbers from 1 to 100000 and from 1 to 720; 300 and 24. The owner's ceilings of
//                               an epic driver's budget and hours, which drive.mjs reads from the default refs'
//                               committed copies only (the lowest of them), never from a branch
// The key of kit 1.9.5 (story 115.8). Optional, absent from the read settings when not set; an older reader calls it
// unknown, and settingsSilenced may not name it:
//   watchman.notify             summary or off; summary. The watchman's desktop notice (watchman-notify.mjs)
// The key of kit 1.9.5 (story 116.16), as watchman.notify:
//   broker.starveMinutes        a whole number from 1 to 60; 2. The minutes the queue's head waits before broker.mjs
//                               grants it its CPU minimum by the booking alone (AGED GRANT)
// The key of kit 1.9.7 (story 118.6), as watchman.notify:
//   fullCheck.splitMinutes      a whole number from 1 to 720; 10. A file whose full-run time is over the lower of this
//                               and half its planned shard is named "split this" (file-times.mjs)
// The keys of kit 1.9.8 (119.1), in the read settings only when set, settingsSilenced may not name them, and read from
// the default refs only (rules-198.mjs readDefaultRelease): docs/workflow/settings-release.md.
// The keys of kit 1.9.8 (119.15), as those, read from the default refs only by readDefaultChecks:
//   checks.worktreeReady        true or false; false. true: a check in a linked worktree whose setup never ran, or whose
//                               package files changed since, is refused (worktree-setup.mjs, owed.mjs nodeCheck,
//                               broker-builder.mjs). Adoption: set it only after every linked worktree of the repo has run
//                               `node .saen/worktree-setup.mjs run` once, since every worktree with no record is `never`
//   tools.python                a path starting with /, or one command word of a-z A-Z 0-9 . _ -, 1 to 200 characters;
//                               not set. The Python a check uses (tool-check.mjs); the lowest-numbered default ref that
//                               sets it, and refs that disagree are settings in error
//
// WHEN THE SETTINGS ARE IN ERROR, every switch is off and every other value is its default, so today's
// rules apply. For the quality floor this fails closed: no commands and no exceptions, so the floor fails
// while the file is in error. For the switched features it fails open, which is safe because a rule that
// needs a switch at a PR reads it from the merge base (see WHERE IT READS). These are errors, and each one
// names its key:
//   - a value of the wrong type or out of range, and an unknown key inside one of the groups above (commands
//     is open: only a near miss of its four floor keys, two database hooks and four stack hooks is an error
//     there);
//   - a switch that is true without the value it needs;
//   - a top-level key that is nearly one of the names above, or is one in the wrong place: `optin`, `opt-in`,
//     `optIns`, `runLedger`, `optIn.runLedger`, `commands.verifyPr`. The whole key, and each part of it between
//     dots, is compared with every name above (groups and the keys inside them), except that letter case,
//     everything but the ASCII letters and digits, and one `s` at the end do not count. No other misspelling is
//     caught: a key such as `fullChek` counts as another script's, and the setting it was meant to change keeps
//     its default. The plural `watchmen` is caught too, and five one-word keys inside the 1.8.0 groups (rules,
//     lines, include, enabled, fix) are not names here, because a key of another script can be the same word;
//     so are only of 1.8.5, those of 1.8.2 (ready, batch, pr, allow) and the group name checks (1.4.0 took a top-level `check`);
//   - one of these keys given twice in the same object, because JSON would keep only the last one. Under
//     commands, only the four floor commands, the two database hooks, the four stack hooks
//     and the three commands of 1.8.5 count;
//   - a file that is missing, larger than 1 MiB, not UTF-8, not valid JSON or not a JSON object, or that is,
//     or sits behind, a symbolic link.
// Every other top-level key belongs to another script, and is neither read nor checked here. New settings are
// read only through this file.
//
// AN EXCEPTION TO THE QUALITY FLOOR (qualityFloor.exceptions):
//   - approvedBy is the approver's name as text. This script checks its shape only: it is a record, not a proof.
//   - An exception is read from the settings on disk, like the floor's commands. The floor check prints
//     "exception <key> added on this branch: it counts once the owner merges" (or "changed") for each one a
//     branch adds or changes against the default branch, when refs/remotes/origin/HEAD or origin/main is known
//     locally (with neither it prints no line: fetch first), and `quality-floor.mjs check --base <commit>` names
//     each one for the PR. The owner's merge is the approval: only the owner merges, and the agent lock refuses
//     an agent's merge into the default branch and its push to it.
//   - What the kit cannot prove: that the owner, and not an agent using the owner's GitHub login or git identity
//     on the owner's computer, made that merge; nor that the reason is true. The merged PR, whose diff shows the
//     exception, is the record.
//
// WHERE IT READS. The repo is the git repo of the working folder, never the one that holds this script, and
// git's environment variables (a git hook sets some) do not change that. The file is `.saen/process.json` in
// the top folder of that repo (see WHICH REPO). Without --commit it is the file on disk; with --commit it is
// that commit's copy, and the work tree and the index are not read. Replace refs are ignored, and nothing is
// fetched: the commit and its file must already be in the repo. A commit's full id always means that commit.
// Any other name that fits more than one thing (two of a branch, a tag and a short id, for example) is an
// error, whatever git config says. A short id that no branch or tag has as its name, and that fits only one
// commit, is that commit, whatever other objects it fits. A rule that needs a switch at the PR reads it from
// the merge base's full commit id, so a PR cannot turn on a switch and use it.
//
// WHICH REPO. A PR can commit a folder that git takes for a bare repo, with its own refs and config. git run
// in that folder, or in one below it, would use it. So git never chooses the repo here:
//   1. From the working folder, with its links resolved, going up, the first folder with a `.git` (a folder, a
//      file or a link) is the top folder. Anything but "there is none" is an error, never a reason to go
//      further up. So is a working folder that is in that `.git`. The script relies on git's own protection:
//      git refuses to check out a path with a part named `.git` (in any letter case). This was checked only
//      with git 2.53.0, for 18 cases: `.git`, `.GIT` and `.gIt`, each as a folder, a file and a link, at the
//      top and in a subfolder.
//   2. Its git folder is where that `.git` leads: the folder itself, or the path in a file (`gitdir: <path>`,
//      from the top folder when it is relative), with links resolved. Any git folder but `<top>/.git` must be
//      outside the top folder, because a commit can change what is inside it.
//   3. Every git command runs in the top folder, where git looks at the `.git` first. It also gets
//      `safe.bareRepository=explicit`, with which git 2.38 and later refuse a bare repo that they find themselves.
//   4. git goes on looking when a `.git` is not a repo, and its config can name another work tree. So before
//      anything else is read, git's own git folder and work tree must be the ones from steps 1 and 2. If not,
//      it is an error: an empty `.git`, a bare repo, or a `core.worktree` that is not the top folder.
// Clones, worktrees, submodules, `--separate-git-dir` and a `.git` that is a link all work. A worktree's `.git`
// file decides: the path back to it, which the main repo keeps, is not read, and is old after a move by hand.
// A path that is not UTF-8 is an error.
// What this does not cover: the folders and the `.git` can change between the checks and the read, so it trusts
// every process that can change them, such as this user's. It trusts the owner's git config, and the `git` that
// PATH names. A submodule is its own repo, so in one, its own settings and refs are read.
//
// THE READER, for the other kit scripts. No function here throws (except as gitEnv says), and importing this
// file runs nothing:
//   readWorkTreeSettings(cwd)          the settings on disk
//   readCommitSettings(commit, cwd)    one commit's copy. A missing or bad commit is an error; it never
//                                      falls back to the file on disk
//   readDefaultChecks(top, run)        { checks: { ready, batch, pr, testFiles } } or { error }: checks.* from the
//                                      default branch's committed settings, never HEAD's or the work tree's (THE
//                                      SETTINGS in check-gate.mjs). `top` is openRepo's; run(...args), git there as
//                                      { status, stdout: text }, is for tests. 119.15: checks.worktreeReady only when
//                                      true, and tools: { python } only when a ref sets it
//   readDefaultRiskyPaths(top, run)    { riskyPaths } or { error }: riskyPaths (kit 1.9.0) from the default refs' committed
//                                      copies, as readDefaultChecks reads checks.*
//   The first two return { ok, errors, settings }. `cwd` is any folder of the repo (default: the working folder).
//     ok        true when the settings are good. A script that starts or stops anything checks it first,
//               and refuses (exit 3) when it is false
//     errors    texts with control characters already escaped; empty when ok
//     settings  always complete: {
//                 optIn: { runLedger, fixLane, agentLimits, localGate,
//                          checksRan, judgeFromMain, frozenTests, depsGate, nightly },    booleans
//                 fullCheck: { timeoutMinutes, memoryMaxGb },    numbers; memoryMaxGb is null when not set
//                                                                (arithmetic reads null as 0: test for it)
//                 fixLane: { riskPaths },                        a list of patterns, [] when none
//                 localGate: { lightBranches, warnMinutes },     a list of patterns, [] when none; a number, or
//                                                                null when not set
//                 standingServices,                              a list of { port, name, stack? }, [] when none
//                 ci: { expectedChecks },                        a list, [] when none; each entry as the file has
//                                                                it: a text, { name, appId } or { context }
//                 judgeFiles,                                    a list of patterns, [] when none
//                 commands: { lint, typecheck, secrets, deps },  texts, null when not set. These four and
//                                                                { storyDbUp, storyDbDown }: read every other
//                                                                command as today
//                 qualityFloor: { exceptions, baselines },       an object, {} when none (keyed by lint,
//                                                                typecheck, secrets, deps); a list of
//                                                                { file, kind }, [] when none
//                 deps: { approvedFile },                        a path, null when not set
//                 nightly: { window, maxLoad, turn, branch },    a text or null; a number (per CPU, 0.5 when not
//                                                                set); a text ("full-run" when not set); a
//                                                                branch name, or null when not set
//                 workers: { max, maxLoad },                     a whole number (4 when not set); a number (per
//                                                                CPU, 0.5 when not set)
//                 broker: { reserveCpu, reserveMemGb, caps },    numbers (4 and 8 when not set); auto or off
//                         and, from 1.8.0, stacks, idle, maxWall, psi, commands and classCpu: each as the contract
//                         states it; { stacks, idle, psi, classCpu } are objects with every key, maxWall an object
//                         (only the classes that are set), commands a list of the entries as the file has them;
//                         from 1.8.4, ports: the text when it is set, else absent (the broker's default holds);
//                         from 1.9.2, shared (a list) and portBlock (a whole number) when set, else absent;
//                         from 1.9.5, starveMinutes (a whole number) when set, else absent
//                 story: { companions },                         a list of patterns, [] when none
//                 commands also has { stackUp, stackDown, stackReset, stackDoctor }: texts, null when not set
//                 reviewTiers: { tierA, rules },                 two lists of patterns
//                 sizeLimit: { lines, warnAt, include, baseline },  a whole number or null (no limit); a number
//                                                                (0.9); a list of patterns; a path
//                 kitFeedback,                                   "off", "draft-only" or "form" ("off" when not set)
//                 watchman: { enabled, everyMin, fix },          a boolean; a whole number; a text
//                 tokenWeights,                                  an object, {} when none: model name part -> { in,
//                                                                out, cacheRead, cacheWrite }, all numbers
//                 checks: { ready, batch, pr, testFiles },       booleans; a list of patterns
//                 fullCheck also has { timeScale, maxScale }: a text; a number
//                 watchman also has { sessionIdleMinutes }:      a whole number; and notify, a text, only when set
//                 drift: { allow },                              a list of texts, [] when none
//                 sessions: { mode },                            "single" or "pair"
//                 commands also has { unitAll, unitShared, keyChecks }: texts, null when not set
//                 batchCheck: { targetMinutes, mapMaxCommits },  whole numbers
//                 fullCheck also has { minShards, cpuPerShard, only }: whole numbers; a list of patterns, [] when none;
//                         from 1.9.7, splitMinutes (a whole number) when set, else absent
//                 broker also has { stackHoldMinutes }:          a whole number
//                 checks also has { batchWorkers }; guard: { warnAt }; context: { remindAt }; alerts: { ownerPush }
//                 drive: { maxUsd, maxHours }                    whole numbers, each only when set; absent when neither is
//                 settingsSilenced,                              an object, {} when none: setting -> reason
//               }. These texts are as the file has them: escape them before you print them
//   openRepo(cwd)                      which repo it is, once git agrees (steps 1 to 4 above): see FOR A SCRIPT
//                                      THAT RUNS GIT. `cwd` is as above. Returns { ok, error, top, gitDir }: the
//                                      real paths of the top folder and the git folder, and error is null. When
//                                      ok is false, error is a text (escaped), and top and gitDir are null
//   SAFE_GIT                           the options that every git command needs: a frozen list
//   gitEnv(extra)                      a new environment: this process's, without its GIT_* variables, and then
//                                      with `extra` (an object) added. `extra` wins, and can set GIT_* variables,
//                                      so it must come from the script and never from input. It does not change
//                                      process.env, and throws only when reading `extra` does
//   findTop(cwd)                       only steps 1 and 2, without git, so it does not prove that git uses that
//                                      repo. It is exported for the tests: other scripts use openRepo. It
//                                      returns what openRepo does
//   pathPatternProblem(value)          null when the value is a good path pattern, or what is wrong with it.
//                                      It does not match paths
//   branchPatternProblem(value)        null when the value is a good branch pattern, or what is wrong with it: a
//                                      good path pattern without `**`, white space, ~ ^ or :, with at most 3 `*`,
//                                      and with no part that starts with `-`. Each `*` stands for any text without /
//   isCommitName(value)                true when the value is safe to hand to git as a commit's name
//   matchesPath(pattern, path)         true when the path pattern fits the path, as fix-lane-check.mjs matches:
//                                      the whole path is compared; `*` stands for any text inside one part,
//                                      `**` as a whole part for any number of parts, none included (`a/**` also
//                                      fits `a`); letter case does not count, an accent written as its own
//                                      character is the same as one that is part of the letter, and characters
//                                      that cannot be seen are taken out. A pattern that pathPatternProblem
//                                      refuses, and any argument that is not text, fit nothing. It never throws.
//                                      The 1.5 scripts use it and keep no matcher of their own
//
// FOR A SCRIPT THAT RUNS GIT. Call openRepo before any git command, and stop when ok is false. Never go on with
// its null `top`: with `cwd: null`, node starts git in the working folder. Run every git command in `top`, with
// SAFE_GIT before the command's name and gitEnv() as its environment. The rest is each script's own choice, but
// it needs `--no-replace-objects` wherever replace refs matter, and GIT_ALLOW_PROTOCOL=none so that nothing is
// fetched. For example:
//     import { spawnSync } from 'node:child_process'
//     import { gitEnv, openRepo, SAFE_GIT } from './opt-in.mjs'
//     const { ok, error, top } = openRepo()
//     if (!ok) throw new Error(error) // or stop in the script's own way
//     const head = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, 'rev-parse', '--verify', 'HEAD'], {
//       cwd: top,
//       env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
//     })
//     if (head.status !== 0) throw new Error('git cannot read HEAD')
import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const FILE = '.saen/process.json'
const LOCK_FILE = '.saen/process-kit.lock.json'
const MAX_BYTES = 1024 * 1024
const MAX_GIT_FILE_BYTES = 8 * 1024 // a `.git` file holds one path, and no path is this long
const GIT_TIMEOUT_MS = 30_000
const USAGE = 'usage: node .saen/opt-in.mjs show|check [--commit <commit>]'

const SWITCHES = ['runLedger', 'fixLane', 'agentLimits', 'localGate', 'checksRan', 'judgeFromMain', 'frozenTests', 'depsGate', 'nightly']
const LIMITS = { timeoutMinutes: 720, memoryMaxGb: 1024 }
const WARN_MINUTES = 720
/** The groups whose every key is known: any other key in one is an error. */
const GROUPS = {
  optIn: SWITCHES,
  fullCheck: [...Object.keys(LIMITS), 'timeScale', 'maxScale', 'minShards', 'cpuPerShard', 'only', 'splitMinutes'],
  fixLane: ['riskPaths'],
  localGate: ['lightBranches', 'warnMinutes'],
  ci: ['expectedChecks'],
  qualityFloor: ['exceptions', 'baselines'],
  deps: ['approvedFile'],
  nightly: ['window', 'maxLoad', 'turn', 'branch'],
  workers: ['max', 'maxLoad'],
  broker: ['reserveCpu', 'reserveMemGb', 'caps', 'stacks', 'idle', 'maxWall', 'psi', 'commands', 'classCpu', 'ports', 'stackHoldMinutes', 'lend', 'shared', 'portBlock', 'starveMinutes'],
  story: ['companions'],
  reviewTiers: ['tierA', 'rules'],
  sizeLimit: ['lines', 'warnAt', 'include', 'baseline'],
  watchman: ['enabled', 'everyMin', 'fix', 'sessionIdleMinutes', 'notify'],
  approvals: ['since', 'storyBranch'],
  checks: ['ready', 'batch', 'pr', 'testFiles', 'worktreeReady'],
  drift: ['allow'],
  sessions: ['mode'],
  batchCheck: ['targetMinutes', 'mapMaxCommits'],
  guard: ['warnAt', 'editToolOnly'],
  context: ['remindAt'],
  alerts: ['ownerPush'],
  drive: ['maxUsd', 'maxHours'],
  releaseChecks: ['routeMap', 'branch'], failBefore: ['fileMinutes'], tools: ['python'],
}
/** The quality floor's checks: the commands read here, and the keys of qualityFloor.exceptions. */
const FLOOR_CHECKS = ['lint', 'typecheck', 'secrets', 'deps']
const TOP_KEYS = [...Object.keys(GROUPS), 'standingServices', 'judgeFiles', 'commands', 'kitFeedback', 'tokenWeights', 'settingsSilenced', 'riskyPaths', 'batchWorkers', 'unitsBeforeReady', 'mainRun']
/** A name as the top-level check compares it: in lower case, only ASCII letters and digits, and no `s` at the end. */
const plainName = (name) => name.toLowerCase().replace(/[^a-z0-9]/g, '').replace(/s$/, '')
/**
 * One-word keys inside the 1.8.0 and 1.8.2 groups, and `checks`, that a key of another script can be as well: they
 * are not near-miss names (1.7.0 accepts a top-level `fix`, 1.4.0 a top-level `check`). The plural `watchmen` is not
 * an `s` at the end, so it is added by hand.
 */
const SHARED_WORDS = new Set(
  ['rules', 'lines', 'include', 'enabled', 'fix', 'ready', 'batch', 'pr', 'allow', 'checks', 'mode', 'only', 'shared'].map(plainName),
)
const IRREGULAR_PLURALS = ['watchmen']
const ALL_NAMES = new Set([
  ...[...TOP_KEYS, ...Object.values(GROUPS).flat()].map(plainName).filter((name) => !SHARED_WORDS.has(name)),
  ...IRREGULAR_PLURALS,
])
const FLOOR_NAMES = new Set(FLOOR_CHECKS.map(plainName))
/** The database hooks of run-ledger.mjs: checked here too, and {story} and {port} are allowed in them. */
const DB_HOOKS = ['storyDbUp', 'storyDbDown']
const DB_HOOK_NAMES = new Set(DB_HOOKS.map(plainName))
/** The stack hooks of the broker (kit 1.8.0): {stack} is their one placeholder. */
const STACK_HOOKS = ['stackUp', 'stackDown', 'stackReset', 'stackDoctor']
const STACK_HOOK_NAMES = new Set(STACK_HOOKS.map(plainName))
/** The batch check's commands (kit 1.8.5): no placeholder. */
const BATCH_COMMANDS = ['unitAll', 'unitShared', 'keyChecks', 'ruleUnits'] // ruleUnits: kit 1.9.0, story 112.20
const MAX_COMMAND_LENGTH = 4000
const MAX_CHECK_NAME_LENGTH = 200
const MAX_APP_ID = 2147483647
const MAX_LOAD = 1024
const MAX_WORKERS = 8
const BASELINE_KINDS = ['eslint', 'gitleaks', 'lines', 'count']
const EXCEPTION_FIELDS = { reason: 500, approvedBy: 100 }
const TURN_NAME = /^[A-Za-z0-9._-]{1,64}$/ // as turn.mjs takes it
const WINDOW = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/ // without the m flag, $ is the end
const MAX_PATTERNS = 100
const MAX_COMPANIONS = 64
const MAX_PATTERN_LENGTH = 200
const MAX_STARS = 3 // more would let a matching regex backtrack for a long time on a long branch name
const STACK_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/ // without the m flag, $ never matches before a line break

// The limits of kit 1.8.0 (story 106.5). Ranges the contract leaves open are chosen from the 1.7.0 ones (ruling R31).
const MAX_STACKS = 64
const MAX_STACK_PORTS = 64 // broker.stacks.ports, as broker-ports.mjs MOST
const STACK_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/ // broker.stacks.names, as broker-stacks.mjs reads them
const [MAX_SHARED, MAX_PORT_BLOCK] = [32, 4096] // broker.shared and broker.portBlock (kit 1.9.2)
const MAX_MINUTES = 1440 // a day
const MAX_WALL_MINUTES = 10080 // a week
const MAX_PERCENT = 100
const MAX_SIZE_LINES = 100000
const MAX_CPU = 9999
const MAX_BROKER_COMMANDS = 64
const MAX_RUN_NAMES = 8
const MAX_BRACE_FORMS = 64
const MAX_WEIGHT_MODELS = 16
const MAX_WEIGHT = 1000
const RUN_CLASSES = ['release', 'final', 'builder', 'nightly']
const FEEDBACK_MODES = ['off', 'draft-only', 'form']
const WATCHMAN_FIX = ['kit-owned', 'off', 'all']
const BROKER_COMMAND_KEYS = ['pattern', 'needs', 'quiet', 'changes']
const WEIGHT_FIELDS = ['in', 'out', 'cacheRead', 'cacheWrite']
const COMMAND_WORD = /^[A-Za-z0-9@%+=:,./_-]{1,64}\*?$/ // without the m flag, $ is the end
const RUN_NAME = /^[a-z0-9-]{1,32}$/ // as `broker.mjs run` takes a --needs, --quiet or --changes name
const CPU_VALUE = /^(\d{1,4})(?:-(\d{1,4}))?$/ // as `broker.mjs run` takes --cpu
const CPU_SHARE = 'half-3/4'
const PORT_RANGE = /^(\d{4,5})-(\d{4,5})$/ // broker.ports, as broker-ports.mjs reads it
const MODEL_PART = /^[a-z0-9.-]{1,32}$/

// Control characters (C0, DEL, C1) and the Unicode marks that reorder the text around them or break a line:
// the same set the process kit check escapes, printed the same way.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/ // eslint-disable-line no-control-regex

function safeText(text) {
  return text.replace(new RegExp(HIDDEN, 'g'), (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

/** A problem with where or how the settings are stored: the reader turns it into an error. */
class SettingsError extends Error {}

/** New objects on every call, so a caller that changes its result changes no other result. */
function defaults() {
  return {
    optIn: Object.fromEntries(SWITCHES.map((name) => [name, false])),
    fullCheck: { timeoutMinutes: 240, memoryMaxGb: null, timeScale: 'load', maxScale: 3, minShards: 6, cpuPerShard: 2, only: [] },
    fixLane: { riskPaths: [] },
    localGate: { lightBranches: [], warnMinutes: null },
    standingServices: [],
    ci: { expectedChecks: [] },
    judgeFiles: [],
    commands: {
      lint: null, typecheck: null, secrets: null, deps: null, storyDbUp: null, storyDbDown: null,
      stackUp: null, stackDown: null, stackReset: null, stackDoctor: null,
      unitAll: null, unitShared: null, keyChecks: null, ruleUnits: null,
    },
    qualityFloor: { exceptions: {}, baselines: [] },
    deps: { approvedFile: null },
    nightly: { window: null, maxLoad: 0.5, turn: 'full-run', branch: null },
    workers: { max: 4, maxLoad: 0.5 },
    broker: {
      reserveCpu: 4,
      reserveMemGb: 8,
      caps: 'auto',
      stacks: { min: 0, max: 'auto', idleStopMin: 20, lean: true },
      idle: { reportMin: 15, stopMin: 30 },
      maxWall: {},
      psi: { holdAvg10: 10, disturbAvg10: 25 },
      commands: [],
      classCpu: { final: CPU_SHARE, release: CPU_SHARE },
      stackHoldMinutes: 30,
    },
    story: { companions: [] },
    reviewTiers: { tierA: [], rules: ['docs/WORKFLOW.md', 'docs/workflow/**', 'docs/process/**', '.saen/**', 'CLAUDE.md', '.claude/agents/**'] },
    sizeLimit: { lines: null, warnAt: 0.9, include: ['**/*.{js,mjs,cjs,ts,tsx,jsx,py}'], baseline: '.saen/size-baseline.json' },
    kitFeedback: 'off',
    watchman: { enabled: false, everyMin: 5, fix: 'kit-owned', sessionIdleMinutes: 20 },
    tokenWeights: {},
    approvals: { since: null, storyBranch: STORY_BRANCH },
    checks: { ready: false, batch: false, pr: false, testFiles: [], batchWorkers: 6 },
    drift: { allow: [] },
    sessions: { mode: 'single' },
    batchCheck: { targetMinutes: 10, mapMaxCommits: 60 },
    guard: { warnAt: 0.5 },
    context: { remindAt: 500000 },
    alerts: { ownerPush: true },
    settingsSilenced: {},
    riskyPaths: {},
  }
}

const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isWholeNumber = (value, max) => Number.isInteger(value) && value >= 1 && value <= max
const isText = (value) => typeof value === 'string' && value.trim() !== ''

/** A bad value as an error shows it. */
function found(value) {
  if (Array.isArray(value)) return 'found a list'
  if (isObject(value)) return 'found an object'
  const text = typeof value === 'string' ? JSON.stringify(value) : String(value)
  return `found ${text.length > 100 ? `${text.slice(0, 100)}...` : text}`
}

// ── what a good value is ─────────────────────────────────────────────────────

/** null when `value` is a good path pattern, otherwise what is wrong with it. */
export function pathPatternProblem(value) {
  if (typeof value !== 'string') return 'must be text'
  const length = [...value].length
  if (length < 1 || length > MAX_PATTERN_LENGTH) return `must have 1 to ${MAX_PATTERN_LENGTH} characters`
  // half of a surrogate pair is not a character, so no path can hold it
  if (HIDDEN.test(value) || /[\ud800-\udfff]/u.test(value)) return 'must not hold a control character'
  if (value.startsWith('/') || value.startsWith('!')) return 'must not start with / or !'
  if (/[\\?[\]{}]/.test(value)) return 'must not hold \\ ? [ ] { or }'
  for (const part of value.split('/')) {
    if (part === '' || part === '.' || part === '..') return 'must not have an empty, . or .. part'
    if (part !== '**' && part.includes('**')) return 'must have ** only as a whole part between slashes'
  }
  return null
}

/** null when `value` is a good branch pattern, otherwise what is wrong with it. See THE READER at the top. */
export function branchPatternProblem(value) {
  const problem = pathPatternProblem(value)
  if (problem !== null) return problem
  if (value.includes('**')) return 'must not hold **; one * stands for any text without /'
  if (value.split('*').length > MAX_STARS + 1) return `must hold at most ${MAX_STARS} *`
  if (/\s/.test(value)) return 'must not hold white space'
  if (/[~^:]/.test(value)) return 'must not hold ~ ^ or :'
  if (value.split('/').some((part) => part.startsWith('-'))) return 'must not have a part that starts with -'
  return null
}

/** True when `value` is safe to hand to git as a commit's name: some text, no leading `-`, no space, no control character. */
export function isCommitName(value) {
  return typeof value === 'string' && value !== '' && !value.startsWith('-') && !/\s/.test(value) && !HIDDEN.test(value)
}

// ── how a path pattern fits a path: the meaning fix-lane-check.mjs gives it ──

/**
 * The text with letter case taken out. Neither step is enough alone, beyond ASCII: only the first turns the
 * Kelvin sign into a k, only the second turns the long s into an s. A few different letters become the same
 * one, so a match can only be too wide.
 */
const fold = (text) => text.toLowerCase().toUpperCase()

/**
 * A path or a pattern in the two forms that are compared, each split at the slashes: the text itself, and the
 * text with accents written apart and the characters that cannot be seen taken out. A match in either is one.
 */
const forms = (text) =>
  [text, text.normalize('NFD').replace(/\p{Default_Ignorable_Code_Point}/gu, '')].map((form) => fold(form).split('/'))

/**
 * True when the whole of `items` fits `pattern`, in which `star` stands for any number of items, none included.
 * Only the last star is tried again, so the number of steps is at most the two lengths multiplied.
 */
function fits(pattern, items, star, same) {
  let p = 0
  let i = 0
  let afterStar = -1
  let next = 0
  while (i < items.length) {
    if (p < pattern.length && pattern[p] === star) {
      p += 1
      afterStar = p
      next = i
    } else if (p < pattern.length && same(pattern[p], items[i])) {
      p += 1
      i += 1
    } else if (afterStar >= 0) {
      next += 1
      p = afterStar
      i = next
    } else {
      return false
    }
  }
  while (p < pattern.length && pattern[p] === star) p += 1
  return p === pattern.length
}

const fitsPart = (pattern, part) => fits(pattern, part, '*', (a, b) => a === b)

/** True when the path pattern fits the path. See THE READER at the top. It never throws. */
export function matchesPath(pattern, path) {
  try {
    if (pathPatternProblem(pattern) !== null || typeof path !== 'string') return false
    const paths = forms(path)
    return forms(pattern).some((parts, form) => fits(parts, paths[form], '**', fitsPart))
  } catch {
    return false
  }
}

/**
 * The first new key that is in the same object twice, or null. `text` must be valid JSON: there, a string
 * followed by a colon is always a key, and a bracket outside a string is always a real one.
 */
function repeatedKey(text) {
  const open = [] // the keys seen so far in each open object; a list gets an empty set
  let isNew = false // the current top-level key is one of TOP_KEYS
  let inCommands = false // it is `commands`, an open group: only its floor commands count
  for (const [token, colon] of text.matchAll(/"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?|[{}[\]]/g)) {
    if (token === '{' || token === '[') {
      open.push(new Set())
    } else if (token === '}' || token === ']') {
      open.pop()
    } else if (colon) {
      const key = JSON.parse(token.slice(0, -colon.length))
      const keys = open[open.length - 1]
      if (open.length === 1) {
        isNew = TOP_KEYS.includes(key)
        inCommands = key === 'commands'
      }
      const read = [FLOOR_CHECKS, DB_HOOKS, STACK_HOOKS, BATCH_COMMANDS].some((names) => names.includes(key))
      const counts = isNew && (!inCommands || open.length === 1 || (open.length === 2 && read))
      if (counts && keys.has(key)) return open.length === 1 || !inCommands ? key : `commands.${key}`
      keys.add(key)
    }
  }
  return null
}

/** Checks the new keys of `file`. Adds what is wrong to `errors`, and returns every value. */
function readKeys(file, errors) {
  const settings = defaults()
  const wrong = (key, what) => errors.push(`${key}: ${what}`)

  for (const key of Object.keys(file)) {
    if (TOP_KEYS.includes(key)) continue
    if ([key, ...key.split('.')].some((part) => ALL_NAMES.has(plainName(part)))) {
      wrong(key, `unknown key; the top-level keys are ${TOP_KEYS.join(', ')}`)
    }
  }

  // each group: an object that holds known keys only; a missing or bad one is read as an empty one
  const groups = {}
  for (const [name, known] of Object.entries(GROUPS)) {
    groups[name] = {}
    if (!has(file, name)) continue
    if (!isObject(file[name])) {
      wrong(name, `must be an object, ${found(file[name])}`)
      continue
    }
    groups[name] = file[name]
    for (const key of Object.keys(file[name])) {
      if (!known.includes(key)) wrong(`${name}.${key}`, `unknown key; ${name} can hold ${known.join(', ')}`)
    }
  }

  for (const name of SWITCHES) {
    if (!has(groups.optIn, name)) continue
    const value = groups.optIn[name]
    if (typeof value === 'boolean') settings.optIn[name] = value
    else wrong(`optIn.${name}`, `must be true or false, ${found(value)}`)
  }

  for (const [name, max] of Object.entries(LIMITS)) {
    if (!has(groups.fullCheck, name)) continue
    const value = groups.fullCheck[name]
    if (isWholeNumber(value, max)) settings.fullCheck[name] = value
    else wrong(`fullCheck.${name}`, `must be a whole number from 1 to ${max}, ${found(value)}`)
  }

  if (has(groups.fixLane, 'riskPaths')) {
    const value = groups.fixLane.riskPaths
    if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PATTERNS) {
      wrong('fixLane.riskPaths', `must be a list of 1 to ${MAX_PATTERNS} path patterns`)
    } else {
      value.forEach((pattern, i) => {
        const problem = pathPatternProblem(pattern)
        if (problem) wrong(`fixLane.riskPaths[${i}]`, `${problem}, ${found(pattern)}`)
      })
      settings.fixLane.riskPaths = value
    }
  } else if (settings.optIn.fixLane) {
    wrong('fixLane.riskPaths', 'missing; it is required when optIn.fixLane is true')
  }

  if (has(groups.localGate, 'lightBranches')) {
    const value = groups.localGate.lightBranches
    if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PATTERNS) {
      wrong('localGate.lightBranches', `must be a list of 1 to ${MAX_PATTERNS} branch patterns`)
    } else {
      value.forEach((pattern, i) => {
        const problem = branchPatternProblem(pattern)
        if (problem) wrong(`localGate.lightBranches[${i}]`, `${problem}, ${found(pattern)}`)
      })
      settings.localGate.lightBranches = value
    }
  }

  if (has(groups.localGate, 'warnMinutes')) {
    const value = groups.localGate.warnMinutes
    if (isWholeNumber(value, WARN_MINUTES)) settings.localGate.warnMinutes = value
    else wrong('localGate.warnMinutes', `must be a whole number from 1 to ${WARN_MINUTES}, ${found(value)}`)
  }

  if (has(file, 'standingServices')) {
    const value = file.standingServices
    if (Array.isArray(value)) {
      value.forEach((service, i) => checkService(service, `standingServices[${i}]`, wrong))
      settings.standingServices = value
    } else {
      wrong('standingServices', `must be a list, ${found(value)}`)
    }
  }

  readNewKeys(file, groups, settings, wrong)
  readKeys18(file, groups, settings, wrong)
  readKeys182(file, groups, settings, wrong)
  readKeys185(file, groups, settings, wrong)
  readKeys188(file, groups, settings, wrong)
  readKeys198(file, groups, settings, wrong)
  const approvals = approvalValues(groups.approvals) // the group's shape was checked above
  for (const error of approvals.errors) errors.push(error)
  settings.approvals = { since: approvals.since, storyBranch: approvals.storyBranch }
  return settings
}

/** True when `value` is text of 1 to `max` characters, not blank, with no control character. */
const isPlainText = (value, max) =>
  typeof value === 'string' && value.trim() !== '' && [...value].length <= max && !HIDDEN.test(value)

/** A list of 1 to 100 entries at `key`, each checked by `check(entry, at)`; true when it is a list of the right size. */
function checkList(key, value, what, wrong, check) {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_PATTERNS) {
    wrong(key, `must be a list of 1 to ${MAX_PATTERNS} ${what}, ${found(value)}`)
    return false
  }
  value.forEach((entry, i) => check(entry, `${key}[${i}]`))
  return true
}

/** null when `value` is one path: a good path pattern with no `*`, otherwise what is wrong with it. */
function onePathProblem(value) {
  const problem = pathPatternProblem(value)
  if (problem !== null) return problem
  return value.includes('*') ? 'must be one path, with no *' : null
}

/** True when `value` is a real calendar date written YYYY-MM-DD. */
function isRealDate(value) {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null
  if (!match) return false
  const [year, month, day] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(year, month - 1, day))
  date.setUTCFullYear(year) // Date.UTC reads a year below 100 as 1900 and more
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** Checks the keys of kit 1.5.0 (see the top of this file), and puts each good value in `settings`. */
function readNewKeys(file, groups, settings, wrong) {
  const needs = (key, name) => wrong(key, `missing; it is required when optIn.${name} is true`)

  // ci.expectedChecks
  if (has(groups.ci, 'expectedChecks')) {
    const value = groups.ci.expectedChecks
    const names = new Set()
    const contexts = new Set()
    const checkName = (text, at, seen, what) => {
      if (!isPlainText(text, MAX_CHECK_NAME_LENGTH)) {
        wrong(at, `must be text of 1 to ${MAX_CHECK_NAME_LENGTH} characters, not blank, with no control character, ${found(text)}`)
      } else if (seen.has(text)) {
        wrong(at, `the ${what} ${JSON.stringify(text)} is there twice`)
      } else {
        seen.add(text)
      }
    }
    const good = checkList('ci.expectedChecks', value, 'checks', wrong, (entry, at) => {
      if (typeof entry === 'string') return checkName(entry, at, names, 'check name')
      const keys = isObject(entry) ? Object.keys(entry).sort().join(',') : null
      if (keys === 'appId,name') {
        if (!isWholeNumber(entry.appId, MAX_APP_ID)) wrong(`${at}.appId`, `must be a whole number from 1 to ${MAX_APP_ID}, ${found(entry.appId)}`)
        checkName(entry.name, `${at}.name`, names, 'check name')
      } else if (keys === 'context') {
        checkName(entry.context, `${at}.context`, contexts, 'context')
      } else {
        wrong(at, `must be a check's name, { "name", "appId" } or { "context" }, ${found(entry)}`)
      }
    })
    if (good) settings.ci.expectedChecks = value
  } else if (settings.optIn.checksRan) {
    needs('ci.expectedChecks', 'checksRan')
  }

  // judgeFiles
  if (has(file, 'judgeFiles')) {
    const good = checkList('judgeFiles', file.judgeFiles, 'path patterns', wrong, (pattern, at) => {
      const problem = pathPatternProblem(pattern)
      if (problem) wrong(at, `${problem}, ${found(pattern)}`)
    })
    if (good) settings.judgeFiles = file.judgeFiles
  } else if (settings.optIn.judgeFromMain) {
    needs('judgeFiles', 'judgeFromMain')
  }

  // commands: an open group, of which only the floor's four commands are read
  if (has(file, 'commands')) {
    const commands = file.commands
    if (!isObject(commands)) {
      wrong('commands', `must be an object, ${found(commands)}`)
    } else {
      for (const key of Object.keys(commands)) {
        if (FLOOR_CHECKS.includes(key)) {
          const value = commands[key]
          if (!isPlainText(value, MAX_COMMAND_LENGTH) || value.includes('{story}') || value.includes('{port}')) {
            const rule = `must be text of 1 to ${MAX_COMMAND_LENGTH} characters, not blank, with no control character, {story} or {port}`
            wrong(`commands.${key}`, `${rule}, ${found(value)}`)
          } else {
            settings.commands[key] = value
          }
        } else if (DB_HOOKS.includes(key)) {
          const value = commands[key]
          if (isPlainText(value, MAX_COMMAND_LENGTH)) settings.commands[key] = value
          else wrong(`commands.${key}`, `must be text of 1 to ${MAX_COMMAND_LENGTH} characters, not blank, with no control character, ${found(value)}`)
        } else if (STACK_HOOKS.includes(key)) {
          const value = commands[key]
          if (isPlainText(value, MAX_COMMAND_LENGTH) && !/\{(?:story|port)\}/.test(value)) {
            settings.commands[key] = value
          } else {
            const rule = `must be text of 1 to ${MAX_COMMAND_LENGTH} characters, not blank, with no control character, {stack} its only placeholder`
            wrong(`commands.${key}`, `${rule} (neither {story} nor {port}), ${found(value)}`)
          }
        } else if ([key, ...key.split('.')].some((part) => FLOOR_NAMES.has(plainName(part)))) {
          wrong(`commands.${key}`, `unknown key, nearly one of the quality floor's commands: ${FLOOR_CHECKS.join(', ')}`)
        } else if ([key, ...key.split('.')].some((part) => DB_HOOK_NAMES.has(plainName(part)))) {
          wrong(`commands.${key}`, `unknown key, nearly one of the database hooks: ${DB_HOOKS.join(', ')}`)
        } else if ([key, ...key.split('.')].some((part) => STACK_HOOK_NAMES.has(plainName(part)))) {
          wrong(`commands.${key}`, `unknown key, nearly one of the stack hooks: ${STACK_HOOKS.join(', ')}`)
        }
      }
    }
  }

  // qualityFloor.exceptions
  if (has(groups.qualityFloor, 'exceptions')) {
    const value = groups.qualityFloor.exceptions
    if (!isObject(value)) {
      wrong('qualityFloor.exceptions', `must be an object whose keys are ${FLOOR_CHECKS.join(', ')}, ${found(value)}`)
    } else {
      for (const check of Object.keys(value)) {
        const at = `qualityFloor.exceptions.${check}`
        if (!FLOOR_CHECKS.includes(check)) wrong(at, `unknown check; an exception can be for ${FLOOR_CHECKS.join(', ')}`)
        else checkException(value[check], at, wrong)
      }
      settings.qualityFloor.exceptions = value
    }
  }

  // qualityFloor.baselines
  if (has(groups.qualityFloor, 'baselines')) {
    const files = new Set()
    const good = checkList('qualityFloor.baselines', groups.qualityFloor.baselines, 'baselines', wrong, (entry, at) => {
      if (!isObject(entry)) return wrong(at, `must be { "file", "kind" }, ${found(entry)}`)
      for (const key of Object.keys(entry)) {
        if (key !== 'file' && key !== 'kind') wrong(`${at}.${key}`, 'unknown key; a baseline can hold file, kind')
      }
      const file = has(entry, 'file') ? entry.file : undefined
      const kind = has(entry, 'kind') ? entry.kind : undefined
      const problem = onePathProblem(file)
      if (problem) wrong(`${at}.file`, `${problem}, ${found(file)}`)
      else if (files.has(file)) wrong(`${at}.file`, `the file ${JSON.stringify(file)} is there twice`)
      else files.add(file)
      if (!BASELINE_KINDS.includes(kind)) wrong(`${at}.kind`, `must be one of ${BASELINE_KINDS.join(', ')}, ${found(kind)}`)
    })
    if (good) settings.qualityFloor.baselines = groups.qualityFloor.baselines
  }

  // deps.approvedFile
  if (has(groups.deps, 'approvedFile')) {
    const value = groups.deps.approvedFile
    const problem = onePathProblem(value)
    if (problem) wrong('deps.approvedFile', `${problem}, ${found(value)}`)
    else settings.deps.approvedFile = value
  } else if (settings.optIn.depsGate) {
    needs('deps.approvedFile', 'depsGate')
  }

  // nightly
  const nightly = groups.nightly
  if (has(nightly, 'window')) {
    const match = typeof nightly.window === 'string' ? WINDOW.exec(nightly.window) : null
    if (match && `${match[1]}${match[2]}` !== `${match[3]}${match[4]}`) settings.nightly.window = nightly.window
    else wrong('nightly.window', `must be "HH:MM-HH:MM", two different 24-hour times, ${found(nightly.window)}`)
  } else if (settings.optIn.nightly) {
    needs('nightly.window', 'nightly')
  }
  if (has(nightly, 'maxLoad')) {
    const value = nightly.maxLoad
    if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= MAX_LOAD) settings.nightly.maxLoad = value
    else wrong('nightly.maxLoad', `must be a number above 0 and at most ${MAX_LOAD} (per CPU), ${found(value)}`)
  }
  if (has(nightly, 'turn')) {
    const value = nightly.turn
    if (typeof value === 'string' && TURN_NAME.test(value) && value !== '.' && value !== '..') settings.nightly.turn = value
    else wrong('nightly.turn', `must be 1 to 64 ASCII letters, digits, . _ or -, and not . or .., ${found(value)}`)
  }
  if (has(nightly, 'branch')) {
    const value = nightly.branch
    const problem = branchPatternProblem(value) ?? (value.includes('*') ? 'must be one branch name, with no *' : null)
    if (problem) wrong('nightly.branch', `${problem}, ${found(value)}`)
    else settings.nightly.branch = value
  }

  // workers
  if (has(groups.workers, 'max')) {
    const value = groups.workers.max
    if (isWholeNumber(value, MAX_WORKERS)) settings.workers.max = value
    else wrong('workers.max', `must be a whole number from 1 to ${MAX_WORKERS}, ${found(value)}`)
  }
  if (has(groups.workers, 'maxLoad')) {
    const value = groups.workers.maxLoad
    if (typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 1) settings.workers.maxLoad = value
    else wrong('workers.maxLoad', `must be a number above 0 and at most 1 (per CPU), ${found(value)}`)
  }

  // broker: never compared with this computer, so the same file is good on every computer
  const broker = groups.broker
  if (has(broker, 'reserveCpu')) {
    const value = broker.reserveCpu
    if (Number.isInteger(value) && value >= 0) settings.broker.reserveCpu = value
    else wrong('broker.reserveCpu', `must be a whole number, 0 or more, ${found(value)}`)
  }
  if (has(broker, 'reserveMemGb')) {
    const value = broker.reserveMemGb
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) settings.broker.reserveMemGb = value
    else wrong('broker.reserveMemGb', `must be a number, 0 or more (GB), ${found(value)}`)
  }
  if (has(broker, 'caps')) {
    if (broker.caps === 'auto' || broker.caps === 'off') settings.broker.caps = broker.caps
    else wrong('broker.caps', `must be auto or off, ${found(broker.caps)}`)
  }

  // story.companions (story-scope.mjs)
  if (has(groups.story, 'companions')) {
    const value = groups.story.companions
    if (!Array.isArray(value) || value.length < 1 || value.length > MAX_COMPANIONS) {
      wrong('story.companions', `must be a list of 1 to ${MAX_COMPANIONS} path patterns, ${found(value)}`)
    } else {
      let good = true
      value.forEach((pattern, i) => {
        const problem = isText(pattern) ? pathPatternProblem(pattern) : 'must be text, not blank'
        if (problem) {
          good = false
          wrong(`story.companions[${i}]`, `${problem}, ${found(pattern)}`)
        }
      })
      if (good) settings.story.companions = value
    }
  }
}

// ── the keys of kit 1.8.0 (story 106.5) ──────────────────────────────────────

const isIntIn = (value, min, max) => Number.isInteger(value) && value >= min && value <= max
const isNumberUpTo = (value, max) => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= max
/** What is wrong with the size of a list, for an error that names it. */
const sizeOf = (value) => (Array.isArray(value) ? `found ${value.length}` : found(value))

/** `parent[key]`, named `at`, when it is an object that holds only `known` keys (each other key is an error); else {}. */
function subObject(parent, key, at, known, wrong) {
  if (!has(parent, key)) return {}
  const value = parent[key]
  if (!isObject(value)) {
    wrong(at, `must be an object, ${found(value)}`)
    return {}
  }
  for (const name of Object.keys(value)) {
    if (!known.includes(name)) wrong(`${at}.${name}`, `unknown key; ${at} can hold ${known.join(', ')}`)
  }
  return value
}

/** Puts each whole number from `min` to `max` that `object` holds at one of `keys` in `into`, and names each bad one. */
function readWhole(object, at, keys, [min, max], into, wrong) {
  for (const key of keys) {
    if (!has(object, key)) continue
    if (isIntIn(object[key], min, max)) into[key] = object[key]
    else wrong(`${at}.${key}`, `must be a whole number from ${min} to ${max}, ${found(object[key])}`)
  }
}

/** Puts a true or false that `object` holds at `key` in `into`. */
function readFlag(object, at, key, into, wrong) {
  if (!has(object, key)) return
  if (typeof object[key] === 'boolean') into[key] = object[key]
  else wrong(`${at}.${key}`, `must be true or false, ${found(object[key])}`)
}

/** null when `value` is a pattern of broker.commands: 1 to 8 words, one space apart, each 1 to 64 characters and a * at most at its end. */
function commandPatternProblem(value) {
  if (typeof value !== 'string') return 'must be text'
  const words = value.split(' ')
  if (words.length <= 8 && words.every((word) => COMMAND_WORD.test(word))) return null
  return 'must be 1 to 8 words one space apart, each 1 to 64 of A-Za-z0-9@%+=:,./_- and an optional * at its end'
}

/** Checks one entry of broker.commands: { pattern, needs?, quiet?, changes? }. */
function checkBrokerCommand(item, at, wrong) {
  if (!isObject(item)) return wrong(at, `must be { "pattern", "needs", "quiet", "changes" }, ${found(item)}`)
  for (const key of Object.keys(item)) {
    if (!BROKER_COMMAND_KEYS.includes(key)) wrong(`${at}.${key}`, `unknown key; an entry can hold ${BROKER_COMMAND_KEYS.join(', ')}`)
  }
  const pattern = has(item, 'pattern') ? item.pattern : undefined
  const problem = commandPatternProblem(pattern)
  if (problem) wrong(`${at}.pattern`, `${problem}, ${found(pattern)}`)
  const lists = { needs: [], quiet: [], changes: [] }
  for (const kind of Object.keys(lists)) {
    if (!has(item, kind)) continue
    const given = item[kind]
    const names = typeof given === 'string' ? given.split(',') : given // as broker.mjs run takes them
    if (Array.isArray(names) && names.every((name) => typeof name === 'string' && RUN_NAME.test(name))) {
      lists[kind] = [...new Set(names)]
    } else {
      wrong(`${at}.${kind}`, `must be names of 1 to 32 of a-z, 0-9 and -, a list or a comma list, ${found(given)}`)
    }
  }
  const total = lists.needs.length + lists.quiet.length + lists.changes.length
  if (total > MAX_RUN_NAMES) wrong(at, `must hold at most ${MAX_RUN_NAMES} names in all in needs, quiet and changes, found ${total}`)
  const both = lists.quiet.find((name) => lists.changes.includes(name))
  if (both !== undefined) wrong(`${at}.changes`, `${JSON.stringify(both)} is in both quiet and changes`)
}

/** True when `value` is a --cpu value of `broker.mjs run` (`<min>` or `<min>-<max>`, from 1) or the share `half-3/4`. */
function isCpuValue(value) {
  if (value === CPU_SHARE) return true
  const match = typeof value === 'string' ? CPU_VALUE.exec(value) : null
  return match !== null && Number(match[1]) >= 1 && Number(match[2] ?? match[1]) >= Number(match[1])
}

/**
 * null when `value` is a pattern of sizeLimit.include: a path pattern, in which a `{a,b}` group of 2 or more names (none
 * empty, none holding `/`) stands for each of them, at most 64 forms; each form must be a good path pattern.
 */
function includePatternProblem(value) {
  if (typeof value !== 'string') return 'must be text'
  if ([...value].length > MAX_PATTERN_LENGTH) return `must have 1 to ${MAX_PATTERN_LENGTH} characters`
  let forms = ['']
  for (const [i, part] of value.split(/(\{[^{}]*\})/).entries()) {
    const names = i % 2 === 0 ? [part] : part.slice(1, -1).split(',')
    if (i % 2 === 1 && (names.length < 2 || names.some((name) => name === '' || name.includes('/')))) {
      return 'must hold a {a,b} group with 2 or more names, none empty and none holding /'
    }
    forms = forms.flatMap((form) => names.map((name) => form + name))
    if (forms.length > MAX_BRACE_FORMS) return `must stand for at most ${MAX_BRACE_FORMS} patterns, with its {a,b} groups`
  }
  for (const form of forms) {
    const problem = pathPatternProblem(form)
    if (problem) return problem
  }
  return null
}

/** A list at `at`, of `min` to 100 patterns that `problemOf` checks; true when the list was good. */
function patternList(value, at, [min, max], problemOf, wrong) {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    wrong(at, `must be a list of ${min} to ${max} path patterns, ${sizeOf(value)}`)
    return false
  }
  let good = true
  value.forEach((pattern, i) => {
    const problem = isText(pattern) ? problemOf(pattern) : 'must be text, not blank'
    if (problem) {
      good = false
      wrong(`${at}[${i}]`, `${problem}, ${found(pattern)}`)
    }
  })
  return good
}

/** broker.stacks.names and broker.stacks.ports (kit 1.9.2), each put in `into` only when set and good. */
function readStackPool(stacks, into, wrong) {
  if (has(stacks, 'names')) {
    const names = stacks.names
    const bad = !Array.isArray(names) || names.length < 1 || names.length > MAX_STACKS
    const badName = bad ? -1 : names.findIndex((name) => typeof name !== 'string' || !STACK_NAME.test(name))
    if (bad) wrong('broker.stacks.names', `must be a list of 1 to ${MAX_STACKS} stack names, ${sizeOf(names)}`)
    else if (badName >= 0) wrong(`broker.stacks.names[${badName}]`, `must be a letter then up to 31 letters, digits, _ or -, ${found(names[badName])}`)
    else if (!names.every((name, i) => name === `${names[0].replace(/1$/, '')}${i + 1}`) || !names[0].endsWith('1')) {
      wrong('broker.stacks.names', `must be one prefix and its numbers from 1 in order, so SAEN_STACK_ID n is the n-th (t1, t2, ...), ${found(names.join(','))}`)
    }
    else if (into.max !== 'auto' && names.length > into.max) wrong('broker.stacks.names', `must not name more stacks than max (${into.max}), found ${names.length}`)
    else into.names = [...names]
  }
  readWhole(stacks, 'broker.stacks', ['ports'], [1, MAX_STACK_PORTS], into, wrong)
  readFlag(stacks, 'broker.stacks', 'sharedNetwork', into, wrong) // kit 1.9.5 (story 116.6): broker-names.mjs STACK-BOUND
  if (has(stacks, 'oldLeases')) {
    const path = stacks.oldLeases
    const good = isText(path) && path.length <= 400 && path.includes('{stack}') && /^(\/|~\/)/.test(path) && !/[\u0000-\u001f]/.test(path) &&
      !path.split('/').includes('..')
    if (good) into.oldLeases = path
    else wrong('broker.stacks.oldLeases', `must be a path of up to 400 characters that starts with / or ~/, holds {stack} and no .. part, ${found(path)}`)
  }
}

/** Checks the broker keys of 1.8.0 (the others are read with the 1.7.0 ones), and puts each good value in `settings`. */
function readBroker18(broker, settings, wrong) {
  const out = settings.broker

  const stacks = subObject(broker, 'stacks', 'broker.stacks', ['min', 'max', 'idleStopMin', 'lean', 'names', 'ports', 'oldLeases', 'sharedNetwork'], wrong)
  readWhole(stacks, 'broker.stacks', ['min'], [0, MAX_STACKS], out.stacks, wrong)
  readWhole(stacks, 'broker.stacks', ['idleStopMin'], [1, MAX_MINUTES], out.stacks, wrong)
  readFlag(stacks, 'broker.stacks', 'lean', out.stacks, wrong)
  if (has(stacks, 'max')) {
    const value = stacks.max
    if (value === 'auto') out.stacks.max = value
    else if (!isIntIn(value, 1, MAX_STACKS)) wrong('broker.stacks.max', `must be "auto" or a whole number from 1 to ${MAX_STACKS}, ${found(value)}`)
    else if (value < out.stacks.min) wrong('broker.stacks.max', `must not be under min (${out.stacks.min}), ${found(value)}`)
    else out.stacks.max = value
  }
  readStackPool(stacks, out.stacks, wrong) // kit 1.9.2 (story 113.7): kept out of the defaults, so a repo without them reads as before

  const idle = subObject(broker, 'idle', 'broker.idle', ['reportMin', 'stopMin'], wrong)
  readWhole(idle, 'broker.idle', ['reportMin', 'stopMin'], [1, MAX_MINUTES], out.idle, wrong)
  // a key that is bad was not stored, so it still has its default: only a value that was read is compared
  const read = (key) => !has(idle, key) || out.idle[key] === idle[key]
  if (read('reportMin') && read('stopMin') && out.idle.stopMin <= out.idle.reportMin) {
    const how = has(idle, 'stopMin') ? '' : ' (not set: the default)'
    wrong('broker.idle.stopMin', `must be above reportMin (${out.idle.reportMin}), found ${out.idle.stopMin}${how}`)
  }

  if (has(broker, 'maxWall')) {
    const value = broker.maxWall
    if (!isObject(value)) {
      wrong('broker.maxWall', `must be an object whose keys are ${RUN_CLASSES.join(', ')}, ${found(value)}`)
    } else {
      for (const name of Object.keys(value)) {
        const at = `broker.maxWall.${name}`
        if (!RUN_CLASSES.includes(name)) wrong(at, `unknown class; maxWall can hold ${RUN_CLASSES.join(', ')}`)
        else if (isIntIn(value[name], 1, MAX_WALL_MINUTES)) out.maxWall[name] = value[name]
        else wrong(at, `must be a whole number of minutes from 1 to ${MAX_WALL_MINUTES}, ${found(value[name])}`)
      }
    }
  }

  const psi = subObject(broker, 'psi', 'broker.psi', ['holdAvg10', 'disturbAvg10'], wrong)
  for (const key of ['holdAvg10', 'disturbAvg10']) {
    if (!has(psi, key)) continue
    if (isNumberUpTo(psi[key], MAX_PERCENT)) out.psi[key] = psi[key]
    else wrong(`broker.psi.${key}`, `must be a number above 0 and at most ${MAX_PERCENT}, ${found(psi[key])}`)
  }

  if (has(broker, 'commands')) {
    const value = broker.commands
    if (!Array.isArray(value) || value.length > MAX_BROKER_COMMANDS) {
      wrong('broker.commands', `must be a list of at most ${MAX_BROKER_COMMANDS} entries, ${sizeOf(value)}`)
    } else {
      value.forEach((item, i) => checkBrokerCommand(item, `broker.commands[${i}]`, wrong))
      out.commands = value
    }
  }

  const classCpu = subObject(broker, 'classCpu', 'broker.classCpu', ['final', 'release'], wrong)
  for (const key of ['final', 'release']) {
    if (!has(classCpu, key)) continue
    if (isCpuValue(classCpu[key])) out.classCpu[key] = classCpu[key]
    else {
      const rule = `must be "${CPU_SHARE}" or a --cpu value (<min> or <min>-<max>, whole numbers from 1 to ${MAX_CPU}, max not under min)`
      wrong(`broker.classCpu.${key}`, `${rule}, ${found(classCpu[key])}`)
    }
  }

  if (has(broker, 'ports')) { // kit 1.8.4
    const match = typeof broker.ports === 'string' ? PORT_RANGE.exec(broker.ports) : null
    const [from, to] = match === null ? [0, 0] : [Number(match[1]), Number(match[2])]
    if (from >= 1024 && to <= 65535 && from <= to && to - from < 4096) out.ports = broker.ports
    else wrong('broker.ports', `must be "<from>-<to>": whole numbers from 1024 to 65535, from not over to, at most 4096 ports, ${found(broker.ports)}`)
  }
  if (has(broker, 'lend')) { // kit 1.9.1
    if (broker.lend === 'on' || broker.lend === 'off') out.lend = broker.lend
    else wrong('broker.lend', `must be on or off, ${found(broker.lend)}`)
  }
  if (has(broker, 'shared')) { // kit 1.9.2: services that are one by design, never a lock
    const names = broker.shared
    const good = Array.isArray(names) && names.length >= 1 && names.length <= MAX_SHARED && names.every((name) => typeof name === 'string' && RUN_NAME.test(name) && name !== 'stack') && new Set(names).size === names.length
    if (good) out.shared = [...names]
    else wrong('broker.shared', `must be a list of 1 to ${MAX_SHARED} names (a-z, 0-9 and -, 1 to 32), not stack, none twice, ${found(names)}`)
  }
  if (has(broker, 'portBlock')) { // kit 1.9.2: a run's port block
    if (isIntIn(broker.portBlock, 1, MAX_PORT_BLOCK)) out.portBlock = broker.portBlock
    else wrong('broker.portBlock', `must be a whole number from 1 to ${MAX_PORT_BLOCK}, ${found(broker.portBlock)}`)
  }
  if (has(broker, 'starveMinutes')) { // kit 1.9.5 (story 116.16): broker.mjs AGED GRANT
    if (isIntIn(broker.starveMinutes, 1, 60)) out.starveMinutes = broker.starveMinutes
    else wrong('broker.starveMinutes', `must be a whole number from 1 to 60, ${found(broker.starveMinutes)}`)
  }
}

/** Checks tokenWeights: at most 16 model name parts, each with exactly { in, out, cacheRead, cacheWrite } from 0 to 1000. */
function readTokenWeights(value, settings, wrong) {
  if (!isObject(value)) return wrong('tokenWeights', `must be an object of model name parts, ${found(value)}`)
  const names = Object.keys(value)
  if (names.length > MAX_WEIGHT_MODELS) wrong('tokenWeights', `must hold at most ${MAX_WEIGHT_MODELS} model name parts, found ${names.length}`)
  for (const name of names) {
    const at = `tokenWeights.${name}`
    if (!MODEL_PART.test(name)) {
      wrong(at, 'a model name part is 1 to 32 of a-z, 0-9, . and -')
      continue
    }
    const weight = value[name]
    if (!isObject(weight)) {
      wrong(at, `must be { ${WEIGHT_FIELDS.join(', ')} }, ${found(weight)}`)
      continue
    }
    for (const key of Object.keys(weight)) {
      if (!WEIGHT_FIELDS.includes(key)) wrong(`${at}.${key}`, `unknown key; a weight holds ${WEIGHT_FIELDS.join(', ')}`)
    }
    const good = {}
    for (const field of WEIGHT_FIELDS) {
      const number = has(weight, field) ? weight[field] : undefined
      if (typeof number === 'number' && Number.isFinite(number) && number >= 0 && number <= MAX_WEIGHT) good[field] = number
      else wrong(`${at}.${field}`, `must be a number from 0 to ${MAX_WEIGHT}, ${found(number)}`)
    }
    settings.tokenWeights[name] = good
  }
}

/** Checks the keys of kit 1.8.0 (see the top of this file), and puts each good value in `settings`. */
function readKeys18(file, groups, settings, wrong) {
  readBroker18(groups.broker, settings, wrong)

  // reviewTiers
  for (const key of ['tierA', 'rules']) {
    const at = `reviewTiers.${key}`
    if (!has(groups.reviewTiers, key)) continue
    const value = groups.reviewTiers[key]
    if (patternList(value, at, [0, MAX_PATTERNS], pathPatternProblem, wrong)) settings.reviewTiers[key] = value
  }

  // sizeLimit
  const size = groups.sizeLimit
  if (has(size, 'lines')) {
    const value = size.lines
    if (value === null || isIntIn(value, 1, MAX_SIZE_LINES)) settings.sizeLimit.lines = value
    else wrong('sizeLimit.lines', `must be null or a whole number from 1 to ${MAX_SIZE_LINES}, ${found(value)}`)
  }
  if (has(size, 'warnAt')) {
    if (isNumberUpTo(size.warnAt, 1)) settings.sizeLimit.warnAt = size.warnAt
    else wrong('sizeLimit.warnAt', `must be a number above 0 and at most 1, ${found(size.warnAt)}`)
  }
  if (has(size, 'include')) {
    if (patternList(size.include, 'sizeLimit.include', [1, MAX_PATTERNS], includePatternProblem, wrong)) settings.sizeLimit.include = size.include
  }
  if (has(size, 'baseline')) {
    const problem = isText(size.baseline) ? onePathProblem(size.baseline) : 'must be text, not blank'
    if (problem) wrong('sizeLimit.baseline', `${problem}, ${found(size.baseline)}`)
    else settings.sizeLimit.baseline = size.baseline
  }

  // kitFeedback: `ask` of 1.7.0 and before is gone (ruling R19)
  if (has(file, 'kitFeedback')) {
    const value = file.kitFeedback
    if (FEEDBACK_MODES.includes(value)) settings.kitFeedback = value
    else wrong('kitFeedback', `must be off, draft-only or form${value === 'ask' ? ' ("ask" is gone)' : ''}, ${found(value)}`)
  }

  // watchman
  const watchman = groups.watchman
  readFlag(watchman, 'watchman', 'enabled', settings.watchman, wrong)
  readWhole(watchman, 'watchman', ['everyMin'], [1, MAX_MINUTES], settings.watchman, wrong)
  if (has(watchman, 'fix')) {
    if (WATCHMAN_FIX.includes(watchman.fix)) settings.watchman.fix = watchman.fix
    else wrong('watchman.fix', `must be kit-owned, off or all, ${found(watchman.fix)}`)
  }
  if (has(watchman, 'notify')) { // kit 1.9.5: absent when not set
    if (watchman.notify === 'summary' || watchman.notify === 'off') settings.watchman.notify = watchman.notify
    else wrong('watchman.notify', `must be summary or off, ${found(watchman.notify)}`)
  }

  if (has(file, 'tokenWeights')) readTokenWeights(file.tokenWeights, settings, wrong)
}

// ── the keys of kit 1.8.2 (story 108.1) ──────────────────────────────────────

const CHECK_GATES = ['ready', 'batch', 'pr']
const MAX_TEST_PATTERNS = 50
const TIME_SCALES = ['load', 'fixed']
const MAX_SCALE = 4
const IDLE_MINUTES = [5, 240]
const MAX_DRIFT_ALLOW = 100
/** settings.checks -> the names of the three whose value came from the layers rule (show says so); none: all three. */
const FROM_LAYER = new WeakMap()
/** settings.sessions -> true when the repo's layers hold guard (kit 1.8.3: show says when pair is not enforced). */
const GUARDED = new WeakMap()
const NO_GUARD = ' (not enforced: no guard layer)'
const DRIFT_RULES = ['builder-suite', 'builder-none', 'batch-full', 'approval-per-step', 'ai-trailer', 'attribution']

/** null when `value` is a drift.allow entry, "<path>:<rule id>", otherwise what is wrong with it. */
function driftAllowProblem(value) {
  if (typeof value !== 'string') return 'must be text'
  const at = value.lastIndexOf(':')
  if (at < 1) return 'must be "<path>:<rule id>"'
  if (!DRIFT_RULES.includes(value.slice(at + 1))) return `must end in a rule id: ${DRIFT_RULES.join(', ')}`
  const problem = onePathProblem(value.slice(0, at))
  return problem === null ? null : `its path ${problem}`
}

/** Checks the keys of kit 1.8.2 (see the top of this file), and puts each good value in `settings`. */
function readKeys182(file, groups, settings, wrong) {
  const guard = Array.isArray(file.layers) && file.layers.includes('guard')
  const checks = groups.checks
  FROM_LAYER.set(settings.checks, CHECK_GATES.filter((key) => !has(checks, key)))
  for (const key of CHECK_GATES) settings.checks[key] = guard
  for (const key of CHECK_GATES) readFlag(checks, 'checks', key, settings.checks, wrong)
  if (has(checks, 'testFiles')) {
    const value = checks.testFiles
    const good = patternList(value, 'checks.testFiles', [0, MAX_TEST_PATTERNS], pathPatternProblem, wrong)
    if (good) settings.checks.testFiles = value
  }

  const full = groups.fullCheck
  if (has(full, 'timeScale')) {
    if (TIME_SCALES.includes(full.timeScale)) settings.fullCheck.timeScale = full.timeScale
    else wrong('fullCheck.timeScale', `must be load or fixed, ${found(full.timeScale)}`)
  }
  if (has(full, 'maxScale')) {
    const value = full.maxScale
    const tenths = typeof value === 'number' ? value * 10 : NaN
    const tenth = Math.abs(tenths - Math.round(tenths)) < 1e-9
    if (Number.isFinite(tenths) && value >= 1 && value <= MAX_SCALE && tenth) settings.fullCheck.maxScale = value
    else wrong('fullCheck.maxScale', `must be a number from 1 to ${MAX_SCALE}, one decimal at most, ${found(value)}`)
  }

  readWhole(groups.watchman, 'watchman', ['sessionIdleMinutes'], IDLE_MINUTES, settings.watchman, wrong)
  GUARDED.set(settings.sessions, guard)
  if (has(groups.sessions, 'mode')) {
    const mode = groups.sessions.mode
    if (mode === 'single' || mode === 'pair') settings.sessions.mode = mode
    else wrong('sessions.mode', `must be single or pair, ${found(mode)}`)
  }

  if (has(groups.drift, 'allow')) {
    const value = groups.drift.allow
    if (!Array.isArray(value) || value.length > MAX_DRIFT_ALLOW) {
      wrong('drift.allow', `must be a list of 0 to ${MAX_DRIFT_ALLOW} texts "<path>:<rule id>", ${sizeOf(value)}`)
    } else {
      const problems = value.map(driftAllowProblem)
      problems.forEach((problem, i) => problem && wrong(`drift.allow[${i}]`, `${problem}, ${found(value[i])}`))
      if (problems.every((problem) => problem === null)) settings.drift.allow = value
    }
  }
}

// ── the keys of kit 1.8.5 (story 111.1) ──────────────────────────────────────

const MAX_TARGET_MINUTES = 720
const MAX_MAP_COMMITS = 10000
const MAX_SHARDS = 64
const MAX_ONLY = 64
const SILENCE_REASON = [10, 300]
/** The commands that other kit scripts read and this one does not check. */
const OPEN_COMMANDS = [
  'verifyCommit', 'verifyPr', 'verifyChanged', 'worktreeSetup', 'testGroups', 'testGroup', 'failureList',
  'checksForChange', 'runChecks', 'skipList', 'docCurrency', 'sqlCheck',
]
/** The full names that settingsSilenced may hold: every setting of the kit. */
const SETTING_NAMES = new Set([
  ...Object.entries(GROUPS).flatMap(([group, keys]) => keys.map((key) => `${group}.${key}`)).filter((name) => !['broker.lend', 'broker.shared', 'broker.portBlock', 'drive.maxUsd', 'drive.maxHours', 'watchman.notify', 'broker.starveMinutes', 'fullCheck.splitMinutes', 'guard.editToolOnly', 'checks.worktreeReady'].includes(name) && !/^(?:releaseChecks|failBefore|tools)\./.test(name)), // 1.9.1 to 1.9.8: an older reader calls them unknown
  ...[...FLOOR_CHECKS, ...DB_HOOKS, ...STACK_HOOKS, ...BATCH_COMMANDS.filter((key) => key !== 'ruleUnits'), ...OPEN_COMMANDS].map((key) => `commands.${key}`),
  'standingServices', 'judgeFiles', 'kitFeedback', 'tokenWeights',
])

/** Checks settingsSilenced: the full name of a setting -> the reason the repo does not need it. */
function readSilenced(value, settings, wrong) {
  if (!isObject(value)) return wrong('settingsSilenced', `must be an object, ${found(value)}`)
  const [min, max] = SILENCE_REASON
  for (const [name, reason] of Object.entries(value)) {
    const at = `settingsSilenced.${name}`
    if (!SETTING_NAMES.has(name)) wrong(at, 'no setting of the kit has this name; give its full name, as "commands.failureList"')
    else if (!isPlainText(reason, max) || reason.trim().length < min) {
      wrong(at, `must be a reason of ${min} to ${max} characters, with no control character, ${found(reason)}`)
    } else settings.settingsSilenced[name] = reason
  }
}

/** Checks the keys of kit 1.8.5 (see the top of this file), and puts each good value in `settings`. */
function readKeys185(file, groups, settings, wrong) {
  const commands = isObject(file.commands) ? file.commands : {} // another shape is an error of readNewKeys
  for (const key of BATCH_COMMANDS) {
    if (!has(commands, key)) continue
    const value = commands[key]
    if (!isPlainText(value, MAX_COMMAND_LENGTH) || /\{(?:story|port|stack)\}/.test(value)) {
      const rule = `must be text of 1 to ${MAX_COMMAND_LENGTH} characters, not blank, with no control character, {story}, {port} or {stack}`
      wrong(`commands.${key}`, `${rule}, ${found(value)}`)
    } else settings.commands[key] = value
  }
  if (has(file, 'settingsSilenced')) readSilenced(file.settingsSilenced, settings, wrong)
  const { batchCheck, fullCheck, broker } = groups
  readWhole(batchCheck, 'batchCheck', ['targetMinutes'], [1, MAX_TARGET_MINUTES], settings.batchCheck, wrong)
  readWhole(batchCheck, 'batchCheck', ['mapMaxCommits'], [1, MAX_MAP_COMMITS], settings.batchCheck, wrong)
  readWhole(fullCheck, 'fullCheck', ['minShards', 'cpuPerShard'], [1, MAX_SHARDS], settings.fullCheck, wrong)
  readWhole(fullCheck, 'fullCheck', ['splitMinutes'], [1, MAX_TARGET_MINUTES], settings.fullCheck, wrong) // 1.9.7: only when set
  readWhole(broker, 'broker', ['stackHoldMinutes'], [1, MAX_MINUTES], settings.broker, wrong)
  if (has(fullCheck, 'only')) {
    const value = fullCheck.only
    if (!Array.isArray(value) || value.length > MAX_ONLY) {
      wrong('fullCheck.only', `must be a list of 0 to ${MAX_ONLY} command patterns, ${sizeOf(value)}`)
    } else {
      const problems = value.map(commandPatternProblem)
      problems.forEach((problem, i) => problem && wrong(`fullCheck.only[${i}]`, `${problem}, ${found(value[i])}`))
      if (problems.every((problem) => problem === null)) settings.fullCheck.only = value
    }
  }
}

// ── riskyPaths (kit 1.9.0, story 112.20, ruling R27) ──
const RISKY_KEYS = ['money', 'permissions', 'auth', 'user data', 'untrusted input', 'migration']
const MAX_RISKY = 50
/** Checks riskyPaths: an object of RISKY_KEYS -> 1 to 50 repo-relative globs. */
function readRiskyPaths(value, settings, wrong) {
  if (!isObject(value)) return wrong('riskyPaths', `must be an object, ${found(value)}`)
  const out = {}
  let good = true
  for (const [key, list] of Object.entries(value)) {
    const at = `riskyPaths.${key}`
    if (!RISKY_KEYS.includes(key)) {
      good = false
      wrong(at, `unknown key; the keys are ${RISKY_KEYS.join(', ')}`)
    } else if (patternList(list, at, [1, MAX_RISKY], pathPatternProblem, wrong)) out[key] = list
    else good = false
  }
  if (good) settings.riskyPaths = out
}

// ── the keys of kit 1.8.8 (story 112.3, ruling R9) ──
const MAX_REMIND_AT = 10_000_000
/** The 1.8.8 keys: each good value goes in `settings`. */
function readKeys188(file, groups, settings, wrong) {
  const units = file.unitsBeforeReady
  if (typeof units === 'boolean') settings.checks.unitsBeforeReady = units
  else if (units !== undefined) wrong('unitsBeforeReady', `must be true or false, ${found(units)}`)
  if (has(file, 'riskyPaths')) readRiskyPaths(file.riskyPaths, settings, wrong)
  if (has(file, 'batchWorkers')) {
    if (isIntIn(file.batchWorkers, 1, MAX_SHARDS)) settings.checks.batchWorkers = file.batchWorkers
    else wrong('batchWorkers', `must be a whole number from 1 to ${MAX_SHARDS}, ${found(file.batchWorkers)}`)
  }
  if (has(groups.guard, 'warnAt')) {
    if (isNumberUpTo(groups.guard.warnAt, 1)) settings.guard.warnAt = groups.guard.warnAt
    else wrong('guard.warnAt', `must be a number above 0 and at most 1, ${found(groups.guard.warnAt)}`)
  }
  readWhole(groups.context, 'context', ['remindAt'], [1000, MAX_REMIND_AT], settings.context, wrong)
  readFlag(groups.alerts, 'alerts', 'ownerPush', settings.alerts, wrong)
  if (Object.keys(groups.drive).length > 0) settings.drive = {} // kit 1.9.2: absent when not set
  readWhole(groups.drive, 'drive', ['maxUsd'], [1, 100000], settings.drive, wrong)
  readWhole(groups.drive, 'drive', ['maxHours'], [1, 720], settings.drive, wrong)
}

// ── the keys of kit 1.9.8 (story 119.1) ──
const ROUTE = /^(?:route|flow|screen|device):[\x20-\x7b\x7d\x7e]{1,120}$/
function readKeys198(file, { releaseChecks: rc, guard, failBefore, checks, tools }, settings, wrong) {
  const routes = isObject(rc.routeMap) ? Object.entries(rc.routeMap) : []
  if (has(rc, 'routeMap') && !isIntIn(routes.length, 1, 200)) wrong('releaseChecks.routeMap', `must be an object of 1 to 200 path patterns, ${found(rc.routeMap)}`)
  for (const [path, names] of routes) {
    const bad = pathPatternProblem(path) ?? (Array.isArray(names) && isIntIn(names.length, 1, 50) && names.every((n) => ROUTE.test(String(n)) && typeof n === 'string') ? null : 'must map to 1 to 50 names <route|flow|screen|device>:<1 to 120 of ASCII 32-126 but |>')
    if (bad) wrong(`releaseChecks.routeMap.${path}`, bad)
  }
  if (routes.length > 0) settings.releaseChecks = { routeMap: rc.routeMap }
  const bad = has(rc, 'branch') && (branchPatternProblem(rc.branch) ?? (rc.branch.split('*').length > 2 ? 'must hold at most one *' : null))
  if (bad) wrong('releaseChecks.branch', `${bad}, ${found(rc.branch)}`)
  else if (has(rc, 'branch')) (settings.releaseChecks ??= {}).branch = rc.branch
  const run = file.mainRun
  const keys = isObject(run) ? Object.keys(run).sort().join() : null
  const idle = keys === 'idle' && isObject(run.idle) ? run.idle : {}
  const time = /^(maxLoad,)?window$/.test(keys) && WINDOW.exec(String(run.window))
  if (Object.keys(idle).sort().join() === 'maxLoadShare,minutes' && isIntIn(idle.minutes, 5, 720) && isNumberUpTo(idle.maxLoadShare, 1)) {
    settings.mainRun = { idle: { minutes: idle.minutes, maxLoadShare: idle.maxLoadShare } }
  } else if (time && time[1] + time[2] !== time[3] + time[4] && (!has(run, 'maxLoad') || isNumberUpTo(run.maxLoad, MAX_LOAD))) {
    settings.mainRun = { window: run.window, maxLoad: run.maxLoad ?? 0.5 }
  } else if (run === 'off') settings.mainRun = run
  else if (has(file, 'mainRun')) wrong('mainRun', `must be "off", { "window", "maxLoad"? } or { "idle": { "minutes", "maxLoadShare" } } (settings-release.md), ${found(run)}`)
  if (has(guard, 'editToolOnly') && patternList(guard.editToolOnly, 'guard.editToolOnly', [0, MAX_PATTERNS], pathPatternProblem, wrong)) settings.guard.editToolOnly = guard.editToolOnly
  if (has(failBefore, 'fileMinutes')) readWhole(failBefore, 'failBefore', ['fileMinutes'], [1, 120], (settings.failBefore = {}), wrong)
  readFlag(checks, 'checks', 'worktreeReady', settings.checks, wrong) // 119.15: in the settings only when set
  const python = tools.python
  if (typeof python === 'string' && (/^[A-Za-z0-9._-]{1,200}$/.test(python) || (/^\/.{0,199}$/s.test(python) && !HIDDEN.test(python)))) settings.tools = { python }
  else if (has(tools, 'python')) wrong('tools.python', `must be a path starting with / or one command word of a-z A-Z 0-9 . _ -, 1 to 200 characters, ${found(python)}`)
}

/** `show` lines of the 1.8.5 and 1.8.8 keys that are not the default. */
function lines185(settings) {
  const normal = defaults()
  const one = (group, key) => {
    const value = settings[group][key]
    if (JSON.stringify(value) === JSON.stringify(normal[group][key])) return []
    return [`${group}.${key}: ${safeText(typeof value === 'string' ? value : JSON.stringify(value))}`]
  }
  return [
    ...BATCH_COMMANDS.flatMap((key) => one('commands', key)),
    ...['targetMinutes', 'mapMaxCommits'].flatMap((key) => one('batchCheck', key)),
    ...['minShards', 'cpuPerShard', 'only'].flatMap((key) => one('fullCheck', key)),
    ...one('broker', 'stackHoldMinutes'),
    ...one('broker', 'starveMinutes'), // kit 1.9.5: only when set
    ...one('fullCheck', 'splitMinutes'), // kit 1.9.7: only when set
    ...one('checks', 'batchWorkers').map((line) => line.slice(7)),
    ...one('checks', 'unitsBeforeReady'),
    ...[['guard', 'warnAt'], ['context', 'remindAt'], ['alerts', 'ownerPush'], ['watchman', 'notify']]
      .flatMap(([group, key]) => one(group, key)),
    ...(Object.keys(settings.riskyPaths).length === 0 ? [] : [`riskyPaths: ${safeText(JSON.stringify(settings.riskyPaths))}`]),
    ...Object.entries(settings.settingsSilenced).map(([name, reason]) => `settingsSilenced.${name}: ${safeText(reason)}`),
  ]
}

/** The line of `show` for sessions.mode (kit 1.8.3). */
const sessionsLine = (sessions) =>
  `sessions.mode: ${sessions.mode}${sessions.mode === 'pair' && !GUARDED.get(sessions) ? NO_GUARD : ''}`

/** The line of `show` for checks.ready, checks.batch and checks.pr. */
function checksLine(checks) {
  const fromLayer = FROM_LAYER.get(checks) ?? CHECK_GATES
  const said = ' (default: guard layer)'
  const all = fromLayer.length === CHECK_GATES.length
  const mark = (key) => (!all && fromLayer.includes(key) ? said : '')
  const parts = CHECK_GATES.map((key) => `${key} ${checks[key] ? 'on' : 'off'}${mark(key)}`)
  return `checks: ${parts.join(', ')}${all ? said : ''}`
}

// ── the keys of kit 1.8.1 (story 107.1) ──────────

const STORY_BRANCH = 'story/{story}-*'

/**
 * The approvals group as a committed file holds it: { since, storyBranch, errors }, each value its default when it is
 * bad. A missing group is empty with no error; a group that is not an object and a key it may not hold are errors, as
 * the settings reader reports them (review B L9). approvals.mjs reads the default ref's copy through this, so the gate
 * and `opt-in` agree: with an error the gate refuses, it does not read the group as empty.
 */
export function approvalSettings(group) {
  const out = approvalValues(group)
  if (group === undefined) return out
  if (!isObject(group)) out.errors.push(`approvals: must be an object, ${found(group)}`)
  else {
    const known = GROUPS.approvals
    for (const key of Object.keys(group)) {
      if (!known.includes(key)) out.errors.push(`approvals.${key}: unknown key; approvals can hold ${known.join(', ')}`)
    }
  }
  return out
}

/** The values of an approvals group (an object; anything else reads as empty) and the errors in them. */
function approvalValues(group) {
  const out = { since: null, storyBranch: STORY_BRANCH, errors: [] }
  if (!isObject(group)) return out
  if (has(group, 'since')) {
    if (isRealDate(group.since)) out.since = group.since
    else out.errors.push(`approvals.since: must be a real date, YYYY-MM-DD, ${found(group.since)}`)
  }
  if (has(group, 'storyBranch')) {
    const value = group.storyBranch
    const once = typeof value === 'string' && value.split('{story}').length === 2
    const problem = once ? branchPatternProblem(value.replace('{story}', '1.1')) : 'must hold {story} exactly once'
    if (problem) out.errors.push(`approvals.storyBranch: ${problem}, ${found(value)}`)
    else out.storyBranch = value
  }
  return out
}

/** Checks one exception to the quality floor: exactly { reason, approvedBy, date, reviewBy }. */
function checkException(exception, at, wrong) {
  if (!isObject(exception)) {
    wrong(at, `must be { "reason", "approvedBy", "date", "reviewBy" }, ${found(exception)}`)
    return
  }
  const fields = [...Object.keys(EXCEPTION_FIELDS), 'date', 'reviewBy']
  for (const key of Object.keys(exception)) {
    if (!fields.includes(key)) wrong(`${at}.${key}`, `unknown key; an exception holds ${fields.join(', ')}`)
  }
  const own = (key) => (has(exception, key) ? exception[key] : undefined)
  for (const [key, max] of Object.entries(EXCEPTION_FIELDS)) {
    if (!isPlainText(own(key), max)) {
      wrong(`${at}.${key}`, `must be text of 1 to ${max} characters, not blank, with no control character, ${found(own(key))}`)
    }
  }
  for (const key of ['date', 'reviewBy']) {
    if (!isRealDate(own(key))) wrong(`${at}.${key}`, `must be a real date, YYYY-MM-DD, ${found(own(key))}`)
  }
  if (isRealDate(own('date')) && isRealDate(own('reviewBy')) && own('reviewBy') < own('date')) {
    wrong(`${at}.reviewBy`, `must not be before date (${own('date')}), ${found(own('reviewBy'))}`)
  }
}

function checkService(service, at, wrong) {
  if (!isObject(service)) {
    wrong(at, `must be an object, ${found(service)}`)
    return
  }
  for (const key of Object.keys(service)) {
    if (!['port', 'name', 'stack'].includes(key)) wrong(`${at}.${key}`, 'unknown key; a service can hold port, name, stack')
  }
  const own = (key) => (has(service, key) ? service[key] : undefined)
  if (!isWholeNumber(own('port'), 65535)) wrong(`${at}.port`, `must be a whole number from 1 to 65535, ${found(own('port'))}`)
  if (!isText(own('name'))) wrong(`${at}.name`, `must be text that is not blank, ${found(own('name'))}`)
  // test() would turn a number or a list into text, so the type is checked first
  if (has(service, 'stack') && !(typeof service.stack === 'string' && STACK_ID.test(service.stack))) {
    const rule = 'must be a stack id (1 to 64 ASCII letters, digits, _ . or -, the first one a letter or a digit)'
    wrong(`${at}.stack`, `${rule}, ${found(service.stack)}`)
  }
}

// ── where the settings come from ─────────────────────────────────────────────

const NO_REPO = 'the working folder is not in a git repo with a work tree'
const unsure = (why) => new SettingsError(`cannot be sure which git repo this is: ${why}`)

/** The bytes as text. Bytes that are not UTF-8 throw: as text, they could name another folder. */
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
const realPath = (path) => utf8(realpathSync.native(path, 'buffer'))

/** True when `folder` has a `.git` of any kind. Only "there is none" is false: any other error throws. */
function hasGitEntry(folder) {
  try {
    lstatSync(join(folder, '.git'))
    return true
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

/** The git folder that the `.git` of `top` leads to, worked out as git does it but without git. */
function gitFolder(top) {
  const entry = join(top, '.git')
  const stat = statSync(entry) // the end of a link
  let path = entry
  if (!stat.isDirectory()) {
    // the type is checked first, because reading a pipe would wait
    const text = stat.isFile() && stat.size <= MAX_GIT_FILE_BYTES ? utf8(readFileSync(entry)) : ''
    if (!text.startsWith('gitdir: ')) throw unsure(`${entry} is not a folder, or a file that names one`)
    path = text.slice('gitdir: '.length).replace(/[\r\n]+$/, '')
    // not join(), which would remove `link/..` without following the link
    if (!isAbsolute(path)) path = `${top}/${path}`
  }
  const gitDir = realPath(path)
  if (gitDir !== entry && relative(top, gitDir).split(sep)[0] !== '..') {
    throw unsure(`${entry} leads to ${gitDir}, which is inside the work tree, where a commit can change it`)
  }
  return gitDir
}

/** The result of findTop and openRepo when something was thrown. A bad `cwd` object can make node throw anything. */
function refused(thrown) {
  let known = unsure('an unknown error')
  try {
    if (thrown instanceof SettingsError) known = thrown
    else if (thrown instanceof Error) known = unsure(thrown.message)
  } catch {
    // what was thrown cannot even be read
  }
  return { ok: false, error: safeText(known.message), top: null, gitDir: null }
}

/** The top folder of the repo that `cwd` is in, and its git folder: steps 1 and 2 of WHICH REPO. It never throws. */
export function findTop(cwd) {
  try {
    let folder = realPath(cwd ?? '.')
    let from = null
    while (!hasGitEntry(folder)) {
      from = folder
      folder = dirname(folder)
      if (folder === from) throw new SettingsError(`${NO_REPO}: no folder from it up to the root has a .git`)
    }
    if (from === join(folder, '.git')) throw new SettingsError(`${NO_REPO}: it is in ${from}`)
    return { ok: true, error: null, top: folder, gitDir: gitFolder(folder) }
  } catch (error) {
    return refused(error)
  }
}

/**
 * The options that every git command needs. From git 2.38 on, this one refuses a bare repo that git finds by
 * itself; an older git ignores it.
 */
export const SAFE_GIT = Object.freeze(['-c', 'safe.bareRepository=explicit'])

/** A new environment without the caller's GIT_* variables (they can name another repo), and then `extra`. */
export function gitEnv(extra) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  return { ...env, ...extra }
}

/**
 * Runs git in `top`, the folder that findTop gave: there, git finds the `.git` before it looks at any other
 * repo. git gets no replace refs, and has no way to reach another repo, so a partial clone does not fetch.
 */
function git(top, args) {
  const result = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: MAX_BYTES,
    timeout: GIT_TIMEOUT_MS,
  })
  if (result.error && result.error.code === 'ENOBUFS') throw new SettingsError(`${FILE} is larger than ${MAX_BYTES} bytes`)
  if (result.error) throw new SettingsError(`cannot run git in ${top}: ${result.error.message}`)
  return { ok: result.status === 0, stdout: result.stdout, stderr: result.stderr.toString('utf8') }
}

/**
 * The repo that `cwd` is in, once git's own answers are the same git folder and the same work tree: steps 1 to 4
 * of WHICH REPO. It never throws.
 */
export function openRepo(cwd) {
  const found = findTop(cwd)
  if (!found.ok) return found
  const { top, gitDir } = found
  try {
    // git goes on looking when a `.git` is not a repo, and config can name another work tree
    for (const [option, what, expected] of [
      ['--absolute-git-dir', 'git folder', gitDir],
      ['--show-toplevel', 'work tree', top],
    ]) {
      const answer = git(top, ['rev-parse', option])
      if (!answer.ok) throw new SettingsError(`${NO_REPO}: git cannot use ${top}`)
      let path = null
      try {
        path = realPath(answer.stdout.subarray(0, -1)) // without git's line break; a name can end in one too
      } catch {
        // git's answer is not a path that is there, so it is not the one expected
      }
      if (path !== expected) throw unsure(`git does not say that its ${what} is ${expected}`)
    }
    return found
  } catch (error) {
    return refused(error)
  }
}

/** The top folder that openRepo gives. */
function repoTop(cwd) {
  const { ok, error, top } = openRepo(cwd)
  if (!ok) throw new SettingsError(error)
  return top
}

const isMissing = (error) => error.code === 'ENOENT' || error.code === 'ENOTDIR'

/** The bytes of the file on disk. */
function workTreeBytes(cwd, file = FILE) {
  const top = repoTop(cwd)
  const path = join(top, file)
  let fd
  try {
    if (lstatSync(join(top, '.saen')).isSymbolicLink()) throw new SettingsError(`${file} is behind a symbolic link`)
    // O_NOFOLLOW refuses a link even when one takes the file's place now; O_NONBLOCK never waits on a pipe
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new SettingsError(`${file} is not a regular file`)
    if (stat.size > MAX_BYTES) throw new SettingsError(`${file} is larger than ${MAX_BYTES} bytes`)
    return readFileSync(fd)
  } catch (error) {
    if (error instanceof SettingsError) throw error
    if (isMissing(error)) throw new SettingsError(`${file} is missing`)
    if (error.code === 'ELOOP') throw new SettingsError(`${file} is a symbolic link`)
    throw new SettingsError(`${file} cannot be read: ${error.message}`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/**
 * True when `commit`, which is not a full id, is the name of more than one thing. git warns about most of these.
 * It does not when a branch or tag has the name of a short id that fits several objects, or of `git describe`
 * output (which ends in `-g` and a short id): it takes the branch or tag.
 */
function fitsMore(commit, stderr, top) {
  if (/is ambiguous/.test(stderr)) return true
  const name = commit.split(/[~^]|@\{/)[0] // without a suffix such as ~1
  const shortId = /(?:^|-g)([0-9a-f]{4,})$/i.exec(name)
  if (!shortId) return false
  const ref = git(top, ['rev-parse', '--verify', '--quiet', '--symbolic-full-name', name])
  const objects = git(top, ['rev-parse', `--disambiguate=${shortId[1]}`])
  return ref.stdout.length > 0 && objects.stdout.length > 0
}

/** The bytes of one commit's copy of the file. */
function commitBytes(commit, cwd, file = FILE) {
  if (!isCommitName(commit)) throw new SettingsError('the commit name is missing or not safe to hand to git')
  const top = repoTop(cwd)

  // git config can turn off the warning that fitsMore looks for
  const parsed = git(top, ['-c', 'core.warnAmbiguousRefs=true', 'rev-parse', '--verify', `${commit}^{commit}`])
  const id = parsed.stdout.toString('utf8').trim()
  if (!parsed.ok || !/^[0-9a-f]{40,64}$/.test(id)) throw new SettingsError(`${commit} is not a known commit`)
  // a full id always means that object, whatever a branch is called
  if (commit.toLowerCase() !== id && fitsMore(commit, parsed.stderr, top)) {
    throw new SettingsError(`${commit} is the name of more than one thing; give the commit's full id`)
  }

  const entry = (path) => {
    const listed = git(top, ['ls-tree', '-z', '--full-tree', id, '--', path])
    if (!listed.ok) throw new SettingsError(`${file} cannot be read in ${commit}`)
    const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t([^\0]*)\0$/.exec(listed.stdout.toString('utf8'))
    return match && match[4] === path ? { mode: match[1], id: match[3] } : null
  }
  const folder = entry('.saen')
  if (folder && folder.mode === '120000') throw new SettingsError(`${file} is behind a symbolic link in ${commit}`)
  const found = entry(file)
  if (!found) throw new SettingsError(`${file} is missing in ${commit}`)
  if (found.mode === '120000') throw new SettingsError(`${file} is a symbolic link in ${commit}`)
  if (found.mode !== '100644' && found.mode !== '100755') {
    throw new SettingsError(`${file} is not a regular file in ${commit}`)
  }

  const blob = git(top, ['cat-file', 'blob', found.id])
  if (!blob.ok) throw new SettingsError(`${file} cannot be read in ${commit}`)
  return blob.stdout
}

// ── the reader ───────────────────────────────────────────────────────────────

function parse(bytes) {
  let text
  try {
    // ignoreBOM keeps a byte order mark in the text, so JSON.parse refuses it, as it does for today's scripts
    text = utf8(bytes)
  } catch {
    throw new SettingsError(`${FILE} is not valid UTF-8`)
  }
  let file
  try {
    file = JSON.parse(text)
  } catch (error) {
    throw new SettingsError(`${FILE} is not valid JSON: ${error.message}`)
  }
  if (!isObject(file)) throw new SettingsError(`${FILE} must be a JSON object, ${found(file)}`)
  return { file, repeated: repeatedKey(text) }
}

/** Any error, even one nobody thought of, gives the defaults: every switch off. */
function read(getBytes) {
  const errors = []
  try {
    const { file, repeated } = parse(getBytes())
    if (repeated !== null) errors.push(`${repeated}: the key is there twice`)
    const settings = readKeys(file, errors)
    if (errors.length === 0) return { ok: true, errors, settings }
  } catch (error) {
    errors.push(error instanceof SettingsError ? error.message : `the settings cannot be read: ${error}`)
  }
  return { ok: false, errors: errors.map(safeText), settings: defaults() }
}

/** The settings on disk. `cwd` is any folder of the repo; the default is the working folder. */
export function readWorkTreeSettings(cwd) {
  return read(() => workTreeBytes(cwd))
}

/** One commit's copy of the settings. `cwd` is any folder of the repo; the default is the working folder. */
export function readCommitSettings(commit, cwd) {
  return read(() => commitBytes(commit, cwd))
}

/** git in `top` for readDefaultChecks: a git that cannot run is a failed command. */
const gitText = (top) => (...args) => {
  try {
    const { ok, stdout } = git(top, args)
    return { status: ok ? 0 : 1, stdout: stdout.toString('utf8') }
  } catch {
    return { status: null, stdout: '' }
  }
}

/** The default refs' commits: every remote one that resolves, else local main or master. */
function defaultRefCommits(run) {
  const head = run('symbolic-ref', '-q', 'refs/remotes/origin/HEAD')
  const named = head.status === 0 && /^refs\/remotes\/origin\/\S+$/.test(head.stdout.trim()) ? [head.stdout.trim()] : []
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const r = run('rev-parse', '--verify', '-q', `${ref}^{commit}`)
    return r.status === 0 && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(r.stdout.trim()) ? [r.stdout.trim()] : []
  })
  const remote = resolved([...named, 'refs/remotes/origin/main', 'refs/remotes/origin/master'])
  return remote.length > 0 ? remote : resolved(['refs/heads/main', 'refs/heads/master'])
}

/** riskyPaths of the default refs' committed copies (each key's globs joined across refs): { riskyPaths } or { error }. */
export function readDefaultRiskyPaths(top, run = gitText(top)) {
  const riskyPaths = {}
  for (const commit of defaultRefCommits(run)) {
    if (run('cat-file', '-e', `${commit}:${FILE}`).status !== 0) continue
    const { ok, errors, settings } = readCommitSettings(commit, top)
    if (!ok) return { error: errors.join('; ') }
    for (const [key, list] of Object.entries(settings.riskyPaths)) riskyPaths[key] = [...new Set([...(riskyPaths[key] ?? []), ...list])]
  }
  return { riskyPaths }
}

/** The checks.* settings of the default refs' committed copies. See THE READER. */
export function readDefaultChecks(top, run = gitText(top)) {
  const gates = ['ready', 'batch', 'pr']
  const checks = { ready: false, batch: false, pr: false, testFiles: [] }
  const commits = defaultRefCommits(run)
  const units = [] // off only when every ref with settings says so
  let python // 119.15: tools.python of the first ref that sets it; refs that disagree are in error
  if (commits.length === 0) {
    if (!existsSync(join(top, FILE))) return { checks } // no settings in the work tree either: off
    const tree = readWorkTreeSettings(top)
    const on = !tree.ok || gates.some((key) => tree.settings.checks[key])
    return on ? { error: 'no default branch to read the checks settings from' } : { checks }
  }
  for (const commit of commits) {
    if (run('cat-file', '-e', `${commit}:${FILE}`).status !== 0) continue // no settings there: off
    const { ok, errors, settings } = readCommitSettings(commit, top)
    if (!ok) return { error: errors.join('; ') }
    for (const key of gates) checks[key] ||= settings.checks[key]
    checks.testFiles = [...new Set([...checks.testFiles, ...settings.checks.testFiles])]
    units.push(settings.checks.unitsBeforeReady !== false)
    if (settings.checks.worktreeReady === true) checks.worktreeReady = true // in the result only when on (119.15)
    const own = settings.tools?.python
    if (own !== undefined && python !== undefined && own !== python) return { error: 'tools.python: the default refs disagree' }
    python ??= own
  }
  if (units.length > 0 && !units.includes(true)) checks.unitsBeforeReady = false
  return python === undefined ? { checks } : { checks, tools: { python } }
}

// ── the commands ──────────

function show(settings, listed = false) {
  const list = (value) => (value.length === 0 ? 'none' : safeText(JSON.stringify(value)))
  const text = (value) => (value === null ? 'not set' : safeText(String(value)))
  const { optIn, fullCheck, fixLane, localGate, standingServices, ci, judgeFiles, commands, qualityFloor, deps, nightly, workers, broker, story } = settings
  const { reviewTiers, sizeLimit, kitFeedback, watchman, tokenWeights } = settings
  const flag = (value) => (value ? 'on' : 'off')
  const object = (value) => (Object.keys(value).length === 0 ? 'none' : safeText(JSON.stringify(value)))
  return [
    ...SWITCHES.map((name) => `optIn.${name}: ${optIn[name] ? 'on' : 'off'}`),
    `fullCheck.timeoutMinutes: ${fullCheck.timeoutMinutes}`,
    `fullCheck.memoryMaxGb: ${fullCheck.memoryMaxGb === null ? 'not set' : fullCheck.memoryMaxGb}`,
    `fixLane.riskPaths: ${list(fixLane.riskPaths)}`,
    `localGate.lightBranches: ${list(localGate.lightBranches)}`,
    `localGate.warnMinutes: ${localGate.warnMinutes === null ? 'not set' : localGate.warnMinutes}`,
    `standingServices: ${list(standingServices)}`,
    `ci.expectedChecks: ${list(ci.expectedChecks)}`,
    `judgeFiles: ${list(judgeFiles)}`,
    ...FLOOR_CHECKS.map((name) => `commands.${name}: ${text(commands[name])}`),
    `qualityFloor.exceptions: ${list(Object.keys(qualityFloor.exceptions).length === 0 ? [] : qualityFloor.exceptions)}`,
    `qualityFloor.baselines: ${list(qualityFloor.baselines)}`,
    `deps.approvedFile: ${text(deps.approvedFile)}`,
    `nightly.window: ${text(nightly.window)}`,
    `nightly.maxLoad: ${nightly.maxLoad}`,
    `nightly.turn: ${text(nightly.turn)}`,
    `nightly.branch: ${text(nightly.branch)}`,
    `story.companions: ${list(story.companions)}`,
    `workers.max: ${workers.max}`,
    `workers.maxLoad: ${workers.maxLoad}`,
    `broker.reserveCpu: ${broker.reserveCpu}`,
    `broker.reserveMemGb: ${broker.reserveMemGb}`,
    `broker.caps: ${broker.caps}`,
    `broker.stacks.min: ${broker.stacks.min}`,
    `broker.stacks.max: ${broker.stacks.max}`,
    `broker.stacks.idleStopMin: ${broker.stacks.idleStopMin}`,
    `broker.stacks.lean: ${flag(broker.stacks.lean)}`,
    ...(broker.stacks.names ? [`broker.stacks.names: ${list(broker.stacks.names)}`] : []),
    ...(broker.stacks.ports ? [`broker.stacks.ports: ${broker.stacks.ports}`] : []),
    ...(broker.stacks.oldLeases ? [`broker.stacks.oldLeases: ${safeText(broker.stacks.oldLeases)}`] : []),
    `broker.idle.reportMin: ${broker.idle.reportMin}`,
    `broker.idle.stopMin: ${broker.idle.stopMin}`,
    `broker.maxWall: ${object(broker.maxWall)}`,
    `broker.psi.holdAvg10: ${broker.psi.holdAvg10}`,
    `broker.psi.disturbAvg10: ${broker.psi.disturbAvg10}`,
    `broker.commands: ${list(broker.commands)}`,
    ...STACK_HOOKS.map((name) => `commands.${name}: ${text(commands[name])}`),
    `reviewTiers.tierA: ${list(reviewTiers.tierA)}`,
    `reviewTiers.rules: ${list(reviewTiers.rules)}`,
    `sizeLimit.lines: ${sizeLimit.lines === null ? 'not set' : sizeLimit.lines}`,
    `kitFeedback: ${kitFeedback}`,
    `watchman.enabled: ${flag(watchman.enabled)}`,
    `watchman.everyMin: ${watchman.everyMin}`,
    `watchman.fix: ${watchman.fix}`,
    `tokenWeights: ${object(tokenWeights)}`,
    checksLine(settings.checks),
    `checks.testFiles: ${settings.checks.testFiles.length} patterns`,
    `fullCheck.timeScale: ${fullCheck.timeScale} (max ${fullCheck.maxScale})`,
    `watchman.sessionIdleMinutes: ${watchman.sessionIdleMinutes}`,
    `drift.allow: ${settings.drift.allow.length} entries`,
    sessionsLine(settings.sessions),
    ...lines185(settings),
    approvalsLine(settings.approvals, listed),
  ]
}

/** True when the kit lock beside the settings read (the work tree's, or the commit's) holds `approvalsExempt`. */
function lockListed(commit) {
  try {
    const bytes = commit === null ? workTreeBytes(undefined, LOCK_FILE) : commitBytes(commit, undefined, LOCK_FILE)
    return Array.isArray(JSON.parse(utf8(bytes))?.approvalsExempt)
  } catch {
    return false
  }
}

function approvalsLine({ since, storyBranch }, listed) {
  // L3: what the gate would say: with a list the gate is on, whatever approvals.since says
  const from = listed
    ? "on (the kit lock's list)"
    : since === null
      ? "on when the kit lock holds approvalsExempt, off when it has none (approvals.since not set)"
      : `on from ${since}`
  return `approvals: ${from}; story branches ${safeText(storyBranch)}`
}

function usage(message) {
  process.stderr.write(`opt-in: ${safeText(message)}\n${USAGE}\n`)
  return 2
}

// Returns the exit code. Output is written before returning, and the process ends on its own,
// so nothing written to a pipe is cut short by an early exit.
function main(args) {
  const [command, option, commit] = args
  if (command !== 'show' && command !== 'check') return usage('the command must be show or check')
  if (args.length > 1) {
    if (option !== '--commit' || args.length !== 3) return usage('the only option is --commit <commit>, once, after the command')
    if (!isCommitName(commit)) {
      return usage('the commit must not be empty, start with -, or hold a space or a control character')
    }
  }

  const { ok, errors, settings } = args.length > 1 ? readCommitSettings(commit) : readWorkTreeSettings()
  for (const error of errors) process.stderr.write(`opt-in: ${error}\n`)
  if (!ok) process.stderr.write('opt-in: the settings are in error, so every switch is off\n')
  const listed = command === 'show' && lockListed(args.length > 1 ? commit : null)
  if (command === 'show') process.stdout.write(`${show(settings, listed).join('\n')}\n`)
  else if (ok) process.stdout.write('ok: the settings are good\n')
  return ok ? 0 : 1
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'folder' for `node <folder>`, when the folder's package.json (or index.js)
 * leads to this script; null when it was not started but imported.
 */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    // node names such code `[eval1]`, in the working folder; an imported file has its own name
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    const [, arg] = process.argv
    if (realpathSync(arg) === realpathSync(own)) return 'file'
    // with -e or -p, argv[1] is only the code's first argument, so this script was imported
    const isCode = process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))
    // node starts the file that require() finds for the folder. The folder's own path is not enough to tell:
    // another script in it can be the one that was started, and import this one
    if (isCode || !statSync(arg).isDirectory()) return null
    return realpathSync(createRequire(own).resolve(arg)) === realpathSync(own) ? 'folder' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') process.exitCode = main(process.argv.slice(2))
// doing nothing and exiting 0 would look like good settings
if (started === 'text' || started === 'folder') {
  process.exitCode = usage('start this script from its file, not from a folder, through stdin or with -e')
}
