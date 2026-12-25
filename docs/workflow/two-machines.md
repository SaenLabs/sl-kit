# Workflow: a second machine

Part of `docs/WORKFLOW.md`. What a second machine (a Mac beside a Linux box, for example) needs before it works on a
repo with the kit, and what the kit does there (kit 1.9.8). Each rule below is read from the default branch unless it
says otherwise.

## A new worktree

A new worktree runs `node .saen/worktree-setup.mjs run` first (add `--story <XX.N>` and `--port <n>` when
`commands.worktreeSetup` holds `{story}` or `{port}`). It runs the default branch's setup command and records that it
did.

- The first lines of a check name the tools it uses: `tools: node <version> (<path>), python <version> (<path>)`, or
  `python: not asked`.
- `checks.worktreeReady: true` refuses a check in a worktree not set up, or set up before its package files changed. Set
  it only after every linked worktree has run the setup once: every worktree with no record counts as never set up.
- `tools.python` (a path, or a command word) names the Python to use. With `checks.worktreeReady: true` and
  `tools.python` set, a Python outside what `.python-version` or `requires-python` asks stops the check; otherwise it is
  a note.

## Tests that cannot run on one platform

`.saen/skips-by-platform.json` lists the skips and the `known` failures of each platform (`darwin`, `linux`, `win32`): a
listed skip is allowed there, and a listed failure line passes as known. A branch cannot list its own.

A machine whose map store holds no map of the repo says `no map on this machine` at a story merge: the browser checks
are owed to the batch check, no failure is logged, and the batch report counts those merges. They are never reported as
passed.

On an epic built on a Mac, a Linux-only test runs nowhere before the release run; the release run on Linux is its first
run.

## A shared stack pool

With `commands.stackFresh` set, the broker asks it before it hands a stack out (exit 0 fresh, 1 stale, else unknown). A
stale stack is reset and asked again; one still not fresh is not handed out. A stack whose start failed is reported once
with its last lines and not started again for 30 minutes. A branch whose `commands.stackFresh` differs from the default
branch's gets no stack.

Take a stack for a hand test as `node .saen/broker.mjs run --needs stack --what 'hand test <name>' -- <command>`, so
its stack is reset when the lease ends. Keep a label free of parentheses: a 1.9.8 broker takes them, but a 1.9.7 broker
on the same machine does not count such a lease.

## The session notice and the watchman

A session opened where the kit is not loaded (no kit up its tree, in the home folder, inside or above a repo the
watchman lists, or in a worktree of one) gets one line saying so, once the owner has run `node .saen/hooks.mjs add` on
that machine; each machine runs it itself. `node .saen/watchman.mjs status` starts with `watchman: alive: ...` or
`watchman: NOT alive: <why>`.

The watchman's repos list and its `last-pass` file can be written by any process of the user, so the notice and the
alive line are information, not proof.

## Approvals made on the other machine

For an epic under the 1.9.8 rules, an owner approval whose session log is on another machine is carried:

1. On the machine that holds the owner's session log: `node .saen/approvals-carry.mjs write --epic <folder>`, then
   commit the carried file with the epic.
2. On the reading machine, the owner types in a terminal outside Claude `node .saen/approvals-carry.mjs accept --epic
   <folder>`, and answers `yes`. The accept lines go to `<state folder>/check-records/approvals-carried/`, which the
   command guard keeps from hand writes; it also refuses any Claude command that holds both `approvals-carry` and
   `accept`, so only the owner, outside Claude, accepts.

The carried `Ready to implement` record names the design attack of its plan (`attack`), so `write` refuses without a
done attack of that plan on the writing machine. The plan of a carried line is the plan at the Ready record's first
commit, so later lines in `BATCHES.md` do not void it (changes after Ready are the approved-spec rule's); the reading
machine takes the carried attack only for a Ready record that itself counted as carried.

Every check then prints that the approval was carried, the release report counts them and the watchman reports each.
Where the log is on the machine, the log rules apply. This is a guard against mistakes, not a security boundary.

## zsh

In zsh, quote `{file}` as `'{file}'` and quote a glob given as an argument, as `'--include=*.json'`.
