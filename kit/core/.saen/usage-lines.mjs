#!/usr/bin/env node
// usage-lines.mjs: the one reader of the token log's lines (usage.mjs and release-report.mjs), and the mark that
// agent-runs.mjs keeps for a session's usage lines (kit 1.8.4).
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Node built-ins only; it starts
// no process. Importing it runs nothing, and it has no command of its own.
//
// THE READER. A token log line names one agent run by its agentType and agentId. The hook sums the whole transcript
// each time it writes, so a line with no `after` holds all of that run so far: it replaces what the lines before it
// said for the run. A main-session line written by `agent-runs.mjs so-far`, or a session end after one, holds only
// what came after the line before it, and says so in `after` (the `end` of that line): it adds to the run. Lines of
// one run and one model add up in one entry; a run that changed model has one entry a model. A 1.8.3 reader skips a
// line with `after`, so it shows too little, never double.
//
// THE MARK. `<git common folder>/saen-agent-runs/<session id>.json`, {"v":1,"end":<ISO time>,"epic":<folder>|null}:
// the `end` of the session's last main line and the epic folder it went to. The git common folder is shared by every
// worktree of a repo, so a line written in one worktree is seen from another. It is written to a new file of a random
// name, made only when nothing has that name (a link there is never followed), and renamed over the old one, 0600 in
// a 0700 folder. One lock a session (`<session id>.lock`, a folder made with mkdir) keeps
// two writers apart: the second waits for the first, up to 10 s, and a lock older than 60 s is taken as left over.
// The repo's token logs (docs/epics/*/_evidence/agent-runs.jsonl, .saen/agent-runs.jsonl and the fallback log for lines
// tied to no epic, <git common folder>/saen/agent-runs.jsonl) are searched as well, for the session's main line with the
// latest `end` (token-collect.mjs writes lines and no mark): the later of the two counts.
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync,
  rmdirSync, statSync, writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { dirname, isAbsolute, join, resolve } from 'node:path'

const MAX_MARK = 4096
const MAX_LOG = 5 * 1024 * 1024
const MAX_LINE = 64 * 1024
const MAX_EPICS = 1000
const LOCK_WAIT_MS = 10_000
const LOCK_STALE_MS = 60_000
const MARKS = 'saen-agent-runs'
/** A session id that is safe as a file name. */
const SESSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
/** An epic folder under docs/epics/ (as usage.mjs takes it). */
export const EPIC_FOLDER = /^\d{1,4}-[a-z0-9][a-z0-9.-]{0,79}$/

export const SO_FAR = 'usage: node .saen/agent-runs.mjs so-far --epic <folder> [--session <id>]'

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
/** True for an ISO time as the log holds it. */
export const isTime = (value) => typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value))

/** Why a line's `after` cannot be read, or null when it is absent or a time. */
export function afterProblem(value) {
  if (!Object.hasOwn(value, 'after')) return null
  return isTime(value.after) ? null : 'after is not an ISO time'
}

/**
 * The entries of a log read as THE READER says. Each entry has `run` (one text for one agent run), `after` (a time or
 * undefined) and `model`; `add(a, b)` gives the entry of `a` and then `b`, of one run and one model. The result keeps
 * the order of each run's last line.
 */
export function mergeRuns(entries, add) {
  const runs = new Map()
  let order = 0
  for (const entry of entries) {
    let run = runs.get(entry.run)
    if (run === undefined || entry.after === undefined || entry.after === null) {
      run = { models: new Map() }
      runs.set(entry.run, run)
    }
    const before = run.models.get(entry.model)
    run.models.set(entry.model, before === undefined ? entry : add(before, entry))
    run.order = order++
  }
  return [...runs.values()].sort((a, b) => a.order - b.order).flatMap((run) => [...run.models.values()])
}

/** The sum of two figures that may be null (not reported). */
export const plus = (a, b) => (a === null || a === undefined ? b ?? null : b === null || b === undefined ? a : a + b)

/** The earlier and the later of two ISO times that may be null. */
export function span(a, b) {
  const times = [a, b].filter(isTime).sort((x, y) => Date.parse(x) - Date.parse(y))
  return { start: times[0] ?? null, end: times.at(-1) ?? null }
}

/** The so-far command's arguments: { folder, session }, or { problem } (exit 2). `id` is the session id pattern. */
export function soFarArgs(args, env, id) {
  const given = {}
  for (let i = 0; i < args.length; i += 2) {
    const [name, value] = [args[i], args[i + 1]]
    if (!['--epic', '--session'].includes(name) || Object.hasOwn(given, name) || typeof value !== 'string') given.bad = true
    else given[name] = value
  }
  const folder = String(given['--epic'] ?? '').replace(/^(?:\.\/)?docs\/epics\//, '').replace(/\/$/, '')
  const session = given['--session'] ?? env.CLAUDE_CODE_SESSION_ID
  if (given.bad) return { problem: 'an argument is not one of --epic <folder> and --session <id>, each once' }
  if (!EPIC_FOLDER.test(folder)) return { problem: 'the epic folder is missing or not a folder name under docs/epics/' }
  if (typeof session !== 'string' || session === '') {
    return { problem: 'no session: give --session <id>, or run it in a session (CLAUDE_CODE_SESSION_ID)' }
  }
  return id.test(session) ? { folder, session } : { problem: 'the session is not a session id' }
}

// ── the mark ──

/** 'folder', 'file', 'link', 'missing' or 'other', without following a link. */
function kindOf(path) {
  try {
    const info = lstatSync(path)
    return info.isSymbolicLink() ? 'link' : info.isDirectory() ? 'folder' : info.isFile() ? 'file' : 'other'
  } catch (error) {
    return error.code === 'ENOENT' ? 'missing' : 'other'
  }
}

/** The text of a small plain file, or null. */
function small(path, max) {
  if (kindOf(path) !== 'file') return null
  try {
    const text = readFileSync(path, 'utf8')
    return Buffer.byteLength(text) <= max ? text : null
  } catch {
    return null
  }
}

/** The git common folder of the worktree at `top`, read from its `.git` (no git is started), or null. */
export function commonDir(top) {
  const dotGit = join(top, '.git')
  const kind = kindOf(dotGit)
  if (kind === 'folder') return dotGit
  if (kind !== 'file') return null
  const found = /^gitdir: (.+?)\r?\n?$/.exec(small(dotGit, MAX_MARK) ?? '')
  if (found === null) return null
  const gitDir = isAbsolute(found[1]) ? found[1] : resolve(top, found[1])
  const common = small(join(gitDir, 'commondir'), MAX_MARK)?.trim()
  const path = common === undefined || common === '' ? gitDir : isAbsolute(common) ? common : resolve(gitDir, common)
  return kindOf(path) === 'folder' ? path : null
}

/** The mark's path for a session, or null when the id is no safe file name or there is no common folder. */
function markPath(common, session) {
  return common === null || typeof session !== 'string' || !SESSION.test(session) ? null : join(common, MARKS, `${session}.json`)
}

/** The session's mark: { end, epic }, or null when it is missing or cannot be read. */
export function readMark(common, session) {
  const path = markPath(common, session)
  if (path === null) return null
  try {
    const value = JSON.parse(small(path, MAX_MARK) ?? 'null')
    if (!isObject(value) || value.v !== 1 || !isTime(value.end)) return null
    return { end: value.end, epic: typeof value.epic === 'string' && EPIC_FOLDER.test(value.epic) ? value.epic : null }
  } catch {
    return null
  }
}

/** Writes the session's mark; returns false when it could not. */
export function writeMark(common, session, end, epic) {
  const path = markPath(common, session)
  if (path === null || !isTime(end)) return false
  try {
    const folder = dirname(path)
    if (kindOf(folder) === 'missing') mkdirSync(folder, { mode: 0o700 })
    if (kindOf(folder) !== 'folder' || !['file', 'missing'].includes(kindOf(path))) return false
    const next = `${path}.${randomUUID()}.new`
    writeFileSync(next, `${JSON.stringify({ v: 1, end, epic: epic ?? null })}\n`, { mode: 0o600, flag: 'wx' })
    renameSync(next, path)
    return true
  } catch {
    return false
  }
}

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

/**
 * Runs `work` holding the session's lock, and gives back what it returns. With no common folder or no safe id it runs
 * without one. `sleep(ms)` waits between tries (a test passes its own); `now()` is the clock.
 */
export function withLock(common, session, work, { sleep = pause, now = Date.now } = {}) {
  const mark = markPath(common, session)
  if (mark === null) return work()
  const lock = mark.replace(/\.json$/, '.lock')
  try {
    if (kindOf(dirname(lock)) === 'missing') mkdirSync(dirname(lock), { mode: 0o700 })
  } catch {
    return work()
  }
  const until = now() + LOCK_WAIT_MS
  for (;;) {
    try {
      mkdirSync(lock, { mode: 0o700 })
      break
    } catch (error) {
      if (error.code !== 'EEXIST') return work()
      let age = 0
      try {
        age = Date.now() - statSync(lock).mtimeMs
      } catch {
        continue // gone in between: try again
      }
      if (age > LOCK_STALE_MS) {
        try {
          rmdirSync(lock)
        } catch {
          // another writer took it first
        }
        continue
      }
      if (now() >= until) throw new Error('the session lock is held by another writer')
      sleep(50)
    }
  }
  try {
    return work()
  } finally {
    try {
      rmdirSync(lock)
    } catch {
      // already gone
    }
  }
}

// ── the search ──

/** The lines of a log file (a plain file of at most 5 MiB, not a link), or []. */
function logLines(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = fstatSync(fd)
    if (!info.isFile() || info.size > MAX_LOG) return []
    const bytes = Buffer.alloc(info.size)
    let done = 0
    while (done < bytes.length) {
      const read = readSync(fd, bytes, done, bytes.length - done, null)
      if (read === 0) break
      done += read
    }
    return bytes.subarray(0, done).toString('utf8').split('\n')
  } catch {
    return []
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

/** The fallback log of the repo at `top`, there or not; null with no git repo or no real `saen` folder in it. */
export function fallbackLog(top) {
  const common = commonDir(top)
  return common === null || kindOf(join(common, 'saen')) !== 'folder' ? null : join(common, 'saen', 'agent-runs.jsonl')
}

/** The token logs of the repo at `top`, there or not: [[path, the epic folder or null]]. */
function tokenLogs(top) {
  const logs = [[join(top, '.saen', 'agent-runs.jsonl'), null]]
  const fallback = fallbackLog(top)
  if (fallback !== null) logs.push([fallback, null])
  const epics = join(top, 'docs', 'epics')
  if (kindOf(join(top, 'docs')) === 'folder' && kindOf(epics) === 'folder') {
    let names = []
    try {
      names = readdirSync(epics).filter((name) => EPIC_FOLDER.test(name)).slice(0, MAX_EPICS)
    } catch {
      // no folder to read
    }
    for (const name of names) {
      const evidence = join(epics, name, '_evidence')
      if (kindOf(join(epics, name)) === 'folder' && kindOf(evidence) === 'folder') logs.push([join(evidence, 'agent-runs.jsonl'), name])
    }
  }
  return logs
}

/** Every agent and session id that the repo at `top`'s token logs name: what the hook logged there is this repo's. */
export function loggedIds(top) {
  const ids = new Set()
  for (const [path] of tokenLogs(top)) {
    for (const text of logLines(path)) {
      const id = text.length > MAX_LINE ? undefined : /"agentId":"([A-Za-z0-9._-]{1,128})"/.exec(text)?.[1]
      if (id !== undefined) ids.add(id)
    }
  }
  return ids
}

/** The session's main line with the latest `end` in the repo at `top`'s token logs: { end, epic }, or null. */
export function lastLine(top, session) {
  let best = null
  for (const [path, epic] of tokenLogs(top)) {
    for (const text of logLines(path)) {
      if (text === '' || text.length > MAX_LINE) continue
      let value
      try {
        value = JSON.parse(text)
      } catch {
        continue
      }
      if (!isObject(value) || value.agentType !== 'main' || value.agentId !== session || !isTime(value.end)) continue
      if (best === null || Date.parse(value.end) > Date.parse(best.end)) best = { end: value.end, epic }
    }
  }
  return best
}
