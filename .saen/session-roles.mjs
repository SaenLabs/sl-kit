#!/usr/bin/env node
// session-roles.mjs: which session is the lead and which the worker, for the pair rules of kit 1.8.3.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins, git and opt-in.mjs, and changes nothing. Importing it runs nothing. It has no command:
// node .saen/sessions.mjs writes the file it reads.
//
// THE MODE. `.saen/process.json` `"sessions": { "mode": "single" | "pair" }`, "single" when missing. pairMode reads the
// committed copy of every default ref (origin/HEAD's target, origin/main, origin/master; local main or master only when
// none resolves), as approvals.mjs reads its settings: "pair" when any of them says "pair". The work tree and a story
// branch do not count, so a branch cannot turn the split off. The third answer is "error", and a guard refuses on it as
// it does on a bad setting; it is never read as "single" (compare with `=== 'single'` to let a call pass). It is given:
//   - when git fails, or a default ref's settings are no JSON object or have a bad `sessions` group;
//   - with no default ref, when the work tree's settings say "pair" (or cannot be read);
//   - in pair mode, when the kit lock of the work tree or of a default ref lists one of PAIR_FILES and it is not there.
// modeOf gives the mode of settings approvals.mjs has read already, with no git: a caller asks readMode only when that
// is not "single".
// When this file is the missing one, the script that loads it must refuse (the lock lists it).
//
// THE FILE. `docs/epics/SESSION-ACTIVE.md` of the main worktree (the first entry of `git worktree list --porcelain`),
// whichever worktree the reader is in. Not committed. A plain file of this user, at most 64 KiB of UTF-8 with no NUL;
// a link, a folder, another user's file or a bigger one is `{ why }`, and never followed. Its role lines:
//   Lead: <id> | Since: <YYYY-MM-DDTHH:MM:SSZ>
//   Former lead: <id> | Until: <YYYY-MM-DDTHH:MM:SSZ>        newest first, at most 20
//   Worker: <id> | Since: <YYYY-MM-DDTHH:MM:SSZ> | Epic: <epic folder>
// <id> is a lower-case UUID. A line that starts `Lead:`, `Former lead:` or `Worker:` must have its shape exactly (one
// trailing \r allowed); `Lead:` and `Worker:` at most once; an id in one line only. Any break of that is a problem,
// and then no session has a role. Every other line (the pointer lines, blank lines) is ignored.
//
// THE ROLE OF A HOOK CALL. The session is the name, without `.jsonl`, of the main log of the payload's
// transcript_path (a path below `<dir>/<id>/subagents/` is session <id>'s), else its session_id; anything that is not
// a lower-case UUID is no session, and neither are two ids that differ. A subagent has its main session's role; a
// former lead has none. The file alone gives no right (roleIn): the lead is a session opened in the main worktree, and
// the worker one opened in the worktree on the integration branch of its `Worker:` line's epic; else it has no role.
//
// A SESSION'S LOG counts only in a project folder of this repo: <home>/.claude/projects/<name>, <name> the path of one
// of the repo's worktrees with every character but A-Z, a-z and 0-9 as `-`. A folder that is a link is not read. `main`
// is true for the main worktree's folder, when no other worktree has the same folder name: only there is a lead's log.
// A lead is replaced by another session only when its log was not written for QUIET_MS (a clear stops it).
//
// THE HOOK ENTRIES the pair rules need are HOOKS, in `.claude/settings.json` or `settings.local.json` of the worktree
// or the user's `~/.claude/settings.json`; missingHooks names each one that is not there, with the tools
// that no matcher of it sends.
//
// THE EPIC TREE of epic <n> (kit 1.9.8; 119.18's token log shares this rule). Its integration branch is the first
// `integrationBranch` with `{NN}` of: the default branch's committed `.saen/process.json` (the first ref THE MODE
// reads), the main worktree's file, the kit's `feature/epic-{NN}-{slug}` ({NN} is <n>, zeros allowed; {slug} one path
// part). The epic tree: the one worktree on a branch that fits, else null (epicTree: the first as 1.9.7, else main).
//
// Exports: SYSTEM, ID, MAX_ACTIVE, MAX_FORMER, ACTIVE, readActive(text) -> { lead: { id, since } | null, formerLeads:
// [{ id, until }], worker: { id, since, epic } | null, problems }; activeFile(repo, system) -> { path, text, missing }
// or { why }; readMode(repo) -> { mode, why, notes }; pairMode(repo) -> 'pair' | 'single' | 'error'; modeOf(refs);
// sessionOfHook(payload); roleOf(active, id) -> 'lead' | 'worker' | null; roleIn(repo, root, active, id) -> the same,
// for a session opened in `root`; findSessionLog(id, repo, system) -> { path, main } or { why };
// busyMs(path, now); integrationTree(repo, folder) and epicTree(repo, folder) (THE EPIC TREE above) -> the worktree
// path, or null; mainTree(repo) -> { path, top, bare } or { why }; isIgnored(main); missingHooks(repo, system); the
// session guard's lines (null for none):
// promptLine(repo, payload, system), startLine(repo, payload, system), and
// replacedLine(active, id) for a lead that was replaced.
import { spawnSync } from 'node:child_process'
import {
  closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync,
} from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { gitEnv, openRepo, SAFE_GIT } from './opt-in.mjs'

export const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const MAX_ACTIVE = 64 * 1024
export const MAX_FORMER = 20
/** How long a held lead's log must be still before another session may replace it. */
export const QUIET_MS = 3 * 60_000
export const ACTIVE = 'docs/epics/SESSION-ACTIVE.md'
const MAX_FOLDERS = 1000
const MAX_SETTINGS = 1024 * 1024
const GIT_MS = 5000
const SETTINGS = '.saen/process.json'
const LOCK = '.saen/process-kit.lock.json'
/** The scripts the pair rules need: one the kit lock lists and that is missing is an error, not "single". */
export const PAIR_FILES = Object.freeze(
  ['session-roles', 'sessions', 'pair-guard', 'approvals-sessions', 'ask-guard'].map((name) => `.saen/${name}.mjs`),
)
/** The PreToolUse entries the pair rules need, and the tools each must be sent. */
const HOOKS = [
  ['command-guard.mjs', ['Bash', 'Monitor', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']],
  ['agent-start-guard.mjs', ['Agent', 'Task', 'Workflow', 'EnterWorktree']], ['ask-guard.mjs', ['AskUserQuestion']],
]
const INTEGRATION = 'feature/epic-{NN}-{slug}'
const TIME = '(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z)'
const UUID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})'
/** An epic folder as a role line and sessions.mjs take it: its number, then an optional name. */
export const EPIC = /^\d{1,4}(?:-[A-Za-z0-9][A-Za-z0-9._-]{0,99})?$/
const SHAPES = {
  'Lead:': new RegExp(`^Lead: ${UUID} \\| Since: ${TIME}\\r?$`),
  'Former lead:': new RegExp(`^Former lead: ${UUID} \\| Until: ${TIME}\\r?$`),
  'Worker:': new RegExp(`^Worker: ${UUID} \\| Since: ${TIME} \\| Epic: ([^\\s|]+)\\r?$`),
}

/** Everything this file asks of the system. A test passes its own. */
export const SYSTEM = Object.freeze({
  uid: () => (typeof process.getuid === 'function' ? process.getuid() : null),
  home: () => userInfo().homedir,
})

const short = (id) => String(id).slice(0, 8)
const realTime = (text) => Number.isFinite(Date.parse(text))
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const isFolder = (path) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true

function git(top, args, max = 4 * 1024 * 1024) {
  const r = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...args], {
    cwd: top,
    env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' }),
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: max,
    timeout: GIT_MS,
  })
  const ended = (status) => r.status === status && !r.error
  return { ok: ended(0), no: ended(1), out: r.stdout ? r.stdout.toString('utf8') : '' }
}

// ── the file ─────────────────────────────────────────────────────────────────

/** The roles a SESSION-ACTIVE text names. With any problem, no role at all. */
export function readActive(text) {
  const none = (problems) => ({ lead: null, formerLeads: [], worker: null, problems })
  if (typeof text !== 'string') return none(['the file is not text'])
  if (Buffer.byteLength(text, 'utf8') > MAX_ACTIVE) return none([`the file is over ${MAX_ACTIVE / 1024} KiB`])
  if (text.includes('\0')) return none(['the file holds a NUL byte'])
  const problems = []
  const seen = new Map()
  let lead = null
  let worker = null
  const formerLeads = []
  text.split('\n').forEach((line, i) => {
    const kind = Object.keys(SHAPES).find((start) => line.startsWith(start))
    if (kind === undefined) return
    const at = `line ${i + 1}`
    const m = SHAPES[kind].exec(line)
    if (m === null || !realTime(m[2]) || (kind === 'Worker:' && !EPIC.test(m[3]))) {
      problems.push(`${at}: a ${kind} line not of its shape`)
      return
    }
    if (seen.has(m[1])) problems.push(`${at}: ${short(m[1])} is on ${seen.get(m[1])} too; an id holds one role only`)
    seen.set(m[1], at)
    if (kind === 'Lead:') {
      if (lead !== null) problems.push(`${at}: a second Lead: line`)
      lead = { id: m[1], since: m[2] }
    } else if (kind === 'Worker:') {
      if (worker !== null) problems.push(`${at}: a second Worker: line`)
      worker = { id: m[1], since: m[2], epic: m[3] }
    } else {
      formerLeads.push({ id: m[1], until: m[2] })
      if (formerLeads.length === MAX_FORMER + 1) problems.push(`${at}: more than ${MAX_FORMER} Former lead: lines`)
    }
  })
  return problems.length > 0 ? none(problems) : { lead, formerLeads, worker, problems }
}

/** The main worktree of the repo `repo` is in: { path, top, bare } or { why }. */
export function mainTree(repo) {
  const opened = openRepo(repo ?? process.cwd())
  if (!opened.ok) return { why: opened.error }
  const listed = git(opened.top, ['worktree', 'list', '--porcelain', '-z'])
  const fields = listed.ok ? listed.out.split('\0') : []
  const first = fields.find((field) => field.startsWith('worktree '))
  if (first === undefined) return { why: 'git worktree list did not answer' }
  const path = first.slice('worktree '.length)
  const gone = lstatSync(path, { throwIfNoEntry: false })?.isDirectory() !== true
  if (gone) return { why: `the main worktree ${path} is gone` }
  return { path, top: opened.top, bare: fields.slice(0, fields.indexOf('')).includes('bare') }
}

/** True when git ignores the role file of the main worktree `main` (a tracked file is not ignored). */
export const isIgnored = (main) => git(main, ['check-ignore', '-q', '--', ACTIVE]).ok

/** The SESSION-ACTIVE file of the main worktree: { path, text, missing } (text '' when there is none) or { why }. */
export function activeFile(repo, system = SYSTEM) {
  try {
    const main = mainTree(repo)
    if (main.why) return main
    for (const folder of ['docs', 'docs/epics']) {
      const info = lstatSync(join(main.path, folder), { throwIfNoEntry: false })
      if (info === undefined) return { path: join(main.path, ACTIVE), text: '', missing: true }
      if (!info.isDirectory()) return { why: `${folder} of the main worktree is not a folder` }
    }
    const path = join(main.path, ACTIVE)
    let fd
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    } catch (error) {
      if (error.code === 'ENOENT') return { path, text: '', missing: true }
      return { why: error.code === 'ELOOP' ? `${ACTIVE} is a link` : `${ACTIVE} cannot be opened (${error.code})` }
    }
    try {
      const info = fstatSync(fd)
      if (!info.isFile()) return { why: `${ACTIVE} is not a plain file` }
      const uid = system.uid()
      if (uid !== null && info.uid !== uid) return { why: `${ACTIVE} is another user's file` }
      if (info.size > MAX_ACTIVE) return { why: `${ACTIVE} is over ${MAX_ACTIVE / 1024} KiB` }
      const bytes = Buffer.alloc(info.size)
      const read = readSync(fd, bytes, 0, bytes.length, 0)
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, read))
      if (text.includes('\0')) return { why: `${ACTIVE} holds a NUL byte` }
      return { path, text, missing: false }
    } finally {
      closeSync(fd)
    }
  } catch {
    return { why: `${ACTIVE} cannot be read (not UTF-8, or a failure)` }
  }
}

/** The roles of the repo's SESSION-ACTIVE file: { active, why } (why null when it was read). */
export function activeRoles(repo, system = SYSTEM) {
  const file = activeFile(repo, system)
  if (file.why) return { active: readActive(null), why: file.why }
  const active = readActive(file.text)
  return { active, why: active.problems.length > 0 ? `${ACTIVE} is in error: ${active.problems[0]}` : null }
}

// ── the mode ─────────────────────────────────────────────────────────────────

/** A git answer that may be "no" (exit 1): its text, or null. Any other failure throws. */
function ask(top, args) {
  const r = git(top, args)
  if (!r.ok && !r.no) throw new Error(`git ${args[0]} failed`)
  return r.ok ? r.out.trim() : null
}

/** The default refs, as approvals.mjs reads them: [{ branch, commit }]. */
function defaultRefs(top) {
  const named = ask(top, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD'])
  const remote = [...(named ? [named] : []), 'refs/remotes/origin/main', 'refs/remotes/origin/master']
  const resolved = (refs) => [...new Set(refs)].flatMap((ref) => {
    const branch = /^refs\/(?:remotes\/origin|heads)\/([^\s:]+)$/.exec(ref)?.[1]
    const commit = branch ? ask(top, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]) : null
    return commit ? [{ branch, commit }] : []
  })
  const found = resolved(remote)
  return found.length > 0 ? found : resolved(['refs/heads/main', 'refs/heads/master'])
}

/** A committed JSON file: its object, or null when the commit has none. Anything else throws. */
function committed(top, { branch, commit }, path) {
  const listed = git(top, ['ls-tree', '-z', '--full-tree', commit, '--', path])
  if (!listed.ok) throw new Error(`${path} on ${branch} cannot be read`)
  if (listed.out === '') return null
  const id = /^100(?:644|755) blob ([0-9a-f]{40,64})\t/.exec(listed.out)?.[1]
  const blob = id ? git(top, ['cat-file', 'blob', id], MAX_SETTINGS) : { ok: false }
  if (!blob.ok) throw new Error(`${path} on ${branch} cannot be read`)
  return object(blob.out, `${path} on ${branch}`)
}

function object(text, what) {
  let value = null
  try {
    value = JSON.parse(text)
  } catch {
    // said below
  }
  if (!isObject(value)) throw new Error(`${what} is not a JSON object`)
  return value
}

/** A work-tree JSON file: its object, or null when there is none. Anything else throws. */
function onDisk(top, path) {
  let text
  try {
    text = readFileSync(join(top, path), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw new Error(`${path} cannot be read`)
  }
  return object(text, path)
}

/** The mode one settings file says; a bad `sessions` group throws. */
function modeIn(file, where) {
  const group = file?.sessions
  if (group === undefined) return 'single'
  const good = isObject(group) && Object.keys(group).every((key) => key === 'mode')
  const mode = good && !Object.hasOwn(group, 'mode') ? 'single' : group?.mode
  if (!good || (mode !== 'single' && mode !== 'pair')) throw new Error(`sessions.mode is in error ${where}`)
  return mode
}

/** The mode of the refs' `sessions` groups, [{ branch, sessions }]; no kit file is looked for. */
export function modeOf(refs) {
  try {
    return refs.map((ref) => modeIn(ref, `on ${ref.branch}`)).includes('pair') ? 'pair' : 'single'
  } catch {
    return 'error'
  }
}

/** The sessions mode (THE MODE above): { mode, why, notes }; why is null unless the mode is 'error'. */
export function readMode(repo) {
  try {
    const opened = openRepo(repo ?? process.cwd())
    if (!opened.ok) throw new Error(opened.error)
    const { top } = opened
    const refs = defaultRefs(top)
    if (refs.length === 0) {
      if (modeIn(onDisk(top, SETTINGS), 'in the work tree') === 'single') {
        return { mode: 'single', why: null, notes: ['no default ref to read sessions.mode from'] }
      }
      throw new Error('sessions.mode is pair in the work tree, with no default ref to read it from')
    }
    const modes = refs.map((ref) => modeIn(committed(top, ref, SETTINGS), `on ${ref.branch}`))
    if (!modes.includes('pair')) return { mode: 'single', why: null, notes: [] }
    const locks = [onDisk(top, LOCK), ...refs.map((ref) => committed(top, ref, LOCK))]
    const listed = PAIR_FILES.filter((path) => locks.some((lock) => Object.hasOwn(lock?.files ?? {}, path)))
    const gone = listed.find((path) => lstatSync(join(top, path), { throwIfNoEntry: false })?.isFile() !== true)
    if (gone !== undefined) throw new Error(`the kit lock lists ${gone}, and it is missing`)
    return { mode: 'pair', why: null, notes: [] }
  } catch (error) {
    return { mode: 'error', why: error.message, notes: [] }
  }
}

/** 'pair', 'single' or 'error' (THE MODE above). */
export const pairMode = (repo) => readMode(repo).mode

// ── sessions ─────────────────────────────────────────────────────────────────

/** The session of a hook call (THE ROLE OF A HOOK CALL above), or null. */
export function sessionOfHook(payload) {
  if (!isObject(payload)) return null
  const { transcript_path: path, session_id: given } = payload
  const own = typeof given === 'string' && ID.test(given) ? given : null
  if (typeof path !== 'string' || path === '') return own
  const id = /\/([^/]+)\/subagents\/.+\.jsonl$/.exec(path)?.[1] ?? /([^/]+)\.jsonl$/.exec(path)?.[1]
  if (id === undefined || !ID.test(id)) return null
  return own === null || own === id ? id : null
}

/** 'lead', 'worker' or null. A former lead has no role, and a file in error gives none. */
export function roleOf(active, id) {
  if (!active || active.problems?.length > 0 || typeof id !== 'string' || !ID.test(id)) return null
  if (active.lead?.id === id) return 'lead'
  if (active.worker?.id === id) return 'worker'
  return null
}

const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const realOf = (path) => attempt(() => realpathSync(path))

/** roleOf in the repo `repo`, for a session opened in the folder `root` (THE ROLE OF A HOOK CALL above). */
export function roleIn(repo, root, active, id) {
  const role = roleOf(active, id)
  const [here, main] = role === null ? [null, null] : [realOf(root), realOf(mainTree(repo).path ?? '')]
  if (here === null || main === null) return null
  if (role === 'lead') return here === main ? role : null
  return here !== main && here === realOf(epicTree(repo, active.worker.epic) ?? '') ? role : null
}

/** The ms until the log at `path` was still for QUIET_MS; 0 when it is, or when there is no log. */
export function busyMs(path, now = Date.now()) {
  const info = typeof path === 'string' ? lstatSync(path, { throwIfNoEntry: false }) : undefined
  return info === undefined ? 0 : Math.max(0, Math.ceil(info.mtimeMs + QUIET_MS - now))
}

/** Why a held lead is not replaced yet (busyMs `left`). */
export const heldLine = (id, left) => `the lead ${short(id)} is in use: its log was written in the last ` +
  `${QUIET_MS / 60_000} minutes; after a clear try again in ${Math.ceil(left / 1000)} s`

/** The paths of the repo's worktrees, the main one first; null when git does not say. */
function treePaths(repo) {
  const main = mainTree(repo)
  const listed = main.why ? { ok: false } : git(main.top, ['worktree', 'list', '--porcelain', '-z'])
  return listed.ok ? listed.out.split('\0').filter((f) => f.startsWith('worktree ')).map((f) => f.slice(9)) : null
}

/** The log of session `id` (A SESSION'S LOG above): exactly one plain file of this user, `<id>.jsonl`. */
export function findSessionLog(id, repo, system = SYSTEM) {
  if (typeof id !== 'string' || !ID.test(id)) return { why: 'not a session id' }
  try {
    const trees = treePaths(repo)
    if (trees === null) return { why: 'the repo cannot be read' }
    const projects = join(system.home(), '.claude', 'projects')
    const uid = system.uid()
    const logIn = (name) => {
      const path = join(projects, name, `${id}.jsonl`)
      const info = isFolder(join(projects, name)) ? lstatSync(path, { throwIfNoEntry: false }) : undefined
      return info?.isFile() && (uid === null || info.uid === uid) ? [path] : []
    }
    const names = trees.map((path) => path.replace(/[^A-Za-z0-9]/g, '-'))
    const found = [...new Set(names)].flatMap(logIn)
    const main = names.lastIndexOf(names[0]) === 0 && found[0] === join(projects, names[0], `${id}.jsonl`)
    if (found.length > 0) return found.length === 1 ? { path: found[0], main } : { why: 'found twice' }
    // not in this repo's folders: the others are read only to say why
    const others = readdirSync(projects)
    if (others.length > MAX_FOLDERS) return { why: `not found in this repo's folders; over ${MAX_FOLDERS} others` }
    return { why: others.some((name) => logIn(name).length > 0) ? 'not a session of this repo' : 'not found' }
  } catch {
    return { why: 'not found' }
  }
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** THE EPIC TREE (above) of epic folder `folder`: the one worktree on its integration branch, else null. */
export function integrationTree(repo, folder, first = false) {
  const main = mainTree(repo)
  const number = !main.why && typeof folder === 'string' && EPIC.test(folder) ? Number(/^\d+/.exec(folder)[0]) : null
  if (number === null) return null
  const named = (read) => attempt(() => read()?.integrationBranch)
  const template = [() => committed(main.top, defaultRefs(main.top)[0], SETTINGS), () => onDisk(main.path, SETTINGS)]
    .map(named).find((value) => typeof value === 'string' && value.includes('{NN}')) ?? INTEGRATION
  const fits = new RegExp(`^${escape(template).replace('\\{NN\\}', `0*${number}`).replace('\\{slug\\}', '[^/]+')}$`)
  const listed = git(main.top, ['worktree', 'list', '--porcelain', '-z'])
  const found = []
  let path = null
  for (const field of listed.ok ? listed.out.split('\0') : []) {
    if (field.startsWith('worktree ')) path = field.slice(9)
    else if (field.startsWith('branch refs/heads/') && fits.test(field.slice(18)) && path !== null) found.push(path)
  }
  return found.length === 1 || (first && found.length > 1) ? found[0] : null // first: epicTree's pick (F-L7)
}

/** The first worktree on the epic's integration branch (1.9.7's pick), else the main one; null with no repo. */
export function epicTree(repo, folder) {
  const main = mainTree(repo)
  return main.why ? null : integrationTree(repo, folder, true) ?? main.path
}

// ── the session guard's lines ────────────────────────────────────────────────

/** THE HOOK ENTRIES above that are missing: ['command-guard.mjs (Write|Edit)', ...]. */
export function missingHooks(repo, system = SYSTEM) {
  const entries = (folder, name) => attempt(() => {
    const list = JSON.parse(readFileSync(join(folder(), '.claude', name), 'utf8')).hooks.PreToolUse
    return Array.isArray(list) ? list : []
  }, [])
  const top = () => openRepo(repo).top
  const all = [...entries(top, 'settings.json'), ...entries(top, 'settings.local.json'),
    ...entries(system.home, 'settings.json')]
  const sends = ({ matcher = '' }, tool) =>
    matcher === '' || matcher === '*' || attempt(() => new RegExp(`^(?:${matcher})$`).test(tool), false)
  return HOOKS.flatMap(([script, tools]) => {
    const own = all.filter((entry) => JSON.stringify(entry?.hooks ?? '').includes(`.saen/${script}`))
    const unsent = tools.filter((tool) => !own.some((entry) => sends(entry, tool)))
    return unsent.length > 0 ? [`${script} (${unsent.join('|')})`] : []
  })
}

/** What a lead that another session replaced is told on its prompt; null for any other session. */
export const replacedLine = (active, id) =>
  (active.lead !== null && active.formerLeads.some((former) => former.id === id)
    ? `session-guard: this session was replaced as the lead by ${short(active.lead.id)}` : null)

/** In pair mode, what the hook call's session is: { id, role, active }; null in another mode or for no session. */
function inPair(repo, payload, system) {
  const id = sessionOfHook(payload)
  if (id === null || pairMode(repo) !== 'pair') return null
  const { active } = activeRoles(repo, system)
  return { id, role: roleOf(active, id), active }
}

/** The id line: the claim of a role that is free; with both held, when the lead's may be taken. */
function idLine({ id, active: { lead, worker } }) {
  const start = `session-guard: pair mode: this session's id is ${id}; `
  if (lead !== null && worker !== null) {
    return `${start}both roles are held; only if this session replaces the lead after a clear: ` +
      `node .saen/sessions.mjs claim lead --session ${id} --replace`
  }
  const claim = lead === null && worker === null
    ? `lead|worker --session ${id} [--epic <folder>]`
    : lead === null ? `lead --session ${id}` : `worker --session ${id} --epic <folder>`
  return `${start}claim a role: node .saen/sessions.mjs claim ${claim}`
}

/** The first-prompt text in pair mode: the id line of a session with no role, and the missing hook entries; or null.
 * Never throws. */
export function promptLine(repo, payload, system = SYSTEM) {
  try {
    const at = inPair(repo, payload, system)
    if (at === null) return null
    const gone = missingHooks(repo, system).map((entry) => `${entry} is missing`).join('; ')
    const lines = [at.role === null ? idLine(at) : '', gone && `session-guard: pair mode: not enforced: ${gone}`]
    return lines.filter(Boolean).join('\n') || null
  } catch {
    return null
  }
}

/** After a clear or a compaction in pair mode: the session's role, or the id line when it has none (a clear can start a
 * new id). Null in another mode. Never throws. */
export function startLine(repo, payload, system = SYSTEM) {
  try {
    const at = inPair(repo, payload, system)
    if (at === null) return null
    return at.role === null ? idLine(at) : `session-guard: this session is the ${at.role} (docs/workflow/sessions.md)`
  } catch {
    return null
  }
}
