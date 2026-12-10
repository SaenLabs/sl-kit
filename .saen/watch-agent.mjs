#!/usr/bin/env node
// watch-agent.mjs: a watchdog for a background agent or a long run.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. A lead starts it in the
// background beside an agent or a long run; it ends, printing ONE line, only when one of three things happens, and
// never on a timer beat. It uses Node built-ins and the kit's run-ledger.mjs and opt-in.mjs (the state folder and the
// repo id).
//
//   node .saen/watch-agent.mjs <output-file> <done-file> [--stale 15m]
//       --stale takes <n>m (1-1440) or <n>h (1-24): the age of the output file at which it counts as quiet; 15m when
//       not given. Anything else is a usage error. Once started it looks at once, then every 15 seconds, in this order:
//   DONE <done-file>            the done file exists and is not empty (a regular file, read through links)
//   INCIDENT <id>               the repo's incidents file holds a new open incident for the lead or the owner, see below
//   STALE <output-file> <m> min the output file's age (now less its mtime, read with fs.statSync, which follows links, so
//                               a link's own time never counts) has reached the limit; <m> is that age in whole minutes.
//                               A file that is missing, or a link to nothing, counts from the start of this script
//   Each line is printed once, with the paths escaped (run-ledger.mjs safeText), and the exit code is 0. A signal ends
//   it with no line: the lead stopped it. Exit 2: the arguments; 3: a system that is neither Linux nor macOS.
//
// NO TIMER BEAT. A look only reads: two stats and, for the incidents, a read of at most the last 1 MiB of one file. It
// writes no file and starts no process; the one process it ever starts is git, once, before its first look, when
// run-ledger.mjs names the repo (the same id the broker writes in a lease, so it is the id of every worktree of the repo).
//
// INCIDENTS (the watchman, `<state folder>/incidents/<repo>.jsonl`, one JSON line each: { id, time, level, state, ... }).
// A line counts when its `state` is `open`, its `level` is `lead` or `owner` (`fixed` ones are the watchman's own) and its
// `time` (ISO) is after this script's start, and no later line has the same `id` with `state` `acked` or `done`. The file
// must be a regular file of this user, not a link; only its last 1 MiB is read (the first, cut, line of a longer file is
// dropped). A line that is not JSON, or has an `id` outside [a-z0-9-]{1,64}, is skipped, and only the id is printed. The
// file missing is normal; anything else that stops the read (a link, another owner, a folder that is not safe) is said once
// on stderr, and the DONE and STALE looks go on.
//
// FOR TESTS. Importing this file runs nothing. The system argument of main is for tests; the command line cannot pass one.
import { closeSync, constants, existsSync, fstatSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { openRepo } from './opt-in.mjs'
import { openState, repoPath, safeText } from './run-ledger.mjs'

const NAME = 'watch-agent'
const USAGE = 'usage: node .saen/watch-agent.mjs <output-file> <done-file> [--stale 15m]'
const BAD_ARGS = `the arguments are missing, unknown or badly shaped (--stale takes <n>m, 1-1440, or <n>h, 1-24)`
const LOOK_MS = 15_000
const MINUTE_MS = 60_000
const DEFAULT_STALE_MS = 15 * MINUTE_MS
const TAIL_BYTES = 1024 * 1024
const STALE_ARG = /^(?:0|[1-9][0-9]{0,3})(?=[mh]$)/
const INCIDENT_ID = /^[a-z0-9-]{1,64}$/
const ISO_TIME = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T/
const FILE_ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/ // run-ledger.mjs's rule for the name of a file in the state folder
const WAKING = ['lead', 'owner']
const CLOSED = ['acked', 'done']

/**
 * Everything this script asks of the system it runs on. A test passes its own as a function argument. Nothing else can
 * swap it: no option, variable or setting.
 */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  uid: process.getuid ? process.getuid() : -1,
  cwd: () => process.cwd(),
  home: () => userInfo().homedir, // from the user record: node does not read $HOME for it
  stateDir: () => process.env.SAEN_STATE_DIR,
  now: () => Date.now(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  /** The file's stat, following links (statSync): throws as statSync does. */
  stat: (path) => statSync(path),
  /** The repo's id as run-ledger.mjs gives it to a lease: the shared git folder's name, or its parent's when that is `.git`. */
  repoId: (cwd) => {
    const { ok, error, top } = openRepo(cwd)
    if (!ok) throw new Error(error)
    const shared = repoPath(top)
    const named = shared.is !== 'read' ? top : basename(shared.path) === '.git' ? dirname(shared.path) : shared.path
    return basename(named).replace(/[^A-Za-z0-9._-]/g, '-') || '-'
  },
  /**
   * The last `max` bytes of a file as { text, whole, uid }, `whole` saying they are the whole file; null when there is
   * no such file. It never follows a link, and throws for one, or for anything that is not a regular file.
   */
  readTail: (path, max) => {
    let fd
    try {
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) // a pipe must not make this wait
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
      throw new Error(error.code === 'ELOOP' ? `${path} is a symbolic link` : error.message)
    }
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile()) throw new Error(`${path} is not a regular file`)
      const length = Math.min(stat.size, max)
      const text = Buffer.alloc(length)
      let got = 0
      for (let n = 1; got < length && n > 0; got += n) n = readSync(fd, text, got, length - got, stat.size - length + got)
      return { text: text.subarray(0, got), whole: stat.size <= max, uid: stat.uid }
    } finally {
      closeSync(fd)
    }
  },
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

// ── the command line ─────────────────────────────────────────────────────────

/** The age limit in milliseconds, or null when the text is not <n>m (1-1440) or <n>h (1-24). */
function limitOf(text) {
  const number = typeof text === 'string' ? STALE_ARG.exec(text)?.[0] : undefined
  if (number === undefined) return null
  const [n, unit] = [Number(number), text.at(-1)]
  if (unit === 'm' && n >= 1 && n <= 1440) return n * MINUTE_MS
  return unit === 'h' && n >= 1 && n <= 24 ? n * 60 * MINUTE_MS : null
}

/** { output, done, staleMs }, or null for anything but two file names and at most one `--stale <limit>`. */
function parse(args) {
  if (!Array.isArray(args)) return null
  const [files, asked] = [[], { staleMs: DEFAULT_STALE_MS }]
  let given = false
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at]
    if (typeof arg !== 'string' || arg === '' || arg.includes('\0')) return null
    if (arg === '--stale') {
      const limit = given ? null : limitOf(args[at + 1])
      if (limit === null) return null
      ;[asked.staleMs, given, at] = [limit, true, at + 1]
    } else if (arg.startsWith('-')) return null // an option that is not known; a file that starts with - is written ./-name
    else files.push(arg)
  }
  return files.length === 2 ? { ...asked, output: files[0], done: files[1] } : null
}

// ── a look ───────────────────────────────────────────────────────────────────

/** Whether the file can be read as { stat }, or { missing } for no file or a link to nothing, or { cannot } with the reason. */
function statOf(path, system) {
  try {
    return { stat: system.stat(path) }
  } catch (error) {
    return error?.code === 'ENOENT' || error?.code === 'ENOTDIR' ? { missing: true } : { cannot: String(error?.message ?? error) }
  }
}

/** The incident file's path in the state folder, or the reason it is not watched. */
function incidentsFile(system) {
  try {
    const repo = system.repoId(system.cwd())
    if (typeof repo !== 'string' || !FILE_ID.test(repo)) throw new Error('the repo id is not a name for a file in the state folder')
    return { path: join(openState(system).path, 'incidents', `${repo}.jsonl`) }
  } catch (error) {
    return { off: String(error?.message ?? error) }
  }
}

/** The lines of the file's last 1 MiB that are JSON objects with a good id: [{ id, state, level, time, ... }], oldest first. */
function entriesOf(tail) {
  const lines = tail.text.toString('utf8').split('\n')
  if (!tail.whole) lines.shift() // cut by the 1 MiB window: not a whole line
  return lines.flatMap((line) => {
    let entry = null
    try {
      entry = line === '' ? null : JSON.parse(line)
    } catch {} // a line that was cut off or is not JSON is skipped
    const good = entry !== null && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.id === 'string' && INCIDENT_ID.test(entry.id)
    return good ? [entry] : []
  })
}

/** The id of the first new open incident for the lead or the owner that nothing later acknowledged or closed, or null. */
function newIncident(entries, start) {
  const open = new Set()
  for (const { id, state, level, time } of entries) {
    if (CLOSED.includes(state)) open.delete(id)
    else if (state === 'open' && WAKING.includes(level) && typeof time === 'string' && ISO_TIME.test(time) && Date.parse(time) > start) open.add(id)
  }
  return open.values().next().value ?? null
}

/** Returns the one line to print, or null. */
function look(watch, system, say) {
  const now = system.now()
  const done = statOf(watch.done, system)
  if (done.cannot !== undefined) say(`cannot read ${watch.done}: ${done.cannot}`)
  if (done.stat?.isFile() && done.stat.size > 0) return `DONE ${safeText(watch.done)}`

  if (watch.incidents.path !== undefined) {
    let tail = null
    try {
      tail = system.readTail(watch.incidents.path, TAIL_BYTES)
      if (tail !== null && tail.uid !== system.uid) throw new Error(`${watch.incidents.path} belongs to another user`)
    } catch (error) {
      tail = null
      say(`the incidents file is not read: ${String(error?.message ?? error)}`)
    }
    const id = tail === null ? null : newIncident(entriesOf(tail), watch.start)
    if (id !== null) return `INCIDENT ${id}`
  }

  const output = statOf(watch.output, system)
  if (output.cannot !== undefined) say(`cannot read ${watch.output}: ${output.cannot}`)
  const mtime = output.stat?.mtimeMs
  const age = now - (Number.isFinite(mtime) ? mtime : watch.start)
  return age >= watch.staleMs ? `STALE ${safeText(watch.output)} ${Math.floor(age / MINUTE_MS)} min` : null
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const asked = parse(args)
  if (asked === null) {
    system.err(`${NAME}: ${BAD_ARGS}\n${USAGE}\n`) // never a value
    return 2
  }
  if (system.platform !== 'linux' && system.platform !== 'darwin') {
    system.err(`${NAME}: ${safeText(`not supported on ${system.platform}`)}\n`)
    return 3
  }
  const said = new Set()
  const say = (text) => {
    if (said.has(text)) return // each is said once, not at each look
    said.add(text)
    system.err(`${NAME}: ${safeText(text)}\n`)
  }
  try {
    const watch = { ...asked, start: system.now(), incidents: incidentsFile(system) }
    if (watch.incidents.off !== undefined) say(`incidents are not watched: ${watch.incidents.off}`)
    for (;;) {
      const line = look(watch, system, say)
      if (line !== null) return system.out(`${line}\n`), 0
      await system.sleep(LOOK_MS)
    }
  } catch (error) {
    system.err(`${NAME}: ${safeText(String(error?.message ?? error))}\n`)
    return 1
  }
}

/** How node started this script: 'file', 'text' (stdin, -e), 'search' (`node <folder>`, `node x`), or null when imported. As broker.mjs. */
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
if (started === 'file') process.exitCode = await main(process.argv.slice(2))
else if (started !== null) process.exitCode = (process.stderr.write(`${NAME}: start this script from its file, by its full name, not from a folder, through stdin or with -e\n${USAGE}\n`), 2)
