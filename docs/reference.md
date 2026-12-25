# sl-kit reference

The full description of `saenlabs-kit`: how to add the kit to a repo, what to do after the sync, the quality floor, the
layers, the guard, the switches and the release report. The [README](../README.md) is the short version.

A process kit for repos that are worked on with Claude Code, Anthropic's coding agent. It
gives a repo a written way of working: plan the work as an epic of small stories, build the stories in batches,
check each one against its "Done When" list, and review everything once before the pull request. The kit is plain
files: rules and templates in Markdown, small Node scripts that check them, and Claude Code skills that follow them.

## What it is

The npm package and the command are called `saenlabs-kit`. sl-kit gives a repo a written way of working with Claude
Code. The owner approves a brief and a plan. Agents then build small stories in parallel, each in its own git worktree.
Scripts check the work, one review runs at the end, and the owner merges. One command copies the kit into a repo, and a
lock file records the hash of each file, so a kit file edited by hand is caught.

### Who it is for

Anyone who lets Claude Code build in a repo they care about, from one owner running several agents at once to a small
team. It needs Node 22.12 or later and a git repo. A few scripts (the broker, the turn queue and the local gate) run
on Linux and macOS only.

### The problem

An AI agent that works fast and alone tends to go wrong in the same few ways:

- it merges its own work, or pushes to `main`;
- it skips a check (`--no-verify`), or changes a test or a check until it passes;
- it drifts from the plan the owner approved, and edits files outside its task;
- several agents on one computer start test suites and databases at once, and each run breaks the others.

### What you get

- A workflow: a brief and a plan the owner approves, stories small enough to prove, batches of builders that run
  side by side, one final review, one pull request.
- Scripts that check it, so the rules do not rest on the agent's good will, and hooks that refuse the commands an
  agent should not run.
- Skills for each step, such as `/sl-epic-new` to plan an epic and `/sl-pr-review` to review a pull request.

## What it stops

| An agent could | sl-kit | Turned on by |
|---|---|---|
| Merge a pull request, push to `main`, skip a git hook, or edit a file that judges its work | The agent lock refuses the command or the edit, and the agent stops and asks | the `guard` layer and one hook entry in your Claude settings |
| Rewrite a test until it passes | Frozen acceptance tests: each test file's hash is recorded, and the check fails when one changed, was deleted or gained a skip, or when the number of tests fell | `optIn.frozenTests` |
| Change the checks that judge its own pull request | Checks are loaded from `main`: `.saen/judge-check.mjs` runs a kit script from the base commit's copy and names each judge file a branch changed | `optIn.judgeFromMain` |
| Let a cancelled, skipped or missing check pass as green | Every expected check ran: the pull request fails unless each check in `ci.expectedChecks` ran on its head commit and passed | `optIn.checksRan` |
| Ship with no lint, type check, secret scan or dependency scan | The quality floor: each of the four needs a command, or an exception that the owner approves by merging it | always on (the kit check fails without it) |
| Change files outside its story | The scope check lists each changed path as `listed`, `companion` or `outside`, and fails on `outside` | `.saen/story-scope.mjs`, run at the READY check |
| Build before the owner has approved the plan | The approvals gate refuses a story worktree or branch, a builder's start and a code commit until each answer is recorded with words found in a real owner message of the session log | the `guard` layer, the `agent-start-guard.mjs` hook entry, and a start date (`approvals.since` or the kit lock's) |
| Start every test suite at once on one computer | The broker queues each heavy run by class (`release`, `final`, `builder`, `nightly`) and gives it a share of CPUs and memory | `.saen/broker.mjs run` |
| Take more than its share while another run waits | Live CPU limits: on Linux with user systemd, each run has its own limit, and a lower class gives CPU and memory back while a higher class waits; no run is stopped | the broker, unless `broker.caps` is `off` |
| Share one test database or port range with another run | Named resources: `--needs <name>` lets one run hold a name at a time | `.saen/broker.mjs run --needs` |
| Change Docker under a running browser test | The quiet window: runs marked `--quiet docker` keep containers still, runs marked `--changes docker` wait for them, and the Docker events are recorded | `.saen/broker.mjs run --quiet` |

The agent lock is a lock against mistakes, not a security boundary. Keep branch protection, CI and your own merge.

## The flow in detail

```mermaid
flowchart TD
    A["Idea"] --> B["Research<br/>agents read, the coordinator decides"]
    B --> C["Brief, stories and batch plan<br/>shown as one plan page"]
    C --> D{{"Owner approves the plan"}}
    D --> E{{"Owner approves the mockups<br/>only when a story has screens"}}
    E --> F{{"Owner says: ready to implement"}}
    F --> G["Parallel builders<br/>one worktree each"]
    G --> H["READY check<br/>evidence, scope, one key test"]
    H -->|"not ready"| G
    H --> I["Batch merge, then fast checks"]
    I -->|"next batch"| G
    I --> J["Final-commit checks<br/>the full chain when a shared file changed"]
    J --> K["Two-stage final review<br/>find, then disprove"]
    K --> L["One pull request"]
    L --> M{{"The owner merges"}}
    M --> N["Release"]
    classDef owner fill:#fff3cd,stroke:#8a6d00,color:#000
    class D,E,F,M owner
```

The yellow steps are the owner's. The full chain of checks also runs once at each release.
[How sl-kit works (interactive flow)](https://saenlabs.github.io/sl-kit/how-sl-kit-works.html) walks through every step,
the model used at each stage and the loops.

## Add it to a repo

You need Node 22.12 or later and a git repo.

1. Create `.saen/process.json` in your repo. It names the layers you want and the commands that check your code:

   ```json
   {
     "schemaVersion": 1,
     "layers": ["core", "checkpoint", "skills"],
     "integrationBranch": "feature/epic-{NN}-{slug}",
     "worktreeRoot": "../my-repo-wt",
     "commands": {
       "verifyCommit": "npm run lint && npm test",
       "verifyPr": "npm ci && npm run build && npm test",
       "lint": "npm run lint",
       "typecheck": "npm run typecheck",
       "secrets": "gitleaks git",
       "deps": "npm audit --audit-level=high"
     },
     "productRules": "CLAUDE.md"
   }
   ```

   `schemaVersion` is `1` and `layers` lists the layers you take (see [Layers](#layers)). These five keys are
   required too, and the kit's rules and skills read them instead of guessing:

   | Key | What it holds |
   |---|---|
   | `integrationBranch` | The name of the branch an epic's stories are merged into before its one pull request. `{NN}` becomes the epic's number and `{slug}` its short name, both taken from the epic's folder: the epic in `docs/epics/07-search-page/` gets `feature/epic-07-search-page`. |
   | `worktreeRoot` | The folder, relative to the repo, where each story gets its own git worktree while it is built. Keep it outside the repo, as in `../my-repo-wt`. |
   | `commands.verifyCommit` | The quick check a story's builder runs before each commit, such as lint and the unit tests. |
   | `commands.verifyPr` | The full check that must pass on the final commit before the pull request: install, build, every test. |
   | `productRules` | The path of your repo's own rules file, such as `CLAUDE.md`. Rules that belong to your repo go there, never into a kit file. |

   `docs/workflow/settings.md`, after the sync, lists the optional keys. From kit 1.5.0 the settings also need the four
   commands of the [quality floor](#the-quality-floor) (`lint`, `typecheck`, `secrets` and `deps` above), or an
   approved exception for each: until they do, `check` fails. Replace the example commands with your repo's own;
   `/sl-quality` names free tools for each.

2. See what the first sync would do:

   ```sh
   npx saenlabs-kit@latest sync --dry-run
   ```

   It prints every file it would add or replace and writes nothing. **The first sync replaces a file of yours that
   sits at a kit path**, such as your own `docs/WORKFLOW.md`, without asking: until the lock exists, the kit treats
   those paths as its own. Move or rename such a file first, or list it under `exclude` in `.saen/process.json`
   (`"exclude": [{ "path": "docs/WORKFLOW.md", "reason": "this repo keeps its own" }]`). A repo that keeps its own
   `docs/WORKFLOW.md` this way (an excluded kit file) still receives the five stage files in `docs/workflow/`
   (`settings.md`, `plan.md`, `build.md`, `finish-and-release.md` and `bug-path.md`), which its own file does not point
   to: read them by name, or add a line to your file that points to them.

3. Copy the kit in:

   ```sh
   npx saenlabs-kit@latest sync
   ```

   This writes the files of each layer you named and a lock file, `.saen/process-kit.lock.json`, with a hash of
   each file. From then on it refuses to overwrite a kit file you changed by hand, and names the file.

4. Run `npx saenlabs-kit@latest check`. It fails while a floor check has neither a command nor an exception, and
   each line it prints says where to fix it.

5. Where the repo takes the `guard` layer, run `node .saen/hooks.mjs check`, then `node .saen/hooks.mjs add` in a
   terminal of your own (never inside Claude Code). The guard layer stops nothing until its hook entries are in the
   Claude settings, and the sync never edits those settings: `add` shows the change, asks for a typed `yes`, keeps a
   copy of the old file under the kit's state folder, and adds only what is missing. The sync prints `hooks: <n>
   entries missing; run node .saen/hooks.mjs check` while any is.

6. Commit the new files.

To update the kit later, run `npx saenlabs-kit@latest sync --dry-run`, then `npx saenlabs-kit@latest sync`, and commit
the result. Other commands: `npx saenlabs-kit@latest check` fails when a kit file was edited in place or the lock does
not match, and `npx saenlabs-kit@latest status` prints the kit version, layers and changed files. A repo without the
command can run the same check with plain Node: `node .saen/process-kit-check.mjs`.

## After the sync

- Read `docs/WORKFLOW.md`. It is the way of working the rest of the kit follows: how an epic's plan, mockups and
  "Ready to implement?" are approved (at most three asks), how the stories are built in batches, what runs once
  before the pull request and what runs once per release. It is a short core that every session reads whole; the
  rules of each stage are in the files under `docs/workflow/`, which its first table says when to read.
- Start Claude Code in the repo. The `skills` layer adds these skills: `/sl-epic-new` plans a new epic and its
  stories, `/sl-epic-review` reviews a plan, a batch or a pull request, `/sl-verify-story` checks one story against
  its Done When list, `/sl-pr-review` reviews a pull request, `/sl-final-PR-check` reviews a whole epic before it is
  pushed, `/sl-fast-checks` shows how to make a slow check chain fast without weakening it, `/sl-quality` chooses and
  places the free lint, type-check, secret-scan and dependency-scan checks for the languages of the repo, and
  `/sl-next` suggests the next step. The model names in the kit's text (**Fable**, **Opus**, **Sonnet**) are tiers:
  the table in `docs/WORKFLOW.md`, "The model follows the risk", says which is which; use the closest model you have.
  The `checkpoint` layer adds `/sl-sync-it`, which saves the state of the work mid-session and writes the epic's
  `HANDOFF.md`, so a session that follows a clear or a compaction starts from it.
- Builders that share one local resource, such as a test database, can take turns: `node .saen/turn.mjs run <name> --
  <command>` waits for the turn in the order asked, with a gap between holds (30 seconds unless `--gap` says otherwise),
  and `node .saen/turn.mjs status <name>` shows the holder and the queue. Linux and macOS only.
- A builder or a fixer lists the tests its change affects with `node .saen/affected-tests.mjs --base <integration
  branch>`: every test of every file that imports, runs or copies a changed file, and a whole test group where it
  cannot tell. It follows relative imports, workspace packages by name, and `tsconfig.json` `paths` with `baseUrl`; a
  bundler's own aliases are not followed.
- Start every heavy run (a test suite, a build, a browser run) with `node .saen/broker.mjs run
  [--class release|final|builder|nightly] [--cpu <min>[-<max>]] [--mem <min>[-<max>]G] [--what <label>] -- <command>`.
  It gives the run a lease: a share of the computer's CPUs and memory between the minimum and the maximum the run states
  (`--cpu` and `--mem`; 1 to 4 CPUs and 1 to 4 GB when not given), and frees it when the run ends or dies.
  A run that cannot get its minimum waits in order of class (`release`, `final`, `builder`, `nightly`; `builder` when not
  given), then of arrival, and starts when enough is free: nobody polls. The run sees its grant as `SAEN_CPUS` and
  `SAEN_MEM_GB`, and `{cpus}` in its arguments is replaced by it (`pytest -n {cpus}`, `vitest --maxWorkers={cpus}`).
  The full check takes its own `final` lease: start it with `node .saen/full-check.mjs start`, never through
  `broker.mjs run`.
- The broker keeps `broker.reserveCpu` CPUs (4 when missing) and `broker.reserveMemGb` GB (8 when missing) for your own
  work, at most a quarter of the computer. On Linux with user systemd, each run starts in its own scope with a CPU limit, and with a memory limit only when
  it states `--mem` (never below 1.25 times what it uses), and a lower class gives CPU and memory back while it runs when
  a higher class waits, never below its minimum and never stopped; `broker.caps` set to `off` turns the limits off, and
  without user systemd (macOS, containers) the broker queues and sizes only. A container labelled
  `saen.lease=$SAEN_LEASE` follows the run's CPU share; its memory limit stays the repo's own. `node .saen/broker.mjs
  status` shows what runs, what waits and what is free, and `SAEN_BROKER=off` runs the command directly. Linux and macOS
  only.
- `node .saen/parallel-suite.mjs` runs the repo's test groups (`commands.testGroups` and `commands.testGroup`) side by
  side or one after another; the output, the exit code and the local gate's pass record are the same either way. Run
  under a broker lease, it reads its grant before each group and runs at most one group for each 4 CPUs of it (never
  fewer than one), so a run shrinks or grows between groups; run without a lease, each group takes its own `builder`
  lease. With `SAEN_BROKER=off` it runs them side by side while the load per CPU is under `workers.maxLoad`, and
  `SAEN_SERIAL=1` always makes it serial. Put it in `commands.verifyPr` in place of the single test command.
- `workers.max` (1 to 8, 4 when missing) sets how many builders the coordinator runs at once, and `workers.maxLoad`
  (above 0 and at most 1, 0.5 when missing) is the load per CPU above which the broker grants less to new runs (a
  running grant is not lowered).
  `node .saen/workers.mjs may-start --running <n>` asks the broker and says yes only while one more builder's minimum
  fits now; it prints why when it does not. Holds still count: start a heavy run by hand with `node .saen/broker.mjs
  run`, so other sessions see it, and a full check, a held turn or `node .saen/workers.mjs hold --what <label> --
  <command>` takes its share off what the broker can grant.
- A repo that sets `commands.storyDbUp` and `commands.storyDbDown` gets a throwaway database for each story:
  `node .saen/run-ledger.mjs db-up --story XX.N` runs the first once, and `node .saen/run-ledger.mjs finish --story XX.N`
  runs the second and removes the containers labelled both `saen.repo=<id>` (the name of the shared git folder, or of the
  folder that holds it when that is named `.git`) and `saen.story=XX.N`. Both take `{story}` and `{port}`. The kit ships the hooks, not a database.
- Name a shared thing a run needs alone (a shared test stack, a port range, one test database) with `node
  .saen/broker.mjs run [--needs <name>[,<name>]] [--quiet <name>] [--changes <name>] -- <command>` instead of a lock
  folder or a sleep loop: one run holds a name at a time, the next in line, by class and then arrival, starts when it is
  free, and a run that does not name it never waits for it. A name is `[a-z0-9-]{1,32}` and a run names at most 8.
- Run the final-gate and release browser runs with `--quiet docker`: several quiet runs overlap, and a command marked
  `--changes docker` (any command that starts or stops containers) waits until the last one ends, as do the kit's own
  story database hooks and container cleanup; a new quiet run waits while a `--changes docker` run goes. `node
  .saen/broker.mjs status` shows who holds each name and the Docker events recorded during a quiet run, which the
  broker also keeps in `<stateDir>/quiet/<lease id>.jsonl` (`<stateDir>` is `~/.saen-kit`): read them before calling a
  browser failure new.
- A builder may change a companion file without stopping: a test fixture, a snapshot, a `size-budget.json` row, a lock
  file or a manifest entry for a new file (the patterns are in `docs/workflow/build.md`, worker rules), and each is
  reported. Add your own with `story.companions` in `.saen/process.json`, 1 to 64 path patterns. At READY the
  coordinator runs `node .saen/story-scope.mjs --story <story file> --base <integration branch>`: it prints
  `listed: <path>`, `companion: <path> (<why>)` or `outside: <path>` for each path the story's branch changed, and exits 1
  when one is outside the story's `## Files`.
- A push of a branch that fits `localGate.lightBranches` runs `commands.verifyCommit`, then `commands.lint`, then
  `commands.typecheck` (each when it is set, and not twice when two have the same text), so a lint or type error stops
  the push and does not wait for the full check.
- With the session guard on, the coordinator posts a one-line status (what runs, what is next) at least every 10 minutes
  while agents or runs go. The guard holds no stop for it (kit 1.9.2).
- Run `node .saen/process-kit-check.mjs` in CI and in a pre-push hook, so that an edited kit file is caught.
- On Linux the broker's free CPUs subtract the measured busy cores (`/proc/stat`), not the load average, which also
  counts waiting tasks (kit 1.9.5); macOS, or a failed read, keeps the load average.
- A browser a scoped run starts stays in its scope (kit 1.9.5): its command gets no `DBUS_SESSION_BUS_ADDRESS` when
  that is the default `$XDG_RUNTIME_DIR/bus` (a browser uses it to ask systemd for a scope of its own); another bus
  address is kept. Every 5 s the broker moves any of the command's processes that left the scope back into it: a
  backstop, not a guarantee, since a process that leaves between two passes or after the command ended is not moved.
- Busy cores of work outside the broker never starve the queue (kit 1.9.5): with a lease live, a head that waited
  `broker.starveMinutes` (2) gets its CPU minimum when the booking holds it, one at a time (`aged` event and mark).
- Kit files are checked by the kit lock, run as they are and never edited in your repo. If your repo limits file size,
  have that check skip the files `.saen/process-kit.lock.json` lists.
- Kit 1.8.0 adds scripts that do nothing until a repo sets them: `node .saen/watchman.mjs install` (the watchman's
  adoption step, once per computer, after `watchman.enabled` is set), `node .saen/stack-doctor.mjs`,
  `node .saen/review-tier.mjs --base <ref>`, `node .saen/story-ready.mjs`, `node .saen/size-check.mjs`,
  `node .saen/kit-feedback.mjs` and `node .saen/watch-agent.mjs`. Each setting is a row in `docs/workflow/settings.md`.
  `node .saen/watchman.mjs uninstall` stops the watchman's timer and removes its unit files and copies. `node
  .saen/watchman.mjs pass [--dry-run] [--quick]` runs one pass by hand: `--dry-run` prints what it would do and changes
  nothing, `--quick` skips the daily drift, the transcripts and the browsers, and the timer runs `pass --installed`.
  Where `watchman.enabled` is not `true` it prints `watchman: off in this repo (watchman.enabled)` and does nothing.
  Once the watchman is installed, a pass from a copy of another kit version (no `--installed` or `--dry-run`) prints
  one line naming both versions and writes nothing (kit 1.9.5). On macOS (kit 1.9.6) `install` writes and loads a
  launchd LaunchAgent, `~/Library/LaunchAgents/io.saenlabs.kit.watchman.plist`, that runs that pass at once and every
  `watchman.everyMin` minutes; run it from Terminal in the Mac's own desktop session (over ssh it fails and leaves no
  agent). StartInterval does not fire while the Mac sleeps, and its log, `watchman/launchd.log` in the state folder, is
  not rotated. A node launchd starts cannot read repos in Documents, Desktop or Downloads until node is granted access
  (System Settings > Privacy & Security > Files and Folders or Full Disk Access); keep the repos elsewhere otherwise.
  `status` says loaded, not loaded or disabled; `uninstall` stops it and removes the plist and the copies.
- Where the repo takes the `guard` layer, add the hook entries `node .saen/watchman.mjs hooks --print` prints: the
  command guard, the agent-start guard, the ask guard, the session guard, and the `SubagentStop` and `SessionEnd`
  entries that run `node .saen/agent-runs.mjs`. The repo's committed `.claude/settings.json` is the place for them;
  `node .saen/release-report.mjs check` also accepts `.claude/settings.local.json` or the user's
  `~/.claude/settings.json`.
- `node .saen/hooks.mjs check` lists the hook entries the Claude settings lack, the ask guard's in every mode, and the
  owner runs `node .saen/hooks.mjs add` in a terminal to add them. The agent lock's entries go in the user's
  `~/.claude/settings.json`; since 1.9.7 its watch and ConfigChange entries run the copy of
  `.saen/agent-lock-launch.mjs` that `add` writes to `<state folder>/guard/.saen/`, never a file of the repo, so a
  call that changes the guard code is judged by the code from before it. Run `add` again after adopting 1.9.7. The
  repo's committed `.claude/settings.json` is the place for them;
  `node .saen/release-report.mjs check` also accepts `.claude/settings.local.json` or the user's
  `~/.claude/settings.json`.
- Kit 1.8.1 adds three scripts to `core`: `node .saen/plan-page.mjs <epic folder> [--out <file>]` writes the plan page,
  `_evidence/plan.html` or the `.html` file `--out` names, from the brief, `BATCHES.md` and the stories (no tokens,
  light colours only, no script); `node .saen/approvals.mjs check <epic folder> [--transcript <file>]` prints whether
  the epic's approvals hold; and `node .saen/brief-warning.mjs` is a hook that warns once when a story file, other than
  a bug-fix story, is written into an epic folder with no `BRIEF.md`. `node .saen/story-ready.mjs` prints the approvals
  verdict too. The guard layer adds `.saen/agent-start-guard.mjs`. "The approvals gate" below says how to turn each one
  on.
- A command that `node .saen/broker.mjs run` starts runs in a process group of its own, which is not the terminal's
  foreground group, so a command that reads the terminal stops (SIGTTIN): run an interactive command outside the broker.
- Lines a script prints that a reader acts on. `node .saen/story-ready.mjs` prints
  `story-ready: final gate, not checked at READY: <the first 60 characters after the mark>`
  for an item marked `**Final gate:**`: it is no finding and is not counted in `ready (<n> items)`.
  `node .saen/story-scope.mjs` ends with `result: nothing outside (L listed, C companion)` or
  `result: K outside (L listed, C companion)`, and prints `story-scope: Sync lists N kit paths (kit A to B)` on
  stderr for an item that starts `Sync`. `node .saen/model-check.mjs --epic <folder>` exits 1 with
  `model-check: no token log for <folder>` when the epic has no token log.

Some kit text names an extra layer and a "Platform concerns touched" section in the story template, which asks for
an organization's own concern ids. An extra layer is one that `.saen/process.json` names and this package does not
ship: a distributor that runs many similar products adds it to its own copy of the kit. A repo without one answers
`none` in that section and skips every step, signal or review lens marked **extra layer** (the skills do this on their
own when every name in `layers` is one this package ships).
- The final class's CPUs follow the computer: a `final` or `release` run without `--cpu` takes `classRange` of
  `broker.classCpu` (`docs/workflow/settings.md`). With c CPUs, r is the smallest of `broker.reserveCpu`, max(1, c/4)
  and c-1, and room = c - r: min = max(1, room/2) and max = max(min, 3*room/4, min(4, room)), so 4 CPUs get 1-3, 8
  get 3-4, 16 get 6-9, 32 get 14-21 and 64 get 30-45. Kit 1.9.5 (`half-3/4` only): the least is min(4, that min; for
  a final with `commands.unitAll` set, the 1.9.2 least was `fullCheck.minShards x cpuPerShard`), so no least rises; the
  max is unchanged. While another run waits behind it, such a run is granted its least from the booked room, never
  lent room. The full check still waits for its own `minShards x cpuPerShard` minimum before it starts its shards; its
  own lease has no scope and is not raised later. `node .saen/full-check.mjs start` takes the same range and
  starts where `optIn.agentLimits` or `checks.pr` is on. Test ports are leased like CPUs: `--ports <n>` (1 to
  `broker.portBlock`, 64 when not set, and at most 64; or `--ports block` on `broker.mjs run`, a whole block) on
  `broker.mjs run` or `full-check.mjs start` takes the n lowest free ports of `broker.ports` (`"20000-20999"` when
  missing; set it only once every worktree has kit 1.8.4), and the run sees them as `SAEN_PORTS` (a comma list) and
  `SAEN_PORT` (the first). Move fixed test ports out of that range. A test port is a number the broker gives, not a
  hold: bind it on 127.0.0.1, fail on `EADDRINUSE`, and never fall back to another port.
- Lent room (kit 1.9.1, `broker.lend`, `on` when missing): a booking that is not used does not hold a waiting run back.
  Each lease's own process measures its CPU use every 5 seconds (its scope's `cpu.stat` `usage_usec`, else its process
  tree's CPU time). When the waiting run at the head of the queue does not fit the booked room, the broker counts each
  running lease at what it uses: its CPUs over the last window of at least 10 seconds times 1.25, never below its
  minimum and never above its grant (a lease with fewer than two samples 10 seconds apart counts its booking). Its
  memory (kit 1.9.3) holds back `max(0, min(grant - used, margin))`, the margin the larger of 1 GB and 15% of the
  grant; its minimum plays no part, so a fixed booking lends too. `used` is the highest memory reading of the last 60
  seconds; a lease younger than 60 seconds, or unreadable, holds back its whole grant, and one older with no samples
  (started by an older kit) is read live. That room is capped by the machine: never more CPUs than are idle by the
  one-minute load, never more memory than MemAvailable, less the reserve in both. A run that `broker.mjs run` starts
  may start on it, each part judged on its own: CPUs or memory whose minimum fits the booked room are judged by the
  booked figure alone, the rest by the lent room; while another run waits behind it, it is granted its minimum CPUs and
  memory. Its lease and its `status` line say `lent` (the free line reads `booked, <n> GB lent`), no lender's limits
  change, and the broker's own give-back does nothing for a run that fits the lent room. The lent memory cap: the
  memory grants of the live leases that borrowed memory (`lentMem`; a run whose memory fit the booked room borrowed
  only CPUs and does not count) together never pass `broker.reserveMemGb`. The cap holds grants, not use: borrowers can
  use up to `broker.reserveMemGb` together, so a repo that wants more headroom raises `broker.reserveMemGb`.
  Taking it back: when a lender's use rises so that the counted CPUs pass the room, the borrowers are lowered towards
  their minimum (CPUQuota, the newest borrower first) at the next measure, within 30 seconds, with the line
  `broker: took back <n> CPUs from <class> '<what>' (lent room short)` and a `take-back` event; no process is stopped.
  Memory is never taken back by a limit below use: while lent memory is short, no new run starts on it. With
  `broker.lend` set to `off`,
  or with no live caps (macOS, no user systemd, `broker.caps` `off`), the broker books as kit 1.9.0 did, and `status`
  says `lend: off (<why>)` once. Set the key only once every worktree has kit 1.9.1: an older kit calls it unknown.
  Lending counts a lease's CPUs at no less than its minimum: a `final` run booked with a minimum of 18 CPUs holds 18
  however little it uses, so a second 18-CPU run beside it on 28 usable CPUs still waits. Give such runs a low minimum
  (`--cpu 4-18`, or `broker.classCpu`) and the second one starts on lent room.
  The lent-memory fix is complete only when every worktree on the computer and the installed watchman timer run kit
  1.9.5 (it was built as 1.9.3, which was not released on its own).
- The full check's memory limit inside an outer lease (kit 1.9.3, `fullCheck.memoryMaxGb` not set): when the outer
  lease asked for memory (a memory minimum over 1 GB or maximum over 4 GB, or `--mem` given with live caps on), the
  limit is the larger of the kit 1.9.2 figure (half the memory) and `grant - max(1 GB, 10% of the grant)`, never above
  three quarters of the computer's memory and always at least 1 GB under any `memory.max` over the run. The default
  1 to 4 GB without live caps counts as not asked. `start` prints the limit and its source.
- Small runs pass a waiting builder (kit 1.9.2): when the head of the queue is a `builder` or `nightly` run that cannot
  start now (neither on the booked room nor on lent room), a run behind it whose own minimum fits starts at once, with
  its minimum only, never on lent room, and never when it would take a name (`--needs`, `--quiet`, `--changes`) the
  head needs. Behind a `final` or `release` head nothing starts, and once the head has waited 10 minutes no new run
  passes it (runs that passed before keep their room until they end).
- Stacks and shared services (kit 1.9.2): `broker.mjs run --needs stack --stacks <n>` takes n pool stacks at once or
  none, and the run reads them from `SAEN_STACK_IDS` and `SAEN_STACK_NAMES` (`SAEN_STACK_ID` and `SAEN_STACK_NAME` are
  the first). A name in `broker.shared` (a service that is one by design, such as a GPU model server) is never a lock:
  a run's `--needs` of it waits for nothing, and the broker counts its users (`status`, the `grant` and `end` events).
  A `--quiet docker` run does not start while a pool stack starts or stops.
- Stack-bound quiet holders (kit 1.9.5): a quiet docker holder whose stacks the pool granted (`--needs stack --stacks
  n`) is stack-bound by default (one that names its stacks itself says `--own-stacks`): a `--changes docker --stack <n>`
  run of another stack of the same repo's pool does not wait for it. A repo whose stacks share a network sets
  `broker.stacks.sharedNetwork` to `true`, and every docker change waits as before.
- `node .saen/broker.mjs cancel <id>` ends a waiting run for good: its `broker.mjs run` exits 4 with the one line
  `broker: <class> '<what>' was cancelled while it waited (broker.mjs cancel); it did not start`. Only the process that
  started the run, or one of that process's parents, may cancel it (checked by process id and start time), and never
  a session manager (a process whose parent is process 1, such as the user's systemd or a tmux server, which adopts
  orphans); from a shell, run `exec node .saen/broker.mjs cancel <id>` so that the shell's parent is the caller. Any
  other caller gets exit 1 with `broker: cancel refused: ...`; an id that is not waiting gets exit 1 with `broker: no
  waiting run <id>`. A shared parent passes: agents of one session whose session process starts `cancel` can cancel
  each other's waits, so the rule guards against mistakes; it is not a security boundary (the same user can end the
  process anyway). A cancelled full check (`full-check.mjs start`) is refused with that line; it never runs outside the
  broker. `release <id>` on a waiting run is not a cancel: the run writes its place again at its next look.
- A run held at its own memory limit (kit 1.9.2): with live caps, a run that stated `--mem` and whose memory use sits at
  its MemoryHigh (95 % of it or more) while the machine has free memory gets its MemoryHigh raised: to its `--mem`
  maximum when that is at least 0.1 GB higher and fits, else to 1.25 times its use, within the free memory (MemAvailable
  less `broker.reserveMemGb` and the unused part of each booking, less the minimum memory of the run waiting at the
  head of the queue), so never into the reserve and never into what the head needs. It is never raised past the run's
  `--mem` maximum or its MemoryMax. Only MemoryHigh changes, and the run's memory booking becomes the new value; nothing
  is lowered or stopped. The broker looks at each look of a waiting run, at each lease end and, with `broker.lend` on,
  at each 5-second measure of the run itself, says
  `broker: raised MemoryHigh of <class> '<what>' to <GB> GB (it used <GB> GB at its limit of <GB> GB; <GB> GB free)`
  and logs a `memory-raise` event (`memGb`: the new booking, `usedGb`). A file it cannot read changes nothing. The
  memory pressure hold (`broker.psi` `holdAvg10`) no longer holds the queue for one such run while the machine has
  memory free (MemAvailable above the reserve): the largest own `memory.pressure` (some avg10) of a scope at its limit
  is taken off the machine's figure, and only what is left is compared with `holdAvg10`. Once the raise lifts the run
  off its limit its pressure is no longer taken off, so the hold can come back for some tens of seconds, until the
  machine's 10-second average falls.
- Booked and used in the event log (`<stateDir>/leases/events.jsonl`): a `grant` has `booked` (`{ cpu, memGb }`, its
  grant) and `machine`; the first `wait` of a run has `asked` (its minimum) and `machine`; `machine` is the live
  leases' booking summed (`booked`), the CPUs they use as measured for lending (`usedCpu`, null when none is measured,
  and `unmeasured`, how many are not) and `idleCpu` (the CPUs less the one-minute load at that moment). An `end` has
  `booked`, `usedCpu` (CPUs on average over the run, from its scope's cgroup `cpu.stat`, else its process tree) and
  `usedPerMin` (CPUs in each minute; the last minute is partial), both left out when nothing could be read. A lease the
  full check or `parallel-suite.mjs` takes and releases itself gets the same `end` when it is released. A run that
  waits for a pool stack logs `stack-wait` when that wait starts and again, with `waitedS` and `waitedMin`, when it
  ends (with `stack` null when none was taken).

## The quality floor

The quality floor is the one rule with no switch: a repo that syncs kit 1.5.0 is checked against it by
`node .saen/process-kit-check.mjs` and `npx saenlabs-kit@latest check`. It asks for four checks, each a command in
`.saen/process.json`:

```json
{
  "commands": {
    "lint": "npm run lint",
    "typecheck": "npm run typecheck",
    "secrets": "gitleaks git",
    "deps": "npm audit --audit-level=high"
  }
}
```

The commands above are examples; `/sl-quality` names free tools for TypeScript and Python. A repo that cannot run one
of the four records an exception for it, under the key `lint`, `typecheck`, `secrets` or `deps`:

```json
{
  "qualityFloor": {
    "exceptions": {
      "typecheck": {
        "reason": "plain JavaScript, no type checker",
        "approvedBy": "the owner's name",
        "date": "2026-12-04",
        "reviewBy": "2027-06-04"
      }
    }
  }
}
```

`reason` says why the check cannot run, `approvedBy` names who approved it, `date` is the day the owner approved it
(today or earlier), and `reviewBy` is the date by which the exception is looked at again; a release report names each
one that is past it.

Only the owner approves an exception. It is read from the settings on disk, and the kit check prints "exception <key>
added on this branch: it counts once the owner merges" (or "changed") for each one a branch adds or changes, so the
owner sees it before the merge. It prints that line only when `origin/HEAD` or `origin/main` is known locally; with
neither (a remote not named `origin`, or a checkout of one ref only), it prints no line, so run `git fetch` first. The
owner's merge is the approval, and the agent lock stops agents merging. In CI, `node .saen/quality-floor.mjs check
--base <commit>` lists the same for the pull request (`/sl-quality` gives the step, which does not fail the job). That
list is information, not a gate: the owner reads it in the pull request and merges when the exception is right. The
check fails a floor check that has neither a command nor an exception, a command that does nothing (only `true`, `:`,
`exit` or `echo`), and a command with an exception for the same key. It proves that a command is set. It does not prove
that the command runs, or that it means anything: keep the four in the commands your CI and `commands.verifyPr` run. It
cannot tell who wrote `approvedBy`: the merged pull request is the record.

A baseline of known problems, such as ESLint's suppression file or a gitleaks report, only shrinks. List each one in
`qualityFloor.baselines` as `{ "file": "<path>", "kind": "eslint" }` (the kinds are `eslint`, `gitleaks`, `lines` and
`count`), and `node .saen/ratchet.mjs check --base <commit>` fails when a pull request makes one grow. Where
`judgeFromMain` is on, each baseline must also fit a `judgeFiles` pattern, or the ratchet fails. Put the secret
scanner's own allow lists (`.gitleaks.toml`, `.gitleaksignore`) in `judgeFiles` too: gitleaks reads them from the
folder it scans, so a branch that adds one could otherwise excuse its own secret.

## Layers

| Layer | What it adds |
|---|---|
| `core` | The workflow (`docs/WORKFLOW.md` and its stage files in `docs/workflow/`), the rules (`docs/process/`), templates for epics, briefs, stories, batches, retros, handoffs and release reports, and Node scripts in `.saen/` that read your settings, check the plan and check the quality floor |
| `checkpoint` | A Claude Code skill that saves the state of the work mid-session |
| `skills` | Claude Code skills to plan an epic, review a plan or a pull request, verify a story, and speed up a slow check chain |
| `guard` | Claude Code hook scripts: one that stops common mistakes, such as skipping git hooks or pushing to `main`, one that refuses an agent's merges and edits to the files that judge its work, one that keeps the epic's handoff fresh, and one that refuses a builder's start until the epic's approvals are recorded |

Take only the layers you want. A layer's files are kept identical in every repo that uses the kit; your own rules go
in the file named by `productRules`.

Most files in `.saen/` are scripts that these docs name. The rest are helper modules that the scripts import and that
no one runs by hand: `broker-caps`, `broker-idle`, `broker-log`, `broker-names`, `broker-psi`, `broker-stacks`,
`broker-status`, `broker-watch`, `watchman-install`, `watchman-rules`, `watchman-checks`, `approvals-transcript`,
`approvals-records` and `story-scope-split` in `core`, and `approvals-guard` and `approvals-git` in `guard`. Four more
scripts of `core` are run by name in the workflow files and skills: `node .saen/read-process.mjs <key>` prints one key
of `.saen/process.json` (exit 1 when it is missing); `node .saen/collision-check.mjs <epic folder>` checks that no
path is listed by two stories of one batch (`docs/workflow/plan.md`); `node .saen/model-check.mjs --epic <folder>`
checks each token line's model against the stage table; and `node .saen/require-lease.mjs [--needs <name>]` refuses a
run that holds no broker lease (both in `docs/workflow/build.md`).

## Using the guard

The `guard` layer is off until you add it. It is a mistake guard, not a security boundary: script files, variables,
other tools and encoded commands can get past it. Keep branch protection, git hooks, CI and reviews.

The layer holds four scripts, each a Claude Code hook that does nothing until its own settings entry is added:
`command-guard.mjs`, described here, `agent-lock.mjs` and `session-guard.mjs`, described after it, and
`agent-start-guard.mjs`, described under "The approvals gate". Take the `checkpoint` layer with it: the session guard
asks for `/sl-sync-it`, which that layer adds.

Use Claude Code 2.1.333 or later on every computer: that is the version the guard was tested on. Versions before
2.1.295 cannot fail closed (if the hook is missing, crashes or times out, the command runs), so don't turn the guard
on there.

To keep Claude Code's commit trailer, pull request line and session link off, add `"attribution": false` to
`~/.claude/settings.json`. Run `claude --version` first: `false` needs Claude Code 2.1.281 or later, and an older
version rejects it and skips the whole settings file that holds it, the agent lock's and the session guard's entries
with it. On an older version use the object form instead: `"attribution": { "commit": "", "pr": "", "sessionUrl":
false }` (Claude Code's settings reference, read 2026-12-04).

1. Add `guard` to `layers` in `.saen/process.json` and run `npx saenlabs-kit@latest sync --dry-run`. **If it says
   `replace .saen/command-guard.mjs` (or the same for `agent-lock.mjs`, `session-guard.mjs` or
   `agent-start-guard.mjs`), stop: your own file would be replaced.** Otherwise run the sync.
2. Add this entry to `hooks.PreToolUse` in `.claude/settings.json`, keeping what is there. The sync never edits that
   file:

   ```json
   { "matcher": "Bash|Monitor|Write|Edit|MultiEdit|NotebookEdit", "hooks": [{ "type": "command", "command": "node",
     "args": ["${CLAUDE_PROJECT_DIR}/.saen/command-guard.mjs"], "timeout": 10, "onFailure": "block" }] }
   ```

   Since kit 1.8.1 the matcher names the file tools too, so the approvals gate sees a write to the session logs; a
   repo that adopted the guard earlier with `"matcher": "Bash"` widens it to this list.

If any hook denies a command, it stays denied. The guard refuses `SKIP_*` settings, every force push, and any push
that doesn't name its remote and branch; if you decide one is needed, run it in your own terminal. To turn the guard
off, remove the settings entry first, then the layer; the sync never deletes the file, so delete it yourself. If the
settings entry is there but the script is missing, every Bash command is refused: fix it from your own terminal, and
never remove the hook to get unstuck.

What else the command guard refuses, each with one fixed line (one line when printed; wrapped here):

- a process stopped by name or pattern (`killall`, `skill`, `pkill` without `-P <pid>`, `kill` with a name): stop it by
  PID (`kill <pid>`), by port (`node .saen/stop-server.mjs <port>`, your own listener only)
  or by parent (`pkill -P <pid>`). An alert is not permission to stop a process: stop only what you started.
  Since kit 1.9.1 `stop-server.mjs` refuses, with one line and nothing signalled, a Claude program (named `claude`,
  or an executable under a `claude/versions/` folder), an ancestor of a live Claude program, a port in
  `standingServices` of this work tree or of any repo the watchman knows, and settings it cannot read; just before
  the signal it reads each listener again (pid, start time, port) and signals nothing when one changed.
  Since kit 1.9.8 the guard takes `kill $(lsof -tiTCP:<port> -sTCP:LISTEN)` alone, but that form checks only that the
  port is not one the machine file protects (`prod.protected.ports`): whose listener it is, and every check above, are
  `stop-server.mjs`'s alone, so use `stop-server.mjs` to stop a server. A protected port, or a machine file that cannot
  be read, is refused with a line of its own (the second line below);
- a checked program redefined as a function or an alias;
- text given to a shell that the guard cannot read;
- an inline program that names a hook, a gate, `git push` or `commit`, or a process-stopping action;
- a git verb that is not a literal word;
- anything else it cannot read with certainty;
- git with hooks off, other than in the exact forms of the kit's PR skills.

```
command-guard: stop processes by PID or port: node .saen/stop-server.mjs <port>, kill <pid> or pkill -P <pid>. A name or pattern
also matches other sessions. An alert is not permission to stop a process: stop only what you started.
command-guard: kill $(lsof -tiTCP:<port> -sTCP:LISTEN) checks only that the port is not one the machine file
(prod.protected.ports) protects, and this port is, or the machine file cannot be read. Its listener may not be yours:
node .saen/stop-server.mjs <port> makes the full checks (only your own listener, in your work tree).
command-guard: a program this guard checks must not be redefined as a function or an alias.
command-guard: the text given to a shell cannot be read. Run the command directly.
command-guard: an inline program must not name hook, gate, git push or commit, or process-stopping actions.
command-guard: the git verb must be a literal word.
command-guard: this command holds something the guard cannot read with certainty. Write it more simply, or split it.
command-guard: hooks-off git is allowed only in the exact forms of the kit's PR skills: run the skill's block as
written. Never retry without -c core.hooksPath=/dev/null while a PR is checked out: its hooks would run.
```

**A checked-out pull request runs its own hooks.** Hooks and settings come from the folder where the Claude Code
session started. After a pull request is checked out there, the next Bash call runs the pull request's copy of
`.saen/command-guard.mjs`, and Claude Code can load its `.claude/settings.json`, before any check asks you to confirm
anything. This is true of every hook kept in a repo, not only this one. Check out only pull requests whose author you
trust. To keep your own hooks in force, start the session in your usual checkout, make a second worktree
(`git worktree add --detach <folder> HEAD`), and run the pull request's commands with `cd <folder> &&`. Don't add that
folder with `/add-dir`: that loads its skills.

### The agent lock

`.saen/agent-lock.mjs` (the `guard` layer) is a Claude Code hook that refuses an agent's command or edit that would
get round the checks: a merge into the default branch (`gh pr merge` and the API calls that merge), a push to the
default branch, a push of a story branch (builders commit and never push), a hook skip (`--no-verify`, `-n`, `HUSKY=`,
`SKIP_*=`, a changed hooks path), a change to a ruleset or branch protection, and an edit to a judge file. A judge file
is one of the checks that judge the work: the paths `judgeFiles` in `.saen/process.json` lists, every file the kit's
lock lists, `.saen/process.json` and the lock themselves, and Claude's project settings. It may be edited only in a
story worktree whose approved story lists the path under `## Files`, so the owner's approval of the plan is the
permission. A refused call prints one fixed line, and the agent stops and asks.

Since kit 1.5.0 the lock also refuses:

- a push of `HEAD` after a branch switch or `git worktree add` in the same command (name the branch instead);
- `git init` or `git clone` into a folder that may hold judge files;
- a write to a remote-tracking ref or the default branch's ref (`update-ref`, `symbolic-ref`, a fetch or push to such
  a destination);
- a file write by `perl -i`, `dd of=`, `find -delete` or `find -exec` that may reach a judge file;
- a GitHub API write to refs, contents, statuses or check runs, and a pull request approval;
- any of these inside a shell function, `time`, `coproc`, `flock`, `watch`, `strace` or `script -c`, which it reads.

Since kit 1.6.0 it also refuses moving or deleting the default branch or an integration branch (a name that fits
`integrationBranch`): `update-ref` of an integration branch, `branch -f` of an integration branch (and `-C`, `-M`, `-d`,
`-D`, `-m`, and the delete prefixes `--d` and `--de`), `checkout -B`, `switch -C`, `worktree add -B`, `symbolic-ref` of
such a branch, a fetch into it (a glob fetch destination into branches too), `git pull` with a destination and
`git push .` into it. This holds for every session, the coordinator's too: a history rewrite of an integration branch
goes onto a new branch name, or you run it. Creating the branch, merging into it and pushing it to `origin` stay
allowed. `git switch`, `git branch` and `git worktree add` with a variable (`git switch "$B"`) are refused, because a
quoted variable can carry a force option (`B=-Cmain`); name the branch instead (`git branch --list` and
`git switch --detach` with a variable stay allowed). Not caught: `git rebase <upstream> <integration branch>` (it moves
that branch), a merge into the integration branch run in the main checkout (`git -C <main checkout> merge story/…`, also
from a story worktree; allowed by design: the lead merges stories there).

Two more refusals, each one fixed line that starts `agent-lock: ` (one line when printed; wrapped here). A command that
holds a word the lock cannot know where it decides, such as a variable, `$(...)`, a glob, `eval` or text piped to a
shell, is refused, so write literal words. While the repo's settings are in error, every edit in the repo is refused
until the owner fixes `.saen/process.json`:

```
agent-lock: this command holds a word the lock cannot know where it decides (a variable, $(…), a glob, eval, or text
piped to a shell). Write it with literal words.
agent-lock: the settings of this repo are in error, so every edit in it is refused: the owner fixes .saen/process.json.
```

**Interpreter text** (kit 1.9.0). A script text given to `node`, `python`, `ruby`, `perl`, `php` and the like (`-e`,
`-c`, stdin) that names a judge file and holds a word that writes is refused, names cut into string pieces included, and
a script text that cannot be read is refused; `node --check`, `node --test` and reads are allowed. It does not catch a
script file written first and run second, a name built at run time (from character codes, base64, a folder listing or
`process.env`), or a write word it does not list. Past it, the judge-file watch compares the judge files before and
after each call, puts a changed one back and refuses: it misses a change made and put back inside one call,
and one made between two calls is taken as the owner's and logged. So an owner edits a judge file only while no
agent is at work in that folder, or with the commit in the same command.

**The kit lock** (kit 1.9.0). In the integration worktree of an approved epic (the full approvals check), a change
to the lock or a lock-listed file is judged by its result, not by the command that made it: it is kept only when the
new lock lists the path, its bytes match the new hash and that hash matches the kit source committed at HEAD. With
no committed source it is refused. Under `.claude/`, only lock-listed kit skills and `agents/sl-*.md` follow this
rule; the settings files, `.saen/process.json` and anything the lock does not list stay refused. A forged kit source
committed there is trusted: the PR's reviews and the owner's merge cover that. In a story worktree a lock change is
refused with "sync the lock in the integration worktree".

Turn it on once, for every repo: add this one entry to `hooks.PreToolUse` in your user-level Claude settings,
`~/.claude/settings.json`, keeping what is there. It runs the lock only where the repo has `.saen/agent-lock.mjs`, and
does nothing elsewhere. The sync never edits that file, and the lock refuses an agent's edit of it once it is on:

```json
{ "matcher": "Bash|Monitor|Edit|Write|MultiEdit|NotebookEdit", "hooks": [{ "type": "command",
  "command": "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/agent-lock.mjs\" || exit 0; exec node \"$d/.saen/agent-lock.mjs\"",
  "timeout": 10, "onFailure": "block" }] }
```

`onFailure: "block"` needs Claude Code 2.1.295 or later: an older version ignores it and lets a call through when the
hook crashes. Whether a user-level hook receives `$CLAUDE_PROJECT_DIR` is untested; when it is unset or empty, the
entry takes the hook's working directory (since kit 1.6.0; before, the lock was then off with no word). A session
started in a subfolder of the repo, or outside it before a `cd` into it, still finds no lock, and neither does a
checkout of a branch from before the guard layer. Check that the lock refuses a `gh pr merge` in your repo before you
rely on it. It is a lock against mistakes, not a security boundary: a script file the agent wrote and runs, another
language, a shell alias or a tool that is not hooked get past it; so does a kit command that rewrites kit files, such
as `npx saenlabs-kit sync --force`. Branch protection and your own merge stay the boundary.

### The approvals gate

Kit 1.8.1. A lead could write an epic's stories and ask "Ready to implement?" without ever showing the plan or the
mockups. With the gate on, the guard layer refuses to build until the owner's answers are recorded in the epic's
README. The owner is asked at most three times: the plan (brief, stories and batch plan, as the plan page), the
mockups only when a story has screens, and "Ready to implement?" last (`docs/workflow/plan.md`, "Approvals").

**What it checks.** Under `## Approvals` in the epic's `README.md`: `Plan approved`, `UI approved` (or exactly
`not needed: no screens`) and `Ready to implement`. A record counts only when its quoted words are in a real message
of the owner in the session log the hook is given (`transcript_path`; a subagent's log reads as its main session's); a
record whose words are not found counts as missing, whatever the README says. `node .saen/approvals.mjs check <epic
folder> [--transcript <file>]` prints the same verdict: it reads each record's words in the log of the session the
record names (a record with no session, in the caller's session) and says which log it read; with no log it prints
`approvals: the owner's words were not checked (<why>)` and exits 1, never "approved". `story-ready.mjs` uses the same
lookup and exits 0 on "not checked" only where the default branch's lock lists the guard layer. The epic folder is
committed before the owner is asked. Whether a story has screens is read from its
`## Screens and flow`: `No UI` and no list item means none. A bug-fix epic (no `BRIEF.md`, one batch, every story a bug
fix) needs `Plan approved` only, and `UI approved` too when a story has screens. An epic the kit lock lists in
`approvalsExempt` is exempt.

**Mockups.** Each story with screens links its mockups from its `## Screens and flow`, never from `BRIEF.md` (an edit
of its scope lines voids the plan answer). `UI approved` counts only when every such story links a non-empty mockup file
under `_evidence/mockups/` that was committed before the owner's answer, else `approvals: UI approved: <story>'s mockup
<path> was added after the approval; show it on the plan page and ask a new question that names what changed`
(the ask guard refuses the same words twice). The plan page shows them. An epic whose
`UI approved` message is older than the first commit that put kit 1.8.4 on a default branch keeps the old rule; git's
commit times and the session log decide, with no lock field or list. Ask each approval in its own question until the
repo runs 1.8.4: two in one box were read as one owner message. After `Ready to implement`, a mockup rewritten in place,
or the same file moved from a path committed at the UI answer, needs no new yes: the PR report lists it under "Mockups
changed after approval" and `check-gate.mjs pr` refuses a report whose list differs from the PR head (`docs/workflow/
plan.md`, "Approvals").

**Which message fits.** The words are 3 to 500 characters, with case, spacing and curly quotes ignored (a record with
fewer or more is a `bad line`), and words under 12 characters must be the whole message: a record of `yes` fits only a
message that is just `yes`. The record's date must be the message's UTC day or the day before or after it. Beyond its
words and date, a message fits a record only when it, or the question it answers, holds the record's key (`plan`;
`screen`, `mockup` or `ui`; `ready to implement`); it does not start with a refusal
(`no`, `not`, `don't`, `wait`, `stop`, `change`, `hold`); it names no other epic (`epic <N>`); it is not older than the
epic folder's first commit; and no other epic's README quotes it (in a work tree, at the default branch or on an
integration branch). In order, each record's message comes after the one before it: later in the log in one session,
later in time across two, so with screens "Ready to implement?" is answered after the mockups. With a `BRIEF.md`, the
`Plan approved` line carries ` (brief <hex>)` after the words (`node .saen/approvals.mjs brief <epic folder>` prints
it), and a brief changed since refuses until the plan is approved again only when a line under `In scope` or `Out of
scope` changed or one of those headings is missing or doubled; other changes are listed in the PR report.
The record is written by the agent, so the
brief part guards against a forgotten re-approval, not against a forged one. A session log of any length is read, in
a stream.

**Outside the threat model.** The log cannot tell the owner's typing from typing the agent sends: a Claude Code session
the agent starts and types into (for example through a terminal multiplexer, in the owner's pane or its own) writes
lines Claude Code marks as typed, and so counts as the owner's. The guard refuses `tmux send-keys` and `screen -X
stuff` while an epic's gate is on, as a mistake guard only. Stories and batches added after the plan approval are the
lead's rulings and are not re-approved.

**When it is on.** When the kit lock holds `approvalsExempt`, which `sync` writes the first time a repo syncs 1.8.1 or
later and keeps after, or from `approvals.since` (`.saen/process.json`, a real date) when a repo sets it. A repo with
neither has the gate off. Both are read from the default branch's committed files, never the work tree. Every remote
default ref is read (`origin/HEAD`'s target, `origin/main` and `origin/master`; local `main` or `master` only when none
resolves), and the gate is on when any of them says so. With no default ref while the work tree's settings or lock hold
either, the settings are in error, not off. `approvalsExempt` lists the epic folders git tracked at that first sync (a
folder that holds a file in git's index; an untracked or empty folder is not listed): only they are exempt (on every
default ref that has a list), and no date exempts an epic. An exempt epic stays exempt for all its stories, a story
added to it later too: an epic in flight keeps the way of working it started under. A repo whose sync tool writes no
list (one that vendors the kit with its own tool) has no exempt epic: once `approvals.since` turns the gate on, every
epic is gated, the ones in flight too. Such a repo syncs once with `saenlabs-kit sync`, or writes `approvalsExempt` into
its kit lock, before it sets the date; `check` reports a name added to the list after the first commit that held it.
`approvals.storyBranch` is the branch pattern of a story (`story/{story}-*` when missing); a branch whose name holds a
story id with a `STORY-<id>-*` file is a story's too, under the rules of "Story ids and branch names" below
(`feat/login-12.1`, `12.1/impl`), except `fix/`, `hotfix/`, `review/` and `release/` branches and the other names that
paragraph lists.

**Gate points.** With the gate on and the epic not approved, `command-guard.mjs` refuses creating a story branch or
worktree (`git worktree add`, `git branch <name>`, `git switch -c`, `git checkout -b`). On a story branch, in a story
worktree and on the epic's integration branch it refuses `git commit` unless every changed path is under
`docs/epics/<folder>/`, and `merge`, `cherry-pick`, `revert`, `am`, `rebase` and `pull`, except a call with `--abort`
or `--quit`. So the lead's `git merge` of a story into the integration branch of an epic that is not approved is
refused too. `agent-start-guard.mjs` refuses an `Agent` or `Task` start of a builder (`subagent_type` `sl-builder`)
that names `STORY-<id>`, of any start whose prompt names a story branch or story worktree path, and of
`isolation: "worktree"` with `STORY-<id>`; a builder start that names no story is refused with
`agent-start-guard: a builder start must name its story (STORY-<id>)`. Research and story-drafting starts, review, fix
and release branches, and worktrees that are not a story's pass. A `Workflow` or `EnterWorktree` call is read the same
way: every string in its input counts as the prompt, `EnterWorktree` as `isolation: "worktree"`, and a workflow script
that names `sl-builder` as a builder start.

**The refusal.** One line for each record not satisfied, `approvals: <record>: <state>` (`missing`, `bad line`,
`twice`, `words not found in an owner message of session <id>` and the others `approvals.mjs` prints), then this last
line, with `<prefix>` `command-guard` or `agent-start-guard` (one line when printed; wrapped here):

```
<prefix>: epic <folder> is not approved for building. Show the owner <next>, then record the answer under
"## Approvals" in docs/epics/<folder>/README.md (docs/workflow/plan.md, "Approvals"). Override:
SAEN_GUARD_OVERRIDE=<reason>, logged.
```

`<next>` names the first record missing: the plan page, every new or changed screen in each state with the flow, or
the question "Ready to implement?". The command and the prompt are never printed.

**The override.** `SAEN_GUARD_OVERRIDE=<reason>`, 3 to 1000 characters with no control character (quotes allowed, logged
whole), as a leading assignment of the command or in the hook's environment (for an agent start, the environment only).
A value out of that range gets a line that says so. An override that cannot be logged is refused. A refusal that is not
owner-only reads it before any slow work (`guard-overrides.jsonl`, `checked: false`). An approvals refusal of an epic is
owner-only: it passes only after its check, when the reason quotes the owner's own words (6 words in a row, or a whole
shorter sentence of 3 or more, from an owner message of the session log newer than the refusal); an agent's own reason
never passes it, and its refusal ends with the owner-away words. Failed, internal and fixed refusal lines take no
override. A check that takes over 8 seconds uses the last approved verdict when nothing it reads has changed; else it
still reads the approvals from files, and what would refuse passes only on the owner's quote.

**No override passes these**, and the refusal says so (`No override passes this refusal: <rule>.`):

- a commit date set in the command;
- GIT_DIR= or another git variable set in the command;
- a write to a session log;
- a write to a ref file;
- keys sent to another terminal;
- text the guard cannot read;
- a ref write on a slow path.

Each is one of the ways to change what the check reads, or the guard cannot judge it. So are the command guard's fixed
refusals: `payload`, `internal` and `unreadable` (the call cannot be checked); `hooks`, `hooksOff` and `gates` (git
hooks and quality gates stay on); `main`, `force`, `push` and `verb` (a push to `main`, a force push, a push that does
not name its remote and branch, a git verb that is not literal); `kill` and `tmux` (stopping what other sessions run);
`redefine`, `shell` and `inline` (a way to hide a command from the guard); and `records` (the broker writes the check
records).

**Other fixed refusals.** With the gate on in the repo the hook runs in, a command that sets `GIT_COMMITTER_DATE` or
`GIT_AUTHOR_DATE` for `git` is refused, because an epic starts at its commit dates. A command that writes to Claude
Code's session logs (`~/.claude/projects`; through `Bash`, `Write`, `Edit`, `MultiEdit` or `NotebookEdit`, which the
command guard's matcher sends to it) is refused, so the words check cannot be faked by editing a log. Only a write whose
target is in that folder counts (a redirection, `tee`, `cp`, `mv`, `rm`, `mkdir`, `touch`, `ln`, `sed -i`, an inline
program that writes); a command that only names `.claude` or reads a log passes. So is a move of the default branch's
refs (`git remote set-head`, `symbolic-ref` or `update-ref` under `refs/remotes/`), keys sent to another terminal (`tmux
send-keys`, `screen -X stuff`), and a command over 64 KiB that the approvals check would read. So is a write to the
default branch or its remote-tracking ref (`main`, `master`, `origin/HEAD` and the branch it names, in any spelling: a
`+` prefix, `refs/heads/main`, `heads/main`, `origin/main`, `remotes/origin/main`, a `*` pattern, any letter case, `git
-C`): a `git fetch` or `git pull` refspec whose target is one of them (also through `--refmap` or `-c
remote.<name>.fetch`), a `git push` to `.` or a path, `git branch -f`, `-m`, `-M`, `-c` or `-C`, `git switch -C`, `git
checkout -B`, `git worktree add -B`, `update-ref` and `symbolic-ref`. A plain `git fetch`, `git pull` or `git fetch
origin main` passes. When the approvals check takes over 8 seconds the call or the start is refused; a good override
passes such a command only as **The override** above says. Each prints one fixed line and has no override line:

```
command-guard: GIT_COMMITTER_DATE and GIT_AUTHOR_DATE are not set for git while approvals are on: an epic starts at its commit dates.
command-guard: the session logs (~/.claude/projects) are not written or edited while approvals are on: the approvals check reads them.
command-guard: the default branch's refs (origin/HEAD, refs/remotes/origin/) are not moved while approvals are on: the approvals check reads its settings there.
command-guard: the default branch and its remote-tracking ref (main, master, origin/HEAD and its branch) are not written by a fetch or push refspec, branch -f/-m/-c, switch -C, checkout -B, update-ref or symbolic-ref while approvals are on: the approvals check reads its settings there. A plain git fetch or git pull is fine.
command-guard: keys are not sent to another terminal (tmux send-keys, screen -X stuff) while approvals are on: the approvals check reads the owner's typed words.
command-guard: a command over 64 KiB is not read for the approvals check while approvals are on: split it into smaller commands.
command-guard: the approvals check took over 8 s, so the call is refused.
agent-start-guard: the approvals check took over 8 s, so the start is refused.
```

**Turn it on.** Add `guard` to `layers`, sync, and add these entries to `hooks` in the repo's `.claude/settings.json`,
beside the command guard's, keeping what is there. The sync never edits that file. The second entry is the early
warning of `brief-warning.mjs` (`core` layer), which needs no guard:

```json
"PreToolUse": [{ "matcher": "Agent|Task|Workflow|EnterWorktree", "hooks": [{ "type": "command", "command": "node",
  "args": ["${CLAUDE_PROJECT_DIR}/.saen/agent-start-guard.mjs"], "timeout": 10, "onFailure": "block" }] }],
"PostToolUse": [{ "matcher": "Write|Edit|MultiEdit", "hooks": [{ "type": "command", "timeout": 10,
  "command": "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/brief-warning.mjs\" || exit 0; exec node \"$d/.saen/brief-warning.mjs\"" }] }]
```

`brief-warning.mjs` prints `brief-warning: docs/epics/<folder>/ has no BRIEF.md; start an epic with /sl-epic-new (the
brief, then the stories, then the plan approval)` once for each session and folder, and never refuses anything. It
prints nothing for a bug-fix story, the kind the bug lane counts (its title or `## Goal` says fix, bug or regression).

**Without the guard layer** a repo gets only that warning and the `story-ready` check, which prints the approvals
verdict and exits 1 when the epic is not approved. Nothing blocks a worktree, a builder or a commit. The transcript
format is Claude Code's own and not a documented contract; the gate was read against Claude Code 2.1.331 and 2.1.332.
It is a mistake guard, as the rest of this layer is, not a security boundary.

### The session guard

`.saen/session-guard.mjs` (the `guard` layer) keeps the epic's `HANDOFF.md` fresh, the file `/sl-sync-it` writes so
that a session after a `/clear` or a compaction starts from the facts and not from memory. Every fifth prompt it
prints a reminder when the handoff is older than 30 minutes, the session log is large or an epic has no handoff. It
holds a stop once, asking for `/sl-sync-it`, when the handoff is stale and files changed since it was written: once per
session per handoff state (its path and file time), so later stops in that state go through with one notice line, and a
new hold comes only when the handoff changes. It reads the handoff of one epic: the pointer (`Handoff:` in
`docs/epics/SESSION-ACTIVE.md`), else the epic the session's branch or worktree names, never a finished epic's
(`**Status**:` Done, Merged, Released, Complete or Closed) and never the newest of any epic; with no epic it does not
hold (`session-guard: no epic for this session, so no handoff is checked`). After a
clear or a compaction it prints the handoff's "Where we are", "Next steps" and "Open decisions". `node
.saen/session-guard.mjs status` prints `safe to clear`, or `compact instead:` with the reasons (a stale handoff, an
open entry in the run ledger, a full check or a turn still running).

Add these entries to `hooks` in `~/.claude/settings.json`, keeping what is there. They run the guard only where the
repo has `.saen/session-guard.mjs`:

```json
"UserPromptSubmit": [{ "hooks": [{ "type": "command", "timeout": 10,
  "command": "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/session-guard.mjs\" || exit 0; exec node \"$d/.saen/session-guard.mjs\"" }] }],
"Stop": [{ "hooks": [{ "type": "command", "timeout": 10,
  "command": "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/session-guard.mjs\" || exit 0; exec node \"$d/.saen/session-guard.mjs\"" }] }],
"SessionStart": [{ "matcher": "clear|compact", "hooks": [{ "type": "command", "timeout": 10,
  "command": "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/session-guard.mjs\" || exit 0; exec node \"$d/.saen/session-guard.mjs\"" }] }]
```

The guard never traps a session: anything it cannot read is a plain exit 0. It was tested with scripted hook input,
not yet in a live Claude Code session.

### Check records and the gates

Kit 1.8.2. The check order of `docs/WORKFLOW.md` was text: a builder could skip its own run, a batch could go unchecked,
and a PR could open with the fail-before run missing or a full run that cut files. Now each step leaves a record, and a
script refuses the next step without it. A record shows that a command ran on a commit and how it ended, not that it
tested anything, and an agent with your rights can write the file itself: name every test file in the command, and read
the diff. Records guard against mistakes, as the approvals gate does; branch protection and your own merge stay the
boundary.

| Record | Made by | Refused without it by | Setting |
|---|---|---|---|
| `own-tests` | `node .saen/broker.mjs run --record own-tests --story <id> -- <test command>` | `story-ready.mjs`, at READY | `checks.ready` |
| `live-call` | `node .saen/broker.mjs run --record live-call --story <id> -- <command>` | `story-ready.mjs`, for a story with `**Live service**: <name>` | `checks.ready` |
| `light-check` | `node .saen/broker.mjs run --record light-check --epic <folder> -- <check command>` | the command guard, at the next story branch or worktree; `check-gate.mjs batch` | `checks.batch` |
| `fail-before` | `node .saen/fail-before.mjs run --epic <folder> -- <command with {file}>`, which runs, through its probe (`node .saen/broker.mjs run --record fail-before --epic <folder> --what 'fail-before probed' -- ...`), each test file added or changed | the command guard, at `gh pr create`; `release-report.mjs check`; `check-gate.mjs pr` | `checks.pr` |
| `cut-rerun` | `node .saen/broker.mjs run --record cut-rerun --epic <folder> -- <command>` | the same three | `checks.pr` |
| `rule-units` | `node .saen/broker.mjs run --record rule-units --epic <folder> -- <command>` | kit 1.9.0 | |
| `merge-readers` | `node .saen/broker.mjs run --record merge-readers --epic <folder> -- <command>` (`merge-check.mjs readers` writes it) | `merge-check.mjs clear`, before the next merge | |

**The settings.** `checks.ready`, `checks.batch` and `checks.pr` are each `true` or `false`. Unset, each is `true` when
the top-level `layers` holds `guard` and `false` otherwise, and `node .saen/opt-in.mjs show` prints `checks: ready on,
batch on, pr on (default: guard layer)`. A repo without the `guard` layer that sets one to `true` gets the gate of its
script (`story-ready.mjs`, `check-gate.mjs`); the command guard is the `guard` layer's. Every reader (the command
guard, `story-ready.mjs`, `release-report.mjs check`, `check-gate.mjs`) reads them with `check-gate.mjs` from the
default branch's committed `.saen/process.json` (every remote default ref; local `main` or `master` when none
resolves), never HEAD or the work tree: a story branch cannot turn a check off. `checks.testFiles` (up to 50 path
patterns, none when missing) names files that count as test or check files beside the kit's rule: `*.test.<ext>`,
`*.spec.<ext>`, `test_*.py`, `*_test.py`. A bad value is settings in error, exit 3.

**The record store.** `broker.mjs run --record <kind>` runs its command as usual and, after it ends, adds one line to
`<state folder>/check-records/<repo id>.jsonl` (the kit's state folder; the folder 0700, the file 0600). The line holds
the kind, the story or the epic, the commit the command started on, `clean` (no change in the work tree at the start or
the end, and HEAD did not move, or moved forward only by commits of `docs/epics/` Markdown, JSONL or text files; the
line keeps the commit it started on), the exit code, the signal, the seconds, the lease, the `--what` label, a hash of
the arguments (never the arguments) and each argument that names a regular file in the repo (at most 2000), with the
hash of its bytes. `own-tests` and `live-call` need `--story <epic>.<n>`; the other kinds need `--epic <folder>`;
without it the command exits 2 before it runs. A record is written also with `SAEN_BROKER=off` and inside a lease. When
it cannot be written, one stderr line says `broker: check record not written (<why>)` and the command keeps its exit
code. At 16 MiB the file moves to `<repo id>.jsonl.1` (one kept), and a line over 1 MiB or of another shape is skipped
when read. `node .saen/check-records.mjs list [--kind K] [--story S] [--epic E]` prints one line a record, oldest first:
`<time> <kind> <story or epic> <commit 12> exit <n> files <n> <clean|dirty>`. A `full-run` line also has `result
<pass|cut|changed|incomplete|fail>` before its `skips`.

**Two stores** (kit 1.9.0). 1.8.x takes a record with any other key or kind as a broken chain, so the main store keeps
1.8.7's keys and kinds exactly. What 1.9.0 adds (the `log` and `summary` of a run, `rule-units`, `merge-readers`, a
`not-checked` result and an accept's `reason`) goes to a second file, `<repo id>.v19.jsonl`, with a chain of its own
that 1.8.x never reads; 1.9.0 gates read both.

**READY** (`checks.ready`). `node .saen/story-ready.mjs --story <story file> --base <ref>` also needs, for the story's
tip: an `own-tests` record of the story, exit 0 and clean, on that commit or on an ancestor with only
`docs/epics/<folder>/` changed since, holding each test file the story added or changed since the merge base; a
`live-call` record of exit 0 when the story's header has `**Live service**: <name>` (a story with `none` or no such line
asks for none); and, for each `DW-n` item, the requirement text of the copy at `--base` (the item's first line and its
indented lines up to the first `- →` line, without the box, whitespace made one space). Its lines: `story-ready: no
own-tests record covering <sha 12> (node .saen/broker.mjs run --record own-tests --story <id> -- <the test command>)`,
`story-ready: test file not in the own-tests run: <path>`, `story-ready: no live-call record: <name>`, `story-ready:
Done When changed: DW-n`, `... removed: DW-n`, `... added: DW-n`, `story-ready: Done When id twice: DW-n` and
`story-ready: check records cannot be read: <why>`. A story file that is missing at `--base`, or a `--base` that is no
commit, is one finding, never a pass.

**All units before READY** (`checks.ready`, unless the default branch commits `unitsBeforeReady: false`).
`story-ready.mjs`, and `builder-return.mjs check` for a `done` return (a fix too), need an `own-tests` or
`light-check` record of exactly `commands.unitAll`, and of `commands.unitShared` when set, as the settings at the
merge base have them: exit 0, clean, covering the tip, and not a run that counted zero tests. Run it from the top
folder as `bash -c '<command>'`; the finding prints the full `broker.mjs run --record` line. With neither command
set, or work cut from a kit without this rule, one line says the units were not checked. That is work whose merge base
has a `builder-return.mjs` without the rule, or none and a kit lock before 1.9.0, so work cut on 1.8.x is exempt.

**The batch** (`checks.batch`; the merge gate, kit 1.9.2). Builds overlap, merges wait: no story branch or worktree of
any batch is refused while a batch check runs or is red, or while an earlier batch is unmerged; the command guard no
longer runs a batch check. Before 1.9.2 it refused the next story branch until the batch's `light-check` record held,
with `checks: batch merge <sha 12> (<subject, 60 chars>) has no light-check record; run the batch's light check: node
.saen/broker.mjs run --record light-check --epic <folder> -- <command>`, then the last line `command-guard: epic
<folder> waits for its batch check`; no 1.9.2 guard prints these.
The gate is at the merge: `node .saen/merge-story.mjs` asks `check-gate.mjs` `mergeGate`. G is the newest commit of the
integration branch's first-parent history where the batch rule holds (a passing, clean `light-check` record of the
epic, or with `commands.unitAll` set the green batch records of `batch-check.mjs`: see "The batch check and the full
run"). A fix story (its file names, with `**Fixes batch check**:`, a red batch check after G) is never held. Any other
story waits, with `checks: story <id> may not merge yet: ...`, while a story of an earlier `**Batch**:` label has no
merge, or a code commit after G is not a merge of a fix story or of a story of its own batch with a green unit record.
A story cut before G merges the integration branch in first, in its worktree (`checks: story <id> does not hold the
green integration commit <sha 12>: merge <integration branch> into the story in its worktree ...`); its unit and
own-tests records are then made on the new tip. Every doubt refuses.

**The PR** (`checks.pr`). For the epic branch at head H the PR needs: for every test file added or changed since the
merge base, a `fail-before` record of the epic on that base whose only test file is that path, with its hash at H, exit
1 with the file named, written by fail-before.mjs's probe, and no signal (`node .saen/fail-before.mjs` runs each file
in a worktree of the base, a changed one in the epic's version; passing tests inside a failing file stay the reviewer's
job); and the repo's newest full run, on H or on an earlier
commit when only `docs/epics/<folder>/` and `docs/releases/` changed since, with result `passed`, or result `cut` and
every cut file cleared by a `cut-rerun` record. Otherwise the
lines are `checks: no test file added or changed since <sha 12>: a fail-before run needs one`, `checks: no
fail-before run of <path>: ...`, `checks: <path> passed on the base`, `checks: the fail-before run of <path> is not
proven (...)`, `checks: no full run covering <sha 12> (node
.saen/full-check.mjs start)`, `checks: the full run on <sha 12> is <result>` and `checks: cut file not cleared: <path>`;
`gh pr create` on the epic branch is refused with them, and `release-report.mjs check` prints them before its own lines.
`SAEN_GUARD_OVERRIDE=<reason>` passes the PR rule and is logged, as for the approvals gate; one that cannot be logged
is refused. The merge gate takes no override (kit 1.9.2).

**Fixes after a full run.** What a red full run needs, what a fix after a green one needs and when a new full run is
asked for is the PR rule: `docs/workflow/finish-and-release.md`, "The PR's checks". Its records: where the repo sets
`commands.failureList`, `commands.checksForChange` and `commands.runChecks` (the same text on every default ref), an
unbroken chain of passing, clean `node .saen/rerun.mjs --run <dir> --since <commit>` records up to the head counts in
place of a new full run; after a green run `rerun.mjs` needs `--allow-empty`. One line asks for a full run after a
re-run that said `FULL`, a failed or missing link, an empty re-run where code changed, a merge of two fix branches with
no re-run on it, a story built after the full run (`checks: story <id> was built after the full run on <sha>: run the
full check`), the three commands missing or different, or records that cannot be read. The chain starts from the full
run on the newest commit of the head's history, never the newest one written; a red full run on a commit that run does
not hold, or a full run with no epic code in it (on the default branch's history), asks for a full run. A doubt about
the re-run commands or records refuses only the chain: the batch rule then reads the batch or light-check records
alone. `optIn.localGate`'s push rule still counts only a full pass.

**Skipped tests.** `commands.skipList` (`docs/workflow/settings.md`) prints one `<check><TAB><test>` line per skipped
test of the run, reading the reports the run wrote to `SAEN_REPORT_DIR`, and exits non-zero when it cannot read the
run. A run of `own-tests`, `light-check`, `cut-rerun`, the full run or a re-run that skipped a test passes only when
`docs/epics/<folder>/skips-allowed.json` (`{ "v": 1, "allowed": [{ "check", "test", "reason" }] }`) names it; the lead
rules each entry. Else it fails with `skipped: <check> <test> is not in skips-allowed.json`. With no command the
run says `skipped tests: not checked (commands.skipList is not set)`. `check-records.mjs list` ends each line with
` skips <state>`.

**Unfinished work.** Every run that writes a check record (`broker.mjs run --record`, `full-check.mjs start`,
`rerun.mjs`, `fail-before.mjs run`) refuses first, with `<script>: refused: <why>; finish it, then run again` and no
record, during a merge, rebase, am, cherry-pick or revert that has not finished and on a tree that is not clean.

`node .saen/check-gate.mjs batch|pr --epic <folder>` prints the same lines and exits 0 or 1, in a repo without the
`guard` layer too; 2 for a bad folder name and 3 for settings in error. **The records folder.** While any `checks.*` is
on, the command guard refuses a write into `<state folder>/check-records/` (a redirection, `tee`, `cp`, `sed -i` and the
other write targets its logs scan reads; the Write, Edit, MultiEdit and NotebookEdit tools): `command-guard: the check
records are written by the broker only`. Reading passes.

**The full run's time and the cut list.** `fullCheck.timeScale` is `"load"` (default) or `"fixed"`, and
`fullCheck.maxScale` is a number from 1 to 4 with at most one decimal (3 when missing). With `"load"`, `full-check.mjs`
reads the load and the lease grant once and scales the time limit by them, at most `maxScale` and at most 720 minutes:
`scale` = max(1, load per CPU ÷ `workers.maxLoad`) × max(1, CPUs asked ÷ CPUs granted). The check command gets
`SAEN_TIME_SCALE`, `SAEN_DEADLINE`, `SAEN_LOADED=1` when the scale is over 1.2, and `SAEN_CUT_FILE`, a file in the run
folder where a runner writes one line (a relative path, or `group:<name>`) for each file or group the time limit cut. A
run that exits 0 with cut lines has result `cut`, never `passed`; `node .saen/full-check.mjs cut [--run ID]` prints each
line, then `cut: <m> files on <commit 12>`, and exits 1 with any. A repo's own planner saves a loaded run's times with
the load noted and nothing for a cut or killed file; its check map takes nothing from a loaded or cut run.
`docs/workflow/finish-and-release.md`, "Final gate", has the rest.

### The batch check and the full run (kit 1.8.5)

The rules stand in two places: the batch rule in `docs/workflow/build.md`, "Batch gate", the PR rule in
`docs/workflow/finish-and-release.md`, "The PR's checks". This section holds what a repo's commands must do and the
files the scripts keep. Nothing here applies until `commands.unitAll` is set; before that a repo keeps the 1.8.4 rules.

| Script | What it does |
|---|---|
| `batch-check.mjs --epic <folder> [--base <commit>] [--parts <list>]` | the batch check: parts `units`, `units-shared` and `screens` side by side, one record each |
| `full-check.mjs start` | the one full browser run; refused without green unit tests (made with the default branch's commands) and while re-runs can continue the last one (`--again "<reason>"` starts it anyway, logged); it waits for room for `fullCheck.minShards` shards, and is refused inside a lease with less |
| `rerun.mjs --run <dir> --since <commit>` | after a red full run: the failed checks and the ones the fix touches; one link of the chain |
| `change-map.mjs`, `pr-base.mjs`, `stricter-tests.mjs` | the saved map of which checks a change touches; the base of a stacked PR; the list of tests made only stricter |
| `token-collect.mjs --epic <folder>` | writes the epic's token lines from Claude Code's own logs (a step of its own at READY, at each batch merge and before the PR: no check runs it) |
| `failure-log.mjs list`, `explain`, `add`, `report` | every failed run and guard override; the cause, fix and prevention of each; a review finding is added with `add --epic <folder> --what "High: ..."` |
| `settings-advice.mjs` | names each setting a repo has not set and what it costs (`saenlabs-kit sync` prints it; no check does), unless `settingsSilenced` holds it |

**One story's merge** (kit 1.9.0). `node .saen/merge-story.mjs --epic <folder> --story <id> [--reply <file>]
[--accept "<reason>"]`, on the integration branch: the builder's return, the unit record (above), `screens-none`,
`rule-units`, `no-save`, `git merge --no-ff`, `merge-check.mjs readers` and `clear`, and the run ledger's `finish`.
A step that does not apply prints no line. Exit 0 done; 3 done with a step "not checked" (no reply, no change map,
a file no check reads); 1 stopped at the step it names; 2 bad arguments. Run it again after the fix: a passed step
is not repeated and a story is never merged twice. A conflict is aborted, never resolved. `readers` keeps one
worktree per epic. It runs `commands.worktreeSetup` again only when the command's text, a lock file, a `package.json`
or another install or tool settings file (`.npmrc`, `.nvmrc`, `go.mod`, `requirements*.txt` and the like) changed; a
setup that leaves more than installed packages (a build) runs every time. `merge-check.mjs clean --epic <folder>`
removes the worktree after a green batch check. A red that `--accept` passed does not stop a later story's merge until
that story has a newer red summary; `merge-check.mjs clear` run by hand passes it for that call only, unless given
`--keep-accepted`.

**What a batch check says** (kit 1.9.0). Each part's test totals; with `commands.skipList` unset, up to 40 skipped
tests by name. A green run keeps its logs in the state folder (the newest 5 runs of an epic) and prints the path.
When the screens part ran less than the changed screens need, the last line says `screens: key checks only` (or
`the <n> named checks only`, or `no check run`), then `not checked:` with the count or `every other browser check`
and why (the map's age, or no map). The exit code stays 0 and what was not checked is OWED to the PR's run. It
warns, and never refuses, for a story merged in the batch with no `merge-readers` summary or no unit record.

**Screens** (kit 1.9.0). Two routes of one batch collide when equal or one lies under the other by whole segments
(`/study` and `/study/[skill]`, not `/studying`); a dynamic segment matches any one; `/` only itself. The search for
a route's checks reads the pages under it the same way.

**Builder runs** (kit 1.9.0). For the `--class builder` limit only, every code file under a folder `e2e`, `checks`,
`journeys` or `browser` is a check file (helpers, by folder or name, configs and build output are not), so is a script
given a whole check folder. A check that imports or names a changed file counts as the story's own. The script a command
executes (no test run), under `e2e` or `browser` and in no `checks` or `journeys` folder, passes as a runner only when
the command also names, after it, one of the story's own check files; alone it is refused, and `--why` is the way out.

`stack-doctor.mjs` prints `stack-doctor: ok` (with `--stack <n>`: `stack-doctor: ok (stack <n>)`); a failure line may
end `(timed out after 300 s)` or `(interrupted by <signal>)`.

The 1.8.4 light check, for a repo with no `commands.unitAll`: run once on the merged tip as `node .saen/broker.mjs run
--record light-check --epic <folder> --what <batch>-check -- <command>`, with the sync check
(`node .saen/process-kit-check.mjs`), a type or syntax check of the changed files, and the batch's new tests with the
tests of the files it changed (`node .saen/affected-tests.mjs --base <the integration tip before the batch>`).

What the repo's commands get, in environment variables (never in the command text):

| Variable | Gets it | Meaning |
|---|---|---|
| `SAEN_CPUS` | `unitAll`, `unitShared`, `runChecks`, `keyChecks` | the CPUs granted; the batch check runs them from files, so `{cpus}` is not filled in |
| `SAEN_FILES` | `runChecks`, `unitAll` (at a story merge) | a file of check names (or, for `unitAll`, unit test files), one a line; for `runChecks` the one line `FULL` means every browser check. A `unitAll` whose text does not name `SAEN_FILES` is not run at a story merge: it waits for the batch check |
| `SAEN_BASE`, `SAEN_MAP_DIR` | `checksForChange` | the commit the change starts from; the newest fitting saved map |
| `SAEN_READERS` | `checksForChange` (kit 1.9.2) | a file of `<test file><TAB><changed file>` lines: the test and check files that read each changed file, so a changed shared helper adds every check that reads it. Optional to use; a command that used it prints the line `READERS: used`. When the file is not empty and the answer has no such line, the kit counts the answer as `FULL` |
| `SAEN_SHARDS` | `verifyPr` | the CPUs granted divided by `fullCheck.cpuPerShard`, at least 1, fixed for the run |
| `SAEN_KEEP_GOING` | `verifyPr` | `1`: go on after a red part, so one run finds every failure |
| `SAEN_RUN_DIR` | `verifyPr`, `failureList` | an empty folder: `verifyPr` writes the results of every part there, `failureList` reads them |
| `SAEN_MAP_DIR` | `verifyPr` | an empty folder: `verifyPr` saves its map of which checks run which app files there. Kit 1.9.5: not given, and an inherited one removed, when a saved map already stands for the same code (`map: kept from <commit>`): a command that writes to `$SAEN_MAP_DIR` first checks that it is set |
| `SAEN_LIMIT_SECONDS` | `verifyPr` (kit 1.9.5) | the whole run's time limit in seconds from its start, smoke part included (the scaled `fullCheck.timeoutMinutes`); a caller's value is replaced. `SAEN_DEADLINE` stays as it was |
| `SAEN_COMPLETE_FILE` | `verifyPr` | a file that is not there: `verifyPr` writes the one line `complete` to it when every part and shard ran |

`commands.failureList` prints `name<TAB>text` lines for every failed check and exits non-zero when the run cannot be
read. `commands.runChecks` supports `FULL` in `$SAEN_FILES`, and prints `STOPPED: <check name>` for a check that
stopped at its first failing step (kit 1.9.2): a red batch check names that check, as its failure list may be short;
a runner should go on past a failure where it can. A red full run whose `verifyPr` wrote no `complete` cannot
start a chain of re-runs (the PR rule says what that costs). A clean, green full run counts as the `screens` part of
its commit.

The kit's own files, all in its state folder: `check-records/<repo id>.batches.jsonl` (one line for each part of each
batch check), `<repo id>.fullfails.jsonl` (the saved list of a red full run), `<repo id>.links.jsonl` (the links of a
chain), `maps/<repo id>/<commit>/` (at most 5), `failures/<repo id>.jsonl`. In the repo: `docs/epics/<epic>/
stricter-tests.json` (`{ "v": 1, "tests": [{ "path", "story", "reason" }] }`, each entry answered by the owner in the PR
report) and `docs/epics/<epic>/_evidence/agent-runs.jsonl`.

### Usage and the token hook

`node .saen/usage.mjs <epic folder> [--json]` reads the epic's `_evidence/agent-runs.jsonl` and the record store and
prints three tables: "By stage" (the rows plan, research, build, merge, checks, final, walk, review, fix, release,
other, lead and total, with the agents, minutes, first start, last end, output tokens, new input (input plus cache
write), cache read and models), "By story" and "Check runs". Times are UTC. A line from kit 1.7.0 has no token split:
its tokens go to a note under the first table. With no token log it prints `usage: no token log for <folder> (turn the
hook on: node .saen/watchman.mjs hooks --print)` and exits 1; it exits 2 for a bad folder name, a link or a log over 5
MiB. The release report carries the same tables under `## Usage by stage`.

Before the PR, `node .saen/agent-runs.mjs so-far --epic <folder> [--session <id>]` writes the main session's usage so
far; the line written at its end adds only what came after, so a cleared or resumed session is never counted twice.
`node .saen/epic-data.mjs <epic folder>` writes `docs/epics/<folder>/_evidence/epic-data.json` (at most 1 MiB): tokens
by stage and model, runs and waits, failures and loops per stage, questions to the owner and the retro's lessons, from
records that already exist; a part nothing measured is `{ "missing": "<why>" }`, never 0. `node .saen/epic-compare.mjs
[--out <folder>] <repo folder>...` reads those files of the repos named, and nothing else in them, and writes
`compare.html` and `compare.json` to the state folder's `compare/` or `--out`; it sends nothing. Where the token hook
is set up, READY asks for the story's build line in the epic's token log (`story-ready: no token line: ...`); a line
may be written by hand with a note.

The log is written by the token hook: two entries in the repo's committed `.claude/settings.json` (`node
.saen/watchman.mjs hooks --print` prints them with the guard layer's others; `release-report.mjs check` also accepts
`.claude/settings.local.json` or `~/.claude/settings.json`). Add them to `hooks`, keeping what is there; the hook does
nothing until they are there:

```json
"SubagentStop": [{ "hooks": [{ "type": "command", "timeout": 30,
  "command": "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/agent-runs.mjs\" || exit 0; exec node \"$d/.saen/agent-runs.mjs\"" }] }],
"SessionEnd": [{ "hooks": [{ "type": "command", "timeout": 30,
  "command": "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/agent-runs.mjs\" || exit 0; exec node \"$d/.saen/agent-runs.mjs\"" }] }]
```

Each line holds the agent's real totals (output, input, cache read and cache write tokens, never a context size), its
model, its minutes, `start` and `end` (the first and last time of its transcript) and its stage. The stage comes from
the kit agent's type (`sl-builder` build, `sl-reviewer` final-review, `sl-walker` walk, `sl-merger` merge) or from a
`Stage: <stage>` line of the agent's first message, with the stage one of `research`, `stories`, `plan`,
`design-attack`, `tests`, `build`, `merge`, `checks`, `batch-check`, `final`, `walk`, `security-review`, `final-review`,
`fix`, `fix-review`, `diff-review` or `release`; any other word is no stage.

A line finds its epic by the branch; else the one open epic; else (two or more open, or none) a per-repo file,
`<git common dir>/saen/agent-runs.jsonl`, never a file inside a worktree. Lines there carry `epic: null` and the branch;
`usage.mjs` and the release report list them as "not tied to an epic", with totals.

### Idle sessions, handoffs, repo drift and the exemption list

**Idle sessions.** With `watchman.enabled`, the watchman reports a main session (not a subagent's) of a known repo,
written to in the last 24 hours, that has work in flight and no change for `watchman.sessionIdleMinutes` minutes (5 to
240; 20 when missing). Work in flight is a last assistant line with a tool call and no result, a live or waiting broker
lease in the session's worktree, or an open run-ledger entry. No change means the transcript, the session's own
subagent transcripts, the files `git status` lists in the worktree and in each worktree of the same repo that an open
run-ledger entry names (by its story), and the leases' progress files are all older than the limit, so a lead waiting
on builders is not idle while they work. The limit is the session's own repo's setting, read from HEAD of its folder;
never another repo's. The finding is rule `session-idle`,
level `owner`, subject the session id, action `idle <m> min on <branch>: <in flight>`.

**The watcher acts (kit 1.9.2).** The timer runs every `watchman.everyMin` minutes, 5 when missing. Once it is
installed, the watchman acts on the kit-owned rows of each repo, a lease's or one it knows only from earlier passes,
unless that repo sets `watchman.fix` to `off`; a missing `watchman` group no longer turns acting off. When in doubt it
does nothing and reports. What it does with
no judgement: it removes dead lease and wait files, starts a pool stack for a waiting run only where the repo has a pool
(`commands.stackUp`, or a pool file), wakes the waiting runs when the head fits the lent room of `broker.lend`, gives
back room under live caps, and starts the same complete batch check again (`--parts` naming the parts that check ran;
after a reboot, the whole check, also when a quick pass or another run removed the dead leases first) for a part that
never ran: one that ended red in under a second with no signal, such as a refused or not-clean start. It does that
once per commit, from the worktree's own `.saen/batch-check.mjs`, in a clean worktree at that commit whose branch is no
`story/` or `fix/` branch (with none, a report only), never beside a
running batch check, and never when any line of that check on that commit ran red, however its newest line ended: a
part that ran red is not run again without a new commit. A part still red in under a second after its re-run gets a
`fix` line; a part stopped by a signal before it ran is reported (`part-cancelled`) and never started again.

Each pass it measures, per repo: the idle-wait minutes (a run with no stack to wait for, waiting while the free CPUs
and memory cover its minimum; target 0; a wait for a name, or behind a `final` or `release` head, still counts),
written to `<state folder>/watchman/idle-wait.json` as `{ "<repo id>": <minutes today> }`; a run using under half of
the CPUs it booked (a final too); a run with no progress for 15 minutes (kit 1.9.3: a run that used 0.5 CPU or more, or
moved its memory by 100 MB or more, over the last 60 seconds is busy, and silent only after 60 minutes without
progress); a run waiting 5 minutes for a stack. A full
pass also reads each repo's epics with a batch record in the last 24 hours or a live run: on the newest record's
commit, a part that ran red 10 minutes ago with no fix started (no newer `fix/` branch, `fix` run or branch holding
that commit); at the tip of the branch that holds that commit (no such branch: nothing), the next batch with approved
stories and no builder, free worker slots (`workers.max`) beside approved stories of any batch not yet started, and an
agent that only waits: on a units record queued 10 minutes, or on its merge turn (its records pass on its tip). Once
such a queued wait is gone and no record of that commit was written since, the watchman starts the same record once,
in a worktree `git worktree list` shows; never for a record it started itself, and never with `watchman.fix` off.

It never starts a builder, a fixer or a session. For those it writes one line, exactly
`watch: <finding id> <epic> fix|build|close <ids>`, to `<state folder>/drive/<repo id>/<epic>/watch` when that folder
(the epic's driver) is there; without a driver the line is the action of a `lead` incident, which
`node .saen/watchman.mjs status` lists: it is not on the status page. Where judgement is needed
(a long wait no step helps, idle-wait, booked against used, a stall, a stack wait), at most one Sonnet agent a pass
(48 a day, each finding asked once, findings a quick pass opened included) runs as `claude -p --model sonnet --tools ""
--safe-mode` with no MCP server and a cost cap; the program is looked for on PATH, then in `~/.local/bin`, and with
none nothing is asked. It reads ids, rule names and numbers only, never a log or failure text, and answers one line,
`<action> <finding id>`, an action of none, wake, give-back, start-stack, stop-idle (a builder or nightly run that the
broker's own rule 6 review calls idle, never a final) or tell-lead. The script checks the answer against that list,
the findings, the live state and the target repo's `watchman.fix`; anything else does nothing. Every answer is logged
in `<state folder>/watchman/judge.jsonl`. `watchman.fix: off` starts no agent.

**The handoff slot.** The `Handoff:` line of `docs/epics/SESSION-ACTIVE.md` may name `docs/epics/<epic>/HANDOFF.md` or
`docs/releases/<slug>/HANDOFF.md`. The session guard judges "stale" against the session's own worktree and branch, not
only the main checkout. When the handoff names other work than the session's branch, it prints `session-guard: the
handoff names <folder>/, but this session works on <branch>; point docs/epics/SESSION-ACTIVE.md at this work's handoff`
with the 5th-prompt reminder and holds the Stop once for that line.

**Repo drift.** `saenlabs-kit check` reads `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `.claude/CLAUDE.md` and
`.github/copilot-instructions.md` (each a regular file of at most 1 MiB, not a link) and prints a problem line, and
exits 1, for each line that contradicts a kit rule it knows: `drift: <path>:<line>: <rule id>: contradicts the kit (<kit
file, section>): <text>`, with the rule id `builder-suite` (builders run the full suite), `builder-none` (builders run
no tests), `batch-full` (every check at each batch merge), `approval-per-step` (an owner approval for each story) or
`ai-trailer` (an AI trailer in commits). The id `attribution` is the committed `.claude/settings.json` without
`"attribution": false`. A line that agrees with the kit ("never run the whole suite") is not flagged. An owner who
accepts a line lists `"<path>:<rule id>"` in `drift.allow` (up to 100 entries), and the check prints `note: drift
allowed: <path>:<rule id>` instead.

**The exemption list** (kit 1.8.2; "The approvals gate" above). `saenlabs-kit exempt <folder>` is the owner's one way to
change `approvalsExempt`: it adds an existing folder of `docs/epics/` to the kit lock's list and to the record the gate
keeps for this computer (`<state folder>/approvals/<repo id>.json`, written the first time the gate reads a list), and
writes who (git `user.name`) and when in the lock's `approvalsExemptLog`; `check` accepts a name that log holds and
prints each log entry as a note. A name the default ref's list holds that the record of this computer does not is not
exempt: `approvals: <folder> is in approvalsExempt but not in the list first seen on this computer; the owner adds it
with saenlabs-kit exempt`. The plain `.saen/process-kit-check.mjs` reports a name added to the list after the first
commit that held it, as the CLI's `check` does. In a shallow clone (a CI checkout at depth 1) both print `note:
approvalsExempt: not checked (shallow history); to check it, run git fetch --unshallow`, which is not a problem.
`node .saen/opt-in.mjs show` prints what the gate would say: `approvals: on (the kit lock's list)` when the lock holds a
list, whatever `approvals.since` says.

**Story ids and branch names** (kit 1.8.2). Story ids are compared as numbers after lower-casing: `013.1`, `13.01` and
`feat/x-13.2A` find 13.1, 13.1 and 13.2a. Full-width digits and look-alike dots are not ids. A branch off the
`approvals.storyBranch` pattern is a story's only where an id stands at the start of a path part or after a story word
(`feat/12.1-x`, `12.1/impl`, `story-12.1`), and a branch that starts `chore/`, `deps/`, `docs/`, `dependabot/`, `fix-`
or `release-` is never one: `chore/bump-node-13.1` and `deps/react-13.1` pass, and `feat/login-13.1` is gated.

### Lead and worker sessions (kit 1.8.3)

`sessions.mode` in `.saen/process.json` is `single` (the default: nothing changes) or `pair`: a lead session and a
worker session split an epic (`docs/workflow/sessions.md` is the page for the owner and both sessions). It is read from
the committed `.saen/process.json` of every default ref (the remote's HEAD, `origin/main`, `origin/master`), and is
`pair` when any says so, so a branch cannot turn it off. A bad value, another key under `sessions`, a git failure or
no default ref while the work tree says `pair` is a refusal in the build guards, never `single`. `node .saen/opt-in.mjs
show` prints `sessions.mode: <single|pair>`, with ` (not enforced: no guard layer)` for `pair` without the `guard`
layer.

New scripts in `core`: `.saen/session-roles.mjs` (the mode and the role file; it has no command), `.saen/sessions.mjs`,
`.saen/escalate.mjs`, `.saen/stage.mjs` and `.saen/approvals-sessions.mjs`. New in `guard`: `.saen/pair-guard.mjs` (the
rules the command guard and the agent-start guard load), `.saen/pair-files.mjs` (its reader of what writes the role
file), `.saen/ask-guard.mjs` and `.saen/session-pair.mjs` (the lead's lines in the session guard). They are plain Node,
Linux and macOS; exit 0 done, 1 refused, 2 usage, 3 settings in error.

```
node .saen/sessions.mjs show
node .saen/sessions.mjs claim lead --session <id> [--replace]
node .saen/sessions.mjs claim worker --session <id> --epic <folder>
node .saen/sessions.mjs release lead|worker
node .saen/sessions.mjs pointer --epic <dir> --branch <branch> --handoff <path>
node .saen/escalate.mjs add --epic <folder> --session <id> --stage <stage> --question <text> --option <text> ...
node .saen/escalate.mjs answer --epic <folder> --id E<n> (--owner "<words>" | --lead "<text>" [--set k=v])
node .saen/escalate.mjs withdraw|list --epic <folder> ...
node .saen/stage.mjs --epic <folder> --session <id> <stage> <started|done|blocked|failed> "<text>"
```

`docs/epics/SESSION-ACTIVE.md` of the main worktree is never committed; in `pair` mode only `sessions.mjs` writes it. It
holds the three pointer lines of `/sl-sync-it` and the role lines, each at most once except `Former lead:` (newest
first, at most 20):

```
Lead: <id> | Since: <YYYY-MM-DDTHH:MM:SSZ>
Former lead: <id> | Until: <YYYY-MM-DDTHH:MM:SSZ>
Worker: <id> | Since: <YYYY-MM-DDTHH:MM:SSZ> | Epic: <epic folder>
```

`<id>` is a lower-case session id. A line that starts with a role word and has another shape, a role twice, or a file
over 64 KiB, a link or another user's file puts the file in error, and then no session has a role. A hook call's role
is the role of its session id (the main log's name; a subagent has its session's role); a former lead has none. It
counts only for a session opened in the main worktree (the lead) or in the epic's (the worker).

A pair needs these hook entries in the repo's committed `.claude/settings.json`; `node .saen/watchman.mjs hooks --print`
prints them all: under `PreToolUse` the command guard (`Bash|Monitor|Write|Edit|MultiEdit|NotebookEdit`), the
agent-start guard (`Agent|Task|Workflow|EnterWorktree`) and the ask guard; and the session guard under
`UserPromptSubmit`, `Stop` and `SessionStart`. Only where `sessions.mode` is `pair` does the watchman's hook check ask
for the agent-start and ask guards and for every tool of these matchers (`missing: PreToolUse (command-guard.mjs: Write,
Edit)`). The ask guard's entry:

```json
{ "matcher": "AskUserQuestion", "hooks": [{ "type": "command", "timeout": 10,
  "command": "d=\"${CLAUDE_PROJECT_DIR:-$PWD}\"; test -f \"$d/.saen/ask-guard.mjs\" || exit 0; exec node \"$d/.saen/ask-guard.mjs\"" }] }
```

Where the watchman timer is installed, run `node .saen/watchman.mjs install` again after adopting 1.8.3: the timer runs
its own copies of the scripts, and they must include the session-role and stage files.

In `pair` mode the session guard adds these lines to each prompt of the lead, after its own (each cut to 160
characters, its text escaped):

```
session-guard: worker: <time> <stage> <state> <text>
session-guard: and <n> more in docs/epics/<folder>/STATUS.md
session-guard: <n> open escalations in docs/epics/<folder>/ESCALATIONS.md: E1, E3
session-guard: <n> unreadable entries in docs/epics/<folder>/ESCALATIONS.md, the first at line <n>
session-guard: the worker is released
session-guard: the worker has written nothing for <m> min (stage <stage>)
```

The worker gets one notice for each answered escalation, on a prompt or as one held Stop: `session-guard: answered: E1;
read docs/epics/<folder>/ESCALATIONS.md`. The guard reads the handoff of either session in the worktree on the epic's
integration branch, else in the main checkout. A lead that another session replaced gets `session-guard: this session
was replaced as the lead by <id, 8 characters>` on each prompt.

The rule `session-idle` also reads the logs of the `Lead:` and `Worker:` sessions: its action starts `lead idle` or
`worker idle`, and a worker whose newest stage line is `started` has work in flight (`stage <stage>`). Neither is idle
while a run of the repo is live (a lease, a waiting run, or an open run-ledger entry whose process runs and that is no
server, browser or stack, has no port and is at most 12 hours old), nor the lead
while the worker is active; the lead's prompt line about a silent worker uses the same test. The guards'
refusal lines are word for word in `docs/workflow/sessions.md`, "What the guards refuse".

### The review order, file times, ports and the machine file (kit 1.9.7)

The final gate runs the units and the fail-before run, then the final review (and the security review where sign-in,
data or money changed), then the fixes, built once, then one full check, then the walk. The commands are in
`docs/workflow/recipes/review-order.md`.

| Name | What it does |
|---|---|
| `node .saen/review-record.mjs start --epic <folder> --commit <sha> --kind final\|security` | Records that a review starts and prints its id. `done --id <id> --findings <ids\|none>` ends it; `fixed --id <id> --commit <sha>` binds a fix range to it; `status` lists the records. A start with no `done` in 3 h is stale. `done` is self-attested where the guard layer is off. |
| `review-gate.mjs` | Refuses a full check, the local gate's `verify`, the pre-push run, `broker.mjs run` of the `commands.verifyPr` text and the nightly run on an epic's integration branch with no done final review on the same code. `full-check.mjs start --no-review "<reason>"` (10 to 300 characters) is the logged escape. |
| `node .saen/broker.mjs port [--count <n>]` | Prints a free port, or `<n>` of them, outside `broker.ports` and the system's dynamic range, not protected, with a 60 s claim so two calls differ. |
| `SAEN_TIMES_FILE` | The file a full run's command writes one JSON line per file to: `file`, `seconds`, `result`, `shard`, `plannedSeconds`, and `cpuSeconds` where known. |
| `node .saen/file-times.mjs plan\|export\|import <file>` | `plan --shards <n>` prints each file's time and a balanced split; `export` and `import` move a repo's times to a new machine. Times are kept per machine; a loaded run's times count with the load noted; a cut or killed file saves nothing. |
| "plan stale", "split this", `fullCheck.splitMinutes` | The end report says "plan stale" when the shards differ by more than a fifth of the longest, and "split this" for a file over half the planned shard or 10 min, the lower, and never one of 1 min or less. `fullCheck.splitMinutes` changes the 10 min. |
| `SAEN_SHARDS_SUGGESTED` | The shard count that the last run's CPU pressure says the grant can feed. Not set where caps are off. |
| `/etc/saen-kit/machine.json`, then `~/.config/saen-kit/machine.json` | The machine file: `prod.reserveCpu`, `prod.reserveMemGb` and `prod.protected` (`processes`, `containers`, `ports`). The home file is said to be "not protected from agents". Once seen, a missing or bad file refuses every lease until the owner clears it. |

## Switches

Newer rules start switched off, so updating the kit never changes how a repo works by surprise. Turn one on in
`.saen/process.json`:

```json
{ "optIn": { "runLedger": true } }
```

The switches:

- `runLedger`: a server, browser or test runner a story starts is recorded, and stopped when the story's work ends
  (`.saen/run-ledger.mjs`).
- `agentLimits`: agents hand off at about 150k tokens, and the full check runs in the background
  (`.saen/full-check.mjs`).
- `fixLane`: a small fix outside an epic can go on a one-page fix note instead of a story, away from `riskPaths`
  (`.saen/fix-lane-check.mjs`).
- `localGate`: the repo's own checks run on your computer before each commit and push, and `post-status` can send a
  `local-verify` status to GitHub, so the full check of a PR you push uses no GitHub minutes; a PR from a fork keeps
  its CI (`.saen/local-gate.mjs`; run `node .saen/local-gate.mjs install` once per clone). It is a mistake gate, not
  a security boundary, for Linux and macOS.
- `checksRan`: a pull request fails unless every check in `ci.expectedChecks` ran on its head commit and passed, so a
  cancelled, skipped, missing or unfinished check is never read as green (`.saen/checks-ran.mjs`; it reads GitHub with
  `gh`, for GET requests only). Each entry is a check run's name, `{ "name", "appId" }` for one GitHub App's check run,
  or `{ "context" }` for a commit status. Run it once the pull request's checks have ended:
  `node .saen/checks-ran.mjs --commit <head commit> --base <base commit>`. The base must be a commit on the default
  branch (fetch it first), and the result line names the base it read.
- `judgeFromMain`: a pull request cannot change the checks that judge it. `.saen/judge-check.mjs changed --base
  <commit>` names each judge file a branch changes (`judge-check: no judge file changed` when none), and
  `run --base <commit> <kit script>` runs a kit script from the base commit's copy, for example:
  `node .saen/judge-check.mjs run --base origin/main ratchet.mjs check --base origin/main`. It needs the default
  branch as `origin/main` (or `origin/HEAD`) in the repo: fetch it first. The repo's own judge files go in the
  top-level `judgeFiles` list. With `localGate` on, the local gate then reads `commands.verifyPr` from the merge base
  too. A job on a developer's computer runs the checked-out copies of these scripts: only a CI job that runs from the
  default branch's copy really judges a pull request by `main`.
- `frozenTests`: a story's acceptance tests are fixed by hash. A separate test writer writes them from the story's Done
  When items, `node .saen/frozen-tests.mjs record <story file>` (the story's path, such as
  `docs/epics/07-search-page/stories/STORY-07.1-search-box.md`) writes each file's SHA-256 into the story's
  `## Acceptance tests` table, and `check <story file> --base <integration branch>` fails when a frozen test changed,
  was deleted, or gained a skip, only or todo marker, or when the number of tests fell. It counts from the merge base of
  the integration branch and the story branch, so the tests other stories merged since do not count; `prove` runs the
  tests before the build and needs them to fail. The check is strict on purpose: a formatting-only edit of a frozen file
  fails too, and the coordinator rules on it.
- `depsGate`: a pull request that adds a package fails unless the owner approved that package's name on the default
  branch first (`node .saen/deps-gate.mjs --base <branch name or commit>`, such as `--base origin/main`). The approved
  list is the JSON file `deps.approvedFile` names:
  `{ "npm": [names], "pypi": [names], "exact": ["<name>@<spec>"], "registries": [hosts] }`, each key optional. It reads
  `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `.npmrc`, `requirements*.txt` and
  `pyproject.toml`, and uses no network. A `package-lock.json` entry whose `resolved` URL is not on registry.npmjs.org
  fails unless `registries` lists its host. A git, URL or file dependency needs `exact` to list it as `<name>@<spec>`.
  An index, source or override table that is added or changed (the uv, Poetry and PDM ones in `pyproject.toml`, the
  overrides and catalogs in `pnpm-workspace.yaml`) fails unless `exact` lists it as `<table>@<value as JSON>`, which the
  finding prints; so does a new `registry=` line in `.npmrc`. A new transitive package is listed, not blocked, and a
  package approved earlier that later turns malicious is not caught.
- `nightly`: once a night, inside `nightly.window` (`HH:MM-HH:MM`) and only while the one-minute load per CPU is under
  `nightly.maxLoad` (0.5 unless set), `node .saen/nightly.mjs run` runs `commands.verifyPr` on a clean checkout of
  the default branch and writes a dated report, so a red `main` is known the next morning. `node .saen/nightly.mjs
  schedule` prints a crontab line and a systemd timer to install by hand; it installs nothing. It reads the switch
  and `nightly.window` from `origin`'s default branch as last fetched, not from your work tree: merge the pull
  request that sets them, run `git fetch`, then `schedule`. The printed line runs `git fetch` itself before each run,
  unpacks the `.saen` scripts of `origin`'s default branch (`git archive`) into a new temporary folder, runs
  `nightly.mjs` from there and removes the folder, so the scheduled run never uses the checkout's own scripts, even when
  the checkout is on another branch or has local changes. `nightly.turn` and `nightly.branch` are optional. Linux and
  macOS only; macOS and an installed timer are untested.

After a red full run, `node .saen/rerun.mjs --run <folder> --since <commit>` re-runs the checks that failed plus the
checks the fix touches, through three commands the repo sets in `.saen/process.json` (`commands.failureList`,
`commands.checksForChange`, `commands.runChecks`). A fix that touches a shared file still needs the full chain, and a
re-run is never a pass record.

A full run can pass with known failures only when each one is written down: `.saen/known-failures.json` lists every
failure not fixed the same day, with its ruling, who ruled and its fix story, and holds the current batch, which the
coordinator raises by one at every batch close and never restarts. Only the owner or the coordinator adds an entry,
and only the owner rules one accepted; a builder never adds one. The script cannot check who `by` names: the commit
history of the register is the record. `commands.verifyPr` keeps the chain's exit code and ends with the check:

```sh
<chain>; code=$?; node .saen/known-failures.mjs check --run <run folder> --chain-exit "$code"
```

It passes only when every failure of the run matches a live entry exactly (it reads them with the repo's
`commands.failureList`, which prints a line for every failed step, not only tests: lint, type-check and build too),
and a failed chain with no failure listed fails. The run folder is emptied at the start of each run and is ignored by
git or outside the work tree. An entry to fix lasts to the end of the batch after the one it was recorded in; an
accepted entry stays. `release` waits until every entry is accepted with its story; add it to the repo's release
checklist. `show` lists the entries. The local gate refuses a register that is on disk but not committed, and its line
and `local-verify` status say "register holds K known failures (<ids>)".

The switches and their settings are listed in `.saen/opt-in.mjs` after the first sync. A switch that needs a setting
(`ci.expectedChecks`, `judgeFiles`, `deps.approvedFile` or `nightly.window`) is a settings error while that setting is
missing. Turn on one switch at a time, in its own pull request, and run `node .saen/opt-in.mjs check` in it. A
check that reads its switch from the base or the default branch (`checksRan`, `judgeFromMain`, `frozenTests`,
`depsGate`, `nightly` and the ratchet) does nothing in the pull request that turns its switch on: the switch takes
effect for it once that pull request is merged.

## The release report

After each release, run `node .saen/release-report.mjs --version <version> --epic <folder name>`, with one `--epic` for
each epic the release holds; the folder name is the one under `docs/epics`, such as `07-search-page`, not a path. It has
no switch. It writes `docs/releases/<version>.md` from `docs/epics/_release-report-template.md`; add `--print` to see
the report on the screen first, and it writes no file. The report holds where the tokens went by stage and model, how
often each loop ran, how long the full runs and CI took, the known failures still open, each quality-floor exception,
with those past their `reviewBy` date named, and changes to the way of working that it proposes, which the owner
approves or refuses row by row. It reads each epic's `_evidence/agent-runs.jsonl`, the log the coordinator keeps of
every agent run (`docs/WORKFLOW.md` describes it), and, for each `--session <transcript>` you give it, a Claude Code
session transcript: numbers and model names only, read on your own computer. Claude Code does not document that file's
format, so the read is best effort and says when it could not recognise a file. It sends nothing; only with
`--ci-branch` does it run `gh`, for GET requests.

## Other files

- [How sl-kit works (interactive flow)](https://saenlabs.github.io/sl-kit/how-sl-kit-works.html):
  every step, from idea to release.
- [CHANGELOG.md](../CHANGELOG.md): what changed in each version.
- [CONTRIBUTING.md](../CONTRIBUTING.md) and the [code of conduct](../CODE_OF_CONDUCT.md): pull requests are welcome.
- [SECURITY.md](../SECURITY.md): how to report a security problem.
- [LICENSE](../LICENSE): MIT.
