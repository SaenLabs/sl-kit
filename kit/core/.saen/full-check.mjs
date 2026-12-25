#!/usr/bin/env node
// full-check.mjs: runs the repo's own commands.verifyPr in the background, exactly as HEAD has it, and gives a
// short, truthful result that says whether it passed for one exact commit.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts only git, itself (the runner), /bin/bash with the check and, on macOS, the
// tools run-ledger.mjs names. It changes no check, and decides nothing about a merge or a release.
//
//   node .saen/full-check.mjs start [--story S] [--epic F] [--port P] [--ports N] [--needs N] [--quiet N]
//                                   [--changes N] [--again "<reason>"] [--no-review "<reason>"] [--owner-ruling Q]
//       starts the check for HEAD in the background and prints the run's id (`started: <id>`), or `queued: <id> waits
//       for the broker (<reason>) (queue <k>)` when its lease waits in the broker's line, for any reason: room
//       (`<n> CPUs / <m> GB short`), a name (`stack held by builder '<what>'`) or another; `status` shows the same line.
//       --needs, --quiet, --changes: comma lists of names, as broker.mjs run takes them (broker-names.mjs parseNames);
//       the final lease holds them for the whole check, and `started` records them as `names`. Inside a live lease
//       that does not hold one, start refuses (exit 3) and writes nothing; with SAEN_BROKER=off one stderr line names
//       the names not held. With --quiet docker the runner runs broker-names.mjs watchQuiet while it holds the lease
//   node .saen/full-check.mjs plan [start's options] [--list F]    the dry run (full-check-plan.mjs)
//   node .saen/full-check.mjs wait   [--run ID]    waits for the result, once; never run it in a loop
//   node .saen/full-check.mjs status [--run ID]    the result, `queued` or `running`
//   node .saen/full-check.mjs stop   [--run ID]    asks the runner to stop, waits up to 30 seconds, and says what is left
//   node .saen/full-check.mjs cut    [--run ID]    prints each line the run's cut list holds, escaped, then
//       `cut: <m> files on <commit 12>`; exit 0 with none, 1 with any, or when the run has no result, its cut file was
//       bad or it is another worktree's run (one line)
// Without --run, a command uses this worktree's latest run: the newest one that saved `started` or `queued`.
//
// Exit codes (wait and status): 0 passed, for the commit HEAD is on now, with a clean work tree; 1 any other
// result, also `passed, but not for the current commit` and, for another worktree's run, `passed, but not this
// worktree's run`; 3 refused; 4 running or queued (status only).
// start: 0 the check started, or is queued; 1 an error, or no answer from the runner in 30 seconds; 3 refused.
// stop: 0 nothing from that run is still running; 1 something is, or may be.
// Every command: 2 bad arguments; 3 the system is neither Linux nor macOS, or there is no run to use.
// start also exits 3 when optIn.agentLimits is off in HEAD's settings and checks.pr is off on the default branch
// (opt-in.mjs readDefaultChecks, as the PR rule reads it), either settings are in error, HEAD is detached, the work
// tree is not clean, a merge, rebase, am, cherry-pick or revert (or a series of them) is not finished (work-state.mjs:
// `refused: <line>; finish it, then run again`; the runner checks again before the command), or commands.verifyPr is
// missing, writing nothing; and, before any wait, for --ports over what broker.ports holds in HEAD's settings.
// --ports N (1 to broker.portBlock, at most 64) or block (a whole block, as broker.mjs run): the final lease holds
// those ports of broker.ports for the whole check (broker-ports.mjs), in SAEN_PORTS and SAEN_PORT. --port P: {port}.
// SKIPPED TESTS (skipped-tests.mjs): the command gets SAEN_REPORT_DIR; a run that exited 0 asks commands.skipList
// for its skips; a skip not allowed makes it `failed` (record what `fail`, exit 1). wait and status print the
// `skipped tests: ...` line (the refused names after the others); the skip line names the full-run record.
//
// THE RESULTS, in the order that decides when two fit: refused, cancelled, timed-out, over-memory, failed,
// incomplete, changed, cut, passed (kit 1.8.2 R13: `cut` only for a run that would otherwise have passed). Only the
// check's exit code says whether it passed, never its output.
//   refused      nothing ran: another run could still be going, the total memory limit would be too high, the
//                memory could not be read, or the work tree changed before the command started
//   cancelled    `stop`, or another SIGTERM, reached the runner
//   timed-out    the time limit was reached: fullCheck.timeoutMinutes times the scale (full-check-time.mjs)
//   over-memory  the memory limit was reached, or the memory could not be measured 5 times in a row
//   failed       the command exited with another code than 0, was ended by a signal, or could not start
//   incomplete   something was left running in its group, a git command failed at the end, the cut file is bad
//                (full-check-time.mjs readCut), or the runner is gone with no result
//   changed      the command exited 0, but HEAD, the tree or the clean state is not as it was at the start
//   cut          the command exited 0, nothing above fits, and it wrote lines to its cut file (SAEN_CUT_FILE): files
//                or groups a time limit cut. wait and status name them: `cut: <m> files (node .saen/full-check.mjs
//                cut --run <id>)`
// THE CHECK RECORD (kit 1.8.2, R14 M2): before it saves the result, the runner appends the run's `full-run` record to
// the check-record store (full-check-results.mjs appendRunRecord), the only full-run evidence the PR rule trusts.
// A cancelled or timed-out run's signal is SIGTERM, an over-memory one's SIGKILL (STOP_SIGNAL). Its epic is --epic,
// else the one HEAD's branch names (integrationBranch); with none, or a store that refuses it, the result keeps why
// as `recordNotWritten` (`check record: not written (<why>)`). A refused run writes none.
// The runner saves each result once (saveOnce), never replaced. A good cut file's lines are saved in the result as
// `cut: [<lines>]` whatever the result (a failed run keeps them), `cut: null` when the file was bad.
//
// WITH commands.unitAll SET (kit 1.8.5; full-check-results.mjs): start refuses until the unit parts of the batch check
// are green on this commit, and inside a lease with too few CPUs; the run waits for fullCheck.minShards x cpuPerShard CPUs;
// start also refuses while re-runs can carry the epic's newest full run to HEAD; `--again "<reason>"` (10 to 300
// printable characters) starts one anyway, logged (require-lease.mjs); the command gets SAEN_SHARDS, SAEN_KEEP_GOING,
// SAEN_MAP_DIR (none, an inherited one removed, if a saved map is of this code: `map: kept from <commit>`),
// SAEN_RUN_DIR and SAEN_COMPLETE_FILE; a red run's failed checks are saved, and wait and status print each. Not set:
// none of this.
//
// THE REVIEW RULE (1.9.7, review-gate.mjs via full-check-results.mjs planOf): on an epic's integration branch start
// refuses (exit 3) a commit no done final review covers, unless `--no-review "<reason>"`. THE FULL-RUN RULE (1.9.8,
// full-run-rule.mjs planOf around it): a default tip, a release start or `--owner-ruling "<quote>"`. Labels: there.
//
// KIT 1.8.8 (owed.mjs): start refuses (exit 3) a Node outside the repo's .nvmrc or engines.node first, and prints one
// `plan:` line (planned time, CPUs, shards) before the runner starts; a failed run that ended in under 10 s with exit
// 1 or 127 gets the line `hint: check \`node --version\``.
//
// THE TIME LIMIT (full-check-time.mjs): once the lease is granted, the runner reads the load and the grant once and
// saves `started` with `scale`, `limitMinutes`, `load`, `grantCpus` (and `scaleWhy` when a part counted as 1).
// The command gets SAEN_TIME_SCALE, SAEN_DEADLINE, SAEN_LIMIT_SECONDS (the whole limit, smoke included), SAEN_CUT_FILE
// (<run folder>/cut.txt), over 1.2 SAEN_LOADED=1, and SAEN_TIMES_FILE (file-times.mjs; closeRun saves the times).
//
// CLEAN: `git status --porcelain=v2 --untracked-files=all --ignore-submodules=none` prints nothing, every file in
// `git ls-files -v` has the tag H (none assume-unchanged or skip-worktree), and every git command worked. git runs
// with no hooks, file monitor or untracked cache, and ignores outside GIT_* values (opt-in.mjs openRepo,
// SAFE_GIT, gitEnv). The kit's own token log is not counted (work-state.mjs treeClean).
//
// THE RUNNER is this script, started by `start` in a new session, so it leads its own process group. It saves its
// record, checks this worktree's other runs and the total memory limit, takes its `final` lease (finalLease; it waits
// in the broker's line, saving `queued` with its place; `start` prints a `noLease` reason; a SIGTERM while it waits
// saves `cancelled`; a broker cancel, exit 4, is a refusal, never a run outside; INSIDE A LEASE, SAEN_LEASE naming a
// live lease of this user, it takes none, runs within that grant and `start` says so on stderr; when that lease ends
// while the check runs (two failed reads of its grant a second apart, N5), the check is stopped as `cancelled`: start
// it outside `broker.mjs run`), checks again that the tree is clean and on the same commit, saves `started` (with
// the lease id, or null; inside a lease, `within` with its id), and only then runs the command with /bin/bash -c in
// the top folder, in its own group, with the environment `start` was given, SAEN_LEASE, SAEN_CPUS, SAEN_MEM_GB and
// SAEN_PROGRESS_FILE (<state>/progress/<lease>.txt, broker-log.mjs progressFile), and no input. It frees its
// lease once the group is stopped. PROGRESS: one line in that file, `full check <run id>: <state>`, written only when
// the state changes (`queued`, in its waiting entry's file, whose id the lease takes; `running`; the result), never
// on a timer. The environment is never saved; the output goes to the run's log (0600), which no command prints. At
// the end, run-ledger.mjs's stopMembers stops what is left in the group but the runner: SIGTERM, up to 10 s, never a
// standing service, SIGKILL only over the memory limit (`force`).
//
// THE MEMORY LIMIT, for the group without the runner. M is the smaller of the computer's memory and (Linux) the
// smallest memory.max on the runner's cgroup path. The limit is fullCheck.memoryMaxGb, at most three quarters of M,
// or half of M when not set; then, inside an outer lease asked with --mem, at least leaseLimit's. start prints its
// source; an over-memory stop's why names the booking and the free memory. A reading adds up RSS (/proc/<pid>/statm;
// macOS /bin/ps); on Linux one over the limit is taken again as PSS (smaps_rollup), and only that counts. THE TOTAL:
// the limits of every check that could still be going, for this user in any repo, plus this one's (counted at most
// that), may not be more than three quarters of M. One whose limit is unknown counts as half of M; one whose
// record is good but whose runner or group cannot be read, as the larger of its limit and half.
//
// WHERE: checks/<repo id>/<run id>/ in run-ledger.mjs's state folder (SAEN_STATE_DIR in tests only). The repo id is
// a hash of run-ledger.mjs's repoPath; a run id starts with a hash of the worktree's top. Nothing deletes a run.
//
// THE TEMP FOLDER. When the check's temp folder ($TMPDIR, else /tmp) is on tmpfs or ramfs (memory), the check gets
// TMPDIR=saen-kit/tmp/<run id> in the user's cache folder ($XDG_CACHE_HOME when a full path, else $HOME/.cache, else
// the user record's home/.cache; 0700), made just before `started`, which records it as `tmp`; only when that folder
// is known to be on disk and outside the kit's state folder (run-ledger.mjs refuses temp paths there), else
// `started` says why in `tmpKept`. The runner removes it once the group is stopped, before the result; one it cannot
// remove is named in the result's why. parallel-suite.mjs's folders follow TMPDIR.
//
// saveOnce sets the umask to 0 for a moment: so this script uses only sync file functions and starts nothing
// meanwhile (run-ledger.mjs checkUmask).
//
// Importing this file runs nothing. It exports SYSTEM, main, memoryLimit, leaseLimit, decide, outerEnded, diskTemp,
// cacheFolder, insideFolder for its tests, and checksGoing(system), read-only, for workers.mjs: each run of any repo
// that could still be going ('yes') or cannot be read ('unreadable'), as { repoId, runId, start, going }; start: the
// ms its runner saved (`started`, else its record), or null. It throws when the state folder or a run list is unread.
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { closeSync, constants, existsSync, lstatSync, mkdirSync, openSync, realpathSync, rmSync, statfsSync, writeSync } from 'node:fs'
import { devNull } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { progressFile } from './broker-log.mjs'
import * as NAMES from './broker-names.mjs'
import * as PORTS from './broker-ports.mjs'
import { startedFrom } from './broker-run.mjs'
import { acquire, grantOf, release, snapshot as brokerSnapshot, SYSTEM as BROKER_SYSTEM } from './broker.mjs'
import { append as appendCheckRecord, read as readCheckRecords, SYSTEM as RECORDS_SYSTEM } from './check-records.mjs'
import { timesEnv } from './file-times.mjs'
import * as FIRST from './full-check-plan.mjs'
import * as AROUND from './full-check-results.mjs'
import * as RULE from './full-run-rule.mjs'
import { limitOf, makeCut, readCut, scaleOf, timeEnv, timeSettingsOf } from './full-check-time.mjs'
import { gitEnv, openRepo, readCommitSettings, readDefaultChecks, SAFE_GIT } from './opt-in.mjs'
import { fullPlan, nodeCheck, nodeHint } from './owed.mjs'
import { lessProd } from './prod-guard.mjs'
import { groupMembers, identity, openState, repoPath, safeText, saveOnce, stopMembers } from './run-ledger.mjs'
import { closeSkips, skipCheck } from './skipped-tests.mjs'
import { treeClean, workState } from './work-state.mjs'

const NAME = 'full-check'
// run-ledger.mjs's rule for a story id, which it does not export
const STORY = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/
const PORT = /^[1-9][0-9]{0,4}$/
const EPIC_FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/ // as check-records.mjs takes an epic folder
const RUN_ID = /^w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8}$/
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/
const AGAIN = /^[^\p{C}\p{Zl}\p{Zp}]{10,300}$/u // the reason of --again: printable
const RESULTS = ['refused', 'cancelled', 'timed-out', 'over-memory', 'failed', 'cut', 'incomplete', 'changed', 'passed']
const GIB = 2 ** 30
const ANSWER_WAIT_MS = 30_000
const STOP_WAIT_MS = 30_000
const POLL_MS = 100
const READ_EVERY_MS = 1000
const FAILED_READINGS = 5
const GIT_TIMEOUT_MS = 60_000
const MAX_GIT_BYTES = 256 * 1024 * 1024
const MAX_LINES = 12
const MAX_NAMED = 5
const SUMMARY = /^(?:skipped tests|skip line): / // a skip verdict's lines that wait and status print among the others
const USAGE = [
  'usage: node .saen/full-check.mjs start [--story S] [--epic F] [--port P] [--ports N] [--needs N] [--quiet N]',
  '                                        [--changes N] [--again "<reason>"] [--no-review "<reason>"] [--owner-ruling "<quote>"]',
  '       node .saen/full-check.mjs plan [the options of start] [--list F]',
  '       node .saen/full-check.mjs wait|status|stop|cut [--run ID]',
].join('\n')
const KINDS = ['needs', 'quiet', 'changes']
const MEMORY_FS = [0x01021994, 0x858458f6] // statfs types: tmpfs, ramfs
const GIT_CONFIG = [`core.hooksPath=${devNull}`, 'core.fsmonitor=false', 'core.untrackedCache=false'].flatMap((c) => ['-c', c])

// ── the system ──

const SCRIPT = fileURLToPath(import.meta.url)

/**
 * broker.mjs's system (run-ledger.mjs's within it), and what this script needs besides. A test passes its own as a
 * function argument; nothing else can swap it: no option, variable or setting.
 */
export const SYSTEM = Object.freeze({
  ...BROKER_SYSTEM,
  minuteMs: 60_000, // the unit of fullCheck.timeoutMinutes
  /** A test's { timeScale, maxScale } in place of HEAD's fullCheck values (full-check-time.mjs); null: HEAD's. */
  fullCheckTime: null,
  gib: GIB, // the unit of fullCheck.memoryMaxGb
  wall: () => Date.now(),
  /** A file's or folder's last change, in ms, without following a link; null when it cannot be read. */
  changedAt: (path) => {
    try {
      return lstatSync(path).mtimeMs
    } catch {
      return null
    }
  },
  /** Runs git, and gives { ok, stdout, stderr }; never throws. */
  git: (top, args) => {
    const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...GIT_CONFIG, ...args], {
      cwd: top,
      env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: MAX_GIT_BYTES,
    })
    const ok = !ran.error && ran.status === 0
    return { ok, status: ran.error ? null : ran.status, stdout: ran.stdout ?? Buffer.alloc(0), stderr: ran.stderr ?? Buffer.alloc(0) }
  },
  /** Starts the runner in a new session, so in its own group, with this process's environment. Its PID, or undefined. */
  startRunner: (args, cwd) => {
    try {
      const child = spawn(process.execPath, [SCRIPT, '_runner', ...args], { cwd, detached: true, stdio: 'ignore' })
      child.on('error', () => {})
      child.unref()
      return child.pid
    } catch {
      return undefined
    }
  },
  /** Starts the check in the caller's group, with `env` (this process's by default). { pid, ended }: ended gives
   * { code, signal, error }. */
  startCheck: (command, cwd, output, env = process.env) => {
    let child
    try {
      child = spawn('/bin/bash', ['-c', command], { cwd, env, detached: false, shell: false, stdio: ['ignore', output, output] })
    } catch {
      return { pid: undefined, ended: Promise.resolve({ code: null, signal: null, error: true }) }
    }
    const ended = new Promise((done) => {
      child.on('error', () => done({ code: null, signal: null, error: true }))
      child.on('exit', (code, signal) => done({ code, signal, error: false }))
    })
    child.unref()
    return { pid: child.pid, ended }
  },
  /** Adds the full run's record to the check-record store of the repo at `top` (check-records.mjs append); throws why not. */
  appendRecord: (record, top, system) => appendCheckRecord(record, { ...RECORDS_SYSTEM, stateDir: system.stateDir, cwd: () => top }),
  /** Calls `act` on each SIGTERM that reaches this process. */
  onStop: (act) => process.on('SIGTERM', act),
  /** Whether a folder is on tmpfs or ramfs: true, false, or null when it cannot be read. False off Linux. */
  inMemory: (path) => {
    if (process.platform !== 'linux') return false
    try {
      return MEMORY_FS.includes(statfsSync(path).type)
    } catch {
      return null
    }
  },
})

// ── small helpers ──

/** What fn returns, or `otherwise` when it throws. */
const attemptOr = (fn, otherwise) => { try { return fn() } catch { return otherwise } } // prettier-ignore
const ignoredLease = 'SAEN_LEASE names no live lease of this user; it is ignored'
const isPid = (value) => Number.isSafeInteger(value) && value > 1 && value < 2 ** 31
const isText = (value) => typeof value === 'string' && value !== ''
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const sameProcess = (a, b) => a.pid === b.pid && a.bootId === b.bootId && a.start === b.start
const isIdentity = (value) =>
  isPid(value?.pid) && isPid(value.group) && isText(value.bootId) && isText(value.start) && Number.isSafeInteger(value.uid)
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(why)
}

// ── git: the commit and the clean state ──

/** The repo of the working folder (opt-in.mjs chooses it). Throws unless git agrees. */
function findTop(cwd) {
  const { ok, error, top } = openRepo(cwd)
  if (ok !== true || !isText(top) || !isAbsolute(top)) throw new Error(error || 'the repo cannot be read')
  return top
}

/** { commit, tree, branch }: branch is false when HEAD is detached. Throws when git cannot say. */
function readHead(system, top) {
  // --verify takes one name only; without it, a name that cannot be read makes git exit with an error too (and
  // --end-of-options would be printed back; both names here are fixed)
  const ran = system.git(top, ['rev-parse', 'HEAD^{commit}', 'HEAD^{tree}'])
  const match = ran.ok ? /^([0-9a-f]{40,64})\n([0-9a-f]{40,64})\n$/.exec(ran.stdout.toString('latin1')) : null
  if (match === null || !COMMIT.test(match[1])) throw new Error('git cannot read HEAD')
  const branch = system.git(top, ['symbolic-ref', '-q', 'HEAD'])
  if (!branch.ok && branch.status !== 1) throw new Error('git cannot say whether HEAD is on a branch')
  return { commit: match[1], tree: match[2], branch: branch.ok }
}

/** 'clean', 'not clean' or 'cannot read'. See CLEAN at the top of this file. */
function cleanState(system, top) {
  const clean = treeClean(top, system) // work-state.mjs: the token log is excused
  return clean === null ? 'cannot read' : clean ? 'clean' : 'not clean'
}

/** HEAD, its tree and the clean state now: { commit, tree, clean }, or null when git cannot tell. */
function snapshot(system, top) {
  try {
    const head = readHead(system, top)
    const clean = cleanState(system, top)
    return clean === 'cannot read' ? null : { commit: head.commit, tree: head.tree, clean: clean === 'clean', branch: head.branch }
  } catch {
    return null
  }
}

/** One commit's commands.verifyPr, byte for byte, or null when it has none. Throws when it cannot be read. */
function readCommand(system, top, commit) {
  const ran = system.git(top, ['cat-file', 'blob', `${commit}:.saen/process.json`])
  if (!ran.ok) throw new Refusal('HEAD has no .saen/process.json that can be read')
  let value
  try {
    value = JSON.parse(utf8(ran.stdout))
  } catch {
    refuse("HEAD's .saen/process.json is not valid JSON")
  }
  const command = value?.commands?.verifyPr
  return typeof command === 'string' && command.trim() !== '' ? command : null
}

/** The command with its placeholders filled in. Refuses when one is needed and not given. */
function fill(command, { story, port }) {
  if (command.includes('{story}') && story === undefined) refuse('commands.verifyPr needs --story')
  if (command.includes('{port}') && port === undefined) refuse('commands.verifyPr needs --port')
  return command.replaceAll('{story}', story ?? '{story}').replaceAll('{port}', port === undefined ? '{port}' : String(port))
}

/** One commit's settings, checked: refuses when in error, or agentLimits is off and the default's checks.pr too. */
function commitSettings(commit, top) {
  const { ok, errors, settings } = readCommitSettings(commit, top)
  if (ok !== true) refuse(`the settings in HEAD are in error: ${errors[0] ?? 'unknown'}`)
  if (settings.optIn.agentLimits === true) return settings
  const { checks, error } = readDefaultChecks(top)
  if (error !== undefined) refuse(`the default branch's settings are in error: ${safeText(error).slice(0, 300)}`)
  if (checks.pr !== true) refuse('optIn.agentLimits is off in HEAD and checks.pr is off on the default branch')
  return settings
}

// ── memory ──

/** The computer's memory in bytes, or null. */
function computerMemory(system) {
  try {
    if (system.platform === 'darwin') {
      const text = system.tool('/usr/sbin/sysctl', ['-n', 'hw.memsize'])?.text ?? ''
      return /^\d+\n$/.test(text) ? Number(text) : null
    }
    const match = /^MemTotal: +(\d+) kB$/m.exec(system.readFile('/proc/meminfo').toString('latin1'))
    return match ? Number(match[1]) * 1024 : null
  } catch {
    return null
  }
}

/** Linux: the smallest memory.max on this process's cgroup path; Infinity when none is set; null when unreadable. */
function cgroupMemory(system) {
  if (system.platform !== 'linux') return Infinity
  let path
  try {
    const lines = system.readFile('/proc/self/cgroup').toString('latin1').split('\n')
    const line = lines.find((one) => one.startsWith('0::'))
    if (line === undefined) return Infinity // cgroup v1 only: there is no limit that this script can read
    path = line.slice(3)
    if (!path.startsWith('/') || path.split('/').includes('..')) return null
  } catch {
    return null
  }
  let smallest = Infinity
  for (let folder = path; ; folder = dirname(folder)) {
    if (folder !== '/') {
      let text
      try {
        text = system.readFile(join('/sys/fs/cgroup', folder, 'memory.max')).toString('latin1')
      } catch (error) {
        if (error?.code !== 'ENOENT') return null
        text = 'max\n'
      }
      if (/^\d+\n$/.test(text)) smallest = Math.min(smallest, Number(text))
      else if (text !== 'max\n') return null
    }
    if (folder === '/') return smallest
  }
}

/**
 * The memory limit in bytes: `gb` (in units of `gib`), lowered to three quarters of M when higher; half of M when
 * `gb` is null. M is the smaller of the two figures.
 */
export function memoryLimit(gb, computer, cgroup, gib = GIB) {
  const most = Math.floor((Math.min(computer, cgroup) * 3) / 4)
  if (gb === null) return { bytes: Math.floor(Math.min(computer, cgroup) / 2), lowered: false }
  return gb * gib > most ? { bytes: most, lowered: true } : { bytes: gb * gib, lowered: false }
}

/** 114.3: `base` raised to an outer lease's --mem grant less max(1 GB, 10%), at most 3/4 of computer, cgroup - 1 GB. */
export function leaseLimit(base, entry, computer, cgroup) {
  const [g, mem] = [(entry?.mem?.grant ?? 0) * GIB, entry?.mem ?? {}]
  const up = Math.floor(Math.min(g - Math.max(GIB, g / 10), (computer * 3) / 4, cgroup - GIB))
  const asked = entry?.memCap === true || mem.min > 1 || mem.max > 4 // else the 1-4 GB default
  return asked && up > base.bytes ? { bytes: up, lowered: false, from: `lease grant (${mem.grant} GB of lease ${entry.id})` } : base
}
const gbOf = (bytes) => `${(bytes / GIB).toFixed(2)} GB`

/** Linux: bytes per page, from this process's own two figures for the same memory; null when unclear. */
function pageSize(system) {
  try {
    const pages = Number(system.readFile('/proc/self/statm').toString('latin1').split(' ')[1])
    const kb = Number(/^VmRSS:\s+(\d+) kB$/m.exec(system.readFile('/proc/self/status').toString('latin1'))?.[1])
    const ratio = (kb * 1024) / pages
    return [4096, 16384, 65536].find((size) => Math.abs(ratio - size) / size < 0.25) ?? null
  } catch {
    return null
  }
}

/** One member's memory in bytes: a number, 'gone', or null when it cannot be read. */
function linuxMemory(pid, file, system, page) {
  let text
  try {
    text = system.readFile(`/proc/${pid}/${file}`).toString('latin1')
  } catch (error) {
    return error?.code === 'ENOENT' || error?.code === 'ESRCH' ? 'gone' : null
  }
  if (file === 'statm') {
    const resident = /^\d+ (\d+) /.exec(text)?.[1]
    return resident === undefined || page === null ? null : Number(resident) * page
  }
  const pss = /^Pss: +(\d+) kB$/m.exec(text)?.[1]
  return pss === undefined ? null : Number(pss) * 1024
}

/**
 * One reading of the group's memory without the runner: { ok: true, bytes, pss } or { ok: false }. A member that
 * is gone counts as 0. A member that cannot be measured fails the reading only when it is still the same process.
 */
function measure(runner, limit, system, page) {
  const listed = groupMembers(runner.group, system)
  if (listed.is !== 'read') return { ok: false }
  const members = listed.members.filter(({ pid }) => pid !== runner.pid)
  const stillThere = (member) => {
    const again = identity(member.pid, system)
    return again.is !== 'gone' && !(again.is === 'running' && !sameProcess(again, member))
  }
  const sizes = new Map()
  if (system.platform === 'darwin') {
    const text = system.tool('/bin/ps', ['-A', '-o', 'pid=', '-o', 'rss='])?.text
    if (text === undefined) return { ok: false }
    for (const line of text.split('\n')) {
      const match = /^ *(\d+) +(\d+) *$/.exec(line)
      if (match) sizes.set(Number(match[1]), Number(match[2]) * 1024)
    }
  }
  const read = (member, file) => {
    const size = system.platform === 'darwin' ? (sizes.get(member.pid) ?? 'gone') : linuxMemory(member.pid, file, system, page)
    if (size === 'gone') return 0
    if (size === null) return stillThere(member) ? null : 0
    return size
  }
  const rss = members.map((member) => read(member, 'statm'))
  if (rss.includes(null)) return { ok: false }
  const total = rss.reduce((a, b) => a + b, 0)
  if (total <= limit || system.platform === 'darwin') return { ok: true, bytes: total, pss: false }
  // RSS counts shared memory once for each member: only PSS counts
  const pss = members.map((member, i) => read(member, 'smaps_rollup') ?? rss[i])
  return { ok: true, bytes: pss.reduce((a, b) => a + b, 0), pss: true }
}

// ── the state folder ──

const runFolder = (repoId, runId) => `checks/${repoId}/${runId}`
const worktreeOf = (top) => `w${sha256(top).slice(0, 12)}`

function newRunId(top, system) {
  const time = new Date(system.wall()).toISOString().replace(/[-:.Z]/g, '').replace(/^(\d{8}T\d{9}).*$/, '$1')
  return `${worktreeOf(top)}-${time}-${randomBytes(4).toString('hex')}`
}

/** A JSON file of the state folder: the value, 'missing', or 'bad' when it cannot be read or is not JSON. */
function readJson(state, name) {
  try {
    const bytes = state.read(name)
    return bytes === null ? 'missing' : JSON.parse(utf8(bytes))
  } catch {
    return 'bad'
  }
}

const isRecord = (value, repoId, runId) =>
  value?.id === runId &&
  value.repoId === repoId &&
  isText(value.top) &&
  runId.startsWith(`${worktreeOf(value.top)}-`) &&
  COMMIT.test(value.commit ?? '') &&
  /^[0-9a-f]{40,64}$/.test(value.tree ?? '') &&
  /^[0-9a-f]{64}$/.test(value.commandHash ?? '') &&
  Number.isSafeInteger(value.timeoutMinutes) &&
  isIdentity(value.runner) &&
  value.runner.group === value.runner.pid &&
  (value.memoryLimit === null || (Number.isSafeInteger(value.memoryLimit) && value.memoryLimit > 0)) &&
  Number.isFinite(value.at)

const isResult = (value, runId) =>
  value?.id === runId &&
  RESULTS.includes(value.state) &&
  (value.left === null || (Array.isArray(value.left) && value.left.every(isIdentity))) &&
  Number.isFinite(value.seconds ?? 0) &&
  (value.cut === undefined || value.cut === null || (Array.isArray(value.cut) && value.cut.every(isText)))

/** The run's files: { id, folder, path, record, started, result }, each 'missing', 'bad' or the value. */
function readRun(state, repoId, runId) {
  const folder = runFolder(repoId, runId)
  const record = readJson(state, `${folder}/record`)
  const started = readJson(state, `${folder}/started`)
  const result = readJson(state, `${folder}/result`)
  const queued = readJson(state, `${folder}/queued`)
  return {
    id: runId,
    folder,
    path: join(state.path, folder),
    record: record === 'missing' || isRecord(record, repoId, runId) ? record : 'bad',
    started: started === 'missing' || (started?.id === runId && Number.isFinite(started.at)) ? started : 'bad',
    result: result === 'missing' || isResult(result, runId) ? result : 'bad',
    queued: queued?.id === runId && Number.isFinite(queued.at) && Number.isSafeInteger(queued.queue) && (queued.why === undefined || isText(queued.why)) ? queued : null,
  }
}

/** The names in one folder of the state folder; [] when it is missing. Throws when it cannot be read. */
function listFolder(state, system, name) {
  try {
    return system.readDir(join(state.path, name)).filter((one) => typeof one === 'string')
  } catch (error) {
    if (error?.code === 'ENOENT') return []
    throw new Error(`the list of runs cannot be read: ${name}`)
  }
}

/** Every run of one repo, or of every repo; a name that is not a run id is skipped. */
function listRuns(state, system, repoId) {
  const repos = repoId ? [repoId] : listFolder(state, system, 'checks').filter((one) => /^[0-9a-f]{64}$/.test(one))
  return repos.flatMap((one) =>
    listFolder(state, system, `checks/${one}`)
      .filter((id) => RUN_ID.test(id))
      .map((id) => ({ ...readRun(state, one, id), repoId: one })),
  )
}

/** The boot time in ms, or null. */
function bootTime(system) {
  try {
    if (system.platform === 'darwin') {
      const sec = /\bsec = (\d+)\b/.exec(system.tool('/usr/sbin/sysctl', ['-n', 'kern.boottime'])?.text ?? '')?.[1]
      return sec === undefined ? null : Number(sec) * 1000
    }
    const sec = /^btime (\d+)$/m.exec(system.readFile('/proc/stat').toString('latin1'))?.[1]
    return sec === undefined ? null : Number(sec) * 1000
  } catch {
    return null
  }
}

/** 'alive', 'gone' or 'cannot read', for one recorded identity. */
function aliveness(recorded, system) {
  const now = identity(recorded.pid, system)
  if (now.is === 'cannot read') return 'cannot read'
  if (now.is === 'gone' || now.bootId !== recorded.bootId) return 'gone'
  return sameProcess(now, recorded) ? 'alive' : 'gone'
}

/**
 * What is still in a run's group, without the runner: { is: 'empty' }, { is: 'members', members }, or
 * { is: 'cannot read' }. A group whose number now belongs to another leader, or that was before a restart, is empty.
 */
function groupLeft(runner, system) {
  const leader = identity(runner.group, system)
  if (leader.is === 'cannot read') return { is: 'cannot read' }
  if (leader.is === 'running' && (leader.bootId !== runner.bootId || !sameProcess(leader, runner))) return { is: 'empty' }
  // after a restart, nothing of the group can be left
  const self = identity(system.pid, system)
  if (self.is !== 'running') return { is: 'cannot read' }
  if (self.bootId !== runner.bootId) return { is: 'empty' }
  const listed = groupMembers(runner.group, system)
  if (listed.is !== 'read') return { is: 'cannot read' }
  const members = listed.members.filter(({ pid }) => pid !== runner.pid && pid !== system.pid)
  return members.length === 0 ? { is: 'empty' } : { is: 'members', members }
}

/**
 * Whether a run could still be going: 'no', 'yes', or 'unreadable' (its record or group cannot be read). A folder
 * last changed before this computer started holds nothing that can still be going.
 */
function couldBeGoing(run, system, boot) {
  const old = () => {
    const changed = system.changedAt(run.path)
    return boot !== null && changed !== null && changed < boot
  }
  if (run.record === 'bad' || run.record === 'missing' || run.result === 'bad') return old() ? 'no' : 'unreadable'
  const { runner } = run.record
  if (run.result !== 'missing') {
    if (run.result.left === null) {
      const left = groupLeft(runner, system)
      return left.is === 'empty' ? 'no' : left.is === 'members' ? 'yes' : 'unreadable'
    }
    const states = run.result.left.map((one) => aliveness(one, system))
    if (states.includes('alive')) return 'yes'
    return states.includes('cannot read') ? 'unreadable' : 'no'
  }
  const state = aliveness(runner, system)
  if (state === 'alive') return 'yes'
  if (state === 'cannot read') return 'unreadable'
  const left = groupLeft(runner, system)
  return left.is === 'empty' ? 'no' : left.is === 'members' ? 'yes' : 'unreadable'
}

/** Every run of every repo that could still be going or cannot be read. Read-only; see the top of this file. */
export function checksGoing(system = SYSTEM) {
  const state = openState(system)
  const boot = bootTime(system)
  const going = []
  for (const run of listRuns(state, system)) {
    const is = couldBeGoing(run, system, boot)
    if (is === 'no') continue
    const at = [run.started, run.record].find((one) => one !== 'missing' && one !== 'bad' && Number.isFinite(one?.at))?.at
    going.push({ repoId: run.repoId, runId: run.id, start: at ?? null, going: is })
  }
  return going
}

// ── the result ──

/**
 * The result, from what happened. The first that fits, in the order at the top of this file.
 * `facts`: { refused, stop: 'cancelled'|'timed-out'|'over-memory'|null, exit: { code, signal, error } or null,
 * left: identities or null, gitFailed, same, cut: the cut file's lines, or null when it was bad }.
 */
export function decide({ refused, stop, exit, left, gitFailed, same, cut = [], skips = null }) {
  if (refused) return 'refused'
  if (stop === 'cancelled' || stop === 'timed-out' || stop === 'over-memory') return stop
  if (exit === null || exit.error || exit.signal !== null || exit.code !== 0 || skips === 'refused') return 'failed'
  if (cut === null || left === null || left.length > 0 || gitFailed) return 'incomplete'
  if (same !== true) return 'changed'
  // R13 M1: `cut` only where the run would otherwise have passed, so it never hides `incomplete` or `changed`
  return Array.isArray(cut) && cut.length > 0 ? 'cut' : 'passed'
}

const exitCodeOf = (state) => ({ passed: 0, refused: 3, running: 4, queued: 4 })[state] ?? 1
const going = (word) => word === 'running' || word === 'queued'
/** What a queued run waits for, as start prints it and status shows it. */
const waitsFor = (queued) => `waits for the broker${queued.why === undefined ? '' : ` (${queued.why})`} (queue ${queued.queue})`
/** The names as options: `--needs stack, --quiet docker`. */
const optionsOf = (names) => KINDS.flatMap((kind) => (names?.[kind] ?? []).map((name) => `--${kind} ${name}`))

/**
 * N5: whether the lease a check runs within has ended: two failed grantOf reads READ_EVERY_MS apart. One failed read
 * alone (a read race with a lease file being rewritten) is not enough.
 */
export async function outerEnded(id, system) {
  for (let read = 0; read < 2; read += 1) {
    if (read > 0) await system.sleep(READ_EVERY_MS)
    if (attemptOr(() => grantOf(id, system), null) !== null) return false
  }
  return true
}

/** The runner's progress: writes `full check <run id>: <state>` to the file, only when the state changes; never throws. */
function progressOf(runId) {
  let [path, last] = [null, null]
  const write = (state) => {
    if (path === null || state === last) return
    last = state
    let fd
    try {
      fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600)
      writeSync(fd, `full check ${runId}: ${state}\n`)
    } catch {
      // progress is a help to the idle watch, never a reason to fail the check
    } finally {
      if (fd !== undefined) attemptOr(() => closeSync(fd), null)
    }
  }
  return { write, to: (id, system) => { path = id === null ? null : attemptOr(() => progressFile(id, system), null) }, path: () => path } // prettier-ignore
}

// ── the runner ──

/**
 * The runner's `final` lease, named by the run id. With L the memory limit in GB: the CPUs of classRange('final') (as
 * acquire() gives a spec without cpu, 110.12), memory from 2 GB (L when less) up to a quarter of L, at least 4 GB and
 * at most L; `ports` when asked; no scope. It waits in the broker's line. null with SAEN_BROKER=off; { noLease: <why> }
 * when the broker refuses or fails (the check runs as before, `started` says `lease: null` and `noLease`). Inside a
 * live lease of this user (SAEN_LEASE): the outer one's id and grant, memory at most L, marked `within`, never freed.
 */
async function finalLease(runId, bytes, abort, onWait, ports, names, plan, system) {
  const env = system.env()
  if (env.SAEN_BROKER === 'off') return null
  const gb = bytes / GIB
  const outer = env.SAEN_LEASE === undefined ? null : attemptOr(() => grantOf(env.SAEN_LEASE, system), null)
  const missing = outer === null ? null : await NAMES.outerMissing(env.SAEN_LEASE, names, system) // the names: the outer lease's only
  if (missing !== null) refuse(`inside lease ${env.SAEN_LEASE}, which does not hold ${missing}: pass the names to the outer run`)
  const own = ports === 'block' && outer !== null ? Math.max(1, PORTS.portsOf(outer).length) : ports // a block inside: the outer lease's
  const held = outer === null || ports === undefined ? { ports: [] } : PORTS.insideOf(own, outer, env.SAEN_LEASE)
  if (held.refused !== undefined) refuse(held.refused)
  if (outer !== null) return { id: env.SAEN_LEASE, within: true, cpu: { grant: outer.cpu }, mem: { grant: Math.floor(Math.min(gb, outer.mem) * 10 + 1e-9) / 10 }, ports: held.ports }
  const tenth = (n) => Math.floor(n * 10 + 1e-9) / 10
  const mem = tenth(Math.min(2, gb))
  const spec = { class: plan.class ?? 'final', what: plan.label ?? runId, ...(plan.cpu === undefined ? {} : { cpu: plan.cpu }), mem: { min: mem, max: Math.max(mem, tenth(Math.min(gb, Math.max(4, gb / 4)))) }, names, ports, abort }
  // the broker's wait line (`broker: final '<what>' waits <m> min: <reason> (queue <k>)`) is when this run is queued,
  // whatever it waits for: its place and its reason
  const err = (text) => {
    const line = String(text)
    const k = /\(queue (\d+)\)\n?$/.exec(line)?.[1]
    const why = / waits \d+ min: (.+) \(queue \d+\)\n?$/.exec(line)?.[1]
    if (k !== undefined) onWait(Number(k), why === undefined ? undefined : safeText(why).slice(0, 200))
  }
  return acquire(spec, { ...system, err }).catch((error) => { if (error?.exit === 4) throw error; return { noLease: safeText(String(error?.message ?? error)).slice(0, 200) } }) // 4: cancelled (113.3): refused, never run outside
}

/** 114.3: an over-memory stop's why: the limit, its source, the booking behind it, the free memory now. */
function overOf(limit, lease, system) {
  const grant = lease?.within ? attemptOr(() => grantOf(lease.id, system).mem, null) : lease?.mem.grant
  const free = attemptOr(() => system.memory().available, NaN)
  return `over the memory limit of ${gbOf(limit.bytes)} (${limit.from}); booking: ${lease === null ? 'none' : `lease ${lease.id}, ${grant} GB`}; free memory: ${free >= 0 ? gbOf(free) : 'unknown'}`
}

/** The user's cache folder (THE TEMP FOLDER, top of this file), or null when no full path is known. */
export function cacheFolder(env, system) {
  if (isText(env.XDG_CACHE_HOME) && isAbsolute(env.XDG_CACHE_HOME)) return resolve(env.XDG_CACHE_HOME)
  const home = isText(env.HOME) && isAbsolute(env.HOME) ? env.HOME : attemptOr(() => system.home(), null)
  return isText(home) && isAbsolute(home) ? resolve(home, '.cache') : null
}

/** A path with its nearest folder that is there resolved through links, so `inside` compares real places. */
function realPlace(path) {
  let there = resolve(path)
  const rest = []
  while (!existsSync(there) && dirname(there) !== there) {
    rest.unshift(basename(there))
    there = dirname(there)
  }
  return { there, real: join(attemptOr(() => realpathSync(there), there), ...rest) }
}

/** Whether `path` is `folder` or inside it, as real places. */
export function insideFolder(path, folder) {
  const [p, f] = [realPlace(path).real, realPlace(folder).real]
  return p === f || p.startsWith(f.endsWith('/') ? f : `${f}/`)
}

/**
 * THE TEMP FOLDER (top of this file): { path } when the check's temp folder moves to the cache folder, { kept: why }
 * when it is in memory and cannot move, or {} when it is not in memory. `env` is the check's environment.
 */
export function diskTemp(state, runId, env, system) {
  const given = env.TMPDIR || '/tmp'
  if (system.inMemory(given) !== true) return {}
  const cache = cacheFolder(env, system)
  if (cache === null) return { kept: 'the cache folder is not known (no XDG_CACHE_HOME or HOME)' }
  const parent = join(cache, 'saen-kit', 'tmp')
  if (insideFolder(parent, state.path)) return { kept: `${parent} is inside the kit's state folder` }
  if (system.inMemory(realPlace(parent).there) !== false) return { kept: 'the cache folder is not known to be on disk' }
  try {
    mkdirSync(dirname(parent), { recursive: true, mode: 0o700 })
    try {
      mkdirSync(parent, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
    const stat = lstatSync(parent)
    const own = stat.isDirectory() && stat.uid === state.uid && (stat.mode & 0o077) === 0
    if (!own) return { kept: `${parent} is not this user's own folder` }
    if (insideFolder(parent, state.path)) return { kept: `${parent} is inside the kit's state folder` }
    const path = join(parent, runId)
    mkdirSync(path, { mode: 0o700 })
    return { path }
  } catch (error) {
    return { kept: `the folder cannot be made (${error.code ?? 'error'})` }
  }
}

/** Removes the check's temp folder: null, or why it is left. */
function removeTemp(path) {
  if (path === undefined) return null
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 2 })
    return null
  } catch (error) {
    return `the temp folder ${path} is left (${error.code ?? 'error'})`
  }
}

/** THE TIME LIMIT, read once with the lease granted: { scale, limitMinutes, load, grantCpus[, scaleWhy] }. */
function timeOf(settings, lease, system) {
  const own = lease !== null && !lease.within
  const load = attemptOr(() => system.loadavg()[0], null)
  const asked = own ? (lease.cpu?.max ?? null) : null
  const time = timeSettingsOf(settings.fullCheck, system.fullCheckTime)
  const cpus = attemptOr(() => system.cpus(), null)
  const granted = own ? lease.cpu?.grant : null
  const { scale, why } = scaleOf({ ...time, load, cpus, maxLoad: settings.workers?.maxLoad, asked, granted })
  const limitMinutes = limitOf(settings.fullCheck.timeoutMinutes, scale)
  const grantCpus = lease?.cpu?.grant ?? null
  const read = { scale, limitMinutes, load: Number.isFinite(load) ? load : null, grantCpus }
  return why === null ? read : { ...read, scaleWhy: why }
}

/** The runner: see THE RUNNER at the top of this file. Returns its exit code; it prints nothing. */
async function runner({ run: runId, commit, story, epic: epicAsked, port, ports, names, again, 'no-review': noReview, 'owner-ruling': ownerRuling }, system) {
  const me = identity(system.pid, system)
  if (me.is !== 'running' || me.group !== system.pid) return 2 // only a runner that `start` started leads its group
  const top = findTop(system.cwd())
  const repo = repoPath(top)
  if (repo.is !== 'read') return 1
  const repoId = sha256(repo.path)
  if (!runId.startsWith(`${worktreeOf(top)}-`)) return 2
  const state = openState(system)
  const folder = runFolder(repoId, runId)
  const t0 = system.now()
  const save = (name, value) => saveOnce(state, `${folder}/${name}`, `${JSON.stringify({ id: runId, ...value })}\n`)

  // the record, before anything else is checked
  let settings = null
  let command = null
  let limit = null
  let plan = null
  let why = null
  try {
    settings = commitSettings(commit, top)
    command = readCommand(system, top, commit)
    if (command === null) refuse('commands.verifyPr is missing in HEAD')
    command = fill(command, { story, port })
    const computer = lessProd(computerMemory(system), system) // less prod-guard.mjs's prod memory reserve (118.12)
    const cgroup = cgroupMemory(system)
    if (computer === null || cgroup === null) refuse('the memory the check can use cannot be read')
    const gb = settings.fullCheck.memoryMaxGb
    limit = { ...memoryLimit(gb, computer, cgroup, system.gib), from: gb !== null ? 'setting' : `half the ${cgroup < computer ? 'cgroup' : 'computer'}` }
    const { SAEN_BROKER: off, SAEN_LEASE: id } = system.env()
    const live = off !== 'off' && gb === null && attemptOr(() => grantOf(id, system), null) !== null
    limit = leaseLimit(limit, live ? attemptOr(() => brokerSnapshot(system).leases.find((one) => one.id === id), null) : null, computer, cgroup)
    plan = RULE.planOf(AROUND, { settings, top, commit, epicAsked, again, noReview, ownerRuling, run: runId }, system)
    if (plan.refused !== undefined) refuse(plan.refused)
    plan = FIRST.sized(plan, settings, system)
  } catch (error) {
    why = error.message
  }
  const tree = system.git(top, ['rev-parse', '--verify', '--end-of-options', `${commit}^{tree}`])
  const record = {
    repoId,
    top,
    commit,
    tree: tree.ok ? tree.stdout.toString('latin1').trim() : '0'.repeat(40),
    commandHash: sha256(command ?? ''),
    timeoutMinutes: settings?.fullCheck.timeoutMinutes ?? 0,
    memoryLimit: limit?.bytes ?? null,
    lowered: limit?.lowered ?? false,
    memoryFrom: limit?.from ?? null,
    runner: { pid: me.pid, bootId: me.bootId, start: me.start, group: me.group, uid: me.uid },
    at: system.wall(),
  }
  if (!save('record', record)) return 1
  const progress = progressOf(runId)
  const finish = (value) => {
    const saved = save('result', { seconds: (system.now() - t0) / 1000, left: [], ...value })
    if (saved) progress.write(value.state)
    return saved ? exitCodeOf(value.state) : 1
  }
  const refused = (reason) => finish({ state: 'refused', why: reason, exitCode: null, signal: null })

  // a SIGTERM from here on (stop) cancels the run: while it waits for the broker, it leaves the line
  let stop = null
  let wake = () => {}
  const waiting = new AbortController()
  system.onStop(() => {
    stop ??= 'cancelled'
    waiting.abort()
    wake()
  })
  const cancelled = (reason) => finish({ state: 'cancelled', why: reason, exitCode: null, signal: null })

  // anything that could still be going, here and in the total; then the lease (queued while it waits)
  let [lease, noLease] = [null, null]
  try {
    if (why !== null) refuse(why)
    const boot = bootTime(system)
    const here = worktreeOf(top)
    const mine = listRuns(state, system, repoId).filter((one) => one.id !== runId && one.id.startsWith(`${here}-`))
    const busy = mine.filter((one) => couldBeGoing(one, system, boot) !== 'no')
    if (busy.length > 0) refuse(`another run could still be going: ${busy.map((one) => one.path).join(', ')}`)
    const computer = computerMemory(system)
    if (computer === null) refuse('the computer memory cannot be read')
    const cgroup = cgroupMemory(system)
    if (cgroup === null) refuse('the memory the check can use cannot be read')
    // the total, and the half that counts for a run whose limit is unknown, are of M, the same M as the limit
    const usable = Math.min(computer, cgroup)
    const half = Math.floor(usable / 2)
    let total = Math.min(limit.bytes, Math.floor((usable * 3) / 4)) // 114.3: its own raised limit never refuses it
    const halves = []
    for (const one of listRuns(state, system)) {
      if (one.id === runId) continue
      const going = couldBeGoing(one, system, boot)
      if (going === 'no') continue
      const own = one.record !== 'bad' && one.record !== 'missing' ? one.record.memoryLimit : null
      // a run whose runner or group cannot be read counts as the larger of its own limit and half
      const asHalf = own === null || (going !== 'yes' && own < half)
      if (asHalf) halves.push(one.path)
      total += asHalf ? half : own
    }
    if (total > Math.floor((usable * 3) / 4)) {
      refuse(`the total memory limit would be too high${halves.length > 0 ? `; counted as half: ${halves.join(', ')}` : ''}`)
    }
    // queued: its waiting entry's id is the id its lease will have, so the progress file stays the same
    const queue = (k, reason) => {
      if (progress.path() === null) progress.to(attemptOr(() => brokerSnapshot(system).queue.find((one) => one.what === (plan.label ?? runId) && one.pid === system.pid)?.id, null) ?? null, system)
      progress.write('queued')
      save('queued', { at: system.wall(), queue: k, ...(reason === undefined ? {} : { why: reason }) })
    }
    lease = stop === null ? await finalLease(runId, limit.bytes, waiting.signal, queue, ports, names, plan, system) : null
    if (lease?.noLease !== undefined) [noLease, lease] = [lease.noLease, null]
    if (stop !== null) {
      if (lease !== null && !lease.within) await release(lease.id, system).catch(() => {})
      return cancelled('stopped before the check started')
    }
    const now = snapshot(system, top)
    if (now === null || now.commit !== commit || !now.clean || !now.branch) refuse('the work tree changed before the check started')
    const stuck = workState(top, {}, system)
    if (stuck !== null) refuse(`${stuck}; finish it, then run again`)
  } catch (error) {
    if (lease !== null && !lease.within) await release(lease.id, system).catch(() => {})
    return refused(error.message)
  }
  const inside = lease?.within ? { within: lease.id, cpus: lease.cpu.grant, memGb: lease.mem.grant } : noLease === null ? {} : { noLease }
  const held = optionsOf(names).length > 0 ? { names } : {}
  const temp = diskTemp(state, runId, system.env(), system)
  const tmp = temp.path !== undefined ? { tmp: temp.path } : temp.kept !== undefined ? { tmpKept: temp.kept } : {}
  const time = timeOf(settings, lease, system)
  const leaseId = lease === null || lease.within ? null : lease.id
  if (!save('started', { at: system.wall(), lease: leaseId, ...inside, ...held, ...tmp, ...time })) {
    removeTemp(temp.path)
    return 1
  }
  progress.to(lease?.id ?? null, system)
  progress.write('running')
  const leaseEnv = lease === null ? {} : { SAEN_LEASE: lease.id, SAEN_CPUS: String(lease.cpu.grant), SAEN_MEM_GB: String(lease.mem.grant), ...(progress.path() === null ? {} : { SAEN_PROGRESS_FILE: progress.path() }) }
  const epicFound = AROUND.epicOfRun(epicAsked, top, commit, system)
  const skips = skipCheck({ top, commit, epic: epicFound.epic ?? null, of: 'full-run', env: system.env() })
  // --quiet docker: the docker watch for as long as this run holds its own lease (inside a lease, the outer run's)
  const watch = lease === null || lease.within ? null : await NAMES.watchQuiet(lease, system).catch(() => null)

  // the check
  const at = system.now()
  let exit = null
  let check
  let log
  let loaded = false
  const cutFile = join(state.path, folder, 'cut.txt')
  const deadline = at + time.limitMinutes * system.minuteMs
  try {
    log = openSync(join(state.path, folder, 'log'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    makeCut(cutFile)
    const tempEnv = temp.path === undefined ? {} : { TMPDIR: temp.path }
    const wallDeadline = system.wall() + (deadline - system.now())
    const planEnv = AROUND.envOf(plan, join(state.path, folder), lease, top, commit, system)
    const given = PORTS.withPorts({ ...system.env(), ...leaseEnv, ...tempEnv, ...skips.env(), ...planEnv, ...timesEnv(join(state.path, folder)) }, PORTS.portsOf(lease))
    const env = timeEnv(given, { ...time, deadline: wallDeadline, cutFile })
    loaded = env.SAEN_LOADED === '1'
    check = system.startCheck(FIRST.smoked(command, settings.commands?.keyChecks, join(state.path, folder, 'smoke.txt'), planEnv), top, log, env)
  } catch {
    check = { pid: undefined, ended: Promise.resolve({ code: null, signal: null, error: true }) }
  } finally {
    if (log !== undefined) closeSync(log)
  }
  check.ended.then((value) => {
    exit = value
    wake()
  })
  const page = system.platform === 'linux' ? pageSize(system) : 0
  let failures = 0
  let measuredOut = false
  let [lostLease, overWhy] = [null, null]
  while (exit === null && stop === null) {
    if (system.now() >= deadline) {
      stop = 'timed-out'
      break
    }
    // within a lease that has ended (its `broker.mjs run` returned): no lease holds this check's room any more
    if (lease?.within && (await outerEnded(lease.id, system))) {
      ;[stop, lostLease] = ['cancelled', 'the lease it ran within ended: start the full check outside broker.mjs run']
      break
    }
    const reading = measure(me, limit.bytes, system, page)
    if (!reading.ok) {
      failures += 1
      if (failures >= FAILED_READINGS && groupLeft(me, system).is !== 'empty') {
        stop = 'over-memory'
        measuredOut = true
      }
    } else {
      failures = 0
      if (reading.bytes > limit.bytes) [stop, overWhy] = ['over-memory', overOf(limit, lease, system)]
    }
    if (stop !== null) break
    await new Promise((done) => {
      wake = done
      system.sleep(READ_EVERY_MS).then(done)
    })
  }

  // the end: stop what is left, then save the result
  const force = stop === 'over-memory' && !measuredOut
  attemptOr(() => watch?.stop(), null) // first: its docker child is in the runner's group
  const stopped = await stopMembers(me, { standingServices: settings.standingServices, force }, system)
  if (exit === null) await Promise.race([check.ended, system.sleep(POLL_MS)])
  if (lease !== null && !lease.within) await release(lease.id, system).catch(() => {}) // else this process's end frees it
  const tempLeft = removeTemp(temp.path)
  const cutRead = readCut(cutFile, state.uid) // after the group is stopped: nothing writes it any more
  const left = stopped.left === null ? null : stopped.left.map(({ pid, bootId, start, group, uid, name }) => ({ pid, bootId, start, group, uid, name: String(name ?? '') }))
  const end = snapshot(system, top)
  const same = end !== null && end.commit === commit && end.tree === record.tree && end.clean
  const cut = cutRead.lines ?? null
  const ok = stop === null && exit !== null && !exit.error && exit.signal === null
  const checked = skips.finish(ok ? exit.code : 1)
  const result = decide({ refused: false, stop, exit, left, gitFailed: end === null, same, cut, skips: checked.state })
  const stoppedWhy = measuredOut ? 'memory could not be measured' : (stopped.why ?? (['still running', 'standing service', 'cannot read', 'cannot check ports', 'refused', 'leader gone'].includes(stopped.is) ? stopped.is : null))
  // a git failure is named, never git's own output
  const gitWhy = end === null ? 'a git command failed at the end' : null
  const seconds = (system.now() - at) / 1000
  const recordExit = checked.state === 'refused' && exit?.code === 0 ? { ...exit, code: 1 } : exit
  const recordFacts = { top, commit, epicAsked, result, same, exit: recordExit, seconds, leaseId: lease?.id ?? null,
    cut, command }
  const { hash, why: notWritten = null } = RULE.runRecord(AROUND, plan, recordFacts, system)
  const skipped = closeSkips(checked, { of: 'full-run', record: hash, commit },
    { ...RECORDS_SYSTEM, stateDir: system.stateDir, cwd: () => top })
  const ended = ok && result === 'failed'
  const kept = await AROUND.closeRun(plan, { top, commit, epic: epicFound.epic, runId, dir: join(state.path, folder), result,
    ended, same, cut, left, loaded, record: hash }, system)
  const reason = [overWhy, stoppedWhy, gitWhy, tempLeft, cutRead.bad].filter(Boolean).join('; ') || null
  const smoke = FIRST.readSmoke(join(state.path, folder, 'smoke.txt'))
  return finish({
    state: result,
    why: lostLease ?? FIRST.whyOf(result, smoke, reason),
    ...(smoke === null ? {} : { smoke }),
    exitCode: exit?.code ?? null,
    signal: exit?.signal ?? null,
    seconds,
    left,
    cut,
    skipped: skipped.map((line) => safeText(line).slice(0, 400)),
    ...kept, ...plan.reused,
    ...(notWritten === null ? {} : { recordNotWritten: safeText(notWritten).slice(0, 200) }),
  })
}

// ── the commands ──

/** The options in `args`, or null when anything is missing, unknown or badly shaped. */
function parse([command, ...args]) {
  const starts = ['--story', '--epic', '--port', '--ports', '--needs', '--quiet', '--changes', '--again', '--no-review', '--owner-ruling', '--list']
  const allowed = {
    start: starts,
    plan: starts,
    wait: ['--run'],
    status: ['--run'],
    stop: ['--run'],
    cut: ['--run'],
    _runner: ['--run', '--commit', ...starts.slice(0, -1)],
  }[command]
  if (!Array.isArray(allowed)) return null
  const good = {
    '--story': (value) => STORY.test(value),
    '--epic': (value) => EPIC_FOLDER.test(value),
    '--port': (value) => PORT.test(value) && Number(value) <= 65535,
    '--ports': (value) => value === 'block' || PORTS.countOf(value) !== null,
    '--run': (value) => RUN_ID.test(value),
    '--commit': (value) => COMMIT.test(value),
    '--list': (value) => value !== '',
    '--again': (value) => AGAIN.test(value) && value.trim().length >= 10,
    '--no-review': (value) => AGAIN.test(value) && value.trim().length >= 10,
    '--owner-ruling': (value) => value !== '',
    ...Object.fromEntries(KINDS.map((kind) => [`--${kind}`, (value) => value !== ''])),
  }
  const options = { command }
  for (let i = 0; i < args.length; i += 2) {
    const [name, value] = args.slice(i, i + 2)
    if (!allowed.includes(name) || value === undefined || !good[name](value)) return null
    const key = name.slice(2)
    if (Object.hasOwn(options, key)) return null
    options[key] = name === '--port' || (name === '--ports' && value !== 'block') ? Number(value) : value
  }
  if (command === '_runner' && (!options.run || !options.commit)) return null
  // the names, checked as broker.mjs run checks them; a bad one is bad arguments
  try {
    options.names = NAMES.parseNames(Object.fromEntries(KINDS.map((kind) => [kind, options[kind]])))
  } catch {
    return null
  }
  for (const kind of KINDS) delete options[kind]
  return options
}

/** The lines that describe a run, at most MAX_LINES with the caller's. */
function describe(run, word, overridden, extra = []) {
  const record = run.record !== 'bad' && run.record !== 'missing' ? run.record : null
  const result = run.result !== 'bad' && run.result !== 'missing' ? run.result : null
  const lines = [`${word}${overridden ? ' (state folder overridden)' : ''}`, `run: ${run.id}`]
  if (record) lines.push(`commit: ${record.commit}`)
  if (result) {
    const code = result.signal ? `signal ${result.signal}` : result.exitCode === null ? 'none' : String(result.exitCode)
    lines.push(`exit code: ${code}`, `time: ${Math.round(result.seconds)} s`)
    if (result.why) lines.push(`why: ${String(result.why).slice(0, 400)}`)
    const hint = word === 'failed' && !result.signal ? nodeHint(result.exitCode, result.seconds * 1000) : null
    if (hint !== null) lines.push(`hint: ${hint}`) // kit 1.8.8: a run that ended at once may have the wrong Node
    const cutLine = `cut: ${result.cut?.length} files (node .saen/full-check.mjs cut --run ${run.id})`
    if (result.cut?.length > 0) lines.push(cutLine)
    if (typeof result.recordNotWritten === 'string') lines.push(`check record: not written (${result.recordNotWritten})`)
    if (Array.isArray(result.skipped)) lines.push(...result.skipped.filter((line) => SUMMARY.test(line)))
  }
  if (word === 'queued' && run.queued !== null) lines.push(waitsFor(run.queued))
  lines.push(`log: ${join(run.path, 'log')}`, ...extra)
  return lines
}

/** A line that names what is still running, or none. */
function named(left) {
  if (left === null) return ['still running: cannot be read']
  if (left.length === 0) return []
  const shown = left.slice(0, MAX_NAMED).map(({ pid, name }) => `${pid}${name ? ` ${String(name).slice(0, 64)}` : ''}`)
  return [`still running: ${shown.join(', ')}${left.length > MAX_NAMED ? `, and ${left.length - MAX_NAMED} more` : ''}`]
}

/** What is still running from a run now, by identity: a list, or null when it cannot be read. */
function stillRunning(run, system) {
  const record = run.record !== 'bad' && run.record !== 'missing' ? run.record : null
  const result = run.result !== 'bad' && run.result !== 'missing' ? run.result : null
  if (record === null) return null
  const found = []
  if (result !== null && result.left !== null) {
    for (const one of result.left) {
      const state = aliveness(one, system)
      if (state === 'cannot read') return null
      if (state === 'alive') found.push(one)
    }
  }
  // a runner that saved `left: null` could not list its group; until it has ended, nobody else has listed it either
  if (aliveness(record.runner, system) === 'alive') return result?.left === null ? null : found
  const left = groupLeft(record.runner, system)
  if (left.is === 'cannot read') return null
  if (left.is === 'members') for (const member of left.members) if (!found.some((one) => sameProcess(one, member))) found.push(member)
  return found
}

/** The state of a run now: its result, `running`, or `incomplete` when its runner is gone with no result. */
function stateOf(run, system) {
  // a broken record or result, or one for another run, is never read as a result
  if (run.record === 'missing' || run.record === 'bad' || run.result === 'bad') return 'incomplete'
  if (run.result !== 'missing') return run.result.state
  if (aliveness(run.record.runner, system) === 'gone') return 'incomplete'
  return run.started === 'missing' && run.queued !== null ? 'queued' : 'running'
}

/** The run that wait, status and stop use, or null. */
function chooseRun(state, system, repoId, top, given) {
  if (given !== undefined) {
    const one = readRun(state, repoId, given)
    return one.record === 'missing' && one.started === 'missing' && one.result === 'missing' ? null : one
  }
  const here = worktreeOf(top)
  const since = (one) => (one.started !== 'missing' && one.started !== 'bad' ? one.started.at : (one.queued?.at ?? null))
  const runs = listRuns(state, system, repoId).filter((one) => one.id.startsWith(`${here}-`) && since(one) !== null)
  runs.sort((a, b) => since(b) - since(a) || (a.id < b.id ? 1 : -1))
  return runs[0] ?? null
}

/** The lines and exit code for a run's state, with the check against the current commit for a pass. */
function report(run, word, system, top, overridden) {
  let shown = word
  let code = exitCodeOf(word)
  if (word === 'passed') {
    const now = snapshot(system, top)
    const record = run.record
    if (record.top !== top) {
      // a pass in another worktree says nothing about this one
      shown = "passed, but not this worktree's run"
      code = 1
    } else if (now === null || now.commit !== record.commit || !now.clean) {
      shown = 'passed, but not for the current commit'
      code = 1
    }
  }
  const left = going(word) ? [] : stillRunning(run, system)
  return { lines: describe(run, shown, overridden, named(left)), code }
}

/** start's lines for the memory limit and (114.3) its source. */
const limitLines = (record, system) => [`memory limit: ${(record.memoryLimit / system.gib).toFixed(2)} GB${record.lowered ? ' (memory limit lowered)' : ''}`,
  `memory limit from: ${safeText(record.memoryFrom ?? 'unknown')}`]

async function start(asked, { top, state, repoId, out, err, system }) {
  const node = nodeCheck(top) // kit 1.8.8: before anything starts
  if (node.refuse) refuse(node.refuse)
  node.notes.forEach((line) => err(line))
  const stuck = workState(top, {}, system)
  if (stuck?.endsWith(' not finished')) refuse(`${stuck}; finish it, then run again`) // else the clean check below
  const head = readHead(system, top)
  if (!head.branch) refuse('HEAD is detached: start runs only on a branch')
  const settings = commitSettings(head.commit, top)
  const [range, block] = [PORTS.rangeIn(settings), settings?.broker?.portBlock ?? PORTS.MOST]
  const wanted = asked.ports === 'block' ? block : asked.ports // the runner gets `block` as given; acquire() sizes it
  if (wanted > Math.min(block, PORTS.MOST) && asked.ports !== 'block') refuse(`--ports must be 1 to ${Math.min(block, PORTS.MOST)} (broker.portBlock, at most ${PORTS.MOST}) or block`)
  if (wanted > (range?.size ?? 0)) refuse(`--ports ${wanted} is more than broker.ports holds (${range?.size ?? 0})`)
  const clean = cleanState(system, top)
  if (clean === 'cannot read') throw new Error('git cannot say whether the work tree is clean')
  if (clean !== 'clean') refuse('the work tree is not clean: commit or remove every change first')
  const command = readCommand(system, top, head.commit)
  if (command === null) refuse('commands.verifyPr is missing in HEAD')
  const filled = fill(command, asked)
  const env = system.env()
  const listed = [...optionsOf(asked.names), ...(asked.ports === undefined ? [] : [`--ports ${asked.ports}`])]
  if (env.SAEN_BROKER === 'off' && listed.length > 0) err(`off (SAEN_BROKER=off), no lease; not held: ${listed.join(', ')}`)
  if (env.SAEN_BROKER !== 'off' && env.SAEN_LEASE !== undefined && listed.length > 0 && attemptOr(() => grantOf(env.SAEN_LEASE, system), null) !== null) {
    const missing = await NAMES.outerMissing(env.SAEN_LEASE, asked.names, system) // nothing is written when it refuses
    if (missing !== null) refuse(`inside lease ${env.SAEN_LEASE}, which does not hold ${missing}: pass the names to the outer run`)
  }
  let plan = RULE.planOf(AROUND, { settings, top, commit: head.commit, epicAsked: asked.epic, again: asked.again, noReview: asked['no-review'], ownerRuling: asked['owner-ruling'] }, system)
  if (plan.refused !== undefined) refuse(plan.refused)
  plan = FIRST.sized(plan, settings, system)
  const first = await FIRST.check({ top, head: head.commit, settings, plan, command: filled, runs: attemptOr(() => listRuns(state, system, repoId), []),
    list: asked.list, again: asked.again, epic: asked.epic }, system)
  if (asked.command === 'plan') {
    ;[...first.lines, first.line].forEach(out)
    return first.ok ? 0 : 3
  }
  if (!first.ok) refuse(first.refused)
  if (asked.again !== undefined && !(await AROUND.logAgain(top, asked.again, state))) refuse('the reason of --again cannot be written to the override log')
  if (plan.note) err(plan.note)
  if (first.warning !== null) err(first.warning)
  if (first.note !== null) out(first.note)
  const runs = attemptOr(() => readCheckRecords({ kind: 'full-run' }, { ...system, cwd: () => top }), [])
  out(`${fullPlan({ plan, runs })}${FIRST.skipNote(settings)}`)

  const runId = newRunId(top, system)
  const args = ['--run', runId, '--commit', head.commit]
  for (const key of ['story', 'epic', 'again', 'no-review', 'owner-ruling']) if (asked[key] !== undefined) args.push(`--${key}`, asked[key])
  if (asked.port !== undefined) args.push('--port', String(asked.port))
  if (asked.ports !== undefined) args.push('--ports', String(asked.ports))
  for (const kind of KINDS) if (asked.names[kind]?.length > 0) args.push(`--${kind}`, asked.names[kind].join(','))
  const pid = system.startRunner(args, top)
  if (pid === undefined) throw new Error('the runner could not be started')
  const outerLease = env.SAEN_BROKER === 'off' ? undefined : env.SAEN_LEASE

  const end = system.now() + ANSWER_WAIT_MS
  for (;;) {
    const run = readRun(state, repoId, runId)
    if (run.result !== 'missing' && run.result !== 'bad' && run.result.state === 'refused') {
      err(`refused: ${run.result.why ?? 'unknown'}`)
      return 3
    }
    const record = run.record !== 'missing' && run.record !== 'bad'
    if (record && run.started === 'missing' && run.queued !== null) {
      if (outerLease !== undefined) err(ignoredLease)
      out(`queued: ${runId} ${waitsFor(run.queued)}`)
      limitLines(run.record, system).forEach(out)
      return 0
    }
    if (run.started !== 'missing' && run.started !== 'bad' && record) {
      const { within, cpus, memGb } = run.started
      if (typeof within === 'string') err(`inside lease ${safeText(within)}, the check runs within its grant (${cpus} CPUs, ${memGb} GB); no second lease`)
      else if (outerLease !== undefined) err(ignoredLease)
      if (typeof run.started.noLease === 'string') err(`no broker lease (${safeText(run.started.noLease)}): the check runs outside the broker`)
      out(`started: ${runId}`)
      limitLines(run.record, system).forEach(out)
      return 0
    }
    if (system.now() >= end) break
    await system.sleep(POLL_MS)
  }
  err(`no answer from the runner within 30 seconds: run ${runId}; see: node .saen/full-check.mjs status --run ${runId}`)
  return 1
}

async function waitOrStatus(asked, { top, state, repoId, out, err, system }) {
  let run = chooseRun(state, system, repoId, top, asked.run)
  if (run === null) {
    err('there is no run to use')
    return 3
  }
  for (;;) {
    const word = stateOf(run, system)
    if (!going(word) || asked.command === 'status') {
      const { lines, code } = report(run, word, system, top, state.overridden)
      lines.slice(0, MAX_LINES - 1).forEach((line) => out(line))
      const named = run.result?.skipped
      if (Array.isArray(named)) named.filter((line) => !SUMMARY.test(line)).forEach((line) => out(line))
      AROUND.linesOf(run).forEach((line) => out(line))
      return code
    }
    await system.sleep(READ_EVERY_MS)
    run = readRun(state, repoId, run.id)
  }
}

async function stopRun(asked, { top, state, repoId, out, err, system }) {
  let run = chooseRun(state, system, repoId, top, asked.run)
  if (run === null) {
    err('there is no run to use')
    return 3
  }
  const record = run.record !== 'bad' && run.record !== 'missing' ? run.record : null
  const end = system.now() + STOP_WAIT_MS
  if (record !== null && going(stateOf(run, system))) {
    const now = identity(record.runner.pid, system)
    const matches = now.is === 'running' && sameProcess(now, record.runner) && now.group === record.runner.group && now.uid === system.uid
    if (matches) {
      try {
        system.signal(record.runner.pid, 'SIGTERM')
        out('asked the runner to stop')
      } catch {
        out('the runner could not be asked to stop')
      }
      while (system.now() < end) {
        run = readRun(state, repoId, run.id)
        if (!going(stateOf(run, system))) break
        await system.sleep(POLL_MS)
      }
    }
  }
  const word = stateOf(run, system)
  let left = going(word) ? null : stillRunning(run, system)
  // a runner that has saved its result and is ending (a zombie whose threads are still going) cannot be read for a
  // moment: read again until it can, within the same 30 seconds
  while (left === null && !going(word) && run.record !== 'bad' && run.record !== 'missing' && system.now() < end) {
    await system.sleep(POLL_MS)
    left = stillRunning(run, system)
  }
  const runnerLine = going(word) ? [`still running: ${run.record.runner.pid} (the runner)`] : named(left)
  describe(run, word, state.overridden, runnerLine).slice(0, MAX_LINES - 2).forEach((line) => out(line))
  return !going(word) && left !== null && left.length === 0 ? 0 : 1
}

/** `cut`: the run's cut list from its saved result (see the top of this file). */
function cutList(asked, { top, state, repoId, out, err, system }) {
  const run = chooseRun(state, system, repoId, top, asked.run)
  if (run === null) {
    err('there is no run to use')
    return 3
  }
  const record = run.record !== 'bad' && run.record !== 'missing' ? run.record : null
  const result = run.result !== 'bad' && run.result !== 'missing' ? run.result : null
  const why =
    record === null ? 'the run has no record that can be read' :
    record.top !== top ? "the run is another worktree's: run cut in that worktree" :
    result === null ? `the run has no result (${stateOf(run, system)})` :
    result.cut === null ? `the run's cut file was bad: ${String(result.why ?? 'unknown').slice(0, 300)}` :
    null // prettier-ignore
  if (why !== null) {
    err(why)
    return 1
  }
  const lines = result.cut ?? [] // a run from before kit 1.8.2 has no cut list
  for (const line of lines) out(line)
  out(`cut: ${lines.length} files on ${record.commit.slice(0, 12)}`)
  return lines.length === 0 ? 0 : 1
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const out = (text) => system.out(`${safeText(text)}\n`)
  const err = (text) => system.err(`${NAME}: ${safeText(text)}\n`)
  const asked = parse(args)
  if (asked === null) {
    err('the arguments are missing, unknown or badly shaped') // never a value
    system.err(`${USAGE}\n`)
    return 2
  }
  if (system.platform !== 'linux' && system.platform !== 'darwin') {
    err(`not supported on ${system.platform}`)
    return 3
  }
  if (asked.command === '_runner') {
    try {
      return await runner(asked, system)
    } catch {
      return 1
    }
  }
  try {
    const given = system.stateDir()
    if (given !== undefined) out(`state folder: ${given}`)
    const top = findTop(system.cwd())
    const repo = repoPath(top)
    if (repo.is !== 'read') throw new Error(`cannot read ${repo.why}`)
    const state = openState(system)
    const context = { top, state, repoId: sha256(repo.path), out, err, system }
    if (asked.command === 'start' || asked.command === 'plan') return await start(asked, context)
    if (asked.command === 'stop') return await stopRun(asked, context)
    if (asked.command === 'cut') return cutList(asked, context)
    return await waitOrStatus(asked, context)
  } catch (error) {
    if (error instanceof FIRST.BadList) return err(error.message), 2
    if (error instanceof Refusal) {
      err(`refused: ${error.message}`)
      return 3
    }
    err(error.message)
    return 1
  }
}

// how node started this script: 'file', 'text' (stdin, -e), 'search' (`node <folder>`) or null when imported (118.2:
// broker-run.mjs's, the same steps, to give this file the room for --no-review)
const started = startedFrom(import.meta.url)
if (started === 'file') {
  const code = await main(process.argv.slice(2))
  // the runner ends when its result is saved, even if something it could not stop still holds a handle
  if (process.argv[2] === '_runner') process.exit(code)
  process.exitCode = code
} else if (started !== null) {
  process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`)
  process.exitCode = 2
}
