#!/usr/bin/env node
// sessions.mjs: claims, replaces and releases the lead and worker roles of kit 1.8.3, and writes the pointer lines of
// docs/epics/SESSION-ACTIVE.md. In pair mode it is the only writer of that file (the command guard refuses others).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git, opt-in.mjs and session-roles.mjs (the file's format and the roles: see there).
//
//   node .saen/sessions.mjs show
//   node .saen/sessions.mjs claim lead --session <id> [--replace]
//   node .saen/sessions.mjs claim worker --session <id> --epic <folder>
//   node .saen/sessions.mjs release lead|worker
//   node .saen/sessions.mjs pointer --epic <dir> --branch <branch> --handoff <path>
//
// show prints `sessions.mode: <single|pair|error>` (from the default refs' committed settings), in pair mode a line
// `not enforced: <entry> is missing` for each hook entry the pair rules need and do not have (session-roles.mjs), then
// `lead:`, `former leads:` and `worker:`. claim writes the role's line, for the calling session only: Claude Code gives
// a session's commands its id in CLAUDE_CODE_SESSION_ID, and a --session that is another id is refused. That variable
// is not documented and a command can set it, so it stops a mistake only; in pair mode the command guard compares the
// id with the hook call's own session. Without the variable (a terminal outside Claude Code) the claim is the owner's.
// The lead is claimed in the main worktree, and the worker in the epic's own (session-roles.mjs epicTree), so a lead
// that was cleared does not become the worker by mistake. This script sees the folder it runs in; the command guard
// checks the session's project root, which a `cd` does not change. Another session's lead role is taken only with
// --replace, and by a session only when the held lead's log was not written for 3 minutes (a clear stops it; the owner,
// in a terminal outside Claude Code, need not wait). The old lead becomes the top `Former lead:` line (at most 20 kept,
// the oldest dropped). A held worker role is never replaced: it is released first. One id never holds two roles, and a
// former lead is never the worker. A lead that claims again leaves the former leads' list. release removes the role's
// line; a released lead becomes a former lead, so the records it wrote still name a lead. A released worker adds the
// line AFTER_WORKER: the release check and its fixes need a worker. Each pointer value is checked
// for its shape, so it cannot add a line. pointer rewrites the three pointer lines (`# Active Session`, `Epic:`,
// `Handoff:`) and keeps every other line.
//
// The file written is the main worktree's (session-roles.mjs activeFile), whichever worktree this runs in. Each write
// holds <git common folder>/saen-sessions.lock (made with O_EXCL; waited on up to 2 s; one older than 30 s is taken
// as left behind), reads the file, writes a temporary file beside it and renames it over the file, so two sessions
// that claim at once never leave it half written: one wins and the other sees its claim. A file that is a link,
// a folder, another user's, over 64 KiB or in error is not written: fix or remove it by hand. Nor is one git tracks: a
// checkout would bring back old roles. show has a `note:` line when it is tracked, or not ignored (then `git stash -u`
// and `git clean` take it away; the command guard refuses those in pair mode).
//
// Exit codes: 0 done; 1 refused (a role held, the file unreadable or in error, the lock busy); 2 usage (a --session
// that is not a lower-case UUID, a bad --epic, --branch or --handoff: nothing is written); 3 settings in error, in the
// work tree or as session-roles.mjs readMode finds them.
//
// DRIVER SESSIONS (kit 1.9.2, docs/workflow/drive.md). drive.mjs claims the worker role in pair mode with its own id
// (this script's main, run in the epic's worktree), and adds one line to `<state folder>/drive/sessions.jsonl` for each
// session it starts, before it starts it: { session, driver, epic, time } (the state folder: SAEN_STATE_DIR, a full
// path, else ~/.saen-kit, as run-ledger.mjs has it). driverOf(id) reads it: { driver, epic } for a listed id; { why }
// when the file is there but is a link, another user's, over 4 MiB or unreadable, so that a caller takes every id as a
// driver's; else null. drivenHere(id) is true when this process runs inside the driver's session `id`
// (SAEN_DRIVE_SESSION, set by drive.mjs; a hook gets its session's environment). A driver session never counts as the
// owner (approvals-transcript.mjs, override-first.mjs); in pair mode a listed session of the driver that holds the
// worker role is the worker (pair-guard.mjs). A mistake guard like the rest: any process of this user can add a line.
// epicDriven(epic) is true only when the list holds a line of that epic (a session its driver started); false when it
// holds none or cannot be read (story-ready-records.mjs: a READY's --driven counts only then).
// Exports: SYSTEM, main(args, system), DRIVEN, driverOf(id, system), epicDriven(epic, system), drivenHere(id, env).
// Importing runs nothing.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
  closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, writeSync,
} from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, readWorkTreeSettings, SAFE_GIT } from './opt-in.mjs'
import * as roles from './session-roles.mjs'

const USAGE = [
  'usage: node .saen/sessions.mjs show',
  '       node .saen/sessions.mjs claim lead --session <id> [--replace]',
  '       node .saen/sessions.mjs claim worker --session <id> --epic <folder>',
  '       node .saen/sessions.mjs release lead|worker',
  '       node .saen/sessions.mjs pointer --epic <dir> --branch <branch> --handoff <path>',
].join('\n')
const HEADER = '# Active Session — Auto-generated by /sl-sync-it'
const ROLE_STARTS = ['Lead:', 'Former lead:', 'Worker:']
const POINTER_STARTS = ['# Active Session', 'Epic:', 'Handoff:']
const LOCK = 'saen-sessions.lock'
const STALE_MS = 30_000
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*\/$)(?!.*\.lock$)[A-Za-z0-9._/-]{1,200}$/
const AFTER_WORKER = 'sessions: the release check and its fixes run in a worker: release it after that check passes, ' +
  'or claim a new one'
// docs/releases/checks/ is the release checklist's folder (release-checks.mjs), never a handoff's slug (kit 1.9.8)
const HANDOFF = /^docs\/(?:epics|releases)\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/HANDOFF\.md$/
const CHECKLIST = /^docs\/releases\/checks\//i // any case: a folder name that differs only in case is the same on macOS
// eslint-disable-next-line no-control-regex
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g

/** Everything this script asks of the system. A test passes its own. */
export const SYSTEM = Object.freeze({
  ...roles.SYSTEM,
  cwd: () => process.cwd(),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  now: () => Date.now(),
  lockMs: 2000,
  session: () => process.env.CLAUDE_CODE_SESSION_ID ?? null,
})

const short = (id) => id.slice(0, 8)
const stamp = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z')
const show = (text) => String(text).replace(HIDDEN, '?')

class Stop extends Error {
  constructor(code, line) {
    super(line)
    this.code = code
  }
}
const stop = (code, line) => {
  throw new Stop(code, line)
}

// ── arguments ────────────────────────────────────────────────────────────────

/** { command, role, session, epic, branch, handoff, replace } or a Stop(2). */
function parse(args) {
  const [command, ...rest] = args
  const got = { command, role: null, replace: false }
  const takes = {
    show: [], claim: ['--session', '--epic', '--replace'], release: [], pointer: ['--epic', '--branch', '--handoff'],
  }
  if (!Object.hasOwn(takes, command)) stop(2, 'sessions: the command must be show, claim, release or pointer')
  if (command === 'claim' || command === 'release') {
    got.role = rest.shift()
    if (got.role !== 'lead' && got.role !== 'worker') stop(2, `sessions: ${command} takes lead or worker`)
  }
  const seen = new Set()
  while (rest.length > 0) {
    const option = rest.shift()
    if (!takes[command].includes(option)) stop(2, `sessions: ${command} does not take ${show(option)}`)
    const key = option.slice(2)
    if (seen.has(option)) stop(2, `sessions: ${option} is given twice`)
    seen.add(option)
    if (option === '--replace') got.replace = true
    else if (rest.length === 0 || rest[0].startsWith('--')) stop(2, `sessions: ${option} needs a value`)
    else got[key] = rest.shift()
  }
  if (command === 'claim') {
    if (typeof got.session !== 'string' || !roles.ID.test(got.session)) {
      stop(2, 'sessions: --session must be a session id, a lower-case UUID')
    }
    if (got.role === 'worker' && got.epic === undefined) stop(2, 'sessions: claim worker needs --epic <folder>')
    if (got.role === 'lead' && got.epic !== undefined) stop(2, 'sessions: claim lead takes no --epic')
    if (got.role === 'worker' && got.replace) stop(2, 'sessions: claim worker takes no --replace; release it first')
  }
  if (got.epic !== undefined && !roles.EPIC.test(got.epic)) stop(2, 'sessions: --epic must be an epic folder name')
  if (command === 'pointer') {
    if (got.epic === undefined || got.branch === undefined || got.handoff === undefined) {
      stop(2, 'sessions: pointer needs --epic, --branch and --handoff')
    }
    if (!BRANCH.test(got.branch)) stop(2, 'sessions: --branch must be a branch name')
    const where = 'docs/epics/<dir>/HANDOFF.md or docs/releases/<slug>/HANDOFF.md'
    if (!HANDOFF.test(got.handoff) || CHECKLIST.test(got.handoff)) stop(2, `sessions: --handoff must be ${where}`)
  }
  return got
}

// ── the roles ────────────────────────────────────────────────────────────────

/** The roles after a claim or a release, and what to print; or a Stop(1). */
function change(active, got, now) {
  const next = { lead: active.lead, formerLeads: [...active.formerLeads], worker: active.worker }
  const id = got.session
  const toFormer = (lead) => {
    next.formerLeads = [{ id: lead.id, until: stamp(now) }, ...next.formerLeads].slice(0, roles.MAX_FORMER)
  }
  if (got.command === 'release') {
    const held = next[got.role]
    if (held === null) return { next, said: `sessions: there is no ${got.role}` }
    if (got.role === 'lead') toFormer(held)
    next[got.role] = null
    const after = got.role === 'worker' ? `\n${AFTER_WORKER}` : ''
    return { next, said: `sessions: the ${got.role} ${short(held.id)} is released${after}` }
  }
  const other = got.role === 'lead' ? 'worker' : 'lead'
  if (next[other]?.id === id) stop(1, `sessions: ${short(id)} already holds the ${other}`)
  const held = next[got.role]
  if (got.role === 'lead') {
    if (held?.id === id) return { next, said: `sessions: ${short(id)} is the lead already` }
    if (held !== null && !got.replace) stop(1, `sessions: the lead is ${short(held.id)}; use --replace`)
    next.formerLeads = next.formerLeads.filter((former) => former.id !== id)
    if (held !== null) toFormer(held)
    next.lead = { id, since: stamp(now) }
    const former = held === null ? '' : `; ${short(held.id)} is a former lead`
    return { next, said: `sessions: ${short(id)} is the lead${former}` }
  }
  if (next.formerLeads.some((former) => former.id === id)) {
    stop(1, `sessions: ${short(id)} was a lead; a former lead is never the worker`)
  }
  if (held?.id === id && held.epic === got.epic) return { next, said: `sessions: ${short(id)} is the worker already` }
  if (held !== null) stop(1, `sessions: the worker is ${short(held.id)}; release it first`)
  next.worker = { id, since: stamp(now), epic: got.epic }
  return { next, said: `sessions: ${short(id)} is the worker (epic ${got.epic})` }
}

/** The file's new text: its other lines kept, the pointer lines replaced when given, the role lines last. */
function render(text, next, pointer) {
  let lines = text === '' ? [] : text.replace(/\n$/, '').split('\n')
  lines = lines.filter((line) => !ROLE_STARTS.some((start) => line.startsWith(start)))
  if (pointer !== null) lines = [...pointer, ...lines.filter((line) => !POINTER_STARTS.some((s) => line.startsWith(s)))]
  else if (lines.length === 0) lines = [HEADER]
  if (next.lead) lines.push(`Lead: ${next.lead.id} | Since: ${next.lead.since}`)
  for (const former of next.formerLeads) lines.push(`Former lead: ${former.id} | Until: ${former.until}`)
  if (next.worker) lines.push(`Worker: ${next.worker.id} | Since: ${next.worker.since} | Epic: ${next.worker.epic}`)
  return `${lines.join('\n')}\n`
}

function pointerLines(got, now) {
  const number = /^\d+/.exec(got.epic)[0]
  const synced = new Date(now).toISOString().slice(0, 16).replace('T', ' ')
  return [
    HEADER,
    `Epic: ${number} | Dir: docs/epics/${got.epic}/ | Branch: ${got.branch} | Synced: ${synced}`,
    `Handoff: ${got.handoff}`,
  ]
}

// ── the write ────────────────────────────────────────────────────────────────

/** git in `top`: { status, out }. */
function git(top, ...args) {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    timeout: 5000,
  })
  return { status: r.error ? null : r.status, out: r.stdout ?? '' }
}

/** The git common folder of the main worktree. */
function commonDir(top) {
  const { status, out } = git(top, 'rev-parse', '--git-common-dir')
  if (status !== 0) stop(1, 'sessions: git does not name the common git folder')
  const path = out.replace(/\n$/, '')
  return isAbsolute(path) ? path : resolve(top, path)
}

/** What git could do to the role file of the main worktree: 'tracked', 'not ignored' or null. */
function exposed(main) {
  const listed = git(main, 'ls-files', '-z', '--', roles.ACTIVE)
  if (listed.status !== 0) stop(1, 'sessions: git does not say whether the role file is tracked')
  if (listed.out !== '') return 'tracked'
  return git(main, 'check-ignore', '-q', '--', roles.ACTIVE).status === 0 ? null : 'not ignored'
}

/** The lead is claimed in the main worktree, the worker in the epic's; else a Stop(1). */
function checkPlace(got, main, cwd) {
  if (main.bare) stop(1, 'sessions: the repo is bare, with no main worktree to open the lead in; pair mode needs one')
  const here = realpathSync(main.top)
  const first = realpathSync(main.path)
  if (got.role === 'lead') {
    if (here !== first) stop(1, 'sessions: the lead is claimed in the main worktree')
    return
  }
  const tree = roles.epicTree(cwd, got.epic)
  if (here === first || tree === null || here !== realpathSync(tree)) {
    stop(1, `sessions: the worker is claimed in the worktree on the integration branch of ${got.epic}`)
  }
}

/** A session replaces another lead only when that lead's log is quiet; else a Stop(1). */
function checkQuiet(got, { lead }, system) {
  if (got.role !== 'lead' || !got.replace || system.session() === null) return
  if (lead === null || lead.id === got.session) return
  const left = roles.busyMs(roles.findSessionLog(lead.id, system.cwd(), system).path, system.now())
  if (left > 0) stop(1, `sessions: ${roles.heldLine(lead.id, left)}`)
}

/** Takes the lock; returns its release. A Stop(1) when another write holds it past system.lockMs. */
function takeLock(folder, system) {
  const path = join(folder, LOCK)
  const until = system.now() + system.lockMs
  const pause = new Int32Array(new SharedArrayBuffer(4))
  for (;;) {
    try {
      const fd = openSync(path, 'wx', 0o600)
      writeSync(fd, `${process.pid}\n`)
      closeSync(fd)
      return () => rmSync(path, { force: true })
    } catch (error) {
      if (error.code !== 'EEXIST') stop(1, `sessions: the lock ${LOCK} cannot be made (${error.code})`)
    }
    const info = lstatSync(path, { throwIfNoEntry: false })
    if (info !== undefined && Date.now() - info.mtimeMs > STALE_MS) rmSync(path, { force: true })
    else if (system.now() >= until) stop(1, 'sessions: another sessions.mjs is writing; try again')
    else Atomics.wait(pause, 0, 0, 25)
  }
}

/** Writes `text` to `path` by a temporary file beside it and a rename. */
function writeAtomic(path, text) {
  const temporary = join(path, '..', `.SESSION-ACTIVE.md.${process.pid}.${randomBytes(4).toString('hex')}.tmp`)
  try {
    const fd = openSync(temporary, 'wx', 0o644)
    try {
      writeSync(fd, text)
    } finally {
      closeSync(fd)
    }
    renameSync(temporary, path)
  } catch (error) {
    rmSync(temporary, { force: true })
    stop(1, `sessions: ${roles.ACTIVE} cannot be written (${error.code ?? 'a failure'})`)
  }
}

function write(got, system) {
  const main = roles.mainTree(system.cwd())
  if (main.why) stop(1, `sessions: ${show(main.why)}`)
  if (got.command === 'claim') checkPlace(got, main, system.cwd())
  if (exposed(main.path) === 'tracked') {
    stop(1, `sessions: ${roles.ACTIVE} is tracked by git; once: git rm --cached ${roles.ACTIVE}, add that path to ` +
      '.gitignore, and commit both')
  }
  for (const folder of ['docs', 'docs/epics']) {
    const info = lstatSync(join(main.path, folder), { throwIfNoEntry: false })
    if (info === undefined) mkdirSync(join(main.path, folder))
    else if (!info.isDirectory()) stop(1, `sessions: ${folder} of the main worktree is not a folder`)
  }
  const release = takeLock(commonDir(main.top), system)
  try {
    const file = roles.activeFile(system.cwd(), system)
    if (file.why) stop(1, `sessions: ${show(file.why)}; fix or remove it by hand`)
    const active = roles.readActive(file.text)
    if (active.problems.length > 0) {
      stop(1, `sessions: ${roles.ACTIVE} is in error: ${show(active.problems[0])}; fix or remove it by hand`)
    }
    if (got.command === 'claim') checkQuiet(got, active, system)
    const now = system.now()
    const { next, said } = got.command === 'pointer' ? { next: active, said: null } : change(active, got, now)
    const pointer = got.command === 'pointer' ? pointerLines(got, now) : null
    const text = render(file.text, next, pointer)
    if (text !== file.text) writeAtomic(file.path, text)
    return said ?? `sessions: the pointer names docs/epics/${got.epic}/ and ${got.handoff}`
  } finally {
    release()
  }
}

function showRoles(system) {
  const { mode, why: bad, notes } = roles.readMode(system.cwd())
  const lines = [`sessions.mode: ${mode}`, ...notes.map((note) => `note: ${show(note)}`)]
  if (mode === 'error') return { code: 3, lines: [...lines, `note: ${show(bad)}`] }
  if (mode === 'pair') {
    lines.push(...roles.missingHooks(system.cwd(), system).map((entry) => `not enforced: ${entry} is missing`))
  }
  const main = roles.mainTree(system.cwd())
  const risk = main.why ? null : exposed(main.path)
  const what = { tracked: 'tracked by git', 'not ignored': 'not ignored; add it to .gitignore' }[risk]
  if (what) lines.push(`note: ${roles.ACTIVE} is ${what}`)
  const { active, why } = roles.activeRoles(system.cwd(), system)
  if (why !== null) return { code: 1, lines: [...lines, `roles: none (${show(why)})`] }
  const { lead, formerLeads, worker } = active
  lines.push(lead === null ? 'lead: none' : `lead: ${lead.id} since ${lead.since}`)
  lines.push(`former leads: ${formerLeads.length}`)
  lines.push(worker === null ? 'worker: none' : `worker: ${worker.id} since ${worker.since} epic ${worker.epic}`)
  return { code: 0, lines }
}

// ── driver sessions (DRIVER SESSIONS above) ──────────────────────────────────

export const DRIVEN = 'drive/sessions.jsonl'
const DRIVEN_MAX = 4 * 1024 * 1024

/** The lines of the list that hold `word` (all, with no word), parsed; null when there is no list; { why } when it
 * cannot be read (DRIVER SESSIONS above). */
function drivenLines(word, system) {
  const given = (system.env ?? (() => process.env))().SAEN_STATE_DIR
  if (given !== undefined && !isAbsolute(given)) return { why: 'SAEN_STATE_DIR is not a full path' }
  const path = join(given ?? join(system.home(), '.saen-kit'), DRIVEN)
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (stat === undefined) return null
    const uid = system.uid()
    if (!stat.isFile() || (uid !== null && stat.uid !== uid) || stat.size > DRIVEN_MAX) {
      return { why: `${DRIVEN} is not a plain file of this user under 4 MiB` }
    }
    const lines = readFileSync(path, 'utf8').split('\n').filter((line) => line.includes(word))
    // parsed in order up to the first that fits, at the caller's ask: a line that is not JSON throws there, as before
    const find = (fits) => {
      for (const line of lines) {
        const one = JSON.parse(line)
        if (fits(one)) return one
      }
      return null
    }
    return { find }
  } catch (error) {
    // A state "folder" that is not a folder holds no list, so no driver ever wrote one there: the same as no file.
    if (error?.code === 'ENOTDIR') return null
    return { why: `${DRIVEN} cannot be read` }
  }
}

/** { driver, epic } of a session a driver started, { why } when the list cannot be read, or null. */
export function driverOf(id, system = SYSTEM) {
  if (typeof id !== 'string' || !roles.ID.test(id)) return null
  const lines = drivenLines(id, system)
  if (lines === null || lines.why !== undefined) return lines
  try {
    const one = lines.find((v) => v?.session === id && typeof v.driver === 'string')
    return one ? { driver: one.driver, epic: one.epic ?? null } : null
  } catch {
    return { why: `${DRIVEN} cannot be read` }
  }
}

/** True only when the list holds a session a driver started for `epic`; false when it does not or cannot be read. */
export function epicDriven(epic, system = SYSTEM) {
  if (typeof epic !== 'string' || epic === '') return false
  const lines = drivenLines(`"epic":${JSON.stringify(epic)}`, system)
  if (lines === null || lines.why !== undefined) return false
  try {
    const fits = (v) => v?.epic === epic && typeof v.driver === 'string' && roles.ID.test(v.session ?? '')
    return lines.find(fits) !== null
  } catch {
    return false
  }
}

/** True when this process runs inside the driver's session `id` (or any, with id null). */
export const drivenHere = (id = null, env = process.env) =>
  typeof env.SAEN_DRIVE_SESSION === 'string' && env.SAEN_DRIVE_SESSION !== '' &&
  (id === null || env.SAEN_DRIVE_SESSION === id)

/** Runs the command; returns the exit code. */
export function main(args, system = SYSTEM) {
  try {
    const got = parse(args)
    const settings = readWorkTreeSettings(system.cwd())
    if (!settings.ok) {
      for (const error of settings.errors) system.err(`sessions: ${error}\n`)
      system.err('sessions: the settings are in error; nothing was done\n')
      return 3
    }
    if (got.command === 'show') {
      const { code, lines } = showRoles(system)
      system.out(`${lines.join('\n')}\n`)
      return code
    }
    const { mode, why } = roles.readMode(system.cwd())
    if (mode === 'error') stop(3, `sessions: ${show(why)}; nothing was done`)
    const caller = system.session()
    if (got.command === 'claim' && caller !== null && caller !== got.session) {
      stop(1, `sessions: ${short(got.session)} is not this session; a session claims a role for itself only`)
    }
    system.out(`${write(got, system)}\n`)
    return 0
  } catch (error) {
    if (!(error instanceof Stop)) throw error
    system.err(`${error.message}\n${error.code === 2 ? `${USAGE}\n` : ''}`)
    return error.code
  }
}

/** True when node started this file; false when it was imported. */
function startedHere() {
  if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return false
  try {
    const own = realpathSync(fileURLToPath(import.meta.url))
    return typeof process.argv[1] === 'string' && realpathSync(process.argv[1]) === own
  } catch {
    return false
  }
}

if (startedHere()) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`sessions: failed: ${show(error?.message ?? error)}\n`)
    process.exitCode = 1
  }
}
