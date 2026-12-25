# Changelog

All notable changes to `saenlabs-kit` are listed here, newest first. The package version and the kit version
(`kitVersion` in `kit/kit.json`) are always the same number, and a test checks it. Versions follow
[semantic versioning](https://semver.org/).

## 1.9.9

A push of an epic's integration branch or of the release branch now runs as its own command. The guard runs before a
Bash text, so the rule that refuses a `wip` commit on such a push saw only commits that already existed: in a real
session on 1.9.8, `git commit --allow-empty -qm "wip: save" && git push -q origin feature/epic-12-x` was let through and
the `wip` commit reached origin.

Changed:

- A text that pushes an integration or release branch is refused when it also runs, before the push, any git command
  other than `status`, `log`, `diff`, `show`, `add`, `rev-parse` or a `fetch` with no `:`; a git global option other
  than `-C`, `-c`, `--config-env` or `--no-pager` before the push also refuses. A `fetch` passes only when the push
  sends `HEAD` or a local branch, not `FETCH_HEAD`, a remote-tracking ref or a commit. With a function, a loop, `&`, a
  pipe or a heredoc holding `$(…)` in the text, a git command anywhere in it counts. The line is `this text runs git
  commands before its push of an integration or release branch, so the wip check cannot see their commits: run the
  push as its own command.` No override passes it. Pushed alone, the branch is judged as in 1.9.8. A push of any
  other branch is as before.
- `node .saen/hooks.mjs add`, when it refuses a state folder looser than 700, now names the remedy
  (`chmod 700 '<path>'`).
- The install steps in `README.md` name this version (they named 1.9.6).

Known limits: the rule is a mistake guard, not a security boundary. It does not see a git run by a program that is not a
wrapper (`flock … git …`), a shell text held in a variable, a script file, a trap text, or a git setting that runs a
program (e.g. `core.fsmonitor`).

Upgrade: sync 1.9.9 and commit the result. No setting changes.

Proof (row 42 of `tests/live/prove.mjs`, run on a Linux machine against this version and against the 1.9.8 tarball;
rows 26 to 41 were run again against this version and all pass):

| Row | Promise | 1.9.9 | 1.9.8 |
|---|---|---|---|
| 42 | A push runs as its own command | PASS: the chain with a `wip` commit and the push of `feature/epic-12-x` refused, origin without the branch; the same chain pushing a story branch passes; split, the push alone is refused naming the commit | FAIL: the chain is let through and the `wip` commit is on origin |

Tarball (`npm pack` of this tree): `saenlabs-kit-1.9.9.tgz`, sha256
`2e1470baf0a5c8fdc23667ada63fe07bebeb729d46f80e6fce562ab2463ecad1`, 248 files.

## 1.9.8

The full run, the full browser walk, journeys and phone runs now happen once, at release, and every epic must register
what that release run has to verify, in a checklist only a command can write; the plan the owner approves must be tight
and design-attacked before the Ready question can be asked, and a story changed after Ready goes back to the owner; the
slips seen while building 1.9.7 and the items the product sessions and a Mac reported are fixed. Each promise has a live
scene (rows 26 to 41 of `node tests/live/prove.mjs --list`, and the Mac rows m6 to m9 of `tests/live/mac-proof.mjs`),
run on a 64-CPU Linux machine and on a Mac against this version and against the 1.9.7 tarball (the table below). Each
fails on 1.9.7.

The incidents behind it: a fail-before probe hung for 35 minutes, and the hand stop that ended it was recorded as
"failed on the base" (1 false proof in 12 files); a fix pass added new code on untrusted input and was never reviewed,
and a High was found only because the owner asked; fix stories that set a limit got no design attack, and 3 of 5 code
stories of one epic carried a wrong number; a builder subagent whose working folder was reset to the epic tree was
refused the judge file its own story owns (about 16 minutes and a relaunch); READY read the token log of the main
worktree, not the epic's (4 of 4 fix stories); the builder-limit refusal asked for an owner ruling, which led a builder
to invent one; while 1.9.7 was built, builders wrote kit source with `sed -i`, a `wip` commit was pushed, tests could
write the real home's state, and CI test groups ran close to their time limits. On a Mac: about 15 new worktrees each
failed their first test run on missing packages (5 to 15 minutes each); the wrong Python made a whole run exit 1 with
every test green (three 40-minute runs read by hand); a missing check map was logged as a failure at 12 of 12 merges;
a shared stack lacked 18 of 40 migrations, and another failed to start 3 times; a session opened where the kit was not
loaded ran with no guards; the owner was told the watchman was not running when it had run 572 times; an approval
recorded on one machine was not found on the other; zsh changed an unquoted `{file}`; both written ways to stop a
server failed; the token hook left an untracked log file in about ten story worktrees, which made them dirty, and three
reviews asked for on Fable ran partly on another model.

Added:

- The release checklist (`release-checks.mjs add | correct | status | start | tick | close`). Each epic has one
  chained file, `docs/releases/checks/next/<epic folder>.md`, and the release has `next/_release.md`; rows are written
  only through the command, each ending with a hash of the row before it plus its own text. `add` (only on the epic's
  integration branch) records what changed, how to verify it (`route:`, `flow:`, `screen:`, `device:` or `manual:`
  items), the paths it covers and the evidence kind; `add --none "<reason>"` (10 to 300 characters) says there is
  nothing to check. A wrong entry gets a `correct` row, never a delete; once on a default ref it may only add items.
  The release runs in the order start, release run, tick, close: `start` refuses a file whose chain broke or whose rows
  changed; route, flow, screen and device entries are ticked by a passing release-run record, a manual entry by an
  owner quote newer than the `start` row that names the entry's id, a test by a test file the start commit tracks
  (committed before or after the entry), the other files by ancestry, never by clock; a dot-file in `next/`
  (`.DS_Store`) is not a checklist file; `close` refuses while an entry is open
  or an epic merged since the last close owes a check, and moves the files to `docs/releases/checks/<v>/`.
- The epic PR gate. Under the 1.9.8 rules `check-gate.mjs pr` and `release-report.mjs check` refuse an epic that
  registered no release check, or whose entries do not cover every changed code path (`releaseChecks.routeMap` maps
  paths to routes, flows, screens and devices; an entry's `--paths` covers files directly), or whose last batch check
  is not green on the PR's code. The epic PR no longer asks for a full run; the checks a merge owed move to `close`.
- The full run at release (`full-run-rule.mjs`). A full run needs no ruling only on a default ref's tip or a release
  start commit; any other commit needs `--owner-ruling "<quote>"`: an owner answer or typed message of this repo's
  sessions, 12 to 300 characters, after the epic's Ready message, within 24 hours, holding `full run`, used once (a
  `ruling` line in the review store). `full-check.mjs start`, `broker.mjs run` of the verifyPr text, `local-gate.mjs
  verify` and `nightly.mjs run` all ask it. The release run is a `release` lease with a release review
  (`review-record.mjs start --kind release --version <v>`), refuses `--no-review` and leaves a `release-run` record.
  The driver's final gate runs a batch check on the final commit and a `register` step before the PR, not a full run.
- The checklist and the push are guarded (guard layer, `checklist-guard.mjs`, `scripted-writes.mjs`,
  `push-rules.mjs`). A Write, Edit or Bash text that writes under `docs/releases/checks/` is refused (the release
  report and handoffs elsewhere in `docs/releases/` stay writable); in a story worktree a Bash text that writes a file
  under `guard.editToolOnly` (`.saen/**` when not set) is refused, naming the Edit and Write tools; a push of an epic's
  integration branch, or of a release branch other than the default branch, that carries a commit whose subject starts
  `wip`, `fixup!`, `squash!` or `amend!` is refused. No override passes the first two; only the owner's own passes
  the third.
- The watchman's release rules (`watchman-release.mjs`): `epic-no-entries`, `full-outside-release`, `release-open` (a
  version tagged while its checklist is not closed), `checklist-hand-edit` and `approval-carried`, each reported once.
- The main run on the repo's timing (`main-run.mjs`, setting `mainRun`): `"off"`, a time window with a load limit, or
  after the machine has been idle; once per commit, as a `nightly` broker lease, refused off a default ref, and a quiet
  skip (one line, exit 0) while a release is open; a red run's report names the epics merged since the last green run
  (`## Merged since the last green run`), squash-merged ones by their epic folder too.
- A tight plan before Ready (`plan-spec.mjs`, `plan-gate.mjs`). Under the 1.9.8 rules the guard refuses the "Ready to
  implement?" question, and `approvals.mjs` voids a Ready record, until every story has Goal, Tasks, Done When (each
  item naming its evidence: a test, a screenshot, a log line, a live row or a manual check), Files, Model and Risk
  lines, with no vague word, a risky story (by its Risk line or by a `riskyPaths` match) has a break-it list of at least
  3 items, and one done `design-attack` review, attested by a Fable-tier agent run in the token log, covers the plan's
  hash. A README, STATUS.md or HANDOFF.md commit leaves the hash as it was; any other plan change needs a new attack.
  The way out when the gate itself fails: an owner message within the hour holding `ask ready anyway` and the epic.
  `node .saen/plan-gate.mjs check --epic <folder>` prints the spec problems (exit 1 when any): run it before the
  design attack.
- A change after Ready goes back to the owner (guard layer, `approvals-story-edit.mjs`). A commit that adds, changes or
  removes a line of an approved story's Done When, Files, Risk, Model or Break-it list, or of BATCHES.md's contracts or
  limits tables, is refused, and the epic is not approved until the owner answers again; ticks and evidence lines pass.
  The PR report lists each such change with the answer that approved it.
- Fail-before's time limit (`fail-before-limit.mjs`, setting `failBefore.fileMinutes`, 10 when not set): each probe runs
  in its own process group, gets SIGTERM at the limit and SIGKILL 10 s later; a probe that hit the limit or was stopped
  by any signal is `not proven`, never `failed`. A run that runs no file ends with `fail-before: ran no file: <why>`,
  and a test command with no `{file}` left in it names zsh's redirection and says to quote it as `'{file}'`.
- Tests cannot write the real home: a setup file loaded in every test process (and in node children, through
  `NODE_OPTIONS`) points `HOME` and `XDG_CONFIG_HOME` at a temp folder (removed at the end of each test file), leaves
  `SAEN_STATE_DIR` unset so the state folder follows that `HOME` (one inside the real home is removed), and refuses,
  with `EACCES`, a write under the real `~/.saen-kit`, `~/.claude` or `~/.config/saen-kit`; on CI those folders are
  compared before and after the run. Each CI test group fails its job past 60% of the job's time limit, and each
  release job's limit is at least the matching CI job's.
- A worktree set up before a check (`worktree-setup.mjs run`, settings `checks.worktreeReady` and `tools.python`). The
  command runs the default branch's `commands.worktreeSetup` and records it in the worktree's git folder; with
  `checks.worktreeReady: true`, a batch check, full check or builder test run in a worktree never set up, or whose
  package files changed since, stops at once with that command, and a Python outside `.python-version` or
  `requires-python` stops it when `tools.python` is set. In every repo a check's first line names the Node and the
  Python it uses (`tools: node ..., python ...`).
- Platform skips and known failures (`.saen/skips-by-platform.json`, read from the default refs only): a skip or a known
  failure listed for one platform is allowed there and named with its platform. A story merge on a machine with no
  saved check map says `no map on this machine`, owes its browser checks to the batch check, exits 0 and leaves no
  failure row.
- Fresh test stacks (`stack-fresh.mjs`, setting `commands.stackFresh`): where the default branch sets it, the command is
  asked before a stack is handed out (60 s limit); a stale stack is reset or held back, and with no fresh stack and no
  room the take is refused once; a branch that does not set it runs the default branch's, one that sets another text
  is refused; the command, like `worktree-setup.mjs run`, gets no secret-named variable (`*_TOKEN`, `*_KEY`,
  `*_SECRET`, `*PASSWORD`, `ANTHROPIC_*`, `AWS_*`). A stack whose start failed is refused once with its last output
  lines and not started again for 30 minutes. `broker.mjs status` shows each stack's last answer and any rest.
- The session notice: after `node .saen/hooks.mjs add` on a machine, a session opened where the kit is not loaded (the
  home folder, a copy with no kit) gets one line saying so and to open the session in the epic's worktree.
- `watchman.mjs status` starts with `watchman: alive: last pass ..., next in about ...` or `watchman: NOT alive: <why>`,
  on Linux and on macOS.
- Carried approvals (`approvals-carry.mjs write | accept`). An approval whose session log is on another machine counts,
  for an epic under the 1.9.8 rules, through a chained file committed with the epic
  (`_evidence/approvals-carried.jsonl`, written only by `write` on the machine that holds the owner's message), once
  the owner runs `accept` on the reading machine in a terminal outside Claude and types `yes`; inside Claude the guard
  refuses `approvals-carry.mjs accept`. The accept lines are kept in
  `<state folder>/check-records/approvals-carried/<repo id>.jsonl`, which the records guard covers, and each holds
  `line`, the sha256 of the raw carried line it accepts. The carried plan is the plan at the Ready record's first
  commit, so a later line in BATCHES.md does not void it; a plan change before that does. Each run that counts one
  prints `carried from another machine`.
- One re-review of a fix pass (`rereview-gate.mjs`, review kind `fix-review`). Under the 1.9.8 rules, when the fixes
  after the final or security review add lines in untrusted-input paths (`riskyPaths["untrusted input"]`, or a story
  whose Risk line names untrusted input), the epic PR and each push of the integration branch are refused until one
  Fable `fix-review` of only those lines is done; its findings are fixed once and not reviewed again. With no such
  path set it prints `re-review: off (no untrusted-input paths set)`. The release report counts, per epic, the carried
  approvals and the fix-review fix lines not reviewed.

Changed:

- The token line of a subagent goes to the epic tree's `_evidence/agent-runs.jsonl` (or the repo's git common folder),
  never into the worktree the agent stopped in, so the token hook no longer leaves an untracked file that makes a story
  worktree dirty, and READY's token collector writes nothing there either; the line lists every model the agent ran on
  (`models`, at most 8), so a review that switched model part way can be seen. Under the 1.9.8 rules a final, security
  or fix-review whose agent ran partly below its kind's tier does not count. READY finds the token log in the epic
  tree, which is found from the integration-branch pattern on the default branch's committed settings.
- The agent lock lets a builder subagent whose working folder was reset to the epic tree write the judge file its own
  story owns (the story found from its brief); the story's Files are read as committed on the integration branch.
- The builder-limit refusal asks for `--why "<reason>"` (10 to 300 characters), never for an owner ruling; any reason
  passes and is logged, and the release end list counts them; a `--why` that names the owner passes only with a real
  owner quote, used once.
- Under the 1.9.8 rules a story added after Ready that sets a limit or accepts a numbered risk is not READY until a
  design attack covers it.
- An overlap in a batch whose stories are all merged no longer fails the batch plan check (`BUILT <batch>: ...`).
- A lease label may hold parentheses. `stop-server.mjs` leaves out a gone or unreadable repo under the temp folder; the
  guard takes `kill $(lsof -tiTCP:<port> -sTCP:LISTEN)` alone, as it takes the `lsof | xargs kill` form, but it checks
  only the machine file's protected ports (its refusal says so): `stop-server.mjs` makes the full checks. A refusal for
  a missing key word in the owner's answer names the words that count.
- Every 1.9.8 rule applies to an epic only when `rules198` says it is under them (its Ready answer and merge base after
  the default branch's 1.9.8 adopt commit), so epics approved under 1.9.7 finish under 1.9.7. The new settings are read
  from the default branch's committed `.saen/process.json` only (`docs/workflow/settings-release.md`).
- The docs and skills state the 1.9.8 rules: one design attack on every epic's plan, which is the plan review; the full
  run at release; the release checklist; the one re-review; `'{file}'` quoted; a new page for working on two machines.

Known limits:

- Carried approvals are a mistake guard, not a security boundary: they count only after the owner runs
  `approvals-carry.mjs accept` in a terminal outside Claude and types `yes`, but an agent that can run a terminal
  outside Claude can type it too. Each run prints `carried`, the release report counts them and the watchman reports
  each one.
- The checklist chain and the guard are mistake guards, not security boundaries: the chain holds no secret, so a hand
  edit is found by `status`, `start`, `close` and the watchman rather than made impossible, and a script file can get
  past a text check.
- Kit 1.9.7 readers see the new review-store lines (`ruling`) and check-record lines (`release-run`) as broken lines.
- Broker lease labels stay within 64 characters: `<run id> rel <v> rv <8 hex>` for a release run,
  `<run id> rv <8 hex> ruling <8 hex>` for a ruled run, `<run id> no-review ruling <8 hex>` and
  `<run id> ruling <8 hex>`; the run id is cut from its end to fit.
- The worktree-setup and Python refusals apply only with `checks.worktreeReady: true` on the default refs. Every
  worktree with no setup record counts as never set up, so set it only after every linked worktree has run
  `node .saen/worktree-setup.mjs run` once. An older kit calls the new settings unknown: set them once every worktree
  has 1.9.8. The session notice exists on a machine only after the owner runs `node .saen/hooks.mjs add` there.
- The main run's idle rule divides the load by the CPUs its process may use, so a tick started inside a broker lease
  judges the load against that lease's CPUs, not the machine's.
- Not in this release:
  - a write the lock allows because the story owns the file, by the brief route, is not logged as `via: lock`;
  - `watchman-review.mjs` has no review-kind filter, so an open design attack may be flagged when an epic full run
    starts;
  - the story-edit guard judges the staged and the work-tree copies each on its own, so an unrelated staged story edit
    can be refused;
  - a write target that cannot be known, beside an interpreter running a script file, is refused only when the text
    holds `$`, backticks, `xargs` or `cd`;
  - the idle main-run timer runs `git fetch` every 10 minutes, and reads the broker settings at HEAD of the timer's
    checkout;
  - the integration-branch push refusal for a missing fix-review uses the owner-only key `wip-push`, so the owner's own
    override passes the push; the PR gate still refuses until the fix-review is recorded;
  - an epic branch cut before the adopt commit stays on the 1.9.7 rules until it merges the default branch, and no
    watchman line says so;
  - the watchman's `epic-no-entries` rule reads merge commits only, so it does not see a squash-merged epic (the main
    run's red report does name one).

Adopting:

1. Commit the adopt (`.saen/process-kit.lock.json` naming 1.9.8) on the default branch; that commit is the adopt
   commit `rules198` reads. Set `commands.unitAll` there if the repo has none: the batch check and the epic PR's
   touched check read it, and `check-gate.mjs pr` names it when it is missing.
2. Merge the default branch into every open epic branch and every story worktree before its next check: a 1.9.7 copy
   reads each new line as broken. The new lines: review-store `ruling`; check-record `release-run`; review kinds
   `release`, `design-attack` and `fix-review`; the token line's `models` (and stage `fix-review`); guard refusal keys
   `checklist`, `edit-tool-only`, `wip-push` and `carried`; the stack pool's `fresh` and `rests` and the broker event
   `stack-stale`; the merge-log event `no-map`; and the files under `docs/releases/checks/` and
   `docs/epics/<folder>/_evidence/approvals-carried.jsonl`.
3. On each machine, run `node .saen/watchman.mjs install` (the release rules) and `node .saen/hooks.mjs add` (the
   session notice) again. `docs/workflow/settings-release.md` has the same steps.

Proof (rows 26 to 41 of `tests/live/prove.mjs`, R1 to R16 of the release plan; R9's test-setup and CI parts run against
the v1.9.7 git tree, since the tarball holds neither; m6 to m9 on a Mac through `tests/live/mac-proof.mjs`):

| Row | Promise | 1.9.8 | 1.9.7 |
|---|---|---|---|
| R1 | The release checklist | PASS: two epics' entries; start, ticked by a release-run record and an owner quote, closed into `1.0.0/`; a hand edit makes `status` exit 1; tick before start refused | FAIL: both epics merge and a full run starts on main with nothing registered and nothing refused |
| R2 | The epic PR gate and the full run | PASS: `pr` refused with no entry and with a missing route, passed with a covering entry and no full run; a full run off a default tip refused, started with a ruling (`<run> rv <8 hex> ruling <8 hex>`), the same quote again refused | FAIL: `pr` asks for a full run and names no entry; both full runs start with no ruling |
| R3 | The full run at release | PASS: a `release` lease `<run> rel 1.0.0 rv <8 hex>` and a release-run record; `--no-review` refused | FAIL: class `final`, no review, no record; `--no-review` starts |
| R4 | The checklist is locked | PASS: 6 of 6 checklist writes refused (3 with an override); `add` and a release-notes Write pass | FAIL: 6 of 6 let through, the file changed |
| R5 | The watchman and the main run | PASS: 4 incidents, one per rule, then none; a `nightly` lease, a second tick skips, a red report names both epics | FAIL: 0 incidents; no run starts with `mainRun` set; the red report names no epic |
| R6 | A tight spec before Ready | PASS: the Ready question refused naming all four gaps; the fixed plan passes the spec part | FAIL: the question passes, nothing printed |
| R7 | The design attack before Ready | PASS: refused with no attack; passes after a Fable-attested attack; the README commit passes; a Done When edit refused | FAIL: the question passes, the Ready record counts and a builder starts with no attack |
| R8 | A change after Ready goes back to the owner | PASS: an added Done When line refused; a changed Files line makes the code commit and READY not approved; a new attack and answer lift both; ticks pass | FAIL: both changes pass and READY says approved |
| R9 | The lessons of 1.9.7 | PASS: `sed -i` of `.saen/broker.mjs` and a `wip` push refused; the test gets `EACCES`; a group past 60% exits 1 | FAIL: `broker.mjs` changed, the `wip` commit on origin, the state folder written, the group exits 0 |
| R10 | The product inputs | PASS: the probe stopped at 1.0 min, `not proven (limit)`; SIGTERM `not proven`; no owner ruling asked, an owner-named `--why` refused; the judge-file write allowed; the epic tree's token log read | FAIL: the probe still runs at 5 min; the refusal asks for an owner ruling and takes the `--why`; the write refused; `no token line` |
| R11 | A worktree set up before a check | PASS: refused in 0.1 s naming `worktree-setup.mjs run`, then green with a clean tree; Python 3.99 refused naming the Python found | FAIL: the units start and fail on the missing package; 3.99 runs |
| R12 | Checks exit zero across machines | PASS: a listed skip allowed naming the platform, an unlisted one refused; the known failure passes; the no-map merge exits 0 with no failure row; `BUILT 1` | FAIL: the skip refused, the known failure fails, the merge exits 3 with a failure row, `CLASH` exit 1 |
| R13 | Stacks checked fresh | PASS: stack 1 reset before it is handed out; stack 2's failed start refused once with its line and rested, stack 3 taken; the fresh answer shown; the label accepted | FAIL: stack 1 handed out stale; stack 2 started again; the label refused |
| R14 | The session notice, the alive line and the token line | PASS: the notice in the home only; `alive` at 4 min, `NOT alive` at 45; the story worktree clean; `models` in the epic log; READY finds the line | FAIL: no notice, no alive line, the worktree dirty, no line in the epic tree |
| R15 | Two machines and shells | PASS: a carried approval counts only after `accept` typed in a terminal; refused under `CLAUDECODE` and after a quote edit; `ran no file`; the zsh argv refused naming `'{file}'`; stop-server stops; the kill form taken | FAIL: the owner's words not found; no `ran no file`; stop-server stops nothing; the kill form refused |
| R16 | A fix pass is re-reviewed | PASS: `pr` refused with `re-review: 3 new lines` after the final review; a fix-review partly on Sonnet refused, on Fable done and `pr` passes; one more line refused; a second start with no ruling refused | FAIL: `pr` exits 0 with the 3 new lines never reviewed |
| m6 | R11 on the Mac: the Python first on PATH | PASS: <ROW-m6-HEAD> | FAIL: <ROW-m6-BASE> |
| m7 | R12 on the Mac: platform skips, no map | PASS: <ROW-m7-HEAD> | FAIL: <ROW-m7-BASE> |
| m8 | R14 on the Mac: the watchman alive, the notice | PASS: <ROW-m8-HEAD> | FAIL: <ROW-m8-BASE> |
| m9 | R15 on the Mac: zsh, stop-server, a carried approval | PASS: <ROW-m9-HEAD> | FAIL: <ROW-m9-BASE> |

Tarball (`npm pack` of this tree): `saenlabs-kit-1.9.8.tgz`, sha256
`252ec3b151f4f70425955813d142199c26a76510c2df86edc535f0f551c3632b`, 248 files.

## 1.9.7

The final review now comes before the full check, and the tools enforce that order; full checks waste less of the
machine; an agent can adopt a kit release the owner approved once; and a computer can host prod beside the work of
agents. Each promise has a live scene (rows 17 to 25 of `node tests/live/prove.mjs --list`), run on a 64-CPU Linux
machine against this version and against the 1.9.6 tarball (the table below). Each fails on 1.9.6.

The incidents behind it, all in one week: a final review found Medium items after a full check had started, twice
(about 2 hours of the machine each time); the plan page left split story files off the page the owner approves; a
green brokered full check left no pass record, so the push ran the whole check again, outside the broker (about 20
minutes); fail-before refused moved, split and backfilled test files (451 files on one pull request) and counted a
crash on a missing test helper as proof (17 of 36 files); a unit test inside a full run took a fixed port that the
run's own lease held; shard plans came from old single-file times, so a run planned at 92 to 110 minutes took 140,
with a 53-minute spread between shards, and every shard ran 1.1 to 1.9 times its plan with nothing said; every kit
adopt waited days for an owner-run script; and nothing kept dev runs off the CPU, memory, processes, containers or
ports of a prod service on the same computer.

Added:

- The review gate (`review-record.mjs`, `review-gate.mjs`). Review records live in a store of their own
  (`check-records/<repo id>.reviews.jsonl`; 1.9.6 readers keep reading the old stores): `start`, `done --findings`,
  `fixed --commit` (binds a fix range to a review that has something to fix) and `status`. On an epic's integration
  branch every run of `commands.verifyPr` needs a done final review of the same code: `full-check.mjs start`,
  `local-gate.mjs verify`, the pre-push hook (every pushed ref, with or without a pass record), `broker.mjs run` of
  the verifyPr text and `nightly.mjs`. "Same code": the review's commit, plus its recorded fix ranges, plus test files
  added or changed and documents. A refusal names the record command. `full-check.mjs start --no-review "<reason>"`
  (10 to 300 characters) starts a run anyway; the reason goes in the review store, `review-record.mjs status` and the
  release report, and it is always a watchman item. A review start with no end in 3 hours counts as ended (stale).
  With the guard layer on, `done` needs the review agent's run in the token log; without it the record says
  `self-attested`. The final lease's label is `<run id> review <id>` (or `no-review`), so `broker.mjs status` shows it.
- One full gate per commit: a green `full-check.mjs` run saves the pass record through `verify`'s own checks, so the
  push accepts it and runs nothing; the pre-push hook's own run of verify takes a broker lease (`--class final`).
- The driver runs the new order: units, fail-before, the security and the final review (their records written by the
  keeper, `drive-final.mjs`), the fixes, units again, then one full check. A red full run is fixed and run again, never
  reviewed again. A driver resumed from 1.9.6 state at the final gate writes the review records it needs.
- Honest fail-before (`fail-before-moves.mjs`, `fail-before-pairs.mjs`). A moved test (only import lines differ, each
  naming the same module) and a pure split (every line of the old test bodies found in the parts) need no proof; a
  backfilled test is proven by a mutation patch committed in the epic folder (it must pass on the base, then fail
  with the patch, and not by an import, syntax or load error); a missing import is judged by what is missing: a new
  test helper is brought in and the real base result counts, code the epic adds still counts as failed. A split
  that drops a line, a body that was gutted, a changed import target and a parse-breaking mutation are refused. The
  PR rule judges moves and splits again from git.
- File times (`file-times.mjs`). A full run's runner writes per-file times to `SAEN_TIMES_FILE`; they are kept per
  machine (CPU model and count) in the state folder, a loaded run's with the load noted, nothing from a cut or killed
  file. `file-times.mjs plan --shards <n>` plans from the median of the last 3 runs; `export` and `import <file>` move
  times between machines, and a new machine says it plans from another's until 3 own runs exist. The end report gives
  each shard's planned and real time, the files over 1.5 times their plan, `plan stale` when the shards' spread is
  over 20%, and `split this` for a file over half its shard's plan or `fullCheck.splitMinutes` (10 when not set, 1
  minute at least); the batch check warns while such a file exists.
- Starved shards (`shard-demand.mjs`). The full run reads its cgroup's CPU pressure and `cpu.stat` every 5 s and the
  end report gives the share of the run its shards waited for CPU (one figure for all shards: the larger of pressure
  "some" and the throttled share of `cpu.stat`, since under a CPU quota "some" counts only part of the throttled time),
  the throttled periods, the grant, and a suggested shard count from each shard's demand (a fit within 2% counts);
  the next run gets `SAEN_SHARDS_SUGGESTED`.
- An agent adopt after one owner approval (guard layer, `adopt-grant.mjs`, `adopt-back.mjs`;
  `saenlabs-kit sync --tarball <file>`). The owner answers a question box with `adopt kit X.Y.Z` and the tarball's
  sha256; the agent's sync then stands only when every changed byte is what a sync of that one tarball writes. One
  repo, one version, one sha256, once, within 24 hours; the grant is logged. Any other change, a changed byte, another
  version, no answer, or an answer from assistant text or a subagent is refused, and every changed file is put back.
- The watch's launcher (guard layer, `agent-lock-launch.mjs`). The judge-file watch's entries in
  `~/.claude/settings.json` no longer run a file of the repo: they run the copy that `node .saen/hooks.mjs add` writes
  to `<state folder>/guard/.saen/agent-lock-launch.mjs` (the state folder is `$SAEN_STATE_DIR`, else `~/.saen-kit`).
  Before each call it keeps the repo's guard code (every `.saen/*.mjs`) in its own store; after a call that changed
  that code it runs the copy from before the call, so a sync is judged by the lock that was in force, never by the
  lock that sync wrote. A new `ConfigChange` entry blocks the reload of a user, project or local settings file whose
  `hooks`, `env` or `disableAllHooks` differ from what the session started with (Claude Code reloads settings files
  while a session runs). `hooks.mjs add` replaces the older watch entries, and `hooks.mjs check` counts a missing or
  changed launcher.
- Prod on a shared computer (`prod-guard.mjs`, `watchman-prod.mjs`). A machine file, `/etc/saen-kit/machine.json`
  (root-owned) first, else `~/.config/saen-kit/machine.json` (status says "not protected from agents"), names a prod
  reserve (`reserveCpu`, `reserveMemGb`) and protected processes, containers and ports. The reserve is a separate term
  on every booking path (class ranges, the free room, lending, the aged grant, the empty-machine grant, the stack
  pool, the full check's memory limit), never granted, lent or borrowed. Stops (`stop-server.mjs`, the ledger's stop
  rule, stray servers), stack commands, the stack doctor and the escape check leave protected items alone; no lease,
  stack or free port gets a protected port. Once a machine file has been seen, a missing or bad one refuses every lease
  and raises a watchman alarm until the owner restores or clears it; with none ever seen the kit works as 1.9.6. The
  watchman's `prod-touched` rule reports a protected item gone or restarted while leases ran, and a lease listening on
  a protected port.
- `broker.mjs port`: a free port for a test inside a lease, outside every live lease block, `broker.ports`, the
  ephemeral range and the protected ports, and not listening, with a claim file so concurrent calls never share one.
- The watchman's `full-before-review` rule: a full run on an integration branch with no done review covering it, one
  started while a review was open, or one started with `--no-review`. `watchman.mjs status` says when the installed
  watcher is older than these rules.

Changed:

- The plan page reads split story files (`STORY-1.2a-<name>.md`) and fails, naming the file, on any story file it
  cannot read; before, it listed fewer stories and said nothing.
- The docs and skills give the new order (review, fixes, units, one full check) everywhere they state it, and
  `sl-final-PR-check` no longer runs the full check inside the review.

Known limits:

- Adopting 1.9.7 itself is still an owner step: `saenlabs-kit sync` in the owner's own terminal, then
  `node .saen/hooks.mjs add` once (it writes the launcher and replaces the old watch entries). 1.9.6's watch entries
  run the repo's own `.saen/agent-lock.mjs`, so an agent's sync on 1.9.6 is judged by the lock that sync writes, not
  by 1.9.6's: on 1.9.6 the adopt grant and the bytes rule do not hold, and until `add` has run they do not hold on
  1.9.7 either (`hooks.mjs check` lists the entries as missing). The first agent adopt the launcher judges is of the
  release after this one.
- The adopt grant is a mistake guard, not a boundary: it is read from the session log, which is the user's own file.
  The bytes rule carries the safety: only the bytes of the tarball whose sha256 the owner typed can stand.
- The launcher and its store are the user's own files, as the session log is: an agent that writes outside the repo,
  into the state folder or `~/.claude/settings.json`, is not stopped by it. A program left running that changes the
  guard code between two calls is taken as good at the next call, as for every judge file.
- The `ConfigChange` entry is proved with the hook run by hand, not in a live Claude Code session; the docs say a
  settings change is reloaded during a session and that exit 2 blocks that reload (policy settings excepted).
- Prod protection covers brokered runs under live caps. With caps off the reserve is still booked but nothing holds a
  run to its grant, and `broker.mjs status` says "prod reserve not enforced (caps off)". A program started outside the
  broker is not held at all.
- On a computer that hosts prod, run `node .saen/watchman.mjs install` after the adopt: it is a required step. An
  installed 1.9.6 watcher applies none of the prod protection and does not know the new rules.
- The machine file on a real prod computer (`/etc/saen-kit/machine.json`, root-owned) is written by the owner after
  the release; a user-level file can be changed by an agent of that user.

Proof (rows 17 to 25 of `tests/live/prove.mjs`, P1 to P9 of the release plan):

| Row | Promise | 1.9.7 | 1.9.6 |
|---|---|---|---|
| P1 | No full check before the final review | PASS: refused with no record (exit 3), verify and pre-push 1; started after review, fix, test change; lease `<run> review <id>`; 1 watchman item | FAIL: starts with no record |
| P2 | The plan page shows every story | PASS: 3 stories; an unreadable or misnamed file fails the page and is named | FAIL: 1 story, says nothing |
| P3 | One full gate per commit | PASS: push 0.5 s, 0 runs; no record: 1 run, a broker lease | FAIL: push 6.5 s, runs again outside the broker |
| P4 | Fail-before is honest | PASS: 4 of 4 counted; helper brought in; 3 refused | FAIL: 0 of 4; the helper crash counted |
| P5 | A test never takes a held port | PASS: 50 of 50 distinct, 0 held, reserved, ephemeral, listening or protected | FAIL: no such command |
| P6 | Plans from real times | PASS: loaded run saved (load 8.35); median of 3; plan vs real, 1.5x, plan stale, split this; batch-check warns | FAIL: nothing saved, no report |
| P7 | Starved shards are reported | PASS, 3 of 3 runs: 4-CPU grant starved 50% (throttled time; pressure "some" 37-38%), suggests 4; 8-CPU grant 0%, suggests 8 | FAIL: says nothing |
| P8 | An agent adopt after one approval | PASS: 6 of 6 refused and put back; the granted adopt kept, judged by the launcher; a self-judging tarball with no answer refused and put back | FAIL: the adopt judged by the tarball's own lock; the self-judging tarball kept |
| P9 | Prod is kept safe from dev | PASS: p95 27.9 ms idle, 46.1 ms loaded (1.65x); 52 of 52 dev CPUs, reserve not booked; stops, doctor, watchman, ports refuse | FAIL: p95 29.7 / 86.5 ms (2.91x); 60 CPUs booked; prod stopped |

Tarball (`npm pack` of this tree): `saenlabs-kit-1.9.7.tgz`, sha256
`ab826c732b282bef1dbed8a288fd96a32e7f193770a05af39ca99264f350849e`, 214 files.

## 1.9.6

A hotfix so that an epic runs on a Mac with the kit doing its job there. macOS has no cgroups, so there is no hard CPU
or memory limit per run: what the kit gives there is measurement, a lower priority and a report, never a kill. Lending
stays off on macOS, and the full check's memory limit stays Linux only. Each promise has a live scene for a Mac
(`node tests/live/mac-proof.mjs`, rows `m1` to `m5` of `tests/live/prove.mjs`); each is run on a Mac against 1.9.5.

Added:

- The watchman runs on its own on macOS: `node .saen/watchman.mjs install` writes and loads a launchd LaunchAgent
  (`~/Library/LaunchAgents/io.saenlabs.kit.watchman.plist`) that runs a pass at load and every `watchman.everyMin`
  minutes. A failed load (no desktop session, for example over ssh; a disabled label) leaves no agent and exits 1 with
  one line saying what to do; `status` says loaded, not loaded or disabled, with the runs, the last exit code, a moved
  node and a privacy line (a launchd node has no access to Documents, Desktop or Downloads until it is granted);
  `uninstall` removes it. The "waits for one recorded Mac run" refusal is gone.
- The broker counts the CPUs really in use on macOS too, from `os.cpus()` times sampled over 5 to 30 s, as on Linux
  since 1.9.5; `broker.mjs status` names the source on the free line (`busy cores, measured` or `load average`). On
  Apple silicon the efficiency cores count as full CPUs, so the capacity is overstated; the load average is used when
  the counters cannot be read or go backwards (sleep and wake).
- The driver keeps the Mac awake: on macOS its keeper starts `/usr/bin/caffeinate -is -w <keeper pid>`. It stops
  idle sleep, and system sleep only on AC power; a closed lid or the Sleep menu still sleeps the Mac. A missing
  `caffeinate` prints one line and the run goes on.
- Soft limits on macOS: a lease whose processes use more than its CPU grant + 0.5 for 30 s has them reniced to 10
  (`/usr/bin/renice 10 -p <pid>`, once per process, only below 10), one `soft-limit` event is logged with
  `restored: false`, and the watchman lists the lease as a lead item after 10 minutes. An unprivileged user cannot
  lower a nice value back, so the slowed run keeps its priority until it ends. It lowers the priority and reports; it
  does not cap: nice 10 changes nothing while cores are idle, a process that calls `setsid` leaves the group, and
  `%cpu` is a decayed average that misses short-lived children. Linux keeps its hard limits.
- `tests/live/mac-proof.mjs`: one script for a Mac session (clone, the macOS-only unit tests, the rows with a 1.9.5
  base, a scrub of the home folder, user and host from the logs, one tarball; `--push-to <owner/repo>` pushes it to a
  private repository only).

## 1.9.5

One release for three pieces of work (1.9.3 and 1.9.4 were built and not released on their own): a large booking
that sits mostly unused no longer stops small runs (Epic 114); after "Ready to implement" a run asks the owner
nothing until the PR report (Epic 115); and six speed fixes for the full check, the batch check and the broker
(Epic 116). Each promise has a live scene in `tests/live/` (`node tests/live/prove.mjs --list`), run on real systemd
scopes against this version and against 1.9.2.

Added:

- A red full run that was also cut starts a chain of re-runs, never a second full run. Its failure list covers the
  checks that ran; each cut file (a path, never a `group:` line) is cleared by a `cut-rerun` on the run's commit, and
  after any fix every re-run runs the cut files again, so a cut file is proven on the chain's last code. Until its
  cuts are cleared the run counts only the checks that ran (the owed checks, `full-check.mjs plan`, `rerun.mjs`). The
  cut files go in a second store (`.fullfails.v195.jsonl`) that 1.9.2 to 1.9.4 do not read: for them the list stays
  `complete: false`, so an older gate refuses it. A change to a shared file still asks for a full run.
- The full check gives its command `SAEN_LIMIT_SECONDS`: the whole run's limit from its start, smoke part included
  (the scaled `fullCheck.timeoutMinutes`). A caller's value is replaced; `SAEN_DEADLINE` is unchanged.
- `commands.keyChecks` also runs in the batch check's screens part, beside the named checks, when the change touches
  code: any path that is neither a document nor a test file. That case owes nothing to the full run. Every case
  where it ran before still runs it.
- After an epic's Ready record (`approvals.mjs` gate: the owner's words found in the session log), on the epic's
  branch with `optIn.judgeFromMain` on, the lock allows writes to `.saen/process.json` and the plain JSON data
  records `judgeFiles` names, each logged in `check-records/judge-writes.jsonl`. `.claude`, `.github`, the scripts a
  gate or the lock runs and the kit lock stay refused, Ready or not; such a refusal says "added to the end list; carry
  on without it", records the intended change in the state folder, and the run goes on.
- `watchman.notify` (`summary`, the default, or `off`): the watchman's one desktop notice, at most once an hour,
  counts the owner's end-list items 30 minutes old (`owner-only`, `hooks-missing`, `guard-layer-missing`,
  `session-idle`), in a repo with a Ready epic too; `off` sends none. It is read from the installed watchman's
  settings, else from the default branch, never from a branch's own HEAD.
- After Ready the lead answers run limits: `escalate.mjs answer --lead "<reason>" --set <key>=<value>` from the lead
  session only (never a driver session), within the owner's ceilings `drive.maxUsd` and `drive.maxHours`, each
  ruling logged in `_evidence/rulings.md`. Workers, CPU and memory are answered the same way.
- After Ready, owner entries go to the lead: the watchman types every `owner` entry `lead` for a repo with a Ready
  epic, except the owner's end list (`owner-only`, `hooks-missing`, `guard-layer-missing`, `session-idle`). A lead
  entry 30 minutes old is recorded as an open decision; nothing is moved to the owner and no desktop notice is sent.
- The release report prints the end list and the decisions: "Owner's end list" (the merge, the publish, money,
  secrets, refused writes, entries still typed `owner`), "Decisions taken in the owner's absence", "Judge files
  changed on this branch", and the counts of guard overrides and refusals (`release-end-list.mjs`).
- `broker.stacks.sharedNetwork` (`true` or `false`) and `broker.mjs run --stack <n>` and `--own-stacks`.

Changed:

- In every repo, Ready or not, a `lead` incident 30 minutes old no longer goes to the owner: it is recorded once as
  an open decision for the lead (`watchman/decisions.jsonl`, printed by the release report). The desktop notice for
  each incident is gone: the owner gets the one summary of end-list items that `watchman.notify` describes.
- A full check no longer rebuilds a map that already stands for its code. When a saved map is of the run's own
  commit, the command gets no `SAEN_MAP_DIR`, an inherited one is removed from its environment, and the result says
  `map: kept from <commit>`. A repo command that writes to `$SAEN_MAP_DIR` must first check that it is set, because
  the full check no longer passes it, and removes an inherited one, when a saved map already stands for the same code.
  A run on a newer commit still gets one.
- A final or release run with no `--cpu` (with `broker.classCpu` `half-3/4`, the default) has a least of 4 CPUs: the
  min of 4 and the old least, so no least rises; its most is unchanged. While another run waits behind it, it is
  granted that least from the booked room, never lent room, so a builder behind it is not held. The full check still
  waits for its own `fullCheck.minShards x cpuPerShard` minimum before it starts its shards; its own lease has no
  scope and is not raised later. An explicit `--cpu`, or another `broker.classCpu`, behaves as before.
- A quiet docker holder granted its stacks by the pool (`--needs stack --stacks n`) is stack-bound by default; one
  that names its stacks itself opts in with `--own-stacks`. A run that changes docker and names its stack
  (`--changes docker --stack <n>`) does not wait for it when the stack is another one of the same repo's pool; no
  stack named, another repo's pool, the holder's own stack, a `broker.shared` service or a shared network still
  wait. A repo whose stacks share a network sets `broker.stacks.sharedNetwork`. The holder's docker watch ignores
  the events of stacks it does not use, and the wait reason names the stack in conflict.
- One unit matcher for every gate: a unit record whose command differs from the default branch's only by more stacks
  of the default branch's pool in its stack list counts at the full check as at the story, merge and READY gates. A
  list that drops a stack, or any other change, is refused, and the refusal names the stack difference.
- After Ready the driver's gate step no longer stops on a judge file the lock allowed (`docs/workflow/drive.md`).
- Lent room (`broker.lend`): a running lease holds back of its memory only the larger of 1 GB and 15% of its grant,
  never more than the unused part, at its highest reading of the last 60 seconds; its minimum plays no part, so a fixed
  booking lends.
- The lent memory cap: the memory grants of the leases that borrowed memory together are at most
  `broker.reserveMemGb`. It holds grants, not use: borrowers can use up to `broker.reserveMemGb`, so a repo that wants
  more headroom raises `broker.reserveMemGb`. A run that borrows only CPUs does not count towards it.
- On lent room, CPUs or memory whose minimum fits the booked room are judged by the booked figure alone, so a large
  run whose memory fits still borrows idle CPUs. A run with others waiting behind it is granted its minimum, and the
  broker's own give-back does nothing for a run that fits the lent room. `status` shows the lent memory beside the
  booked free figure.
- Full check: with `fullCheck.memoryMaxGb` not set, inside an outer lease that asked for memory (a memory minimum over
  1 GB or maximum over 4 GB, or `--mem` with live caps on) the limit is at least the grant less the larger of 1 GB
  and 10%, never above three quarters of the computer's memory and at least 1 GB under any `memory.max` over the run.
  `start` prints the limit and its source, and a stop over the limit says the booking behind it and the free memory.

Fixed:

- Watchman: a run that used 0.5 CPU or more, or moved its memory by 100 MB or more, is not reported as stalled until
  60 minutes without progress. A give-back is tried only when the lower classes together can cover what the waiting
  run lacks; otherwise the wait is reported as `wait-queue`. One with nothing to give back no longer fails or opens
  `fix-failed`.
- A browser started inside a lease stays in its scope and caps: its command gets no default session bus address,
  and the broker moves back any of its processes that left the scope.
- Linux: the CPU use the leases leave unexplained is the measured busy cores of `/proc/stat`, not the load average.
- Outside load no longer starves the queue: with a lease live, the head that waited `broker.starveMinutes` (new, 1
  to 60, 2 when missing) gets its CPU minimum when the booking holds it, measured room or not; one such grant at a
  time, logged as an `aged` event and marked `aged grant` in `status`. A full booking still waits.
- Watchman: the installed watcher runs the passes of this machine. `watchman install` records its kit version in
  `watchman/installed.json`; `watchman.mjs pass` from a copy of another version (without `--installed` or
  `--dry-run`) writes nothing and prints one line naming both versions; the broker's quick pass in that repo starts
  the installed copy's pass instead. Copies of 1.9.0 to 1.9.4 have no such check:
  the installed pass closes the items they open that its own rules would not raise, at its next pass.

The lent-memory fix is complete only when every worktree on the computer and the installed watchman timer are on this
version (1.9.5).

## 1.9.2

Released 2026-12-17. Tarball `saenlabs-kit-1.9.2.tgz`, sha256
`a69d445f45b2eccfda2cc656bf29754ae946452622e166d759d14faa91caad85`.

1.9.1 was never published: this release holds its changes too (the part "From 1.9.1" below). 1.9.2 is about speed
with every check still run: the next batch builds while the last is checked, a red batch check is fixed in one round,
small runs no longer wait behind a large one, and after "Ready to implement" a script can drive the epic to the PR.

Added:

- Merge gate (`merge-story.mjs`, `check-gate.mjs` mergeGate): builds overlap, merges wait. A story branch or worktree
  of any approved story is never refused because a batch check runs or is red, or an earlier batch is unmerged. A
  story merges once the batches before it are merged and green; a story cut before that green commit merges the
  integration branch in first and makes its unit and own-tests records again. `--branch fix/<name>` merges a fix of a
  red batch check (`**Fixes batch check**:`), before any story of the next batch. A merge already on the integration
  branch with no green unit record on its story tip holds the next merge until a green batch check covers it; that
  refusal now names the batch check command. The gate needs git 2.38 or later (`git merge-tree --write-tree`): with
  an older git every story merge on the branch is refused as no clean merge.
- A unit record whose command differs from `commands.unitAll` only in which pool stacks it used counts
  (`unit-match.mjs`, one matcher for `builder-return.mjs` and `batch-report.mjs`).
- Red batch check: one list of every failure of every part, a part that stopped at its first failure named as such,
  and `fix-plan.json`: failures grouped so that fix stories share no file and their fixers run side by side. After the
  fixes the same complete check runs once; no part is re-run alone.
- `commands.checksForChange` gets the readers of the changed files in `SAEN_READERS`; `commands.runChecks` may print
  `STOPPED: <check name>` (`docs/reference.md`, the commands' environment).
- Broker: a run whose minimum fits starts beside a waiting `builder` or `nightly` head (never beside a `final` or
  `release` head, nor once the head has waited 10 minutes); `broker.mjs cancel <id>` ends a waiting run for good, only
  from its parent chain; grant, wait and end events log CPU and memory booked and CPU used, and the idle CPUs at a
  wait; a stack wait is its own event; a run held at its own memory limit while the machine has memory free gets the
  limit raised, and its own pressure no longer holds the queue.
- Broker stack pool, the one allocator of test stacks: `--needs stack --stacks <n>` gets n stacks together or none;
  `broker.stacks.names`, `oldLeases` and `ports` adopt a repo's own named stacks; `broker.portBlock` and
  `--ports block` give a run its own port block (64 by default); `broker.shared` names a service that is one by design
  and counts its users instead of locking it. Recipe: `docs/workflow/recipes/stack-pool.md`.
- Watchman: once installed it acts by default on the kit-owned rows (`watchman.fix: off` turns that off), every 5
  minutes. It measures the minutes runs wait while CPUs are idle (target 0; a wait for memory or a stack is not
  counted, one for a name or behind a `final` or `release` head still is), booked against used, stalls, stack waits,
  red checks with no fix and ready stories with no builder; it re-runs a batch part that never ran, never a part that
  ran red without a new commit, and never in a `story/` or `fix/` worktree. A story counts as merged by the first
  story id in any merge subject, not only git's own. It never starts a builder, fixer or session: it writes a
  `watch:` line for the driver, or, with no driver, as a `lead` incident that `node .saen/watchman.mjs status` lists
  (it is not on the status page). A judgement, where needed, is one Sonnet call with no tools that sees ids and
  numbers only, capped at $0.50 a call and 48 calls a day: up to $24 a day a machine, on by default
  (`watchman.fix: off` starts none). Its re-runs and units records run the worktree's own `.saen/batch-check.mjs` and
  `.saen/broker.mjs`, with the unit command of that worktree's settings, which a session there may have changed; the
  drift check alone runs only the watchman's own copies.
- Attention: one open line per problem, ordered by the minutes it costs, the idle-wait figure first when above 0.
- `drive.mjs` (`docs/workflow/drive.md`), **tested, not yet run live**: the real unattended run follows in the next
  patch. After "Ready to implement" one keeper per epic, a user service, starts one
  fresh headless session per step with a fixed tool list and deny list, no MCP server, a budget and caps, and ends at
  "PR open", "report ready" or "stopped: <why>". Its sessions never count as the owner, and the session guard never
  holds their Stop, so each keeps its own last line. Its list of sessions (`<state folder>/drive/sessions.jsonl`, one
  line a session) is never trimmed in this release: past 4 MiB no session log is read for approval words, so every
  approval check fails closed until the list is smaller.
- The driver merges its own fixes through `merge-story.mjs`: before a fixer's merge the keeper commits the fix story on
  the integration branch, with `**Batch**` and `**Fixes batch check**` naming the red commit, and records the units on
  the fix tip. The final fix is the story branch `story/<NN>.<n>-final`, merged as a story. After a merge refusal's
  fix, READY runs again.
- A red first unit check at the final gate is followed by the complete batch check. A refused batch check is a failed
  try, never red. The judgement's `cancel` runs `broker.mjs cancel`. `commands.worktreeSetup` runs, with a port per
  story, and a failed setup fails the step. On a branch the local gate does not treat as light, the push runs
  `local-gate.mjs verify` first and `post-status` after.
- Driver limits: a session's test runner is never an interpreter or package manager on its own. `drive.maxUsd` and
  `drive.maxHours` on the default branch are the owner's ceilings, and a resume after a budget or hours stop waits for
  the owner's answer. Workflow, kit, Claude and judge files are pushed by the owner, and `judge-check.mjs changed` joins
  the gate. Sessions cannot edit `.github/` unless the story names it. Tokens reach only the push and PR steps. `start`
  needs the guard layer's command guard and every hook entry. After the full run, only the epic's folder and
  `docs/releases/` may change. Merges are read by first parent. Only the batch check's own fix plan is used.
  `broker.stacks.oldLeases` refuses `..`.
- A driver's budget or hours stop takes only the owner's answer: `escalate.mjs` refuses a lead's answer and a
  `withdraw` of that entry, which stays open, and `drive.mjs start` names the owner's command and the drive's state
  file.
- Watchman `stray-server`: a server inside a live lease's scope (its control group, on Linux) is leased and is not
  listed.
- Guards: a read-only command (`cat`, `grep`, `git log` and the like, no redirect) passes with a variable, `$(...)`
  or a glob; the refusal log records each refused command's shape; one red story blocks only the merges of stories
  that share a file with it; the session guard holds no stop for a status ping; changed refusal lines end with the
  command to run next.
- State names up to 200 characters, so a long epic folder name never blocks a batch check.
- Release report: a per-batch speed view (clock time, idle-CPU wait, CPU booked against used, waits and stops with
  their causes, what the watchman did, stories built on a red tip) and `release-report.mjs --replay <file>`.

Removed:

- The batch hold: the command guard no longer runs `checks batch` at a story branch or worktree; the merge gate
  replaces it. The rule docs lost its lines.
- Rule docs (`docs/WORKFLOW.md`, `docs/workflow/*.md`, `docs/process/*.md`): the constitution's repeated "how to
  use" step and wordy notes, a repeated step in build.md's clean-up, and the driver page's trial-run steps written out
  once in prose. Counted with `wc -l`: the set was 2,022 lines at 1.9.0 and is 2,299 now. The new driver page
  (`docs/workflow/drive.md`) is 267 of them; the pages 1.9.0 had are 2,032, ten lines more than at 1.9.0, so the
  cuts did not make up for this release's additions to them. Most remaining sentences, and the line count of
  `docs/WORKFLOW.md`, are pinned by the rule tests.

Speed figures, stated plainly:

- The faster clock times for the two replayed batches are MODELLED from their logs under the 1.9.2 rules, not measured
  live; the release report prints them as a range under "MODELLED, NOT MEASURED". The live comparison is the next
  batch a repo runs on 1.9.2.
- The browser failure the stack-pool story aimed at (page loads aborted while a stack starts or stops) was never
  reproduced, so no browser setup is proven. The kit side stands: stacks stay up through a batch, and none starts or
  stops while a `--quiet docker` run goes.

Adopting:

1. The merge gate replaces the batch hold: build the next batch while the last is checked; merge with
   `node .saen/merge-story.mjs`, which says what to finish first. A guard override for the batch is no longer asked
   for.
2. `commands.runChecks` may print `STOPPED: <check name>` for a check that stopped at its first failing step; better,
   let it go on past a failure. A `commands.checksForChange` that uses the optional `SAEN_READERS` must print the line
   `READERS: used`; without it, a non-empty readers file makes the kit treat the answer as `FULL`.
3. For small runs beside a final run, give the `final` class a low minimum (`broker.classCpu`, for example
   `"4-18"`); a lease counts at no less than its minimum, so a high one keeps others waiting.
4. `drive.mjs start` refuses while the account's or the repo's Claude settings allow a whole tool (`Bash`, `Bash(*)`,
   `Edit`, `Write`) or a program that runs others (`Bash(node:*)`, `Bash(npx:*)`, a shell and the like): narrow
   those rules first.
5. A repo that hands out its own test stacks moves them into the broker's pool in one change:
   `docs/workflow/recipes/stack-pool.md`. Set the new `broker` keys only once every worktree has 1.9.2.
6. The watchman acts by default once installed; set `watchman.fix` to `off` to keep it to reports. Run
   `node .saen/watchman.mjs install` again after the sync.
7. Sync the kit, or commit anything that is no story merge on the integration branch, only at a batch boundary,
   right before the batch check: such a commit holds every later story merge until a green batch check covers it.
8. A unit record made on other pool stacks counts only once `broker.stacks.names` is committed on every default ref
   (`origin/HEAD`, `main`, `master`); until then only the exact `commands.unitAll` run counts.
9. The batch hold goes only where 1.9.2 is synced: a lead session in a checkout still on 1.9.0 keeps the old hold at
   story branches and worktrees. Sync every checkout and worktree of the repo.
10. Set `drive.maxUsd` and `drive.maxHours` only once every worktree has 1.9.2: an older kit calls the `drive` group
    unknown.

### From 1.9.1

A safety fix, one approvals fix, and lent room in the broker.

- `stop-server.mjs` refuses, with one line and nothing signalled, a Claude program (named `claude`, or an executable
  under a `claude/versions/` folder), an ancestor of a live Claude program, and a port in `standingServices` of this
  work tree or of any repo the watchman knows; settings it cannot read refuse. Just before the signal it reads each
  listener again (pid, start time, port) and signals nothing when one changed. 1.9.2 adds the alert's terminal rule:
  it refuses a listener with a terminal that no live Claude program holds (a person's server).
- Watchman `stray-server`: never lists those processes and ports, nor a listener with a terminal of its own. An item
  says "look at it" with port, pid, program, folder and age, and names the stop command only when the run ledger
  shows that a kit run started the process. A server whose ancestor is a live broker run is held by that run and not
  listed. The next pass closes the items the new rule would not list.
- Docs, the builder agent and the guard's kill line: an alert is not permission to stop a process. An owner edits a
  judge file only while no agent is at work in that folder, or with the commit in the same command.
- Approvals: a new Ready answer after stories are split or renamed passes; the stories are compared with the Ready
  record the README holds now, read at the first commit that held it, never an older record.
- Broker: booked but unused room is lent to waiting runs of any class (`broker.lend`, on by default). A running lease
  counts at 1.25 times its measured CPU and memory use, never below its minimum, capped by the idle CPUs and
  MemAvailable; a borrower's lease and `status` line say `lent`. When a lender's use rises, borrowers are lowered
  towards their minimum, newest first, within 30 seconds; no process is stopped and memory is never taken back.
  `off`, or no live caps, keeps the 1.9.0 booking rule.

## 1.9.0

Released 2026-12-16. Tarball `saenlabs-kit-1.9.0.tgz`, sha256
`b1cc496b43b3275c3729333dbbf13608b88bd87a07dc5a84ec129fba3b442583`.

- Check records: the kinds `rule-units` and `merge-readers` and `not-checked`, in a second store 1.8.x never reads.
- Guards: a slow approvals check uses the last approved verdict when nothing it reads changed, and names the slow part.
- Approvals: newest owner words and a bounded log tail are read, so a long session log no longer stops the check.
- Batch check: never the full chain; all units and changed screens, and what it skips is OWED to the run at the PR.
  With no change map and no `commands.keyChecks` it runs no browser check, and records them all as OWED.
- Agent lock: interpreter text that writes a judge file is refused, and a watch restores judge files changed by a call.
- Owner command: `saenlabs-kit set` changes a few settings on the owner's typed yes.
- Watchman: run-lost, slow and repeated refusal rules; attention items, a status file and `stop-server.mjs`.
- Token log: agent and story labels; no line lost in a worktree that names no epic.
- Compaction: a status line writes the context size, and a reminder asks to save state and compact at a checkpoint.
- Refusals: the override is read first, a fixed hard list takes none, and an owner-only one needs the owner's words.
- Approvals: three per epic; a changed mockup is listed in the PR report and needs no new yes.
- Speed budgets: fixtures and tests that hold hook and check times.
- Screens: stories name their screens; two stories of one batch never share one.
- Rule tests: `rule-units.mjs` runs rule tests when a story adds what they read, and refuses unsaved packages.
- Merge readers: `merge-check.mjs` checks what reads a story's files on the merged commit, without blocking.
  `readers` exits 3 when a story is not checked (owed), and the merger goes on; a fix on the branch clears a red.
- Full run: a gate list, a dry-run preflight, the smoke part first, a shard plan and re-run first after a red run.
- Release report: a speed table of eight measures, from logs a script wrote.
- Builders: a fixed return block checked against git, and broker runs bounded to the story's own tests.
- Test database: `test-db.mjs` gives each worktree its own database, so two never queue for one.
- Kit lock: in an approved epic's integration worktree, a change is kept only when it matches the committed kit source.
  A repo whose default branch holds no kit source is synced by the owner, in a terminal.
- Upgrade order: sync every repo and every worktree to 1.9.0 before `node .saen/hooks.mjs add`. The new user-level
  watch entries run only where `.saen/lock-sync.mjs` exists, so a repo or worktree still on 1.8.x sees nothing.
- Docs: each new rule stands once and the other files point to it.

### Added before release

- A story or fix is not ready without a green record of the whole unit suite (`unitsBeforeReady: false` turns it
  off). Work cut on kit 1.8.x is exempt.
- `merge-story.mjs`: one command for a story's merge checks. It stops without that unit record, and the batch check
  warns for a story merged by hand without it. An `--accept`ed red no longer blocks later merges until a newer red.
- Merge readers keep one worktree per epic, and leave a `unitAll` that takes no file list to the batch check.
- Batch check: keeps the logs of a green run, names skipped tests and unread stories, and says which browser checks
  it did not run.
- Builder limit: code files in `e2e`, `checks`, `journeys` and `browser` folders count as check files. A runner script
  under `e2e` or `browser` passes only beside one of the story's own checks.
- Screens: a screen and the pages under it collide.
- Check records: a commit of epic notes during a run no longer voids it.
- Check records: a run of `commands.unitAll` or `unitShared` started below the top folder is refused.
- Release report: fix time runs from the batch's last story merge to the first green of every part; else `not
  measured`, also for a batch with no green after its last merge, code changed after its first green, or owed checks no
  full run covers.
- Guard: the kill refusal names `stop-server.mjs`. With `alerts.ownerPush` on, an owner-only refusal asks for one
  push to the owner; the kit sends nothing.
- Docs: four short rules for the lead and agents.

### Known limits

- A unit run narrowed by an environment variable still counts; the batch check's own unit run catches it.
- In a story that changes `commands.unitAll` or `unitShared`, a run of the old command from a subfolder may still count.
- The builder limit does not see into a script that finds files itself (`find | xargs`, other loop forms or
  runner-script names), or through alias and package imports.
- The builder limit tells a helper from a check by its folder or name.
- A bare word equal to the story's own check name lets a runner pass though it may run more checks. The limit stops
  habit, not a deliberate trick; the watchman's `builder-heavy` item still shows a long run.

### Moved to later versions

Each waits in the roadmap and enters only after its trial or its evidence: the brief page, the status page, the
pipeline file, the Sonnet-by-default task checks, the staged moves and gates, the split rules per stage, the review
matrix, the phone push, and the watchman items tied to stages and cache reads.

## 1.8.7

Released 2026-12-15. Tarball `saenlabs-kit-1.8.7.tgz`, sha256
`afa0008871d0978a529b86bc146630b371c77f2b300e9ca7ef8675e69ca15fe2`.

Fixes to 1.8.6, from its review. Nothing else changes.

- A slow approvals check now passes by override only what an epic that is not approved would pass with one. In 1.8.6
  a good override also passed, when the check was slow, a move of the default branch's refs (`git update-ref` under
  `refs/remotes/`, `git remote set-head`), a write to a ref (`git branch -f main`, `git checkout -B main`), a fetch or
  push from the repo itself, and a `git` whose folder the guard could not know or that does not exist; these are
  refused again, with the slow line. The check's reading of each `git` is `slowRefusals` in
  `.saen/approvals-git.mjs`.
- The override log line of a slow check names what it passed: `approvals slow check: git <verb> in <folder>`.
- The mockup check's one read of the epic folder (`.saen/approvals-mockups.mjs`) follows every side of a merge
  (`--full-history`), and a mockup added in more than one commit, or ever deleted, is asked of git on its own. So a
  mockup deleted on a side branch and added again after the owner's words is judged late, as its own log says.
- `docs/reference.md` says how a slow check and the override go together.

## 1.8.6

Released 2026-12-15. Tarball `saenlabs-kit-1.8.6.tgz`, sha256
`eb781688efcb2d852659f58ec3716c911c689613d54d689279cc0240d26b70c9`.

A fix release for repos with a large epic, where the approvals check was too slow and every commit and merge was
refused. Nothing else changes.

- `.saen/approvals-mockups.mjs` reads the epic folder once, with one `git ls-tree` and one `git log`, instead of two
  git calls for each mockup a story links. On an epic with a few hundred mockups the check took over 8 seconds and the
  command guard refused every call; it now takes well under a second. The verdicts are the same: a mockup renamed
  inside the folder still counts as added at the rename, and a path the folder read does not hold is asked of git on
  its own, as before.
- The command guard now lets a good `SAEN_GUARD_OVERRIDE=<reason>` pass a call whose approvals check took over 8
  seconds, as it already did for an epic that is not approved. Each `git` call with a gate word needs the override
  (its own leading assignment, else the hook's), and the pass is logged to `guard-overrides.jsonl` with the pattern
  `approvals slow check`. Without an override the call is refused with the same line as before. A failed check, and
  a command with a fixed refusal (a commit date, `GIT_DIR=`, a write to the session logs or to the ref files, keys
  sent to another terminal, a text the guard cannot read or one over 64 KiB), take no override.

## 1.8.5

Released 2026-12-14. Tarball `saenlabs-kit-1.8.5.tgz`, sha256
`821ece1923ce6d200e254e58c49792654c186d773bf17406414246617d49e236`.

One complete check for each batch, one full browser run for each epic, and records that write themselves. A red full
run no longer asks for a second one: its failures are fixed together and only what the fix touches runs again. New
scripts in `core`: `.saen/batch-check.mjs`, `.saen/change-map.mjs`, `.saen/failure-log.mjs`,
`.saen/token-collect.mjs`, `.saen/settings-advice.mjs`, `.saen/pr-base.mjs`, `.saen/stricter-tests.mjs` and the
modules they use. Linux and macOS only, as before.

What is new:

- `node .saen/batch-check.mjs --epic <folder>` is the one check after a batch merge: all unit tests and the browser
  tests of the changed screens, side by side, with one record for each part. The target is about 10 minutes; it is
  printed, never a limit. With `checks.batch` on, the next batch waits until every part is green.
- `node .saen/full-check.mjs start` is refused until the unit tests are green on that commit, and with room for fewer
  than 6 shards (`fullCheck.minShards`, `fullCheck.cpuPerShard`). It goes on after a red part and lists every failure.
- After a red full run whose list is complete: fix every failure, run the unit tests, then `rerun.mjs`. A new full run
  is asked for only when the fix touches something every screen uses, or when a list, link or record is in doubt.
- `fullCheck.only` names the commands that run only inside `full-check.mjs`; the command guard and the
  broker refuse them elsewhere.
- A second full run is refused while re-runs can continue the last one; `full-check.mjs start --again "<reason>"`
  starts it all the same and is logged.
- The command guard no longer takes words in a `sed` script, or in `git log --grep`, for commands.
- The broker counts who can start, names a holder that keeps a shared name too long (`broker.stackHoldMinutes`), and
  hands a command's arguments on unchanged where it limits CPU and memory through systemd.
- A saved map of which checks touch which app files is kept for the repo's `commands.checksForChange`. With no map, or
  one older than `batchCheck.mapMaxCommits`, every browser test runs.
- `node .saen/token-collect.mjs --epic <folder>` writes the epic's token lines from Claude Code's own logs. A main
  session counts for one epic at a time.
- `node .saen/failure-log.mjs` lists every failed run and guard override of an epic, and holds the cause, fix and
  prevention of each. For an epic under the new rules, the release report is refused while one has no cause.
- A PR stacked on another epic's branch is counted from that branch. A test that was only made stricter is listed in
  `stricter-tests.json`, and the owner answers for each in the PR report.
- Approvals: an answer given again in the question box repairs a record, a typed message that only quotes the words
  moves no approval, and the log a record names is found in any folder of the repo's worktrees.
- The command guard refuses `tmux kill-server` and `tmux kill-session` on the default server, which holds every session
  of the computer; `tmux -L <your socket>` is free.
- The sync names each setting the repo has not set and what that costs; `settingsSilenced` holds the ones it does not
  need, each with a reason.

Adopting:

- By itself, on the next sync: the new scripts and docs, the approvals, `tmux` and broker changes, and the advice on
  settings. **A repo without `commands.unitAll` keeps the 1.8.4 rules** for the batch check, the full run and the PR.
- Set in `.saen/process.json`, with the sync. An older kit calls the new settings that are not commands unknown
  (`fullCheck.only` here, and `settingsSilenced`): set those only once every worktree has 1.8.5.

  | Setting | What the repo gives |
  |---|---|
  | `commands.unitAll` | every unit test that needs no shared stack; this one turns the new rules on |
  | `commands.unitShared` | the few unit tests that need the shared stack |
  | `commands.checksForChange` | prints the browser tests a change touches, or `SHARED`, or `FULL` |
  | `commands.runChecks` | runs the tests named in `$SAEN_FILES`; the one line `FULL` there means every browser test |
  | `commands.keyChecks` | the key journeys, run when a change touches something every screen uses |
  | `commands.failureList` | prints `name<TAB>text` for each failed check of the run in `$SAEN_RUN_DIR` |
  | `fullCheck.only` | the commands that start the full browser run, refused outside `full-check.mjs` |

- `unitAll`, `unitShared`, `runChecks` and `keyChecks` read their CPUs from `$SAEN_CPUS`; `{cpus}` is not filled in.
- `commands.verifyPr` goes on after a red part and writes three things: the results of every part to the folder
  `$SAEN_RUN_DIR`; the one line `complete` to the file `$SAEN_COMPLETE_FILE`, only when every part and shard ran; and
  its map of which checks run which app files to the folder `$SAEN_MAP_DIR`. Without `complete`, a red run needs a
  whole new full run. It reads the number of shards from `$SAEN_SHARDS`.
- An epic in progress goes on under the 1.8.4 rules until its branch has merged a default branch that sets
  `commands.unitAll`. Old records are read as they are. `docs/reference.md`, "The batch check and the full run", has
  each variable and file.

## 1.8.4

Released 2026-12-11. Tarball `saenlabs-kit-1.8.4.tgz`, sha256
`5cbfeaf91c3b3a5408e90a9c9a5cf80f8c0170a49e7411d2e4fdf645eb1f2476`.

The kit does what its text says: a fact check of the flow page and a dry run in a throwaway repo
found places where docs and scripts disagreed or a gate passed with nothing behind it. New scripts in `core`:
`.saen/hooks.mjs`, `.saen/fail-before.mjs`, `.saen/epic-data.mjs`, `.saen/epic-compare.mjs`, `.saen/work-state.mjs`,
`.saen/skipped-tests.mjs` and the modules they use. Linux and macOS only, as before.

What is new:

- Mockups the owner sees: the plan page has a Mockups section after the brief that shows each file of
  `_evidence/mockups/` (pictures as pictures, HTML in a sandboxed frame with scripts off), grouped by the story that
  links it. A story links its mockups from "Screens and flow", never from `BRIEF.md`, which is not edited after the plan
  answer. `UI approved` counts only when every story with screens links a mockup committed before the owner's answer.
- The full check starts where `optIn.agentLimits` or `checks.pr` is on. After a green full run, a chain of passing
  re-runs (`rerun.mjs` writes a record) counts in place of a new full run; a red run, a `FULL` re-run, a gap or a story
  built after the full run asks for a new one. `optIn.localGate`'s push rule still counts only a full pass.
- `node .saen/fail-before.mjs run` makes the base worktree, brings in the new test files, runs each on its own and
  records it; the PR rule asks for a failing run of every new test file.
- `approvals.mjs check` reads the log of the session each record names, and exits 1 when the words were not checked.
- `plan-page.mjs` works with no brief; `story-scope.mjs` accepts the story's own file and evidence; a worker's refused
  build points to `escalate.mjs`.
- `node .saen/agent-runs.mjs so-far` writes the main session's usage before it ends, with no double count.
- `node .saen/hooks.mjs check` lists the hook entries the Claude settings lack and `add`, which the owner runs in a
  terminal, adds them with a copy of the old file. The sync prints one line while any is missing and edits no settings.
- `node .saen/epic-data.mjs` writes one data file for an epic, and `node .saen/epic-compare.mjs` compares epics across
  repos on this computer; missing data is written as missing, never as 0.
- Pair mode: the worker stays open until the release check has passed.
- `commands.skipList` and `skips-allowed.json`: a run that skipped a test passes only when each skip is allowed, with a
  reason; with no command the run says the skips were not checked.
- The final class's CPUs follow the computer's size, and `--ports <n>` leases test ports from `broker.ports`.
- Every run that writes a check record refuses during an unfinished merge, rebase, cherry-pick or revert and on a tree
  that is not clean.
- The session guard holds for the handoff of the epic the session works on, never a finished one's. READY asks for the
  story's token line where the token hook is set up. Questions to the owner use the question box, and an answered
  question is not asked again.
- The docs and the flow page (`docs/how-sl-kit-works.html`) say what the 1.8.4 scripts do.

Adopting:

- By itself, on the next sync: the new scripts, the corrected docs, the stricter gates above, the final class's CPU
  range and the one `hooks:` line.
- The owner runs, once per computer or repo: `node .saen/hooks.mjs check`, then `node .saen/hooks.mjs add` in a
  terminal. Set `commands.skipList` to name skipped tests, and `broker.ports` only once every worktree has 1.8.4
  (move fixed test ports out of its range, `"20000-20999"` by default).
- An epic in progress goes on. Old records are read as they are. Two demands are new: a failing run of each new test
  file (one `fail-before.mjs` command), and mockups for an epic whose `UI approved` answer comes after 1.8.4 reaches
  the default branch. Until a repo runs 1.8.4, ask each approval in its own question.

## 1.8.3

Released 2026-12-10. Tarball `saenlabs-kit-1.8.3.tgz`, sha256
`17bacfe80bb88527b43a1ec4c4f4b11f1d170a59b1311967d733d625868eebad`.

Lead and worker sessions. A repo can run each epic with two sessions: a lead the owner talks to, and a worker that runs
every build, merge, check, review and fix agent. Files are the contract between them; a message carries no decision.
`sessions.mode` in `.saen/process.json` is `single` (the default: no pair rule applies) or `pair`. New scripts in
`core`: `.saen/session-roles.mjs`, `.saen/sessions.mjs`, `.saen/escalate.mjs`, `.saen/stage.mjs` and
`.saen/approvals-sessions.mjs`. New in `guard`: `.saen/pair-guard.mjs`, `.saen/pair-files.mjs`, `.saen/ask-guard.mjs`
and `.saen/session-pair.mjs`. Linux and macOS only, as before.

What is new:

- Roles: `docs/epics/SESSION-ACTIVE.md` of the main worktree names the lead, the former leads and the worker by session
  id; `node .saen/sessions.mjs` claims, replaces and releases them and writes the pointer lines. A session claims only
  for itself, the lead in the main worktree and the worker in the epic's, and a role counts only there, whatever the
  file says. Another session replaces a lead only when its log has been still for 3 minutes. The session guard tells a
  session with no role its id on its first prompt. The mode is read from the default refs' committed settings, so a
  branch cannot turn the split off.
- The lead does not build: in `pair` mode the lead, and a session with no role, start only research and drafting agents,
  make no story branch or worktree, commit only under `docs/epics/`, and start no heavy run; nobody opens a session with
  `claude` from a command. `node .saen/sessions.mjs show` and the first prompt name each hook entry that is missing
  (`not enforced: <entry> is missing`), and a kit file of these rules that the kit lock lists and that is gone is a
  refusal.
- The worker does not ask: the new ask guard (`AskUserQuestion`, a `PreToolUse` hook entry) refuses the worker's
  question, and that of any session opened outside the main worktree. The worker writes `node .saen/escalate.mjs add`
  and sends the lead the one line it prints; the lead answers in `ESCALATIONS.md`.
- Approvals: each record names the lead's session, `(session <id>)`; the gate finds that log by its id in the
  main worktree's project folder and runs its usual checks on it. The worker's log never counts as the owner's. In both
  modes an empty `## Approvals` in one checkout no longer hides the records in the epic's worktree.
- Stages and heartbeat: `node .saen/stage.mjs` writes the worker's stage lines to `STATUS.md` and refuses a new one
  while the handoff is older; the lead's prompt shows the new lines, the open escalations and a released or silent
  worker; the rule `session-idle` watches both sessions.
- Texts: `docs/workflow/sessions.md` says who does what, how to open, hand over, compact or clear, and close each
  session, and what the guards refuse; `/sl-sync-it` writes the pointer through `sessions.mjs` in `pair` mode and
  `/sl-epic-new` asks the owner only in the lead; the handoff template has a "Stage line".
- Idle, in `pair` mode: neither session is idle while a lease, a waiting run or a live run-ledger entry of the repo is
  there, the lead is not idle while the worker is active, and the lead's prompt uses the same test for a silent worker.
  A run-ledger entry that keeps a server, a browser or a stack up does not count.
- Answers: the worker's session guard names each answered escalation once, on a prompt or by holding one Stop. The
  lead's prompt names an unreadable entry, and `answered` with no answer is unreadable.
- Handoff: in `pair` mode the guard reads the epic's `HANDOFF.md` in the worktree on its integration branch, else in the
  main checkout, for the lead too.
- Hook entries: `node .saen/watchman.mjs hooks --print` prints the command guard with its whole matcher and the
  agent-start guard; in `pair` mode the watchman's hook check asks for both, and for each tool of the matchers.
- Stage lines are read from the `## Worker stages` section only.
- A lead that another session replaced is told so on each prompt.
- `docs/workflow/bug-path.md` says who runs a fix-lane fix in `pair` mode: the worker, in a worktree of its own.

Adopting:

1. Run the sync. A repo that does not set `sessions.mode` stays on `single` and needs nothing else. Two things differ
   from 1.8.2 there: the approvals gate passes over an empty `## Approvals` when another checkout of the epic holds the
   records, and `node .saen/watchman.mjs hooks --print` prints more entries (the watchman does not ask for them in
   `single`).
2. To use a pair, first stop tracking `docs/epics/SESSION-ACTIVE.md`, before `pair` is on: if `git ls-files` prints it,
   run `git rm --cached docs/epics/SESSION-ACTIVE.md` once; add that path as a line of `.gitignore`; commit both. While
   git tracks it, `node .saen/sessions.mjs claim` refuses. With `pair` on already, the owner runs it in a terminal.
3. Add every hook entry the pair needs to the repo's committed `.claude/settings.json` (`node .saen/watchman.mjs hooks
   --print` prints them): `PreToolUse` for the command guard with the whole matcher
   `Bash|Monitor|Write|Edit|MultiEdit|NotebookEdit` (widen an older `Bash`), the agent-start guard
   (`Agent|Task|Workflow|EnterWorktree`) and the ask guard (`AskUserQuestion`); `UserPromptSubmit`, `Stop` and
   `SessionStart` for the session guard. The watchman names what is missing in `pair` mode.
4. Commit `"sessions": { "mode": "pair" }` to `.saen/process.json` on the default branch, with the
   `guard` layer (without it `node .saen/opt-in.mjs show` prints `not enforced: no guard layer`). Switch between epics,
   not in the middle of one: records written before the switch name no session, so the owner approves again.
5. Where the watchman timer is installed, run `node .saen/watchman.mjs install` again, so its copies include the
   session-role and stage files.
6. Open the lead in the main checkout and the worker in the epic's worktree; each claims its role with the id its first
   prompt prints (`docs/workflow/sessions.md`). The owner types each approval in the lead session, at its terminal.
   Remote Control on the lead is for following along; whether an approval sent through it counts is not verified yet.
7. A worktree cut before the sync runs the older guards, with no pair rule: merge the default branch into it first. An
   epic that changes two repos is out of scope: set `pair` in one of them only.

## 1.8.2

Released 2026-12-10. Tarball `saenlabs-kit-1.8.2.tgz`, sha256
`72f2d568d755d1dff85a29e1c2ccd5e1bcc6c92302ae803eb0149e4d4b71a5d3`.

Enforced checks and real measurement. The check order of 1.8.1 was text; now each step leaves a record that a script
reads, the full run's time limit follows the machine, and every epic can print its real time and tokens by stage. New
scripts in `core`: `.saen/check-records.mjs`, `.saen/check-gate.mjs`, `.saen/full-check-time.mjs`, `.saen/usage.mjs`,
`.saen/story-ready-records.mjs`, `.saen/watchman-sessions.mjs` and `.saen/approvals-exempt.mjs`. New in `guard`:
`.saen/logs-guard.mjs` (the command guard's session-logs scan, moved out of it) and `.saen/session-handoff.mjs`. Linux
and macOS only, as before. The optional CI skip is not in this release.

What is new:

- Check records: `node .saen/broker.mjs run --record <kind> ... -- <command>` writes one line to the repo's record store
  (`<state folder>/check-records/<repo id>.jsonl`, 16 MiB, one file kept) after the command ends: `own-tests` and
  `live-call` with `--story`, `light-check`, `fail-before` and `cut-rerun` with `--epic`. A line holds the commit,
  whether the work tree was clean, the exit code and each named file with its hash, never the arguments. `node
  .saen/check-records.mjs list [--kind K] [--story S] [--epic E]` prints them (`docs/reference.md`, "Check records and
  the gates"). The store is a chain: each line carries `prev`, the sha256 of the line before it, and appends take a
  lock file. A line added or changed by hand breaks the chain, and every check that reads the store then prints its
  "cannot be read" line instead of passing. `full-check.mjs` adds a sixth kind, `full-run`, after each run; it is
  never written through `--record`.
- READY: with `checks.ready` on, `node .saen/story-ready.mjs --story <file> --base <ref>` also refuses a story with no
  passing, clean `own-tests` record that covers its tip and holds each new or changed test file (`checks.testFiles` adds
  patterns), a story whose header names a live service (`**Live service**: <name>`, new in the story template) with no
  `live-call` record, and a story whose `DW-n` requirement text differs from the copy on the base.
- Batch and PR: with `checks.batch` on, the command guard refuses a new story branch or worktree while a merge of the
  integration branch has no passing `light-check` record. With `checks.pr` on, `gh pr create` on the epic branch and
  `release-report.mjs check` refuse a PR with no `fail-before` record on the base commit, no passing full run covering
  the head, or a cut file not cleared by a `cut-rerun` record. `node .saen/check-gate.mjs batch|pr --epic <folder>`
  prints the same lines for a repo without the `guard` layer. With any `checks.*` on, the guard refuses a write into the
  record store: only the broker writes it.
- Full run: with `fullCheck.timeScale` `"load"` (the default) the time limit grows with the load and the lease grant, at
  most `fullCheck.maxScale` (3) and 720 minutes; the check command gets `SAEN_TIME_SCALE`, `SAEN_DEADLINE`,
  `SAEN_LOADED=1` over a scale of 1.2 and `SAEN_CUT_FILE`. A file or group the limit cut goes to that file
  (`parallel-suite.mjs` writes `group:<name>`), the run's result is `cut` (never `passed`), and `node
  .saen/full-check.mjs cut` lists each line. A repo's own planner saves no times from a loaded or cut run.
- Usage: `node .saen/usage.mjs <epic folder> [--json]` prints real time and tokens by stage and by story, and the epic's
  check runs; the release report carries them under `## Usage by stage`. The token hook adds `start` and `end` to each
  line and accepts `Stage: plan`, `batch-check`, `final` and `release` beside the old stage names.
- Sessions: the watchman reports a main session with work in flight and no change for `watchman.sessionIdleMinutes` (20)
  as rule `session-idle`, level `owner`. The session guard accepts `docs/releases/<slug>/HANDOFF.md` as the handoff,
  judges it against the session's own worktree and branch, and says so when the handoff names other work.
- Repo drift: `saenlabs-kit check` reads `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.claude/CLAUDE.md` and
  `.github/copilot-instructions.md` and prints a problem line for each line that contradicts a kit rule it knows
  (`builder-suite`, `builder-none`, `batch-full`, `approval-per-step`, `ai-trailer`), and one when the committed
  `.claude/settings.json` does not turn AI attribution off. `drift.allow` accepts a line.
- Guard Lows carried from 1.8.1: the logs scan reads `cd -`, `popd`, `bash -c`, a heredoc to a shell, `ln`, a variable
  path and a glob; the default branch's refs are protected against `git config remote.origin.fetch` and a write under
  `.git/refs/remotes`; the guard is smaller.
- Approvals Lows carried from 1.8.1: `saenlabs-kit exempt <folder>` is the one way to change the exemption list, which
  the gate also keeps for each computer; the plain kit check reads the list's history as the CLI's does; story ids are
  compared as numbers; `chore/`, `deps/`, `docs/`, `dependabot/`, `fix-` and `release-` names are never story branches;
  the bug-lane words are whole words in both scripts; a transcript line is read 64 KiB first, and in full only when no
  line break is in it, so a very long log reads fast.
- Texts: the check order names each record, its command and the script that refuses without it
  (`docs/workflow/build.md`, steps 3 to 5; `docs/workflow/finish-and-release.md`, "Final gate"); a builder never changes
  a contract value, a fixed name, a check's input, a test's expected value or a Done When line to make a check pass; the
  settings table has a row for each new setting; a test now keeps outside stacks and product files out of `core`.
- Review fixes before the release. Gates: the command guard, `check-gate.mjs`, `story-ready.mjs` and
  `release-report.mjs check` read `checks.*` from the default branch's committed settings, so a branch cannot turn a
  gate off. The batch rule counts every first-parent commit of the integration branch that
  changes a path outside the epic folder, whatever the merge style. The PR rule reads `gh pr new` and every head form
  gh accepts (`-H<b>`, `--head=<b>`; the last one wins), refuses a head it cannot read (a variable, a substitution),
  needs the last batch's `light-check` record, trusts only a `full-run` record of the epic (`node .saen/full-check.mjs
  start --epic <folder>`; result `pass`, or `cut` with each cut file cleared by a later clean `cut-rerun` at the same
  commit with the same sha256; `changed`, `incomplete` and `fail` never pass), and counts a `fail-before` run only with
  an exit from 1 to 125 and no signal. With any `checks.*` on, a missing `check-gate.mjs` that the kit lock lists is
  refused. The records folder is guarded as the session logs are: globs, links, `cp`, `mv`, `tar -C` and a working
  folder inside it. READY: `--base` must be the epic's integration branch or its merge base with the story; a story
  file with two `## Done When` sections is refused; a story with no live service whose diff adds a network call is
  named. Sessions: a lead waiting on builders is not idle (its subagents' transcripts and the worktrees its open
  run-ledger entries name count), and the idle limit is the session's own repo's. Usage counts a resumed agent once.

Fixes:

- The session guard held every stop while the handoff was stale, so a session waiting on the owner, or one whose
  `SESSION-ACTIVE.md` named an old epic, saw "Stop hook reported a problem" at each turn end. It now holds a stale
  handoff once per session per handoff state (the session id, the handoff's path and its file time; the mark
  `<session id>.stale` sits beside the session's `.ping` mark in `<git folder>/saen-session-guard/`). Later stops in
  the same state go through, exit 0, with one notice line on stderr; a new hold comes only when the handoff changes. A
  mark that cannot be read or written is no hold and one notice line. `stop_hook_active` and the other-work line's
  once per session and line are unchanged.
- `story-ready.mjs` and `release-report.mjs check` read `checks.ready` and `checks.pr` from HEAD's committed settings,
  so a story branch that committed `checks.ready: false` skipped READY's records check. Both now read `checks.*` with
  the gates' reader (`readDefaultChecks`, in `opt-in.mjs`), from the default branch's committed `.saen/process.json`,
  and settings in error there print `checks: the default branch's .saen/process.json is in error: <why>`.
  (`docs/workflow/settings.md` and `docs/reference.md` say so.)
- In a shallow clone, `process-kit-check.mjs` and `saenlabs-kit check` reported `approvalsExempt: not checked (shallow
  history)` as a problem and exited 1, which failed every CI job that checks out at depth 1. It is now a `note:` line
  that says how to check the list (`git fetch --unshallow`), and the exit is 0 when nothing else is wrong. A full clone
  still reports a grown or missing list as a problem.
- `full-check.mjs wait` and `status`, read in the moment between a runner saving its result and ending, said nothing
  about processes left when the runner could not list its group. They now print `still running: cannot be read`, as they
  did once the runner had ended, and `stop` reads again until the runner has ended. A new test keeps every `core` script
  to imports of Node built-ins and `core` files.

Adopting:

1. Run the sync. Where the repo takes the `guard` layer, `checks.ready`, `checks.batch` and `checks.pr` are on by
   default: READY needs an `own-tests` record, a new story branch needs the previous batch's `light-check` record and
   the epic PR needs a `fail-before` record, the last batch's `light-check` record and a full run of the epic
   (`node .saen/full-check.mjs start --epic <folder>`, or started on the integration branch). Set one to `false` in
   `.saen/process.json` to keep the 1.8.1 behaviour for it; a repo without the `guard` layer has all three off until
   it sets them. Builders and the merger run their one check as `broker.mjs run --record ...`
   (`docs/workflow/build.md`).
2. Add the token hook's two entries, `SubagentStop` and `SessionEnd`, to the repo's committed `.claude/settings.json`
   (`docs/reference.md`, "Usage and the token hook"; `node .saen/watchman.mjs hooks --print` prints them), and put one
   `Stage: <stage>` line in every agent prompt the lead writes, so `usage.mjs` has figures to print.
3. Turn AI attribution off in the committed `.claude/settings.json` with `"attribution": false` (Claude Code 2.1.281 or
   later); `saenlabs-kit check` now reports a repo that does not, and any line of its instruction files that contradicts
   a kit rule.
4. A repo with its own planner or time file (a `--save-times` option, a check map) makes it save no times when
   `SAEN_LOADED=1` or the file named by `SAEN_CUT_FILE` holds a line, and write its map for the files that did finish.
   The kit ships the signals and the rule; the repo's script applies it.
5. A repo that took the exemption list keeps it: the first read on each computer records it, and later additions go
   through `saenlabs-kit exempt <folder>`.
6. A record store left by a pre-release 1.8.2 run has lines without `prev` and reads as a broken chain: delete
   `<state folder>/check-records/<repo id>.jsonl` (and its `.1`), do not edit it. No released kit wrote records before.
7. A repo that takes a layer this package does not ship syncs through the CLI that vendors the kit for it; that CLI
   now records `approvalsExempt` at the first sync, as `saenlabs-kit sync` does, so nobody writes the list by hand.


## 1.8.1

Released 2026-12-08.

Approvals before any build, enforced. An epic asks the owner at most three times, and a script, not a text rule,
refuses to build until each answer is recorded, with the owner's own words found in the session log. New scripts in
`core`: `.saen/approvals.mjs`, `.saen/approvals-transcript.mjs`, `.saen/approvals-records.mjs`,
`.saen/brief-warning.mjs` and `.saen/plan-page.mjs`. New in `guard`: `.saen/agent-start-guard.mjs`,
`.saen/approvals-guard.mjs` (the gate's checks, which both guards use) and `.saen/approvals-git.mjs` (how it reads the
words after `git`). Linux and macOS only, as before.

What is new:

- The order of asks: one plan answer for the brief, the stories and the batch plan together, shown as a page; the
  mockups only when a story has screens; "Ready to implement?" last. With no screens there is one question,
  "Approve the plan; ready to implement?". There is no separate brief approval before the stories any more, and the
  brief template has no `**Approved**:` line. Each answer is recorded under `## Approvals` in the epic's `README.md`
  (`docs/workflow/plan.md`, "Approvals"). `/sl-epic-new`, `docs/WORKFLOW.md`, the templates and the bug path follow it.
- `node .saen/plan-page.mjs <epic folder>` writes `_evidence/plan.html` from the brief, `BATCHES.md` and the stories,
  with no tokens and no script in the page; `/sl-epic-new` links it in the plan question.
- `node .saen/approvals.mjs check <epic folder> [--transcript <file>]` prints whether the epic's records hold. A record
  counts only when its words are in a real message of the owner in the session log; a record whose words are not
  found counts as missing. `node .saen/story-ready.mjs` prints the same verdict.
- The guard layer's gate (`docs/reference.md`, "The approvals gate"): `command-guard.mjs` refuses a story branch or
  worktree, and on a story branch, in a story worktree or on the epic's integration branch a code commit and a `merge`,
  `cherry-pick`, `revert`, `am`, `rebase` or `pull` (not with `--abort` or `--quit`), for an epic that is not approved,
  and `.saen/agent-start-guard.mjs` (`PreToolUse` on `Agent|Task|Workflow|EnterWorktree`) refuses a builder's start.
  The last line of a refusal ends with `Override: SAEN_GUARD_OVERRIDE=<reason>, logged.`; the override is logged to
  `guard-overrides.jsonl`. Review, fix and release branches, the bug lane (one answer, `Plan approved`) and the epics
  the kit lock lists in `approvalsExempt` are left alone. A story branch is one whose name fits
  `approvals.storyBranch`, or holds a story id with a `STORY-<id>-*` file anywhere in the name (`feat/login-12.1`,
  `12.1/impl`). With the gate on, the command guard also refuses, with one fixed line each, a command that sets
  `GIT_COMMITTER_DATE` or `GIT_AUTHOR_DATE` for `git`, a command that writes into the session logs
  (`~/.claude/projects`; a mention of `.claude` or a read passes), a command over 64 KiB that the check would read,
  and a write to the default branch or its remote-tracking ref (a `fetch` or `pull` refspec whose target is one of
  them, a `push` to `.` or a path, `branch -f`/`-m`/`-c`, `switch -C`, `checkout -B`, `update-ref`, `symbolic-ref`;
  a plain `git fetch`, `git pull` or `git fetch origin main` passes; review D M1); a check that takes over 8 seconds
  is refused too (`docs/reference.md`, "The approvals gate").
- `node .saen/brief-warning.mjs` (a `PostToolUse` hook, `core` layer) prints one line, once for each session and
  folder, when a story file is written into an epic folder that has no `BRIEF.md`, unless the story is a bug-fix story.
  It never refuses anything.
- Settings: `approvals.since` and `approvals.storyBranch` (`docs/workflow/settings.md`). The kit lock records
  `approvalsExempt`, the epic folders git tracks at the repo's first sync at 1.8.1 or later (an untracked or empty
  folder is not listed). An `approvals` group that
  is not an object, or holds a key other than these two, is a settings error: the gate refuses every build, it does not
  read the group as empty (and so does not turn off).
- `node .saen/story-ready.mjs` prints `ready (<n> items)` only when the epic is approved too, offers no override (only
  the guard reads `SAEN_GUARD_OVERRIDE`) and exits 3 when the approvals settings are in error. `brief-warning.mjs`
  counts a story as a fix by the gate's own test (a word that starts with fix, bug or regression), so the warning and
  the bug lane agree.
- The gate is on once the lock's `approvalsExempt` is on the default branch, or from `approvals.since` when a repo
  sets it: a repo that syncs 1.8.1 has the gate on once the sync's commit is on the default branch (the gate reads the
  settings and the lock committed there). With neither the gate is off. Only the epics in `approvalsExempt`, the epic
  folders there at the first 1.8.1 sync, are exempt, so work in flight is not blocked; no date exempts an epic, and
  `check` reports a name added to the list after that sync. An exempt epic stays exempt for all its stories, a story
  added later too. A repo whose sync tool writes no list has no exempt epic: once `approvals.since` turns the gate on,
  every epic is gated, the ones in flight too.
- The agent-start guard also reads `Workflow` and `EnterWorktree` calls (review A M9): every string in the input counts
  as the prompt, `EnterWorktree` as a worktree start, and a workflow script that names `sl-builder` as a builder start.
- The settings are read from every remote default ref (`origin/HEAD`'s target, `origin/main`, `origin/master`; local
  `main` or `master` only when none resolves), and the gate is on when any says so (review A M5): moving `origin/HEAD`
  no longer turns it off. No default ref while the work tree holds a date is a settings error, not "off".

Checks run at the end:

- Builders write and commit their tests and run their own new or changed test and check files once: never the whole
  suite, and never zero runs. The seconds-long compile check of the files they changed stays. They record their build
  start and end times in the story evidence, and the READY check reads that evidence. Check lines nobody ran failed
  later, and batch checks that re-ran them grew long. Every Done When item still has a test.
- Batches are as big as file independence allows, usually 2 or 3 per epic. Each batch merge gets one light check, run
  once by the merger through the broker: the sync check, a type or syntax check of the changed files, and the batch's
  new tests with the existing tests that run the files it changed. Never the full suite, unless a shared file changed.
- At the end: one fail-before run of the epic's new test files against the base commit, with only the tests checked
  out, and one full run on the final commit from a clean build, with the reviews on the frozen code beside it.
- The fix pass re-runs only the tests it touches, with no re-review; a later re-vendor or release re-runs only what
  changed; the live-session gate runs once per epic, only for guard or hook changes.
- Text tests pin key lines (the asks, the check order, exact refusal lines), not whole paragraphs.
- Four check guards (`docs/workflow/finish-and-release.md`, "What still guards quality", items 7 to 10): a timing
  failure is compared with the last release (the same command at the previous release tag, the median of three runs)
  before it may be called load; a fix or a story that changes a shared risky file (the command guard, the approvals
  scripts, the broker, `full-check.mjs`, the lock and sync scripts, the schema, a migration, the router, the store,
  the app shell) runs its own tests once before it is merged; the final run's temp folder is on the real disk; one
  pack and one vendor at the end, and a later re-pack only after a fix to a packed file.
- `full-check.mjs`: when the system temp folder is tmpfs or ramfs, the check gets
  `TMPDIR=$XDG_CACHE_HOME/saen-kit/tmp/<run id>` (else `~/.cache/saen-kit/tmp/<run id>`; 0700), recorded as `tmp`
  in `started`, and the folder is removed after the run. It is never inside the kit's state folder (`~/.saen-kit`),
  whose temp-path checks would fail the run's tests. When the cache folder is not known to be on disk, or is inside
  the state folder, the temp folder is kept and `started` says why (`tmpKept`).
- What still guards quality (`docs/workflow/finish-and-release.md`, "Final gate"): each builder runs its own new or
  changed test files once; the fail-before run is a gate (a new test that passes on the base commit is fixed or
  replaced, never accepted); the full run is from a clean build; a fix that touches a shared file re-runs the full
  suite; the security review and the final review are unchanged, and their findings are fixed with tests; a failure
  that survives two fixes is escalated, never skipped, and no test is weakened.

Adopting:

1. Run the sync. It writes `approvalsExempt` (the epic folders there now) into the kit lock; commit it to the default
   branch, and the gate is on. Every epic folder made after that sync is gated; the ones in flight stay exempt. Only
   folders git tracks are listed: commit the epics in flight first. A repo that syncs with another tool, one that
   writes no list, syncs once with `saenlabs-kit sync` or writes `approvalsExempt` into its kit lock before it sets
   `approvals.since`; else every epic in flight is gated.
2. Add the two hook entries to the repo's `.claude/settings.json` (`docs/reference.md`, "The approvals gate"):
   `agent-start-guard.mjs` under `hooks.PreToolUse` with the matcher `Agent|Task|Workflow|EnterWorktree`, and
   `brief-warning.mjs` under
   `hooks.PostToolUse` with the matcher `Write|Edit|MultiEdit`. The sync never edits that file. Widen the command
   guard's `hooks.PreToolUse` matcher from `Bash` to `Bash|Monitor|Write|Edit|MultiEdit|NotebookEdit`
   (`docs/reference.md`, "Using the guard"), so a write to the session logs through a file tool is refused too.
3. Without the guard layer a repo gets only the warning and the `story-ready` check: nothing blocks a worktree, a
   builder or a commit.

The transcript format is Claude Code's own and not a documented contract (read against 2.1.331 and 2.1.332). If it
changes and no owner message is found, the refusal says so, and `SAEN_GUARD_OVERRIDE=<reason>` passes, logged.

## 1.8.0

A repo that syncs 1.8.0 changes no setting by surprise: every new setting is off or harmless until it is set, and the
new scripts do nothing until a repo calls them. One behaviour changes, rule 6 (below).

New scripts in `core`: `.saen/broker-idle.mjs`, `.saen/broker-log.mjs`, `.saen/broker-psi.mjs`,
`.saen/broker-stacks.mjs`, `.saen/broker-status.mjs`, `.saen/kit-feedback.mjs`, `.saen/model-check.mjs`,
`.saen/require-lease.mjs`, `.saen/review-tier.mjs`, `.saen/size-check.mjs`, `.saen/stack-doctor.mjs`,
`.saen/story-ready.mjs`, `.saen/watch-agent.mjs`, `.saen/watchman.mjs`, `.saen/watchman-install.mjs` and
`.saen/watchman-rules.mjs`. New texts in `core`: the PR template `docs/epics/_pr-template.md` and the recipes in
`docs/workflow/recipes/` (a story database, a progress reporter, a port check). New in `guard`: `.saen/agent-runs.mjs`.
New in `skills`: the agent roles `sl-builder`, `sl-reviewer`, `sl-walker` and `sl-merger` (`.claude/agents/`). Linux
and macOS only, as before.

Behaviour change:

- Rule 6: a `builder` or `nightly` run that gains no CPU time and shows no change in its progress file or output for
  `broker.idle.stopMin` minutes (30 when missing) is stopped, and `broker.mjs run` prints
  `broker: stopped '<what>' after <m> min idle (rule 6); do not retry, report it` and exits 75. A run that is idle for
  `broker.idle.reportMin` minutes (15 when missing) is reported first. A `final` or `release` run is only reported,
  never stopped.

The broker:

- A run that waits says why: `broker: <class> '<what>' waits <m> min: <reason> (queue <k>)`, and `node .saen/broker.mjs
  status [<lease>]` shows each lease's class, what it runs, its repo and age, its progress line and its expected end,
  and each wait's age and reason. A run stopped with Ctrl-Z that still waits is freed with `node .saen/broker.mjs
  release <id>`.
- The reserve is capped: `broker.reserveCpu` and `broker.reserveMemGb` keep at most a quarter of the computer.
- A stack pool, where a repo sets `commands.stackUp`: a run that names `--needs stack` takes a stack the broker
  starts, resets and stops with the repo's own `commands.stackUp`, `commands.stackReset` and `commands.stackDown`,
  within `broker.stacks`. `node .saen/stack-doctor.mjs` runs the repo's `commands.stackDoctor`.
- Memory pressure (`broker.psi`), a wall-time report (`broker.maxWall`), the CPUs of a `final` or `release` run
  (`broker.classCpu`), an event log of the broker, and a progress file a run writes through `SAEN_PROGRESS_FILE`.
- `node .saen/require-lease.mjs [--needs <name>[,<name>]]` refuses a run that holds no lease, for a repo's browser setup
  and `commands.stackUp`; `broker.commands` lists heavy commands the command guard then refuses outside the broker, with
  `command-guard: run it through the broker: node .saen/broker.mjs run <flags> -- <command>`. A task runner with a
  strict environment must pass `SAEN_*` through.
- `node .saen/parallel-suite.mjs` run without a lease takes a `builder` lease for each group; the repo id of a lease, a
  container label and the broker's files is `<folder name>-<12 hex>`, the hex from the real path of the shared git
  folder, so two repos with one folder name differ and a linked worktree gets its repo's id.
- A command run by `broker.mjs run` has its own process group, so a command that reads the terminal stops; run
  interactive commands outside the broker.

Agents and reviews:

- `node .saen/watch-agent.mjs <output-file> <done-file> [--stale 15m]`: a watchdog the lead arms in the turn it starts a
  background agent or a long run. It prints one line, `STALE`, `DONE` or `INCIDENT <id>`, and ends. WORKFLOW's "no watch
  loops" now reads "no agent or timer loop that spends tokens; the watchdog and the watchman, both scripts, are
  allowed".
- Review tiers: `node .saen/review-tier.mjs --base <ref>` prints `tier: A`, `B` or `C` and why; the PR text carries
  `Review tier: <A|B|C> — <reason>`, which `node .saen/local-gate.mjs pr-check` checks; setting `reviewTiers`. A tier-A
  PR is read by a Fable agent with a security lens (risky stories and shared files) and an Opus agent (the rest).
- `node .saen/story-ready.mjs`: the READY check of a story's Done When with no agent, and `open-questions` for the
  final gate. The scope check reads `Sync` and `Changed test` items of `## Files`.
- `node .saen/model-check.mjs --epic <folder>` checks each token line's model against the stage; the guard layer's
  `.saen/agent-runs.mjs` adds a token-log line for each stopped agent (`SubagentStop`) and for the session
  (`SessionEnd`; the repo's committed `.claude/settings.json` is the place for the entries, and the check also accepts
  `.claude/settings.local.json` or the user's `~/.claude/settings.json`); setting `tokenWeights`.
  `node .saen/release-report.mjs check` must print `release-report: ready` before the epic PR opens.
- `node .saen/kit-feedback.mjs new <slug>` and `send`: a lesson about the kit as a draft a person reads and submits
  through GitHub's issue form; setting `kitFeedback` (`off` when missing, `draft-only`, `form`).
- `node .saen/size-check.mjs` and the setting `sizeLimit`: a file may not grow past a line limit; files already over
  it may only shrink.
- `node .saen/watchman.mjs`: one script for the whole computer that checks leases, waits, stacks, memory, disk and
  silent agents with no tokens, and fixes what `watchman.fix` allows. It is off until a repo sets `watchman.enabled` and
  runs `node .saen/watchman.mjs install`, once per computer (a user systemd timer, Linux only for now). The install
  keeps a copy of the watchman scripts and the installing repo's settings in the state folder, so the timer depends on
  no checkout.
  `watchman.mjs hooks --print` prints the hook entries a repo needs.

Hardened after the PR review:

- The broker's idle watch, `status` and the watchman count only the command's own process group and its stack's
  containers; `status` only reads. A sweep never resets or frees a stack a live lease holds, and the pool uses the
  broker's capped reserve.
- The reap and the rule 6 stop signal only the command's process group, never the broker's.
- `require-lease.mjs` accepts only a lease of this repo held by the caller or a parent, and a waiting run only with the
  pool's start record; `SAEN_BROKER=off` is an override and is logged.
- The command guard's broker check also catches package-manager runners (`pnpm`, `npm`, `yarn`, `bun`, `exec`, `dlx`,
  `run <script>` through `package.json`) and a command that sets `SAEN_BROKER`, `SAEN_STATE_DIR` or `SAEN_LEASE`.
- The epic PR gate reads the branch the command names (`--head`, a leading `cd`) and the repo's `integrationBranch`.
- The watchman runs only its own installed copies, never a repo's script; it installs the scripts as committed at HEAD,
  reads rule 6 and `watchman.fix` from each lease's own repo, reports an installed copy that is out of date, re-enables
  a disabled or failed timer, and flags only browsers of a lease that is gone.
- `model-check.mjs` fails a Fable line with no stage. `review-tier.mjs --paths <file>` writes every path that set the
  tier, and the default `reviewTiers.rules` also hold `docs/workflow/**`, `CLAUDE.md` and `.claude/agents/**`.
- The pre-push size check measures the pushed commits; `story-ready.mjs` leaves the story's `**Final gate:**` box to the
  final gate; a split file's new sibling must hold the text moved out of the listed file. New helpers in `core`:
  `.saen/story-scope-split.mjs`, `.saen/watchman-checks.mjs`.
- `docs/workflow/settings.md` has rows for `commands.sqlCheck` and `commands.docCurrency`.

Texts:

- The status ping fires at the end of a turn that held no message for 10 minutes. A `catch` that returns a default says
  so on stderr; a selector that selects nothing fails; browser tests wait for a navigation with `toHaveURL`; a lead that
  commits in a builder's worktree names the file; each brief carries a wall-clock budget and says that the commit-msg
  hook rejects AI trailers.
- `_batches-template.md` has a "Limits shared across stories" block, and EPIC-BLUEPRINT says a story that changes a limit
  names the test that pins it.
- Settings added to `docs/workflow/settings.md`: `broker.stacks`, `broker.idle`, `broker.maxWall`, `broker.psi`,
  `broker.commands`, `broker.classCpu`, `commands.stackUp`, `commands.stackDown`, `commands.stackReset`,
  `commands.stackDoctor`, `reviewTiers`, `sizeLimit`, `kitFeedback`, `watchman` and `tokenWeights`. The rows of
  `commands.testGroup`, `commands.storyDbDown`, `workers`, `broker.reserveCpu` and `broker.reserveMemGb` changed.

## 1.7.0

Not tagged and not published to npm: npm publishing waits for the owner (`RELEASING.md`, "The first release").

Runs on a shared computer now share its CPUs and memory through a broker instead of a load check. Nothing is switched on
by surprise: a repo that syncs 1.7.0 changes no setting, the broker's defaults keep 4 CPUs and 8 GB for the owner's own
work, the story database hooks run only where a repo sets them, and `SAEN_BROKER=off` runs any command directly and says
so. 1.7.0 also carries the unreleased 1.6.1 cleanup (the last item below). Five scripts are new in `core`:
`.saen/broker.mjs`, `.saen/broker-caps.mjs`, `.saen/broker-names.mjs`, `.saen/broker-watch.mjs` and
`.saen/story-scope.mjs`. Linux and macOS only, as before.

- The broker: `node .saen/broker.mjs run [--class release|final|builder|nightly] [--cpu <min>[-<max>]]
  [--mem <min>[-<max>]G] [--what <label>] -- <command>` gives a run a lease, a share of the CPUs and memory between the
  minimum and the maximum it states (1 to 4 CPUs and 1 to 4 GB when not given), and frees it when the run ends or dies.
  A run that cannot get its minimum waits in order of class (`release`, `final`, `builder`, `nightly`; `builder` when
  not given), then of arrival, and is woken when enough is free; nothing polls. The run sees its grant as `SAEN_CPUS`
  and `SAEN_MEM_GB`, and `{cpus}` in its arguments is replaced by it. A run started inside a live lease runs within that
  grant and takes no second lease. Leases are files in the state folder (`~/.saen-kit/leases/`), changed under one
  lock; there is no service to keep running. `node .saen/broker.mjs status` shows what runs, what waits, what is free
  and the last give-backs.
- Live limits (`broker-caps.mjs`), on Linux with user systemd: each run starts in its own systemd scope with a CPU
  limit, and with a memory limit only when it states `--mem` (never below 1.25 times what it uses). When a higher class
  waits, a lower class gives CPU and memory back while it runs, never below its minimum, and gets them back when they
  are free; no run is ever stopped. A container labelled `saen.lease=$SAEN_LEASE` follows the run's CPU share; its
  memory limit stays the repo's own. Without user systemd (macOS, containers), or with `broker.caps` set to `off`, the
  broker queues and sizes runs only.
- New settings: `broker.reserveCpu` (4 when missing), `broker.reserveMemGb` (8 when missing) and `broker.caps` (`auto`
  or `off`). `node .saen/opt-in.mjs show` prints them after the `workers.*` lines.
- `workers.mjs may-start`, `parallel-suite.mjs` and `full-check.mjs` use the broker. `may-start` says yes only while one
  more builder's minimum fits now, and prints why when it does not. `parallel-suite.mjs` reads its lease before each test
  group and runs at most one group for each 4 CPUs of it. The full check takes its own `final` lease (start it with
  `node .saen/full-check.mjs start`, never through `broker.mjs run`); queued behind other runs it reports `queued`
  instead of timing out. `workers.maxLoad` is now the load per CPU above which the broker grants less to new runs.
  Holds still count: a full check, a held turn and `workers.mjs hold` take their share off what the broker can grant.
- Named resources (`broker-names.mjs`): `--needs <name>[,<name>]` claims a shared thing (a test stack, a port range,
  one test database) for the run, in place of lock folders and sleep loops. One run holds a name at a time, the queue
  goes by class then arrival, and a run that does not name it never waits for it. A name is `[a-z0-9-]{1,32}`, at most
  8 a run.
- A quiet window (`broker-watch.mjs`): a run with `--quiet docker` keeps containers still while it runs. Runs marked
  `--changes docker`, and the kit's own container steps (the story database hooks and the container cleanup at finish),
  wait until the last quiet run ends; several quiet runs may overlap. Docker events during a quiet run are recorded in
  `~/.saen-kit/quiet/<lease id>.jsonl` and shown by `status`, so a browser failure caused by one is labelled, not
  counted as new.
- A database per story: the optional `commands.storyDbUp` and `commands.storyDbDown` (with `{story}` and `{port}`
  replaced) are run by `node .saen/run-ledger.mjs db-up --story XX.N` and `finish --story XX.N`, so builders stop taking
  turns on one test database. Finish also removes the containers labelled both `saen.repo=<main checkout folder name>`
  and `saen.story=XX.N`. The kit ships the hooks, not a database.
- Companion files: a builder may change a test fixture, a snapshot, a `size-budget.json` row, a lock or hash file, or
  the manifest entry for a new file without stopping, and reports each. At READY the coordinator runs
  `node .saen/story-scope.mjs --story <story file> --base <integration branch>`, which prints `listed:`, `companion:`
  or `outside:` for each changed path and exits 1 when one is outside the story's `## Files`. A repo adds its own
  patterns with `story.companions` in `.saen/process.json`, read from the merge base so a branch cannot widen its own
  scope.
- Lint before the full check: a light push (a branch that fits `localGate.lightBranches`) runs `commands.verifyCommit`,
  then `commands.lint`, then `commands.typecheck`, each when set and not twice, so a lint or type error stops the push.
- Status pings: with the session guard on, a coordinator waiting on agents or runs posts a one-line status at least
  every 10 minutes; the guard holds a stop once (never twice within 10 minutes) with `session-guard: post a one-line
  status (what runs, what is next) before waiting again` when work still runs and the last message is older.
- The texts: the build stage, the settings page, the README and the skills that said "may-start" or "hold if the load
  is high" now say to run heavy commands through the broker, and builder briefs no longer carry load numbers.
- From the unreleased 1.6.1 (cleanup): the docs and skills no longer name one distributor's private setup. The
  skills, `docs/epics/EPIC-BLUEPRINT.md`, the story template, `docs/process/CONSTITUTION-CORE.md`,
  `docs/workflow/build.md` and the README speak of an extra layer, one that `.saen/process.json` names and this package
  does not ship. The skills' Step 0 reads the product identity (`.saen/product.json`) when `layers` names any such
  layer, so a distributor's own copy of the kit works as before; their output says `extra layer: yes|no` and
  `skipped: no extra layer`, and `sl-epic-review` reads every `docs/process/CONSTITUTION-*.md`. The 1.6.0 notes no
  longer name a private command, and the test fixtures use neutral names.

## 1.6.0

Not tagged and not published to npm: npm publishing waits for the owner (`RELEASING.md`, "The first release").

Nothing is switched on by surprise. A repo that syncs 1.6.0 changes no setting: `workers.max` is 4 when it is not set,
as the cap was in 1.5.0, and the parallel suite runs only where a repo sets `commands.testGroups` and
`commands.testGroup` and calls `node .saen/parallel-suite.mjs` from `commands.verifyPr`. The owner replaces the two
hooks' entries in the user-level Claude settings with the 1.6.0 text (the README gives it): with
`$CLAUDE_PROJECT_DIR` empty the 1.5.0 entry switched the hook off without a word. `docs/WORKFLOW.md` is now a short
core with five stage files under `docs/workflow/`; a repo that keeps its own `docs/WORKFLOW.md` (an excluded kit file)
still receives the five stage files, and its own file does not point to them. A repo whose settings name an extra layer
that this package does not ship syncs from the copy of the kit its distributor provides, not from this public package.

- The coordinator never waits on a suite: a new section "While a check runs (step 8)" in `docs/workflow/build.md`. While a
  full check runs (`commands.verifyPr`, `full-check.mjs`, the local gate's `verify`, or CI on a pushed branch), the
  coordinator starts every step that does not need its result, and on a failure redoes only what the fix changes. The
  next batch branches once parts 1 and 2 of the batch gate pass, and a red batch-gate run stops new merges until its
  fix has merged. The release run does not wait either. The handoff and `STATUS.md` templates gain a "Running now, and
  what waits on it" line, and `sl-sync-it` writes it.
- `.saen/affected-tests.mjs` in `core`: `[--base <commit>] [<path> ...]` lists every test of every file that imports,
  runs or copies a changed file, one path a line and a summary line. It follows relative imports, workspace packages by
  name and `tsconfig.json` `paths` with `baseUrl`, scripts started by path, paths named in the text, and files with the
  same bytes as a changed file. A changed file it cannot place lists its whole test group, and says so on stderr.
  Builders and fixers run that list as well as their own tests, and the READY check and the fix round ask for it.
  Aliases that only a bundler defines, and a path built at run time, are not followed.
- `.saen/parallel-suite.mjs` in `core`, and the settings `commands.testGroups` (the names of the repo's test groups, one
  a line) and `commands.testGroup` (runs the group named in `$SAEN_GROUP`): the groups run side by side while the load per
  CPU is under `workers.maxLoad`, and one after another when it is not or when `SAEN_SERIAL=1` is set. The output
  of each group, the exit code and the local gate's pass record are the same in both modes, and each group's minutes are
  printed. It is meant for `commands.verifyPr`, so every runner that calls it gets the same groups. This repo's own full
  suite took 789 seconds (13.2 minutes) one group after another and 367 seconds (6.1 minutes) side by side, on one
  computer. A run stopped by SIGTERM, SIGINT or SIGHUP stops every group's processes. The kit does not prove that the
  groups together run every test: the repo does (here, `tests/workflows.test.mjs`).
- `workers.max` (1 to 8, 4 when missing) and `workers.maxLoad` (above 0 and at most 1, 0.5 when missing) in
  `opt-in.mjs`, and `.saen/workers.mjs` in `core`: `may-start --running <n> [--own <id>]` says whether the next builder
  may start. Up to four builders it says yes; above four only while the load per CPU is under `workers.maxLoad` and no
  other session holds a heavy run, and it is asked again before each wave and each new builder. A hold is a full check
  that could still be going (`full-check.mjs` exports `checksGoing`), a held turn (`turn.mjs`), a run of
  `commands.verifyPr` by the local gate, or `workers.mjs hold --what <label> -- <command>`, which holds the machine for
  a heavy run started by hand. Holds are kept in `holds.jsonl` in the state folder, shared by every repo of the user; a
  hold whose process is gone never counts, and above four the answer fails closed (`cannot tell`). The settings are read
  from HEAD, so an edit that is not committed cannot raise the cap. Linux and macOS only.
- Adoption follows the tip: a story whose `Depends on` line names a story of the same batch with `(follows the tip)`
  starts with that batch, works against the integration branch's latest commit, re-vendors once after the story it
  follows has merged, and is merged after it. `.saen/collision-check.mjs` accepts the marker only when the two stories
  share no path, and refuses it on a story of a later batch, on two stories that follow each other, and on a plain
  mention of a same-batch story. The story, batches and blueprint templates and the `sl-epic-new` and `sl-epic-review`
  skills say so. With no marker the check prints what it printed in 1.5.0.
- The agent lock and the session guard: the settings entry takes the hook's working directory when `$CLAUDE_PROJECT_DIR`
  is empty, instead of exiting 0 (`d="${CLAUDE_PROJECT_DIR:-$PWD}"`); replace the 1.5.0 entry with the one in the
  README. The lock also refuses moving, renaming or deleting the default branch or an integration branch (a name that
  fits `integrationBranch`): `git update-ref` of it, `git branch -f`, `-C`, `-M`, `-d`, `-D` or `-m` of it,
  `git checkout -B`, `git switch -C`, `git worktree add -B`, a `git fetch` into it and a `git push .` into it, for the
  coordinator's session too. Creating the branch, merging into it and `git push origin <name>` stay allowed, and a
  history rewrite of an integration branch goes onto a new branch name, or the owner runs it. Not caught: `git reset`
  on a checked-out integration branch, `git push` with the repo's own path (not `.`) as the remote,
  `git rebase <upstream> <integration branch>` (it moves that branch), and a merge into the integration branch run in
  the main checkout (`git -C <main checkout> merge story/…`; allowed by design: the lead merges stories there).
  `git switch`, `git branch` and `git worktree add` with a variable (`git switch "$B"`), allowed in 1.5.0, are now
  refused, because a quoted variable can carry a force option; name the branch instead. A test now compares the
  README's copies of both entries with the scripts' headers.
- Commit trailers: `docs/process/RULES.md` (commit rule 1) and the README say to set `"attribution": false` in
  `~/.claude/settings.json`, so no builder adds a `Co-Authored-By:` line, a pull request line or a session link, and the
  worker rule in `docs/workflow/build.md` says a builder's or fixer's commit carries no AI trailer. `false` needs Claude
  Code 2.1.281 or later (run `claude --version` first): an older version rejects it and skips the whole settings file
  that holds it, the agent lock's entry with it, so the README gives the object form for an older version.
- `docs/WORKFLOW.md` is a short core that every session reads whole (726 lines and 60,094 bytes before; 242 lines and
  17,543 bytes now), with a table of which stage file to read: `docs/workflow/plan.md` (research, the brief, the plan;
  117 lines), `build.md` (a batch; 195 lines), `finish-and-release.md` (the final gate, the retro, the PR, the report and
  the release; 163 lines), `bug-path.md` (a bug and the fix lane; 55 lines) and `settings.md` (the keys of
  `.saen/process.json`; 37 lines). Each moved section keeps its heading and its words, and the core keeps a heading and
  a pointer for each, so every citation such as `docs/WORKFLOW.md` § 2 step 4 still leads to its text. A test checks
  that no sentence was lost or changed. The built-in risk paths of `.saen/fix-lane-check.mjs` list `docs/workflow/**`.
- The README says that kit files are checked by the kit lock, run as they are and never edited in a repo, so a repo that
  limits file size should have that check skip the files `.saen/process-kit.lock.json` lists. It names
  `docs/workflow/settings.md` as the file that lists the optional settings keys, and says that a repo which keeps its own
  `docs/WORKFLOW.md` (an excluded kit file) still receives the five stage files, which its own file does not point to.
- Tests (not part of the package): the fix-lane check's tests now remove their scratch folders as each test ends. The
  run-ledger stacks failure seen once in Epic 101 did not reproduce in ten runs under a bounded load, and that test is
  unchanged.

## 1.5.0

Not tagged and not published to npm: npm publishing waits for the owner (`RELEASING.md`, "The first release"). The quality floor has no switch: a repo that syncs 1.5.0 fails
`saenlabs-kit check` and `node .saen/process-kit-check.mjs` until each of its four checks has a command or an approved
exception. The other new checks are off until a repo turns on their switch, and the two new hooks in `guard` do nothing
until the owner adds their entries to the Claude settings. A new script exits 0 for a pass, 1 for a finding or a
refusal, 2 for a usage error and 3 when the settings are not good; the two hooks refuse with exit 2, which is what
Claude Code reads as a refusal.

- The quality floor (no switch): `.saen/quality-floor.mjs check [--commit <commit>] [--base <commit>]` in `core`. A repo
  sets `commands.lint`, `commands.typecheck`, `commands.secrets` and `commands.deps`, or records an exception under
  `qualityFloor.exceptions` for the key it cannot run: `{ reason, approvedBy, date, reviewBy }`. The check fails a floor
  check with neither, a command that does nothing (made only of `true`, `:`, `exit` or `echo`), and a command with an
  exception for the same key; each line says where to fix it. An exception is read from the settings on disk: the check
  prints "exception <key> added on this branch: it counts once the owner merges" (or "changed") for each one a branch
  adds or changes, without failing, and with `--base` it names each one for the pull request. The owner's merge is the
  approval, and the agent lock stops agents merging. `reviewBy` is named in the release report when it is past.
  `process-kit-check.mjs` and `saenlabs-kit check` run the floor when the lock lists it. It proves that a command is
  set, not that it runs or means anything (`true || npm run lint` passes), and it cannot tell who wrote an exception:
  the merged pull request is the record.
- `.saen/ratchet.mjs` in `core`: `check --base <commit>` fails when a baseline file that `qualityFloor.baselines` lists
  (`{ file, kind }`, kind `eslint`, `gitleaks`, `lines` or `count`) grew against the base commit. The list is read from
  the base, so a pull request cannot add, drop or re-kind a baseline. The `lines` kind compares lines as a set and can
  miss a new violation that repeats an old line; a refactor that renames a source file moves its ESLint suppressions to
  a new key and fails, and the owner rules on it.
- `optIn.checksRan` (off by default) and `.saen/checks-ran.mjs` in `core`: `--commit <commit> --base <commit>` fails
  unless every check in `ci.expectedChecks` ran on the commit and passed. A cancelled, skipped, missing or unfinished
  check is never read as green. The list and the switch are read from the base commit, which must be a commit on the
  default branch (fetch it first); the result line names the base it read. It reads GitHub with `gh`, for GET requests
  only. Not covered: a commit with more than 1000 check suites.
- `optIn.judgeFromMain` (off by default), `judgeFiles` and `.saen/judge-check.mjs` in `core`: `changed --base <commit>`
  names each judge file a branch changes, and `run --base <commit> <kit script>` runs the base commit's copy of a kit
  script, named as `ratchet.mjs` or `.saen/ratchet.mjs`. The judge files are those `judgeFiles` lists,
  `.saen/process.json`, the lock, `.claude/settings.json`, `.claude/settings.local.json` and every file the lock lists.
  `local-gate.mjs` then reads `optIn.localGate`, `localGate.lightBranches` and `commands.verifyPr` from the merge base,
  keeps `judgeBase` in its pass record and gives `commands.verifyPr` the variable `SAEN_JUDGE_BASE`. On a developer's
  computer these scripts are the checked-out copies: only a CI job that runs from the default branch's copy judges a
  pull request by `main`.
- `optIn.frozenTests` (off by default) and `.saen/frozen-tests.mjs` in `core`: `record <story>` writes the SHA-256 of
  each acceptance test into the story's new `## Acceptance tests` table, `check <story> --base <commit>` fails when a
  frozen test changed, was deleted, or gained a skip, only or todo marker, or when the number of tests fell, counting
  from the merge base of the base and the story branch (so `--base <integration branch>` is right), and
  `prove <story> -- <command>` shows that the tests fail before the build. The check is strict on purpose: a
  formatting-only edit of a frozen file fails, and the coordinator rules on each case. A marker reached through an
  alias, and a runner config that excludes files, are not seen.
- `optIn.depsGate` (off by default), `deps.approvedFile` and `.saen/deps-gate.mjs` in `core`:
  `--base <branch, ref or commit>` (such as `origin/main`) fails unless every package a pull request adds is on the
  approved list, a JSON file read from the base: `{ "npm", "pypi", "exact", "registries" }`, each optional. It reads
  `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.npmrc`, `requirements*.txt` and
  `pyproject.toml`, and uses no network. A git, URL or file dependency needs an exact `name@spec`. A `package-lock.json`
  entry passes as from the registry only when its `resolved` URL is on registry.npmjs.org, or on a host `registries`
  lists. An index, source or override table added or changed (uv, Poetry and PDM tables in `pyproject.toml`; the
  overrides and catalogs of `pnpm-workspace.yaml`) fails unless `exact` lists it as `<table>@<value as JSON>`, which the
  finding prints; so does a new `registry=` line in `.npmrc`. A new transitive package is listed and not blocked, and an
  approved package that later turns malicious is not caught. Untested: pnpm lockfile v6, Poetry groups and uv sources.
- `optIn.nightly` (off by default), `nightly.window`, `nightly.maxLoad` (per CPU, 0.5 unless set), `nightly.turn`,
  `nightly.branch` and `.saen/nightly.mjs` in `core`: `run` runs `commands.verifyPr` once a night, inside the window and
  only while the load per CPU is low, on a clean worktree of the default branch's commit, and writes a dated report;
  `schedule` prints a crontab line and a systemd timer pair and installs nothing; it reads the settings from the default
  branch as last fetched from `origin`, so merge and fetch first, and install the line from a checkout kept on the
  default branch. Linux and macOS only. Untested: macOS, an installed timer, and a `%` in the repo's path.
- `.saen/release-report.mjs` and `docs/epics/_release-report-template.md` in `core` (no switch):
  `--version <version> --epic <folder name>` writes `docs/releases/<version>.md` (`--print` shows it and writes nothing)
  with the tokens per stage and model, loops, run and CI times, the open known failures, each floor exception (past
  `reviewBy` named) and proposed changes for the owner to approve row by row. It reads each epic's
  `_evidence/agent-runs.jsonl`, the log of agent runs that `docs/WORKFLOW.md` now describes, and optionally Claude Code
  session transcripts (numbers and model names only; the format is undocumented, so the read is best effort). It uses
  `gh`, for GET requests, only with `--ci-branch`.
- `.saen/agent-lock.mjs` in `guard`: a Claude Code PreToolUse hook that refuses an agent's merge into the default
  branch, push to it, push of a story branch, hook skip (`--no-verify`, `-n`, `HUSKY=`, `SKIP_*=`) and change to a
  ruleset or branch protection, and an edit to a judge file, which a story worktree may make only when its approved
  story lists the path under `## Files`. The owner turns it on once with one entry in the user-level Claude settings
  (the README gives it), which runs the lock only in a repo that has the file. It is a lock against mistakes, not a
  security boundary: a script file the agent wrote, another language and a tool that is not hooked get past it.
  `onFailure: "block"` needs Claude Code 2.1.295 or later, and whether a user-level hook receives
  `$CLAUDE_PROJECT_DIR` is untested.
- `.saen/session-guard.mjs` in `guard`: a hook for `UserPromptSubmit`, `Stop` and `SessionStart` that reminds the lead to
  refresh the epic's `HANDOFF.md`, holds a stop once when it is stale and files changed, prints the handoff after a clear
  or a compaction, and `status` says `safe to clear` or `compact instead` with the reasons. It never blocks a session
  for a failure of its own. Not yet run in a live Claude Code session. `docs/epics/_handoff-template.md` is the
  handoff's shape, and `sl-sync-it` writes `HANDOFF.md` and says whether it is safe to clear.
- A skill, `sl-quality`, in the `skills` layer: the free lint, type-check, secret-scan, dependency-scan and static
  analysis tools for TypeScript and Python, where each check runs (agent loop, commit, push, CI, release run, nightly),
  CI patterns that keep a pull request from changing its own judge, shrink-only baselines, and mutation and property
  tests for risky code. It installs nothing and changes no setting. Its sources were read on 2026-12-04, and its CI
  examples were not run on GitHub Actions.
- The brief: `docs/epics/_brief-template.md`, a section "The brief" in `docs/WORKFLOW.md`, the first item of the
  story-first rule in `docs/process/RULES.md`, and a new Phase 2.2 in `sl-epic-new`. The owner approves the epic's brief
  (a summary and, for a screen, mockups; for work no user sees, a short spec) before any story file is drafted, and the
  plan approval, the owner's second answer, becomes a check that the stories match it. A bug needs no brief. In an epic
  of three stories or fewer the stories may be drafted before the brief is approved, and one answer approves both. Not
  yet run in a live `/sl-epic-new`.
- The way of working changed in `docs/WORKFLOW.md`, `docs/process/RULES.md` and `docs/process/CONSTITUTION-CORE.md`: the
  final gate before a pull request runs the lean checks, and `commands.verifyPr` runs once per release (a new section
  "Release", with an optional nightly run and the release report); builders commit and never push, and only the epic
  branch is pushed; the model names Fable, Opus and Sonnet are tiers, defined in one table ("The model follows the
  risk"); the coordinator is one session on Opus at medium effort; the coordinator has four clear points; the final
  review has two stages, each a fresh agent, the second trying to disprove each finding, then one review of only the fix
  diff; a check that did not run has not passed; a change never edits the checks that judge it. The story template gains
  `## Acceptance tests`, and the retro template gains "Stop, revert or simplify?" and a cost table built from the
  agent-run log.
- Reviews: `sl-epic-review`, `sl-pr-review` and `sl-final-PR-check` run in two stages that end with `[FIND-PASS] <head sha>`
  and `[DISPROVE-PASS] <head sha>`; the lenses read types, lint, dead code, size and duplication from the tools
  (`commands.lint`, `commands.typecheck`, the ratchet), and a finding needs an input, a path and a result. The request
  gate file is named `middleware.ts`, or `proxy.ts` on Next 16. `sl-fast-checks` says where each level of checks runs
  under the new gates.
- `opt-in.mjs` reads the five switches and the keys `ci.expectedChecks`, `judgeFiles`, `commands.lint`,
  `commands.typecheck`, `commands.secrets`, `commands.deps`, `qualityFloor.exceptions`, `qualityFloor.baselines`,
  `deps.approvedFile`, `nightly.window`, `nightly.maxLoad`, `nightly.turn` and `nightly.branch`, and exports
  `matchesPath`, the one path matcher the new scripts share. While the settings are in error the quality floor fails
  closed. A key that nearly spells one of these is an error.
- A test that keeps each kit file within a size budget (`tests/fixtures/kit/size-budget.json`): a new file stays under
  the limit for its type, and a file already shipped may not grow past its record. The test is not part of the package.

## 1.4.0

Never published: this version was prepared for npm but not released.

- The kit, in four layers under `kit/`: `core` (the workflow, the rules, templates for epics, stories, batches and
  retros, and Node scripts in `.saen/` that read the settings and check the plan), `checkpoint` (a Claude Code skill
  that saves the state of the work mid-session), `skills` (Claude Code skills to plan an epic, review a plan or a
  pull request, and verify a story) and `guard` (a Claude Code hook script that stops common mistakes).
- The `saenlabs-kit` command, with `sync`, `check` and `status`. It is plain JavaScript with no runtime dependency
  and needs Node 22.12 or later.
- `optIn.localGate` (off by default) and `.saen/local-gate.mjs` in `core`: the repo's own checks run on the
  developer's computer before each commit (`commands.verifyCommit`) and push (`commands.verifyPr`, once per commit,
  kept as a pass record in git's folder), and `post-status` sends a `local-verify` commit status to GitHub with `gh`.
  Its settings are `localGate.lightBranches` and `localGate.warnMinutes`.
- `.saen/rerun.mjs` in `core`: after a red full run, it re-runs the checks that failed plus the checks the fix
  touches, through three commands a repo sets (`commands.failureList`, `commands.checksForChange`,
  `commands.runChecks`). A fix that touches a shared file (`FULL`) needs the full chain (exit 3). A re-run writes no
  pass record.
- `.saen/known-failures.mjs` in `core`: a register of known failures (`.saen/known-failures.json`, the repo's own file,
  `{ "batch": <N>, "entries": [...] }`, with the current batch that the coordinator raises at every batch close).
  `check --run <folder> --chain-exit <code>` passes a full run only when every failure that `commands.failureList`
  prints matches a live entry exactly, and fails a chain that exited non-zero with no failure listed; an entry
  without a fix story, or an entry to fix that is older than the batch after its own, fails the run again, while an
  accepted entry stays. Every entry names who ruled (`by`). `release` waits until every entry is accepted with its
  story; `show` lists them. `local-gate.mjs verify` keeps HEAD's entry ids in the pass record, refuses a register
  that is on disk but not committed, and `verify`, `status` and `post-status` say "register holds K known failures
  (<ids>)".
- `.saen/turn.mjs` in `core`: commands that share one local resource, such as a test database, take turns in the order
  they asked (`run <name> [--gap <s>] -- <command>`, run without a shell), with a gap between holds (30 s by default). A
  holder that asks again joins the back of the queue, and the ticket of a holder that crashed is dropped. `status
  <name>` shows the holder and the queue. Linux and macOS only.
- A skill, `sl-fast-checks`, in the `skills` layer: how to make a slow check chain fast without weakening it (when
  each level of checks runs, shards sized to the machine, change-based selection, waits, seeded state, and the proof
  that nothing was weakened). A rule in `docs/WORKFLOW.md`: the full chain uses the machine, and a single-worker
  setting carries a written reason beside it.
- The skills are named `sl-*`. A repo synced from an earlier kit has the old skill paths removed by `sync`; a
  removed file that was edited by hand is refused instead of being deleted.
