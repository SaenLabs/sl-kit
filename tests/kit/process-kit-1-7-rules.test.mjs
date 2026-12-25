/**
 * process-kit-1-7-rules.test.mjs — story 104.1: the 1.7 rules in the kit's words (kit 1.7.0, the resource broker).
 *
 * Every heavy run starts through `node .saen/broker.mjs run`. Each text below is in its named file and section, and
 * exactly once in all kit Markdown; each reference text is in `docs/reference.md`'s "## After the sync" and exactly once in
 * `docs/reference.md` and `README.md` together (DW-1; story 105.2 moved the long README text to `docs/reference.md`). The settings rows are in `settings.md`'s table, each once, in their places (DW-2). Every command,
 * flag, class, setting, environment name and message the texts name is the one the epic's contract table fixes (DW-3).
 * The old phrases the 1.7 rules replace are gone (DW-4).
 *
 * Moved here from `process-kit-1-6-rules.test.mjs`, because story 104.1 changed their words: W1 (here M1), W9 (M9),
 * W12 (M12), W27 (M27), W28 (M28), the `commands.testGroup` and `workers` settings rows, and with them the checks that
 * W9 and W12 are the last sentence and bullet of their sections, that W27 and W28 follow W26, and that `workers` is the
 * table's last row.
 *
 * "Joined" text is joined as `process-kit-1-6-rules.test.mjs` joins it: each line trimmed, a leading blockquote `>`
 * dropped, the lines joined with single spaces, and every run of spaces made one space.
 *
 * Each check is a function of the texts it reads, so the same check runs on the kit and on a broken copy of it
 * (DW-5): it passes on the kit and fails on a copy with a text removed, moved to another section, or given twice.
 * The broken copies live in memory only; no kit file is changed.
 *
 * Story 104.9 adds the texts N1 to N12: a shared thing is named with `--needs <name>[,<name>]`, the final-gate and release
 * browser runs start with `--quiet docker`, a command that starts or stops containers is marked `--changes docker`, and
 * the Docker events recorded for a run (`broker.mjs status`, `<stateDir>/quiet/<lease id>.jsonl`) are read before a
 * browser failure is called new. Each is pinned once in its file and section, the flags, the name rule and the four
 * messages are the batch 4 contract's (the epic's BATCHES.md, "Contracts added for batch 4"), and no setting is added:
 * `settings.md` holds no row for the three flags. N1 to N12 sit in the 1.7 texts' files and sections, so the order
 * checks name the neighbours (B1, B5, B6, M12, R3, F10, F11) that stay where story 104.1 put them.
 *
 * Story 104.10 adds the texts C1 to C11 and changes B5, the `localGate` row and adds the `story.companions` row: a
 * companion file may change without stopping and is reported (the epic's BATCHES.md, "Contracts added for In scope
 * 12": the exact pattern list, `node .saen/story-scope.mjs --story <story file> --base <ref>`, its three line shapes
 * and exit codes), the READY check runs that script, a light push runs `commands.verifyCommit`, then `commands.lint`,
 * then `commands.typecheck`, and the coordinator posts a one-line status at least every 10 minutes, which the session
 * guard asks for with its one message. B5 (ruling R14) points a shared test database at `--needs <name>` and keeps
 * `turn.mjs` for repos that already use it. C1 to C11 sit in the 1.7 texts' files and sections; the order checks name
 * the neighbours (B5, N3, N8, the batch gate's last paragraph, the settings table's last row).
 *
 * The final review's fix pass changes B1, R1, R2, M28, R3, F5, F7, F10, F11 and five settings rows to say what the
 * code does (F3, F4, F10, F14: the full check starts with `full-check.mjs start` (B7); memory limits only with `--mem`;
 * containers follow the CPU share only; both container labels; `status` keeps no give-backs; `workers.maxLoad` does not
 * lower a running grant; the reserves are lowered at run time), and pins the boundary texts of R17 (BOUNDARY).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { COMPANIONS } from '../../kit/core/.saen/story-scope.mjs'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit')
const DOCS = join(KIT, 'core', 'docs')
const WORKFLOW = join(DOCS, 'WORKFLOW.md')
const SETTINGS = join(DOCS, 'workflow', 'settings.md')
const BUILD = join(DOCS, 'workflow', 'build.md')
const FINISH = join(DOCS, 'workflow', 'finish-and-release.md')
const FAST = join(KIT, 'skills', '.claude', 'skills', 'sl-fast-checks', 'SKILL.md')
const QUALITY = join(KIT, 'skills', '.claude', 'skills', 'sl-quality', 'SKILL.md')
const VERIFY_STORY = join(KIT, 'skills', '.claude', 'skills', 'sl-verify-story', 'SKILL.md')
const STORY_SCOPE = join(KIT, 'core', '.saen', 'story-scope.mjs')
const SESSION_GUARD = join(KIT, 'guard', '.saen', 'session-guard.mjs')
const SYNC_IT = join(KIT, 'checkpoint', '.claude', 'skills', 'sl-sync-it', 'SKILL.md')
const REFERENCE = join(REPO, 'docs', 'reference.md')
const README = join(REPO, 'README.md')

const read = (path) => readFileSync(path, 'utf8')
const joined = (text) =>
  text
    .split('\n')
    .map((l) => l.trim().replace(/^>\s?/, ''))
    .join(' ')
    .replace(/ {2,}/g, ' ')
/** The lines after the first line matching `start`, up to the next line matching `end`; '' when no line matches. */
function section(text, start, end) {
  const all = text.split('\n')
  const from = all.findIndex((l) => start.test(l))
  if (from === -1) return ''
  const rest = all.slice(from + 1)
  const to = rest.findIndex((l) => end.test(l))
  return (to === -1 ? rest : rest.slice(0, to)).join('\n')
}
const count = (hay, needle) => hay.split(needle).length - 1
function walk(dir) {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}
/** Every Markdown file of the kit, `docs/reference.md` and the README, as a map of path to text; `overrides` replaces a file's text. */
function corpus(overrides = {}) {
  const map = new Map(walk(KIT).filter((p) => p.endsWith('.md')).map((p) => [p, read(p)]))
  map.set(REFERENCE, read(REFERENCE))
  map.set(README, read(README))
  for (const [p, text] of Object.entries(overrides)) map.set(p, text)
  return map
}
const name = (p) => relative(REPO, p)

// ── the words (story 104.1), each as one joined string ───────────────────────────────────────────────────────────
// M1, M9, M12, M27 and M28 are the 1.6 texts W1, W9, W12, W27 and W28 in their 1.7 words.

const W = {
  M1: 'The coordinator runs at most `workers.max` builders at once (4 when it is not set). It decides again before each wave and each new builder: `node .saen/workers.mjs may-start --running <n>` asks the broker whether one more builder\'s minimum fits now and prints why when it does not, leaving out the coordinator\'s own runs named with `--own <id>`, and the coordinator also asks the other leads it knows of. Holds still count: every full check, every held turn, every run of `commands.verifyPr` by the local gate and every `workers.mjs hold` takes its share off what the broker can grant. When it says no, the next builder starts when a running one ends; builders already running are not stopped.',
  B1: 'Every heavy run (a test suite, a build, a browser run) starts through the broker: `node .saen/broker.mjs run --class <class> --what <label> -- <command>`. The full check takes its own `final` lease: start it with `node .saen/full-check.mjs start`, never through `broker.mjs run`. The classes, first served first, are `release`, `final` (the PR or final-gate run), `builder` (when no class is given) and `nightly`. A run that cannot get its minimum waits in line, by class and then by arrival, and starts the moment enough is free: nobody polls the load, sleeps or asks again, and a run in line holds nobody back (step 8). The run sizes its workers from its grant: `{cpus}` in its arguments is replaced by it (`pytest -n {cpus}`, `vitest --maxWorkers={cpus}`), and its environment holds `SAEN_CPUS` and `SAEN_MEM_GB`. On Linux with user systemd, a lower class gives CPU and memory back while it runs when a higher class waits, never below its own minimum, and is never stopped. `node .saen/broker.mjs status` shows what runs, what waits and what is free; a give-back is printed by the run that waited. `SAEN_BROKER=off` runs the command directly.',
  B2: 'Each brief contains: the worktree path, the story path, the constitution files, the port, and the worker rules below. It carries no load or CPU numbers: the broker sizes each run.',
  // Changed by kit 1.8.1 R11 (the check order): a builder runs no test suite.
  B3: '- Start each heavy run (a build, a browser run) as `node .saen/broker.mjs run --class builder --what <label> -- <command>`, and give its workers `{cpus}` (`pytest -n {cpus}`). It waits for its grant by itself: never check the load, sleep or ask again.',
  B4: '- The full chain uses the machine: it runs in shards sized to its grant (`SAEN_CPUS`), and a single-worker setting carries a written reason beside it. When `commands.verifyPr` takes over 30 minutes, the next epic plans a story to make it faster (`sl-fast-checks`) before the local gate is turned on.',
  B5: '- **A shared test database is named:** a command that needs it alone starts with `--needs <name>` (§ 2). `node .saen/turn.mjs run <name> -- <command>` stays for repos that already use it: first come first served, with a gap between holds, until each shard and builder has its own database (`sl-fast-checks`). Where `commands.storyDbUp` is set, each story gets its own: `node .saen/run-ledger.mjs db-up --story XX.N` creates it once, and `node .saen/run-ledger.mjs finish --story XX.N` runs `commands.storyDbDown`, so that story needs no name or turn for it.',
  M9: 'A heavy run that goes through none of `full-check.mjs`, `turn.mjs` and the local gate (a suite, a build or a stress run started by hand) is started as `node .saen/broker.mjs run --class <class> --what <label> -- <command>`, so other sessions see it and it waits its turn.',
  // Changed by kit 1.8.1 R11 (the check order): no early run.
  B6: 'The final gate\'s heavy runs (the fail-before run, the full run) start as `node .saen/broker.mjs run --class final --what <label> -- <command>`, and `full-check.mjs` takes its own `final` lease. Shards and workers are sized from the grant (`{cpus}`, `SAEN_CPUS`).',
  // Changed by kit 1.8.1 R11 (the check order): one full run per epic.
  M12: '- **The release run does not wait either.** While it goes, the coordinator starts the walk, the release notes and the adoption work that do not need its result (§ 2 step 8). The release run starts as `node .saen/broker.mjs run --class release --what <label> -- <command>`: class `release` is served before every other class, and lower classes give back CPU and memory while it waits.',
  R1: '- Start every heavy run (a test suite, a build, a browser run) with `node .saen/broker.mjs run [--class release|final|builder|nightly] [--cpu <min>[-<max>]] [--mem <min>[-<max>]G] [--what <label>] -- <command>`. It gives the run a lease: a share of the computer\'s CPUs and memory between the minimum and the maximum the run states (`--cpu` and `--mem`; 1 to 4 CPUs and 1 to 4 GB when not given), and frees it when the run ends or dies. A run that cannot get its minimum waits in order of class (`release`, `final`, `builder`, `nightly`; `builder` when not given), then of arrival, and starts when enough is free: nobody polls. The run sees its grant as `SAEN_CPUS` and `SAEN_MEM_GB`, and `{cpus}` in its arguments is replaced by it (`pytest -n {cpus}`, `vitest --maxWorkers={cpus}`). The full check takes its own `final` lease: start it with `node .saen/full-check.mjs start`, never through `broker.mjs run`.',
  R2: '- The broker keeps `broker.reserveCpu` CPUs (4 when missing) and `broker.reserveMemGb` GB (8 when missing) for your own work, at most a quarter of the computer. On Linux with user systemd, each run starts in its own scope with a CPU limit, and with a memory limit only when it states `--mem` (never below 1.25 times what it uses), and a lower class gives CPU and memory back while it runs when a higher class waits, never below its minimum and never stopped; `broker.caps` set to `off` turns the limits off, and without user systemd (macOS, containers) the broker queues and sizes only. A container labelled `saen.lease=$SAEN_LEASE` follows the run\'s CPU share; its memory limit stays the repo\'s own. `node .saen/broker.mjs status` shows what runs, what waits and what is free, and `SAEN_BROKER=off` runs the command directly. Linux and macOS only.',
  M27: '- `node .saen/parallel-suite.mjs` runs the repo\'s test groups (`commands.testGroups` and `commands.testGroup`) side by side or one after another; the output, the exit code and the local gate\'s pass record are the same either way. Run under a broker lease, it reads its grant before each group and runs at most one group for each 4 CPUs of it (never fewer than one), so a run shrinks or grows between groups; run without a lease, each group takes its own `builder` lease. With `SAEN_BROKER=off` it runs them side by side while the load per CPU is under `workers.maxLoad`, and `SAEN_SERIAL=1` always makes it serial. Put it in `commands.verifyPr` in place of the single test command.',
  M28: '- `workers.max` (1 to 8, 4 when missing) sets how many builders the coordinator runs at once, and `workers.maxLoad` (above 0 and at most 1, 0.5 when missing) is the load per CPU above which the broker grants less to new runs (a running grant is not lowered). `node .saen/workers.mjs may-start --running <n>` asks the broker and says yes only while one more builder\'s minimum fits now; it prints why when it does not. Holds still count: start a heavy run by hand with `node .saen/broker.mjs run`, so other sessions see it, and a full check, a held turn or `node .saen/workers.mjs hold --what <label> -- <command>` takes its share off what the broker can grant.',
  R3: '- A repo that sets `commands.storyDbUp` and `commands.storyDbDown` gets a throwaway database for each story: `node .saen/run-ledger.mjs db-up --story XX.N` runs the first once, and `node .saen/run-ledger.mjs finish --story XX.N` runs the second and removes the containers labelled both `saen.repo=<id>` (the name of the shared git folder, or of the folder that holds it when that is named `.git`) and `saen.story=XX.N`. Both take `{story}` and `{port}`. The kit ships the hooks, not a database.',
  // Changed by kit 1.8.1 R11 (the check order): builders run no tests.
  F1: '- **Runs side by side.** A lock or a turn is only for a shared service a check writes to, such as one local test database. Checks that don\'t touch it run in parallel, each on its own port block (see 2). Each heavy run starts as `node .saen/broker.mjs run --class <class> --what <label> -- <command>`, which holds it in line until its minimum fits (see 2).',
  F2: '- **The shard count follows the grant.** A test tool\'s browsers run on the CPU, not on a graphics card. Start the chain through the broker (see "Run it through the broker" below) and start with `SAEN_CPUS` ÷ 4 shards, then measure: add one shard, run the chain, and stop when the total time stops dropping. Memory is the other limit, because each shard has its own server and browser: divide `SAEN_MEM_GB` by what one shard needs.',
  F3: '- Size the number of databases to the memory the container engine really has and to the run\'s grant (`SAEN_MEM_GB`). Read the engine\'s from `docker info` (`CPUs` and `Total Memory`) on the computer that runs the chain.',
  F4: '- Where `commands.storyDbUp` and `commands.storyDbDown` are set, each story gets its own database: `node .saen/run-ledger.mjs db-up --story XX.N` creates it, `finish --story XX.N` drops it. `{story}` and `{port}` in both commands are replaced.',
  F5: 'Start every heavy run (a test suite, a build, a browser run) as `node .saen/broker.mjs run --class <class> --what <label> -- <command>`. The full check is started with `node .saen/full-check.mjs start`, which takes its own lease.',
  F6: '- **The class** is `release`, `final`, `builder` or `nightly`, served in that order; `builder` when none is given. A release run is class `release`, the PR or final-gate run `final`, a builder\'s checks `builder`, a scheduled job `nightly`.',
  F7: '- **The minimum and the maximum** are the run\'s own: `--cpu <min>[-<max>]` and `--mem <min>[-<max>]G`. A run that can split into groups states a small minimum, so it starts sooner and a higher class can take back what it needs. With `--mem` the run also gets a memory limit, never below 1.25 times what it uses; without it, none (its memory is still counted).',
  F8: '- **Waiting is automatic.** The run prints `broker: <class> \'<what>\' waits <m> min: <reason> (queue <k>)` and starts by itself, printing `broker: <class> \'<what>\' starts with <n> CPUs, <m> GB`. Nobody polls the load, sleeps or asks again.',
  F9: '- **Size the workers from the grant**, never from a number written in a brief: `{cpus}` in the arguments is replaced by it (`pytest -n {cpus}`, `vitest --maxWorkers={cpus}`), and `SAEN_CPUS` and `SAEN_MEM_GB` are in the environment. A started process keeps its own worker count (`pytest -n 8` stays 8); a run shrinks by being split into groups, and `node .saen/parallel-suite.mjs` reads its grant before each group.',
  F10: '- **Give-back.** On Linux with user systemd, a lower class gives CPU and memory back while it runs when a higher class waits, never below its own minimum, and is never stopped: `broker: gave back <n> CPUs from <class> \'<what>\' for <class> \'<what>\'`. Give a container the run starts the label `saen.lease=$SAEN_LEASE`, so the broker changes its CPU share the same way (never its memory: that limit is the repo\'s own `--memory`), and a container started for a story the labels `saen.repo=<id>` (the name of the shared git folder, or of the folder that holds it when that is named `.git`) and `saen.story=<XX.N>`, so `finish --story XX.N` removes it.',
  F11: '- **Off.** `SAEN_BROKER=off` runs the command directly and prints `broker: off (SAEN_BROKER=off), running directly`, then the names it does not hold (`; not held: --needs stack`). `node .saen/broker.mjs status` shows what runs, what waits and what is free.',
  Q1: 'The run starts as `node .saen/broker.mjs run --class release --what <label> -- <command>`.',
  Q2: 'which starts its command as `node .saen/broker.mjs run --class nightly --what <label> -- <command>`, so it gives way to every other class.',
  Q3: '- **Start the run through the broker**, as `node .saen/broker.mjs run --class release --what mutation -- <command>`, and give the tool\'s own worker setting `{cpus}`: the run takes the CPUs the broker grants, and waits in line while its minimum does not fit.',
  Y1: 'A run started through `node .saen/broker.mjs run` has a lease: `node .saen/broker.mjs status` lists it with its id, and a run that waits in line is listed too, so write both as running.',
  Y2: '`node .saen/full-check.mjs status` (exit 4 is running) and `node .saen/broker.mjs status` (a lease, or a run in line, is running).',
  // story 104.9: named resources and the quiet window
  N1: 'A shared thing a run needs alone (a shared test stack, a port range, one test database) is named with `--needs <name>[,<name>]` on `node .saen/broker.mjs run`: one run holds a name at a time, the next in line, by class and then arrival, starts when it is free, and a run that does not name it never waits for it. A name is `[a-z0-9-]{1,32}`, a run names at most 8, and a name replaces a lock folder or a sleep loop.',
  N2: 'The final-gate and release browser runs start with `--quiet docker`, which keeps Docker still while they run: several quiet runs overlap, a run marked `--changes docker` and the kit\'s own container steps (the story database hooks and container cleanup) wait until the last one ends, and a new quiet run waits while a `--changes docker` run goes.',
  N3: '- **A shared thing is named, not locked:** a command that needs a shared test stack, a port range or one test database alone starts with `--needs <name>` (§ 2), and a command that starts or stops containers starts with `--changes docker`, so it waits while a final-gate or release browser run keeps Docker still. The kit\'s own story database hooks and container cleanup already wait.',
  N4: 'The final gate\'s browser run starts as `node .saen/broker.mjs run --class final --what <label> --quiet docker -- <command>`. While it runs, a run marked `--changes docker` and the kit\'s own container steps wait, and the broker records the Docker network and container events of the run in `<stateDir>/quiet/<lease id>.jsonl` (`<stateDir>` is `~/.saen-kit`), one JSON line per event: `{time, type, action, name}`.',
  N5: '- **Before a browser failure is called new,** read the Docker events recorded for that run: `node .saen/broker.mjs status` lists them while the run lives, and `<stateDir>/quiet/<lease id>.jsonl` keeps them. A failure that a recorded network or container event caused is labelled with that event, not counted as new.',
  N6: '- **The release browser run is quiet.** It starts as `node .saen/broker.mjs run --class release --what <label> --quiet docker -- <command>`, so a run marked `--changes docker` and the kit\'s own container steps wait until it ends, and the Docker events of the run are recorded.',
  N7: '- Name a shared thing a run needs alone (a shared test stack, a port range, one test database) with `node .saen/broker.mjs run [--needs <name>[,<name>]] [--quiet <name>] [--changes <name>] -- <command>` instead of a lock folder or a sleep loop: one run holds a name at a time, the next in line, by class and then arrival, starts when it is free, and a run that does not name it never waits for it. A name is `[a-z0-9-]{1,32}` and a run names at most 8.',
  N8: '- Run the final-gate and release browser runs with `--quiet docker`: several quiet runs overlap, and a command marked `--changes docker` (any command that starts or stops containers) waits until the last one ends, as do the kit\'s own story database hooks and container cleanup; a new quiet run waits while a `--changes docker` run goes. `node .saen/broker.mjs status` shows who holds each name and the Docker events recorded during a quiet run, which the broker also keeps in `<stateDir>/quiet/<lease id>.jsonl` (`<stateDir>` is `~/.saen-kit`): read them before calling a browser failure new.',
  N9: '- **Name a shared thing** (a shared test stack, a port range, one test database) with `--needs <name>[,<name>]`, instead of a lock folder or a sleep loop. One run holds a name at a time; the next in line, by class and then arrival, starts when it is free, and a run that does not name it never waits for it. A run that has to wait for it says which run holds the name. A name is `[a-z0-9-]{1,32}` and a run names at most 8.',
  N10: '- **Keep Docker still for the long browser runs.** Start the final-gate and release browser runs with `--quiet docker`. Several quiet runs overlap; a run marked `--changes docker` and the kit\'s own container steps wait until the last one ends.',
  N11: '- **Mark a command that starts or stops containers** with `--changes docker` (`docker compose up`, `docker rm`, a script that does either). While a quiet run lives it waits, naming the holder, and starts when the last quiet run ends, and a new quiet run waits while it runs. The story database hooks and the container cleanup already wait, and print `run-ledger: waiting for docker to be quiet`.',
  N12: '- **Before a browser failure is called new**, read the Docker events recorded for that run: `node .saen/broker.mjs status` lists them while the run lives, and `<stateDir>/quiet/<lease id>.jsonl` (`<stateDir>` is `~/.saen-kit`) keeps one line for each, `{time, type, action, name}`. The run prints `broker: docker changed during quiet run \'<what>\': <type> <action> <name>` as events arrive. A failure that one of them caused is labelled with it, not counted as new.',
  // the final review's fix pass (F4): the full check is never started through `broker.mjs run`
  B7: 'The full check takes its own `final` lease: start it with `node .saen/full-check.mjs start`, never through `broker.mjs run`.',
  // story 104.10: companion files, lint at each push and status pings
  C1: '- Touch only the story\'s `## Files`, the story file itself and companion files. If the work needs a source file that is not listed, stop and report it; never widen the list alone.',
  C2: '- **A companion file may change without stopping.** It is a file that always comes along with a change: `tests/fixtures/**`, `**/__snapshots__/**`, `**/size-budget.json`, `**/*.lock.json`, `**/kit-hashes.json`, `package-lock.json`, `pnpm-lock.yaml`, an added `files` entry in `kit/kit.json`, and the patterns of the repo\'s `story.companions` setting. Report each one you changed, with the reason. After you commit, `node .saen/story-scope.mjs --story <story file> --base <integration branch>` prints each as `companion:` and any other file outside the list as `outside:`.',
  C3: '2. `node .saen/story-scope.mjs --story <story file> --base <integration branch>`, run in the story\'s worktree, prints `listed: <path>`, `companion: <path> (<why>)` or `outside: <path>` for each changed path and exits 0 when nothing is outside the story\'s `## Files`; exit 1 means a file outside the list (the story file itself and generated files excepted), and the coordinator rules on each: the story goes back to the worker, or the ruling is recorded in the story; exit 2 means the check could not run;',
  C4: 'Where `optIn.localGate` is on, a push of a branch that fits `localGate.lightBranches` is a light push: it runs `commands.verifyCommit`, then `commands.lint`, then `commands.typecheck`, on the work tree, each when it is set and not the same text as a command that already ran, and the first that fails stops the push, so a lint or type error does not wait for the full check.',
  C5: '8. **Post a status while you wait.** While agents or runs go, write the owner one line at least every 10 minutes: what runs and what is next. From kit 1.9.2 the session guard holds no stop for it: it holds a stop only when files changed in the last 30 minutes and the work has no handoff at all, and its 5th-prompt reminder names a stale handoff.',
  C6: '- A builder may change a companion file without stopping: a test fixture, a snapshot, a `size-budget.json` row, a lock file or a manifest entry for a new file (the patterns are in `docs/workflow/build.md`, worker rules), and each is reported. Add your own with `story.companions` in `.saen/process.json`, 1 to 64 path patterns. At READY the coordinator runs `node .saen/story-scope.mjs --story <story file> --base <integration branch>`: it prints `listed: <path>`, `companion: <path> (<why>)` or `outside: <path>` for each path the story\'s branch changed, and exits 1 when one is outside the story\'s `## Files`.',
  C7: '- A push of a branch that fits `localGate.lightBranches` runs `commands.verifyCommit`, then `commands.lint`, then `commands.typecheck` (each when it is set, and not twice when two have the same text), so a lint or type error stops the push and does not wait for the full check.',
  C8: '- With the session guard on, the coordinator posts a one-line status (what runs, what is next) at least every 10 minutes while agents or runs go. The guard holds no stop for it (kit 1.9.2).',
  C9: '| `CONST-STORY-FIRST` | always | the story file exists, and every changed path is in its `## Files`, is the story file itself or is a companion file (`docs/workflow/build.md`, worker rules) |',
  C10: '**Diff**: N files, +X / -Y; every path within `## Files` or a companion file: yes / no (<path>)',
  C11: 'On a branch that fits `localGate.lightBranches`, the hook runs `commands.verifyCommit`, then `commands.lint`, then `commands.typecheck`.',
}

/** Where each text goes: its file, and the section it must sit in (from the `start` line up to the `end` line). */
const H2 = /^## /
const NEXT = /^#{2,3} /
const PLACED = [
  { id: 'M1', file: BUILD, start: /^## 2\. Run a batch$/, end: /^### Prepare \(step 1\)$/ },
  { id: 'B1', file: BUILD, start: /^## 2\. Run a batch$/, end: /^### Prepare \(step 1\)$/ },
  { id: 'B7', file: BUILD, start: /^## 2\. Run a batch$/, end: /^### Prepare \(step 1\)$/ },
  { id: 'B2', file: BUILD, start: /^### Start the workers \(step 2\)$/, end: NEXT },
  { id: 'B3', file: BUILD, start: /^### Worker rules \(step 3\)$/, end: NEXT },
  { id: 'B4', file: BUILD, start: /^### Worker rules \(step 3\)$/, end: NEXT },
  { id: 'B5', file: BUILD, start: /^### Worker rules \(step 3\)$/, end: NEXT },
  { id: 'M9', file: BUILD, start: /^### One machine, several sessions \(step 7\)$/, end: NEXT },
  { id: 'B6', file: FINISH, start: /^### Final gate$/, end: NEXT },
  { id: 'M12', file: FINISH, start: /^## 4\. Release$/, end: /^### The release report$/ },
  { id: 'R1', file: REFERENCE, start: /^## After the sync$/, end: H2 },
  { id: 'R2', file: REFERENCE, start: /^## After the sync$/, end: H2 },
  { id: 'M27', file: REFERENCE, start: /^## After the sync$/, end: H2 },
  { id: 'M28', file: REFERENCE, start: /^## After the sync$/, end: H2 },
  { id: 'R3', file: REFERENCE, start: /^## After the sync$/, end: H2 },
  { id: 'F1', file: FAST, start: /^## 1\. When each level runs/, end: H2 },
  { id: 'F2', file: FAST, start: /^## 2\. Use the machine/, end: NEXT },
  { id: 'F3', file: FAST, start: /^### Checks that write to one database$/, end: NEXT },
  { id: 'F4', file: FAST, start: /^### Checks that write to one database$/, end: NEXT },
  { id: 'F5', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'F6', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'F7', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'F8', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'F9', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'F10', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'F11', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'Q1', file: QUALITY, start: /^## Where each check runs$/, end: H2 },
  { id: 'Q2', file: QUALITY, start: /^## Where each check runs$/, end: H2 },
  { id: 'Q3', file: QUALITY, start: /^## Mutation and property tests/, end: H2 },
  { id: 'Y1', file: SYNC_IT, start: /^- \*\*Running now\.\*\*/, end: /^- \*\*/ },
  { id: 'Y2', file: SYNC_IT, start: /^## Phase 5B: Clear point$/, end: H2 },
  { id: 'N1', file: BUILD, start: /^## 2\. Run a batch$/, end: /^### Prepare \(step 1\)$/ },
  { id: 'N2', file: BUILD, start: /^## 2\. Run a batch$/, end: /^### Prepare \(step 1\)$/ },
  { id: 'N3', file: BUILD, start: /^### Worker rules \(step 3\)$/, end: NEXT },
  { id: 'N4', file: FINISH, start: /^### Final gate$/, end: NEXT },
  { id: 'N5', file: FINISH, start: /^### Final gate$/, end: NEXT },
  { id: 'N6', file: FINISH, start: /^## 4\. Release$/, end: /^### The release report$/ },
  { id: 'N7', file: REFERENCE, start: /^## After the sync$/, end: H2 },
  { id: 'N8', file: REFERENCE, start: /^## After the sync$/, end: H2 },
  { id: 'N9', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'N10', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'N11', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'N12', file: FAST, start: /^### Run it through the broker$/, end: NEXT },
  { id: 'C1', file: BUILD, start: /^### Worker rules \(step 3\)$/, end: NEXT },
  { id: 'C2', file: BUILD, start: /^### Worker rules \(step 3\)$/, end: NEXT },
  { id: 'C3', file: BUILD, start: /^### Merge \(step 4\)$/, end: NEXT },
  { id: 'C4', file: BUILD, start: /^### Batch gate \(step 5\)$/, end: NEXT },
  { id: 'C5', file: WORKFLOW, start: /^### Token habits \(the coordinator, every session\)$/, end: NEXT },
  { id: 'C6', file: REFERENCE, start: /^## After the sync$/, end: H2 },
  { id: 'C7', file: REFERENCE, start: /^## After the sync$/, end: H2 },
  { id: 'C8', file: REFERENCE, start: /^## After the sync$/, end: H2 },
  { id: 'C9', file: VERIFY_STORY, start: /^## Phase 2: Constitution audit on the diff$/, end: H2 },
  { id: 'C10', file: VERIFY_STORY, start: /^## Phase 4: The report$/, end: H2 },
  { id: 'C11', file: QUALITY, start: /^## Where each check runs$/, end: H2 },
]
const IN_REFERENCE = new Set(['R1', 'R2', 'M27', 'M28', 'R3', 'N7', 'N8', 'C6', 'C7', 'C8'])

// ── the settings rows (M-rows are the 1.6 rows `commands.testGroup`, `workers` and `localGate` in their 1.7 words) ──

const ROWS = {
  'commands.testGroup': '| `commands.testGroup` | optional: runs the test group named in `$SAEN_GROUP` and exits with its result (run by `node .saen/parallel-suite.mjs`: under a broker lease, one group for each 4 CPUs of the grant at a time, never fewer than one, each with its share as `SAEN_CPUS` and `SAEN_MEM_GB`; without a lease, each group takes its own `builder` lease; with `SAEN_BROKER=off`, side by side when the load per CPU is under `workers.maxLoad`; `SAEN_SERIAL=1` makes the run serial) |',
  'commands.storyDbUp': '| `commands.storyDbUp` | optional: the repo\'s own command that creates a throwaway database or container for one story, with `{story}` (the story id, `XX.N`) and `{port}` replaced (run once by `node .saen/run-ledger.mjs db-up --story XX.N`; the kit ships the hook, not a database; an example: the story-database recipe in `docs/workflow/recipes/`) |',
  'commands.storyDbDown': '| `commands.storyDbDown` | optional: the repo\'s own command that drops what `commands.storyDbUp` made, with `{story}` and `{port}` replaced (run by `node .saen/run-ledger.mjs finish --story XX.N`, which also removes the containers labelled both `saen.repo=<id>`, the name of the shared git folder (`git rev-parse --git-common-dir`), or of the folder that holds it when that is named `.git`, and `saen.story=XX.N`) |',
  workers: '| `workers` | optional: `max`, the most builders at once, 1 to 8 (4 when missing); `maxLoad`, the one-minute load per CPU above which the broker grants less to new runs (a running grant is not lowered), and, with `SAEN_BROKER=off`, above which `node .saen/parallel-suite.mjs` does not run groups side by side, above 0 and at most 1 (0.5 when missing) |',
  'broker.reserveCpu': '| `broker.reserveCpu` | optional: the CPUs the broker keeps for the owner\'s own work, a whole number, 0 or more (4 when missing); at most a quarter of the computer\'s CPUs (never fewer than 1, never all of them), so a small computer keeps its CPUs for the runs |',
  'broker.reserveMemGb': '| `broker.reserveMemGb` | optional: the memory in GB the broker keeps for the owner\'s own work, a number, 0 or more (8 when missing); at most a quarter of the computer\'s memory |',
  'broker.caps': '| `broker.caps` | optional: `auto` (when missing) gives each run a CPU limit, and a memory limit to a run that states `--mem`, and changes them while the run goes, on Linux with user systemd; `off` queues and sizes runs only |',
  localGate: '| `localGate` | optional, for `optIn.localGate` (`node .saen/local-gate.mjs`: the repo\'s checks run on this computer before each commit and push): `lightBranches` (1 to 100 branch patterns, each with at most 3 `*`, whose push runs `commands.verifyCommit`, then `commands.lint` and `commands.typecheck` when they are set; a pattern that fits the default branch makes it light too) and `warnMinutes` (1 to 720; a longer `commands.verifyPr` run prints a warning) |',
  'story.companions': '| `story.companions` | optional: 1 to 64 path patterns (`*` and `**`) for the repo\'s own companion files, the files that always come along with a change; `node .saen/story-scope.mjs` prints a changed file that fits one as `companion:`, not `outside:`; it is read from the merge base\'s committed `.saen/process.json`, so a branch cannot widen its own scope |',
}
/** Runs of keys that must stand next to each other in the table, in this order; `last` must end the table. */
const ROW_RUNS = [
  ['commands.testGroups', 'commands.testGroup', 'commands.storyDbUp', 'commands.storyDbDown', 'productRules'],
  ['nightly', 'workers', 'broker.reserveCpu', 'broker.reserveMemGb', 'broker.caps', 'story.companions'],
]
const LAST_ROW = 'tokenWeights'

// ── the contracts (the epic's BATCHES.md, "Contracts fixed by this plan") ────────────────────────────────────────────

const CLASSES = ['release', 'final', 'builder', 'nightly']
// Changed by kit 1.8.2 (story 108.10; 108.1 added the flags): --record, --story and --epic.
// 1.9.2 adds --stacks (story 113.7, DW-2) and the cancel subcommand (story 113.3, DW-2)
const FLAGS = ['--class', '--cpu', '--mem', '--what', '--needs', '--quiet', '--changes', '--record', '--story', '--epic', '--stacks']
// 1.9.7 adds the port subcommand (story 118.5, `broker.mjs port [--count <n>]`)
const SUBCOMMANDS = ['run', 'status', 'release', 'cancel', 'port']
// 1.8.0 (Epic 106, settings story 106.5) adds stacks, idle, maxWall, psi, commands and classCpu to the contract
// 1.9.1 (story 112.43) adds lend; 1.9.2 (story 113.7, DW-5c and DW-5d) adds portBlock and shared; 1.9.5 (story 116.16,
// the broker's aged grant) adds starveMinutes
const BROKER_SETTINGS = ['reserveCpu', 'reserveMemGb', 'caps', 'stacks', 'idle', 'maxWall', 'psi', 'commands', 'classCpu', 'ports', 'stackHoldMinutes', 'lend', 'portBlock', 'shared', 'starveMinutes']
const ENV_NAMES = ['SAEN_BROKER', 'SAEN_CPUS', 'SAEN_MEM_GB', 'SAEN_LEASE', 'SAEN_SERIAL']
const MESSAGES = [
  "broker: <class> '<what>' waits <m> min: <reason> (queue <k>)",
  "broker: <class> '<what>' starts with <n> CPUs, <m> GB",
  "broker: gave back <n> CPUs from <class> '<what>' for <class> '<what>'",
  'broker: off (SAEN_BROKER=off), running directly',
  "<name> held by <class> '<what>'",
  "<n> CPUs / <m> GB short",
  "broker: docker changed during quiet run '<what>': <type> <action> <name>",
  'run-ledger: waiting for docker to be quiet',
]
const USAGE = '`node .saen/broker.mjs run [--class release|final|builder|nightly] [--cpu <min>[-<max>]] [--mem <min>[-<max>]G] [--what <label>] -- <command>`'
const LABELS = ['`saen.lease=$SAEN_LEASE`', '`saen.repo=<id>`', '`saen.story=<XX.N>`'] // both of the last two at finish (R7, F10)
const NAME_RULE = '`[a-z0-9-]{1,32}`'
const NAME_FORMS = /^(?:<name>(?:\[,<name>\])?|[a-z0-9-]{1,32}(?:,[a-z0-9-]{1,32}){0,7})[\]`.,;:)]*$/
const RECORD = '`<stateDir>/quiet/<lease id>.jsonl`'

// ── the old phrases the 1.7 rules replace ────────────────────────────────────────────────────────────────────────────

const OLD = [
  'fewer when the machine is short of memory',
  'above four only while load per CPU is under',
  'no new builder above four starts',
  'at which a builder above four starts',
  'says yes only while the load per CPU is under `workers.maxLoad` and no other session holds a heavy run',
  'answers from the load and the machine\'s heavy-run holds',
  'shards sized to the computer',
  'Start with CPUs ÷ 4 shards',
  'is started as `node .saen/workers.mjs hold',
  'start a heavy run by hand as `node .saen/workers.mjs hold',
  'A shared test database is taken in turn',
  'so that story needs no turn for it',
  'Touch only the story\'s `## Files` and the story file itself',
  '`git diff --name-only` from the integration tip to the story branch',
  'whose push runs only `commands.verifyCommit`',
  // the fix pass of the final review (F4, F10, F14, R17)
  'a build, the full check, a browser run',
  'what waits and what was given back',
  'above which the broker lowers a grant',
  'up to what is free when not given',
  'from 0 to the computer\'s CPUs minus 1',
  "an epic branch's push runs only",
  'removes the containers labelled `saen.story=XX.N`',
]

// ── the checks, each a function of the texts it reads ──────────────────────────────────────────────────────────────

/** DW-1: each text in its file and section, once there, and once in all kit Markdown (reference texts: once in docs/reference.md and README.md together). */
function placedProblems(texts) {
  const problems = []
  const kit = [...texts.entries()].filter(([p]) => p !== README && p !== REFERENCE).map(([, t]) => joined(t))
  for (const { id, file, start, end } of PLACED) {
    const text = W[id]
    const total = IN_REFERENCE.has(id) ? count(joined(texts.get(REFERENCE)), text) + count(joined(texts.get(README)), text) : kit.reduce((n, t) => n + count(t, text), 0)
    const scope = IN_REFERENCE.has(id) ? 'docs/reference.md and README.md' : "the kit's Markdown"
    if (total !== 1) problems.push(`${id}: found ${total} times in ${scope}, expected once`)
    const where = joined(section(texts.get(file), start, end))
    if (count(where, text) !== 1) problems.push(`${id}: not once in ${name(file)}, from ${start} to ${end}`)
  }
  return problems
}

/** DW-1 (order and shape): the texts that stand right after another, and the new `sl-fast-checks` section's place. */
function orderProblems(texts) {
  const problems = []
  const top = joined(section(texts.get(BUILD), /^## 2\. Run a batch$/, /^### Prepare \(step 1\)$/))
  if (!top.includes(`${W.M1} ${W.B1}`)) problems.push('build.md: M1 and B1 do not follow each other in § 2, in that order')
  if (!top.includes(`${W.B1} ${W.N1} ${W.N2}`)) problems.push('build.md: N1 and N2 do not follow B1 in § 2, in that order')
  const rules = joined(section(texts.get(BUILD), /^### Worker rules \(step 3\)$/, NEXT)).trim()
  if (!rules.includes(`${W.B5} ${W.N3}`)) problems.push('build.md: N3 does not follow B5 in the worker rules')
  if (!rules.includes(`${W.C1} ${W.C2} `)) problems.push('build.md: C2 does not follow C1 in the worker rules')
  const merge = joined(section(texts.get(BUILD), /^### Merge \(step 4\)$/, NEXT))
  if (!merge.includes(`(fail-before: epic end; full run: release, 1.9.7: epic end); ${W.C3} 3. the coordinator reads the one key test`)) problems.push('build.md: C3 is not step 2 of the READY check, between steps 1 and 3')
  const gate5 = joined(section(texts.get(BUILD), /^### Batch gate \(step 5\)$/, NEXT))
  if (!gate5.includes(`${W.C4} \`/sl-epic-review\` \`plan\` and \`batch\` run only at the owner's explicit request`)) problems.push('build.md: C4 is not the paragraph before the /sl-epic-review paragraph of the batch gate')
  const habits = joined(section(texts.get(WORKFLOW), /^### Token habits \(the coordinator, every session\)$/, NEXT)).trim()
  if (!habits.endsWith(`do not change. ${W.C5}`)) problems.push('WORKFLOW.md: C5 is not the last token habit, after habit 7')
  const step7 = joined(section(texts.get(BUILD), /^### One machine, several sessions \(step 7\)$/, NEXT)).trim()
  if (!step7.endsWith(`so another session can take it over. ${W.M9}`)) problems.push('build.md: M9 is not the last sentence after "so another session can take it over."')
  const release = joined(section(texts.get(FINISH), /^## 4\. Release$/, /^### The release report$/)).trim()
  if (!release.endsWith(`the next day. ${W.M12} ${W.N6}`)) problems.push('finish-and-release.md: M12, then N6, are not the last two bullets of § 4, after the nightly bullet')
  const gate = joined(section(texts.get(FINISH), /^### Final gate$/, NEXT))
  if (!gate.includes(`${W.B6} ${W.N4}`)) problems.push('finish-and-release.md: N4 does not follow B6 in the final gate')
  if (!gate.includes(`${W.N5} - **After a red full run:**`)) problems.push('finish-and-release.md: N5 is not the bullet before "After a red full run" in the final gate')
  const after = joined(section(texts.get(REFERENCE), /^## After the sync$/, H2))
  if (!after.includes(`${W.R1} ${W.R2} ${W.M27} ${W.M28} ${W.R3}`)) problems.push('docs/reference.md: R1, R2, M27, M28 and R3 do not follow each other in that order')
  if (!after.includes(`a bundler's own aliases are not followed. ${W.R1}`)) problems.push('docs/reference.md: R1 does not follow the affected-tests bullet')
  if (!after.includes(`${W.R3} ${W.N7} ${W.N8} ${W.C6} ${W.C7} ${W.C8} - Run \`node .saen/process-kit-check.mjs\` in CI`)) problems.push('docs/reference.md: R3, N7, N8, C6, C7 and C8 are not the last bullets before the process-kit-check bullet, in that order')
  const broker = joined(section(texts.get(FAST), /^### Run it through the broker$/, NEXT))
  if (!broker.includes(`${W.F10} ${W.N9} ${W.N10} ${W.N11} ${W.N12} ${W.F11}`)) problems.push('sl-fast-checks: N9 to N12 do not stand between F10 and F11, in that order')
  const fast = texts.get(FAST).split('\n').filter((l) => /^#{2,3} /.test(l))
  const at = fast.indexOf('### Run it through the broker')
  if (at === -1 || fast[at - 1] !== '### Checks that write to one database' || !fast[at + 1].startsWith('## 3. ')) problems.push('sl-fast-checks: "### Run it through the broker" is not between "### Checks that write to one database" and "## 3."')
  if (fast.filter((h) => h === '### Run it through the broker').length !== 1) problems.push('sl-fast-checks: "### Run it through the broker" is not there exactly once')
  return problems
}

/** DW-2: each settings row once, in the settings table, in its place; the last row ends the table. */
function rowProblems(settings) {
  const problems = []
  const lines = settings.split('\n')
  const top = lines.indexOf('| Key | What it holds |')
  if (top === -1) return ['settings.md: no settings table']
  const end = lines.findIndex((l, i) => i > top && !l.startsWith('|'))
  const table = lines.slice(top, end === -1 ? undefined : end)
  for (const [key, row] of Object.entries(ROWS)) {
    if (count(settings, row) !== 1) problems.push(`settings.md: the ${key} row found ${count(settings, row)} times, expected once`)
    if (!table.includes(row)) problems.push(`settings.md: the ${key} row is not in the settings table`)
  }
  const keys = table.slice(2).map((l) => (/^\| `([^`]+)` \|/.exec(l) || [])[1])
  for (const run of ROW_RUNS) {
    const at = keys.indexOf(run[0])
    if (at === -1 || run.some((k, i) => keys[at + i] !== k)) problems.push(`settings.md: the rows ${run.join(', ')} are not next to each other in that order`)
  }
  if (keys[keys.length - 1] !== LAST_ROW) problems.push(`settings.md: the ${LAST_ROW} row is not the table's last row`)
  return problems
}

/** DW-3: every command, flag, class, setting, environment name and message the kit's texts name is the contract's. */
function contractProblems(texts) {
  const problems = []
  const all = [...texts.values()].map(joined).join('\n')
  for (const m of all.matchAll(/broker\.mjs ([a-z]+)/g)) if (!SUBCOMMANDS.includes(m[1])) problems.push(`"broker.mjs ${m[1]}" is not run, status, release or cancel`)
  for (const m of all.matchAll(/broker\.mjs run([^`]*)`/g)) {
    for (const flag of m[1].match(/--[a-z]+/g) || []) if (!FLAGS.includes(flag)) problems.push(`"broker.mjs run" names the flag ${flag}, which is not in the contract`)
    for (const c of m[1].matchAll(/--class (\S+)/g)) {
      const value = c[1].replace(/\]$/, '')
      if (!CLASSES.includes(value) && value !== '<class>' && value !== CLASSES.join('|')) problems.push(`"--class ${c[1]}" is not one of ${CLASSES.join(', ')}`)
    }
  }
  for (const m of all.matchAll(/\bbroker\.(?!mjs)([A-Za-z]+)\b/g)) if (!BROKER_SETTINGS.includes(m[1])) problems.push(`"broker.${m[1]}" is not a broker setting`)
  for (const m of W_TEXTS.join('\n').matchAll(/\bSAEN_[A-Z_]+\b/g)) if (!ENV_NAMES.includes(m[0])) problems.push(`${m[0]} is not an environment name of the contract`)
  const fast = joined(texts.get(FAST))
  for (const message of MESSAGES) if (count(joined(all), `\`${message}\``) !== 1) problems.push(`the message "${message}" is not in the kit's Markdown exactly once`)
  for (const message of MESSAGES) if (count(fast, message) !== 1) problems.push(`sl-fast-checks: the message "${message}" is not there exactly once`)
  // only the files that name the broker's flags (`--quiet` is also a git flag in other kit files)
  const named = [BUILD, FINISH, FAST, REFERENCE, README, SETTINGS].map((f) => joined(texts.get(f))).join('\n')
  for (const m of named.matchAll(/--(needs|quiet|changes) (\S+)/g)) if (!NAME_FORMS.test(m[2])) problems.push(`"--${m[1]} ${m[2]}" does not take a name of the contract: ${NAME_RULE}, at most 8 (--needs: <n>[,<n>])`)
  for (const id of ['N1', 'N7', 'N9']) if (!W[id].includes(`${NAME_RULE}`) || !/a run names at most 8/.test(W[id])) problems.push(`${id}: does not give the name rule ${NAME_RULE} and "a run names at most 8"`)
  for (const id of ['N4', 'N5', 'N8', 'N12']) if (!W[id].includes(RECORD)) problems.push(`${id}: does not name the event record ${RECORD}`)
  if (count(joined(texts.get(REFERENCE)), USAGE.slice(1, -1)) + count(joined(texts.get(README)), USAGE.slice(1, -1)) !== 1) problems.push('docs/reference.md and README.md: the broker usage line is not there exactly once, word for word')
  for (const label of LABELS) if (count(fast, label) !== 1) problems.push(`sl-fast-checks: the label ${label} is not there exactly once`)
  if (!W.B1.includes('`release`, `final` (the PR or final-gate run), `builder` (when no class is given) and `nightly`')) problems.push('build.md: B1 does not name the four classes in the contract order')
  return problems
}
const W_TEXTS = Object.values(W)

// ── story 104.10: companion files, lint at each push and status pings (BATCHES.md, "Contracts added for In scope 12") ──

const SCOPE_COMMAND = '`node .saen/story-scope.mjs --story <story file> --base <integration branch>`'
const SCOPE_LINES = ['`listed: <path>`', '`companion: <path> (<why>)`', '`outside: <path>`']
/** The companion patterns the contract fixes, in its order; `kit/kit.json` (an added `files` entry only) follows. */
const COMPANION_PATTERNS = ['tests/fixtures/**', '**/__snapshots__/**', '**/size-budget.json', '**/*.lock.json', '**/kit-hashes.json', 'package-lock.json', 'pnpm-lock.yaml']
const MANIFEST_ENTRY = 'an added `files` entry in `kit/kit.json`'
const GUARD_MESSAGE = 'session-guard: post a one-line status (what runs, what is next) before waiting again'
const LIGHT_ORDER = ['`commands.verifyCommit`', '`commands.lint`', '`commands.typecheck`']

/** The positions of `needles` in `text` are in increasing order, each found. */
const inOrder = (text, needles) => {
  let at = -1
  for (const n of needles) {
    const next = text.indexOf(n, at + 1)
    if (next === -1) return false
    at = next
  }
  return true
}

/** DW-1, DW-3 (story 104.10): the command, the companion list, the setting and the guard message are the contract's. */
function scopeProblems(texts) {
  const problems = []
  const all = [...texts.values()].map(joined).join('\n')
  // every use of the script takes exactly --story and --base, or names the script alone
  for (const m of all.matchAll(/story-scope\.mjs([^`]*)`/g)) {
    for (const flag of m[1].match(/--[a-z]+/g) || []) if (!['--story', '--base'].includes(flag)) problems.push(`"story-scope.mjs" names the flag ${flag}, which is not in the contract`)
    if (m[1].trim() !== '' && m[1] !== SCOPE_COMMAND.slice(1, -1).replace('node .saen/story-scope.mjs', '')) problems.push(`"story-scope.mjs${m[1]}" is not the contract's command`)
  }
  for (const id of ['C2', 'C3', 'C6']) if (!W[id].includes(SCOPE_COMMAND)) problems.push(`${id}: does not give the command ${SCOPE_COMMAND}`)
  for (const id of ['C3', 'C6']) for (const line of SCOPE_LINES) if (!W[id].includes(line)) problems.push(`${id}: does not give the output line ${line}`)
  if (!W.C3.includes('exits 0 when nothing is outside') || !W.C3.includes('exit 1 means a file outside the list')) problems.push('C3: does not give the exit codes 0 and 1')
  // the companion list, in the contract's order, then the manifest entry and the setting
  if (!inOrder(W.C2, [...COMPANION_PATTERNS.map((p) => `\`${p}\``), MANIFEST_ENTRY, '`story.companions`'])) problems.push('C2: does not list the companion patterns, the manifest entry and `story.companions` in the contract\'s order')
  for (const pattern of COMPANION_PATTERNS) if (count(W.C2, `\`${pattern}\``) !== 1) problems.push(`C2: the pattern ${pattern} is not there exactly once`)
  // the light push runs verifyCommit, then lint, then typecheck, wherever it is said
  const rows = joined(texts.get(SETTINGS))
  for (const [where, text] of [['C4', W.C4], ['C7', W.C7], ['C11', W.C11], ['the localGate row', ROWS.localGate]]) {
    if (!inOrder(text, LIGHT_ORDER)) problems.push(`${where}: does not name ${LIGHT_ORDER.join(', then ')} in that order`)
  }
  if (rows.includes('whose push runs only')) problems.push('settings.md: the localGate row still says the light push runs only commands.verifyCommit')
  // the guard message is the contract's wherever its prefix stands, and the ping is every 10 minutes
  for (const m of all.matchAll(/session-guard: post a[^`]*/g)) if (m[0] !== GUARD_MESSAGE) problems.push(`the guard message is worded "${m[0]}", not "${GUARD_MESSAGE}"`)
  // kit 1.9.2 (story 113.4, DW-5): the guard no longer holds a stop for a status ping, so no text gives its message
  for (const id of ['C5', 'C8']) {
    if (count(W[id], GUARD_MESSAGE) !== 0) problems.push(`${id}: still gives the guard message`)
    if (!W[id].includes('10 minutes')) problems.push(`${id}: does not say 10 minutes`)
  }
  if (!W.C5.includes('at least every 10 minutes') || !W.C8.includes('at least every 10 minutes')) problems.push('C5 and C8: do not say "at least every 10 minutes"')
  return problems
}

/** DW-4: every old phrase is gone from the kit's Markdown, the reference and the README. */
function oldProblems(texts) {
  const problems = []
  for (const phrase of OLD) {
    for (const [p, t] of texts) if (joined(t).includes(phrase)) problems.push(`${name(p)}: still holds "${phrase}"`)
  }
  return problems
}

// ── broken copies (DW-5) ─────────────────────────────────────────────────────────────────────────────────────────────

/** The text as it stands in the file, whatever its line breaks, indentation and blockquote marks. */
const rawPattern = (text) =>
  new RegExp(text.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:\\s|\\n>)+'))
function rawOf(file, text) {
  const m = rawPattern(text).exec(read(file))
  if (!m) throw new Error(`${text.slice(0, 40)} not in ${name(file)}`)
  return m[0]
}
const removed = (file, text) => read(file).replace(rawOf(file, text), '')
const twice = (file, text) => read(file).replace(rawOf(file, text), (m) => `${m}\n\n${m}`)
const moved = (file, text) => `${removed(file, text)}\n## Somewhere else\n\n${rawOf(file, text)}\n`

// ── the tests ────────────────────────────────────────────────────────────────────────────────────────────────────────

describe('each text is in its file and section, once (DW-1)', () => {
  const problems = placedProblems(corpus())
  for (const id of Object.keys(W)) {
    it(`${id} is in place, once`, () => {
      const mine = problems.filter((p) => p.startsWith(`${id}:`))
      expect(mine, mine.join('\n')).toEqual([])
    })
  }

  it('the texts that follow another sentence stand right after it, and the new skill section is in its place', () => {
    const order = orderProblems(corpus())
    expect(order, order.join('\n')).toEqual([])
  })
})

describe('the settings table (DW-2)', () => {
  it('holds the six new rows and the three changed rows once each, in their places, the 1.8.0 rows after them, `tokenWeights` last', () => {
    const problems = rowProblems(read(SETTINGS))
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('names the defaults: 4 CPUs, 8 GB, `auto`, and `{story}` and `{port}` in both database hooks', () => {
    expect(ROWS['broker.reserveCpu']).toContain('(4 when missing)')
    expect(ROWS['broker.reserveMemGb']).toContain('(8 when missing)')
    expect(ROWS['broker.caps']).toContain('`auto` (when missing)')
    expect(ROWS['broker.caps']).toContain('`off`')
    expect(ROWS['story.companions']).toContain('1 to 64 path patterns')
    expect(ROWS.localGate).toContain('`commands.verifyCommit`, then `commands.lint` and `commands.typecheck` when they are set')
    for (const key of ['commands.storyDbUp', 'commands.storyDbDown']) {
      expect(ROWS[key], key).toContain('`{story}`')
      expect(ROWS[key], key).toContain('`{port}`')
    }
  })

  it('fails on a copy without a row, with a row twice, with a row out of place, or with another row last', () => {
    const w = read(SETTINGS)
    expect(rowProblems(w.replace(`${ROWS['broker.caps']}\n`, ''))).not.toEqual([])
    expect(rowProblems(w.replace(`${ROWS['story.companions']}\n`, ''))).not.toEqual([])
    expect(rowProblems(w.replace(ROWS.localGate, ROWS.localGate.replace('`commands.verifyCommit`, then `commands.lint` and `commands.typecheck` when they are set', '`commands.verifyCommit`')))).not.toEqual([])
    expect(rowProblems(w.replace(ROWS['commands.storyDbUp'], `${ROWS['commands.storyDbUp']}\n${ROWS['commands.storyDbUp']}`))).not.toEqual([])
    const misplaced = w.replace(`${ROWS['commands.storyDbDown']}\n`, '').replace('| `commands.lint` |', `${ROWS['commands.storyDbDown']}\n| \`commands.lint\` |`)
    expect(misplaced).not.toBe(w)
    expect(rowProblems(misplaced)).not.toEqual([])
    const last = `${w.trimEnd()}\n| \`extra\` | a row after the last |\n`
    expect(rowProblems(last)).not.toEqual([])
  })
})

describe('the commands, flags, classes, settings, names and messages are the contract\'s (DW-3)', () => {
  it('no text names a subcommand, flag, class, broker setting or environment name the contract does not', () => {
    const problems = contractProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy that names another flag, class, subcommand or setting, or words a message differently', () => {
    const base = read(BUILD)
    expect(contractProblems(corpus({ [BUILD]: `${base}\nStart it as \`node .saen/broker.mjs run --priority high -- <command>\`.\n` }))).not.toEqual([])
    expect(contractProblems(corpus({ [BUILD]: `${base}\nStart it as \`node .saen/broker.mjs run --class urgent -- <command>\`.\n` }))).not.toEqual([])
    expect(contractProblems(corpus({ [BUILD]: `${base}\nAsk \`node .saen/broker.mjs wait\`.\n` }))).not.toEqual([])
    expect(contractProblems(corpus({ [BUILD]: `${base}\nThe \`broker.reserve\` setting.\n` }))).not.toEqual([])
    const fast = read(FAST)
    const worded = fast.replace("broker: <class> '<what>' starts with <n> CPUs, <m> GB", "broker: <class> '<what>' started with <n> CPUs, <m> GB")
    expect(worded).not.toBe(fast)
    expect(contractProblems(corpus({ [FAST]: worded }))).not.toEqual([])
    expect(contractProblems(corpus({ [BUILD]: `${base}\nStart it as \`node .saen/broker.mjs run --lock stack -- <command>\`.\n` }))).not.toEqual([])
    expect(contractProblems(corpus({ [BUILD]: `${base}\nName it with \`--needs Stack_One\`.\n` }))).not.toEqual([])
    expect(contractProblems(corpus({ [BUILD]: `${base}\nName it with \`--quiet a,b,c,d,e,f,g,h,i\`.\n` }))).not.toEqual([])
    const events = fast.replace('docker changed during quiet run', 'docker changed in quiet run')
    expect(events).not.toBe(fast)
    expect(contractProblems(corpus({ [FAST]: events }))).not.toEqual([])
    const waiting = fast.replace('run-ledger: waiting for docker to be quiet', 'run-ledger: waiting for docker to be still')
    expect(waiting).not.toBe(fast)
    expect(contractProblems(corpus({ [FAST]: waiting }))).not.toEqual([])
  })
})

describe('named resources and the quiet window (story 104.9)', () => {
  it('names the flags, the name rule and the record the contract fixes, in the places the story lists', () => {
    expect(W.N1).toContain('`--needs <name>[,<name>]`')
    expect(W.N1).toContain('a run that does not name it never waits for it')
    expect(W.N1).toContain('a name replaces a lock folder or a sleep loop')
    for (const id of ['N1', 'N7', 'N9']) {
      expect(W[id], id).toContain(NAME_RULE)
      expect(W[id], id).toContain('a run names at most 8')
    }
    expect(W.N7).toContain('[--needs <name>[,<name>]] [--quiet <name>] [--changes <name>]')
    for (const id of ['N2', 'N8', 'N10']) expect(W[id], id).toContain('`--quiet docker`')
    for (const id of ['N3', 'N6', 'N8', 'N10', 'N11']) expect(W[id], id).toContain('`--changes docker`')
  })

  it('the final gate runs as class final and the release run as class release, each with --quiet docker', () => {
    expect(W.N4).toContain('`node .saen/broker.mjs run --class final --what <label> --quiet docker -- <command>`')
    expect(W.N6).toContain('`node .saen/broker.mjs run --class release --what <label> --quiet docker -- <command>`')
  })

  it('says the kit\'s own story database hooks and container cleanup already wait', () => {
    for (const id of ['N2', 'N3', 'N8', 'N11']) expect(W[id], id).toMatch(/story database hooks/)
    for (const id of ['N2', 'N3', 'N8', 'N11']) expect(W[id], id).toMatch(/container cleanup/)
    expect(W.N11).toContain('`run-ledger: waiting for docker to be quiet`')
  })

  it('says to read the recorded Docker events, with `broker.mjs status` and the record, before a browser failure is called new', () => {
    for (const id of ['N5', 'N12']) {
      expect(W[id], id).toContain('`node .saen/broker.mjs status`')
      expect(W[id], id).toContain(RECORD)
      expect(W[id], id).toMatch(/before a browser failure is called new/i)
      expect(W[id], id).toContain('not counted as new')
    }
    expect(W.N8).toContain('before calling a browser failure new')
    expect(W.N12).toContain('`{time, type, action, name}`')
    expect(W.N4).toContain('`{time, type, action, name}`')
  })

  it('adds no setting: settings.md holds no row for --needs, --quiet or --changes, and the table keeps the 1.7 rows', () => {
    const settings = read(SETTINGS)
    expect(settings).not.toMatch(/--needs|--quiet|--changes/)
    expect(rowProblems(settings)).toEqual([])
  })

  it('the order check fails when N9 to N12 leave their place, N6 stops being last, or N7 and N8 move', () => {
    const fast = read(FAST)
    const n9 = rawOf(FAST, W.N9)
    expect(orderProblems(corpus({ [FAST]: fast.replace(n9, '').replace(rawOf(FAST, W.F11), `${rawOf(FAST, W.F11)}\n${n9}`) }))).not.toEqual([])
    const finish = read(FINISH)
    const n6 = rawOf(FINISH, W.N6)
    expect(orderProblems(corpus({ [FINISH]: `${finish.replace(n6, '').trimEnd()}\n` }))).not.toEqual([])
    expect(orderProblems(corpus({ [FINISH]: finish.replace(rawOf(FINISH, W.M12), (m) => `${m}\n- **Another bullet.** It follows M12 and comes before N6.`) }))).not.toEqual([])
    const readme = read(REFERENCE)
    const n7 = rawOf(REFERENCE, W.N7)
    expect(orderProblems(corpus({ [REFERENCE]: readme.replace(n7, '').replace(rawOf(REFERENCE, W.R1), (m) => `${m}\n${n7}`) }))).not.toEqual([])
  })
})

describe('companion files, lint at each push and status pings (story 104.10)', () => {
  it('the command, the three output lines, the companion list, the light push order and the guard message are the contract\'s', () => {
    const problems = scopeProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('the companion list is the one the script keeps: the contract\'s seven patterns, and the manifest entry apart', () => {
    expect(COMPANIONS.map(([pattern]) => pattern)).toEqual(COMPANION_PATTERNS)
    expect(read(STORY_SCOPE)).toContain("const MANIFEST = 'kit/kit.json'")
  })

  it('the guard no longer holds a stop for a status ping (kit 1.9.2, story 113.4 DW-5)', () => {
    expect(read(SESSION_GUARD)).not.toContain(GUARD_MESSAGE)
    expect(read(SESSION_GUARD)).not.toMatch(/PING_MINUTES/)
  })

  it('a worker may change a companion file and must report it; a source file outside the list still stops it (C1, C2)', () => {
    expect(W.C1).toContain('companion files')
    expect(W.C1).toContain('a source file that is not listed, stop and report it')
    expect(W.C1).toContain('never widen the list alone')
    expect(W.C2).toContain('may change without stopping')
    expect(W.C2).toContain('Report each one you changed, with the reason')
  })

  it('the READY check runs the script, and an outside file is for the coordinator to rule on (C3)', () => {
    expect(W.C3).toContain('the coordinator rules on each')
    expect(W.C3).toContain('exit 2 means the check could not run')
  })

  it('the shared test database rule points at --needs and keeps turn.mjs for repos that use it (B5, ruling R14)', () => {
    expect(W.B5).toContain('starts with `--needs <name>` (§ 2)')
    expect(W.B5).toContain('`node .saen/turn.mjs run <name> -- <command>` stays for repos that already use it')
    expect(W.B5).not.toContain('taken in turn')
  })

  it('the check fails on a copy with a flag, a pattern or the message worded differently, or the old light push words', () => {
    const base = read(BUILD)
    expect(scopeProblems(corpus({ [BUILD]: `${base}\nRun \`node .saen/story-scope.mjs --story <story file> --since <integration branch>\`.\n` }))).not.toEqual([])
    expect(scopeProblems(corpus({ [BUILD]: `${base}\nRun \`node .saen/story-scope.mjs --story <story file>\`.\n` }))).not.toEqual([])
    expect(scopeProblems(corpus({ [WORKFLOW]: `${read(WORKFLOW)}\nIt prints \`session-guard: post a status before waiting again\`.\n` }))).not.toEqual([])
    const settings = read(SETTINGS)
    expect(scopeProblems(corpus({ [SETTINGS]: `${settings}| \`localGate\` | whose push runs only \`commands.verifyCommit\` |\n` }))).not.toEqual([])
  })

  it('the order check fails when C2 leaves C1, C3 leaves the READY check, C4 or C5 leaves its place, or C6 to C8 move', () => {
    const build = read(BUILD)
    const c2 = rawOf(BUILD, W.C2)
    expect(orderProblems(corpus({ [BUILD]: build.replace(c2, '').replace(rawOf(BUILD, W.B5), (m) => `${m}\n${c2}`) }))).not.toEqual([])
    const c3 = rawOf(BUILD, W.C3)
    expect(orderProblems(corpus({ [BUILD]: build.replace(c3, '').replace('3. the coordinator reads the one key test', (m) => `${m}\n${c3}`) }))).not.toEqual([])
    const c4 = rawOf(BUILD, W.C4)
    expect(orderProblems(corpus({ [BUILD]: build.replace(c4, '').replace('1. Each story is READY (step 4).', (m) => `${m}\n\n${c4}`) }))).not.toEqual([])
    const workflow = read(WORKFLOW)
    const c5 = rawOf(WORKFLOW, W.C5)
    expect(orderProblems(corpus({ [WORKFLOW]: workflow.replace(c5, '').replace(rawOf(WORKFLOW, W.C5.slice(0, 40)), (m) => `${c5}\n${m}`) }))).not.toEqual([])
    const readme = read(REFERENCE)
    const c6 = rawOf(REFERENCE, W.C6)
    expect(orderProblems(corpus({ [REFERENCE]: readme.replace(c6, '').replace(rawOf(REFERENCE, W.R1), (m) => `${m}\n${c6}`) }))).not.toEqual([])
  })
})

describe('the old phrases are gone (DW-4)', () => {
  it('no old phrase is in the kit\'s Markdown, the reference or the README', () => {
    const problems = oldProblems(corpus())
    expect(problems, problems.join('\n')).toEqual([])
  })

  it('fails on a copy with an old phrase put back', () => {
    for (const [file, phrase] of [
      [BUILD, 'The coordinator may start a builder above four only while load per CPU is under `workers.maxLoad`.'],
      [FAST, '- Start with CPUs ÷ 4 shards, then measure.'],
      [REFERENCE, 'Then start a heavy run by hand as `node .saen/workers.mjs hold --what <label> -- <command>`.'],
    ]) {
      expect(oldProblems(corpus({ [file]: `${read(file)}\n${phrase}\n` })), phrase).not.toEqual([])
    }
  })

  it('the brief carries no load or CPU numbers: B2 says so, and no brief text names a load', () => {
    expect(W.B2).toContain('It carries no load or CPU numbers: the broker sizes each run.')
    const step2 = joined(section(read(BUILD), /^### Start the workers \(step 2\)$/, NEXT))
    expect(step2).not.toMatch(/load per CPU|maxLoad|\d+ CPUs/)
  })
})

// ── the final review's fix pass (R17): the boundary texts name companion files, the light push names lint ────────────

const BOUNDARY = [
  [WORKFLOW, 'other than the story file and companion files, which it reports'],
  [join(DOCS, 'process', 'RULES.md'), 'the story file and companion files (`docs/workflow/build.md`, worker rules), each companion file reported'],
  [join(DOCS, 'epics', '_story-template.md'), 'Companion files (`docs/workflow/build.md`, worker rules) may change without stopping; the worker reports each one.'],
  [join(DOCS, 'epics', 'EPIC-BLUEPRINT.md'), 'companion files (`docs/workflow/build.md`, worker rules) may change and are reported'],
  [FINISH, "so an epic branch's push runs `commands.verifyCommit`, then `commands.lint` and `commands.typecheck` when they are set."],
  [FINISH, '(it runs `commands.verifyCommit`, then `commands.lint` and `commands.typecheck` when they are set, on the work tree)'],
]
describe('the boundary texts say companion files may change and are reported; the light push runs lint and typecheck (R17)', () => {
  it('each text is in its file once', () => {
    for (const [file, text] of BOUNDARY) expect(count(joined(read(file)), text), `${name(file)}: ${text}`).toBe(1)
  })
})

describe('each placement check fails on a broken copy (DW-5)', () => {
  const ids = Object.keys(W)
  const fileOf = (id) => PLACED.find((p) => p.id === id).file
  const fails = (id, broken) => placedProblems(corpus({ [fileOf(id)]: broken })).some((p) => p.startsWith(`${id}:`))

  it('a text removed', () => {
    for (const id of ids) expect(fails(id, removed(fileOf(id), W[id])), id).toBe(true)
  })

  it('a text moved to another section', () => {
    for (const id of ids) expect(fails(id, moved(fileOf(id), W[id])), id).toBe(true)
  })

  it('a text given twice', () => {
    for (const id of ids) expect(fails(id, twice(fileOf(id), W[id])), id).toBe(true)
  })

  it('a text given once more in another kit file', () => {
    const broken = `${read(FINISH)}\n${W.B3}\n`
    expect(placedProblems(corpus({ [FINISH]: broken })).some((p) => p.startsWith('B3:'))).toBe(true)
  })

  it('a text one character off', () => {
    const broken = read(BUILD).replace('starts the moment enough is free: nobody polls', 'starts the moment enough is free, nobody polls')
    expect(broken).not.toBe(read(BUILD))
    expect(placedProblems(corpus({ [BUILD]: broken })).some((p) => p.startsWith('B1:'))).toBe(true)
  })

  it('the order check fails when a text leaves its place', () => {
    const swapped = read(REFERENCE).replace(rawOf(REFERENCE, W.R1), '').replace(rawOf(REFERENCE, W.R3), `${rawOf(REFERENCE, W.R3)}\n${rawOf(REFERENCE, W.R1)}`)
    expect(swapped).not.toBe(read(REFERENCE))
    expect(orderProblems(corpus({ [REFERENCE]: swapped }))).not.toEqual([])
    const noSection = read(FAST).replace('### Run it through the broker', '### Run it another way')
    expect(orderProblems(corpus({ [FAST]: noSection }))).not.toEqual([])
  })

  it('no kit file was changed by the broken copies', () => {
    for (const id of ids) expect(placedProblems(corpus()).filter((p) => p.startsWith(`${id}:`)), id).toEqual([])
  })
})
