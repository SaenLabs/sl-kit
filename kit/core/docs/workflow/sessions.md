# Workflow: sessions (the lead and the worker)

Part of `docs/WORKFLOW.md`. Read it when the repo's `sessions.mode` is `pair`, or before the owner turns it on. With the
default, `single`, nothing here applies but its last section: one coordinator session does everything, as "Sessions" in
`docs/WORKFLOW.md` says.

## What a pair is

A pair is two sessions in one repo for one epic. The **lead** is the session the owner talks to. The **worker** runs
every build, merge, check, review and fix agent. In this file "the worker" is the worker session; the story builders
are its agents. Files are the contract between the sessions; a message between them says where to look and carries no
decision.

| | Owner | Lead | Worker |
|---|---|---|---|
| Is | the human | one session, open across epics; Remote Control may be on, to follow along | one session for one epic, in the worktree on its integration branch |
| Does | opens both sessions; answers the asks; says "merge"; runs logins | research conclusions, the brief, the stories and the batch plan; asks the owner; writes the approval records; rules; answers escalations; tells the owner | starts the builders, mergers, reviewers and fixers; makes the story branches and worktrees; commits code; runs the broker and every heavy check; writes stage lines; runs `docs/workflow/build.md` and `docs/workflow/finish-and-release.md` to the PR and the report |
| Never | | starts a build, merge, review or fix agent; makes a story branch or worktree; commits code; starts a heavy run | asks the owner; writes an approval record; answers an escalation |

## Turn it on (once per repo)

1. First, before `pair` is on: `docs/epics/SESSION-ACTIVE.md` is never committed. When `git ls-files
   docs/epics/SESSION-ACTIVE.md` prints it, run this once, commit it and merge it to the default branch; else only add
   the `.gitignore` line:

   ```
   git rm --cached docs/epics/SESSION-ACTIVE.md
   echo docs/epics/SESSION-ACTIVE.md >> .gitignore
   ```

   While git tracks the file, `node .saen/sessions.mjs claim` refuses and no session can take a role. Where `pair` is
   on already, the owner runs these lines in their own terminal, since the guards may refuse them in a session.
2. Add every hook entry the pair needs to the committed `.claude/settings.json`; `node .saen/watchman.mjs hooks --print`
   prints them all:
   - `PreToolUse`, the command guard (`.saen/command-guard.mjs`), with its whole matcher
     `Bash|Monitor|Write|Edit|MultiEdit|NotebookEdit`: a repo that has it on `Bash` alone widens it, or a write of the
     role file by the Write tool is not seen;
   - `PreToolUse`, the agent-start guard (`.saen/agent-start-guard.mjs`), matcher `Agent|Task|Workflow|EnterWorktree`:
     without it the lead's builders are not refused;
   - `PreToolUse`, the ask guard (`.saen/ask-guard.mjs`): without it the worker's question is not refused. Its entry
     is wanted in every mode, since it also refuses a question the owner already answered;
   - `UserPromptSubmit`, `Stop` and `SessionStart` (matcher `clear|compact`), the session guard
     (`.saen/session-guard.mjs`): the id line, the stage lines and the notices;
   - beside them, in the user's own settings: a `SessionStart` notice (matcher `startup|resume`) that says when a
     session is opened where the kit is not loaded (`docs/workflow/two-machines.md`).

   In `pair` mode the watchman's daily hook check names each entry, and each tool of a matcher, that is missing.
   `node .saen/hooks.mjs check` lists them too, and the owner runs `node .saen/hooks.mjs add` in a terminal.
3. Commit `"sessions": { "mode": "pair" }` to `.saen/process.json` on the default branch. The guards read the committed
   settings of every default ref (the remote's HEAD, `origin/main`, `origin/master`) and the mode is `pair` when any of
   them says so: a branch, or a work tree, cannot turn the split off. The guards need the `guard` layer; without it
   `node .saen/opt-in.mjs show` prints `sessions.mode: pair (not enforced: no guard layer)`. A bad value, an unknown key
   under `sessions` or no default ref is a refusal in the build guards, never `single`.
4. Where the watchman timer is installed, run `node .saen/watchman.mjs install` again after the sync: the timer runs
   its own copies, and they must include the session-role and stage files.
5. The owner types each approval in the lead session, at its terminal. Remote Control on the lead is for following along
   and discussing. Whether an approval sent through Remote Control counts is not verified yet (untested), so do not
   rely on one: if the gate refuses it, type it again at the lead's terminal.
6. An epic that changes two repos is out of scope: set `pair` in one of them only. A session has a role, and its log
   counts as the owner's, only in the repo it was opened in.
7. Switch a repo between epics, not in the middle of one: its earlier records name no session and are refused, so the
   owner approves again. A worktree cut before the sync runs the older guards, with no pair rule and no line that says
   so: merge the default branch into it first.

## Open the pair

**The lead**, once, in the repo's main checkout, on the lead's model (`docs/WORKFLOW.md`, "The model follows the risk").
Its first prompt prints the id line; claim the role with that id:

```
session-guard: pair mode: this session's id is <id>; claim a role: node .saen/sessions.mjs claim lead|worker --session <id> [--epic <folder>]
node .saen/sessions.mjs claim lead --session <id>
```

When the other role is held the line names only the free role. A session claims for itself only: the guard passes
`claim` only when `--session` is a literal word equal to the session's own id. With both roles held the line says so and
gives the claim of a lead after a clear ("The lead compacts or clears"); any other session needs no role.

**The worker**, one per epic. The owner opens it in the worktree on the epic's integration branch (the lead may make
that worktree: only story branches and worktrees are refused in the lead). Its first prompt prints the same id line,
and it claims with the epic's folder:

```
node .saen/sessions.mjs claim worker --session <id> --epic <folder>
```

The claim passes only from that worktree, only while no `Worker:` is named, and never for the lead or a former lead.
A held worker is never replaced: the worker or the lead releases it first. Keep approval words out of what is typed
into the worker. Suggested opening lines, which hold none:

```
You are the worker for epic <folder>. Claim the worker role, read docs/workflow/sessions.md, then STATUS.md and
BATCHES.md of this worktree, and begin the first batch.
```

`node .saen/sessions.mjs show` prints `sessions.mode:` and the roles: `lead:`, `former leads:` and `worker:`. For each
hook entry the pair needs that is missing, or whose matcher leaves out a tool, it prints `not enforced: <entry> is
missing`, and a session's first prompt says the same.

A role counts only in its place: the lead is a session opened in the main worktree, the worker one opened in the
worktree on its epic's integration branch. A session that the role file names anywhere else has no role.

**The driver as the worker (kit 1.9.2).** The owner's last word before the PR is "Ready to implement": the lead then
runs `node .saen/drive.mjs start --epic <folder>` (`docs/workflow/drive.md`), and the owner opens no worker. The driver
claims the worker role with its own id; each session it starts is listed in `<state folder>/drive/sessions.jsonl` and
counts as the worker wherever it runs, and never as the owner (its log approves nothing and passes no owner-only
refusal). `drive.mjs start` is the one command that may open sessions besides the owner: any other `drive.mjs` form
than `start`, `status`, `stop` and `next` is refused as a session opener. Its stop gives the worker role back.

## Files are the contract

| File | Who writes it | Who reads it |
|---|---|---|
| `docs/epics/SESSION-ACTIVE.md` of the main worktree: the pointer lines, `Lead:`, `Former lead:`, `Worker:` | `sessions.mjs` only in `pair` mode (and `/sl-sync-it` through `sessions.mjs pointer`) | the guards, the watchman, `/sl-sync-it` |
| `ESCALATIONS.md` of the epic | the worker (`escalate.mjs add`); the lead (`answer`) | the lead's prompt; the worker |
| `STATUS.md`, `## Worker stages` | the worker (`stage.mjs`) | the lead's prompt |
| `HANDOFF.md` of the epic | the worker at each stage; the lead at its clear points | the next session of either |

An epic's `STATUS.md`, `HANDOFF.md` and `ESCALATIONS.md` are read and written in the worktree on the epic's
integration branch, else in the main worktree; the guards read the lead's handoff there too, whatever checkout the lead
is in. The lead edits a `HANDOFF.md` the worker wrote: it keeps the worker's "Stage line" and "Running now" lines. The
only message the worker sends is the one line `escalate.mjs add` prints.

## Escalations

The worker never asks the owner: its question to the owner is refused. A question it cannot settle from the story
files goes to the lead as an entry of `ESCALATIONS.md`:

```
node .saen/escalate.mjs add --epic <folder> --session <id> --stage <stage> --question <text> --option <text> ...
escalation E<n> in docs/epics/<folder>/ESCALATIONS.md
```

The second line is what `add` prints, and the one line the worker sends the lead. `--blocks <story ids>` names what
waits; the worker goes on with the stories that do not. The lead's next prompt shows `session-guard: <n> open
escalations in docs/epics/<folder>/ESCALATIONS.md: E1, E3`. The lead asks the owner when the entry needs the owner, and
writes the answer with `node .saen/escalate.mjs answer --epic <folder> --id E<n> --owner "<words>"` (the owner's own
words) or `--lead "<text>"` (the lead's ruling); `withdraw` closes an entry that no longer matters. An answer that
changes a Done When needs the plan approved again, as before.

The worker's session guard then prints `session-guard: answered: E1; read docs/epics/<folder>/ESCALATIONS.md`, once for
each answer: on its next prompt, or when it ends its turn, which is held once so that it reads the answer. A worker
whose turn has ended sees nothing until its next prompt, so the lead also sends it the line `answer` prints, `escalation
E<n> answered in docs/epics/<folder>/ESCALATIONS.md`, which carries no decision. The lead's prompt names an entry that
was edited by hand and cannot be read: `session-guard: <n> unreadable entries in docs/epics/<folder>/ESCALATIONS.md, the
first at line <n>`.

## Stage lines and the handoff

At each stage (`batch-1`, `merge-109.3`, `final`, `pr`) the worker writes one line to `STATUS.md`:

```
node .saen/stage.mjs --epic <folder> --session <id> <stage> <started|done|blocked|failed> "<text>"
```

and refreshes the epic's `HANDOFF.md` with `/sl-sync-it`; the template's "Stage line" holds the last stage line.
`stage.mjs` refuses a new line while that `HANDOFF.md` is older than the last stage line:
`stage: refresh the handoff first: docs/epics/<folder>/HANDOFF.md is older than the last stage line`. So the order is
handoff, then the next stage line. The lead's prompt shows the new stage lines (at most 5 at a time), and
`session-guard: the worker has written nothing for <m> min (stage <stage>)` when the worker is silent while its newest
stage is `started`. With `watchman.enabled`, the rule `session-idle` also reads both sessions' logs: a lead or a worker
with work in flight and no change for `watchman.sessionIdleMinutes` (20 when missing) is reported to the owner as `lead
idle` or `worker idle`. Neither is idle, and the lead's prompt does not call the worker silent, while a run of the
repo is live: a broker lease or a waiting run in any of its worktrees, or an open run-ledger entry whose process
runs. A server, browser or stack in the run ledger does not count, nor an entry with a port or one open for over 12
hours: it would hide a stuck worker. The lead is not idle while the worker is active. A run that hangs or waits too long
has its own watchman rules.

The session guard's Stop hold, its reminder and the feed after a clear read the handoff of one epic: the pointer
(`Handoff:` in `docs/epics/SESSION-ACTIVE.md`), else the epic the session's branch or worktree names, when exactly one
folder `docs/epics/<n>-*` fits. Never the newest handoff of any epic, and never a finished epic's (`**Status**:` Done,
Merged, Released, Complete or Closed). With no epic for the session there is no hold: `session-guard: no epic for this
session, so no handoff is checked`.

## A fix outside the epic

The worker runs a fix-lane fix, in a worktree of its own; with no worker open the lead tells the owner
(`docs/workflow/bug-path.md`, "In `pair` mode").

## The lead compacts or clears

The lead stays open across epics. It runs `/sl-sync-it` at its clear points (`docs/WORKFLOW.md`, "Sessions"), then
compacts or clears. A compaction keeps the session id and its role: the next start prints `session-guard: this session
is the lead (docs/workflow/sessions.md)`. A clear starts a new id, which has no role, so the first prompt prints the id
line again and the new lead claims the role, taking it from the old id:

```
node .saen/sessions.mjs claim lead --session <id> --replace
```

It passes once the old lead's log has been still for 3 minutes, so a session opened for a side question does not take
the role from a lead at work; before that the refusal says how long to wait. The owner can run it at once in a terminal
outside Claude Code.

A replaced lead that is still open is told on each prompt: `session-guard: this session was replaced as the lead by <id,
8 characters>`. The old id stays as the top `Former lead:` (the last 20 are kept), so the records it wrote still name a
lead; a former lead's owner line counts only when it was typed before its `Until:`. Claude Code deletes old logs after a
while: a record that names a deleted former lead is refused, and the owner approves again. A suggested line for the new
lead:

```
This is the lead after a clear. Claim the lead with --replace, then read HANDOFF.md, STATUS.md, BATCHES.md and
ESCALATIONS.md.
```

## Approvals in pair mode

The lead asks the owner each question of `docs/workflow/plan.md`, "Approvals", and writes each record with `(session
<the lead's id>)`. The gate finds that session's log by its id in the project folder of the main worktree, where the
lead is opened, and runs the checks it always ran on it: the owner's own line, the key words, not older than the epic,
not reused. A log in another worktree's folder never counts, whatever the role file says. The id must be the `Lead:` or
a `Former lead:`, never the `Worker:`:

```
approvals: pair mode: the <record> record names no session; add (session <the lead's id>)
approvals: pair mode: the worker's log never counts as the owner
approvals: pair mode: session <id 8> is not a lead session
```

A message that another epic's record quotes fits no record, whichever session the two records name.

The lead writes the records in the epic's `README.md`, in the main checkout or in the worktree on the epic's integration
branch. The gate reads the first of them, in the order of `git worktree list`, that holds a dated record, so an empty
`## Approvals` in one does not hide the records in the other.

## Close the worker

The worker stays open until the release check has passed (`docs/workflow/finish-and-release.md`, "Release"): once it
is released, the lead cannot run `rerun.mjs` or a fix agent. When the report is written and that check has passed,
the worker releases its role and the owner closes its terminal:

```
node .saen/sessions.mjs release worker
```

The lead may release it too. The lead's next prompt shows `session-guard: the worker is released`. Each epic gets a new
worker session; `release lead` is the lead's own, and keeps the id as a `Former lead:`.

## What the guards refuse

The lines are fixed (one line when printed; wrapped here). `<who>` is `this session is the lead`, `this session has no
role` or `docs/epics/SESSION-ACTIVE.md cannot be read: <why>`.

```
agent-start-guard: in pair mode build, merge, review and fix agents start in the worker session; <who>.
Hand the work to the worker (docs/workflow/sessions.md).
command-guard: in pair mode story branches and worktrees are made in the worker session; <who>.
command-guard: in pair mode heavy runs go in the worker session; <who>.
command-guard: in pair mode sessions are opened by the owner.
command-guard: in pair mode docs/epics/SESSION-ACTIVE.md is written by node .saen/sessions.mjs only
command-guard: in pair mode this role command is refused: <why>.
ask-guard: in pair mode the worker does not ask the owner. Write the question with node .saen/escalate.mjs add
--epic <folder> ... and send the lead the line it prints.
ask-guard: in pair mode only the lead asks the owner; this session has no role. If this is the lead after a clear,
claim the lead first (docs/workflow/sessions.md).
ask-guard: question <k> was answered earlier in this session (<time>); use that answer, or ask what is still open in
other words
```

The last line holds in every mode and never repeats the question. A dismissed question is no answer.

- **Agent starts.** In the lead, and in a session with no role, an `Agent` or `Task` start passes only when its
  `Stage:` line is `plan`, `research`, `stories` or `design-attack`, or its type is `Explore`, `Plan` or
  `claude-code-guide`. Refused whatever the stage or type: any `isolation` value, a start the approvals gate reads as a
  story start, and every `Workflow` and `EnterWorktree`.
- **Commits.** There, a commit, merge, cherry-pick, revert, am, rebase or pull on a story branch, in a story worktree
  or on the epic's integration branch is refused, except a commit whose every path is under `docs/epics/`. An empty
  commit is refused too.
- **Heavy runs.** There, `node .saen/broker.mjs run ...`, `node .saen/full-check.mjs start`, `local-gate.mjs verify`,
  `parallel-suite.mjs`, `nightly.mjs run`, `rerun.mjs`, a command that matches `broker.commands` and one that matches
  the settings' own `commands.*` texts are refused.
- **Sessions.** In every session in `pair` mode, a `claude` command that opens a session (no sub-command, `-p`, `-c`,
  `-r`, `--session-id`, `--fork-session`), also inside `tmux`, `screen`, `script`, `setsid` or `nohup`. `claude
  --version`, `--help` and `claude mcp ...` pass.
- **The role file.** Only `sessions.mjs` writes it; a write by other means, a copy or `rsync` that lands on it, a link
  to it, `rm`, `mv` or `find -delete`, and in the main worktree `git stash -u`, `git clean` and `git add`, `rm`, `mv`,
  `checkout` or `restore` that name it or a folder above it are refused. A `git add` without `--force` passes where the
  file is ignored.
- **Claims.** `claim lead` passes only from the main worktree and `claim worker` only from the epic's worktree; `release
  worker` from the worker or the lead, `release lead` from the lead; `show` and `pointer` from any session. The refusal
  says why. Any script named `sessions.mjs` is read as the kit's, and a command that sets or unsets
  `CLAUDE_CODE_SESSION_ID` is refused.
- **Questions.** A session opened outside the main worktree never asks. In the main worktree, with a readable role file
  that names a `Lead:`, only that lead may ask; with none named, any session but the worker. A missing or broken role
  file passes there, so the owner's questions in the lead are never blocked by it.

`SAEN_GUARD_OVERRIDE=<reason>` passes the agent, worktree, heavy-run and session refusals, and is logged as `pair
<rule>`. The role-file and ask lines take no override. The role-command line takes none either, and the session and
agent lines take it only from the hook's environment, not from the command. A setting that cannot be read, a git failure
or a pair file the kit lock lists that cannot be loaded is a refusal in the build guards, never `single`; the line then
reads `<guard>: sessions.mode cannot be read (<why>), so this is refused as in pair mode.`

## What the guards do not stop

- A code commit by the lead on a branch that is no story or integration branch, and an agent that starts with an allowed
  `Stage:` line and is told to write code: the stage is the agent's own word.
- `npm test` and other checks in the lead, where the settings have no `broker.commands` and no `commands.*` that name
  them.
- A turn of the worker that ends on a question in plain text.
- A write of the role file by `tar`, `patch`, `git apply` or a script. It gives nobody a right: a role counts only in
  its place, and the lead's words only from a log of the main worktree.

A repo whose main folder is bare has no main worktree to open the lead in: it uses `single`.

The pair rules are a mistake guard, as approvals are; branch protection and the owner's merge stay the boundary. Not
analysed: an agent that rewrites `SESSION-ACTIVE.md` or a session log with a script it wrote; a forged transcript; tools
that are not hooked; the owner typing approval words into the worker's terminal and naming the worker in a record by
hand (refused, but not hidden); who runs `escalate.mjs answer`: that the worker never answers its own escalation, or
quotes the owner in one, is a rule of this page only, and an answer unlocks no build.

## Every session: the owner away, slow checks, compaction and attention (kit 1.9.0)

**The owner away.** A refusal only the owner can pass says so: tell the owner in your next message with that line, go on
with the stories that are not blocked, and never set `SAEN_GUARD_OVERRIDE` for the owner. An override of an approvals
refusal passes only when its reason quotes the owner's own words. The phone push comes in 1.9.1.

**A slow check.** An approvals check that takes over its time limit uses the last approved verdict when nothing it reads
has changed, and prints `... used the approved verdict of <time>`; a refusal is never cached.

**The compaction reminder.** The status line writes the context size: `node .saen/hooks.mjs add`, which the owner runs,
adds the `statusLine` entry that runs `statusline-context.mjs` when the settings have none; with a status line of your
own, pipe its input through `node .saen/statusline-context.mjs --quiet`. At `context.remindAt` tokens (500000 when not
set), after a merge into the integration branch, a `gh pr create` or an answered approval question, a hook reminds the
session (a subagent's checkpoint: the lead, at its next call) to write its state to files and run `/compact`; at
compaction it names what the summary must keep.

**Attention items** (where `watchman.enabled` is on). The watchman writes them to
`<state folder>/check-records/attention/<repo id>/<epic>.jsonl`, for five reasons: `agent-idle`, `lease-overtime`,
`queue-idle` (a run waits while CPUs are free), `stray-server` and `builder-heavy`. They go to the lead, each with what,
why and a recommendation. Only the watchman closes one, when its reason no longer holds; an agent's write is refused.
Each pass also writes `<epic>-status.md` beside it: the agents, leases, waiting runs and open items, under 8 KB.

