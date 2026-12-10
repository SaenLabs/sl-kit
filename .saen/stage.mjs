#!/usr/bin/env node
// stage.mjs: the worker's stage lines, appended to the epic's STATUS.md, which the lead reads instead of messages.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and
// opt-in.mjs (the repo). One line a stage event, under `## Worker stages` at the end of docs/epics/<folder>/STATUS.md
// (the epic's tree: session-roles.mjs epicTree when that file is beside this one, else the top of the work tree of
// the current folder):
//   - <YYYY-MM-DDTHH:MM:SSZ> <stage> <started|done|blocked|failed> <text>
// `<stage>` is one word of 1 to 40 characters of a-z, 0-9, . and - (batch-1, merge-109.3, final, pr); `<text>` is 1 to
// 160 characters with no line break, control or direction character.
//
//   node .saen/stage.mjs --epic <folder> --session <id> <stage> <started|done|blocked|failed> "<text>"
//       Appends the line (the heading is added at the end when it is missing, in the file's own line break) and
//       prints it. A new line is refused while the epic's HANDOFF.md is older (file time, whole seconds) than the
//       last stage line, or missing: `stage: refresh the handoff first: docs/epics/<folder>/HANDOFF.md is older than
//       the last stage line`. The first stage line needs no handoff. `--session` is the worker's id (a lower-case
//       UUID); it is checked, not written. The file is never read or written through a link; each write holds
//       STATUS.md.lock, writes a temporary file, renames it and reads the result again.
//
// Exit codes: 0 done; 1 refused (a stale handoff, a busy, linked or missing file); 2 usage, nothing written; 3 no repo,
// a sibling that cannot be loaded, or a system other than Linux and macOS. Importing this file runs nothing. It
// exports SYSTEM, main and readStages(text) -> [{ time, stage, state, text }], oldest first; only the
// lines of the last `## Worker stages` section count (in a text with no such heading, as the end of a long file is,
// those above its first heading), and one not of the shape is skipped.
import { randomBytes } from 'node:crypto'
import { closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, openSync, readFileSync } from 'node:fs'
import { realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { openRepo } from './opt-in.mjs'

const NAME = 'stage'
const FILE = 'STATUS.md'
const HANDOFF = 'HANDOFF.md'
const USAGE = 'usage: node .saen/stage.mjs --epic <folder> --session <id> <stage> ' +
  '<started|done|blocked|failed> "<text>"'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
const STAGE = /^[a-z0-9.-]{1,40}$/
const STATES = ['started', 'done', 'blocked', 'failed']
const LINE = /^- (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z) ([a-z0-9.-]{1,40}) (started|done|blocked|failed) (.+)$/
const HEADING = /^## Worker stages\s*$/
// control characters, and the Unicode marks that reorder the text around them or break a line
const HIDDEN = new RegExp(
  '[\\u0000-\\u001f\\u007f-\\u009f\\u061c\\u200e\\u200f\\u2028\\u2029\\u202a-\\u202e\\u2066-\\u2069]',
)
const MAX_BYTES = 1024 * 1024
const MAX_TEXT = 160
const LOCK_STALE_MS = 60_000
const LOCK_TRIES = 100

// session-roles.mjs, when it is beside this file (it is built with this one, and a repo may not have it yet)
const BESIDE = fileURLToPath(new URL('./session-roles.mjs', import.meta.url))
let ROLES = null
let ROLES_ERROR = null
if (existsSync(BESIDE)) {
  // prettier-ignore
  try { ROLES = await import('./session-roles.mjs') } catch (e) { ROLES_ERROR = String(e?.message ?? e) }
}
function epicTreeOf(top, folder) {
  if (ROLES_ERROR !== null) throw new Error(`session-roles.mjs cannot be loaded: ${ROLES_ERROR}`)
  return ROLES.epicTree(top, folder)
}

/** Everything this script asks of the system. A test passes its own to main. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  cwd: () => process.cwd(),
  now: () => Date.now(),
  repo: (cwd) => openRepo(cwd),
  /** The worktree of an epic's files: null when session-roles.mjs is not beside this file. */
  epicTree: ROLES === null && ROLES_ERROR === null ? null : epicTreeOf,
  sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

class Refused extends Error {
  constructor(code, message) { super(message); this.code = code } // prettier-ignore
}
const bad = (message) => new Refused(2, `${NAME}: ${message}`)
const stop = (message) => new Refused(1, `${NAME}: ${message}`)

/** A text as it may be printed: a control or direction character as \xNN or \uNNNN. */
const show = (text) =>
  String(text).replace(new RegExp(HIDDEN.source, 'g'), (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
const stamp = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`

/** Where the last `## Worker stages` section of `lines` starts (its heading, -1 when there is none) and ends. */
function sectionOf(lines) {
  const head = lines.findLastIndex((one) => HEADING.test(one))
  const end = lines.findIndex((one, i) => i > head && /^#{1,2} /.test(one))
  return { head, end: end < 0 ? lines.length : end }
}

/** The stage lines of a STATUS.md text, oldest first (file order). See the top of this file. */
export function readStages(text) {
  const found = []
  const lines = (typeof text === 'string' ? text : '').split(/\r?\n/)
  const { head, end } = sectionOf(lines)
  for (const line of lines.slice(head + 1, end)) {
    const m = LINE.exec(line)
    if (m === null || HIDDEN.test(m[4]) || [...m[4]].length > MAX_TEXT) continue
    const ms = Date.parse(m[1])
    if (Number.isFinite(ms) && stamp(ms) === m[1]) found.push({ time: m[1], stage: m[2], state: m[3], text: m[4] })
  }
  return found
}

/** `text` with `line` at the end of the `## Worker stages` section (the heading is added at the end when missing). */
function insert(text, line) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text === '' ? [] : text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  const { head, end } = sectionOf(lines)
  if (head < 0) {
    while (lines.length > 0 && lines.at(-1).trim() === '') lines.pop()
    lines.push(...(lines.length > 0 ? [''] : []), '## Worker stages', '', line)
  } else {
    let last = end - 1
    while (last > head && lines[last].trim() === '') last -= 1
    lines.splice(last + 1, 0, ...(last === head ? ['', line] : [line]))
  }
  return `${lines.join(eol)}${eol}`
}

/** The file's { text, mode }, null when it is not there, { big } when over `max`; a link or a folder is exit 1. */
function readFile(path, rel, max) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw stop(error.code === 'ELOOP' ? `${rel} is a link` : `${rel} cannot be read: ${error.code}`)
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw stop(`${rel} is not a regular file`)
    if (stat.size > max) return { big: true }
    return { text: readFileSync(fd).toString('utf8'), mode: stat.mode & 0o777 }
  } finally {
    closeSync(fd)
  }
}

/** Writes `text` over `path` through a temporary file and a rename; the rename never follows a link at `path`. */
function writeFile(path, rel, text, mode) {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`)
  let fd
  try {
    fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode ?? 0o644)
    writeFileSync(fd, text)
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    renameSync(tmp, path)
  } catch (error) {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(tmp) } catch { /* not there */ } // prettier-ignore
    throw stop(`${rel} cannot be written: ${error.code ?? error.message}`)
  }
}

/** Runs `run` holding `<path>.lock` (made with O_EXCL; one more than a minute old is a dead run's and is removed). */
function locked(path, rel, system, run) {
  const lock = `${path}.lock`
  let held = false
  for (let tries = 0; tries < LOCK_TRIES && !held; tries += 1) {
    try {
      closeSync(openSync(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600))
      held = true
    } catch (error) {
      if (error.code !== 'EEXIST') throw stop(`${rel} cannot be locked: ${error.code}`)
      try {
        if (lstatSync(lock).mtimeMs < system.now() - LOCK_STALE_MS) unlinkSync(lock)
      } catch { /* gone already */ } // prettier-ignore
      system.sleep(50)
    }
  }
  if (!held) throw stop(`${rel} is busy; run the command again`)
  try {
    return run()
  } finally {
    try { unlinkSync(lock) } catch { /* gone already */ } // prettier-ignore
  }
}

/** The epic's folder: { rel, dir } in the epic's tree. Refuses a folder that is missing or behind a link. */
function locate(folder, system) {
  const opened = system.repo(system.cwd())
  if (!opened.ok) throw new Refused(3, `${NAME}: ${show(opened.error)}`)
  let root = opened.top
  try {
    const got = system.epicTree ? system.epicTree(opened.top, folder) : null
    root = (typeof got === 'string' ? got : got?.top) || root
  } catch (error) {
    throw new Refused(3, `${NAME}: ${show(error instanceof Error ? error.message : error)}`)
  }
  const rel = `docs/epics/${folder}`
  if (!isAbsolute(root)) throw new Refused(3, `${NAME}: the epic's tree is not an absolute path`)
  let dir
  try {
    dir = realpathSync(join(root, 'docs', 'epics', folder))
    if (!statSync(dir).isDirectory()) throw new Error('not a folder')
  } catch {
    throw stop(`${rel} is not a folder`)
  }
  if (dir !== join(realpathSync(root), 'docs', 'epics', folder)) throw stop(`${rel} is behind a link`)
  return { rel, dir }
}

/** The checked input: { epic, stage, state, text }; every usage error is here, before any file is touched. */
function parseArgs(args) {
  const got = {}
  const rest = []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--') {
      rest.push(...args.slice(i + 1))
      break
    }
    if (arg !== '--epic' && arg !== '--session') {
      if (arg.startsWith('--')) throw bad(`unknown option ${show(arg)}`)
      rest.push(arg)
    } else if (got[arg] !== undefined) {
      throw bad(`${arg} is given twice`)
    } else if (i + 1 >= args.length) {
      throw bad(`${arg} needs a value`)
    } else {
      got[arg] = args[++i]
    }
  }
  const epic = got['--epic']
  if (epic === undefined) throw bad('--epic is needed')
  if (!FOLDER.test(epic) || epic.includes('..')) throw bad('--epic is a folder name under docs/epics, as 109-kit-1.8.3')
  if (!UUID.test(got['--session'] ?? '')) throw bad('--session is the session id (a lower-case UUID)')
  if (rest.length !== 3) throw bad('give the stage, its state and the text, as three arguments')
  const [stage, state, text] = rest
  if (!STAGE.test(stage)) throw bad('the stage is 1 to 40 characters of a-z, 0-9, . and -')
  if (!STATES.includes(state)) throw bad(`the state is one of ${STATES.join(', ')}`)
  if (HIDDEN.test(text)) throw bad('the text holds a line break, a control or a direction character')
  const clean = text.trim()
  if (clean === '' || [...clean].length > MAX_TEXT) throw bad(`the text is 1 to ${MAX_TEXT} characters`)
  return { epic, stage, state, text: clean }
}

/** Refuses (exit 1) when the epic's HANDOFF.md is missing or older, in whole seconds, than the stage line `last`. */
function checkHandoff(where, last) {
  const rel = `${where.rel}/${HANDOFF}`
  let stat = null
  try { stat = lstatSync(join(where.dir, HANDOFF)) } catch { /* missing */ } // prettier-ignore
  const why = stat === null ? 'is missing' : !stat.isFile() ? 'is not a regular file' : null
  const old = stat !== null && Math.floor(stat.mtimeMs / 1000) < Math.floor(Date.parse(last.time) / 1000)
  if (why !== null || old) throw stop(`refresh the handoff first: ${rel} ${why ?? 'is older than the last stage line'}`)
}

/** Appends the stage line under the lock; returns it. */
function append(input, where, system) {
  const path = join(where.dir, FILE)
  const rel = `${where.rel}/${FILE}`
  const line = `- ${stamp(system.now())} ${input.stage} ${input.state} ${input.text}`
  return locked(path, rel, system, () => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const now = readFile(path, rel, MAX_BYTES)
      if (now?.big) throw stop(`${FILE} is larger than 1 MiB`)
      const last = readStages(now?.text ?? '').at(-1)
      if (last !== undefined) checkHandoff(where, last)
      const next = insert(now?.text ?? '', line)
      if (Buffer.byteLength(next) > MAX_BYTES) throw stop(`${FILE} would be larger than 1 MiB`)
      writeFile(path, rel, next, now?.mode)
      const after = readFile(path, rel, MAX_BYTES)
      if (after?.text !== undefined && after.text.split(/\r?\n/).includes(line)) return line
    }
    throw stop(`${rel} was changed while it was written; run the command again`)
  })
}

/** Appends the stage line `args` names and returns the exit code (see the top of the file). */
export function main(args, system = SYSTEM) {
  try {
    if (system.platform !== 'linux' && system.platform !== 'darwin') {
      throw new Refused(3, `${NAME}: this script runs on Linux and macOS only`)
    }
    const input = parseArgs(args)
    system.out(`${append(input, locate(input.epic, system), system)}\n`)
    return 0
  } catch (error) {
    const known = error instanceof Refused
    system.err(`${known ? error.message : `${NAME}: ${error instanceof Error ? error.message : error}`}\n`)
    if (known && error.code === 2) system.err(`${USAGE}\n`)
    return known ? error.code : 1
  }
}

/** How node started this script: 'file' from its file (also through a link), null when imported, else 'other'. */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    if (/^\[eval\d+\]$/.test(basename(own))) return 'other'
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'other' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') {
  process.exitCode = main(process.argv.slice(2))
} else if (started !== null) {
  process.stderr.write(`${NAME}: start this script from its file, by its full name, not with -e\n${USAGE}\n`)
  process.exitCode = 2
}
