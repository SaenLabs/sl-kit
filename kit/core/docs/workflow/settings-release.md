# Workflow: the 1.9.x settings and the rules switch

Part of `docs/workflow/settings.md`. The keys kit 1.9.8 adds to `.saen/process.json`, the switch that says whether
an epic is under the 1.9.8 rules, and the 1.9.x rows whose detail moved here from `settings.md` (at the end).

## Where they are read

Every key here is read only from the default branch's committed `.saen/process.json` (`node .saen/rules-198.mjs`,
`readDefaultRelease`): `origin/HEAD`'s target, `origin/main` and `origin/master`, or local `main` or `master` when no
remote one resolves. HEAD, the index and the work tree are never read, so a branch cannot widen its own route map, turn
off its own main run or loosen its own guard. A key changes only when the owner merges the change to the default
branch.

- Several default refs: `routeMap` and `editToolOnly` are joined, the lowest `fileMinutes` is used, and refs that
  disagree on `releaseChecks.branch` or `mainRun` are settings in error.
- A default ref whose settings are in error: settings in error, naming the key; the gates that read the key refuse
  (exit 3).
- No default ref can be read: the gates refuse; the guard uses the defaults below, never the work tree's values.

**Set them only once every worktree has 1.9.8.** An older kit calls `guard.editToolOnly` an unknown key, so its
settings are in error in a worktree still on 1.9.7. `settingsSilenced` may not name these keys.

## The keys

| Key | Value | When missing | Read by |
|---|---|---|---|
| `releaseChecks.routeMap` | an object of 1 to 200 path patterns (as `fixLane.riskPaths` has them: `*`, `**`, no `..`, none absolute), each mapped to 1 to 50 names `route:<text>`, `flow:<text>`, `screen:<text>` or `device:<text>`, the text 1 to 120 printable ASCII characters with no `|` | `{}` | the epic PR gate: each changed code file must fit a pattern, and each of its names must be in a checklist entry of the epic |
| `releaseChecks.branch` | one branch pattern with at most one `*` (`release/*` is one choice) | the repo's default branch, released by tag | the guard's push rule (a `wip` commit on a push of that branch is refused). The guard runs before the text, so a text that pushes that branch or an integration branch is refused when it also runs, before the push, a git command other than `status`, `log`, `diff`, `show`, `add`, `rev-parse` or a `fetch` with no `:` (in a function, a loop, a `&`, a pipe or a heredoc holding `$(…)`, anywhere in the text), or with a git global option other than `-C`, `-c`, `--config-env` or `--no-pager`; a `fetch` passes only when the push sends `HEAD` or a local branch: run the push as its own command. Not seen: a git run by a program that is not a wrapper (`flock … git …`), a shell text held in a variable, a script file, a trap text, a git setting that runs a program (e.g. `core.fsmonitor`). A release is keyed to the commit its `start` line names, never to a branch name |
| `mainRun` | `"off"`; `{ "window": "HH:MM-HH:MM", "maxLoad": <n> }` (24-hour, may cross midnight, start and end not the same; `maxLoad` above 0 and at most 1024, 0.5 when missing); or `{ "idle": { "minutes": <5 to 720>, "maxLoadShare": <above 0, at most 1> } }`. Both `window` and `idle` is an error | with `optIn.nightly` on, `{ "window": <nightly.window>, "maxLoad": <nightly.maxLoad> }`; else `"off"`. When set, it wins over `optIn.nightly` | the main-branch full run: when it may start |
| `guard.editToolOnly` | 0 to 100 path patterns of files that a Bash text may not write in a story worktree (`["**"]` is allowed) | `[".saen/**"]`; the kit's own repo sets `["kit/**"]`. The checklist folder `docs/releases/checks/**` is guarded on its own | the guard: a Bash text that writes such a file is refused; the edit tools write it |
| `failBefore.fileMinutes` | a whole number from 1 to 120 | 10 | the fail-before run: the time limit of one file's probe |

A wrong value of any key is "settings in error" naming the key: `node .saen/opt-in.mjs check` prints it and exits 1,
and each gate that reads the key exits 3.

## The rules switch

`rules198(top, epic)` in `.saen/rules-198.mjs` says whether an epic is under the 1.9.8 rules. An epic approved under
1.9.7 finishes under 1.9.7; every 1.9.8 refusal applies only to an epic it says is under 1.9.8.

- **The adopt commit**: the oldest commit, over the default refs' first-parent histories, whose
  `.saen/process-kit.lock.json` names kit 1.9.8 or later. A lock on any other branch does not count.
- No adopt commit: false for every epic.
- A lock that cannot be read (a default ref's own lock that is not JSON or names no version, a shallow clone, git
  that cannot answer): true, the stricter rules.
- Else true when the epic's Ready answer (the `Ready to implement` record of its README) is at or after the adopt
  commit, and the epic's merge base with the default branch holds the adopt commit. An epic with no Ready answer yet
  counts as at or after it. The Ready answer is before the adopt commit only when the record's date is before the adopt
  commit's date and the first commit that holds the record does not hold the adopt commit, so a record dated back does
  not leave the rules. An epic branch cut before the adopt commit stays on the 1.9.7 rules until it merges the default
  branch (no watchman line says so yet).

**Adopting 1.9.8, after the adopt commit:** merge the default branch into every open epic branch and story worktree
before its next check, as a 1.9.7 copy reads the new lines as broken: review-store `ruling`; check-record
`release-run`; review kinds `release`, `design-attack` and `fix-review`; the token line's `models`; refusal keys
`checklist`, `edit-tool-only`, `wip-push` and `carried`; the pool's `fresh` and `rests`, event `stack-stale`; merge
event `no-map`; and the files `docs/releases/checks/`, `_evidence/approvals-carried.jsonl`. Then, on each machine,
run `node .saen/watchman.mjs install` and `node .saen/hooks.mjs add` again.

## The second-machine keys

Kit 1.9.8, for a second machine (`docs/workflow/two-machines.md`). `rules198` does not apply to them: each acts where
its key or file is set.

| Key | Value | When missing |
|---|---|---|
| `commands.stackFresh` | the repo's own command, `{stack}` replaced: exit 0 fresh, 1 stale, else unknown; 60 s limit. Read from the default refs and from HEAD of the worktree that takes the stack; HEAD's text differing from the default refs': refused; HEAD with no text runs the default refs' | every stack is fresh |
| `.saen/skips-by-platform.json` | a file, not a key: `{ "v": 1, "darwin": [...], "linux": [...], "win32": [...], "known": { ... } }`; a skip is `{ "check", "test", "reason" }`, a known failure `{ "check", "line", "reason" }`; default refs only | no platform skips |
| `checks.worktreeReady` | `true` or `false`; default refs only | `false` |
| `tools.python` | a path starting with `/`, or one command word; default refs only | `python3` on PATH |

## Earlier 1.9.x keys

Moved here unchanged from `settings.md`, whose rows now point to this page. These are read as their own rows say, not
by the rules above.

| Key | What it holds |
|---|---|
| `broker.stacks.names` | optional (kit 1.9.2): 1 to 64 names of the repo's own stacks: one prefix and its numbers from 1 in order (a letter, then up to 31 letters, digits, `_` or `-`; not more than a whole `max`). They join the pool as stacks 1 to n: `{stack}` in the stack commands is the name (and `SAEN_STACK_NAME`), `SAEN_STACK_ID` the number; each pool stack keeps the name it was started with, and one is handed only to a run whose settings give it that name; a named stack starts only while memory allows, its start not measured (it may be up already); past the names the pool starts more (`t9`, ...) while memory allows, each sized by the drop in free memory its start caused: not set when missing |
| `broker.stacks.oldLeases` | optional (kit 1.9.2): the path of the repo's own lease file of each named stack, with `{stack}` for the name, starting with `/` or `~/`, up to 400 characters, no `..` part (e.g. `~/.cache/stacks/{stack}/lease`). While one of a listed name is there and names a running process (JSON `pid`, or a bare pid), or cannot be read for any reason but that it is missing, a run that needs a stack is refused and the sweep starts and stops no stack: the broker never takes over stacks another allocator still hands out. While a run holds a named stack, the broker writes that file itself (owner `saen-broker`) and removes it when the run gives the stack back: not set when missing |
| `broker.lend` | optional: `"on"` or `"off"`; `"on"` when missing: a waiting run may start on room that a running lease booked but does not use; lent CPUs are taken back when the lender's use rises; no process is stopped (`docs/reference.md`, "Lent room"). `"off"` keeps the booking rule of kit 1.9.0. Set it only once every worktree has kit 1.9.1: an older kit calls the key unknown |
