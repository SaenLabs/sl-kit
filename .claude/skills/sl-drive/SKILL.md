---
name: sl-drive
description: "Start, watch or stop the epic driver: after \"Ready to implement\" a script takes the epic to the PR with no one at the keyboard (docs/workflow/drive.md)."
allowed-tools: [Bash, Read]
---

The driver is a script, not this session. This skill starts it, reads its state and stops it; it never builds, merges
or reviews itself. The contract is `docs/workflow/drive.md`; read it once before the first start in a repo.

## When

- Right after the owner answers "Ready to implement" and the record is written (`/sl-epic-new` ends here).
- When the owner asks how the epic is going, or to stop it.
- Never from a session the driver started: `start` refuses there, and so does every session's deny list.

## Start

Run it from the repo, in the session where the owner gave the answers, so the approvals check can read them:

```bash
node .saen/approvals.mjs check <folder> && node .saen/drive.mjs start --epic <folder>
```

- Exit 0: the user unit runs. Tell the owner in one line: the epic is driving itself, and the commands below.
- Exit 1: say the refusal line as it is (not approved, a driver runs already, an allow rule of the account or the repo
  that widens every session, no `claude` on PATH, a worktree that git would not add). Never work around it: no
  override, no editing of the state folder or of any settings; a broad allow rule is the owner's to narrow.
- On macOS the keeper runs in the terminal that started it: ask the owner to run the same command in a terminal of
  their own, and leave it open.
- Options the owner may ask for: `--max-usd <n>`, `--max-hours <n>` (defaults $300 and 24 h), `--no-push` (end at "PR
  ready", before the push).

## Watch

```bash
node .saen/drive.mjs status --epic <folder>
node .saen/drive.mjs next --epic <folder>
```

`status` prints the open escalations first, then the end or the keeper, cost and tokens, the running steps and the
idle figure. Report those lines; do not open a step's output or a session log to explain them. A question the driver
could not settle is an entry of `docs/epics/<folder>/ESCALATIONS.md`: show it to the owner with its options, and write
the owner's answer with `node .saen/escalate.mjs answer --epic <folder> --id E<n> --owner "<their words>"`.

## The order at the end

When every batch is green the driver runs: the units and the fail-before run; the security review (where sign-in, data
or money changed) and the final review; their fixes, built once; the units; the batch check (the driver's `touched`
phase; no full run on an epic); the walk; the release entries (`register`); the PR. `register` only checks them: the
lead adds them before it, in the epic's integration worktree (never a builder; refused in a story worktree):
`node .saen/release-checks.mjs add --epic <folder> --what "<text>" --verify <kind:value>[,..] [--paths <pattern>[,..]]
--evidence <kind>`, or `add --epic <folder> --none "<reason>"`, then commits `docs/releases/checks/next/<folder>.md`. An epic under the 1.9.7 rules has
one full check there instead. The keeper writes each review's record (`node .saen/review-record.mjs start`, `done`,
`fixed`); a full check with no done final review on the same code is refused. A red check gets its own fix round and is
never reviewed again.
`node .saen/review-record.mjs status` shows the records.

## Stop or resume

```bash
node .saen/drive.mjs stop --epic <folder>
node .saen/drive.mjs start --epic <folder>
```

`stop` ends the running steps and their leases and writes the end. `start` again resumes from the steps already done.

## The end

The driver ends with one of: `PR open`; `PR ready (not pushed: --no-push)`; `PR ready: walk pending` (an epic with
screens: the owner runs the walk, then the gates, the push and the PR); `report ready: ...` (the owner's PR gates
refused: the release report's rows wait for the owner's answers); `stopped: <why>` (a cap: two failed tries of a step, a batch red after
three fix rounds, the budget or the hours), with one escalation that says how to resume. Tell the owner which, in one
line, with the PR link or the escalation.
