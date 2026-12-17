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
  (the Plan record, the UI record when a story has screens, and Ready to implement), while a keeper of the same
  epic lives (one driver per epic; `keep` also takes `keeper.lock`, so a second keeper refuses), and when an allow rule
  of `~/.claude/settings.json` or the repo's `.claude/settings*.json` would widen every session (`Bash`, `Bash(*)`,
  `Edit`, `Write`, or `Bash(<program>:*)` for a shell, `env`, `node`, `npx`, `npm`, `git` and the like): narrow it
  first. It makes the epic's integration worktree when there is none (build.md step 1),
  claims the worker role in `pair` mode, writes its state, and installs and starts the user unit
  `saen-drive-<repo id>-<folder>.service` (`~/.config/systemd/user/`, `Restart=on-failure`, `WantedBy=default.target`,
  the PATH of the shell that ran `start`, as the watchman's timer is installed): a closed terminal does not stop it and,
  with lingering on (`loginctl enable-linger <user>`), a reboot resumes it; a keeper started on a drive that has ended
  exits 0 at once. On macOS, and with `--foreground`, the keeper runs in the terminal that started it (a launchd unit
  waits for one recorded Mac run). A second `start` after a stop resumes: the steps done are kept, a failed one is
  tried again, and a budget stop needs a higher `--max-usd`.
- `status` prints one screen: the open escalations first (`escalate.mjs list --open`), then the end or the keeper's
  pid, the cost and tokens so far, each running step with its minutes and model, and the idle figure (The log).
- `stop` disables and removes the unit; the keeper stops each running step (its process group) and releases its leases
  through `broker.mjs release`, writes the end `stopped: by drive.mjs stop`, and gives the worker role back.
- `next` prints the steps that could start now, `next: done`, or why none can, and changes nothing.

The defaults: $300 and 24 hours a run (`--max-usd`, `--max-hours`); at most 8 sessions at once, each also asked of
`node .saen/workers.mjs may-start`. `--no-push` ends at "PR ready" before the push (the trial run below).

## The order

`next` is a pure function of the facts: the stories (their `**Batch**` and `**Model**` lines, read from the integration
worktree; a story with `**Fixes batch check**` is a fixer's, not a story), the merges on the integration branch (the
subjects `merge-story.mjs` writes), and the result of each step the keeper ran. The keeper starts what it lists, every
20 seconds:

1. Every approved story that has not started gets a builder as soon as an agent slot is free, whatever its batch
   (builds overlap, merges wait). Then one review by the other model (`sonnet` for an `opus` story, else `opus`); when
   it finds a High or a Medium, one fix session of the story's model; then the READY check, run by the keeper: the
   story's units record (`broker.mjs run --record own-tests --what <id>-units -- /bin/bash -c '<commands.unitAll>'`,
   when set) and `story-ready.mjs`.
2. Merges (`merge-story.mjs`) run one at a time in the integration worktree, in batch order: a story merges when every
   story of the batches before it is merged and their batch check is green. A READY or merge refusal goes back to a fix
   session of the story's model with the refusal's output (it merges the integration branch in when the merge gate
   asks); at most three fix sessions a story.
3. When a batch is merged, its check (`batch-check.mjs`). Red: one fixer session (Opus) per group of its
   `fix-plan.json`, in parallel, each in its own `fix/` worktree and fix story; their merges (`merge-story.mjs
   --branch`); then the same complete check again. At most 3 fix rounds a batch.
4. When every batch is green: the unit tests (`batch-check.mjs --parts units,units-shared`); the full run
   (`full-check.mjs start`, then `wait`) beside the fail-before run (`fail-before.mjs run -- <runner> {file}`, run by the
   keeper with the repo's first runner, below); the security review and the final review of the whole epic diff (two
   Fable sessions); one fix round (an Opus session on `fix/<NN>-final`, merged, then the unit tests and the full run
   again, nothing re-reviewed) when the reviews found a High or a Medium or the checks were red; `review-tier.mjs`
   (keeper); the retro and `_evidence/pr-body.md` (one Opus session); the owner's gates, `check-gate.mjs pr` and
   `release-report.mjs check` (keeper: a refusal ends the drive as `report ready` and opens nothing); the push of the
   integration branch, only when every commit since the last green full run changes `docs/` alone; `gh pr create`.
5. **An epic with screens ends at `PR ready: walk pending`** after the retro: no session has a browser, so the owner
   runs the walk and then the gates, the push and the PR by hand. A story with no `**Screens**: none` line counts as one
   with screens.

Script steps run as scripts, from a list of arguments, with no shell and no session: every command a script step runs
is a kit script or the repo's own command text, never one a session wrote. Agent steps start one session each.

## A session

Each agent step is one `claude` process, started in the step's worktree, with the prompt on stdin:

```
claude -p --permission-mode default --permission-prompts none --strict-mcp-config --mcp-config '{"mcpServers":{}}'
  --model <model> --session-id <new id> --max-budget-usd <n> --tools <tools> --allowedTools <rules ...>
  --disallowedTools <DENY ...> --output-format stream-json --verbose
```

- **Model.** A story's builds and fixes run on its `**Model**:` line; fixers, the final fix and the retro on Opus; Fable
  only for the final and the security review. Each session's line goes to the token log at the retro, so
  `model-check.mjs` checks the split.
- **Tools and allow rules** (`drive-steps.mjs` allowOf). Builders and fixers: Read, Edit, Write, Glob, Grep and Bash.
  Edit and Write are allowed in the working folder only (`Edit(./**)`, `Write(./**)`). Bash is allowed only for
  `git status`, `add`, `commit` and `merge`, `date -u`, `node --check`, the kit's read-only story scripts
  (`story-ready.mjs`, `builder-return.mjs`, `story-scope.mjs`, `affected-tests.mjs`), and the story's test record with a
  **runner of the repo's own**: `node .saen/broker.mjs run --record own-tests --story <id> --class builder --what
  <id>-tests -- <runner> ...`, where a runner is the first plain words of `commands.verifyChanged`, `unitAll`,
  `verifyCommit` or `typecheck` (at most four words, no shell `-c`, no assignment, no program the deny list names). No
  session gets a bare `broker.mjs run`, `fail-before.mjs`, `review-tier.mjs` or any git command that reads or writes
  outside the work tree (`log`, `diff`, `show`, `-C`, `-c`, `config`): the keeper runs those itself. Reviews: Read,
  Glob and Grep, no Bash; the keeper writes the diff they read to `steps/<step>.diff`. Every session may read the
  driver's `steps/` folder (`Read(//<steps>/**)`) and a fixer the folder of its fix plan; nothing else outside its
  work tree. The retro: Edit and Write in its work tree, `git status`/`add`/`commit`. The judgement has no tool at all
  (`--tools ""`).
- **Refused in every session** (`--disallowedTools`; a deny rule wins over any allow rule, also over the account's):
  `git push`, `git -C`, `git -c`, `git config`, `git log`, `git diff`, `git show`, `npm`/`pnpm`/`yarn publish`, any
  `gh`, `kill`, `pkill`, `killall`, `systemctl`, `launchctl`, `sudo`, `claude`, `curl`, `wget`, `env`, `eval`, `xargs`,
  `bash -c`, `sh -c`, `zsh -c`, `node -e`, `node .saen/drive.mjs`, `fail-before.mjs`, `review-tier.mjs`; Edit and Write
  of `.claude/`, `~/.claude/`, `.saen/`, `.git/`, `~/.saen-kit/` and `~/.config/`; reading `.env` files; WebFetch,
  WebSearch, the question box, Agent and Task.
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
| No push of the default branch, nor of unchecked commits | the push step refuses it and `origin/HEAD`, and commits after the full run outside `docs/` | push refusal tests |
| No PR past the owner's gates | the keeper runs `check-gate.mjs pr` and `release-report.mjs check` first | gate refusal ends `report ready` |
| No PR without the walk | an epic with screens ends at `PR ready: walk pending` | the screens test |
| No connectors, no web | `--strict-mcp-config`, empty list; DENY WebFetch, WebSearch | the start line; real calls |
| No question that waits | `--permission-prompts none`; DENY the question box | real call: refused, never asked |
| No tokens in a session | DROP removes them from the environment | `childEnv` test |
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

## Judgement

When nothing can start and a running step has been silent 5 minutes, or nothing runs and the epic is not done, one Opus
session (no tools, $0.50) gets the state as ids and numbers only: the running steps with their quiet minutes, the
broker's waiting leases, the red checks with their fix ids, the stories not merged, the idle CPUs, the slots and the cap.
No log, no output, no failure text: raw failure text goes only to fixers, in their own worktrees. It answers one line:

`more-room` (one more session at once, up to 8), `fewer`, `another-db` (one watchman pass, which starts a waiting run's
stack), `cancel <lease id>` (only a lease that waits now: `broker.mjs release`), `reorder <story id>` (that story's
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
  resume or take over by hand) and stops. The end is always one of: `PR open`; `PR ready (not pushed: --no-push)`;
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
and answers, the caps, the log's idle figure, and the owner rules. They fake `claude`; the permission system itself was
checked once by two real headless calls with the driver's own start lines (Sonnet, no MCP server, permissions not
skipped, in an empty scratch folder; recorded in the story's evidence, not part of the suite):

- a review's line: only Read, Glob, Grep and Bash loaded, mode `default`; a Bash command off its list refused, no file;
- a builder's line: P1 Write in the work folder allowed; P2 Read of the steps folder allowed; P10 the runner rule
  allowed; refused, with no file made: P3 a Read outside, P4 `git log --output=<file>`, P5 `<runner rule> && touch`,
  P6 `<runner rule> $(touch …)`, P7 `broker.mjs run -- touch`, P8 `git status > ../file`, P9 a Write outside.

The one real unattended run is done by the lead, after the story's review, never by a builder:

1. A scratch repo with no remote, in a scratch folder outside every other repo: `git init -b main <scratch>/trial`;
   the kit synced into it (`saenlabs-kit sync --kit <kit checkout>/kit`, layers `core`, `skills` and `guard`), with
   `commands.unitAll` and `commands.verifyPr` set to one short test command, committed.
2. A two-story epic `docs/epics/1-trial/` (one batch, both stories `**Model**: sonnet` and `**Screens**: none`, each a
   one-file change with its test), its README's `## Approvals` records written from the owner's own answers in the
   lead session.
3. A scratch state folder: `export SAEN_STATE_DIR=<scratch>/state` (never the real one).
4. In the scratch repo: `node .saen/drive.mjs start --epic 1-trial --foreground --no-push --max-usd 40 --max-hours 3`
   (no unit is installed; Ctrl-C is `stop`; two Fable reviews are most of the cost).
5. The run ends `PR ready (not pushed: --no-push)`, or `report ready` when the scratch repo fails the owner's PR gates,
   with no key pressed; `docs/epics/1-trial/_evidence/drive-log.jsonl`
   is then copied to this epic's `_evidence/drive-real-run.jsonl`.
