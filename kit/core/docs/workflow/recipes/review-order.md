# Recipe: the review order, file times and the machine file (kit 1.9.7)

The rules are in `docs/workflow/finish-and-release.md`, "Final gate", and `docs/WORKFLOW.md` § 3. This page holds the
commands. Nothing here needs a setting.

## The order

Units and the fail-before run; the final review (and the security review where sign-in, data or money changed); their
fixes built once and recorded with `fixed`; the batch check on the final commit and the release entries; the walk; the
PR. The full run is the release's; an epic under the 1.9.7 rules runs one full check in place of the batch check and
release entries. A late fix runs only the checks it touches. No review repeats, and a fix after that last check is not
reviewed again.

## The review records

Each review is recorded by `node .saen/review-record.mjs`. The driver's keeper writes the records; a lead who runs the
steps by hand writes them.

```bash
node .saen/review-record.mjs start --epic <folder> --commit <sha> --kind final|security
node .saen/review-record.mjs done --id <id> --findings <ids|none>
node .saen/review-record.mjs fixed --id <id> --commit <sha>
node .saen/review-record.mjs status [--epic <folder>]
```

- `start` prints the review id as its last line. `done` takes the finding ids (`H1,M2`) or `none`.
- A start with no `done` in 3 hours is stale: it counts as ended, `status` says so, and `done` refuses it.
- Where the guard layer is on, `done` needs the review agent's run in the token log. Where it is off, `done` says
  `self-attested`.
- `fixed` binds the range from the review's commit to `<sha>` to that review.

## The rule that refuses a full check with no review

`review-gate.mjs` refuses these on an epic's integration branch when no final review is done on the same code: the
full check, the local gate's `verify`, the pre-push hook's run, `broker.mjs run` of the `commands.verifyPr` text, and
the nightly run. Same code means the commits since the review differ only in its recorded fix ranges, added or
changed test files (never deleted or renamed) and documents (`*.md`, `docs/`).

The logged escape is `node .saen/full-check.mjs start --no-review "<reason>"`, a reason of 10 to 300 characters. The
reason goes in the review store against the run's id (`node .saen/review-record.mjs status`) and in the release
report's full runs section, and the watchman lists it. A green full check saves the
pass record, so the push that follows runs nothing more.

## Times from full runs

A runner that keeps its own plan can read and write the times the kit keeps:

- The command gets `SAEN_TIMES_FILE`. The runner writes one JSON line per file: `file`, `seconds`, `result`, `shard`,
  `plannedSeconds` and, where it has it, `cpuSeconds`.
- After the run, each file that ran to its end is saved, per repo and per machine (CPU model and count), with the
  run's time scale. A loaded run saves its times with the load noted, and a planner counts it. A cut or killed file
  saves nothing. The check map keeps its rule: nothing from a loaded or cut run.
- `node .saen/file-times.mjs plan --shards <n> [--files <list>]` prints each file's time and a balanced split.
  `export` and `import <file>` move a repo's times to a new machine. They count as from another machine until three runs
  on the new one exist, and the plan says so.
- The end report names each shard's planned and real time and the files far over their plan. It says "plan stale"
  when the shards differ by more than a fifth of the longest, and "split this" for a file over the limit: half the
  planned shard length or 10 minutes, whichever is lower (`fullCheck.splitMinutes` changes it). The batch check and
  the PR check warn while such a file exists.
- A split keeps every line: each line of the old file's tests is found in the parts.
- When the grant could not feed the shards, the end report says so, with the starved share from the run's CPU
  pressure, and the next run's command gets `SAEN_SHARDS_SUGGESTED`. Where caps are off, it says "not measured".

## A free port

`node .saen/broker.mjs port [--count <n>]` prints a port, or `<n>` ports, outside `broker.ports` and the system's
dynamic range, not protected and not in use. A claim file holds each for 60 seconds, so two calls get two ports. It
works inside and outside a lease.

## The machine file

A box that hosts a live service beside development keeps the live service's share and items safe in a machine
file: `/etc/saen-kit/machine.json` (owned by root) first, else `~/.config/saen-kit/machine.json`, which `status` calls
"not protected from agents". No environment variable moves it.

- A prod reserve (CPU and memory) comes off every booking before a run gets its share, under caps.
- Protected processes, containers and ports are never stopped, moved or handed out by a kit action.
- Once a machine file has been seen, a missing or bad one refuses every lease, with the reason, until the owner
  clears it. Where it was never seen, `status` says "no prod reserve". With caps off, it says the reserve is not
  enforced.
