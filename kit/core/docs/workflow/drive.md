# Workflow: the driver (after "Ready to implement")

The owner's last word before the PR is "Ready to implement". From there `node .saen/drive.mjs` takes the epic to the
PR with no one at the keyboard. A Claude session does not keep itself going (it stops at a prompt or at the end of its
turn), so a **script is the loop and the keeper**, and it starts one fresh headless session for each piece of work.
No model decides the order; a model decides only inside one step, and once, from a fixed list, when the epic stalls.

## Start, status, stop

```
node .saen/drive.mjs start --epic <folder> [--max-usd <n>] [--max-hours <n>] [--no-push] [--foreground]
node .saen/drive.mjs status --epic <folder>
node .saen/drive.mjs stop --epic <folder>
node .saen/drive.mjs next --epic <folder>
```

- `start` refuses inside a session the driver started, when `node .saen/approvals.mjs check <folder>` does not exit 0
  (the Plan record, the UI record when a story has screens, and Ready to implement), while a keeper of the same epic
  lives, and when an allow rule of `~/.claude/settings.json` or the repo's `.claude/settings*.json` would widen every
  session (`Bash`, `Bash(*)`, `Edit`, `Write`, or `Bash(<program>:*)` for a shell, `env`, `node`, `npx`, `npm`, `git`
  and the like): narrow it first. It also refuses `--max-usd` or `--max-hours` over the owner's ceiling (below); a
  resume after a budget or hours stop until the owner has answered that stop's escalation (`node .saen/escalate.mjs
  answer --epic <folder> --id E<n> --owner "<words>"`), or, after the epic's Ready record, the lead has with that
  cap's `--set` (Limits after Ready, below; before Ready the lead's answer is refused); a repo without the guard layer's
  command guard (`.saen/command-guard.mjs`: only it refuses a session's hook skip, `git commit --no-verify` with the
  flag anywhere), or whose hook entries `node .saen/hooks.mjs check` finds missing; and a repo whose commands give no
  runner a session may use (A session, below). It prints `drive: test runners: <runner> | ...`. It makes the epic's
  integration worktree when there is none (build.md step 1), claims
  the worker role in `pair` mode, writes its state, and installs and starts the systemd user unit
  `saen-drive-<repo id>-<folder>.service` (restarted on failure, with the PATH of the shell that ran `start`): a closed
  terminal does not stop it and, with lingering on (`loginctl enable-linger <user>`), a reboot resumes it; a keeper
  started on a drive that has ended exits 0 at once. On macOS, and with `--foreground`, the keeper runs in the terminal
  that started it. A second `start` after a stop resumes: the steps done are kept, a failed one is tried again, and the
  hours keep counting from the first start; only a resume after the owner's answer to a cap stop counts them anew (the
  lead's answer keeps them, and the cost so far).
- `status` prints one screen: the open escalations first (`escalate.mjs list --open`), then the end or the keeper's
  pid, the cost and tokens so far, each running step with its minutes and model, and the idle figure (The log).
- `stop` disables and removes the unit; the keeper stops each running step (its process group) and releases its leases
  through `broker.mjs release`, writes the end `stopped: by drive.mjs stop`, and gives the worker role back.
- `next` prints the steps that could start now, `next: done`, or why none can, and changes nothing.

The ceilings are the owner's: `drive.maxUsd` and `drive.maxHours` in the settings committed on the default branch (the
lowest of the default refs, `drive-steps.mjs` ceilingsOf; 300 and 24 when not set), never a branch's own copy. `--max-usd`
and `--max-hours` may only lower them; without them a run gets the ceilings. Each keeper start holds its state to them
again (settings in error: no budget at all). At most 8 sessions at once, each also asked of
`node .saen/workers.mjs may-start`. `--no-push` ends at "PR ready" before the push (the trial run below).

## The order

`next` is a pure function of the facts: the stories (their `**Batch**` and `**Model**` lines, read from the integration
worktree; a story with `**Fixes batch check**`, or the final fix's, is the driver's fix, not a story), the merges on the
integration branch (`merge-check.mjs` findMerge: the first-parent merges, so a story merged into another story is not
merged), and the result of each step the keeper ran. The keeper starts what it lists, every 20 seconds:

1. Every approved story that has not started gets a builder as soon as an agent slot is free, whatever its batch
   (builds overlap, merges wait). Then one review by the other model (`sonnet` for an `opus` story, else `opus`); when
   it finds a High or a Medium, one fix session of the story's model; then the READY check, run by the keeper: the
   story's units record (`broker.mjs run --record own-tests --what <id>-units -- /bin/bash -c '<commands.unitAll>'`,
   when set) and `story-ready.mjs --story <story file> --base <integration branch>`.
2. Merges (`merge-story.mjs`) run one at a time in the integration worktree, in batch order: a story merges when every
   story of the batches before it is merged and their batch check is green. A READY or merge refusal goes back to a fix
   session of the story's model with the refusal's output (it merges the integration branch in when the merge gate
   asks); after it READY runs again, so the units record is on the new tip; at most three fix sessions a story. A merge
   that ends `done; not checked` (exit 3) is merged.
3. When a batch is merged, its check (`batch-check.mjs`), on the integration tip the keeper notes. Red only when the
   check ran to its red end: exit 1 and no `refused` or `an error` line (any other exit, or a refusal, is a failed try).
   Red: one fixer session (Opus) per group of its `fix-plan.json` (the path of the last `fix plan:` line, only in a
   `saen-batch-` folder of the temp folder, for this epic; else one group), in parallel, each on its own `fix/<NN>-<b>-<r>-<g>`
   branch as story `<NN>.<n>`. At its merge the keeper first commits that fix story on the integration branch
   (`STORY-<NN>.<n>-fix.md`, with `**Batch**` and `**Fixes batch check**: <the red tip's first 12>`), records the
   units on the fix tip in its worktree (`broker.mjs run --record own-tests --story <NN>.<n> --what <NN>.<n>-units --
   /bin/bash -c '<commands.unitAll>'`), then runs `merge-story.mjs --story <NN>.<n> --branch fix/... --reply <its
   reply>`; then the same complete check again. At most 3 fix rounds a batch.
4. When every batch is green (1.9.7: the reviews and their fix come before the final check): the unit tests
   (`batch-check.mjs --parts units,units-shared`); the fail-before run (`fail-before.mjs run -- <runner> '{file}'`, run
   by the keeper with the repo's first runner, below); the security review and the final review of the whole epic diff
   (two Fable sessions, side by side). The keeper records each review (`drive-final.mjs`): `review-record.mjs start
   --kind security|final` on the integration tip before its session starts, and `done --findings <ids|none>` with the
   finding ids of its reply after it returns (with the guard layer on, `done` reads the token log, so the keeper first
   adds the session's line with its stage to `<git common folder>/saen/agent-runs.jsonl`); a start or done that fails
   fails the step. One fix round when the reviews found a High or a Medium or the units were red: an Opus session on
   the story branch `story/<NN>.<n>-final`, its story file (`STORY-<NN>.<n>-final.md`, the last batch, no Fixes line)
   committed and its units recorded by the keeper as above, merged as a story by `merge-story.mjs`, its merge tip bound
   to both reviews (`review-record.mjs fixed`), then the unit tests again (the complete `batch-check.mjs`, no
   `--parts`, when the first were red). Under the 1.9.8 rules the final check is the phase `touched` (`touched:1`):
   `batch-check.mjs` on the final commit, no full run; a red one gets its own fix round (`finalfix:touched`, bound the
   same way, then `units:3` and `touched:2`), and a red `touched:2` stops the drive. Under 1.9.7 it is the one full run
   (`full-check.mjs start`, then `wait`), started only when both reviews are done and each fix round is bound, so the
   review rule lets it start. The rest of step 4 about full runs is 1.9.7's. A drive resumed from kit 1.9.6
   state, whose reviews ran with no records, gets them from the keeper: each review is recorded on `units:1`'s commit
   with the finding ids of its kept reply, and the merged fix round is bound to both. A full run made before the
   reviews (1.9.6's order) is dropped when a fix was asked for, so the one full run comes after it. A red full run
   gets one fix round of its own (`finalfix:full`, merged and bound the same way), the unit tests and the full run
   again, never a second review; `review-tier.mjs` (keeper); the retro and `_evidence/pr-body.md` (one Opus
   session); the owner's gates,
   `check-gate.mjs pr`, `drive-close.mjs` (it gives a failure the driver retried, whose later try passed, its cause
   from the driver's log, writes and commits `docs/releases/<v>.md`, v the README's `Release:` line, else
   `unreleased-<folder>`, and runs `release-report.mjs check --open-proposals-end-list`: the owner's proposal rows stay
   open, printed and counted) and `judge-check.mjs changed --base <the epic's base>` (keeper: a
   refusal ends the drive as `report ready` and opens nothing; a judge file listed ends `report ready: judge files
   changed; the owner pushes`, unless every one listed is a write the lock allowed after Ready: see Limits after
   Ready); the push of the integration branch (below); under 1.9.8 the phase `register` (`drive-register.mjs
   register`: refused while the PR rule of "The PR's checks" prints a line); `gh pr create`.
   **The release entries** are the lead's to add, never a builder's (`add` is refused in a story worktree): in the
   epic's integration worktree, once the stories that change a user-facing path are merged and before the driver
   reaches `register`, which only checks them, `node .saen/release-checks.mjs add --epic <folder> --what "<what
   changed>" --verify <kind:value>[,..] [--paths <pattern>[,..]] --evidence <kind>` (kinds `route`, `flow`, `screen`,
   `device`, `manual`; evidence `test`, `screenshot`, `log-line`, `live-row`, `manual`), or `add --epic <folder>
   --none "<reason>"`; then commit `docs/releases/checks/next/<folder>.md`.
   **The push** is refused when the epic changes a file under `.github/workflows/`, `.saen/` or `.claude/` or one the
   settings' `judgeFiles` name, other than a write the lock allowed after Ready (`report ready: judge files changed
   (<path>); the owner pushes`), and when a commit since
   the last green full run (1.9.8: touched check) changes anything outside `docs/epics/<folder>/` and
   `docs/releases/`. With `optIn.localGate`
   on and a branch no `localGate.lightBranches` pattern fits, the push is `local-gate.mjs verify`, `git push`, then
   `local-gate.mjs post-status`. Only `push` and `pr` get `GH_TOKEN`, `GITHUB_TOKEN`, `NPM_TOKEN` and `NODE_AUTH_TOKEN`;
   every other script step, which may run tests a session wrote, runs without them.
5. **An epic with screens ends at `PR ready: walk pending`** after the retro: no session has a browser, so the owner
   runs the walk and then the gates, the push and the PR by hand. A story with no `**Screens**: none` line counts as one
   with screens.

Script steps run as scripts, from a list of arguments, with no shell and no session: every command a script step runs
is a kit script or the repo's own command text, never one a session wrote. Agent steps start one session each. A new
worktree runs `commands.worktreeSetup` (30 minutes at most) with `{story}` and `{port}` filled in: a port from 4100 to
4999 taken from the repo, epic and story, none twice in one drive; a setup that fails fails the step, and its worktree
is removed so the next try makes it again.

## A session

Each agent step is one `claude` process, started in the step's worktree, with the prompt on stdin:

```
claude -p --permission-mode default --permission-prompts none --strict-mcp-config --mcp-config '{"mcpServers":{}}'
  --model <model> --session-id <new id> --max-budget-usd <n> --tools <tools> --allowedTools <rules ...>
  --disallowedTools <DENY ...> --output-format stream-json --verbose
```

- **Model.** A story's builds and fixes run on its `**Model**:` line; fixers, the final fix and the retro on Opus; Fable
  only for the final and the security review. Each session's line goes to the token log at the retro, so
  `model-check.mjs` checks the split. The token hook writes a driven session's own line to
  `<state folder>/drive/session-lines.jsonl`, never into a worktree, and the retro adds it to the epic's log; the
  driver's READY (`story-ready.mjs --driven <epic>`; no environment variable changes the check) leaves the token line
  to the retro, but only while the drive register (`<state folder>/drive/sessions.jsonl`) lists a session of that
  epic; without one the token line is checked as usual. The epic's `ESCALATIONS.md` and `_evidence/rulings.md`, which
  a stop's escalation and the lead's answer write in the integration worktree, the driver commits there (only those
  two paths) at the stop and when a keeper starts, so the merges find the tree clean. The retro's token lines are
  copied once (a retry adds no line twice), and the retro ends ok when its `RETRO.md` is there and not blank: the
  driver commits what the session wrote of `RETRO.md`, `_evidence/pr-body.md`, `drive-log.jsonl` and
  `agent-runs.jsonl` and left uncommitted (those paths only), so a refused git command in the session does not fail it.
- **Tools and allow rules** (`drive-steps.mjs` allowOf). Builders and fixers: Read, Edit, Write, Glob, Grep and Bash.
  Edit and Write are allowed in the working folder only (`Edit(./**)`, `Write(./**)`). Bash is allowed only for
  `git status`, `add`, `commit`, `rev-parse HEAD` (the return block's full COMMIT) and `merge`, `date -u`, the kit's read-only story scripts
  (`builder-return.mjs`, `story-scope.mjs`, `affected-tests.mjs`; not `story-ready.mjs`: the driver runs READY), and the story's test record with a
  **runner of the repo's own**: `node .saen/broker.mjs run --record own-tests --story <id> --class builder --what
  <id>-tests -- <runner> ...`, where a runner is the first plain words of `commands.verifyChanged`, `unitAll`,
  `verifyCommit` or `typecheck` (at most four words, no shell `-c`, no assignment, no program the deny list names), and
  never an interpreter or package manager (`node`, `python`, `npx`, `npm`, `pnpm`, `yarn`, `bun`, `uv`, `make` and the
  like) alone, with `exec`, `dlx`, `x`, `run-script`, `publish`, `create` or `init`, or with `run` and no script name:
  `pnpm -r test`, `node --test` and `python -m pytest` give none (`npx vitest run`, `npm test`, `go test` do).
  `node --check` is not allowed (`-r` loads code). No
  session gets a bare `broker.mjs run`, `fail-before.mjs`, `review-tier.mjs` or any git command that reads or writes
  outside the work tree (`log`, `diff`, `show`, `-C`, `-c`, `config`): the keeper runs those itself. Reviews: Read,
  Glob and Grep, no Bash; the keeper writes the diff they read to `steps/<step>.diff`. Every session may read the
  driver's `steps/` folder (`Read(//<steps>/**)`) and a fixer the folder of its fix plan; nothing else outside its
  work tree. The retro: Edit and Write in its work tree, `git status`/`add`/`commit`/`rev-parse HEAD`. The judgement has no tool at all
  (`--tools ""`).
- **Refused in every session** (`--disallowedTools`; a deny rule wins over any allow rule, also over the account's):
  `git push`, `git -C`, `git -c`, `git config`, `git log`, `git diff`, `git show`, `npm`/`pnpm`/`yarn publish`, any
  `gh`, `kill`, `pkill`, `killall`, `systemctl`, `launchctl`, `sudo`, `claude`, `curl`, `wget`, `env`, `eval`, `xargs`,
  `bash -c`, `sh -c`, `zsh -c`, `node -e`, `node .saen/drive.mjs`, `fail-before.mjs`, `review-tier.mjs`, `git commit
  --no-verify`, `git commit -n`; Edit and Write of `.claude/`, `~/.claude/`, `.saen/`, `.git/`, `~/.saen-kit/`,
  `~/.config/` and `.github/` (`.github/` is allowed to the build and fix sessions of a story whose `## Files` names a path
  there; a build or fix session may write `.saen/process.json`: its deny list names the script, text and data kinds of
  `.saen/`, and the agent lock refuses any other `.saen/` file); reading `.env` files; WebFetch, WebSearch, the question
  box, Agent and Task.
- **How a rule matches.** Claude Code matches a Bash rule against the start of each simple command, also inside `&&`,
  `;` and `|`, and asks (here: refuses) for a command substitution or a redirect out of the work folder. So a runner
  rule allows the named runner with its arguments and nothing after it; the real call below shows each form.
- **No prompt.** A tool outside the lists is refused, never asked about (`--permission-prompts none`); no MCP server
  loads (`--strict-mcp-config` with an empty list, so no account connector). The kit's hooks load as usual.
- **Environment.** The parent session's variables (`CLAUDECODE`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_PROJECT_DIR` and the
  like), every `SAEN_` variable but `SAEN_STATE_DIR` (`SAEN_GUARD_OVERRIDE` among them), `NPM_TOKEN`,
  `NODE_AUTH_TOKEN`, `GH_TOKEN` and `GITHUB_TOKEN` are removed; `SAEN_DRIVE_SESSION`, `SAEN_DRIVE_DRIVER` and
  `SAEN_DRIVE_EPIC` are set.
- **Fresh each time.** A new session per step, with the story's handoff (its file, the step, what to read, the paths
  of its inputs), so no context grows for hours. Its output goes to `steps/<step>.out` in the state folder, never into a
  work tree.

## Its limits, and what enforces each

| Limit | Enforced by | Test |
|---|---|---|
| Starts only after the owner's approvals | `start`: `approvals.mjs check` exit 0 | `start` refused without each record |
| One driver per epic | `start` refuses a live keeper; `keep` takes `keeper.lock` | a second `start`, a second `keep` refused |
| No account or repo rule widens a session | `start` refuses a broad allow rule (`broadRules`) | `start` refused with `Bash(*)` |
| No publish, release, PR merge, push from a session | DENY; no allow rule runs another program (`runnersOf`) | each bypass form refused; real call |
| No wrapper past the deny list | only the repo's runners after `--`; `&&`, `;`, `|`, `$(…)` checked per command | real call P5 to P7, P10 |
| No file written or read outside the work tree | `Edit(./**)`, `Write(./**)`; no git that writes or reads elsewhere | real call P3, P4, P8, P9 |
| No kill, no unit, no settings edit from a session | DENY (`kill`, `systemctl`, `.claude/`, `~/.claude/`) | the start line holds them |
| No push of the default branch, nor of unchecked commits | the push step refuses it and `origin/HEAD`, and commits after the final check outside `docs/epics/<folder>/` and `docs/releases/` | push refusal tests |
| No push of workflow, kit or judge files | the push step and `judge-check.mjs changed` end `report ready`; DENY Edit and Write of `.github/` | judge file tests |
| No caps above the owner's | `drive.maxUsd`, `drive.maxHours` of the default branch; no resume after a cap without the owner's answer, or after Ready the lead's `--set` at most the ceiling, with the clock kept | ceiling and resume tests |
| A driver never answers its own cap | `escalate-caps.mjs`: `--lead` on a limit only from the lead role's session, never with a `SAEN_DRIVE_` variable or a listed driver session | lead and driver session tests |
| No hook skip | the guard layer's command guard, required by `start` with every hook entry on | `start` refused without them |
| No PR past the owner's gates | the keeper runs `check-gate.mjs pr`, `release-report.mjs check` and `judge-check.mjs changed` first | gate refusal ends `report ready` |
| No PR without the walk | an epic with screens ends at `PR ready: walk pending` | the screens test |
| No connectors, no web | `--strict-mcp-config`, empty list; DENY WebFetch, WebSearch | the start line; real calls |
| No question that waits | `--permission-prompts none`; DENY the question box | real call: refused, never asked |
| No tokens in a session, nor in a script step that runs tests | DROP removes them from a session; a script step keeps them only for `push` and `pr` | `childEnv` and environment tests |
| A session never counts as the owner | `sessions.mjs` DRIVEN, read by `approvals-transcript.mjs` and `override-first.mjs` | an approval sentence in a driver log approves nothing |
| No log text reaches a judgement | `judgeInput` builds from checked ids and numbers only | a hostile line in a log, a fix plan and an output |
| A judgement does only a listed action | `parseAction` against the list and the live state | answers off the list do nothing |
| No overrides | `SAEN_GUARD_OVERRIDE` removed; a Bash command that sets it is on no allow list | `childEnv` test |
| Builders stay in the story's files | the guard layer as for any builder (`story-scope`, the agent lock where on) | the guards' own tests |
| A cost, a security trade-off, a promise dropped | **prompt only**: the session is told; no script knows these | none |

**What this does not cover.** A builder runs the tests it writes, through the repo's runner; test code can do anything
this user can, so the lists stop a mistake, a stray instruction and every one-command bypass, not a determined attacker
who writes a malicious test. Run the driver on a repo whose code you would run yourself. Credentials in files (the `gh`
and `npm` config, SSH keys) stay readable by such code. Narrow allow rules of the account still apply (deny rules win).

## Limits after Ready

After the epic's Ready record (`node .saen/approvals.mjs check <folder>` exits 0 with `approvals: approved`; off,
exempt and the bug lane are not Ready) a run limit stops the run only until the lead rules; the owner is not asked
(`escalate-caps.mjs`). Before Ready a cap takes only the owner's answer, as in 1.9.3.

- **Only the lead.** `node .saen/escalate.mjs answer --epic <folder> --id E<n> --lead "<reason>" --set <key>=<value>`,
  or `withdraw --epic <folder> --id E<n> --lead "<reason>"`, is taken on a limit only from the session that holds the
  lead role in `SESSION-ACTIVE.md` (its `CLAUDE_CODE_SESSION_ID`). A process with a `SAEN_DRIVE_` variable set, or a
  session `drive/sessions.jsonl` lists, is refused: the driver never answers its own cap.
- **The new limit is a flag**, never prose: `--set maxUsd=<n>` for a budget stop, `--set maxHours=<n>` for an hours
  stop, the new total, above the stop's value and at most the owner's ceiling. A `--lead` text that starts `set `
  without `--set` is refused. The answer line is `the lead: set <key>=<value>: <reason>`; `start` reads it
  (`drive-steps.mjs` ruledBy) and resumes with it.
- **The clock goes on.** After the lead's answer the hours count from the first start and the cost so far stays; each
  keeper start holds both to the owner's ceilings again. A stop whose limit is the ceiling already is answered by
  nobody, the lead nor a withdraw: the run ends there, and the entry is on the owner's end list.
- **Workers, CPU and memory** are answered the same way, on any entry: `--set workers=<1 to 8>` (the driver's
  sessions at once, from its next start), `--set cpu=<n>` and `--set memory=<n>M|<n>G` (recorded, for the runs the
  lead books through the broker).
- **Each ruling is logged**: one line appended to `docs/epics/<folder>/_evidence/rulings.md`,
  `- <YYYY-MM-DD> <key> = <value>: <reason> (by the lead)` (a withdraw: `E<n> = withdrawn`).
- **A judge file the lock allowed does not stop the run.** The gate step (`judge-check.mjs changed`) and the push pass
  a changed judge file when the lock let an agent write it after Ready: the lock's chained record
  `check-records/judge-writes.jsonl` in the state folder (a folder the command guard keeps agents out of) holds a
  write of that path for this epic from one of this repo's work trees (`via` lock or watch, story 115.1), and the
  path is one the lock allows (below). Any other judge file still ends `report ready: judge files changed`; the PR
  report lists every change either way.
- **What the lock allows after Ready** (kit 1.9.5, on the epic's branch, `optIn.judgeFromMain` on), an allow-list
  (`judge-writes.mjs`): `.saen/process.json` and the plain JSON data records the default branch's `judgeFiles` names,
  each logged; never a dot path, `package.json` or another file a tool runs (`composer.json`, `deno.json`,
  `tsconfig*.json`, ...), a hooks file, `.claude/**`, `.github/**`, a script, the kit lock or a path it lists. A
  refused write says `added to the end list; carry on without it`, and the run goes on without it.
- **Owner entries go to the lead.** For a repo with a Ready epic the watchman types every `owner` entry `lead`, except
  the owner's end list (`owner-only`, `hooks-missing`, `guard-layer-missing`, `session-idle`); a lead entry 30
  minutes old is recorded as an open decision, never moved to the owner. The run never waits for an end-list item.
- **The report brings it all once.** `release-report.mjs` prints "Owner's end list" (the merge, the publish, money,
  secrets, refused writes, entries still typed `owner`), "Decisions taken in the owner's absence" (`rulings.md`, the
  lead's answers, the open decisions), "Judge files changed on this branch" and the counts of guard overrides and
  refusals.

## Judgement

When nothing can start and a running step has been silent 5 minutes, or nothing runs and the epic is not done, one Opus
session (no tools, $0.50) gets the state as ids and numbers only: the running steps with their quiet minutes, the
broker's waiting leases, the red checks with their fix ids, the stories not merged, the idle CPUs, the slots and the cap.
No log, no output, no failure text: raw failure text goes only to fixers, in their own worktrees. It answers one line:

`more-room` (one more session at once, up to 8), `fewer`, `another-db` (one watchman pass, which starts a waiting run's
stack), `cancel <lease id>` (only a lease that waits now: `broker.mjs cancel`), `reorder <story id>` (that story's
next step first), `fixer <batch>.<round>.<fix id>` (a fixer of the red check's plan not started yet), `stop-ask`.

The keeper checks the answer against this list and the live state and runs it; anything else does nothing and is
logged. Only this driver's waiting leases are shown and may be cancelled. At most one judgement every 15 minutes; one
with no answer in 5 minutes is stopped and does nothing.

## It stops, never hangs

- A step that fails is tried once more; a second failure stops the drive. A batch still red after 3 fix rounds stops
  it. The final gate's checks red after its one fix round stop it.
- A session with no output for 30 minutes is stopped (its process group), its leases released through the broker, and
  tried once more. A script step has no stall limit (a full run is quiet until its end): only the hour cap ends it. A
  step the keeper stopped is a failed try, never a red check; a full run stopped is also told `full-check.mjs stop`.
- The account's usage limit (a result marked as an error saying "usage limit" or "limit reached"): the keeper waits
  for the reset time in the answer, else 30 minutes, and asks for the same step again; no try is counted; the fourth
  time ends the drive.
- The budget: each session is charged its whole `--max-budget-usd` when it starts and its real `total_cost_usd` when it
  reports (a killed session keeps the whole charge); none starts that would pass `--max-usd`. The judgement is charged
  too. The hours (`--max-hours`) end the drive.
- At a cap it writes one escalation (`node .saen/escalate.mjs add`, stage `drive`: the reason, and the options to
  resume or take over by hand) and stops; after the budget or the hours, `start` resumes only once the owner has
  answered that entry, or, after Ready, the lead (Limits after Ready). The end is always one of: `PR open`; `PR ready
  (not pushed: --no-push)`;
  `PR ready: walk pending`; `report ready: ...` when the owner's gates or `gh pr create` refuse; `stopped: <why>`.
- A keeper that restarts (the unit, a reboot) asks again for what was running, a review's fix included, and signals a
  saved process only while it is still the one it started (pid, boot and start time); a merge is never repeated, as
  the merges are read from git and `merge-story.mjs` never merges a story twice. A REVIEW counts as done only when its
  last line is `FINDINGS: <high> <medium> <low>`. An existing worktree is reused only when it is that branch's, clean.

## Never the owner

`start` and each session start add a line `{ session, driver, epic, time }` to `<state folder>/drive/sessions.jsonl`
before the session starts (`sessions.mjs` DRIVEN), and the session runs with `SAEN_DRIVE_SESSION` set. Then:

- `approvals-transcript.mjs` never reads such a session's log: an approval sentence in it approves nothing (`a driver
  session's log never counts as the owner`), as the worker's log never does in pair mode;
- `override-first.mjs` refuses every owner-only override in such a session, whatever it quotes;
- a list that cannot be read (a link, another user's file, over 4 MiB) makes every session count as a driver's.

In `pair` mode the driver claims the worker role (`sessions.mjs claim worker`, its own id, in the integration worktree);
a session the list names for that driver and epic is the worker in `pair-guard.mjs`, wherever its worktree is. The
session rule's one allowed opener is `node .saen/drive.mjs start`; other `drive.mjs` forms than `start`, `status`, `stop`
and `next` are refused as session openers (`docs/workflow/sessions.md`).

## The log

`<state folder>/drive/<repo id>/<folder>/log.jsonl` (the repo id as `broker-log.mjs` gives it), one JSON object a line: `start`, `step-start`, `step-end` (state,
exit code, minutes, model, tokens, cost), `wait` (usage limit), `stall`, `watch`, `judgement` (the action), `tick`
(steps listed, idle CPUs, steps started, steps running) and `end`. At the retro the keeper copies it to
`_evidence/drive-log.jsonl` and adds each session's line to `_evidence/agent-runs.jsonl`; the retro session commits
both. **Idle while work was ready** is computed, never written by hand: the minutes in which a tick listed a step that
could start, at least one CPU was idle, and no step started within 5 minutes (`status` prints it; the release's speed
report reads the log).

The watchman appends its lines for the driver to `<state folder>/drive/<repo id>/<folder>/watch` while that folder is
there, one a line, exactly `watch: <finding id> <epic> <step> <ids>`, the ids joined by `,`. The keeper reads only that
shape, for its epic: the first story id in it goes first. A line never starts anything by itself and is never passed
to a session.

## Proof before release

The tests (`tests/kit/process-kit-drive.test.mjs`) cover the refusals of `start`, the order on fixture epics, the allow
rules against each bypass form (a model of the matching above), the start line, the environment, the judgement's input
and answers, the caps, the log's idle figure, and the owner rules. They fake `claude`. `process-kit-drive-fixes.test.mjs`
runs the real `merge-story.mjs` (with `check-gate.mjs`'s merge gate), `batch-check.mjs` and the broker's records on a
two-batch fixture epic with a red batch check, a merge refusal and a final review finding. Two real headless calls with the
driver's own start lines (Sonnet, no MCP server, permissions not skipped, an empty scratch folder) checked the
permission system once: a review's line loaded only Read, Glob, Grep and Bash, mode `default`, and refused a Bash
command off its list; a builder's line allowed P1 a Write in the work folder, P2 a Read of the steps folder and P10 the
runner rule, and refused, with no file made, P3 a Read outside, P4 `git log --output=<file>`, P5 `<runner rule> &&
touch`, P6 `<runner rule> $(touch …)`, P7 `broker.mjs run -- touch`, P8 `git status > ../file` and P9 a Write outside.

The one real unattended run is the lead's, never a builder's: a scratch repo with no remote, outside every other repo,
with the kit synced in (layers `core`, `skills` and `guard`; `commands.unitAll` and `commands.verifyPr` one short test
command); a two-story epic `1-trial` (one batch, `**Model**: sonnet`, `**Screens**: none`) with its `## Approvals`
records from the owner's own answers; `SAEN_STATE_DIR` set to a scratch folder; then `node .saen/drive.mjs start --epic
1-trial --foreground --no-push --max-usd 40 --max-hours 3`. It ends `PR ready (not pushed: --no-push)`, or `report
ready` when the scratch repo fails the owner's PR gates, with no key pressed; its `_evidence/drive-log.jsonl` is the
proof.
