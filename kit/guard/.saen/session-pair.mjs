// session-pair.mjs: what the session guard says and reads in pair mode (kit 1.8.3): the lead's lines about the worker,
// and the worker's own handoff.
//
// Part of the process kit (guard layer): identical in every repo, not edited in a repo. session-guard.mjs loads it
// (await import) only when it is a plain file beside it; without it, or when it fails to load, the guard is as in
// 1.8.2. Importing it runs nothing. It uses Node built-ins, opt-in.mjs and session-roles.mjs, and loads stage.mjs,
// escalate.mjs and watchman-sessions.mjs only for a prompt of the lead. It runs git only through those files, to read.
// It writes one file, the lead's mark. Nothing here throws, and nothing here holds a Stop.
//
//   leadLines(root, payload, system)      a promise of the lines for a prompt of the lead in pair mode; [] for any
//                                         other session or mode, and on any failure. In this order, when they apply:
//     session-guard: worker: <time> <stage> <state> <text>     the stage lines of the epic's STATUS.md after the mark,
//                                         the newest MAX_STAGES of them, oldest first
//     session-guard: and <n> more in docs/epics/<folder>/STATUS.md
//     session-guard: <n> open escalations in docs/epics/<folder>/ESCALATIONS.md: E1, E3     at most MAX_IDS ids
//     session-guard: the worker is released       once: the mark names a worker and SESSION-ACTIVE.md has none
//     session-guard: the worker has written nothing for <m> min (stage <stage>)
//                                         its newest stage is `started`, and its log is not found (m counts from that
//                                         stage line) or is past watchman.sessionIdleMinutes (HEAD's settings; 20). The
//                                         logs of the worker's own subagents count as its writing, as the watchman
//                                         counts them: a worker that waits on its builders is not silent
//     session-guard: the worker's epic worktree is gone: <folder>     instead of all but `released`
//   workerHandoff(root, payload, system)  for the worker in pair mode, docs/epics/<epic>/HANDOFF.md of epicTree, the
//                                         epic from its `Worker:` line: { rel, path, mtimeMs }, or { problem }, or
//                                         { problem, gone: <the line above> }. null for any other session or mode
//
// THE EPIC of the lead's lines is the `Worker:` line's; with no worker named, the mark's, else the one on the `Dir:`
// pointer line: a question the worker left open is still shown after it is released.
//
// THE MARK is <git folder>/saen-session-guard/<session>.pair: JSON { worker, epic, time, line }, the worker last seen
// and the newest stage line shown. New lines are those after that line in the file; when it is not there any more,
// those with a later time. A mark that is a link, is too large or is not of this shape is no mark. It is written as a
// new file and a rename, so a link there is replaced, never followed.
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
  ACTIVE, activeFile, EPIC, epicTree, findSessionLog, ID, MAX_ACTIVE, pairMode, readActive, roleOf, sessionOfHook,
  SYSTEM as ROLES_SYSTEM,
} from './session-roles.mjs'

export const MAX_STAGES = 5
export const MAX_IDS = 10
export const MAX_LINE = 160
export const MAX_BYTES = 1024 * 1024
const MAX_MARK = 4096
const MAX_AGENTS = 200
const MIN = 60_000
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

/** False when SESSION-ACTIVE.md surely does not name `id`. It starts no process, so a repo with no roles pays none. */
function mayHoldRole(root, id) {
  const repo = findTop(root)
  if (!repo.ok) return false
  const shared = tail(join(repo.gitDir, 'commondir'), MAX_MARK)
  const common = shared === null ? repo.gitDir : resolve(repo.gitDir, shared.trim())
  if (basename(common) !== '.git') return true // the main worktree is not beside it: git is asked
  return tail(join(dirname(common), ACTIVE), MAX_ACTIVE)?.includes(id) === true
}

/** The session of a hook call that has `role` in pair mode: { id, active, text }, or null. */
function holding(role, root, payload, system) {
  const id = sessionOfHook(payload)
  if (id === null || !mayHoldRole(root, id)) return null
  const file = activeFile(root, system)
  if (file.why) return null
  const active = readActive(file.text)
  return roleOf(active, id) === role && pairMode(root) === 'pair' ? { id, active, text: file.text } : null
}

/** The epic's folder in its tree: { rel, path, safe } (safe: no link on the way), or { gone: the line }. */
function epicFolder(root, epic, system) {
  const tree = epicTree(root, epic, system)
  if (tree === null) return null
  if (attempt(() => lstatSync(tree).isDirectory(), false) !== true) {
    return { gone: say(`the worker's epic worktree is gone: ${tree}`) }
  }
  const rel = `docs/epics/${epic}`
  const path = join(tree, rel)
  return { rel, path, safe: attempt(() => realpathSync(path) === join(realpathSync(tree), rel), false) }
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
  } catch {
    attempt(() => rmSync(draft, { force: true })) // a mark that cannot be kept: the lines come again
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

/** The silent-worker line, or null. `newest` is the epic's newest stage line. */
async function silentLine(worker, newest, root, system) {
  if (newest?.state !== 'started') return null
  const written = writtenAt(worker.id, root, system)
  const since = system.now() - (written ?? Date.parse(newest.time))
  if (written !== null) {
    const { idleLimit } = await import('./watchman-sessions.mjs')
    const read = attempt(() => readCommitSettings('HEAD', root))
    if (since < idleLimit(read?.ok === true ? read.settings : null) * MIN) return null
  }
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
  const open = readEscalations(read('ESCALATIONS.md')).filter((one) => one.status === 'open').map((one) => one.id)
  if (open.length > 0) {
    const ids = open.slice(0, MAX_IDS).join(', ')
    lines.push(say(`${open.length} open escalations in ${folder.rel}/ESCALATIONS.md: ${ids}`))
  }
  const silent = worker === null ? null : await silentLine(worker, stages.at(-1), root, system)
  if (silent !== null) lines.push(silent)
  return { lines, shown: fresh.at(-1) ?? null }
}

/** See the top of this file. */
export async function leadLines(root, payload, system = SYSTEM) {
  try {
    const lead = holding('lead', root, payload, system)
    if (lead === null) return []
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

// ── the worker's handoff ─────────────────────────────────────────────────────

/** See the top of this file. */
export function workerHandoff(root, payload, system = SYSTEM) {
  try {
    const held = holding('worker', root, payload, system)
    const folder = held === null ? null : epicFolder(root, held.active.worker.epic, system)
    if (folder === null) return null
    if (folder.gone) return { problem: folder.gone.slice(PREFIX.length), gone: folder.gone }
    const rel = `${folder.rel}/HANDOFF.md`
    const path = join(folder.path, 'HANDOFF.md')
    const info = folder.safe ? attempt(() => lstatSync(path)) : null
    return info?.isFile() ? { rel, path, mtimeMs: info.mtimeMs }
      : { problem: `the handoff ${rel} is missing or not a plain file` }
  } catch {
    return null
  }
}
