#!/usr/bin/env node
// turn.mjs: takes turns at something that only one command may use at a time and that cannot have a copy per run:
// each command waits for its turn in the order it asked, runs, and gives the turn up. A test database is not such a
// thing: each run takes its own (broker-stacks.mjs's pool with `--needs stack`, or test-db.mjs); a turn on one is for a
// repo that has not moved yet.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts git, the command it is given (from a list of arguments, never through a
// shell) and, on macOS, the tools run-ledger.mjs uses to read a process's start time (/bin/ps, /usr/sbin/sysctl).
//
//   node .saen/turn.mjs run <name> [--gap <seconds>] -- <command> [args]
//       takes a ticket for the turn <name>, waits until it is first, runs the command in the working folder with
//       this process's input, output and environment, then gives the turn up: also when the command fails, cannot
//       be started, or this process gets SIGINT, SIGTERM or SIGHUP. While the command runs, such a signal is sent on
//       to it (by its PID), and the turn is given up once it has ended. (Ctrl-C in a terminal reaches the command
//       itself too, so it gets SIGINT twice.) The command's text is never printed. Messages go to stderr.
//   node .saen/turn.mjs status <name>
//       changes nothing: the holder, the tickets that wait, in order, and how long each has waited
//
// Exit codes: run: the command's exit code, or 128 + the number of the signal that ended it; 127 when the command
// cannot be found, 126 when it cannot be started; before the command runs: 1 refused (a folder or file that is not
// as below, or a system that is neither Linux nor macOS), and 128 + the number of the signal that ended the wait.
// status: 0, or 1 refused. Both: 2 bad arguments, or the script was not started from its file but as a folder,
// through stdin or with -e.
//
// THE NAME is 1 to 64 ASCII letters, digits, `.`, `_` and `-`, and not `.` or `..`. One name is one turn: use the
// same name everywhere the same thing is shared (for example `full-run`).
//
// THE GAP. A ticket that is first starts only when `--gap` seconds (a whole number from 0 to 3600; 30 when not
// given) have passed since the last hold of this turn ended. The time is in the file `released`. Each run uses
// its own gap. A time in the future (the clock went back) counts as passed. Nothing writes `released` for a holder
// that was killed (see STALE), so there is no gap after it.
//
// THE ORDER. A new run always gets a new ticket, at the back of the queue: a holder that asks again while others
// wait runs after them. A ticket's place is its sequence number, and then its PID (as a number, not as text) when
// two have the same number.
// The numbers come from the bakery algorithm (Lamport), with files:
//   1. The run makes `doorway-<pid>` (exclusive create), so the others know that it is choosing a number.
//   2. It reads the tickets and takes the highest number there plus one (1 when there is none).
//   3. It makes its ticket `<number, 12 digits>-<pid>` with an exclusive create, then removes its doorway file.
//   4. While it waits, each check reads the doorway files first: while one of a live process is there, it waits.
//      Only then does it read the tickets. A run that had chosen before that check has its ticket there by then;
//      a run that chooses after it sees this ticket, so it takes a higher number. Every live doorway file counts,
//      since its run may yet take a number at or below this one; of the tickets, only those ahead of this run's are
//      judged. One check reads the process table at most once (on macOS, one /bin/ps), however many files it judges,
//      and only after it has read those files.
// So two runs can take the same number only when they choose at the same moment, and their PIDs then decide: two
// runs never hold the turn at once. Who asked first among runs that chose at the same moment is not defined.
// No lock file is needed, so there is no lock a crash can leave behind. When the queue is empty the numbers start
// again at 1.
//
// STALE. A ticket and a doorway file hold their process's PID, boot id and start time (and the ticket the time it
// was made). One whose process has ended, or whose PID now belongs to another process (another start time or
// boot), is stale: the next check removes it, so a holder killed with SIGKILL, or a crash, does not block the queue
// (one that is stopped or hangs does: see WHAT THIS DOES NOT COVER). The process is read as run-ledger.mjs's
// identity() reads it. A process that cannot be read counts as live, and is never removed. A ticket that cannot be
// parsed (its writer is in the middle of writing it) is judged by the PID in its name only. Before removing a stale
// file, a ticket or a doorway file, also a doorway file with this run's own PID that a dead process left, the script
// reads it again and removes it only if it is unchanged. A run whose own ticket is not in a listing checks the file
// itself: while it is there, the run keeps it and waits; only when it is gone (the folder was deleted, for example)
// does the run take a new ticket, at the back.
//
// THE FILES are in `<git common folder>/saen-turns/<name>/`, shared by every worktree of the clone and never
// committed: the tickets, the doorway files, `released` and `held` (the ticket that holds the turn, for status).
// The folders are made 0700 and the files 0600. A folder that is a symbolic link, is not a folder, belongs to
// another user, or that group or others can use, is refused. So is a file there with a ticket's, a doorway's or
// `released`'s name that is a link, not a regular file, another user's, or looser than 0600. A refusal before the
// command runs runs nothing. A turn folder deleted while the command runs is made again when the turn is given up.
// While a run holds the turn it also has a machine-wide hold `turn <name>` in holds.jsonl, in run-ledger.mjs's state
// folder (workers.mjs's addHold and releaseHold), released when it gives the turn up; a run that waits holds nothing.
// So `workers.mjs may-start` sees the turn from any repo. A hold that cannot be written never stops the command: one
// line on stderr says so (`turn: the machine-wide hold could not be written: <why>`).
//
// WHICH REPO. opt-in.mjs's openRepo chooses it from the working folder; the common folder is run-ledger.mjs's
// repoPath, so every git command runs in its top folder with SAFE_GIT and gitEnv.
//
// WHAT THIS DOES NOT COVER. It is a courtesy between this user's own commands, not a lock that the database or
// anyone else knows about. A command that does not go through it is not held back.
//   - Processes. The turn ends when the command it started (its direct child) ends, and a signal is sent on to that
//     child only. A command whose own children outlive it (for example `npm` starting a test runner) must wait for
//     them itself, or the runner must be given as the command directly; otherwise they still use the database when
//     the next holder starts. SIGKILL of this process cannot be caught: the command it started keeps running while
//     the next ticket takes the turn.
//   - No time limit. A holder or a waiter that is stopped (SIGSTOP, Ctrl-Z) or hangs keeps its place, and everyone
//     behind it waits, with no time limit: stop it by its PID (`status` names it). A command that itself calls
//     `turn.mjs run` with the same name waits for itself, forever.
//   - Where it is shared. Only the worktrees of one clone share a turn; separate clones do not. Runs in different PID
//     namespaces (a container and the host, for example) that share a clone each read the other's PID as gone, so
//     each removes the other's tickets and two can hold at once: run every command of one turn in one namespace.
//   - Removed files. Deleting the turn folder empties the queue: a run that waits then takes a new ticket, and can
//     start while the holder still runs. A ticket that is removed while its process lives (by hand, or in the
//     moment between a reused PID's check and the removal) makes that run take a new ticket at the back. In the same
//     way, a dead process's doorway file can be removed just after a new process with the same PID has made its own
//     in its place (between the re-read and the removal): while that run chooses its number, another can miss it,
//     and with a third run two can then hold the turn at once. That window lasts between two file calls.
// It trusts the `git`, `node` and command that PATH gives, and every process of this user. It runs on Linux and macOS
// only: it needs POSIX file modes and a process's start time.
//
// Importing this file runs nothing. It exports main and isTurnName, for its tests.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { constants as osConstants } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { identity, repoPath, safeText, SYSTEM } from './run-ledger.mjs'
import { addHold, releaseHold } from './workers.mjs'

const NAME = 'turn'
const FOLDER = 'saen-turns'
const TURN_NAME = /^[A-Za-z0-9._-]{1,64}$/
const TICKET = /^(\d{12})-([1-9]\d{0,9})$/
const DOORWAY = /^doorway-([1-9]\d{0,9})$/
const RELEASED = 'released'
const HELD = 'held'
const DEFAULT_GAP = 30
const MAX_GAP = 3600
const MAX_SEQUENCE = 999_999_999_999
const MAX_FILE = 4096
const POLL_MS = 500
const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP']
const USAGE = [
  'usage: node .saen/turn.mjs run <name> [--gap <seconds>] -- <command> [args]',
  '       node .saen/turn.mjs status <name>',
].join('\n')

class Refusal extends Error {}
const refuse = (why) => {
  throw new Refusal(why)
}
class BadArguments extends Error {}

/** True when `value` is a turn's name (THE NAME at the top of this file). */
export function isTurnName(value) {
  return typeof value === 'string' && TURN_NAME.test(value) && value !== '.' && value !== '..'
}

const uid = () => (process.getuid ? process.getuid() : -1)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const seconds = (ms) => Math.max(0, Math.round(ms / 1000))

// ── the folders and files ────────────────────────────────────────────────────

/** Refuses when the umask takes away this user's own access: a folder or file could not be 0700 or 0600. */
function checkUmask() {
  if ((process.umask() & 0o700) !== 0) refuse("the umask takes away this user's own access, so no folder or file can be made safely")
}

/** Checks one folder without following a link; makes it (0700) when it is missing and `create`. False when missing. */
function checkFolder(path, create) {
  let stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) {
    if (!create) return false
    checkUmask()
    try {
      mkdirSync(path, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error // another run made it just now: it is checked like any other
    }
    stat = lstatSync(path)
  }
  if (stat.isSymbolicLink()) refuse(`${path} is a symbolic link`)
  if (!stat.isDirectory()) refuse(`${path} is not a folder`)
  if (uid() >= 0 && stat.uid !== uid()) refuse(`${path} belongs to another user`)
  if ((stat.mode & 0o077) !== 0) refuse(`${path} can be used by group or others (it must be 0700)`)
  return true
}

/** The turn folder of `name` in this repo, checked; null when it is missing and `create` is not set. */
function turnFolder(common, name, create) {
  let folder = common
  for (const part of [FOLDER, name]) {
    folder = join(folder, part)
    if (!checkFolder(folder, create)) return null
  }
  return folder
}

/** A file's bytes, without following a link; null when it is missing. Refuses anything but this user's 0600 file. */
function readOwn(path) {
  let fd
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    if (error.code === 'ELOOP') refuse(`${path} is a symbolic link`)
    refuse(`${path} cannot be read`)
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) refuse(`${path} is not a regular file`)
    if (uid() >= 0 && stat.uid !== uid()) refuse(`${path} belongs to another user`)
    if ((stat.mode & 0o177) !== 0) refuse(`${path} has a looser mode than 0600`)
    if (stat.size > MAX_FILE) refuse(`${path} is larger than ${MAX_FILE} bytes`)
    return readFileSync(fd)
  } finally {
    closeSync(fd)
  }
}

/** Makes a new file with an exclusive create (0600) and writes `text` to it: true, or false when the name is taken. */
function createOnce(path, text) {
  checkUmask()
  let fd
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
  try {
    fchmodSync(fd, 0o600)
    const bytes = Buffer.from(text)
    if (writeSync(fd, bytes) !== bytes.length) throw new Error(`${path} was not written whole`)
  } finally {
    closeSync(fd)
  }
  return true
}

/** Saves a small file whole: written beside it, then renamed over it, so a reader never sees half of it. */
function saveWhole(folder, name, text) {
  const draft = join(folder, `.${name}.${randomUUID()}`)
  try {
    createOnce(draft, text)
    renameSync(draft, join(folder, name))
  } finally {
    if (lstatSync(draft, { throwIfNoEntry: false })) unlinkSync(draft)
  }
}

/** Removes a file; a file that is gone already is fine. */
function removeFile(path) {
  try {
    unlinkSync(path)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

const parseJson = (bytes) => {
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

/**
 * What is in the turn folder: { tickets, doorways }. A ticket is { file, sequence, pid }, in queue order; a doorway
 * is { file, pid }. Other names are not read. A ticket's or doorway's name on anything but a regular file is refused.
 */
function listFolder(folder) {
  const tickets = []
  const doorways = []
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const ticket = TICKET.exec(entry.name)
    const doorway = DOORWAY.exec(entry.name)
    if (ticket === null && doorway === null) continue
    if (!entry.isFile()) refuse(`${join(folder, entry.name)} is ${entry.isSymbolicLink() ? 'a symbolic link' : 'not a regular file'}`)
    if (ticket !== null) tickets.push({ file: entry.name, sequence: Number(ticket[1]), pid: Number(ticket[2]) })
    else doorways.push({ file: entry.name, pid: Number(doorway[1]) })
  }
  tickets.sort((a, b) => a.sequence - b.sequence || a.pid - b.pid)
  return { tickets, doorways }
}

// ── processes ────────────────────────────────────────────────────────────────

/** This process as a ticket holds it: { pid, bootId, start }. Refuses when it cannot be read. */
function ownIdentity() {
  if (process.platform !== 'linux' && process.platform !== 'darwin') refuse('this script runs on Linux and macOS only')
  const found = identity(process.pid)
  if (found.is !== 'running') refuse("this process's start time cannot be read, so its ticket could not be told from a stale one")
  return { pid: found.pid, bootId: found.bootId, start: found.start }
}

/**
 * The system run-ledger.mjs reads processes with, except that each macOS tool (/bin/ps, /usr/sbin/sysctl) runs at
 * most once, the first time it is asked for: everything judged with one of these sees the process table as it was
 * read then. So it is made only after the files it judges have been read (see judge).
 */
function readOnce() {
  const ran = new Map()
  const tool = (file, args, timeout) => {
    const key = JSON.stringify([file, args])
    if (!ran.has(key)) ran.set(key, SYSTEM.tool(file, args, timeout))
    return ran.get(key)
  }
  return Object.freeze({ ...SYSTEM, tool })
}

/** Reads ticket or doorway files ({ file, pid }): each with its `bytes`, without the ones that are gone already. */
function readFiles(folder, files) {
  return files.map((one) => ({ ...one, bytes: readOwn(join(folder, one.file)) })).filter((one) => one.bytes !== null)
}

/**
 * Whether a ticket or doorway file that readFiles read is stale (STALE at the top of this file): 'stale' or 'live'.
 * `system` is a readOnce() that reads the processes only after the file was read, so a file's writer, while it
 * lives, is always in that table.
 */
function judge(one, system) {
  const found = identity(one.pid, system)
  if (found.is === 'gone') return 'stale'
  if (found.is !== 'running') return 'live' // it cannot be read: it is never removed
  const held = parseJson(one.bytes)
  if (held === null) return 'live' // being written: judged by the PID in its name only
  const same = held.pid === one.pid && held.bootId === found.bootId && held.start === found.start
  return same ? 'live' : 'stale'
}

/** Removes a stale file only when it is unchanged since it was judged. True when it is gone now. */
function removeStale(folder, file, bytes) {
  const now = readOwn(join(folder, file))
  if (now === null) return true
  if (!now.equals(bytes)) return false
  removeFile(join(folder, file))
  return true
}

// ── taking a ticket and waiting ──────────────────────────────────────────────

/** Steps 1 to 3 of THE ORDER: makes this run's ticket and returns its file name. */
function takeTicket(folder, me) {
  const file = `doorway-${me.pid}`
  const doorway = join(folder, file)
  const text = `${JSON.stringify({ pid: me.pid, bootId: me.bootId, start: me.start, created: new Date().toISOString() })}\n`
  // A doorway file with this PID is a dead process's: no other live process has this PID. It is removed as any
  // stale file is, only when it is unchanged since it was read (readOwn refuses a link or another user's file).
  for (let tries = 0; !createOnce(doorway, text); tries += 1) {
    if (tries >= 10) refuse(`${doorway} cannot be made`)
    const bytes = readOwn(doorway)
    if (bytes !== null) removeStale(folder, file, bytes)
  }
  try {
    for (let tries = 0; tries < 100; tries += 1) {
      const { tickets } = listFolder(folder)
      const sequence = (tickets.length === 0 ? 0 : Math.max(...tickets.map((one) => one.sequence))) + 1 + tries
      if (sequence > MAX_SEQUENCE) refuse(`the queue of ${folder} has run out of numbers: remove its tickets`)
      const ticket = `${String(sequence).padStart(12, '0')}-${me.pid}`
      if (createOnce(join(folder, ticket), text)) return ticket
    }
    refuse(`no ticket could be made in ${folder}`)
  } finally {
    removeFile(doorway)
  }
}

/** The time of the last release, in ms; 0 when there is none. */
function lastRelease(folder) {
  const bytes = readOwn(join(folder, RELEASED))
  const value = bytes === null ? null : parseJson(bytes)
  return value !== null && Number.isSafeInteger(value.at) && value.at > 0 ? value.at : 0
}

/**
 * One check of step 4: { go: true }, { lost: true } when this run's ticket is gone, { unlisted: true } when it was
 * left out of the listing but is there, or { go: false, ahead, gapLeft }. Stale doorway files and stale tickets
 * ahead of this one are removed.
 */
function check(folder, own, gapMs) {
  const doorways = readFiles(folder, listFolder(folder).doorways)
  const { tickets } = listFolder(folder) // read after the doorways: see THE ORDER
  const place = tickets.findIndex((one) => one.file === own)
  if (place === -1) {
    // a listing can leave out a file that is there: the ticket is lost only when the file itself is gone
    return lstatSync(join(folder, own), { throwIfNoEntry: false }) === undefined ? { lost: true } : { unlisted: true }
  }
  const before = readFiles(folder, tickets.slice(0, place))
  const system = readOnce() // the process table, read at most once in this check, after the files
  let choosing = 0
  for (const doorway of doorways) {
    if (judge(doorway, system) === 'live') choosing += 1
    else removeStale(folder, doorway.file, doorway.bytes)
  }
  let ahead = 0
  for (const ticket of before) {
    if (judge(ticket, system) === 'stale' && removeStale(folder, ticket.file, ticket.bytes)) continue
    ahead += 1
  }
  if (choosing > 0 || ahead > 0) return { go: false, ahead, gapLeft: 0 }
  const now = Date.now()
  const released = lastRelease(folder)
  const gapLeft = released > now ? 0 : released + gapMs - now
  return gapLeft > 0 ? { go: false, ahead: 0, gapLeft } : { go: true }
}

// ── run ──────────────────────────────────────────────────────────────────────

/** The exit code for a signal's name. */
const signalCode = (signal) => 128 + (osConstants.signals[signal] ?? 0)

async function run({ name, gap, command }, common, err) {
  const me = ownIdentity()
  const make = () => turnFolder(common, name, true)
  let folder = make()
  let ticket = takeTicket(folder, me)
  let child = null
  let caught = null // the first signal this process got
  let wake = null
  let hold = null // the machine-wide hold, while this run holds the turn

  const giveUp = (released) => {
    if (hold !== null) {
      const own = hold
      hold = null
      try {
        releaseHold(own)
      } catch (error) {
        err(`the machine-wide hold ${own} could not be released: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (ticket === null) return
    const own = ticket
    ticket = null
    try {
      folder = make() // a folder deleted meanwhile is made again
      if (released) saveWhole(folder, RELEASED, `${JSON.stringify({ at: Date.now(), ticket: own })}\n`)
      removeFile(join(folder, own))
    } catch (error) {
      err(`could not give the turn up cleanly: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const onSignal = (signal) => {
    caught ??= signal
    if (child !== null) {
      if (child.exitCode === null && child.signalCode === null && Number.isSafeInteger(child.pid) && child.pid > 1) {
        try {
          process.kill(child.pid, signal) // its own PID only
        } catch {
          // it has ended already
        }
      }
      return
    }
    wake?.()
  }
  const onExit = () => giveUp(false) // a crash: the ticket must not stay behind
  for (const signal of SIGNALS) process.on(signal, onSignal)
  process.on('exit', onExit)

  try {
    const asked = Date.now()
    let said = ''
    for (;;) {
      if (caught !== null) {
        giveUp(false)
        err(`${caught} while waiting for the turn ${name}: the ticket is given up and nothing was run`)
        return signalCode(caught)
      }
      let state
      try {
        state = check(folder, ticket, gap * 1000)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        state = { lost: true } // the folder was deleted
      }
      if (state.lost) {
        err(`the ticket for ${name} is gone (was the folder deleted?); taking a new one`)
        folder = make()
        ticket = takeTicket(folder, me)
        continue
      }
      if (state.go) break
      const now = state.unlisted
        ? 'its ticket was left out of a listing; checking again'
        : state.ahead > 0
          ? `${state.ahead} ahead`
          : state.gapLeft > 0
            ? `the gap: ${seconds(state.gapLeft)} s left`
            : 'one is choosing a number'
      if (now !== said) err(`waiting for the turn ${name}: ${now}`)
      said = now
      await new Promise((done) => {
        wake = done
        setTimeout(done, POLL_MS)
      })
      wake = null
    }

    saveWhole(folder, HELD, `${JSON.stringify({ ticket, pid: me.pid, since: Date.now() })}\n`)
    err(`the turn ${name} is this run's (waited ${seconds(Date.now() - asked)} s)`)
    try {
      hold = addHold(`turn ${name}`)
    } catch (error) {
      err(`the machine-wide hold could not be written: ${error instanceof Error ? error.message : String(error)}`)
    }
    const [program, ...args] = command
    const ended = await new Promise((done) => {
      try {
        child = spawn(program, args, { stdio: 'inherit', shell: false })
      } catch (error) {
        done({ error })
        return
      }
      child.on('error', (error) => done({ error }))
      child.on('exit', (code, signal) => done({ code, signal }))
    })
    giveUp(true)
    if (ended.error) {
      const missing = ended.error.code === 'ENOENT'
      err(`the command could not be ${missing ? 'found' : 'started'} (${ended.error.code ?? 'an error'})`) // never its text
      return missing ? 127 : 126
    }
    return ended.signal ? signalCode(ended.signal) : ended.code
  } finally {
    giveUp(false)
    for (const signal of SIGNALS) process.off(signal, onSignal)
    process.off('exit', onExit)
  }
}

// ── status ───────────────────────────────────────────────────────────────────

function status(name, common, out) {
  const folder = turnFolder(common, name, false)
  const now = Date.now()
  const live = []
  let stale = 0
  if (folder !== null) {
    const tickets = readFiles(folder, listFolder(folder).tickets)
    const system = readOnce() // after the files: see judge
    for (const ticket of tickets) {
      if (judge(ticket, system) === 'stale') {
        stale += 1
        continue
      }
      const held = parseJson(ticket.bytes)
      const created = held !== null && typeof held.created === 'string' ? Date.parse(held.created) : Number.NaN
      live.push({ file: ticket.file, pid: ticket.pid, created })
    }
  }
  const heldBy = folder === null ? null : parseJson(readOwn(join(folder, HELD)) ?? Buffer.alloc(0))
  const waited = (from, to = now) => (Number.isNaN(from) ? 'an unknown time' : `${seconds(to - from)} s`)
  out(`turn: ${name}`)
  const first = live[0]
  const holding = first !== undefined && heldBy !== null && heldBy.ticket === first.file && Number.isSafeInteger(heldBy.since)
  if (holding) {
    out(`holder: pid ${first.pid}, holding for ${seconds(now - heldBy.since)} s (waited ${waited(first.created, heldBy.since)})`)
  } else {
    out('holder: none')
  }
  const queue = holding ? live.slice(1) : live
  out(`waiting: ${queue.length}`)
  queue.forEach((ticket, i) => out(`  ${i + 1}. pid ${ticket.pid}, waited ${waited(ticket.created)}`))
  if (stale > 0) out(`stale tickets: ${stale} (the next run removes them)`)
  return 0
}

// ── the command line ─────────────────────────────────────────────────────────

/** The command and its arguments, checked; throws BadArguments. */
function parse(args) {
  const bad = () => {
    throw new BadArguments()
  }
  const [verb, name, ...rest] = args
  if (!isTurnName(name)) bad()
  if (verb === 'status') {
    if (rest.length !== 0) bad()
    return { verb, name }
  }
  if (verb !== 'run') bad()
  let gap = DEFAULT_GAP
  let at = 0
  if (rest[at] === '--gap') {
    if (!/^\d{1,4}$/.test(rest[at + 1] ?? '') || Number(rest[at + 1]) > MAX_GAP) bad()
    gap = Number(rest[at + 1])
    at += 2
  }
  if (rest[at] !== '--' || rest.length < at + 2 || rest[at + 1] === '') bad()
  return { verb, name, gap, command: rest.slice(at + 1) }
}

/** Returns the exit code. */
export async function main(args) {
  const err = (text) => process.stderr.write(`${NAME}: ${safeText(text)}\n`)
  const out = (text) => process.stdout.write(`${safeText(text)}\n`)
  let asked
  try {
    asked = parse(args)
  } catch {
    err('the arguments are missing, unknown or badly shaped') // never a value
    process.stderr.write(`${USAGE}\n`)
    return 2
  }
  try {
    const common = repoPath(process.cwd())
    if (common.is !== 'read') refuse(`cannot read ${common.why}`)
    if (asked.verb === 'status') return status(asked.name, common.path, out)
    return await run(asked, common.path, err)
  } catch (error) {
    if (error instanceof Refusal) err(`refused: ${error.message}`)
    else err(`an error: ${error instanceof Error ? error.message : String(error)}`)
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
