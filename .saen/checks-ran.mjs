#!/usr/bin/env node
// checks-ran.mjs: says whether every check the repo expects ran on a commit and passed, so a cancelled, skipped,
// missing or still-running check is never read as green.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git, and `gh` (the GitHub CLI) for GET requests only. It changes nothing.
//
//   node .saen/checks-ran.mjs --commit <commit> --base <commit> [--remote <name>]
//
// Exit codes: 0 every expected check passed on the commit, or optIn.checksRan is off at the base; 1 an expected
// check is missing, not finished or did not succeed, the base is not on the default branch (THE BASE), or GitHub
// could not be read (gh missing or not signed in, an HTTP error, a rate limit, a reply that cannot be parsed or does
// not add up): "not proven" is never 0; 2 bad
// arguments (also a --commit or --base that is not a commit here), or the script was not started from its file but
// as a folder, through stdin or with -e; 3 the base's settings are in error.
//
// THE COMMITS. --commit and --base must be names safe to hand to git (opt-in.mjs's isCommitName, and only letters,
// digits and . _ / ~ ^ -, the first a letter or a digit). Each is turned into a full commit id here, once; a name
// that fits more than one thing is refused. Only that full id ever reaches GitHub, so a branch that moves while this
// runs cannot change the answer, and GitHub never reads a name as a branch.
//
// THE BASE must be on the default branch, the same proof judge-check.mjs gives: the default branch is the one
// refs/remotes/<remote>/HEAD names, or `main` when there is no such ref, and the default ref is
// refs/remotes/<remote>/<that branch> (<remote> is --remote, default origin). The base must be the default ref's
// commit or one before it (git merge-base --is-ancestor). A commit only the branch has (the pull request's own head,
// say) is refused with exit 1, "fetch the default branch, or pass a commit on it", and gh is not started; so is a
// missing default ref, and a shallow clone, whose history is cut short.
//
// THE SETTINGS. optIn.checksRan and ci.expectedChecks are read from the BASE commit's .saen/process.json
// (readCommitSettings), never from the work tree or --commit's copy, and the base is on the default branch (THE
// BASE): a pull request cannot shorten the list or turn the switch off. Off at the base: one line, exit 0, gh is not started. In error at the base (the switch on with no
// expected checks is one): exit 3, gh is not started.
//
// THE REPO ON GITHUB is the remote's push URL (`git remote get-url --push`, default remote origin), read by
// local-gate.mjs's githubRepo: https://github.com/<owner>/<repo>, git@github.com:<owner>/<repo> or
// ssh://git@github.com/<owner>/<repo>. The URL is never printed: it can hold a login.
//
// WHAT IS READ, with `gh api --hostname github.com <path>` (GET: no method and no field is ever passed; --hostname
// so GH_HOST cannot send it elsewhere), page by page with per_page=100 and page=1, 2, ... until a page holds fewer
// than 100 items (at most 100 pages):
//   - repos/<owner>/<repo>/commits/<id>/check-runs?filter=all&per_page=100&page=N   the check runs, every attempt
//     (filter=all; GitHub's default, latest, would hide an older attempt but also decides "latest" by its own rule)
//   - repos/<owner>/<repo>/commits/<id>/status?per_page=100&page=N                  the combined status
// Each reply must be a JSON object with a whole-number total_count, the same on every page, and a list
// (check_runs, statuses) of well-shaped items. The items read must equal total_count; otherwise exit 1.
//
// HOW AN ENTRY PASSES (opt-in.mjs's ci.expectedChecks):
//   - "<name>": the check runs with exactly that name, from any app;
//   - { "name", "appId" }: the check runs with exactly that name from that GitHub App only; a same-named run from
//     another app is not counted, and its row says so;
//   - { "context" }: the commit status with exactly that context.
// A check-run entry: its runs are grouped by check suite; in each suite the latest attempt is the one with the
// latest started_at (a run with no started_at counts as the latest), then the highest id. It passes only when at
// least one suite has it and the latest run of every suite is `completed` with conclusion `success`. A commit status
// never satisfies a check-run entry, and a check run never satisfies a status entry. A status entry passes only when
// the combined status lists that context with state `success` (when it lists it more than once, the latest by
// updated_at, then id, counts).
//
// THE TABLE on stdout, one row per entry: name, source (the app id, `any app`, or `status`), suites seen, state,
// conclusion, verdict, and a note; then `checks-ran: <n> of <m> expected checks passed on <commit> (the list from the
// base <base>)`, both full ids. Every text
// from GitHub or the settings is printed with control and bidi characters escaped (\xNN, \uNNNN) and a backslash
// written twice, so a name cannot add a row or colour the terminal.
//
// WHICH REPO. opt-in.mjs's openRepo chooses it from the working folder; every git command runs in its top folder
// with SAFE_GIT, gitEnv and --no-replace-objects.
//
// WHAT THIS DOES NOT COVER. It proves that the expected checks ran and passed, not that they judge honestly. A pull
// request run by a `pull_request` workflow can edit the workflow behind a check and make it pass, or add a job with
// the same name that echoes success (both are GitHub Actions, so an app id does not tell them apart): that is
// judge-check.mjs's job, and the CI pattern in the sl-quality skill runs the judge from main. A commit status can
// be posted by anyone with write access to the repo. A check that GitHub never creates (a workflow that does not
// start) is caught only because the list names it: the list must name every required check. GitHub lists check
// runs from at most the 1000 most recent check suites of a commit. It trusts the `git`, `node` and `gh` that PATH
// and the system give, gh's own login, and every process of this user.
//
// Importing this file runs nothing. It exports main and SYSTEM, for its tests; a test passes its own system to main.
import { spawnSync } from 'node:child_process'
import { existsSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, isAbsolute } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { githubRepo } from './local-gate.mjs'
import { gitEnv, isCommitName, openRepo, readCommitSettings, SAFE_GIT } from './opt-in.mjs'

const NAME = 'checks-ran'
const SETTINGS_FILE = '.saen/process.json'
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
// a commit's name: a commit id, a ref name or HEAD~N; nothing a shell would expand
const COMMIT_NAME = /^[A-Za-z0-9][A-Za-z0-9._/~^-]{0,255}$/
const REMOTE_NAME = /^[A-Za-z0-9._][A-Za-z0-9._-]{0,99}$/
const BRANCH_PART = /^[A-Za-z0-9._/-]{1,200}$/
// a control character, or one that changes how text is shown
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu // eslint-disable-line no-control-regex
const PER_PAGE = 100
const MAX_PAGES = 100
const MAX_GIT_BYTES = 16 * 1024 * 1024
const MAX_GH_BYTES = 64 * 1024 * 1024
const GIT_TIMEOUT_MS = 120_000
const GH_TIMEOUT_MS = 120_000
const USAGE = 'usage: node .saen/checks-ran.mjs --commit <commit> --base <commit> [--remote <name>]'

// ── the system ───────────────────────────────────────────────────────────────

/** Everything this script asks of the system besides git. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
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
const isId = (value) => Number.isSafeInteger(value) && value >= 0
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`

/** Text safe to print on one line: a backslash twice, a control or hidden character as \xNN or \uNNNN. */
function escapeText(text) {
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(HIDDEN, (c) => {
      const code = c.charCodeAt(0)
      return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
    })
}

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
  return {
    ok: !ran.error && ran.status === 0,
    status: ran.error ? null : ran.status,
    stdout: ran.stdout ?? Buffer.alloc(0),
    stderr: (ran.stderr ?? Buffer.alloc(0)).toString('utf8'),
  }
}

// ── the arguments ────────────────────────────────────────────────────────────

/** { commit, base, remote }, checked; throws BadArguments. */
function parse(argv) {
  const asked = { commit: null, base: null, remote: null }
  const flags = { '--commit': 'commit', '--base': 'base', '--remote': 'remote' }
  const bad = () => {
    throw new BadArguments()
  }
  for (let i = 0; i < argv.length; i += 2) {
    const key = Object.hasOwn(flags, argv[i]) ? flags[argv[i]] : null
    if (key === null || asked[key] !== null || i + 1 >= argv.length) bad()
    asked[key] = argv[i + 1]
  }
  for (const key of ['commit', 'base']) {
    if (!isCommitName(asked[key]) || !COMMIT_NAME.test(asked[key])) bad()
  }
  if (asked.remote === null) asked.remote = 'origin'
  if (!REMOTE_NAME.test(asked.remote) || asked.remote.includes('..')) bad()
  return asked
}

// ── the repo and the commits ─────────────────────────────────────────────────

/** The repo's top folder. Refuses unless openRepo answers with one. */
function openTop(system) {
  const { ok, error, top } = openRepo(system.cwd())
  if (ok !== true || typeof top !== 'string' || !isAbsolute(top)) refuse(error || 'the repo cannot be read')
  return top
}

/** The full id that a name gives, peeled to a commit. Not a commit here: BadArguments. Fits more than one: refused. */
function commitId(top, name, flag) {
  const ran = git(top, ['-c', 'core.warnAmbiguousRefs=true', 'rev-parse', '--verify', '--end-of-options', `${name}^{commit}`])
  const id = ran.ok ? ran.stdout.toString('latin1').trim() : ''
  if (!COMMIT.test(id)) throw new BadArguments(`${flag} ${escapeText(name)} is not a commit in this repo`)
  if (/is ambiguous/.test(ran.stderr)) refuse(`${escapeText(name)} is the name of more than one thing; give the commit's full id`)
  return id
}

/** The default ref (THE BASE at the top of this file): refs/remotes/<remote>/<branch>. Refuses when it is missing. */
function defaultRef(top, remote) {
  const prefix = `refs/remotes/${remote}/`
  const asked = git(top, ['symbolic-ref', '--quiet', `${prefix}HEAD`])
  let ref = `${prefix}main`
  if (asked.ok) {
    const named = asked.stdout.toString('latin1').trim()
    const branch = named.startsWith(prefix) ? named.slice(prefix.length) : ''
    if (!BRANCH_PART.test(branch) || branch.includes('..') || branch === 'HEAD') refuse(`${prefix}HEAD names a ref this script cannot use`)
    ref = named
  }
  const found = git(top, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])
  if (!found.ok || !COMMIT.test(found.stdout.toString('latin1').trim())) {
    refuse(`the default branch (${ref}) is not in this repo: fetch the default branch, or pass a commit on it`)
  }
  return ref
}

/** Refuses unless `base` (a full id) is the default ref's commit or one before it, in a clone that is not shallow. */
function onDefaultBranch(top, base, remote) {
  const shallow = git(top, ['rev-parse', '--is-shallow-repository'])
  const answer = shallow.stdout.toString('latin1').trim()
  if (!shallow.ok || (answer !== 'true' && answer !== 'false')) refuse('git cannot say whether this clone is shallow')
  if (answer === 'true') refuse('this clone is shallow, so its history is cut short: fetch the default branch with its history')
  const ref = defaultRef(top, remote)
  const ancestor = git(top, ['merge-base', '--is-ancestor', base, ref])
  if (ancestor.status === 1) refuse(`--base ${base} is not on the default branch (${ref}): fetch the default branch, or pass a commit on it`)
  if (!ancestor.ok) refuse(`git cannot say whether ${base} is on the default branch (${ref})`)
}

/** { owner, repo } from the remote's push URL. */
function remoteRepo(top, remote) {
  const asked = git(top, ['remote', 'get-url', '--push', remote])
  if (!asked.ok) refuse(`there is no remote named ${remote}`)
  let url = ''
  try {
    url = new TextDecoder('utf-8', { fatal: true }).decode(asked.stdout).replace(/\n$/, '')
  } catch {
    // not UTF-8: not a github.com URL
  }
  const found = githubRepo(url)
  if (found === null) {
    refuse(
      `the remote ${remote} is not a github.com repo (https://github.com/<owner>/<repo>, git@github.com:<owner>/<repo> ` +
        'or ssh://git@github.com/<owner>/<repo>); nothing was read',
    )
  }
  return found
}

// ── reading GitHub ───────────────────────────────────────────────────────────

/** One GET through gh; the parsed JSON. Refuses on any failure. */
function getJson(system, top, path) {
  const ran = system.runGh(['api', '--hostname', 'github.com', path], top)
  if (ran.missing) refuse('gh (the GitHub CLI) is not installed or not on PATH; install it and run gh auth login: not proven')
  if (ran.code !== 0) refuse(`gh api ${path} failed (${ran.code === null ? 'it did not finish' : `exit ${ran.code}`}): ${oneLine(ran.stderr)}: not proven`)
  try {
    return JSON.parse(Buffer.isBuffer(ran.stdout) ? ran.stdout.toString('utf8') : String(ran.stdout))
  } catch {
    return refuse(`gh api ${path} did not print JSON: not proven`)
  }
}

/** Every item of a paged list. `check` returns the item checked, or null when it is badly shaped. */
function readAll(system, top, what, pathOf, listKey, check) {
  const items = []
  let total = null
  for (let page = 1; ; page++) {
    if (page > MAX_PAGES) refuse(`the ${what} have more than ${MAX_PAGES} pages: not proven`)
    const path = pathOf(page)
    const reply = getJson(system, top, path)
    if (!isObject(reply) || !isId(reply.total_count) || !Array.isArray(reply[listKey])) {
      refuse(`gh api ${path} did not give an object with total_count and ${listKey}: not proven`)
    }
    if (total === null) total = reply.total_count
    else if (reply.total_count !== total) refuse(`the ${what} changed total_count between pages (${total}, then ${reply.total_count}): not proven`)
    for (const raw of reply[listKey]) {
      const item = check(raw)
      if (item === null) refuse(`gh api ${path} gave an item in ${listKey} that is badly shaped: not proven`)
      items.push(item)
    }
    if (reply[listKey].length < PER_PAGE) break
  }
  if (items.length !== total) refuse(`the ${what} do not add up: ${items.length} read, total_count says ${total}: not proven`)
  return items
}

const textOrNull = (value) => value === null || typeof value === 'string'
const timeOf = (value) => {
  if (value === null || value === undefined) return Infinity // no time: counts as the latest
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? Infinity : ms
}

function checkRun(raw) {
  if (!isObject(raw) || !isId(raw.id) || typeof raw.name !== 'string' || typeof raw.status !== 'string') return null
  if (!textOrNull(raw.conclusion ?? null) || !textOrNull(raw.started_at ?? null)) return null
  const suite = raw.check_suite ?? null
  const app = raw.app ?? null
  if (suite !== null && !(isObject(suite) && isId(suite.id))) return null
  if (app !== null && !(isObject(app) && isId(app.id))) return null
  return {
    id: raw.id,
    name: raw.name,
    status: raw.status,
    conclusion: raw.conclusion ?? null,
    started: timeOf(raw.started_at),
    suite: suite === null ? 'none' : String(suite.id),
    app: app === null ? null : app.id,
  }
}

function commitStatus(raw) {
  if (!isObject(raw) || typeof raw.context !== 'string' || typeof raw.state !== 'string') return null
  if (raw.id !== undefined && !isId(raw.id)) return null
  if (!textOrNull(raw.updated_at ?? null)) return null
  return { id: raw.id ?? 0, context: raw.context, state: raw.state, updated: timeOf(raw.updated_at ?? raw.created_at ?? null) }
}

// ── judging ──────────────────────────────────────────────────────────────────

const later = (a, b, time) => (a[time] !== b[time] ? a[time] > b[time] : a.id > b.id)

/** One row for a check-run entry. */
function judgeRun(entry, runs, statuses) {
  const name = typeof entry === 'string' ? entry : entry.name
  const appId = typeof entry === 'string' ? null : entry.appId
  const named = runs.filter((run) => run.name === name)
  const counted = appId === null ? named : named.filter((run) => run.app === appId)
  const others = named.length - counted.length
  const notes = []
  if (others > 0) notes.push(`${plural(others, 'run')} of this name from another app not counted`)
  const row = { name, source: appId === null ? 'any app' : `app ${appId}`, suites: '-', state: '-', conclusion: '-', passed: false, verdict: 'missing', notes }
  if (counted.length === 0) {
    if (statuses.some((status) => status.context === name)) notes.push('a commit status of this name does not count')
    return row
  }
  const latest = new Map()
  for (const run of counted) {
    const kept = latest.get(run.suite)
    if (kept === undefined || later(run, kept, 'started')) latest.set(run.suite, run)
  }
  const suites = [...latest.values()]
  row.suites = plural(suites.length, 'suite')
  if (appId === null) row.source = `app ${[...new Set(suites.map((run) => (run.app === null ? 'none' : run.app)))].join(',')}`
  const bad = suites.find((run) => run.status !== 'completed' || run.conclusion !== 'success')
  const shown = bad ?? suites[0]
  row.state = shown.status
  row.conclusion = shown.conclusion ?? '-'
  if (bad === undefined) {
    row.passed = true
    row.verdict = 'passed'
  } else {
    row.verdict = bad.status === 'completed' ? `not passed: ${bad.conclusion ?? 'no conclusion'}` : `not passed: ${bad.status}`
  }
  return row
}

/** One row for a status entry. */
function judgeStatus(entry, runs, statuses) {
  const { context } = entry
  const notes = []
  const row = { name: context, source: 'status', suites: '-', state: '-', conclusion: '-', passed: false, verdict: 'missing', notes }
  let kept = null
  for (const status of statuses) {
    if (status.context === context && (kept === null || later(status, kept, 'updated'))) kept = status
  }
  if (kept === null) {
    if (runs.some((run) => run.name === context)) notes.push('a check run of this name does not count')
    return row
  }
  row.state = kept.state
  row.passed = kept.state === 'success'
  row.verdict = row.passed ? 'passed' : `not passed: ${kept.state}`
  return row
}

function table(rows) {
  const head = ['check', 'source', 'suites', 'state', 'conclusion', 'verdict', 'note']
  const cells = rows.map((row) => [row.name, row.source, row.suites, row.state, row.conclusion, row.verdict, row.notes.join('; ') || '-'].map(escapeText))
  const widths = head.map((title, i) => Math.max(title.length, ...cells.map((line) => line[i].length)))
  const line = (parts) => parts.map((part, i) => (i === parts.length - 1 ? part : part.padEnd(widths[i]))).join('  ')
  return [line(head), ...cells.map(line)].map((text) => `${text}\n`).join('')
}

// ── the command line ─────────────────────────────────────────────────────────

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(argv, system = SYSTEM) {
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
    const top = openTop(system)
    const commit = commitId(top, asked.commit, '--commit')
    const base = commitId(top, asked.base, '--base')
    onDefaultBranch(top, base, asked.remote)
    const { ok, errors, settings } = readCommitSettings(base, top)
    if (ok !== true) throw new SettingsInError(errors.join('; '))
    if (settings.optIn.checksRan !== true) {
      system.out(`${NAME}: optIn.checksRan is off at the base ${base}, so nothing was checked\n`)
      return 0
    }
    const expected = settings.ci.expectedChecks
    const { owner, repo } = remoteRepo(top, asked.remote)
    const where = `repos/${owner}/${repo}/commits/${commit}`
    const runs = readAll(system, top, 'check runs', (page) => `${where}/check-runs?filter=all&per_page=${PER_PAGE}&page=${page}`, 'check_runs', checkRun)
    const statuses = readAll(system, top, 'commit statuses', (page) => `${where}/status?per_page=${PER_PAGE}&page=${page}`, 'statuses', commitStatus)
    const rows = expected.map((entry) => (isObject(entry) && Object.hasOwn(entry, 'context') ? judgeStatus(entry, runs, statuses) : judgeRun(entry, runs, statuses)))
    const passed = rows.filter((row) => row.passed).length
    system.out(table(rows))
    system.out(`${NAME}: ${passed} of ${expected.length} expected checks passed on ${commit} (the list from the base ${base})\n`)
    return passed === expected.length ? 0 : 1
  } catch (error) {
    if (error instanceof BadArguments) {
      err(error.message || 'the arguments are missing, unknown or badly shaped')
      system.err(`${USAGE}\n`)
      return 2
    }
    if (error instanceof SettingsInError) {
      err(`refused: the base's ${SETTINGS_FILE} is in error: ${escapeText(error.message)}`)
      return 3
    }
    if (error instanceof Refusal) err(`refused: ${error.message}`)
    else err(`an error: ${escapeText(error instanceof Error ? error.message : String(error))}`)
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
