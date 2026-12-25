---
name: sl-fast-checks
description: Make a slow check chain fast without weakening it. Use it when the full chain (`commands.verifyPr`) takes over about 20 to 30 minutes, when planning how checks run in an epic (per story, per batch, at the PR, at a release), or when setting up test running in a new repo. Covers shards sized to the machine, change-based selection, waits, seeded state, and the proof that nothing was weakened. Also covers a red full run: the re-run, the register of known failures, and a fair turn for a shared test database.
---

# Fast checks, nothing weakened

A check chain that takes hours is skipped, run late or run once too often. Make it fast by using the whole machine,
running only what a change touches, and removing waste inside the checks. Never make it fast by dropping or loosening
a check.

This skill is for browser and end-to-end checks first, but the same steps fit any slow chain. The settings it names
are the kit's: `commands.verifyPr` is the full chain, `commands.verifyChanged` is the checks a change touches, and
`localGate.warnMinutes` makes the local gate warn when the full chain runs too long. That warning is the sign to use
this skill.

Measure before changing anything. Time the whole chain, then time each check file. Work on the slowest files first, and
write the numbers down so the next run can be compared.

## 1. When each level runs (the biggest saving; it costs nothing)

- **Builder (per story):** writes and commits its tests and runs its own new or changed test and check files once:
  never the whole suite, and never zero runs. It also runs a seconds-long compile check of the files it changed
  (`node --check`, `tsc --noEmit`), and records its build start and end times in the story evidence. Check lines
  nobody ran fail later, and batch checks that re-run them grow long: that is why each builder runs its own.
- **Each step leaves a record** (kit 1.8.2). The builder's one run is `broker.mjs run --record own-tests --story <id>`,
  the batch's light check `--record light-check --epic <folder>`, the fail-before run `--record fail-before --epic
  <folder>`, and a re-run of a cut file `--record cut-rerun --epic <folder>`; the
  rule-unit and merge-reader checks (kit 1.9.0) are `--record rule-units --epic <folder>` and 
  `--record merge-readers --epic <folder>`. A script refuses READY, the next batch
  and the PR without them (`checks.ready`, `checks.batch`, `checks.pr`; `docs/workflow/build.md`, steps 4 and 5). A
  record shows that a command ran on a commit and how it ended, not that it tested anything: name every test file in
  the command.
- **A shared risky file:** a fix or a story that changes a gate, a guard or another shared risky file (the command
  guard, the approvals scripts, the broker, `full-check.mjs`, the lock and sync scripts, the schema, a migration, the
  router, the store, the app shell) runs its own tests once, through the broker, before it is merged. Every other
  story runs its own new or changed test files once, and the compile check.
- **Batch merge:** one batch check, run once by the merger: all unit tests and the browser tests of the changed
  screens, side by side, about 10 minutes (`docs/workflow/build.md`, "Batch gate", has the rule). Never a full browser
  run at a batch. Prefer fewer, bigger batches (usually 2 or 3).
- **End of the epic:** the fail-before run, once: the test files the epic added or changed against the base commit, with
  only the tests checked out; a new test that passes there is fixed or replaced, never accepted. Then the final review
  (and the security review where sign-in, data or money changed), recorded with `node .saen/review-record.mjs start`,
  `done` and `fixed`; its fixes built once; then the batch check on the final commit and the release entries, not a
  full run (an epic under the 1.9.7 rules runs one full run on the final commit, from a clean build: the unit tests
  first, and the rule after a red run: `docs/workflow/finish-and-release.md`, "The PR's checks"). A full check with
  no done review on the same code is refused (`full-check.mjs start --no-review "<reason>"` is the logged escape).
  The walk follows. A late fix runs only the checks it touches; no review repeats.
- **A loaded machine cuts files, it does not pass them.** The full run's time limit grows with the load (the command
  gets `SAEN_TIME_SCALE`, `SAEN_DEADLINE` and, over 1.2, `SAEN_LOADED=1`). A file or group the limit cuts goes to
  `SAEN_CUT_FILE`; the run is then result `cut`, and each cut file is re-run with `--record cut-rerun` before the PR
  (`docs/workflow/finish-and-release.md`, "Final gate"). Times from a loaded run are saved with the load noted; a cut or
  killed file saves nothing. A check map saves nothing from a loaded or cut run, and writes its map for the files that
  did finish.
- **Fix pass:** the unit tests again, then the batch check on the final commit (under the 1.9.7 rules: `node
  .saen/rerun.mjs --since <full run>`, the failed checks and the ones the fix touches); no re-review, except "The one
  re-review" (finish-and-release.md). A new full run only as "The PR's checks" says. A red release run: fix, commit and
  `release-checks.mjs start` again (`docs/workflow/finish-and-release.md` § 4).
- **Release:** the full run, full browser walk, journeys and phone runs run once per release (`docs/WORKFLOW.md` § 4;
  under the 1.9.7 rules a later re-vendor or release re-runs only what changed since the full run). The live-session
  gate runs once per epic, only when a guard or a hook changed.
- **One pack and one vendor, at the end:** after the release run and its fixes (under the 1.9.7 rules: after the final
  full run and the fix pass). A later re-pack only after a fix to a
  packed file.
- **A timing failure is compared with the last release before it is called load:** the same command at the previous
  release tag, three runs, their median beside the failure. "Flaky" without that comparison is not accepted.
- **The final run's temp folder is on the real disk:** on a computer whose temp folder is tmpfs, `full-check.mjs`
  sets `TMPDIR` to `$XDG_CACHE_HOME/saen-kit/tmp/<run id>` (else `~/.cache/saen-kit/tmp/<run id>`) and removes it
  after the run; set `TMPDIR` to a folder on disk for a heavy run started by hand, such as
  `~/.cache/saen-kit/tmp/<name>`, never one inside `~/.saen-kit` (the kit's state folder; the run ledger refuses
  temp paths there).
- **Runs side by side.** A lock or a turn is only for a shared service a check writes to, such as one local test
  database. Checks that don't touch it run in parallel, each on its own port block (see 2). Each heavy run starts as
  `node .saen/broker.mjs run --class <class> --what <label> -- <command>`, which holds it in line until its minimum
  fits (see 2).

**Gate lanes (a repo change, not the kit's).** Inside its own `commands.verifyPr`, a repo may run one `verify-pr
--checks` per worktree, each on its own stacks; a re-run of one check is then one check per shard.

## 2. Use the machine: run the full chain in parallel shards

A shard is one slice of the chain that runs on its own, at the same time as the others.

- **The shard count follows the grant.** A test tool's browsers run on the CPU, not on a graphics card. Start the
  chain through the broker (see "Run it through the broker" below) and start with `SAEN_CPUS` ÷ 4 shards, then
  measure: add one shard, run the chain, and stop when the total time stops dropping. Memory is the other limit,
  because each shard has its own server and browser: divide `SAEN_MEM_GB` by what one shard needs.
- **A GPU does not help.** Chromium runs the pages and the test steps on the CPU. Only a page that draws with WebGL
  or plays heavy video uses a graphics card. Do not buy, rent or configure one to speed up the checks.
- **Each shard has its own** port block, server, data folder, screenshot folder and log. Nothing is shared between
  shards by accident.
- **Balance by recorded per-file times**, longest file first. Keep files that share state (one index file, one real
  database stack, an ordered walk) in the same shard.
- **A sharded run runs every file.** It does not stop at the first failure. It writes one combined summary that names
  each failure's log.
- **A check that fails only in parallel points at shared state.** Fix the isolation, never the assertion.

### A single-worker setting needs a written reason

Look for settings that make the whole chain run one test at a time: `workers: 1`, `fullyParallel: false`,
`--runInBand`, `-p 1`, or the same idea in another tool.

- Each one carries a written reason in a comment beside it: what is shared, and what it would take to remove it.
- "For debugging" is not a reason for the shared config. Debugging belongs in a local flag, such as `--workers=1`
  on the command line or an environment variable set on your own computer.
- A single-worker setting with no reason is the first thing to look at when the chain is slow. Find what is shared,
  isolate it, and remove the setting.

### Checks that write to one database

These can still run in parallel. Give each shard its own database or its own schema, seeded the same way.

- Size the number of databases to the memory the container engine really has and to the run's grant (`SAEN_MEM_GB`).
  Read the engine's from `docker info` (`CPUs` and `Total Memory`) on the computer that runs the chain.
- Where `commands.storyDbUp` and `commands.storyDbDown` are set, each story gets its own database:
  `node .saen/run-ledger.mjs db-up --story XX.N` creates it, `finish --story XX.N` drops it. `{story}` and `{port}` in
  both commands are replaced.
- Measure how many stacks fit. Never take the number from an old note. A limit found on a smaller machine, or in a
  smaller virtual machine, is not this machine's limit.
- A schema per shard costs less memory than a database stack per shard. Use it when the checks allow it.

### Run it through the broker

Start every heavy run (a test suite, a build, a browser run) as
`node .saen/broker.mjs run --class <class> --what <label> -- <command>`. The full check is started with
`node .saen/full-check.mjs start`, which takes its own lease.

- **The class** is `release`, `final`, `builder` or `nightly`, served in that order; `builder` when none is given.
  A release run is class `release`, the PR or final-gate run `final`, a builder's checks `builder`, a scheduled job
  `nightly`.
- **The minimum and the maximum** are the run's own: `--cpu <min>[-<max>]` and `--mem <min>[-<max>]G`. A run that can
  split into groups states a small minimum, so it starts sooner and a higher class can take back what it needs. With
  `--mem` the run also gets a memory limit, never below 1.25 times what it uses; without it, none (its memory is
  still counted).
- **Waiting is automatic.** The run prints `broker: <class> '<what>' waits <m> min: <reason> (queue <k>)` and starts by
  itself, printing `broker: <class> '<what>' starts with <n> CPUs, <m> GB`. Nobody polls the load, sleeps or asks again.
- **The reason** is one of `<n> CPUs / <m> GB short`, `memory pressure <p>%`, `<name> held by <class> '<what>'`,
  `stack: <k> of <k> busy; one more needs <g> GB, <f> GB free` or `behind <class> '<what>'`.
- **Size the workers from the grant**, never from a number written in a brief: `{cpus}` in the arguments is replaced
  by it (`pytest -n {cpus}`, `vitest --maxWorkers={cpus}`), and `SAEN_CPUS` and `SAEN_MEM_GB` are in the environment.
  A started process keeps its own worker count (`pytest -n 8` stays 8); a run shrinks by being split into groups, and
  `node .saen/parallel-suite.mjs` reads its grant before each group.
- **Give-back.** On Linux with user systemd, a lower class gives CPU and memory back while it runs when a higher class
  waits, never below its own minimum, and is never stopped: `broker: gave back <n> CPUs from <class> '<what>' for
  <class> '<what>'`. Give a container the run starts the label `saen.lease=$SAEN_LEASE`, so the broker changes its CPU
  share the same way (never its memory: that limit is the repo's own `--memory`), and a container started for a story
  the labels `saen.repo=<id>` (the name of the shared git folder, or of the folder that holds it when that is named
  `.git`) and `saen.story=<XX.N>`, so `finish --story XX.N` removes it.
- **Name a shared thing** (a shared test stack, a port range, one test database) with `--needs <name>[,<name>]`,
  instead of a lock folder or a sleep loop. One run holds a name at a time; the next in line, by class and then
  arrival, starts when it is free, and a run that does not name it never waits for it. A run that has to wait for it
  says which run holds the name. A name is `[a-z0-9-]{1,32}` and a run names at most 8.
- **Keep Docker still for the long browser runs.** Start the final-gate and release browser runs with `--quiet docker`.
  Several quiet runs overlap; a run marked `--changes docker` and the kit's own container steps wait until the last one
  ends.
- **Mark a command that starts or stops containers** with `--changes docker` (`docker compose up`, `docker rm`, a script
  that does either). While a quiet run lives it waits, naming the holder, and starts when the last quiet run ends, and a
  new quiet run waits while it runs. The story database hooks and the container cleanup already wait, and
  print `run-ledger: waiting for docker to be quiet`.
- **Before a browser failure is called new**, read the Docker events recorded for that run: `node .saen/broker.mjs
  status` lists them while the run lives, and `<stateDir>/quiet/<lease id>.jsonl` (`<stateDir>` is `~/.saen-kit`) keeps
  one line for each, `{time, type, action, name}`. The run prints `broker: docker changed during quiet run '<what>':
  <type> <action> <name>` as events arrive. A failure that one of them caused is labelled with it, not counted as new.
- **Off.** `SAEN_BROKER=off` runs the command directly and prints `broker: off (SAEN_BROKER=off), running directly`,
  then the names it does not hold (`; not held: --needs stack`). `node .saen/broker.mjs status` shows what runs, what
  waits and what is free.
- **A task runner with a strict environment** (turbo's, for one) must pass `SAEN_*` through, or the run inside it loses
  `SAEN_LEASE`.

## 3. Run only what a change touches (for batch merges and fixes)

- Keep a map: each check file, the app files it runs (browser JS and CSS coverage), and the content it reads. The full
  run writes it into `$SAEN_MAP_DIR` and the kit keeps it by commit, so it is fresh after every green full run and is
  never a committed file. With no map or an old one, the kit answers `FULL` itself.
- `commands.checksForChange` prints the checks mapped to the changed files, or `SHARED` when a shared file changed (app
  shell, router, store, theme tokens, server entry): a batch then runs those names plus `commands.keyChecks`. It
  prints `FULL` when it cannot tell. No answer is ever an empty list for a change to code.
- Prove the map. Plant a small mutation in about 10 app files; the selected checks must fail on each one.

## 4. Remove waste inside the checks

- Profile first. For each file, split the time into server start, browser start, setup, fixed sleeps, screenshots
  and real assertions.
- Replace fixed sleeps (`waitForTimeout`, `setTimeout`) with a wait on the condition they stand for: an element, a
  response, an event. It is faster and less flaky.
- Wait for a navigation with `toHaveURL`; a `page.url()` read once after a client-side navigation races it.
- **Replace a wait on a real clock** (a work shift, a timer, an expiry, a debounce, a scheduled job) with a controllable
  clock in the check, where the product allows it: the test tool's fake clock for time in the browser, or a clock
  the server reads only in test mode. Move time forward instead of waiting for it. The controllable clock never
  reaches production. Keep one check on the real clock where the real clock is what the check proves.
- Seed state directly (storage, fixtures) when a check replays a long flow only to reach its start. Keep the flow
  where the flow itself is what the check proves.
- Crawlers: use a pool of fresh contexts in parallel, instead of one page at a time, and show that the visited list is
  identical.
- Screenshots only where the evidence needs them. Otherwise take them on failure.

## 5. Proof that nothing was weakened

- No assertion is removed or loosened. The diff shows the assertion count and text unchanged, or each change is
  quoted old and new and shown failing on the old code first.
- A selector that selects nothing fails: a run that named no test, or fewer groups than it should have, exits non-zero,
  never 0.
- Each changed check file passes 3 times in a row. The sharded chain passes 3 times in a row. This is the speed story's
  own proof, run inside that story; for all other work the full chain runs once per release (1.9.7: once per epic).
- The full chain still runs once per release (1.9.7: once per epic): faster, never skipped.
- Keep per-file times from full runs, so slow files are visible: the command gets `SAEN_TIMES_FILE`, and the kit saves
  each file that ran to its end, per machine (`node .saen/file-times.mjs plan|export|import`). A loaded run's times
  count (the load is noted); a cut or killed file saves nothing. The check map's rule is unchanged: nothing from a
  loaded or cut run. A file over the limit (half the planned shard or 10 minutes, the lower; `fullCheck.splitMinutes`)
  gets the warning "split this" in the end report, the batch check and the PR check; "plan stale" says the shards
  differed by more than a fifth. A split keeps every line: each line of the old file's tests is found in the parts.

## When the full run is red

A red full run is not a reason to run the full chain again at once, and it is not a reason to wait. Handle it in this
order. The scripts named here are the kit's, in `.saen/`: `rerun.mjs`, `known-failures.mjs` and `turn.mjs`. The
re-run and the register are the coordinator's steps (`docs/WORKFLOW.md` § 3), not a builder's.

### Fix, then re-run what failed and what the fix touches

Fix the failures, commit, then run once:

```sh
node .saen/rerun.mjs --run <run folder> --since <commit the red run was on>
```

It reads the failed checks (`commands.failureList`) and the checks the fix touches (`commands.checksForChange`), joins
them without repeats, and runs them (`commands.runChecks`). It prints how many came from each source.

- Re-running only what failed misses what the fix broke. That is why the checks the fix touches run too.
- When `commands.checksForChange` prints `SHARED` or `FULL`, the fix touches something every screen uses or the repo
  cannot tell. The script runs nothing and exits 3: a new full run, as "The PR's checks" says.
- A re-run is never a pass of the whole chain: the full run is. A red full run starts a chain of re-runs only when its
  command wrote `complete` (below); without it the PR check asks for a new full run on the fixed commit.

### Write down a failure that is not fixed the same day

A failure that stays gets an entry in `.saen/known-failures.json`:

- the exact failure line, the same text `commands.failureList` prints, compared letter for letter;
- the ruling: `fix` (a story will fix it) or `accepted` (the owner accepts it);
- `by`: who ruled, for either ruling;
- the story that fixes it.

Only the owner or the coordinator adds an entry, and only the owner rules one `accepted`; a builder never adds one. The
code cannot check that `by` is the owner: the commit history of the register is the record.

The register's top level holds the current batch: `{ "batch": 3, "entries": [ ... ] }`. The coordinator raises
`batch` by one at every batch close, and it never restarts, also across epics. An entry recorded in a later batch than
the register's is an error.

The full run passes only when every failure in it is on the register. `commands.verifyPr` empties the run folder
(here `.runs/full`, with `.runs/` in `.gitignore`), runs the chain, keeps its exit code and ends with the check, in
place of the chain's own exit code:

```sh
rm -rf .runs/full && mkdir -p .runs/full && scripts/chain.sh; code=$?; node .saen/known-failures.mjs check --run .runs/full --chain-exit "$code"
```

The check prints `passed with K known failures: <ids>`, or one line for each failure that is not on the register and
for each entry that has run out. When the chain failed and `commands.failureList` names no failure, the check fails:
a step the list does not read, or a stale run folder, cannot turn a red chain green.

- A `fix` entry lasts to the end of the batch after the one it was recorded in. After that, or with no story, it fails
  the run again. An `accepted` entry stays.
- The local gate does not know which entries a run matched. Its line and the commit status say
  `register holds K known failures (<ids>)`: every entry in HEAD's register, which can be more than the check's
  `passed with` line names. It refuses a register that is on disk but not committed.
- `node .saen/known-failures.mjs show` lists the entries. `node .saen/known-failures.mjs release` exits 1 while any
  entry is not accepted, or has no story. It does not run by itself: add it to the repo's release checklist.
- A line that changes between runs (a time, a port, a random id) never matches. Make the check print a steady line.

### Never edit a script while a run of it is going

Bash reads a script as it runs, so an edit to the file can break the run in the middle, with an error that looks like a
test failure. Copy the script, edit the copy, and start the next run from the copy.

### A fair turn for a shared test database

Until each shard and builder has its own database or schema (see 2), those that share one take turns:

```sh
node .saen/turn.mjs run <name> -- <command>
```

First come first served. A gap (30 seconds unless `--gap` says otherwise) follows each hold, and a holder that asks
again joins the back of the queue, so no one waits for hours while another takes the database back to back. A holder
that dies loses its place, so the queue never stays blocked. `node .saen/turn.mjs status <name>` shows the holder and
the queue. Use one name for one database.

### The three repo commands

A repo sets them in `.saen/process.json`, next to `commands.verifyPr`, `unitAll` and `unitShared` (the variables each
gets: `docs/reference.md`, "The batch check and the full run"). All three are optional, and `rerun.mjs` names the one
it needs if it is missing. Each gets its value in an environment variable, never in the command text.

```json
"commands": {
  "failureList": "node scripts/failure-list.mjs",
  "checksForChange": "node scripts/checks-for-change.mjs",
  "runChecks": "node scripts/run-checks.mjs"
}
```

**`commands.failureList`** gets `SAEN_RUN_DIR`, the folder of the run. It prints one failure a line: the check, a tab,
the failure line, with a line for every failed step (lint, type-check, build and the rest), not only tests. It exits
non-zero when the run did not finish, never an empty list for a run that is incomplete. The run folder is emptied at
the start of each run, so a crashed run cannot leave the last run's summary behind, and it is ignored by git or sits
outside the work tree (otherwise the local gate's `verify` finds the tree not clean after the run). Example for a
chain whose steps each write a `summary.json` into the run folder at their end:

```js
// scripts/failure-list.mjs
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// every step of the chain, each writing <step>/summary.json: { finished, failures: [{ check, line }] }
const steps = ['lint', 'typecheck', 'build', 'test']
for (const step of steps) {
  const summary = JSON.parse(readFileSync(join(process.env.SAEN_RUN_DIR, step, 'summary.json'), 'utf8'))
  if (summary.finished !== true) {
    console.error(`${step} did not finish`)
    process.exit(2)
  }
  for (const f of summary.failures) console.log(`${f.check}\t${f.line}`)
}
```

A missing `summary.json` throws, so the command exits non-zero. It prints lines such as
`tests/cart.test.js<TAB>expected 3 items, got 2` and `typecheck<TAB>src/cart.ts(3,7): error TS2322`.

**`commands.checksForChange`** gets `SAEN_BASE`, the commit the change starts from, and `SAEN_MAP_DIR`, the newest map
a green full run saved. It gives one of three answers: the names of the checks the change touches, one a line; the line
`SHARED`, for a change to something every screen uses; or the line `FULL`, when it cannot tell (no map, a file the map
does not know). Example with a map from folders to checks that the full run wrote (the map in 3):

```js
// scripts/checks-for-change.mjs
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'

// checks-map.json, written by the full run: { "shared": ["package.json"], "checks": { "src/cart/": ["tests/cart.test.js"] } }
let map
try {
  map = JSON.parse(readFileSync(`${process.env.SAEN_MAP_DIR}/checks-map.json`, 'utf8'))
} catch {
  console.log('FULL')
  process.exit(0)
}
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).split('\n').filter(Boolean)
const changed = git('diff', '--name-only', '--no-renames', process.env.SAEN_BASE)
const isDocument = (f) => f.startsWith('docs/') || f.endsWith('.md')
const isTest = (f) => f.startsWith('tests/') && f.endsWith('.test.js')
const files = [...changed, ...git('ls-files', '--others', '--exclude-standard')].filter((f) => !isDocument(f))
const isShared = (f) => map.shared.some((p) => f.startsWith(p))
const folders = (f) => Object.keys(map.checks).filter((p) => f.startsWith(p))
const checksOf = (f) => (isTest(f) ? [f] : folders(f).flatMap((p) => map.checks[p]))

// a shared file and a test file are known without a folder in the map
if (files.some((f) => !isShared(f) && checksOf(f).length === 0)) {
  console.log('FULL')
} else {
  if (files.some(isShared)) console.log('SHARED')
  const names = new Set(files.flatMap(checksOf).filter((name) => existsSync(name))) // a deleted test is not run
  for (const name of [...names].sort()) console.log(name)
}
```

A file the map does not know prints `FULL`: the safe answer is every browser check. A change to documents only (or a
deleted test) prints nothing. Beside `SHARED` the names still count: a batch runs them with `commands.keyChecks`.

**`commands.runChecks`** gets `SAEN_FILES`, a file that holds the checks to run, one name a line, and `SAEN_CPUS`. The
one line `FULL` in it means every browser check. It runs them and exits with their result. Example with a test runner
that takes file names:

```js
// scripts/run-checks.mjs
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'

const names = readFileSync(process.env.SAEN_FILES, 'utf8').split('\n').filter(Boolean)
// every test file by name: not every version of a runner takes a folder
const every = () =>
  readdirSync('tests', { recursive: true }).filter((f) => f.endsWith('.test.js')).map((f) => `tests/${f}`)
const targets = names.length === 1 && names[0] === 'FULL' ? every() : names
const run = spawnSync(process.execPath, ['--test', '--', ...targets], { stdio: 'inherit' })
process.exit(run.status ?? 1)
```

Make the runner write the same `summary.json` into its own run folder, so the next `commands.failureList` can read it.
`--no-renames` lists both the old and the new path of a renamed file, and `--` keeps a name that starts with `-` from
being read as an option. Check that your runner takes names after `--`; where it does not, refuse a name that starts
with `-` instead.

**`commands.verifyPr`** is the full run. It gets `SAEN_SHARDS` (how many shards to run side by side), `SAEN_KEEP_GOING`
(`1`: go on after a red part, so one run finds every failure), `SAEN_RUN_DIR` (write each part's results there, for
`failureList`), `SAEN_MAP_DIR` (write the map of which check runs which app files there) and `SAEN_COMPLETE_FILE`. A
sketch of the end of such a command:

```sh
# every shard runs to its end; a red shard only sets the exit code
pids=""
for i in $(seq 1 "$SAEN_SHARDS"); do
  run_shard "$i" "$SAEN_RUN_DIR/shard-$i" & pids="$pids $!"
done
code=0
for pid in $pids; do wait "$pid" || code=1; done
write_map "$SAEN_MAP_DIR"                    # the repo's own map writer
echo complete > "$SAEN_COMPLETE_FILE"        # only here: every part and shard ran, red or green
exit "$code"
```

Write `complete` only when everything ran: a command that stops at the first red part must not.

## Targets that worked as a guide

A batch check under 10 minutes. The full sharded chain under 30 minutes on a 16-CPU machine. Use them
as a guide, not as a rule: measure your own chain, and write the result beside the setting that produced it.

## What this skill does not do

The kit cannot read every test tool's settings, so it cannot enforce any of this. The rule in `docs/WORKFLOW.md`
and this skill guide the work, and `localGate.warnMinutes` shows when the chain is too slow. The speed work itself is
a story of its own in each repo, planned and approved like any other story, before the local gate is turned on.
