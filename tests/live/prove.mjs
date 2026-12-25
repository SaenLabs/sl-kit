#!/usr/bin/env node
/**
 * prove.mjs — the proof table of kit 1.9.5 (stories 115.6 and 116.7): one live scene per promise, run on this machine's
 * real user systemd scopes and cgroups, each in a temp state folder (SAEN_STATE_DIR), with no mocked reader and no
 * injected clock. Not part of `npm test`: it is started on purpose, through the broker, e.g.
 *
 *   node .saen/broker.mjs run --class builder --what 116.7 --cpu 1-4 -- node tests/live/prove.mjs
 *   node .saen/broker.mjs run --class builder --what 116.7 --cpu 1-4 -- node tests/live/prove.mjs --base <folder>
 *   node .saen/broker.mjs run --class builder --what 116.7 --cpu 1-4 --changes docker -- node tests/live/prove.mjs --rows 11
 *
 * Options: --base <folder>  run the same scenes against another copy of the kit (its top folder: <folder>/kit/core/.saen
 *                           holds broker.mjs), e.g. the 1.9.2 tag extracted with `git archive`; every row marked
 *                           baseFails must FAIL there
 *          --base-tree <f>  the base's git tree (`git archive` of the tag), for the parts of a row the tarball cannot
 *                           run (row 34's parts 3 and 4: the tarball has no workflows and no test setup); given to the
 *                           scenes as SAEN_PROOF_BASE_TREE
 *          --rows <n,n>     only these rows (default: every row of ROWS but a paid one: row 12 runs real Claude sessions
 *                           with a budget of its own, so it runs only when named, e.g. --rows 12)
 *          --floor-wait <m> minutes a scene waits for its floors before it skips (default 20)
 *          --out <folder>   where the logs go (default: <this repo>/../release-1.9.5/proof)
 *          --serial         one row at a time (default: rows 1 to 4 together, then the others one at a time, in order)
 *          --mac-full       pass --full to the rows marked `full` (m4: its 10-minute watchman part)
 *          --list           print the rows (number, scene file, whether it must fail on the base, what it needs) and end
 *
 * THE 1.9.7 ROWS (Epic 118): 17 to 25 are P1 to P9 of the epic's proof table, each run on HEAD and on the 1.9.6 tarball
 * (`npm pack` of v1.9.6, extracted; --base <its package folder>), and each must fail there. Rows 22, 23 and 25 run under
 * real load inside capped leases; rows 24 and 25 use a fixture home and fixture state folders only.
 *
 * THE MAC ROWS (kit 1.9.6): m1 to m5 (`--rows m1,m2,m3,m4`). A default run takes them on macOS only, and there takes
 * only them (m1 to m4; m5 is row 12 on the Mac, paid, so only when named); elsewhere they are listed and never run by
 * default, and a scene named there prints `RESULT: SKIP not a Mac`. m1 to m4 must fail on the base (1.9.5); m5 makes
 * no claim on the base (baseFails false: 1.9.5 lets the lead answer a cap too), its rule is PR ready with 0 owner asks.
 * tests/live/mac-proof.mjs is the one script a Mac runs: it clones, runs these rows on both sides and keeps the logs.
 *
 * THE 1.9.8 ROWS (Epic 119): 26 to 41 are R1 to R16 of the epic's proof table, each run on HEAD and on the 1.9.7
 * tarball (`npm pack` of v1.9.7, extracted; --base <its package folder>, --base-tree <the v1.9.7 git tree>), and each
 * must fail there by showing the bad outcome allowed (a FAIL line quoting the 1.9.7 output). m6 to m9 are their Mac
 * parts, run by tests/live/mac-proof.mjs on a Mac. Every one runs with a fixture home (fixtureEnv below) and prints its
 * real-home calls; the run ends `real home: unchanged` only when every such row counted 0. A scene line that starts
 * `OWNER: ` is shown on the screen as well (m9's carried part asks the owner to type at a terminal outside Claude).
 *
 * A row with `broker` (row 11: it changes docker) runs as `node <this repo>/.saen/broker.mjs run --class builder --cpu
 * 1-2 --what 'proof row <n>' <broker words> -- node <scene> ...`: the machine's own broker and state folder, so that it
 * waits for any run on this machine that is quiet on docker. Inside a lease that broker runs no second lease and
 * refuses a name the outer lease does not hold: start this program with `--changes docker` for row 11 (the third
 * example), else the row ends NOT MEASURED. Its wrapper is this repo's broker on both sides; the scene under test is
 * the copy's.
 *
 * Each row's scene is `node tests/live/<file> --kit <kit folder> --side head|base --floor-wait <m> --root <top folder>
 * --out <out>`;
 * its whole output goes to <out>/row-<n>-<head|base>.log, and its last `RESULT: PASS|FAIL|SKIP <figures>` line gives
 * `ROW <n>: PASS|FAIL <figures>`, or `ROW <n>: NOT MEASURED <why>` (a skip, a missing scene file or no RESULT line),
 * which counts as a blocker. A row's file that is not there is reported as NOT MEASURED and the others still run. Each scene ends every process and scope it started, also when it
 * fails; a SIGTERM, SIGINT or SIGHUP to this program is passed to the scenes, which clean up before it exits.
 *
 * Exit: 0 when the side's rule holds (head: every row asked PASS; base: every row asked that is marked baseFails FAIL),
 * 1 otherwise, 2 bad arguments.
 */
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
/** One row per promise. `together`: may run beside the other `together` rows (their scenes share nothing). */
export const ROWS = Object.freeze([
  { n: 1, file: 'row1-lending.mjs', promise: 'memory lending: an idle fixed booking lends to 1 GB builders and a stack waiter', together: true, baseFails: true },
  { n: 2, file: 'row2-full-check-limit.mjs', promise: "full-check's memory limit follows the outer lease grant", together: true, baseFails: true },
  { n: 3, file: 'row3-stall.mjs', promise: 'a busy final run past its time is not stuck; an idle one is', together: true, baseFails: true },
  { n: 4, file: 'row4-no-failed-giveback.mjs', promise: 'a waiter nothing can make room for: no failed give-back, no fix-failed', together: true, baseFails: true },
  { n: 5, file: 'row5-ready-run.mjs', promise: 'no owner prompt after Ready: settings writes logged, refused writes on the end list, the lead answers a cap (story 115.5)', together: false, baseFails: true },
  { n: 6, file: 'row6-red-cut.mjs', promise: 'a red and cut full run reaches a green gate with no second full run; a fix that breaks a cut check is caught (story 116.1)', together: false, baseFails: true },
  { n: 7, file: 'row7-map-reuse.mjs', promise: 'a second full run on the same commit gets no SAEN_MAP_DIR; a newer commit does (story 116.2)', together: false, baseFails: true, needs: 'a low load' },
  { n: 8, file: 'row8-limit-env.mjs', promise: "the full check's command gets SAEN_LIMIT_SECONDS, the run's own limit (story 116.3)", together: false, baseFails: true },
  { n: 9, file: 'row9-key-checks.mjs', promise: 'a screen-file change with a fresh map runs commands.keyChecks (story 116.4)', together: false, baseFails: true },
  { n: 10, file: 'row10-final-least.mjs', promise: 'a final with no --cpu starts with 4 to 7 of 7 free CPUs and holds no builder; the full check waits for its own minimum (story 116.5)', together: false, baseFails: true, needs: '16 CPUs' },
  { n: 11, file: 'row11-stack-reset.mjs', promise: 'a reset of stack B does not wait behind a quiet holder of stack A, and its browser is not hurt (story 116.6, R5b)', together: false, baseFails: true, broker: ['--changes', 'docker'], needs: 'docker, a local busybox/python/node/nginx image, Chromium, Node 22; run inside --changes docker' },
  { n: 12, file: 'row12-epic-unattended.mjs', promise: 'an epic finishes unattended: the real driver, a cap the lead answers, a settings change (story 115.5)', together: false, baseFails: true, paid: true },
  { n: 13, file: 'row13-soak.mjs', promise: 'a 20-minute broker and watchman soak under mixed load: no covered wait over 2 min, no false stall, the idle holder found, no owner entry, a final with no --cpu starts behind a range lease within 2 min, and one beside idle lent room within 2 min with the builder behind it at most 2 min later; over every lease on the machine, in every 10 s sample: the grants within the CPUs less the reserve, each lease within its grant plus 0.5 (20 s windows), no grant the measured room did not cover, no process of a lease outside its scope; a server in a lease\'s scope is data only (the stray-server rule is proven by the unit test, not live) (stories 116.7, 116.12)', together: false, baseFails: true, needs: 'busy cores at most the CPUs less the reserve, 24 CPUs, 30 GB; about 25 minutes' },
  { n: 14, file: 'row14-escaped-browser.mjs', promise: "headless browsers started inside a lease stay in its scope: 0 of their processes outside it (story 116.9)", together: false, baseFails: true, needs: 'user systemd scopes, a session bus, a Chromium or headless shell' },
  { n: 15, file: 'row15-real-room.mjs', promise: 'free CPUs follow the measured busy cores, not the load: a 1-CPU builder that fits the measured room is granted within 2 min under a load above the CPU count (R13e)', together: false, baseFails: true, needs: 'a load above the CPU count with at least 1 CPU of measured room beside the reserve' },
  { n: 16, file: 'row16-installed-watcher.mjs', promise: "only the installed watcher runs passes: another version's copy writes nothing to the shared state folder and prints one line; the installed pass closes an older copy's stray-server item (installed state only, no systemd timer; story 116.14)", together: false, baseFails: true },
  // kit 1.9.7 (Epic 118): P1 to P9 of the epic's proof table; each must fail on the base (1.9.6)
  { n: 17, file: 'row17-review-gate.mjs', promise: 'P1, no full check before the final review: refused with no review record and naming the record command; started after a review, a recorded fix and a test change; an unrecorded code change refused; verify and the pre-push run apply the same rule; the lease shows the review id; a run with no record gets a watchman item (story 118.2, 118.7, 118.13)', together: false, baseFails: true },
  { n: 18, file: 'row18-plan-page.mjs', promise: 'P2, the plan page shows every story: STORY-1.1, 1.2a, 1.2b listed; a STORY-1.3.md it cannot read fails the page and is named (story 118.1)', together: false, baseFails: true },
  { n: 19, file: 'row19-one-gate.mjs', promise: 'P3, one full gate per commit: after a green full-check.mjs run the pre-push hook accepts the pass record and runs nothing; with no record its own run is a broker lease (story 118.2)', together: false, baseFails: true },
  { n: 20, file: 'row20-fail-before.mjs', promise: 'P4, fail-before is honest: a moved file, a split file and a backfill with a mutation patch count; a new helper is brought in; a dropped line, a gutted body or a parse-breaking mutation is refused (story 118.4)', together: false, baseFails: true },
  { n: 21, file: 'row21-free-port.mjs', promise: 'P5, a test inside a lease never takes a held port: 50 concurrent broker.mjs port calls give 50 distinct free ports outside every live block, broker.ports, the ephemeral range and the protected ports (story 118.12)', together: false, baseFails: true },
  { n: 22, file: 'row22-file-times.mjs', promise: 'P6, plans from real times: a full run under a busy-loop neighbour saves its per-file times with the load noted; the planner gives the median of 3; the end report gives plan and real per shard, files over 1.5x, plan stale, split this; batch-check warns (story 118.6)', together: false, baseFails: true, needs: 'user scopes; real load from a busy-loop neighbour' },
  { n: 23, file: 'row23-starved-shards.mjs', promise: 'P7, starved shards are reported: 8 busy 1-CPU shards on a 4-CPU grant report the CPU pressure share and suggest 4 shards; on an 8-CPU grant suggest 8 (story 118.10)', together: false, baseFails: true, needs: 'user scopes, 12 free CPUs' },
  { n: 24, file: 'row24-agent-adopt.mjs', promise: "P8, an agent adopt after one approval: a fixture home's owner answer with the test tarball's sha256 lets the agent's sync write the kit files and log them; a changed byte, another version, no answer, an assistant or subagent line is refused (story 118.11; measured at hook level)", together: false, baseFails: true },
  { n: 25, file: 'row25-prod-reserve.mjs', promise: "P9, prod is kept safe from dev: a CPU-bound stand-in prod service at the reserve size keeps its p95 within 2x idle through a full-load dev run of capped leases; none of the reserve booked; stop-server, the stack doctor and the watchman refuse it; no lease gets its port (story 118.12)", together: false, baseFails: true, needs: 'user scopes, a quiet machine (busy cores at most 4), 52 free CPUs; a fixture home machine file only' },
  // the Mac rows (kit 1.9.6): each scene prints `RESULT: SKIP not a Mac` elsewhere; a default run on macOS takes m1 to m4
  { n: 'm1', file: 'mac1-watchman-launchd.mjs', promise: 'the watchman runs on its own on macOS: install loads a LaunchAgent (a test label), 3 passes in 3 intervals that read the repo, status loaded, uninstall removes it (story 117.2)', together: false, baseFails: true, mac: true, needs: "macOS; it loads a LaunchAgent under a test label into the user's launchd domain and always removes it" },
  { n: 'm2', file: 'mac2-busy-cores.mjs', promise: "the broker sees real CPU use on macOS: with 6 busy loops, status free = CPUs - reserve - busy within 1 CPU of top's figure, source 'busy cores, measured' (story 117.1)", together: false, baseFails: true, mac: true, needs: 'macOS, 8 CPUs' },
  { n: 'm3', file: 'mac3-no-sleep.mjs', promise: "no sleep under an unattended run: the keeper's caffeinate (-w <keeper pid>) holds PreventUserIdleSystemSleep, gone after the run (story 117.3)", together: false, baseFails: true, mac: true, needs: "macOS, the user-level hook entries of the agent lock; no model runs (a stand-in claude)" },
  { n: 'm4', file: 'mac4-soft-limit.mjs', promise: 'a run over its grant is slowed and reported on macOS: a 1-CPU lease of 4 busy loops reniced to 10 within 80 s, a soft-limit event, the watchman lead item at 10 min with --mac-full (story 117.4)', together: false, baseFails: true, mac: true, full: true, needs: 'macOS, 6 CPUs; about 12 minutes with --mac-full' },
  { n: 'm5', file: 'mac5-epic-unattended.mjs', promise: 'an epic finishes unattended on the Mac: row 12 on macOS, PR ready with 0 owner asks; no claim on the base (1.9.5 lets the lead answer a cap too)', together: false, baseFails: false, mac: true, paid: true, needs: "macOS and row 12's needs" },
  // kit 1.9.8 (Epic 119): R1 to R16 of the epic's proof table; each must fail on the base (the 1.9.7 tarball) by showing
  // the bad outcome allowed; every one runs with a fixture home (fixtureEnv) and reports its real-home calls
  { n: 26, file: 'row26-release-checklist.mjs', promise: 'R1, the release checklist: two epics add entries on their integration branches and merge; start, a release-run record, both ticked (record id, owner quote), close writes the version folder; a hand edit makes status exit 1; tick before start refused (story 119.2)', together: false, baseFails: true },
  { n: 27, file: 'row27-epic-pr-gate.mjs', promise: 'R2, the epic PR gate and the full run: pr refused with no entry and with one that misses the route, passed with a covering entry and a green batch check and no full run; full-check start refused on the integration and a scratch branch naming the touched check, started with an owner ruling shown in the lease label, the same quote again refused (stories 119.3, 119.4)', together: false, baseFails: true },
  { n: 28, file: 'row28-release-gate.mjs', promise: "R3, the full run at release: on the default branch after release-checks start and a done release review, the full run is class release and leaves a release-run record; --no-review refused (stories 119.4, 119.2)", together: false, baseFails: true },
  { n: 29, file: 'row29-checklist-locked.mjs', promise: 'R4, the checklist is locked: an Edit, an echo >> and a sed -i of a checklist file refused (also with an agent override); release-checks add through Bash and a Write of docs/releases/1.0.0.md pass (story 119.5)', together: false, baseFails: true },
  { n: 30, file: 'row30-watchman-main-run.mjs', promise: 'R5, the watchman and the main run: one pass opens four incidents, one per release rule, a second opens none; the idle main run starts as a nightly lease, a second tick on the same commit skips, a red run names both merged epics (stories 119.6, 119.7)', together: false, baseFails: true, needs: "the load per CPU under 0.8; run it outside a broker lease: the main run's idle rule divides the load by availableParallelism(), the lease's CPUs inside one" },
  { n: 31, file: 'row31-tight-spec.mjs', promise: 'R6, a tight spec before Ready: a plan with no Risk line, a Done When with no evidence, TBD in Files and a risky story with no break-it list is refused naming all four; the fixed plan passes the spec part (story 119.8)', together: false, baseFails: true },
  { n: 32, file: 'row32-design-attack.mjs', promise: 'R7, the design attack before Ready: refused with no record; passes after start and done with a Fable-tier design-attack hook line; the README commit still passes; one more Done When edit refused (story 119.8)', together: false, baseFails: true },
  { n: 33, file: 'row33-change-after-ready.mjs', promise: 'R8, a change after Ready goes back to the owner: an added Done When line refused by the guard; a changed Files line with the guard off makes the next code commit and story-ready say not approved; a new plan answer lifts both; a tick with evidence passes (story 119.9)', together: false, baseFails: true },
  { n: 34, file: 'row34-lessons.mjs', promise: 'R9, the lessons: sed -i on .saen/broker.mjs in a story worktree and a push of a wip commit to an integration branch refused; a test cannot write the state folder (EACCES); a CI group past 60% of its limit exits 1 (stories 119.5, 119.10; parts 3 and 4 against the v1.9.7 git tree)', together: false, baseFails: true, needs: 'for the base side, --base-tree <the v1.9.7 git tree> (parts 3 and 4)' },
  { n: 35, file: 'row35-product-inputs.mjs', promise: "R10, the product inputs: fail-before's probe stopped at its limit and on SIGTERM as not proven; the builder refusal asks no owner ruling and an owner-named --why is refused; the lock allows a story's judge-file write from the epic tree; story-ready reads the epic tree's token log (stories 119.11, 119.12)", together: false, baseFails: true },
  { n: 36, file: 'row36-worktree-setup.mjs', promise: 'R11, a worktree set up before a check: a new worktree with no node_modules is refused within 10 s naming worktree-setup, starts after it with a clean tree; a .python-version the Python found does not meet is refused naming it (story 119.15)', together: false, baseFails: true },
  { n: 37, file: 'row37-mac-exit-zero.mjs', promise: 'R12, checks exit zero across machines: a platform skip allowed naming the platform and refused for another; a known failure per platform passes; a merge with no map passes with a no-map event and no failure row; a built clashing batch is not a collision (story 119.16)', together: false, baseFails: true },
  { n: 38, file: 'row38-stack-fresh.mjs', promise: "R13, stacks checked fresh: a stale stack is reset before it is handed out; a failed start is one rejection with its line and is rested; status shows the fresh answer; a label with parentheses is accepted (story 119.17)", together: false, baseFails: true },
  { n: 39, file: 'row39-session-notice.mjs', promise: "R14, the session notice and the watchman's alive line: the notice prints in the home and not in a kit repo; status says alive at 4 min and NOT alive at 45 min; a story worktree's SubagentStop leaves it clean and story-ready finds the build token line with models (story 119.18)", together: false, baseFails: true },
  { n: 40, file: 'row40-two-machines.mjs', promise: "R15, two machines and shells: a carried approval counts on home B only after accept typed under a terminal (refused under CLAUDECODE, refused when its quote is edited); fail-before says it ran no file and refuses the zsh-mangled argv naming '{file}'; stop-server stops a gone temp repo's server; the guard takes the lsof kill form (story 119.19)", together: false, baseFails: true, needs: 'script(1) for a pseudo-terminal, lsof' },
  { n: 41, file: 'row41-rereview.mjs', promise: 'R16, a fix pass is re-reviewed: new lines in an untrusted-input path after the final review refuse the PR; a fix-review partly on Sonnet refused, on a Fable-tier model passes; one more line refused and a second start with no ruling refused (story 119.20)', together: false, baseFails: true },
  // kit 1.9.9: its base is the 1.9.8 tarball
  { n: 42, file: 'row42-wip-same-command.mjs', promise: 'a push of an integration or release branch runs as its own command: a text that commits wip and pushes feature/epic-12-x is refused; the same chain pushing a story branch passes; split, the push alone is refused naming the commit (base: the 1.9.8 tarball)', together: false, baseFails: true },
  // the Mac rows of kit 1.9.8: the `mac` parts of R11, R12, R14 and R15; ids stay one digit (rowIds reads `m\d`), so m9
  // is the last Mac row; a SKIP of any kind is NOT MEASURED, never a PASS, and the release waits for a PASS
  { n: 'm6', file: 'mac6-python-first.mjs', promise: 'R11 on the Mac: a stub python3 first on PATH prints an older version; with tools.python unset only a note, with tools.python naming the stub a refusal naming its path and version; no Homebrew Python needed (story 119.15)', together: false, baseFails: true, mac: true, needs: 'macOS; a python3 that answers --version within 20 s; npm (the fixture worktree is set up with npm ci)' },
  { n: 'm7', file: 'mac7-platform-skips.mjs', promise: 'R12 on the Mac: a test listed under darwin in the platform skips is allowed; a merge with an empty map store exits 0 with no failure row (story 119.16)', together: false, baseFails: true, mac: true, needs: 'macOS' },
  { n: 'm8', file: 'mac8-watchman-alive.mjs', promise: "R14 on the Mac: a LaunchAgent under a test label, two passes, then status starts 'watchman: alive' with the next pass within one interval; the session notice prints for the Mac's home (story 119.18)", together: false, baseFails: true, mac: true, needs: "macOS; it loads a LaunchAgent under a test label and always removes it; about 4 minutes" },
  { n: 'm9', file: 'mac9-zsh-stop-server.mjs', promise: "R15 on the Mac: under zsh -c fail-before says it ran no file and refuses the recorded mangled argv naming '{file}'; stop-server stops a scene server through lsof; a carried approval written on another machine counts after the owner types accept outside Claude (story 119.19)", together: false, baseFails: true, mac: true, needs: "macOS, zsh, lsof; the owner at a terminal outside Claude for the carried part (10 minutes)" },
])

/**
 * THE FIXTURE HOME of the 1.9.8 rows (DW-3). fixtureEnv(env) adds to a scene's environment (whose HOME is a folder
 * under the temporary folder) NODE_OPTIONS `--import=<row25-home.mjs>` and SAEN_ROW25_HOME, so every node program of
 * the scene takes that HOME as the user record's home, reads /etc/saen-kit as not there, and has any call on the real
 * home's .claude, .config/saen-kit or .saen-kit refused and logged in <home>/row25-guard.log. realHomeCalls(homes)
 * counts the refused calls in those logs; each scene prints `real home calls: <n>` before its RESULT line, and this
 * runner sums them into `real home: unchanged` (0) or `real home: TOUCHED` (any, or a 1.9.8 row with no such line).
 */
export const GUARD = pathToFileURL(join(HERE, 'row25-home.mjs')).href
export function fixtureEnv(env) {
  if (typeof env.HOME !== 'string' || !env.HOME.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('fixtureEnv: HOME is not a folder under the temporary folder')
  // TMPDIR passes on: the guard acts only for a home under the child's own temporary folder, and on macOS a child
  // with no TMPDIR takes /tmp while the scene's homes are under /var/folders/… (the Mac run of 2026-12-25: the guard
  // was off and m8's hooks.mjs add wrote the owner's real ~/.claude/settings.json).
  return Object.assign(env, { NODE_OPTIONS: `--import=${GUARD}`, SAEN_ROW25_HOME: env.HOME, SAEN_ROW25_TMP: realpathSync(tmpdir()), TMPDIR: env.TMPDIR ?? realpathSync(tmpdir()) })
}
export const realHomeCalls = (homes) => homes.reduce((sum, home) => sum + (existsSync(join(home, 'row25-guard.log'))
  ? readFileSync(join(home, 'row25-guard.log'), 'utf8').split('\n').filter((line) => line.includes('REFUSED-REAL-HOME')).length : 0), 0)
/** The rows that must print `real home calls: <n>`: the rows of 1.9.8 and later. */
export const homeRow = (n) => (typeof n === 'number' && n >= 26) || ['m6', 'm7', 'm8', 'm9'].includes(n)
/** The rows a run takes: the ones asked, else every row but a paid one (real Claude sessions: named with --rows only),
 * and of those the Mac rows on macOS, the others elsewhere. */
export const rowsOf = (asked, platform = process.platform) =>
  ROWS.filter((row) => (asked === null ? !row.paid && Boolean(row.mac) === (platform === 'darwin') : asked.includes(row.n)))
/** A --rows value: numbers and Mac row ids (m1 to m5), e.g. `1,2` or `m1,m2,m3,m4`; null when it does not read. */
export const rowIds = (value) => (/^(\d{1,2}|m\d)(,(\d{1,2}|m\d))*$/.test(value) ? value.split(',').map((one) => (/^\d+$/.test(one) ? Number(one) : one)) : null)

export function argsOf(argv) {
  const asked = { base: null, baseTree: null, rows: null, floorWait: '20', out: join(REPO, '..', 'release-1.9.5', 'proof'), serial: false, list: false, macFull: false }
  for (let at = 0; at < argv.length; at += 1) {
    const [option, value] = [argv[at], argv[at + 1]]
    if (option === '--serial') { asked.serial = true; continue }
    if (option === '--list') { asked.list = true; continue }
    if (option === '--mac-full') { asked.macFull = true; continue }
    if (value === undefined) throw new Error(`${option} needs a value`)
    at += 1
    if (option === '--base') asked.base = realpathSync(value)
    else if (option === '--base-tree') asked.baseTree = realpathSync(value)
    else if (option === '--rows' && rowIds(value) !== null) asked.rows = rowIds(value)
    else if (option === '--floor-wait' && /^\d{1,3}$/.test(value)) asked.floorWait = value
    else if (option === '--out') asked.out = resolve(value)
    else throw new Error(`unknown or bad option ${option}`)
  }
  return asked
}

const children = new Set()
/** Runs one row's scene; resolves to { n, word, figures, log }. */
function runRow(row, side, root, asked) {
  const log = join(asked.out, `row-${row.n}-${side}.log`)
  const script = join(HERE, row.file)
  if (!existsSync(script)) return Promise.resolve({ n: row.n, word: 'NOT MEASURED', figures: `tests/live/${row.file} is not there`, log: null, home: undefined })
  const kit = join(root, 'kit', 'core', '.saen')
  const file = createWriteStream(log, { mode: 0o644 })
  const scene = [script, '--kit', kit, '--side', side, '--floor-wait', asked.floorWait, '--root', root, '--out', asked.out, ...(row.full && asked.macFull ? ['--full'] : [])]
  const args = row.broker ? [join(REPO, '.saen', 'broker.mjs'), 'run', '--class', 'builder', '--cpu', '1-2', '--what', `proof row ${row.n}`, ...row.broker, '--', process.execPath, ...scene] : scene
  file.write(`# row ${row.n}: ${row.promise}\n# side ${side}: ${root}\n# started ${new Date().toISOString()}, node ${process.version}\n# node ${args.join(' ')}\n`)
  return new Promise((done) => {
    let out = ''
    // no PATH folder under the real home's kit or Claude folders: a kit program's PATH lookup would read there (DW-3)
    const real = userInfo().homedir
    const path = String(process.env.PATH ?? '').split(':').filter((dir) => !['.claude', join('.config', 'saen-kit'), '.saen-kit'].some((one) => dir === join(real, one) || dir.startsWith(`${join(real, one)}${sep}`))).join(':')
    const env = { ...process.env, PATH: path, ...(asked.baseTree === null ? {} : { SAEN_PROOF_BASE_TREE: asked.baseTree }) }
    const child = spawn(process.execPath, args, { cwd: REPO, env, stdio: ['ignore', 'pipe', 'pipe'] })
    children.add(child)
    let partial = ''
    const owner = (chunk) => { // `OWNER: ` lines (m9's carried part asks the owner to type at a terminal) go to the screen too
      const lines = (partial + chunk).split('\n')
      partial = lines.pop()
      for (const line of lines) if (line.startsWith('OWNER: ')) process.stdout.write(`row ${row.n}: ${line}\n`)
    }
    child.stdout.on('data', (chunk) => ((out += chunk), file.write(chunk), owner(String(chunk))))
    child.stderr.on('data', (chunk) => file.write(chunk))
    child.on('close', (code, signal) => {
      children.delete(child)
      const result = /^RESULT: (PASS|FAIL|SKIP) (.*)$/m.exec(out.split('\n').filter((line) => line.startsWith('RESULT: ')).at(-1) ?? '')
      const word = result === null ? 'NOT MEASURED' : result[1] === 'SKIP' ? 'NOT MEASURED' : result[1]
      const figures = result === null ? `no RESULT line (exit ${code ?? signal})` : result[1] === 'SKIP' ? `skipped: ${result[2]}` : result[2]
      const calls = [...out.matchAll(/^real home calls: (\d+)$/gm)].map((m) => Number(m[1]))
      // a scene that ran (PASS or FAIL) must have counted its real-home calls; a skip is NOT MEASURED already
      const home = homeRow(row.n) && word !== 'NOT MEASURED' ? (calls.length === 0 ? null : calls.reduce((a, b) => a + b, 0)) : calls.length > 0 ? calls.reduce((a, b) => a + b, 0) || undefined : undefined
      file.end(`# ended ${new Date().toISOString()}, exit ${code ?? signal}\n# ROW ${row.n}: ${word} ${figures}\n`, () => done({ n: row.n, word, figures, log, home }))
    })
  })
}

async function main() {
  let asked
  try { asked = argsOf(process.argv.slice(2)) } catch (error) {
    process.stderr.write(`prove: ${error.message}\nusage: node tests/live/prove.mjs [--base <folder>] [--base-tree <folder>] [--rows <n,n|m1,m2>] [--floor-wait <min>] [--out <folder>] [--serial] [--mac-full] [--list]\n`)
    return 2
  }
  if (asked.list) {
    for (const row of ROWS) {
      const marks = [row.baseFails ? 'fails on the base' : 'no claim on the base', row.paid ? 'paid: only with --rows' : null,
        row.mac ? `a Mac row: ${process.platform === 'darwin' ? 'runs by default here' : 'never run by default here'}` : null, row.full ? '--mac-full: its long part' : null, row.together ? 'runs beside rows 1-4' : null,
        row.broker ? `wrapped: broker.mjs run ${row.broker.join(' ')}` : null, row.needs ? `needs ${row.needs}` : null].filter(Boolean)
      process.stdout.write(`row ${row.n}: tests/live/${row.file}${existsSync(join(HERE, row.file)) ? '' : ' (NOT THERE)'}: ${row.promise} [${marks.join('; ')}]\n`)
    }
    return 0
  }
  const [side, root] = asked.base === null ? ['head', REPO] : ['base', asked.base]
  if (!existsSync(join(root, 'kit', 'core', '.saen', 'broker.mjs'))) return (process.stderr.write(`prove: ${root} has no kit/core/.saen/broker.mjs\n`), 2)
  const rows = rowsOf(asked.rows)
  if (rows.length === 0) return (process.stderr.write(`prove: no row ${asked.rows.join(',')} (rows: ${ROWS.map((row) => row.n).join(',')})\n`), 2)
  mkdirSync(asked.out, { recursive: true })
  for (const row of ROWS.filter((one) => one.paid && !rows.includes(one))) process.stdout.write(`prove: row ${row.n} not asked: it runs real Claude sessions; run it with --rows ${row.n}\n`)
  for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, () => { for (const child of children) child.kill('SIGTERM') }) // the scenes clean up, then end
  process.stdout.write(`prove: ${side} (${root}), rows ${rows.map((row) => row.n).join(',')}, logs in ${asked.out}, ${new Date().toISOString()}\n`)
  const results = []
  const report = (got) => (results.push(got), process.stdout.write(`ROW ${got.n}: ${got.word} ${got.figures}${got.log ? ` (log: ${got.log})` : ''}\n`))
  const together = asked.serial ? [] : rows.filter((row) => row.together)
  await Promise.all(together.map((row) => runRow(row, side, root, asked).then(report)))
  for (const row of rows.filter((one) => !together.includes(one))) report(await runRow(row, side, root, asked))
  const place = (n) => ROWS.findIndex((row) => row.n === n)
  results.sort((a, b) => place(a.n) - place(b.n))
  const failing = side === 'head'
    ? results.filter((got) => got.word !== 'PASS')
    : results.filter((got) => ROWS.find((row) => row.n === got.n)?.baseFails && got.word !== 'FAIL')
  const rule = side === 'head' ? 'every row PASS' : `rows ${rows.filter((row) => row.baseFails).map((row) => row.n).join(',')} FAIL`
  process.stdout.write(failing.length === 0 ? `prove: ${side}: ${rule}: met\n` : `prove: ${side}: ${rule}: NOT met for rows ${failing.map((got) => `${got.n} (${got.word})`).join(', ')}\n`)
  const homes = results.filter((got) => got.home !== undefined)
  const touched = homes.filter((got) => got.home !== 0)
  if (homes.length > 0) process.stdout.write(touched.length === 0 ? `real home: unchanged (0 calls on the real ~/.claude, ~/.config/saen-kit and ~/.saen-kit in rows ${homes.map((got) => got.n).join(',')})\n`
    : `real home: TOUCHED in rows ${touched.map((got) => `${got.n} (${got.home === null ? 'no real home calls line' : `${got.home} calls`})`).join(', ')}\n`)
  return failing.length === 0 && touched.length === 0 ? 0 : 1
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main()
