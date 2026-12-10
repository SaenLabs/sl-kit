// session-pair.mjs: what the session guard says and reads in pair mode (kit 1.8.3): the lead's lines about the worker,
// the worker's notice of an answer, and the handoff of either.
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. session-guard.mjs loads it
// (await import) only when it is a plain file beside it; without it, or when it fails to load, the guard is as in
// 1.8.2. Importing it runs nothing. It uses Node built-ins, opt-in.mjs and session-roles.mjs, and loads stage.mjs and
// escalate.mjs for a prompt of either session, and watchman.mjs, watchman-sessions.mjs and broker.mjs only for a worker
// whose log is old. It runs git only through those files, to read. It writes only the marks. Nothing here throws.
//
//   leadLines(root, payload, system)      a promise of the lines for a prompt of the lead in pair mode; [] for any
//                                         other session or mode, and on any failure. In this order, when they apply:
//     session-guard: worker: <time> <stage> <state> <text>     the stage lines of the epic's STATUS.md after the mark,
//                                         the newest MAX_STAGES of them, oldest first
//     session-guard: and <n> more in docs/epics/<folder>/STATUS.md
//     session-guard: <n> open escalations in docs/epics/<folder>/ESCALATIONS.md: E1, E3     at most MAX_IDS ids
//     session-guard: <n> unreadable entries in docs/epics/<folder>/ESCALATIONS.md, the first at line <n>
//     session-guard: the worker is released       once: the mark names a worker and SESSION-ACTIVE.md has none
//     session-guard: the worker has written nothing for <m> min (stage <stage>)
//                                         its newest stage is `started`, and its log is not found (m counts from that
//                                         stage line) or is past watchman.sessionIdleMinutes (HEAD's settings; 20). Not
//                                         while the worker is active as the watchman judges it (its subagents' logs,
//                                         changed files, a live or waiting run of the repo: watchman-sessions.mjs
//                                         activeAt)
//     session-guard: the worker's epic worktree is gone: <folder>     instead of all but `released`
//                                         For a former lead, on each prompt and alone, while another session leads:
//     session-guard: this session was replaced as the lead by <id 8>
//   answerLine(root, payload, system, must)  for the worker in pair mode, a promise of the notice of the escalations
//                                         answered since the last one, each named once; null for none. The guard
//                                         prints it on a prompt, and holds a Stop once with it (a line on a Stop that
//                                         goes through never reaches the session). must: null when the mark cannot be
//                                         kept, so a Stop is never held twice for one answer
//     session-guard: answered: E1, E3; read docs/epics/<folder>/ESCALATIONS.md
//   pairHandoff(root, payload, system)    docs/epics/<epic>/HANDOFF.md in the worktree on the epic's integration
//                                         branch, else in the main worktree: { rel, path, mtimeMs } or { problem }.
//                                         The epic is the `Worker:` line's for the worker (a payload of it), else the
//                                         one on the pointer's `Handoff:` line; for the worker a worktree that is gone
//                                         is { problem, gone: <the line above> }, else the main worktree stands in.
//                                         null when the guard reads its own: not pair mode, no role line in
//                                         SESSION-ACTIVE.md, a root that is not the main worktree, or a pointer
//                                         that names no docs/epics/<epic>/HANDOFF.md
//
// THE EPIC of the lead's lines is the `Worker:` line's; with no worker named, the mark's, else the one on the `Dir:`
// pointer line: a question the worker left open is still shown after it is released.
//
// THE MARK is <git folder>/saen-session-guard/<session>.pair: JSON { worker, epic, time, line }, the worker last seen
// and the newest stage line shown. New lines are those after that line in the file; when it is not there any more,
// those with a later time. A mark that is a link, is too large or is not of this shape is no mark. It is written as a
// new file and a rename, so a link there is replaced, never followed. The worker's is <session>.answers: JSON { epic,
// ids }, the answered entries it was told of.
//
// UNTRUSTED TEXT. STATUS.md and ESCALATIONS.md are read only as plain files with no link on the way from the epic's
// tree, and only their last MAX_BYTES. Each line printed starts with a fixed text, has its control and direction
// characters escaped, and is cut to MAX_LINE characters, the fixed text included.
import { randomBytes } from 'node:crypto'
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync,
  rmSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { findTop, readCommitSettings } from './opt-in.mjs'
import {
  ACTIVE, activeFile, EPIC, epicTree, findSessionLog, ID, mainTree, MAX_ACTIVE, pairMode, readActive,
  replacedLine, roleOf, sessionOfHook, SYSTEM as ROLES_SYSTEM,
} from './session-roles.mjs'

export const MAX_STAGES = 5
export const MAX_IDS = 10
export const MAX_LINE = 160
export const MAX_BYTES = 1024 * 1024
const MAX_MARK = 4096
const MAX_AGENTS = 200
const MIN = 60_000
const GIT_MS = 3000
const PREFIX = 'session-guard: '
const HIDDEN = new RegExp(
  '[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]', 'g',
)

/** Everything this file asks of the system, with session-roles.mjs's. A test passes its own. */
export const SYSTEM = Object.freeze({ ...ROLES_SYSTEM, now: () => Date.now() })

const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const escaped = (text) => text.replace(HIDDEN, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
const say = (text) => [...escaped(`${PREFIX}${text}`)].slice(0, MAX_LINE).join('')

/** The last `max` bytes of a plain file, never through a link, a cut first line dropped; null when there is none. */
function tail(path, max) {
  const fd = attempt(() => openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK))
  if (fd === null) return null
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) return null
    const bytes = Buffer.alloc(Math.min(info.size, max))
    const read = readSync(fd, bytes, 0, bytes.length, info.size - bytes.length)
    const text = bytes.subarray(0, read).toString('utf8')
    return info.size > max ? text.slice(text.indexOf('\n') + 1) : text
  } catch {
    return null
  } finally {
    closeSync(fd)
  }
}

/** False when SESSION-ACTIVE.md surely does not fit `test`. It starts no process, so a repo with no roles pays none. */
function mayHold(root, test) {
  const repo = findTop(root)
  if (!repo.ok) return false
  const shared = tail(join(repo.gitDir, 'commondir'), MAX_MARK)
  const common = shared === null ? repo.gitDir : resolve(repo.gitDir, shared.trim())
  if (basename(common) !== '.git') return true // the main worktree is not beside it: git is asked
  return test.test(tail(join(dirname(common), ACTIVE), MAX_ACTIVE) ?? '')
}

/** The session of a hook call that fits(active, id), in pair mode: { id, active, text }, or null. */
function named(fits, root, payload, system) {
  const id = sessionOfHook(payload)
  if (id === null || !mayHold(root, new RegExp(id))) return null
  const file = activeFile(root, system)
  if (file.why) return null
  const active = readActive(file.text)
  return fits(active, id) && pairMode(root) === 'pair' ? { id, active, text: file.text } : null
}

/** The same for a session that has `role`. */
const holding = (role, ...call) => named((active, id) => roleOf(active, id) === role, ...call)

/** docs/epics/<epic> of a worktree; safe: no link on the way. */
function folderIn(tree, epic) {
  const rel = `docs/epics/${epic}`
  const path = join(tree, rel)
  return { tree, rel, path, safe: attempt(() => realpathSync(path) === join(realpathSync(tree), rel), false) }
}

/** The epic's folder in its tree: { tree, rel, path, safe } (folderIn), or { gone: the line }. */
function epicFolder(root, epic, system) {
  const tree = epicTree(root, epic, system)
  if (tree === null) return null
  if (attempt(() => lstatSync(tree).isDirectory(), false) !== true) {
    return { gone: say(`the worker's epic worktree is gone: ${tree}`) }
  }
  return folderIn(tree, epic)
}

// ── the mark ─────────────────────────────────────────────────────────────────

const NO_MARK = Object.freeze({ worker: null, epic: null, time: null, line: null })

function readMark(path) {
  const info = attempt(() => lstatSync(path))
  if (!info?.isFile() || info.size > MAX_MARK) return NO_MARK
  const got = attempt(() => JSON.parse(tail(path, MAX_MARK)))
  const { worker, epic, time, line } = got ?? {}
  const good = (value, fits) => value === null || (typeof value === 'string' && fits(value))
  const shape = good(worker, (v) => ID.test(v)) && good(epic, (v) => EPIC.test(v)) &&
    good(time, (v) => Number.isFinite(Date.parse(v))) && good(line, () => true) && (time === null) === (line === null)
  return shape ? { worker, epic, time, line } : NO_MARK
}

function writeMark(path, mark) {
  const draft = `${path}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(draft, `${JSON.stringify(mark)}\n`, { flag: 'wx', mode: 0o600 })
    renameSync(draft, path)
    return true
  } catch {
    attempt(() => rmSync(draft, { force: true })) // a mark that cannot be kept: the lines come again
    return false
  }
}

// ── the lead's lines ─────────────────────────────────────────────────────────

const lineOf = (one) => `${one.time} ${one.stage} ${one.state} ${one.text}`

/** The stage lines after the mark (THE MARK above). */
function newStages(stages, mark) {
  if (mark.line === null) return stages
  const at = stages.findLastIndex((one) => lineOf(one) === mark.line)
  return at >= 0 ? stages.slice(at + 1) : stages.filter((one) => Date.parse(one.time) > Date.parse(mark.time))
}

/** The newest time of the worker's log and of its own subagents' logs; null when its log is not found. */
function writtenAt(id, root, system) {
  const { path } = findSessionLog(id, root, system)
  if (path === undefined) return null
  const folder = join(dirname(path), id, 'subagents')
  const logs = attempt(() => readdirSync(folder), []).filter((name) => name.endsWith('.jsonl')).slice(0, MAX_AGENTS)
  const times = [path, ...logs.map((name) => join(folder, name))].map((one) => attempt(() => lstatSync(one).mtimeMs, 0))
  return Math.max(...times)
}

/** When the watchman counts the worker as last active, its epic's worktree `tree`; 0 when that cannot be told. */
async function watchedAt(worker, tree, root, system) {
  try {
    const load = [import('./watchman.mjs'), import('./broker.mjs'), import('./watchman-sessions.mjs')]
    const [{ SYSTEM: watch }, broker, { activeAt }] = await Promise.all(load)
    const { openState } = await import('./run-ledger.mjs')
    const own = { home: system.home, ...(system.stateDir ? { stateDir: system.stateDir } : {}) }
    const sys = { ...watch, ...own, git: (top, args) => watch.git(top, args, GIT_MS) }
    const { path: state } = openState(sys)
    const snap = attempt(() => broker.snapshot({ ...broker.SYSTEM, ...own }), { leases: [], queue: [] })
    const ctx = { system: sys, state, now: system.now(), me: sys.identity(process.pid), snap }
    return activeAt(ctx, { id: worker.id, log: findSessionLog(worker.id, root, system).path, tree })
  } catch {
    return 0
  }
}

/** The silent-worker line, or null. `newest` is the epic's newest stage line. */
async function silentLine(worker, newest, tree, root, system) {
  if (newest?.state !== 'started') return null
  const now = system.now()
  const written = writtenAt(worker.id, root, system)
  const { idleLimit } = await import('./watchman-sessions.mjs')
  const read = attempt(() => readCommitSettings('HEAD', root))
  const limit = idleLimit(read?.ok === true ? read.settings : null) * MIN
  if (written !== null && now - written < limit) return null
  const active = await watchedAt(worker, tree, root, system)
  if (active >= now || (written !== null && now - active < limit)) return null
  const since = now - (written === null ? Date.parse(newest.time) : Math.max(written, active))
  return say(`the worker has written nothing for ${Math.max(0, Math.floor(since / MIN))} min (stage ${newest.stage})`)
}

/** The lines of the epic's files, and the mark's new stage line. */
async function epicLines(folder, worker, mark, root, system) {
  if (folder.gone) return { lines: [folder.gone], shown: null }
  const read = (name) => (folder.safe ? tail(join(folder.path, name), MAX_BYTES) : null) ?? ''
  const [{ readStages }, { readEscalations }] = await Promise.all([import('./stage.mjs'), import('./escalate.mjs')])
  const stages = readStages(read('STATUS.md'))
  const fresh = newStages(stages, mark)
  const lines = fresh.slice(-MAX_STAGES).map((one) => say(`worker: ${lineOf(one)}`))
  if (fresh.length > MAX_STAGES) lines.push(say(`and ${fresh.length - MAX_STAGES} more in ${folder.rel}/STATUS.md`))
  const entries = readEscalations(read('ESCALATIONS.md'))
  const open = entries.filter((one) => one.status === 'open').map((one) => one.id)
  if (open.length > 0) {
    const ids = open.slice(0, MAX_IDS).join(', ')
    lines.push(say(`${open.length} open escalations in ${folder.rel}/ESCALATIONS.md: ${ids}`))
  }
  const { length: bad, 0: first } = entries.problems
  const where = `${folder.rel}/ESCALATIONS.md`
  if (bad > 0) lines.push(say(`${bad} unreadable entries in ${where}, the first at line ${first.line}`))
  const silent = worker === null ? null : await silentLine(worker, stages.at(-1), folder.tree, root, system)
  if (silent !== null) lines.push(silent)
  return { lines, shown: fresh.at(-1) ?? null }
}

/** See the top of this file. */
export async function leadLines(root, payload, system = SYSTEM) {
  try {
    const leads = (active, id) => roleOf(active, id) === 'lead' || replacedLine(active, id) !== null
    const lead = named(leads, root, payload, system)
    if (lead === null) return []
    const replaced = replacedLine(lead.active, lead.id)
    if (replaced !== null) return [replaced]
    const path = join(findTop(root).gitDir, 'saen-session-guard', `${lead.id}.pair`)
    const before = readMark(path)
    const { worker } = lead.active
    const pointed = /^Epic:.*\| Dir: docs\/epics\/([^/\s|]+)\//m.exec(lead.text)?.[1]
    const epic = worker?.epic ?? before.epic ?? (EPIC.test(pointed ?? '') ? pointed : null)
    const mark = before.epic === epic ? before : { ...NO_MARK, worker: before.worker }
    const folder = epic === null ? null : epicFolder(root, epic, system)
    const failed = { lines: [], shown: null }
    const said = folder === null ? failed
      : await epicLines(folder, worker, mark, root, system).catch(() => failed)
    const lines = [...said.lines]
    if (worker === null && before.worker !== null) lines.push(say('the worker is released'))
    const stage = said.shown === null ? { time: mark.time, line: mark.line }
      : { time: said.shown.time, line: lineOf(said.shown) }
    const after = { worker: worker?.id ?? null, epic, ...stage }
    if (JSON.stringify(after) !== JSON.stringify(before)) writeMark(path, after)
    return lines
  } catch {
    return []
  }
}

// ── the worker's notice ──────────────────────────────────────────────────────

/** See the top of this file. */
export async function answerLine(root, payload, system = SYSTEM, must = false) {
  try {
    const held = holding('worker', root, payload, system)
    const epic = held?.active.worker.epic
    const folder = held === null ? null : epicFolder(root, epic, system)
    const text = folder?.safe ? tail(join(folder.path, 'ESCALATIONS.md'), MAX_BYTES) : null
    if (text === null) return null
    const { readEscalations } = await import('./escalate.mjs')
    const answered = readEscalations(text).filter((one) => one.status === 'answered').map((one) => one.id)
    const path = join(findTop(root).gitDir, 'saen-session-guard', `${held.id}.answers`)
    const before = attempt(() => JSON.parse(tail(path, MAX_MARK)))
    const told = before?.epic === epic && Array.isArray(before.ids) ? before.ids : []
    const fresh = answered.filter((id) => !told.includes(id))
    if (fresh.length === 0 || (!writeMark(path, { epic, ids: answered }) && must)) return null
    const more = fresh.length > MAX_IDS ? ` and ${fresh.length - MAX_IDS} more` : ''
    return say(`answered: ${fresh.slice(0, MAX_IDS).join(', ')}${more}; read ${folder.rel}/ESCALATIONS.md`)
  } catch {
    return null
  }
}

// ── the handoff ──────────────────────────────────────────────────────────────

/** The epic the pointer's `Handoff:` line names, for a root that holds the file, in pair mode; else null. */
function pointedEpic(root, system) {
  if (!mayHold(root, /^(?:Lead|Former lead|Worker):/m) || pairMode(root) !== 'pair') return null
  const file = activeFile(root, system)
  if (file.why || attempt(() => realpathSync(file.path) !== realpathSync(join(root, ACTIVE)), true)) return null
  const named = /^Handoff:[ \t]*`?docs\/epics\/([^/\s`]+)\/HANDOFF\.md`?[ \t]*\r?$/m.exec(file.text)?.[1]
  return EPIC.test(named ?? '') ? named : null
}

/** See the top of this file. */
export function pairHandoff(root, payload, system = SYSTEM) {
  try {
    const worker = holding('worker', root, payload, system)?.active.worker ?? null
    const epic = worker?.epic ?? pointedEpic(root, system)
    let folder = epic === null ? null : epicFolder(root, epic, system)
    if (folder === null) return null
    if (folder.gone && worker !== null) return { problem: folder.gone.slice(PREFIX.length), gone: folder.gone }
    if (folder.gone) folder = folderIn(mainTree(root).path, epic)
    const rel = `${folder.rel}/HANDOFF.md`
    const path = join(folder.path, 'HANDOFF.md')
    const info = folder.safe ? attempt(() => lstatSync(path)) : null
    return info?.isFile() ? { rel, path, mtimeMs: info.mtimeMs }
      : { problem: `the handoff ${rel} is missing or not a plain file in ${escaped(folder.tree)}` }
  } catch {
    return null
  }
}
