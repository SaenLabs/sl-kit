#!/usr/bin/env node
// release-report.mjs: writes the report of a release, so that each release shows where its tokens went, how often
// its loops ran, how long its full runs and CI took, what is still open, and which changes to the workflow it
// suggests, for the owner to approve or refuse row by row.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts git and, only with --ci-branch, `gh api` for GET requests. It reads only, sends
// nothing, and writes one file.
//
//   node .saen/release-report.mjs --version <version> --epic <folder> [--epic <folder>]...
//                                 [--from <commit>] [--session <transcript>]... [--ci-branch <branch>]... [--print]
//   node .saen/release-report.mjs check [--version <version>] --epic <folder> [--epic <folder>]...
//
// THE CHECK (kit 1.8.0; see CHECK below) reads only and writes nothing: it says whether the epic PR may open.
//
// Exit codes: 0 the report is written; 1 the report is written but something could not be read (each item named on
// stderr and in the report's "What could not be read"), or it is refused and nothing is written (a bad template, a
// report for that version already there, `docs` or `docs/releases` a link; stderr says "nothing written"); 2 bad
// arguments, or the script was not started from its file but as a folder, through stdin or with -e; 3 HEAD's
// settings are in error: nothing is written.
//
// THE ARGUMENTS.
//   --version     1.2.3 or 1.2.3-<label> (each number 1 to 4 digits, the label 1 to 32 of A-Z a-z 0-9 . -, the first
//                 a letter or a digit; 1.9.5: or unreleased-<epic folder>, below all). It names the file. Given once
//   --epic        1 to 50, each once: a folder name under docs/epics/ (digits, `-`, then a-z 0-9 . -), which must be
//                 a real folder there, not a link
//   --from        optional: the previous release's commit. The local gate's pass records are read for the commits
//                 in <from>..HEAD; without it they are "not asked"
//   --session     0 to 20: a Claude Code session transcript of a main session (a regular file, not a link)
//   --ci-branch   0 to 20, each once: a branch name (opt-in.mjs's branchPatternProblem, and no `*`). Only with it
//                 does gh run
//   --print       writes the report to stdout, and no file
//
// WHAT IT READS, each read only:
//   - each epic's docs/epics/<epic>/_evidence/agent-runs.jsonl (a regular file of at most 5 MiB, not a link, in a
//     real _evidence folder). Two kinds of line (R18):
//       a 1.7.0 line: one JSON object with exactly the keys date (YYYY-MM-DD), story (XX.N or -), stage (research,
//       stories, design-attack, tests, build, merge, checks, walk, security-review, final-review, fix, fix-review,
//       other, and from kit 1.8.2 plan, batch-check, final, release), model (1 to 64 of a-z 0-9 . -, the first a
//       letter or a digit), tokens (a whole number from 0, or null), minutes (a number from 0, or null), kind
//       (agent, loop, run) and note (text or null);
//       a hook line (agent-runs.mjs; it holds agentId): {time, agentId, agentType, stage, story?, branch?, model,
//       inTokens, outTokens, cacheRead, cacheWrite, minutes, start?, end?} (start and end ISO times, kit 1.8.2),
//       read as {date: the date of time, story: story or -, stage: stage when a known stage, else other, model,
//       tokens: inTokens + outTokens + cacheWrite, minutes,
//       kind: agent, note: null}. cacheRead is never in a token total: it has its own table. A line with agentType
//       `main` is the main session's: it counts in the main-session part, never in a stage. The main lines of one
//       session are read by usage-lines.mjs's reader (kit 1.8.4): one with no `after` (an ISO time) replaces the
//       earlier ones, one with `after` adds to them. Every other line counts as it is.
//     A line of any other shape, or longer than 64 KiB, is skipped and named by epic and line number; a blank line
//     is passed over. `tokens: null` is "not reported" and never counted as 0. `note` is never printed. Every line's
//     tokens count, whatever its kind;
//   - the broker's event log, <state folder>/leases/events.jsonl and its rotated events.jsonl.1 (the state folder is
//     SAEN_STATE_DIR, else ~/.saen-kit, as run-ledger.mjs has it; each a regular file of at most 16 MiB, not a link):
//     the `grant` and `stop` events, each lease counted once, for the per-story table;
//   - tokenWeights from HEAD's committed settings, for the cost-weighted table: tokens x the weight whose key is a part
//     of the model name (the longest such key); a model with none shows `weights not set`, never 0 (R33);
//   - the previous report (the newest docs/releases/<v>.md below --version, by version order), for the per-story
//     table's before figures;
//   - each --session file, line by line. A line of type "assistant" with message.id, message.model and message.usage
//     (input_tokens and output_tokens, whole numbers; cache_creation_input_tokens and cache_read_input_tokens, whole
//     numbers or missing) is a message, counted once per message.id with the largest figure of each kind. A line with
//     isSidechain true is left out (agents are counted in the log). With no such line the session is "format not
//     recognised: not counted" (exit 1). A session's count is input + output + cache creation; its cache reads are
//     shown on a line of their own, outside rule 6, because the log's tokens hold none of them. Only model names and
//     numbers reach the report: no transcript text, and never its path, only "session 1", "session 2";
//   - the full runs: the log's `kind: run` lines, and the local gate's pass records (<git common folder>/
//     saen-local-gate/passed/<commit id>, JSON with `minutes`) for the commits in <from>..HEAD. A record that is a link,
//     not a regular file or not JSON with minutes is skipped and named. The two are shown apart, never added;
//   - CI minutes, only with --ci-branch: the GitHub repo from origin's push URL (local-gate.mjs's githubRepo), then
//     `gh api --hostname github.com --paginate` for repos/<owner>/<repo>/actions/runs?branch=<branch>&per_page=100 and
//     each run's jobs?per_page=100. No method or field flag is ever passed (a field makes gh api send a POST), and
//     --hostname is fixed so GH_HOST cannot send a request elsewhere. A job's minutes are completed_at - started_at,
//     rounded up; the sum is an estimate, the billing page is the record. gh missing, failing, or printing nothing or
//     no JSON is named (exit 1), and the report is still written. At most 1000 runs a branch are read;
//   - HEAD's committed .saen/known-failures.json (a regular file of at most 1 MiB), and qualityFloor.exceptions from
//     HEAD's committed settings (opt-in.mjs's readCommitSettings). The work tree is not read for either. An exception
//     whose reviewBy is before the report's date (today in this computer's local time, the date the report shows) is
//     marked overdue: it is due through the whole reviewBy day;
//   - which checks run the floor commands: commands.verifyPr in HEAD's committed .saen/process.json, HEAD's committed
//     copy of each script file it names (a word ending in .sh, .bash, .mjs, .cjs, .js, .py or .ts; one level), and HEAD's
//     committed files under .github/workflows/ (each at most 1 MiB, at most 200). A floor command (commands.lint,
//     typecheck, secrets, deps) that is set counts as run when that text holds its own text or its key. When no text
//     names it and a named script cannot be read at HEAD, the report says "not seen", not "no". By text only;
//   - the template, docs/epics/_release-report-template.md: a regular UTF-8 file of at most 64 KiB, holding each
//     placeholder (version, date, epics, tokens, main-session, loops, runs, ci, per-story, known-failures, exceptions,
//     unread, proposals, usage; in double braces) once and no other, and one `Limits: stage share <n>%, loops <n>,
//     run minutes <n>.` line. Anything else is refused, nothing written;
//   - for {{usage}}, what `node .saen/usage.mjs <epic>` prints (by the report only, never by prGate or check), or why
//     it cannot be read, then the findings part (KIT 1.8.5 below).
//
// THE SPEED TABLE AND THE BRIEF CHANGES (kit 1.9.0, release-speed.mjs): its `--since`, `--until` and `--split`.
// --replay <file> (kit 1.9.2): a timeline (release-batches.mjs THE REPLAY; a regular file of at most 64 KiB, from the
// working folder) replayed beside the measured times, marked modelled; a file that cannot be read is an unread item.
//
// THE CHANGED MOCKUPS (kit 1.9.0). The template's heading `## Mockups changed after approval` gets, from git at HEAD, one
// line for each mockup of each epic that differs from the commit before the owner's UI answer (approvals-after-ready.mjs
// withMockups): its path, story, before and after; or "No mockup changed after approval.". It is the report's first
// section. A template without the heading gets none.
// THE END LIST (kit 1.9.4, release-end-list.mjs): the owner's end list, the decisions taken in the owner's absence, the
// judge files changed on the branch, and the guard override and refusal counts, each under its heading.
//
// WHAT IT WRITES: docs/releases/<version>.md in the top folder, created new (O_CREAT|O_EXCL|O_NOFOLLOW, mode 0644).
// docs and docs/releases must be real folders or absent (then made, 0755), never links. An existing report for the
// version is refused, its bytes unchanged. Every text from a file or from GitHub is printed with control characters
// escaped (\xNN, \uNNNN; a line break too), `\`, `|`, a backquote, `[` and `]` with a `\` before them, `<` and `>` as
// `&lt;` and `&gt;`, and cut at 100 characters, so no text from a file makes a link, an image, code or a new cell.
//
// PROPOSED CHANGES. One row for each fixed rule that fires, with its figure; the limits are the template's:
//   1. the stage with the most agent tokens holds over the stage-share limit of them;
//   2. a stage has the loops limit or more `loop` lines in one epic (one row per epic and stage);
//   3. a full run (a log run line or a pass record) took over the run-minutes limit;
//   4. a known failure is still ruled `fix` (one row each);
//   5. each quality-floor exception (overdue when its reviewBy has passed);
//   6. the main sessions' count (input + output + cache creation, no cache reads) is above all the log's tokens
//      together;
//   7. a floor command that is set but that neither commands.verifyPr (with its script files) nor a workflow file
//      names, or that no workflow names while commands.verifyPr's script cannot be read ("not seen").
// The Answer cell is always empty: the owner writes approve or refuse.
//
// WHICH REPO. opt-in.mjs's openRepo chooses it from the working folder; every git command runs in its top folder with
// SAFE_GIT, gitEnv and --no-replace-objects, and GIT_ALLOW_PROTOCOL=none, so nothing is fetched.
//
// KIT 1.8.5. Before reading the logs the report runs token-collect.mjs per --epic (not with --print); a failure is
// named on stderr and it goes on. The Usage section ends with each epic's High and Medium findings (failures added by
// hand whose text starts High or Medium) with story and build model, its tests made stricter (rows with an empty
// Answer), and its fix stories. `check` refuses an open failure (its id and the explain command) of an
// epic that has the 1.8.5 rules (chain-links.mjs epicRules; a doubt refuses); for another it prints the number and goes
// on. prGate's `base` goes to check-gate.mjs pr --base.
//
// NOT COVERED. The log is a record, not a proof; CI minutes are job durations. It trusts git, node, gh and this user.
//
// CHECK. `check` (R13, R18, R26, R28) prints one line on stdout for each thing that is not ready and exits 1, else
// `release-report: ready (…)` and exits 0 (2: bad arguments). It fails when:
//   - kit 1.8.2, with checks.pr on in the default branch's committed settings (R18: read by opt-in.mjs's
//     readDefaultChecks, never HEAD's) and check-gate.mjs beside this file: the PR rule's `checks:` lines (`node <that file>
//     pr --epic <epic> [--head <branch>]`, run in the top folder: for prGate given a branch, that local branch's tip,
//     else HEAD), printed first; those settings in error: `checks: the default branch's .saen/process.json is in
//     error: <why>`;
//   - there is no report: `no report for <v>: run release-report.mjs first` (with --version, docs/releases/<v>.md;
//     without it, the newest report whose `Epics in this release` line names every --epic, and the line names them);
//   - a row of a table with an `Answer` column in the report has an Answer that is empty, spaces or a dash: `row <n>
//     has no owner answer` (<n> counts the rows of those tables in the file, from 1); 1.9.5: with --open-proposals-end-list
//     (drive-close.mjs's only) an open Proposed changes row is printed and counted instead. The epic's RETRO.md is not
//     read: its rows go in the report and the PR, and the owner answers them after; they do not block the PR (owner,
//     2026-12-08);
//   - a test that the epic's stricter-tests.json lists at the commit judged (the --head branch's tip, else HEAD) has no
//     answered row of its path in the report's table of tests made stricter, or that list cannot be read;
//   - the epic's token log has no line: `no token lines for <epic>`; a story file of the epic whose **Status** is Done
//     has no `build` line naming it: `<x.y> has no build line`; no `agentType: main` line: `no main-session line for
//     <epic>`; a 1.7.0 line has null tokens and a null note: `line <n> has no tokens and no note`;
//   - no SubagentStop or no SessionEnd entry whose command runs .saen/agent-runs.mjs is in any of HEAD's committed
//     .claude/settings.json, the repo's .claude/settings.local.json or the user's ~/.claude/settings.json (R53):
//     `hook entry missing: <event> (not in <the three>); see node .saen/watchman.mjs hooks --print`. The ready line
//     names the file that held them: `ready (hook entries in <file>)`, or `<event> in <file>` each;
//   - `node .saen/model-check.mjs --epic <epic>`, run in the top folder when that file is there, exits other than 0:
//     its own lines;
//   - a row of the previous report (the newest below the version) whose Answer starts with approve names no story
//     file (`STORY-<x>.<y>` in the row) that exists under docs/epics/*/stories/: `row <n> of <v> approved with no
//     story`.
// prGate(system, { cwd, branch }) is the check the command guard runs before `gh pr create` (106.22): on a branch
// `<prefix><x>` (the head branch the command names, else the branch of the folder it runs in; prefix: HEAD's
// integrationBranch before its first `{`, `feature/epic-` by default), the check of the epic folder `<x>` (or the one
// folder `<n>-*` of its number), without --version. With a head branch named, the report (and its Answer cells) is
// read from that branch's commit (`docs/releases/*.md` as committed there, a regular blob of at most 1 MiB), not the
// work tree the command runs in: the PR is for that branch.
//
// Importing this file runs nothing. It exports main, prGate and SYSTEM, for its tests and the guard; a test passes its
// own system to main.
import { spawnSync } from 'node:child_process'
import { closeSync, constants, existsSync, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { githubRepo } from './local-gate.mjs'
import { withMockups } from './approvals-after-ready.mjs'
import { speedParts, withSpeed } from './release-speed.mjs'
import { endListParts, withEndList } from './release-end-list.mjs'
import { afterProblem, mergeRuns, plus } from './usage-lines.mjs'
import { fixStories } from './story-ready-records.mjs'
import { epicRules } from './chain-links.mjs'
import { prRules198 } from './epic-pr-rules.mjs'
import { readStricter } from './stricter-tests.mjs'
import { noReviewText } from './review-store.mjs'; import { releaseText } from './rereview-gate.mjs' // 119.20: carried approvals, fix-review fix lines
import { collectTokens, failureRows } from './usage.mjs'
import { branchPatternProblem, gitEnv, isCommitName, openRepo, readCommitSettings, readDefaultChecks, SAFE_GIT } from './opt-in.mjs'

const NAME = 'release-report'
const USAGE = [
  'usage: node .saen/release-report.mjs --version <version> --epic <folder> [--epic <folder>]...',
  '                                     [--from <commit>] [--session <transcript>]... [--ci-branch <branch>]... [--print]',
  '                                     [--since <time>] [--until <time>] [--split <story,story>] [--replay <file>]',
  '       node .saen/release-report.mjs check [--version <version>] --epic <folder> [--epic <folder>]... [--open-proposals-end-list]',
].join('\n')
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z][0-9A-Za-z.-]{0,31})?$/
const EPIC = /^\d{1,4}-[a-z0-9][a-z0-9.-]{0,79}$/
const UNRELEASED = /^unreleased-\d{1,4}-[a-z0-9][a-z0-9.-]{0,79}$/, versioned = (v) => VERSION.test(v) || UNRELEASED.test(v) // 1.9.5
const [OPEN_PROPOSALS, PROPOSAL_HEAD] = ['--open-proposals-end-list', ['#', 'Proposal', 'Evidence', 'Where (kit, repo workflow, skill, check)', 'Answer']]
const isProposal = (row) => row.head.join('\n') === PROPOSAL_HEAD.join('\n') // 1.9.5: OPEN_PROPOSALS only from drive-close.mjs
const COMMIT_NAME = /^[A-Za-z0-9][A-Za-z0-9._/~^-]{0,255}$/
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const MODEL = /^[a-z0-9][a-z0-9.-]{0,63}$/
const STORY = /^(?:\d{1,4}\.\d{1,4}|-)$/
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const KNOWN_ID = /^[A-Za-z0-9._-]{1,64}$/
const STAGES = [
  'research', 'stories', 'design-attack', 'tests', 'build', 'merge', 'checks', 'walk', 'security-review',
  'final-review', 'fix', 'fix-review', 'other', 'plan', 'batch-check', 'final', 'release',
]
const KINDS = ['agent', 'loop', 'run']
const LOG_KEYS = ['date', 'story', 'stage', 'model', 'tokens', 'minutes', 'kind', 'note']
const HOOK_KEYS = [
  'time', 'agentId', 'agentType', 'stage', 'story', 'branch', 'model', 'inTokens', 'outTokens', 'cacheRead',
  'cacheWrite', 'minutes', 'start', 'end', 'after', 'stories', 'models', 'modelsMore', // models: 1.9.8 (119.18)
]
const HOOK_OPTIONAL = ['story', 'branch', 'start', 'end', 'after', 'stories', 'models', 'modelsMore']
const HOOK_NEEDED = HOOK_KEYS.filter((key) => !HOOK_OPTIONAL.includes(key))
const FIGURES = { in: 'inTokens', out: 'outTokens', cacheRead: 'cacheRead', cacheWrite: 'cacheWrite' }
const HOOK_EVENTS = ['SubagentStop', 'SessionEnd']
const PLACEHOLDERS = [
  'version', 'date', 'epics', 'tokens', 'main-session', 'loops', 'runs', 'ci', 'per-story', 'known-failures',
  'exceptions', 'unread', 'proposals', 'usage',
]
const LIMITS_LINE = /^Limits: stage share (\d{1,3})%, loops (\d{1,4}), run minutes (\d{1,5})\.$/gm
const FLOOR = ['lint', 'typecheck', 'secrets', 'deps']
const TEMPLATE = ['docs', 'epics', '_release-report-template.md']
const LOG = ['_evidence', 'agent-runs.jsonl']
const RECORD_FOLDERS = ['saen-local-gate', 'passed']
const MAX_EPICS = 50
const MAX_SESSIONS = 20
const MAX_BRANCHES = 20
const MAX_LOG = 5 * 1024 * 1024
const MAX_LOG_LINE = 64 * 1024
const MAX_EVENTS = 16 * 1024 * 1024
const MAX_STORY = 1024 * 1024
const MAX_REPORT = 1024 * 1024
const MAX_CHECK_LINES = 200
const NODE_TIMEOUT_MS = 120_000
const MAX_TEMPLATE = 64 * 1024
const MAX_SESSION_LINE = 64 * 1024 * 1024
const MAX_RECORD = 64 * 1024
const MAX_REGISTER = 1024 * 1024
const MAX_WORKFLOW = 1024 * 1024
const MAX_WORKFLOWS = 200
const MAX_COMMITS = 10_000
const MAX_RUNS = 1000
const MAX_CELL = 100
const MAX_GIT_BYTES = 64 * 1024 * 1024
const MAX_GH_BYTES = 256 * 1024 * 1024
const GIT_TIMEOUT_MS = 120_000
const GH_TIMEOUT_MS = 120_000
// a control character, or one that changes how text is shown
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu // eslint-disable-line no-control-regex

// ── the system ───────────────────────────────────────────────────────────────

/** Everything this script asks of the system besides git and its files. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  now: () => Date.now(),
  stateDir: () => process.env.SAEN_STATE_DIR,
  home: () => homedir(),
  /** Runs a kit script with this node, no shell: { code, stdout, stderr } (model-check.mjs, 106.22). */
  runNode: (args, cwd) => {
    const ran = spawnSync(process.execPath, args, { cwd, env: gitEnv({}), stdio: ['ignore', 'pipe', 'pipe'], shell: false, timeout: NODE_TIMEOUT_MS, maxBuffer: MAX_GIT_BYTES })
    return { code: ran.error ? null : ran.status, stdout: ran.stdout ?? Buffer.alloc(0), stderr: ran.stderr ?? Buffer.alloc(0) }
  },
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  collect: (top, epic) => collectTokens(top, epic),
  /** Runs gh from a list of arguments, no shell: { missing, code, stdout, stderr }. */
  runGh: (args, cwd) => {
    const ran = spawnSync('gh', args, {
      cwd,
      env: gitEnv({ GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', NO_COLOR: '1', CLICOLOR: '0' }),
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      timeout: GH_TIMEOUT_MS,
      maxBuffer: MAX_GH_BYTES,
    })
    return {
      missing: ran.error?.code === 'ENOENT',
      code: ran.error ? null : ran.status,
      stdout: ran.stdout ?? Buffer.alloc(0),
      stderr: ran.stderr ?? Buffer.alloc(0),
    }
  },
})

// ── small helpers ────────────────────────────────────────────────────────────

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(why)
}
class SettingsInError extends Error {}
class BadArguments extends Error {}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isCount = (value) => Number.isSafeInteger(value) && value >= 0
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const utf8 = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes)

/** Text safe to print on one line: control and hidden characters as \xNN or \uNNNN. */
function escapeText(text) {
  return String(text).replace(HIDDEN, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

/** Text from a file or from GitHub, for a table cell: cut at MAX_CELL characters, then escaped. */
function cell(text) {
  const chars = [...String(text)]
  return wholeCell(chars.length > MAX_CELL ? `${chars.slice(0, MAX_CELL).join('')}…` : chars.join(''))
}
/** The same, never cut: for a text that `check` compares again. */
function wholeCell(text) {
  // one pass, the \ among them, so a \ in the text cannot undo an escape; escapeText's own \xNN come after
  return escapeText(text.replace(/[\\|`[\]]/g, '\\$&')).replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/** A real date, YYYY-MM-DD. */
function isDate(value) {
  const match = typeof value === 'string' ? DATE.exec(value) : null
  if (match === null) return false
  const [y, m, d] = match.slice(1).map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

const minutesText = (value) => (value === null ? 'not reported' : String(Math.round(value * 10) / 10))
const share = (part, whole) => (whole > 0 ? `${((part * 100) / whole).toFixed(1)}%` : '-')
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((row) => `| ${row.join(' | ')} |`)].join('\n')

/** gh's error as one short line: the first line that is not blank, with anything shaped like a token hidden. */
function oneLine(bytes) {
  const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes ?? '')
  const first = text.split(/\r?\n/).find((line) => line.trim() !== '') ?? 'no message'
  const hidden = first.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/g, '[token hidden]')
  return escapeText(hidden.length > 200 ? `${hidden.slice(0, 200)}...` : hidden)
}

/** Runs git in `top` with SAFE_GIT, gitEnv and no replace refs. */
function git(top, args) {
  const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: MAX_GIT_BYTES,
  })
  return { ok: !ran.error && ran.status === 0, stdout: ran.stdout ?? Buffer.alloc(0), stderr: (ran.stderr ?? Buffer.alloc(0)).toString('utf8') }
}

/**
 * A regular file's bytes, opened without following a link and without waiting on a pipe: { bytes } or { why }.
 * `max` is the largest size read.
 */
function readRegular(path, max) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return { why: 'is missing', missing: true }
    if (error.code === 'ELOOP') return { why: 'is a symbolic link' }
    return { why: 'cannot be opened' }
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return { why: 'is not a regular file' }
    if (stat.size > max) return { why: `is larger than ${max} bytes` }
    const bytes = Buffer.alloc(stat.size)
    let done = 0
    while (done < bytes.length) {
      const read = readSync(fd, bytes, done, bytes.length - done, null)
      if (read === 0) break
      done += read
    }
    return { bytes: bytes.subarray(0, done) }
  } catch {
    return { why: 'cannot be read' }
  } finally {
    closeSync(fd)
  }
}

/** 'folder', 'missing', 'link' or 'other' for a path, without following a link. */
function kindOf(path) {
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) return 'link'
    return stat.isDirectory() ? 'folder' : 'other'
  } catch (error) {
    return error.code === 'ENOENT' ? 'missing' : 'other'
  }
}

// ── the arguments ────────────────────────────────────────────────────────────

/** { version, epics, from, sessions, branches, print }, checked; throws BadArguments. */
function parse(argv) {
  const asked = { version: null, epics: [], from: null, sessions: [], branches: [], print: false }
  const bad = () => {
    throw new BadArguments()
  }
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (flag === '--print') {
      if (asked.print) bad()
      asked.print = true
      continue
    }
    if (i + 1 >= argv.length) bad()
    const value = argv[++i]
    if (typeof value !== 'string') bad()
    if (flag === '--version' || flag === '--from') {
      const key = flag.slice(2)
      if (asked[key] !== null) bad()
      asked[key] = value
    } else if (flag === '--since' || flag === '--until') {
      const at = Date.parse(value)
      if (asked[flag.slice(2)] !== undefined || !Number.isFinite(at)) bad()
      asked[flag.slice(2)] = at
    } else if (flag === '--split' && asked.split === undefined && value.split(',').every((id) => STORY.test(id))) asked.split = value.split(',')
    else if (flag === '--replay' && asked.replay === undefined && value !== '' && !value.includes('\0')) asked.replay = value
    else if (flag === '--epic') asked.epics.push(value)
    else if (flag === '--session') asked.sessions.push(value)
    else if (flag === '--ci-branch') asked.branches.push(value)
    else bad()
  }
  if (asked.version === null || !versioned(asked.version)) bad()
  if (asked.epics.length < 1 || asked.epics.length > MAX_EPICS || new Set(asked.epics).size !== asked.epics.length) bad()
  if (!asked.epics.every((epic) => EPIC.test(epic))) bad()
  if (asked.from !== null && (!isCommitName(asked.from) || !COMMIT_NAME.test(asked.from))) bad()
  if (asked.sessions.length > MAX_SESSIONS) bad()
  if (!asked.sessions.every((path) => path !== '' && !path.startsWith('-') && !path.includes('\0'))) bad()
  if (asked.branches.length > MAX_BRANCHES || new Set(asked.branches).size !== asked.branches.length) bad()
  if (!asked.branches.every((branch) => branchPatternProblem(branch) === null && !branch.includes('*'))) bad()
  return asked
}

// ── the repo ─────────────────────────────────────────────────────────────────

/** The repo's top folder and git folder. Refuses unless openRepo answers with them. */
function openTop(system) {
  const { ok, error, top, gitDir } = openRepo(system.cwd())
  if (ok !== true || typeof top !== 'string' || !isAbsolute(top)) refuse(error || 'the repo cannot be read')
  return { top, gitDir }
}

/** The full id that a name gives, peeled to a commit, or null. */
function commitId(top, name) {
  const ran = git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${name}^{commit}`])
  const id = ran.ok ? ran.stdout.toString('latin1').trim() : ''
  return COMMIT.test(id) ? id : null
}

/** The git common folder (shared by every worktree), as run-ledger.mjs finds it; null when it cannot be read. */
function commonFolder(top, gitDir) {
  try {
    const ran = git(top, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
    const found = ran.ok ? utf8(ran.stdout).replace(/\n$/, '') : ''
    if (!isAbsolute(found)) return null
    const path = utf8(realpathSync.native(found, 'buffer'))
    return path === gitDir || join(path, 'worktrees') === dirname(gitDir) ? path : null
  } catch {
    return null
  }
}

/** A committed file of `commit`: { bytes } when it is a regular file of at most `max` bytes, { missing } or { why }. */
function committedFile(top, commit, path, max) {
  const listed = git(top, ['ls-tree', '-z', '--full-tree', commit, '--', path])
  if (!listed.ok) return { why: 'cannot be listed' }
  const text = listed.stdout.toString('latin1')
  if (text === '') return { missing: true }
  const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t/.exec(text)
  if (match === null) return { why: 'cannot be listed' }
  if (match[1] === '120000') return { why: 'is a symbolic link' }
  if (match[2] !== 'blob' || !['100644', '100755'].includes(match[1])) return { why: 'is not a regular file' }
  const size = git(top, ['cat-file', '-s', match[3]])
  const bytes = Number(size.stdout.toString('latin1').trim())
  if (!size.ok || !Number.isSafeInteger(bytes)) return { why: 'cannot be read' }
  if (bytes > max) return { why: `is larger than ${max} bytes` }
  const blob = git(top, ['cat-file', 'blob', match[3]])
  return blob.ok ? { bytes: blob.stdout } : { why: 'cannot be read' }
}

// ── the template ─────────────────────────────────────────────────────────────

/** { text, limits } of the template; refuses when it is not as the header says. */
function readTemplate(top) {
  const path = join(top, ...TEMPLATE)
  const read = readRegular(path, MAX_TEMPLATE)
  const where = TEMPLATE.join('/')
  if (read.bytes === undefined) refuse(`the template ${where} ${read.why}`)
  let text
  try {
    text = utf8(read.bytes)
  } catch {
    refuse(`the template ${where} is not UTF-8`)
  }
  for (const name of PLACEHOLDERS) {
    const count = text.split(`{{${name}}}`).length - 1
    if (count !== 1) refuse(`the template ${where} holds {{${name}}} ${count === 0 ? 'nowhere' : `${count} times`}; it must hold it once`)
  }
  const unknown = [...text.matchAll(/\{\{([^{}]*)\}\}/g)].map((m) => m[1]).filter((name) => !PLACEHOLDERS.includes(name))
  if (unknown.length > 0) refuse(`the template ${where} holds a placeholder this script does not fill: {{${escapeText(unknown[0].slice(0, 40))}}}`)
  const lines = [...text.matchAll(LIMITS_LINE)]
  if (lines.length !== 1) refuse(`the template ${where} must hold one line "Limits: stage share <n>%, loops <n>, run minutes <n>."`)
  const [stageShare, loops, runMinutes] = lines[0].slice(1).map(Number)
  if (stageShare < 1 || stageShare > 100 || loops < 1 || runMinutes < 1) refuse(`the template ${where} has a limit out of range`)
  return { text, limits: { stageShare, loops, runMinutes } }
}

/** The report: each placeholder replaced once, in one pass, so no filled text is read again. */
const fill = (template, values) => template.replace(/\{\{([a-z-]+)\}\}/g, (whole, name) => (Object.hasOwn(values, name) ? values[name] : whole))

// ── usage by stage (kit 1.8.2) ───────────────────────────────────────────────

/**
 * The `## Usage by stage` section: for each epic, the text that `node .saen/usage.mjs <epic>` prints in the top folder
 * (its own escaping; its `##` headings made `####`), or why not. Never run by prGate or check.
 */
function usagePart(system, top, epics) {
  const script = join(top, '.saen', 'usage.mjs')
  const there = readRegular(script, MAX_TEMPLATE * 16).bytes !== undefined
  if (!there) return 'Not written: `.saen/usage.mjs` is not in this repo as a regular file.'
  const parts = []
  for (const epic of epics) {
    const ran = system.runNode([script, epic], top)
    const out = ran.stdout.toString('utf8').split('\n')
    if (ran.code === 0 && out[0].startsWith('Usage of ')) {
      const body = out.slice(1).join('\n').trim().replace(/^## /gm, '#### ')
      parts.push(`### ${epic}\n\n${body}`)
    } else {
      const said = ran.stderr.toString('utf8').split('\n').find((line) => line.trim() !== '') ?? `exit ${ran.code}`
      parts.push(`### ${epic}\n\nNot read: ${cell(said.replace(/^usage: /, ''))}`)
    }
  }
  return parts.join('\n\n')
}

const STRICTER_HEAD = ['Test', 'Story', 'Reason', 'Answer']
/** Kit 1.8.5: each High and Medium finding with its story and build model, and the epic's tests made stricter. */
async function findingsPart(system, top, epics, entries, head) {
  const script = join(top, '.saen', 'failure-log.mjs')
  const stricter = system.readStricter ?? readStricter
  const out = ['### Findings and tests made stricter']
  for (const epic of epics) {
    const ran = readRegular(script, MAX_REPORT).bytes === undefined ? { code: null } : system.runNode([script, 'list', '--epic', epic], top)
    const found = failureRows(ran.code === 0 ? ran.stdout.toString('utf8') : '').filter((r) => r.source === 'by-hand' && /^(?:high|medium)\b/i.test(r.what))
    const model = (r) => [...new Set(entries.filter((e) => e.story === r.story && e.stage === 'build').map((e) => e.model))].join(', ') || 'not recorded'
    const got = await stricter(top, head, epic)
    out.push('', `#### ${epic}`, '', ran.code !== 0 ? 'Findings: not read (failure-log.mjs did not list the failures).'
      : found.length === 0 ? 'Findings: none recorded.' : table(['Finding', 'Story', 'Build model', 'What'], found.map((r) => [r.id, r.story ?? 'no story', cell(model(r)), cell(r.what)])))
    out.push('', !got.ok ? `Tests made stricter: not read (${cell(got.why)}).` : got.tests.length === 0 ? 'Tests made stricter: none.'
      : table(STRICTER_HEAD, got.tests.map((t) => [wholeCell(t.path), cell(t.story), cell(t.reason), ''])))
    const fixes = fixStories(top, epic).map((f) => `- ${f.story}: fixes ${f.kind} ${f.commit}`)
    out.push('', fixes.length === 0 ? 'Fix stories: none.' : ['Fix stories:', ...fixes].join('\n'))
  }
  return out.join('\n')
}

// ── the agent-run logs ───────────────────────────────────────────────────────

/** A log line's entry, or the reason it is not one. */
function logEntry(bytes) {
  if (bytes.length > MAX_LOG_LINE) return `longer than ${MAX_LOG_LINE} bytes`
  let value
  try {
    value = JSON.parse(utf8(bytes))
  } catch {
    return 'not UTF-8 JSON'
  }
  if (!isObject(value)) return 'not a JSON object'
  if (Object.hasOwn(value, 'agentId')) return hookEntry(value)
  const keys = Object.keys(value)
  if (keys.length !== LOG_KEYS.length || !LOG_KEYS.every((key) => Object.hasOwn(value, key))) return `not exactly the keys ${LOG_KEYS.join(', ')}`
  if (!isDate(value.date)) return 'date is not a real YYYY-MM-DD date'
  if (typeof value.story !== 'string' || !STORY.test(value.story)) return 'story is not XX.N or -'
  if (!STAGES.includes(value.stage)) return 'stage is not one of the known stages'
  if (typeof value.model !== 'string' || !MODEL.test(value.model)) return 'model is not 1 to 64 of a-z 0-9 . -'
  if (value.tokens !== null && !isCount(value.tokens)) return 'tokens is not a whole number from 0, or null'
  if (value.minutes !== null && !(typeof value.minutes === 'number' && Number.isFinite(value.minutes) && value.minutes >= 0)) return 'minutes is not a number from 0, or null'
  if (!KINDS.includes(value.kind)) return 'kind is not agent, loop or run'
  if (value.note !== null && typeof value.note !== 'string') return 'note is not text or null'
  const entry = { stage: value.stage, model: value.model, tokens: value.tokens, minutes: value.minutes, kind: value.kind, date: value.date, story: value.story }
  return { ...entry, hook: false, main: false, noteSet: value.note !== null, cacheRead: null, figures: null }
}

/** A hook line's entry (agent-runs.mjs, R18), or the reason it is not one. */
function hookEntry(value) {
  const keys = Object.keys(value)
  if (!HOOK_NEEDED.every((key) => Object.hasOwn(value, key)) || !keys.every((key) => HOOK_KEYS.includes(key))) {
    return `a hook line holds exactly the keys ${HOOK_NEEDED.join(', ')}, and story, branch, start, end and after or not`
  }
  if (typeof value.agentId !== 'string' || typeof value.agentType !== 'string') return 'agentId or agentType is not text'
  const date = typeof value.time === 'string' ? value.time.slice(0, 10) : ''
  if (!isDate(date) || Number.isNaN(Date.parse(value.time))) return 'time is not an ISO time'
  if (value.story !== undefined && (typeof value.story !== 'string' || !STORY.test(value.story) || value.story === '-')) return 'story is not XX.N'
  if (value.stage !== null && typeof value.stage !== 'string') return 'stage is not text or null'
  for (const key of ['start', 'end']) {
    const bad = value[key] !== undefined && (typeof value[key] !== 'string' || Number.isNaN(Date.parse(value[key])))
    if (bad) return `${key} is not an ISO time`
  }
  if (afterProblem(value) !== null) return afterProblem(value)
  if (typeof value.model !== 'string' || !MODEL.test(value.model)) return 'model is not 1 to 64 of a-z 0-9 . -'
  const figures = {}
  for (const [type, key] of Object.entries(FIGURES)) {
    if (!isCount(value[key])) return `${key} is not a whole number from 0`
    figures[type] = value[key]
  }
  if (value.minutes !== null && !(typeof value.minutes === 'number' && Number.isFinite(value.minutes) && value.minutes >= 0)) return 'minutes is not a number from 0, or null'
  const tokens = figures.in + figures.out + figures.cacheWrite // never the cache reads
  if (!Number.isSafeInteger(tokens)) return 'the tokens are too large'
  const stage = STAGES.includes(value.stage) ? value.stage : 'other'
  const entry = { stage, model: value.model, tokens, minutes: value.minutes, kind: 'agent', date, story: value.story ?? '-' }
  const main = value.agentType === 'main'
  return { ...entry, hook: true, main, noteSet: false, cacheRead: figures.cacheRead, figures, agentId: value.agentId, after: value.after }
}

/** Two main lines of one session and model, the later `b` adding to `a` (usage-lines.mjs). */
function addMain(a, b) {
  const figures = Object.fromEntries(Object.keys(FIGURES).map((type) => [type, a.figures[type] + b.figures[type]]))
  return { ...b, tokens: a.tokens + b.tokens, cacheRead: a.cacheRead + b.cacheRead, minutes: plus(a.minutes, b.minutes), figures }
}

/** Every epic's log lines: [{ epic, line, ...entry }]. Each line or file that cannot be read is named in `unread`. */
function readLogs(top, epics, unread) {
  const entries = []
  for (const epic of epics) {
    const folder = join(top, 'docs', 'epics', epic, LOG[0])
    const where = `docs/epics/${epic}/${LOG.join('/')}`
    const kind = kindOf(folder)
    if (kind !== 'folder') {
      unread.push(`${where}: ${kind === 'missing' ? 'is missing' : `${LOG[0]} is ${kind === 'link' ? 'a symbolic link' : 'not a folder'}`}: not read`)
      continue
    }
    const read = readRegular(join(folder, LOG[1]), MAX_LOG)
    if (read.bytes === undefined) {
      unread.push(`${where} ${read.why}: not read`)
      continue
    }
    let start = 0
    let line = 0
    const bytes = read.bytes
    while (start < bytes.length) {
      let end = bytes.indexOf(0x0a, start)
      if (end === -1) end = bytes.length
      line += 1
      let piece = bytes.subarray(start, end)
      if (piece.length > 0 && piece[piece.length - 1] === 0x0d) piece = piece.subarray(0, piece.length - 1)
      start = end + 1
      if (piece.length === 0 || /^\s*$/.test(piece.toString('latin1'))) continue
      const entry = logEntry(piece)
      if (typeof entry === 'string') unread.push(`${where} line ${line}: ${entry}: skipped`)
      else entries.push({ epic, line, ...entry })
    }
  }
  return mergeRuns(entries.map((entry, i) => ({ ...entry, run: entry.main ? `${entry.epic}\0${entry.agentId}` : i })), addMain)
}

/** Adds an entry's figures to a group of a map. */
function addTo(map, key, entry) {
  const group = map.get(key) ?? { lines: 0, tokens: 0, reported: 0, notReported: 0, minutes: 0, minutesReported: 0 }
  group.lines += 1
  if (entry.tokens === null) group.notReported += 1
  else {
    group.tokens += entry.tokens
    group.reported += 1
  }
  if (entry.minutes !== null) {
    group.minutes += entry.minutes
    group.minutesReported += 1
  }
  map.set(key, group)
}
const tokensText = (group) => (group.reported === 0 ? 'not reported' : String(group.tokens))
const groupMinutes = (group) => (group.minutesReported === 0 ? 'not reported' : minutesText(group.minutes))
const stageOrder = (a, b) => STAGES.indexOf(a) - STAGES.indexOf(b)

/** The tokens section and the figures the rules need. */
function tokensPart(entries, epics) {
  const byEpic = new Map()
  const byStageModel = new Map()
  const byStage = new Map()
  const byModel = new Map()
  const epicTotals = new Map()
  const total = { lines: 0, tokens: 0, reported: 0, notReported: 0, minutes: 0, minutesReported: 0 }
  for (const entry of entries) {
    addTo(byEpic, `${entry.epic}\0${entry.stage}\0${entry.model}`, entry)
    addTo(epicTotals, entry.epic, entry)
    addTo(byStageModel, `${entry.stage}\0${entry.model}`, entry)
    addTo(byStage, entry.stage, entry)
    addTo(byModel, entry.model, entry)
    addTo(new Map([['', total]]), '', entry)
  }
  if (entries.length === 0) return { text: 'No line of the agent-run logs could be read.', total, byStage }
  const epicRows = []
  for (const epic of epics) {
    const keys = [...byEpic.keys()].filter((key) => key.startsWith(`${epic}\0`)).map((key) => key.split('\0'))
    keys.sort((a, b) => stageOrder(a[1], b[1]) || a[2].localeCompare(b[2]))
    for (const [, stage, model] of keys) {
      const group = byEpic.get(`${epic}\0${stage}\0${model}`)
      epicRows.push([epic, stage, model, group.lines, tokensText(group), group.notReported, groupMinutes(group)])
    }
    const all = epicTotals.get(epic)
    if (all !== undefined) epicRows.push([epic, '**all**', '**all**', all.lines, `**${tokensText(all)}**`, all.notReported, groupMinutes(all)])
  }
  const stageModelRows = [...byStageModel.keys()]
    .map((key) => key.split('\0'))
    .sort((a, b) => stageOrder(a[0], b[0]) || a[1].localeCompare(b[1]))
    .map(([stage, model]) => {
      const group = byStageModel.get(`${stage}\0${model}`)
      return [stage, model, group.lines, tokensText(group), group.notReported, share(group.tokens, total.tokens)]
    })
  const stageRows = [...byStage.keys()].sort(stageOrder).map((stage) => {
    const group = byStage.get(stage)
    return [stage, group.lines, tokensText(group), group.notReported, share(group.tokens, total.tokens)]
  })
  const modelRows = [...byModel.keys()].sort().map((model) => {
    const group = byModel.get(model)
    return [model, group.lines, tokensText(group), group.notReported, share(group.tokens, total.tokens)]
  })
  const text = [
    '#### By epic, stage and model',
    '',
    table(['Epic', 'Stage', 'Model', 'Lines', 'Tokens', 'Not reported', 'Minutes'], epicRows),
    '',
    '#### The release, by stage and model',
    '',
    table(['Stage', 'Model', 'Lines', 'Tokens', 'Not reported', 'Share'], stageModelRows),
    '',
    '#### The release, by stage',
    '',
    table(['Stage', 'Lines', 'Tokens', 'Not reported', 'Share'], stageRows),
    '',
    '#### The release, by model',
    '',
    table(['Model', 'Lines', 'Tokens', 'Not reported', 'Share'], modelRows),
    '',
    `Release total: **${total.tokens}** tokens reported on ${plural(total.reported, 'line')}; ${plural(total.notReported, 'line')} not reported (left out of the sums).`,
    ...cacheReads(entries),
  ].join('\n')
  return { text, total, byStage }
}

/** The cache reads of the hook lines, by stage and model: their own table, never in a token total (R18). */
function cacheReads(entries) {
  const reads = new Map()
  for (const entry of entries.filter((one) => one.hook)) reads.set(`${entry.stage}\0${entry.model}`, (reads.get(`${entry.stage}\0${entry.model}`) ?? 0) + entry.cacheRead)
  if (reads.size === 0) return []
  const rows = [...reads.keys()]
    .map((key) => key.split('\0'))
    .sort((a, b) => stageOrder(a[0], b[0]) || a[1].localeCompare(b[1]))
    .map(([stage, model]) => [stage, model, reads.get(`${stage}\0${model}`)])
  return ['', '#### Cache reads, by stage and model (hook lines; never in a token total)', '', table(['Stage', 'Model', 'Cache read'], rows)]
}

const round2 = (value) => String(Math.round(value * 100) / 100)

/** The cost-weighted table (R33): per model and token type, tokens x the weight of the longest model name part. */
function costPart(entries, weights) {
  const head = '#### Cost-weighted, by model and token type'
  const hooks = entries.filter((entry) => entry.hook)
  const older = entries.some((entry) => !entry.hook) ? ['', 'The 1.7.0 lines carry one token figure with no type: they are left out of this table.'] : []
  if (hooks.length === 0) return [head, '', 'No hook line in the logs: no token type to weigh.', ...older].join('\n')
  const byModel = new Map()
  for (const entry of hooks) {
    const sums = byModel.get(entry.model) ?? { in: 0, out: 0, cacheRead: 0, cacheWrite: 0 }
    for (const type of Object.keys(FIGURES)) sums[type] += entry.figures[type]
    byModel.set(entry.model, sums)
  }
  const parts = Object.keys(weights)
  const rows = []
  for (const model of [...byModel.keys()].sort()) {
    const part = parts.filter((name) => model.includes(name)).sort((a, b) => b.length - a.length || a.localeCompare(b))[0]
    for (const type of Object.keys(FIGURES)) {
      const tokens = byModel.get(model)[type]
      if (parts.length === 0) rows.push([model, type, tokens])
      else if (part === undefined) rows.push([model, type, tokens, 'weights not set', 'weights not set'])
      else rows.push([model, type, tokens, weights[part][type], round2(tokens * weights[part][type])])
    }
  }
  const text =
    parts.length === 0
      ? [table(['Model', 'Token type', 'Tokens'], rows), '', 'Weighted: weights not set (`tokenWeights` in `.saen/process.json` is `{}`).']
      : [table(['Model', 'Token type', 'Tokens', 'Weight', 'Weighted'], rows)]
  return [head, '', ...text, ...older].join('\n')
}

/** The main-session lines of the token log (`agentType: main`): their table, and their count (null when none). */
function mainLogPart(mains) {
  if (mains.length === 0) return { text: null, total: null }
  const byModel = new Map()
  for (const entry of mains) {
    const group = byModel.get(entry.model) ?? { lines: 0, tokens: 0, cacheRead: 0 }
    group.lines += 1
    group.tokens += entry.tokens
    group.cacheRead += entry.cacheRead
    byModel.set(entry.model, group)
  }
  const all = { lines: 0, tokens: 0, cacheRead: 0 }
  const rows = [...byModel.keys()].sort().map((model) => {
    const group = byModel.get(model)
    for (const key of Object.keys(all)) all[key] += group[key]
    return [model, group.lines, group.tokens, group.cacheRead]
  })
  rows.push(['**all**', all.lines, all.tokens, all.cacheRead])
  const text = [
    '#### From the token log (`agentType: main` lines)',
    '',
    table(['Model', 'Lines', 'Tokens', 'Cache read'], rows),
    '',
    'Tokens is input + output + cache write; cache reads are shown apart and left out of rule 6.',
  ].join('\n')
  return { text, total: all.tokens }
}

/** The loops section, and the counts per epic and stage. */
function loopsPart(entries, epics) {
  const counts = new Map()
  for (const entry of entries) {
    if (entry.kind !== 'loop') continue
    const key = `${entry.epic}\0${entry.stage}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const rows = []
  for (const epic of epics) {
    for (const stage of STAGES) {
      const count = counts.get(`${epic}\0${stage}`)
      if (count !== undefined) rows.push({ epic, stage, count })
    }
  }
  const text = rows.length === 0 ? 'No `loop` line in the logs.' : table(['Epic', 'Stage', 'Loops'], rows.map((row) => [row.epic, row.stage, row.count]))
  return { text, rows }
}

// ── the main sessions ────────────────────────────────────────────────────────

/** A transcript line's message: { id, model, figures, sidechain }, or null when it does not have that shape. */
function sessionMessage(bytes) {
  let value
  try {
    value = JSON.parse(utf8(bytes))
  } catch {
    return undefined
  }
  if (!isObject(value) || value.type !== 'assistant' || !isObject(value.message)) return null
  const { id, model, usage } = value.message
  if (typeof id !== 'string' || id === '' || id.length > 512 || typeof model !== 'string' || !isObject(usage)) return null
  const optional = (figure) => (figure === undefined || figure === null ? 0 : figure)
  const figures = [usage.input_tokens, usage.output_tokens, optional(usage.cache_creation_input_tokens), optional(usage.cache_read_input_tokens)]
  if (!figures.every(isCount)) return null
  return { id, model: MODEL.test(model) ? model : 'other', figures, sidechain: value.isSidechain === true }
}

/** One transcript: { models: Map(model → { messages, figures }), notJson } or { why }. Never its path or text. */
function readSession(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return { why: 'is missing' }
    if (error.code === 'ELOOP') return { why: 'is a symbolic link' }
    return { why: 'cannot be opened' }
  }
  const messages = new Map()
  let recognised = false
  let notJson = 0
  let tooLong = 0
  try {
    if (!fstatSync(fd).isFile()) return { why: 'is not a regular file' }
    const take = (piece) => {
      if (piece.length > 0 && piece[piece.length - 1] === 0x0d) piece = piece.subarray(0, piece.length - 1)
      if (piece.length === 0) return
      const message = sessionMessage(piece)
      if (message === undefined) {
        notJson += 1
        return
      }
      if (message === null) return
      recognised = true
      if (message.sidechain) return
      const kept = messages.get(message.id)
      if (kept === undefined) messages.set(message.id, { model: message.model, figures: message.figures })
      else kept.figures = kept.figures.map((figure, i) => Math.max(figure, message.figures[i]))
    }
    const buffer = Buffer.alloc(1024 * 1024)
    let carry = []
    let carried = 0
    let dropping = false
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null)
      if (read === 0) break
      let start = 0
      while (start < read) {
        const end = buffer.indexOf(0x0a, start)
        const stop = end === -1 || end >= read ? read : end
        const part = buffer.subarray(start, stop)
        if (!dropping) {
          carried += part.length
          if (carried > MAX_SESSION_LINE) {
            dropping = true
            carry = []
          } else carry.push(Buffer.from(part))
        }
        if (stop === read && (end === -1 || end >= read)) break
        if (dropping) tooLong += 1
        else take(Buffer.concat(carry))
        carry = []
        carried = 0
        dropping = false
        start = stop + 1
      }
    }
    if (dropping) tooLong += 1
    else if (carried > 0) take(Buffer.concat(carry))
  } catch {
    return { why: 'cannot be read' }
  } finally {
    closeSync(fd)
  }
  if (!recognised) return { why: 'format not recognised: not counted' }
  const models = new Map()
  for (const { model, figures } of messages.values()) {
    const group = models.get(model) ?? { messages: 0, figures: [0, 0, 0, 0] }
    group.messages += 1
    group.figures = group.figures.map((figure, i) => figure + figures[i])
    models.set(model, group)
  }
  return { models, notJson, tooLong }
}

/** The main-session section and its total (null when no session was asked or counted). */
function sessionsPart(system, paths, unread) {
  if (paths.length === 0) return { text: 'Not asked: give `--session <transcript>` for each main session of the release.', total: null }
  const rows = []
  const notes = []
  const all = [0, 0, 0, 0]
  let messages = 0
  let counted = 0
  const reads = []
  paths.forEach((path, i) => {
    const name = `session ${i + 1}`
    const read = readSession(resolve(system.cwd(), path))
    if (read.why !== undefined) {
      notes.push(`${name}: ${read.why}${read.why.endsWith('not counted') ? '' : ': not counted'}`)
      unread.push(`${name}: ${read.why}${read.why.endsWith('not counted') ? '' : ': not counted'}`)
      return
    }
    counted += 1
    for (const model of [...read.models.keys()].sort()) {
      const group = read.models.get(model)
      const [input, output, write, cacheRead] = group.figures
      rows.push([name, model, group.messages, input, output, write, input + output + write])
      reads.push(`${name} ${model}: ${cacheRead}`)
      group.figures.forEach((figure, j) => {
        all[j] += figure
      })
      messages += group.messages
    }
    if (read.notJson > 0 || read.tooLong > 0) notes.push(`${name}: ${plural(read.notJson + read.tooLong, 'line')} that could not be read as JSON passed over`)
  })
  const total = all[0] + all[1] + all[2]
  const parts = []
  if (rows.length > 0) {
    rows.push(['**all**', '**all**', messages, all[0], all[1], all[2], `**${total}**`])
    parts.push(table(['Session', 'Model', 'Messages', 'Input', 'Output', 'Cache write', 'Counted'], rows))
    parts.push(
      `Counted is input + output + cache write. Cache reads, left out of the count and of rule 6: **${all[3]}** ` +
        `(${reads.join('; ')}). The agents' tokens in the log hold no cache reads of this session, so the two are comparable only roughly.`,
    )
  }
  if (notes.length > 0) parts.push(notes.map((note) => `- ${note}`).join('\n'))
  if (rows.length === 0 && notes.length === 0) parts.push('No message was counted.')
  return { text: parts.join('\n\n'), total: counted > 0 ? total : null }
}

// ── the full runs ────────────────────────────────────────────────────────────

/** The pass records of the commits in from..HEAD: [{ commit, minutes }]. */
function passRecords(top, gitDir, from, head, unread) {
  const common = commonFolder(top, gitDir)
  if (common === null) {
    unread.push("the git common folder cannot be read: the pass records were not read")
    return []
  }
  let folder = common
  for (const part of RECORD_FOLDERS) {
    folder = join(folder, part)
    const kind = kindOf(folder)
    if (kind === 'missing') return []
    if (kind !== 'folder') {
      unread.push(`the pass-record folder ${RECORD_FOLDERS.join('/')} is ${kind === 'link' ? 'a symbolic link' : 'not a folder'}: not read`)
      return []
    }
  }
  const listed = git(top, ['rev-list', `--max-count=${MAX_COMMITS + 1}`, '--end-of-options', `${from}..${head}`])
  if (!listed.ok) {
    unread.push('git cannot list the commits in --from..HEAD: the pass records were not read')
    return []
  }
  const commits = listed.stdout.toString('latin1').split('\n').filter((id) => COMMIT.test(id))
  if (commits.length > MAX_COMMITS) {
    unread.push(`more than ${MAX_COMMITS} commits in --from..HEAD: only the newest ${MAX_COMMITS} were read`)
    commits.length = MAX_COMMITS
  }
  const records = []
  for (const commit of commits) {
    const read = readRegular(join(folder, commit), MAX_RECORD)
    if (read.missing) continue
    if (read.bytes === undefined) {
      unread.push(`the pass record of ${commit.slice(0, 12)} ${read.why}: skipped`)
      continue
    }
    let value = null
    try {
      value = JSON.parse(utf8(read.bytes))
    } catch {
      // named below
    }
    if (!isObject(value) || typeof value.minutes !== 'number' || !Number.isFinite(value.minutes) || value.minutes < 0) {
      unread.push(`the pass record of ${commit.slice(0, 12)} is not JSON with minutes: skipped`)
      continue
    }
    records.push({ commit, minutes: value.minutes })
  }
  return records
}

/** The runs section, and every run with its minutes (for rule 3). */
function runsPart(entries, records, from) {
  const runs = entries.filter((entry) => entry.kind === 'run')
  const logText =
    runs.length === 0
      ? 'No `run` line in the logs.'
      : table(
          ['Epic', 'Line', 'Date', 'Story', 'Stage', 'Minutes'],
          runs.map((run) => [run.epic, run.line, run.date, run.story, run.stage, minutesText(run.minutes)]),
        )
  let recordText
  if (from === null) recordText = 'Not asked: give `--from <the previous release commit>` to read them.'
  else if (records.length === 0) recordText = `No pass record for the commits in ${from.slice(0, 12)}..HEAD.`
  else recordText = table(['Commit', 'Minutes'], records.map((record) => [`\`${record.commit.slice(0, 12)}\``, minutesText(record.minutes)]))
  const text = [
    '#### From the agent-run logs (`kind: run`)',
    '',
    logText,
    '',
    `#### The local gate's pass records${from === null ? '' : ` (the commits in ${from.slice(0, 12)}..HEAD)`}`,
    '',
    recordText,
    '',
    'The two lists are shown apart and never added together: a run can be in both.',
  ].join('\n')
  const timed = [
    ...runs.filter((run) => run.minutes !== null).map((run) => ({ what: `${run.epic} line ${run.line}`, minutes: run.minutes })),
    ...records.map((record) => ({ what: `the pass record of ${record.commit.slice(0, 12)}`, minutes: record.minutes })),
  ]
  return { text, timed }
}

// ── CI minutes ───────────────────────────────────────────────────────────────

/** The JSON documents gh --paginate printed one after another, or null when it is not that. */
function jsonPages(bytes) {
  let text
  try {
    text = utf8(bytes)
  } catch {
    return null
  }
  const pages = []
  let i = 0
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i++
    if (i >= text.length) break
    if (text[i] !== '{' && text[i] !== '[') return null
    let depth = 0
    let inString = false
    let j = i
    for (; j < text.length; j++) {
      const c = text[j]
      if (inString) {
        if (c === '\\') j++
        else if (c === '"') inString = false
      } else if (c === '"') inString = true
      else if (c === '{' || c === '[') depth++
      else if (c === '}' || c === ']') {
        depth--
        if (depth === 0) break
      }
    }
    if (depth !== 0 || j >= text.length) return null
    try {
      pages.push(JSON.parse(text.slice(i, j + 1)))
    } catch {
      return null
    }
    i = j + 1
  }
  return pages.length === 0 ? null : pages
}

/** One paged GET through gh: the pages, or null after naming the failure. `state.missing` stops every later call. */
function ghPages(system, top, path, state, unread) {
  if (state.missing) return null
  const ran = system.runGh(['api', '--hostname', 'github.com', '--paginate', path], top)
  if (ran.missing) {
    state.missing = true
    unread.push('gh (the GitHub CLI) is not installed or not on PATH: the CI minutes were not read')
    return null
  }
  const where = `gh api ${escapeText(path)}`
  if (ran.code !== 0) {
    unread.push(`${where} failed (${ran.code === null ? 'it did not finish' : `exit ${ran.code}`}): ${oneLine(ran.stderr)}`)
    return null
  }
  const pages = jsonPages(Buffer.isBuffer(ran.stdout) ? ran.stdout : Buffer.from(String(ran.stdout)))
  if (pages === null) unread.push(`${where} printed ${ran.stdout.length === 0 ? 'nothing' : 'no JSON'}`)
  return pages
}

const timeOf = (value) => (typeof value === 'string' ? Date.parse(value) : Number.NaN)

/** The CI section, and its total job minutes. */
function ciPart(system, top, branches, unread) {
  if (branches.length === 0) return 'Not asked: give `--ci-branch <branch>` for each branch whose GitHub Actions runs belong to the release.'
  const url = git(top, ['remote', 'get-url', '--push', 'origin'])
  let found = null
  try {
    found = url.ok ? githubRepo(utf8(url.stdout).replace(/\n$/, '')) : null
  } catch {
    found = null
  }
  if (found === null) {
    unread.push('the remote origin is not a github.com repo: the CI minutes were not read')
    return 'Not read: the remote `origin` is not a github.com repo.'
  }
  const where = `repos/${found.owner}/${found.repo}/actions/runs`
  const state = { missing: false }
  const rows = []
  let all = 0
  let unfinished = 0
  for (const branch of branches) {
    const pages = ghPages(system, top, `${where}?branch=${encodeURIComponent(branch)}&per_page=100`, state, unread)
    if (pages === null) continue
    if (!pages.every((page) => isObject(page) && Array.isArray(page.workflow_runs))) {
      unread.push(`the runs of ${cell(branch)} are not shaped as GitHub gives them: not counted`)
      continue
    }
    let runs = pages.flatMap((page) => page.workflow_runs)
    if (!runs.every((run) => isObject(run) && isCount(run.id))) {
      unread.push(`a run of ${cell(branch)} has no id: the branch was not counted`)
      continue
    }
    if (runs.length > MAX_RUNS) {
      unread.push(`${cell(branch)} has more than ${MAX_RUNS} runs: only the first ${MAX_RUNS} were read`)
      runs = runs.slice(0, MAX_RUNS)
    }
    const workflows = new Map()
    for (const run of runs) {
      const jobsPages = ghPages(system, top, `${where}/${run.id}/jobs?per_page=100`, state, unread)
      if (jobsPages === null) continue
      if (!jobsPages.every((page) => isObject(page) && Array.isArray(page.jobs) && page.jobs.every(isObject))) {
        unread.push(`the jobs of run ${run.id} are not shaped as GitHub gives them: not counted`)
        continue
      }
      const name = typeof run.name === 'string' ? run.name : '(no name)'
      const group = workflows.get(name) ?? { runs: 0, jobs: 0, minutes: 0 }
      group.runs += 1
      for (const job of jobsPages.flatMap((page) => page.jobs)) {
        const started = timeOf(job.started_at)
        const completed = timeOf(job.completed_at)
        if (Number.isNaN(started) || Number.isNaN(completed)) {
          unfinished += 1
          continue
        }
        group.jobs += 1
        group.minutes += Math.max(0, Math.ceil((completed - started) / 60_000))
      }
      workflows.set(name, group)
    }
    for (const [name, group] of [...workflows.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      rows.push([cell(branch), cell(name), group.runs, group.jobs, group.minutes])
      all += group.minutes
    }
  }
  const parts = []
  if (rows.length > 0) parts.push(table(['Branch', 'Workflow', 'Runs', 'Jobs', 'Job minutes'], rows))
  else parts.push('No run was counted.')
  parts.push(`Total: **${all}** job minutes (an estimate; the GitHub billing page is the record).`)
  if (unfinished > 0) parts.push(`${plural(unfinished, 'job')} without a start and an end time not counted.`)
  return parts.join('\n\n')
}

// ── known failures, exceptions and the floor ─────────────────────────────────

/** HEAD's register entries: [{ id, check, ruling, by, story, firstSeen }], or null after naming why. */
function registerEntries(top, head, unread) {
  const where = "HEAD's .saen/known-failures.json"
  const read = committedFile(top, head, '.saen/known-failures.json', MAX_REGISTER)
  if (read.missing) return []
  if (read.bytes === undefined) {
    unread.push(`${where} ${read.why}: not read`)
    return null
  }
  let value = null
  try {
    value = JSON.parse(utf8(read.bytes))
  } catch {
    // named below
  }
  if (!isObject(value) || !Array.isArray(value.entries) || !value.entries.every((entry) => isObject(entry) && typeof entry.id === 'string' && KNOWN_ID.test(entry.id))) {
    unread.push(`${where} is not a register (an object whose entries each have an id): not read`)
    return null
  }
  return value.entries
}

const textOr = (value, none = '-') => (typeof value === 'string' && value.trim() !== '' ? cell(value) : none)

function knownPart(entries) {
  if (entries === null) return 'Not read: see "What could not be read".'
  if (entries.length === 0) return 'None: HEAD has no register, or its register holds no entry.'
  return table(
    ['Id', 'Check', 'Ruling', 'By', 'Story', 'First seen'],
    entries.map((entry) => [
      cell(entry.id),
      textOr(entry.check),
      textOr(entry.ruling),
      textOr(entry.by),
      textOr(entry.story, 'none'),
      isObject(entry.firstSeen) && isDate(entry.firstSeen.date) ? entry.firstSeen.date : '-',
    ]),
  )
}

/** A word of commands.verifyPr that names a script file: its path, or null. */
const SCRIPT_WORD = /^(?:\.\/)?([A-Za-z0-9_][A-Za-z0-9_./-]{0,250}\.(?:sh|bash|mjs|cjs|js|py|ts))$/
function scriptPaths(command) {
  const paths = []
  for (const raw of command.split(/[\s;&|()<>]+/)) {
    const match = SCRIPT_WORD.exec(raw.replace(/^(['"])(.*)\1$/, '$2'))
    if (match !== null && !match[1].split('/').includes('..') && !paths.includes(match[1])) paths.push(match[1])
  }
  return paths
}

/** { texts, unseen } of the script files commands.verifyPr names, as HEAD has them; unseen: one could not be read. */
function verifyPrScripts(top, head, verifyPr) {
  const texts = []
  let unseen = false
  for (const path of verifyPr === null ? [] : scriptPaths(verifyPr)) {
    const read = committedFile(top, head, path, MAX_WORKFLOW)
    if (read.bytes === undefined) unseen = true
    else texts.push(read.bytes.toString('utf8'))
  }
  return { texts, unseen }
}

/** HEAD's commands.verifyPr, read from the committed settings' text as local-gate.mjs reads it; null when not set. */
function verifyPrOf(top, head) {
  const read = committedFile(top, head, '.saen/process.json', 1024 * 1024)
  if (read.bytes === undefined) return null
  try {
    const value = JSON.parse(utf8(read.bytes))
    const command = isObject(value) && isObject(value.commands) && Object.hasOwn(value.commands, 'verifyPr') ? value.commands.verifyPr : null
    return typeof command === 'string' && command.trim() !== '' ? command : null
  } catch {
    return null
  }
}

/** The texts of HEAD's committed workflow files. */
function workflowTexts(top, head, unread) {
  const listed = git(top, ['ls-tree', '-r', '-z', '--full-tree', head, '--', '.github/workflows'])
  if (!listed.ok) {
    unread.push("HEAD's .github/workflows cannot be listed: not read")
    return []
  }
  const texts = []
  const items = listed.stdout.toString('utf8').split('\0').filter(Boolean)
  if (items.length > MAX_WORKFLOWS) unread.push(`HEAD has more than ${MAX_WORKFLOWS} files under .github/workflows: only the first ${MAX_WORKFLOWS} were read`)
  for (const item of items.slice(0, MAX_WORKFLOWS)) {
    const match = /^(\d{6}) (\w+) ([0-9a-f]{40,64})\t(.*)$/s.exec(item)
    if (match === null) continue
    const [, mode, type, id, path] = match
    if (type !== 'blob') continue
    if (mode === '120000' || !['100644', '100755'].includes(mode)) {
      unread.push(`${cell(path)} is not a regular file: not read`)
      continue
    }
    const size = Number(git(top, ['cat-file', '-s', id]).stdout.toString('latin1').trim())
    if (!Number.isSafeInteger(size) || size > MAX_WORKFLOW) {
      unread.push(`${cell(path)} is larger than ${MAX_WORKFLOW} bytes: not read`)
      continue
    }
    const blob = git(top, ['cat-file', 'blob', id])
    if (blob.ok) texts.push(blob.stdout.toString('utf8'))
    else unread.push(`${cell(path)} cannot be read: not read`)
  }
  return texts
}

/** The exceptions section (with the floor commands), the exceptions and the floor rows. */
function exceptionsPart(settings, today, verifyPr, scripts, workflows) {
  const exceptions = Object.entries(settings.qualityFloor.exceptions)
    .filter(([key]) => FLOOR.includes(key))
    .map(([key, value]) => ({ key, ...value, overdue: value.reviewBy < today }))
  const exceptionText =
    exceptions.length === 0
      ? 'None.'
      : table(
          ['Check', 'Reason', 'Approved by', 'Date', 'Review by', 'Review'],
          exceptions.map((e) => [e.key, cell(e.reason), cell(e.approvedBy), e.date, e.reviewBy, e.overdue ? '**overdue**' : 'not yet']),
        )
  const floor = FLOOR.map((key) => {
    const command = settings.commands[key]
    const names = (text) => command !== null && (text.includes(command) || text.includes(`commands.${key}`))
    const seen = verifyPr !== null && (names(verifyPr) || scripts.texts.some(names))
    return { key, set: command !== null, inVerifyPr: seen ? 'yes' : scripts.unseen ? 'not seen' : 'no', inWorkflow: workflows.some(names) }
  })
  const yes = (value) => (value ? 'yes' : 'no')
  const floorText = table(
    ['Check', 'Set', 'In commands.verifyPr', 'In a CI workflow'],
    floor.map((f) => [`commands.${f.key}`, yes(f.set), f.set ? f.inVerifyPr : '-', f.set ? yes(f.inWorkflow) : '-']),
  )
  const text = [exceptionText, '', '#### The floor commands, and what runs them', '', floorText].join('\n')
  return { text, exceptions, floor }
}

// ── the proposals ────────────────────────────────────────────────────────────

function proposals({ limits, tokens, loops, timed, known, exceptions, floor, mainTotal }) {
  const rows = []
  const add = (proposal, evidence, where) => rows.push([rows.length + 1, proposal, evidence, where, ''])
  // 1. the stage with the most agent tokens, over the stage-share limit
  if (tokens.total.tokens > 0) {
    let top = null
    for (const stage of STAGES) {
      const group = tokens.byStage.get(stage)
      if (group !== undefined && (top === null || group.tokens > top.tokens)) top = { stage, tokens: group.tokens }
    }
    if (top !== null && top.tokens * 100 > limits.stageShare * tokens.total.tokens) {
      add(
        `(rule 1) The ${top.stage} stage holds most of the agent tokens: can it use a smaller model, a shorter brief or fewer agents?`,
        `${top.tokens} of ${tokens.total.tokens} tokens (${share(top.tokens, tokens.total.tokens)}; the limit is ${limits.stageShare}%)`,
        'repo workflow',
      )
    }
  }
  // 2. a stage with the loops limit or more loop lines in one epic
  for (const row of loops.rows) {
    if (row.count >= limits.loops) {
      add(`(rule 2) The ${row.stage} stage repeated in ${row.epic}: why, and what would stop it?`, `${row.count} loop lines (the limit is ${limits.loops})`, 'repo workflow')
    }
  }
  // 3. a full run over the run-minutes limit
  const long = timed.filter((run) => run.minutes > limits.runMinutes).sort((a, b) => b.minutes - a.minutes)
  if (long.length > 0) {
    add(
      '(rule 3) Make the full run faster without weakening it (`sl-fast-checks`)',
      `${plural(long.length, 'run')} over ${limits.runMinutes} minutes; the longest ${minutesText(long[0].minutes)} minutes (${long[0].what})`,
      'check',
    )
  }
  // 4. a known failure still ruled fix
  for (const entry of known ?? []) {
    if (entry.ruling === 'fix') add(`(rule 4) Fix the known failure ${cell(entry.id)}, or rule it`, `ruled fix; story ${textOr(entry.story, 'none')}`, 'check')
  }
  // 5. each quality-floor exception
  for (const e of exceptions) {
    add(
      `(rule 5) Is the ${e.key} exception still needed?`,
      `approved by ${cell(e.approvedBy)} on ${e.date}; review by ${e.reviewBy}${e.overdue ? ' (**overdue**)' : ''}`,
      'repo workflow',
    )
  }
  // 6. the main sessions above all agents together
  if (mainTotal !== null && mainTotal > tokens.total.tokens) {
    add("(rule 6) Is the coordinator doing an agent's work?", `the main sessions counted ${mainTotal} tokens (no cache reads); all agents together ${tokens.total.tokens}`, 'repo workflow')
  }
  // 7. a floor command that nothing runs
  for (const f of floor) {
    if (f.set && f.inVerifyPr !== 'yes' && !f.inWorkflow) {
      const evidence =
        f.inVerifyPr === 'no'
          ? `commands.${f.key} is set, but neither commands.verifyPr nor a workflow file names it`
          : `commands.${f.key} is set, but no workflow file names it, and a script commands.verifyPr names cannot be read (not seen)`
      add(`(rule 7) Call commands.${f.key} from commands.verifyPr and from CI (\`sl-quality\`)`, evidence, 'check')
    }
  }
  const text = table(PROPOSAL_HEAD, rows)
  return rows.length === 0 ? `${text}\n\nNo fixed rule fired.` : text
}

// ── the reports, the story files and the per-story table (kit 1.8.0) ────────

const STORY_FILE = /^STORY-(\d{1,4}\.\d{1,4})(?:-[^/]*)?\.md$/
const STORY_NAMED = /STORY-(\d{1,4}\.\d{1,4})(?!\d)/g
const DONE = /^\*\*Status\*\*:[ \t]*Done\b/m
const NOT_RECORDED = 'not recorded'
const storyOrder = (a, b) => {
  const [x, y] = [a, b].map((id) => id.split('.').map(Number))
  return x[0] - y[0] || x[1] - y[1]
}

/** Version order: the numbers, then a release above its labels; labels by their parts, numbers as numbers. */
function versionOrder(a, b) {
  const split = (v) => {
    if (UNRELEASED.test(v)) return { numbers: [0, 0, 0], label: v } // below every numbered release
    const [core, ...label] = v.split('-')
    return { numbers: core.split('.').map(Number), label: label.join('-') }
  }
  const [x, y] = [split(a), split(b)]
  for (let i = 0; i < 3; i++) if (x.numbers[i] !== y.numbers[i]) return x.numbers[i] - y.numbers[i]
  if (x.label === y.label) return 0
  if (x.label === '') return 1
  if (y.label === '') return -1
  return x.label.localeCompare(y.label, 'en', { numeric: true })
}

/** The names of a real folder, or [] (a link, missing, not a folder). */
function namesIn(path) {
  if (kindOf(path) !== 'folder') return []
  try {
    return readdirSync(path)
  } catch {
    return []
  }
}

/** The text of a regular file of at most `max` bytes, or null. */
function textOf(path, max) {
  const read = readRegular(path, max)
  if (read.bytes === undefined) return null
  try {
    return utf8(read.bytes)
  } catch {
    return null
  }
}

/** The reports under docs/releases, oldest first: [{ version, path }]. */
function reports(top) {
  const folder = join(top, 'docs', 'releases')
  return namesIn(folder)
    .filter((name) => name.endsWith('.md') && versioned(name.slice(0, -3)))
    .map((name) => ({ version: name.slice(0, -3), path: join(folder, name) }))
    .sort((a, b) => versionOrder(a.version, b.version))
}

/** The reports committed under docs/releases at `commit` (null: none), oldest first: [{ version, text() }]. */
function committedReports(top, commit) {
  if (commit === null) return []
  const listed = git(top, ['ls-tree', '-z', '--end-of-options', commit, '--', 'docs/releases/'])
  if (!listed.ok) return []
  const found = []
  for (const entry of listed.stdout.toString('utf8').split('\0')) {
    const match = /^100(?:644|755) blob ([0-9a-f]{40,64})\tdocs\/releases\/([^/]+)\.md$/.exec(entry)
    if (match === null || !versioned(match[2])) continue
    const text = () => {
      const size = git(top, ['cat-file', '-s', match[1]])
      if (!size.ok || Number(size.stdout.toString('latin1').trim()) > MAX_REPORT) return null
      const blob = git(top, ['cat-file', 'blob', match[1]])
      try { return blob.ok ? utf8(blob.stdout) : null } catch { return null }
    }
    found.push({ version: match[2], text })
  }
  return found.sort((a, b) => versionOrder(a.version, b.version))
}

/** The newest report below `version` (every report when null), with its text, or null. */
function previousReport(top, version) {
  const below = reports(top).filter((one) => version === null || versionOrder(one.version, version) < 0)
  const last = below[below.length - 1]
  if (last === undefined) return null
  return { ...last, text: textOf(last.path, MAX_REPORT) ?? '' }
}

/** The story files of an epic: [{ id, done }]. */
function storyFiles(top, epic) {
  const folder = join(top, 'docs', 'epics', epic, 'stories')
  const found = []
  for (const name of namesIn(folder)) {
    const match = STORY_FILE.exec(name)
    if (match === null) continue
    const text = textOf(join(folder, name), MAX_STORY)
    found.push({ id: match[1], done: text !== null && DONE.test(text) })
  }
  return found
}

/** Every story id that has a story file under docs/epics/<any epic>/stories/. */
function allStoryIds(top) {
  const ids = new Set()
  for (const epic of namesIn(join(top, 'docs', 'epics'))) {
    for (const name of namesIn(join(top, 'docs', 'epics', epic, 'stories'))) {
      const match = STORY_FILE.exec(name)
      if (match !== null) ids.add(match[1])
    }
  }
  return ids
}

/** The cells of a table line, `\|` kept inside a cell. */
const cellsOf = (line) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim())

/** The rows of every table of a text that has an `Answer` column: [{ n, head, cells, answer }], n counted from 1. */
function answerRows(text) {
  const rows = []
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim().startsWith('|') || !/^\s*\|?\s*:?-{3,}/.test(lines[i + 1] ?? '')) continue
    const head = cellsOf(lines[i])
    const at = head.indexOf('Answer')
    let j = i + 2
    for (; j < lines.length && lines[j].trim().startsWith('|'); j++) {
      if (at === -1) continue
      const cells = cellsOf(lines[j])
      rows.push({ n: rows.length + 1, head, cells, answer: cells[at] ?? '' })
    }
    i = j - 1
  }
  return rows
}
const noAnswer = (answer) => answer.trim() === '' || /^[-–—]+$/.test(answer.trim())

/** The broker's grant and stop events, from events.jsonl.1 and events.jsonl, each lease counted once per type. */
function brokerEvents(system, unread) {
  const given = system.stateDir()
  if (given !== undefined && !isAbsolute(given)) {
    unread.push('SAEN_STATE_DIR is not a full path: the broker events were not read')
    return []
  }
  const folder = join(given === undefined ? join(system.home(), '.saen-kit') : given, 'leases')
  const seen = new Set()
  const events = []
  for (const name of ['events.jsonl.1', 'events.jsonl']) {
    const read = readRegular(join(folder, name), MAX_EVENTS)
    if (read.missing) continue
    if (read.bytes === undefined) {
      unread.push(`the broker's leases/${name} ${read.why}: not read`)
      continue
    }
    for (const line of read.bytes.toString('utf8').split('\n')) {
      let value = null
      try {
        value = JSON.parse(line)
      } catch {
        continue
      }
      if (!isObject(value) || !['grant', 'stop'].includes(value.type) || typeof value.what !== 'string') continue
      if (typeof value.lease === 'string') {
        const key = `${value.type}\0${value.lease}`
        if (seen.has(key)) continue
        seen.add(key)
      }
      const waitedS = typeof value.waitedS === 'number' && Number.isFinite(value.waitedS) && value.waitedS >= 0 ? value.waitedS : 0
      events.push({ type: value.type, what: value.what, waitedS })
    }
  }
  return events
}

/** True when `what` holds the story id, not as a part of a longer number (106.2 is not in 106.22). */
const holdsStory = (what, id) => new RegExp(`(?<![0-9.])${id.replace('.', '\\.')}(?![0-9])`).test(what)

/** The per-story table (R28): wait minutes, builder stops and tokens, this release and the previous report's. */
function perStoryPart(ids, entries, events, previous) {
  if (ids.length === 0) return 'No story: the logs name none and the epics have no story file.'
  const before = new Map()
  if (previous !== null) {
    const lines = previous.text.split(/\r?\n/)
    const from = lines.indexOf('## Per story')
    for (const line of from === -1 ? [] : lines.slice(from + 1)) {
      if (line.startsWith('## ')) break
      const cells = line.startsWith('| ') ? cellsOf(line) : []
      if (STORY.test(cells[0] ?? '') && cells.length >= 4) before.set(cells[0], cells.slice(1, 4))
    }
  }
  const rows = ids.map((id) => {
    const waited = events.filter((one) => one.type === 'grant' && holdsStory(one.what, id)).reduce((sum, one) => sum + one.waitedS, 0)
    const stops = events.filter((one) => one.type === 'stop' && holdsStory(one.what, id)).length
    const counted = entries.filter((entry) => entry.story === id && entry.tokens !== null)
    const tokens = counted.length === 0 ? 'not reported' : String(counted.reduce((sum, entry) => sum + entry.tokens, 0))
    return [id, minutesText(waited / 60), stops, tokens, ...(before.get(id) ?? [NOT_RECORDED, NOT_RECORDED, NOT_RECORDED])]
  })
  const note = previous === null ? 'No previous report: the before figures are not recorded.' : `Before: from the report of ${previous.version}.`
  return [table(['Story', 'Wait minutes', 'Builder stops', 'Tokens', 'Before: wait minutes', 'Before: builder stops', 'Before: tokens'], rows), '', note].join('\n')
}

// ── the check (kit 1.8.0) ────────────────────────────────────────────────────

/** { version, epics }, checked; throws BadArguments. */
function parseCheck(argv) {
  const asked = { version: null, epics: [] }
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i], argv[i + 1]]
    if (flag === OPEN_PROPOSALS && asked.openProposals === undefined) { asked.openProposals = true; i -= 1; continue }
    if (typeof value !== 'string') throw new BadArguments()
    if (flag === '--version' && asked.version === null && versioned(value)) asked.version = value
    else if (flag === '--epic' && EPIC.test(value) && !asked.epics.includes(value)) asked.epics.push(value)
    else throw new BadArguments()
  }
  if (asked.epics.length < 1 || asked.epics.length > MAX_EPICS) throw new BadArguments()
  return asked
}

/** The settings texts that may hold the token hook entries (R53), in order: HEAD's, the local file, the user's. */
function hookSources(system, top, head) {
  const committed = committedFile(top, head, '.claude/settings.json', MAX_REGISTER)
  const local = readRegular(join(top, '.claude', 'settings.local.json'), MAX_REGISTER)
  const user = readRegular(join(system.home(), '.claude', 'settings.json'), MAX_REGISTER)
  return [
    ['.claude/settings.json at HEAD', committed.bytes],
    ['.claude/settings.local.json', local.bytes],
    ['~/.claude/settings.json', user.bytes],
  ]
}

/** For each event, the first source whose hooks run .saen/agent-runs.mjs on it, or null. */
function hookEntries(system, top, head) {
  const runs = (group) => isObject(group) && Array.isArray(group.hooks) && group.hooks.some((hook) => isObject(hook) && typeof hook.command === 'string' && hook.command.includes('.saen/agent-runs.mjs'))
  const sources = hookSources(system, top, head).map(([name, bytes]) => {
    try {
      return [name, bytes === undefined ? null : JSON.parse(utf8(bytes))?.hooks]
    } catch {
      return [name, null]
    }
  })
  return HOOK_EVENTS.map((event) => [event, sources.find(([, hooks]) => isObject(hooks) && Array.isArray(hooks[event]) && hooks[event].some(runs))?.[0] ?? null])
}

/** { lines, ready }: the lines of the check, each `release-report: …` (or model-check's own), [] when ready; the ready line. */
function checkLines(system, top, asked) {
  const lines = []
  const notes = []
  const fail = (text) => lines.push(`${NAME}: ${text}`)
  const head = commitId(top, 'HEAD')
  if (head === null) return { lines: [`${NAME}: git cannot read HEAD`] }
  for (const parts of [['docs'], ['docs', 'epics']]) if (kindOf(join(top, ...parts)) !== 'folder') return { lines: [`${NAME}: ${parts.join('/')} is not a real folder`] }
  for (const epic of asked.epics) if (kindOf(join(top, 'docs', 'epics', epic)) !== 'folder') return { lines: [`${NAME}: docs/epics/${epic} is not a real folder`] }
  // the PR rule (kit 1.8.2): check-gate.mjs beside this file, with checks.pr on; its lines before this check's own.
  // checks.pr comes from the default branch's committed settings, read by opt-in.mjs (R18), never HEAD's.
  const gate = fileURLToPath(new URL('check-gate.mjs', import.meta.url))
  const read = readDefaultChecks(top)
  if (read.error !== undefined) {
    lines.push(`checks: the default branch's .saen/process.json is in error: ${escapeText(read.error).slice(0, 300)}`)
  }
  for (const epic of read.checks?.pr === true ? asked.epics : []) {
    const ran = system.runNode([gate, 'pr', '--epic', epic, ...(asked.head ? ['--head', asked.head] : []), ...(asked.base ? ['--base', asked.base] : [])], top)
    if (ran.code === 0) continue
    const said = `${ran.stdout}${ran.code === 1 ? '' : ran.stderr}`.split('\n').filter((line) => line.trim() !== '')
    const none = `checks: check-gate.mjs pr --epic ${epic} ended with ${ran.code}`
    lines.push(...(said.length > 0 ? said.map(escapeText) : [none]))
  }
  for (const epic of asked.epics) lines.push(...(prRules198(top, epic, null, asked.head ? commitId(top, `refs/heads/${asked.head}`) : head, system) ?? []).filter((l) => !lines.includes(l))) // 1.9.8, 119.3
  // the report, and every Answer of its tables
  // with --head, the report of the branch the PR is for, as committed there (never this work tree's copy)
  const all = asked.head
    ? committedReports(top, commitId(top, `refs/heads/${asked.head}`))
    : reports(top).map((one) => ({ ...one, text: () => textOf(one.path, MAX_REPORT) }))
  const named = (one) => {
    const text = one.text() ?? ''
    const line = /^\*\*Epics in this release:\*\*(.*)$/m.exec(text)?.[1] ?? ''
    return asked.epics.every((epic) => line.includes(`\`${epic}\``))
  }
  const report = asked.version === null ? all.filter(named).pop() : all.find((one) => one.version === asked.version)
  if (report === undefined) fail(`no report for ${asked.version ?? asked.epics.join(', ')}: run release-report.mjs first`)
  else {
    const rows = answerRows(report.text() ?? '')
    for (const row of rows.filter((r) => noAnswer(r.answer))) asked.openProposals && isProposal(row) ? notes.push(`${NAME}: open proposal: row ${row.n}: ${escapeText(row.cells[1] ?? '').slice(0, 200)}`) : fail(`row ${row.n} has no owner answer`)
    // each test listed as made stricter at the commit judged needs an answered row of its own: one listed after the
    // report was written has none (S1)
    const answered = new Set(rows.filter((row) => row.head.join() === STRICTER_HEAD.join() && !noAnswer(row.answer)).map((row) => row.cells[0]))
    const tip = asked.head ? commitId(top, `refs/heads/${asked.head}`) : head
    for (const epic of asked.epics) {
      const list = readStricter(top, tip, epic)
      if (!list.ok) fail(`${epic}: ${escapeText(list.why)}`)
      else for (const one of list.tests.filter((t) => !answered.has(wholeCell(t.path)))) fail(`${epic}: no owner answer for the test made stricter ${wholeCell(one.path)}: write the report again and have its row answered`)
    }
  }
  // the token lines
  for (const epic of asked.epics) {
    const entries = readLogs(top, [epic], [])
    if (entries.length === 0) {
      fail(`no token lines for ${epic}`)
      continue
    }
    for (const story of storyFiles(top, epic).filter((one) => one.done).sort((a, b) => storyOrder(a.id, b.id))) {
      if (!entries.some((entry) => entry.stage === 'build' && entry.story === story.id)) fail(`${story.id} has no build line`)
    }
    if (!entries.some((entry) => entry.main)) fail(`no main-session line for ${epic}`)
    for (const entry of entries) if (!entry.hook && entry.tokens === null && !entry.noteSet) fail(`line ${entry.line} has no tokens and no note`)
  }
  const found = hookEntries(system, top, head)
  const names = hookSources(system, top, head).map(([name]) => name)
  const where = `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`
  for (const [event, source] of found) if (source === null) fail(`hook entry missing: ${event} (not in ${where}); see node .saen/watchman.mjs hooks --print`)
  // the model check (106.23)
  const modelCheck = join(top, '.saen', 'model-check.mjs')
  if (readRegular(modelCheck, MAX_REPORT).bytes !== undefined) {
    for (const epic of asked.epics) {
      const ran = system.runNode([modelCheck, '--epic', epic], top)
      if (ran.code === 0) continue
      const said = `${ran.stdout}${ran.stderr}`.split('\n').filter((line) => line.trim() !== '').map(escapeText)
      lines.push(...(said.length > 0 ? said : [`${NAME}: model-check.mjs --epic ${epic} ended with ${ran.code === null ? 'no exit code' : `exit ${ran.code}`}`]))
    }
  }
  const failureLog = join(top, '.saen', 'failure-log.mjs') // an open failure has no cause yet (kit 1.8.5)
  for (const epic of readRegular(failureLog, MAX_REPORT).bytes === undefined ? [] : asked.epics) {
    const ran = system.runNode([failureLog, 'list', '--epic', epic, '--open'], top)
    const open = failureRows(ran.stdout.toString('utf8'))
    if (ran.code === 0) continue
    const tip = asked.head ? commitId(top, `refs/heads/${asked.head}`) : head
    if (open.length > 0 && tip !== null && epicRules({ top, tip }).now === false) {
      notes.push(`${NAME}: ${epic}: ${open.length} failures have no cause (the epic began before commands.unitAll was set: not refused)`)
      continue
    }
    for (const one of open) fail(`failure ${one.id} has no cause: node .saen/failure-log.mjs explain ${one.id} --epic ${epic} --cause TEXT --fix TEXT --prevent TEXT`)
    if (open.length === 0) fail(`failure-log.mjs list --epic ${epic} --open ended with ${ran.code}`)
  }
  // the previous report's approved rows name a story file (R28)
  const previous = previousReport(top, asked.version ?? report?.version ?? null)
  if (previous !== null) {
    const ids = allStoryIds(top)
    for (const row of answerRows(previous.text)) {
      if (!/^approved?\b/i.test(row.answer.trim())) continue
      const stories = [...row.cells.join(' ').matchAll(STORY_NAMED)].map((m) => m[1])
      if (!stories.some((id) => ids.has(id))) fail(`row ${row.n} of ${previous.version} approved with no story`)
    }
  }
  const cut = lines.length > MAX_CHECK_LINES ? [...lines.slice(0, MAX_CHECK_LINES), `${NAME}: … and ${lines.length - MAX_CHECK_LINES} more`] : lines
  const sources = new Set(found.map(([, source]) => source))
  const held = sources.size === 1 ? `hook entries in ${found[0][1]}` : found.map(([event, source]) => `${event} in ${source}`).join('; ')
  const open = notes.filter((note) => note.startsWith(`${NAME}: open proposal: `)).length
  return { lines: cut, notes, ready: `${NAME}: ready (${held}${open > 0 ? `; open proposals: ${open}` : ''})` }
}

/** `check`: prints its lines, or `release-report: ready`; the exit code. */
function runCheck(argv, system) {
  let asked
  try {
    asked = parseCheck(argv)
  } catch {
    system.err(`${NAME}: the arguments are missing, unknown or badly shaped\n${USAGE}\n`)
    return 2
  }
  try {
    const { top } = openTop(system)
    const { lines, ready, notes = [] } = checkLines(system, top, asked)
    for (const note of notes) system.err(`${note}\n`)
    system.out(lines.length === 0 ? `${ready}\n` : `${lines.join('\n')}\n`)
    return lines.length === 0 ? 0 : 1
  } catch (error) {
    system.out(`${NAME}: the check could not run: ${escapeText(error instanceof Error ? error.message : String(error))}\n`)
    return 1
  }
}

/** The epic folder a branch `<prefix><x>` names: <x> itself, or the one folder `<n>-*` of its number; or null. */
function epicOfBranch(top, branch, prefix = EPIC_PREFIX) {
  const rest = branch.slice(prefix.length)
  if (EPIC.test(rest) && kindOf(join(top, 'docs', 'epics', rest)) === 'folder') return rest
  const number = /^(\d{1,4})(?:[-/]|$)/.exec(rest)?.[1]
  if (number === undefined) return null
  const found = namesIn(join(top, 'docs', 'epics')).filter((name) => EPIC.test(name) && name.startsWith(`${number}-`) && kindOf(join(top, 'docs', 'epics', name)) === 'folder')
  return found.length === 1 ? found[0] : null
}

const EPIC_PREFIX = 'feature/epic-'
/** The text before the first `{` of HEAD's integrationBranch (`feature/epic-{NN}-{slug}` when it is not set). */
function epicPrefix(top) {
  const ran = git(top, ['show', 'HEAD:.saen/process.json'])
  const template = ran.ok ? attemptParse(ran.stdout.toString('utf8'))?.integrationBranch : undefined
  const prefix = typeof template === 'string' ? template.split('{')[0] : ''
  return /^[A-Za-z0-9._/-]{1,100}$/.test(prefix) ? prefix : EPIC_PREFIX
}
const attemptParse = (text) => { try { return JSON.parse(text) } catch { return null } }

/**
 * The check the command guard runs before `gh pr create` (106.22): { refused, lines }. The branch is options.branch
 * (the command's --head, without an `owner:`), else the current branch of options.cwd (the folder the command runs
 * in), else of the current folder; only a branch that starts with the repo's integrationBranch prefix (review B M8)
 * is checked; anything else (a story branch, no repo, a detached HEAD) is never refused.
 */
export function prGate(system = SYSTEM, options = {}) {
  let top
  try {
    top = openTop(typeof options.cwd === 'string' ? { ...system, cwd: () => options.cwd } : system).top
  } catch {
    return { refused: false, lines: [] }
  }
  const ran = typeof options.branch === 'string' && options.branch !== '' ? null : git(top, ['symbolic-ref', '--quiet', '--short', 'HEAD'])
  const branch = ran === null ? options.branch.replace(/^[^:]*:/, '').replace(/^refs\/heads\//, '') : ran.ok ? ran.stdout.toString('utf8').trim() : ''
  const prefix = epicPrefix(top)
  if (!branch.startsWith(prefix)) return { refused: false, lines: [] }
  try {
    const epic = epicOfBranch(top, branch, prefix)
    if (epic === null) return { refused: true, lines: [`${NAME}: no epic folder under docs/epics for ${cell(branch)}`] }
    // the PR rule judges the branch the PR is for: its --head (an `owner:` form names a branch that must be here too)
    const { lines } = checkLines(system, top, { version: null, epics: [epic], head: ran === null ? branch : undefined, base: typeof options.base === 'string' && COMMIT_NAME.test(options.base) ? options.base : undefined })
    return { refused: lines.length > 0, lines }
  } catch (error) {
    return { refused: true, lines: [`${NAME}: the check could not run: ${escapeText(error instanceof Error ? error.message : String(error))}`] }
  }
}

// ── writing ──────────────────────────────────────────────────────────────────

/** Refuses when docs or docs/releases is a link or not a folder, or when the report is already there. */
function checkTarget(top, version) {
  for (const parts of [['docs'], ['docs', 'releases']]) {
    const kind = kindOf(join(top, ...parts))
    if (kind === 'link') refuse(`${parts.join('/')} is a symbolic link`)
    if (kind === 'other') refuse(`${parts.join('/')} is not a folder`)
  }
  try {
    lstatSync(join(top, 'docs', 'releases', `${version}.md`))
    refuse(`a report for ${version} is already there (docs/releases/${version}.md)`)
  } catch (error) {
    if (error instanceof Refusal) throw error
  }
}

/** Writes the report, created new, never through a link. */
function writeReport(top, version, text) {
  checkTarget(top, version)
  for (const parts of [['docs'], ['docs', 'releases']]) {
    const path = join(top, ...parts)
    if (kindOf(path) === 'missing') {
      try {
        mkdirSync(path, { mode: 0o755 })
      } catch (error) {
        if (error.code !== 'EEXIST') refuse(`${parts.join('/')} cannot be made`)
      }
    }
    if (kindOf(path) !== 'folder') refuse(`${parts.join('/')} is not a real folder`)
  }
  let fd
  try {
    fd = openSync(join(top, 'docs', 'releases', `${version}.md`), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)
  } catch (error) {
    refuse(error.code === 'EEXIST' ? `a report for ${version} is already there (docs/releases/${version}.md)` : `docs/releases/${version}.md cannot be made`)
  }
  try {
    fchmodSync(fd, 0o644)
    const bytes = Buffer.from(text, 'utf8')
    let done = 0
    while (done < bytes.length) done += writeSync(fd, bytes, done, bytes.length - done)
  } finally {
    closeSync(fd)
  }
}

// ── the command line ─────────────────────────────────────────────────────────

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(argv, system = SYSTEM) {
  if (argv[0] === 'check') return runCheck(argv.slice(1), system)
  const err = (text) => system.err(`${NAME}: ${text}\n`)
  let asked
  try {
    asked = parse(argv)
  } catch {
    err('the arguments are missing, unknown or badly shaped') // never a value
    system.err(`${USAGE}\n`)
    return 2
  }
  try {
    const { top, gitDir } = openTop(system)
    const head = commitId(top, 'HEAD')
    if (head === null) refuse('git cannot read HEAD')
    const { ok, errors, settings } = readCommitSettings(head, top)
    if (ok !== true) throw new SettingsInError(errors.join('; '))
    const from = asked.from === null ? null : commitId(top, asked.from)
    if (asked.from !== null && from === null) throw new BadArguments('--from is not a commit in this repo')
    for (const parts of [['docs'], ['docs', 'epics']]) {
      const kind = kindOf(join(top, ...parts))
      if (kind === 'link') refuse(`${parts.join('/')} is a symbolic link`)
      if (kind !== 'folder') throw new BadArguments(`${parts.join('/')} is not a folder`)
    }
    for (const epic of asked.epics) {
      if (kindOf(join(top, 'docs', 'epics', epic)) !== 'folder') throw new BadArguments(`docs/epics/${epic} is not a real folder`)
    }
    const { text: template, limits } = readTemplate(top)
    if (!asked.print) checkTarget(top, asked.version)

    const now = new Date(system.now()) // the local date: the day the owner reads the report on
    const today = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n, i) => String(n).padStart(i === 0 ? 4 : 2, '0')).join('-')
    const unread = []
    for (const epic of asked.print ? [] : asked.epics) {
      const got = system.collect?.(top, epic) ?? { ok: true }
      if (!got.ok) err(`tokens of ${epic} not collected (${escapeText(got.why)}); its log is read as it is`)
    }
    const lines = readLogs(top, asked.epics, unread)
    const entries = lines.filter((entry) => !entry.main) // the main session's lines are not a stage
    const mains = mainLogPart(lines.filter((entry) => entry.main))
    const tokens = tokensPart(entries, asked.epics)
    const loops = loopsPart(entries, asked.epics)
    const sessions = sessionsPart(system, asked.sessions, unread)
    const mainTotal = sessions.total ?? mains.total
    const storyIds = new Set(entries.map((entry) => entry.story).filter((story) => story !== '-'))
    for (const epic of asked.epics) for (const story of storyFiles(top, epic)) storyIds.add(story.id)
    const perStory = perStoryPart([...storyIds].sort(storyOrder), entries, brokerEvents(system, unread), previousReport(top, asked.version))
    const runs = runsPart(entries, from === null ? [] : passRecords(top, gitDir, from, head, unread), from)
    const ci = ciPart(system, top, asked.branches, unread)
    const known = registerEntries(top, head, unread)
    const verifyPr = verifyPrOf(top, head)
    const exceptions = exceptionsPart(settings, today, verifyPr, verifyPrScripts(top, head, verifyPr), workflowTexts(top, head, unread))
    const replay = asked.replay === undefined ? {} : readRegular(resolve(system.cwd(), asked.replay), 64 * 1024) // kit 1.9.2
    if (replay.why) unread.push(`the replay file ${escapeText(asked.replay)} ${replay.why}`)
    const speed = speedParts(top, { ...asked, replay: replay.bytes?.toString('utf8') }, system, template, unread) // kit 1.9.0: the speed table and the brief changes
    const endList = endListParts(top, asked.epics, system, unread) // kit 1.9.4: the end list, decisions, judge files, guard counts
    const values = {
      version: asked.version,
      date: today,
      epics: asked.epics.map((epic) => `\`${epic}\``).join(', '),
      tokens: `${tokens.text}\n\n${costPart(lines, settings.tokenWeights ?? {})}`,
      'main-session': mains.text === null ? sessions.text : `${sessions.text}\n\n${mains.text}`,
      loops: loops.text,
      runs: `${runs.text}\n\n${noReviewText(top, asked.epics, system)}\n\n${await releaseText(top, asked.epics, system)}`,
      ci,
      'per-story': perStory,
      'known-failures': knownPart(known),
      exceptions: exceptions.text,
      unread: unread.length === 0 ? 'Nothing: every input was read.' : unread.map((item) => `- ${item}`).join('\n'),
      usage: `${usagePart(system, top, asked.epics)}\n\n${await findingsPart(system, top, asked.epics, entries, head)}`,
      proposals: proposals({ limits, tokens, loops, timed: runs.timed, known, exceptions: exceptions.exceptions, floor: exceptions.floor, mainTotal }),
    }
    const listed = withMockups(fill(template, values), top, asked.epics, system.approvals) // kit 1.9.0: the changed mockups, first
    const end = `${endList.end}\n\nOpen proposals: ${answerRows(values.proposals).filter((r) => isProposal(r) && noAnswer(r.answer)).length} (rows of "Proposed changes" the owner answers; an epic the driver closes opens its PR with them open)`
    const report = withEndList(withSpeed(listed, speed), { ...endList, end }) // kit 1.9.5: the count, in the end list
    if (asked.print) system.out(report.endsWith('\n') ? report : `${report}\n`)
    else writeReport(top, asked.version, report.endsWith('\n') ? report : `${report}\n`)
    for (const item of unread) err(`could not read: ${item}`)
    if (!asked.print) system.out(`${NAME}: wrote docs/releases/${asked.version}.md${unread.length > 0 ? `; ${plural(unread.length, 'item')} could not be read` : ''}\n`)
    return unread.length > 0 ? 1 : 0
  } catch (error) {
    if (error instanceof BadArguments) {
      err(`${escapeText(error.message || 'the arguments are missing, unknown or badly shaped')}; nothing written`)
      system.err(`${USAGE}\n`)
      return 2
    }
    if (error instanceof SettingsInError) {
      err(`refused: HEAD's .saen/process.json is in error: ${escapeText(error.message)}; nothing written`)
      return 3
    }
    if (error instanceof Refusal) err(`refused: ${escapeText(error.message)}; nothing written`)
    else err(`an error: ${escapeText(error instanceof Error ? error.message : String(error))}; nothing written`)
    return 1
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it (`node <folder>`, or `node x` for
 * x.js); null when it was not started but imported. (As in local-gate.mjs.)
 */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'search' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') {
  process.exitCode = await main(process.argv.slice(2))
} else if (started !== null) {
  process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`)
  process.exitCode = 2
}
