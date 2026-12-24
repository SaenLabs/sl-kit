#!/usr/bin/env node
// run-ledger.mjs: starts a program for a story and records it, and stops what the story recorded.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins. It starts only git, the program it is given and, on macOS, /bin/ps, /usr/sbin/lsof,
// /usr/sbin/sysctl and (for stacks) /usr/sbin/netstat, each from a list of arguments and never through a shell;
// and, for databases and containers, the repo's own commands.storyDbUp and storyDbDown with /bin/bash -c, as the
// kit runs every commands.*, and docker (ps and rm) from a list of arguments.
//
//   node .saen/run-ledger.mjs run --story S --kind K [--port P]... [--log FILE] -- <program> [args]
//       starts the program in its own process group, with no input, records it and prints its PID. Its output
//       is added to FILE, or thrown away. FILE may not be the ledger, by any name, or a file in the state folder.
//       A missing FILE is made with mode 0600. An existing one must be this user's regular file, not a link, with
//       one name and a mode no looser than 0600 (`chmod 600 FILE`): otherwise nothing is started, and it exits 1.
//       It starts nothing and exits 3 when a --port is a standing service: start a stack with register
//   node .saen/run-ledger.mjs finish --story S
//       stops the groups that `run` recorded for this story in this repo, from any of its worktrees. It prints
//       one line for each (`stopped`, `already gone` or `skipped: <reason>`), then `<n> left running`; when it
//       exits 1, that last line is `not done: see the errors above; left running: <n>` instead, or, when the only
//       reason is a registered stack left running, `not done: left running: <n> (registered stacks, see above)`
//   node .saen/run-ledger.mjs register --story S --kind K --stack ID --port P [--port P]...
//       records a local stack before it starts. It writes nothing and exits 3 when a port is already
//       listening or cannot be checked, a port or the stack id is a standing service, or this story has an open
//       entry for this stack id already. The one exception to the first is joining: another open entry of this
//       repo, from this boot, with the same stack id and exactly the same ports
//   node .saen/run-ledger.mjs report [--older-than-hours H] [--all]
//       changes nothing, and works with the switch off or the settings in error: this repo's open entries (--all:
//       every repo's), the standing services as up or down, the leftovers older than H hours (24), and swap used
//   node .saen/run-ledger.mjs db-up --story S [--port P]
//       runs commands.storyDbUp once for the story (a second call says it is up) and records it. See DATABASES
//
// DATABASES AND CONTAINERS. db-up fills {story} and {port} in commands.storyDbUp (exit 2 when it holds {port} and
// no --port was given), records the database in story-db.jsonl in the state folder, runs the hook with /bin/bash -c
// in the top folder, with no input and its output on stderr, for at most 30 minutes, and records how it ended. It
// exits 3 when the hook is not set, and 1 when it fails, or when the last one for the story failed and finish has
// not run. `finish`, after the groups, runs commands.storyDbDown for each database the story recorded (also one
// whose up hook failed), with the same {story} and {port}, and prints `database for story S: dropped` or
// `skipped: <why>`, which counts as left running. Then it lists the containers that carry both saen.repo=<repo id>
// and saen.story=S (docker ps -a with two label filters, no shell), printing `containers: label saen.repo=<id> and
// saen.story=S`, and removes each with docker rm -f: `container <id> <name>: removed`, or skipped, which counts as
// left running. The repo id is the name of the shared git folder (git rev-parse --git-common-dir), or of the folder
// that holds it when it is named .git (the main checkout, so every linked worktree has the same id): a bare repo
// `proj.git` gives proj.git, a submodule (.git/modules/<name>) its name. When that folder cannot be read, the name of
// the repo's top folder (openRepo). Each character outside A-Z a-z 0-9 . _ - is made a -. With no docker, a daemon
// that does not answer or no answer in 10 s it prints `containers: docker not available` and does not fail.
// QUIET DOCKER. Before the up hook, before the down hooks and before removing containers (only when there is one),
// each waits while a quiet run of docker is live (broker-names.mjs waitQuiet; without that file, no wait), saying
// `run-ledger: waiting for docker to be quiet` once on stderr. Inside a quiet run of docker (its SAEN_LEASE) none waits.
//
// Exit codes: 0 done (for finish: nothing is left running, and no entry was refused); 1 not done; 2 bad
// arguments, or the script was not started from its file by its full name but as a folder (`node <folder>`),
// without its extension, or given to node as text, through stdin or with -e; 3 nothing was done, because optIn.runLedger is off, the settings are in error (opt-in.mjs), or
// the system is neither Linux nor macOS; for register and run also: refused (see above). report never exits 3 for
// the switch or the settings.
//
// STACKS. No script stops a stack: it cannot prove that an id names the stack on those ports. For
// each of the story's open stack entries, `finish` adds a `finishing` line with its own identity, reads the ledger
// again, and prints one of these, the first that fits:
//   skipped: standing service                 a port or the stack id is in standingServices; stays open
//   skipped: cannot check ports               counts as left running; stays open
//   already gone                              nothing listens on any of its ports; closed
//   skipped: shared with <story>              another story's open entry of this repo, from this boot, has this
//                                             stack id and these ports; closed. That entry does not count when it
//                                             has a `finishing` line above this one whose `finish` still runs (or
//                                             cannot be read): then this one is the last, and reports the stack.
//                                             It must still be open when the ledger is read once more, after
//                                             those finishes were checked: a finish closes before it ends
//   left running: from before a restart       the entry is from another boot, and a port listens; stays open
//   left running: registered by this story    a port listens; stays open
// A port listens when anything in this network namespace (Linux) or on this computer (macOS, netstat) listens on
// it, or holds it as UDP with no peer. A stack's containers are not this user's processes, and a stack's port
// is often held by the container service's own process: `run` must never start a stack (`run -- docker compose
// up`), because that process is outside the group, so a standing stack started that way would not be protected.
// `run` refuses a --port that is a standing service; a stack started by `run` without such a port is left to
// the rule text.
//
// WHAT IS STOPPED. Only a group whose leader `run` started, and only while that leader still has the same
// identity: its PID, the boot id and its start time. Each member gets one SIGTERM, by PID, after its identity
// and group are read again. Anything that cannot be read is left running and named. See stopGroup.
//
// THE LEDGER is run-ledger.jsonl in the state folder: `.saen-kit` in the home folder of the system's user
// record, or SAEN_STATE_DIR (for tests). It has one JSON object per line, and lines are only ever added. The
// arguments of a program are never stored or printed.
//
// WHICH REPO. The git repo of the working folder, never the one that holds this script. opt-in.mjs chooses it
// (WHICH REPO there): its openRepo runs before any other git command, and anything but a yes from it is an
// error. Every git command, the settings reader's too, runs in the top folder that it gave, with its SAFE_GIT
// and gitEnv. So a bare repo that a PR planted in a folder is never used, and cannot name another repo, whose
// entries `finish` would then act on. An entry's `repo` is the real path of the common git folder. It must fit
// the git folder that openRepo gave: for a linked worktree, that one is <common>/worktrees/<name>. For any other
// repo, a submodule too, they are the same. Which of the two it is, is git's answer.
// The settings and `repo` come from the same working folder, but from two calls of openRepo, because the
// settings reader makes its own. If a process changes a folder or its `.git` between them, they can come from
// two repos. Nothing here can see that, so it trusts every process that can do it, such as this user's.
//
// FOR THE OTHER KIT SCRIPTS. Importing this file runs nothing. Each function takes a system as its last
// argument; it is for this file's tests, so leave it out.
//
// These never throw. "cannot read" is its own answer, and it never means gone, empty or safe to stop: compare
// an answer with the exact word you need.
//   identity(pid)          { is: 'running', pid, bootId, start, group, uid }, { is: 'gone' } or
//                          { is: 'cannot read', why }. uid is -1 when its real and effective users differ
//   startedIdentity(pid)   as identity, but a process that has ended and is not yet reaped (a zombie) is 'running':
//                          for the caller's own child, read before node sees it end, so its PID is not yet reused
//   groupMembers(group)    { is: 'read', members: [identity...] } or { is: 'cannot read', why }
//   groupEmpty(group)      'yes', 'no' or 'cannot read', leaving the caller out
//   listeners(pid)         { is: 'read', ports: [number...] }, { is: 'gone' } or { is: 'cannot read', why }: the
//                          TCP ports it listens on, and its UDP ports that have no peer
//   stopMembers(leader, { standingServices, force })    a promise of { is, why, left }. It stops the members of
//                          the leader's group, but never the caller. `leader` is an identity that was read while
//                          the leader was surely the right process. `standingServices` is the settings' list; it
//                          must be given, and only from settings that are ok. `force` is for the memory limit of
//                          the full check, and for nothing else (see stopGroup). `left` names what is still there:
//                          each identity with its `name` (escape it before you print it). It is null when that
//                          could not be read, so never read null as none. `is` is one of:
//                            'stopped', 'already gone', 'pid reused'    nothing of that group is left
//                            'still running', 'leader gone', 'standing service', 'cannot check ports',
//                            'cannot read', 'refused'                   something is, or may be, still there
//                          prod-guard.mjs (118.12): its protected ports count as standing; a group that holds a
//                          protected process, or a machine file that is missing or bad once seen, is 'refused'
//   repoPath(cwd)          { is: 'read', path }, which every worktree of a repo shares, or { is: 'cannot read', why }.
//                          `cwd` is any folder of the repo. Never go on without a path
//   safeText(text)         the text with control and direction characters escaped, for printing
//   portsInUse()           a Set of the ports anything listens on (TCP) or holds as UDP with no peer, or null when
//                          that cannot be read (broker-ports.mjs)
// These throw when something is refused or fails, and nothing is ever repaired. A name is one or more parts
// with / between them, each a letter or a digit and then letters, digits, _ . or -, at most 200 characters a part
//   openState()                     { path, overridden, uid, read(name) }. It makes nothing. `overridden` says
//                                   whether SAEN_STATE_DIR moved the folder; read gives the file's bytes, or
//                                   null when it is missing
//   saveOnce(state, name, text)     saves a whole new file: true. False when something has that name already
//   appendLine(state, name, value)  adds value to a file as one whole line of JSON
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { userInfo } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gitEnv, openRepo, readWorkTreeSettings, SAFE_GIT } from './opt-in.mjs'

const LEDGER = 'run-ledger.jsonl'
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/ // without the m flag, $ never matches before a line break
// One part of a name in the state folder: up to 200 characters, so that a 64-character repo id, an epic folder name of
// up to 105 (owed.mjs) and the longest ending the kit adds (`.batches.v19.jsonl.1`, `.owed-` ... `.jsonl.1`) all fit;
// a file name may be 255. The first character rule keeps `.`, `..` and hidden names out; no `/`, no control character.
const NAME_PART = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/
const MAX_FILE_BYTES = 64 * 1024 * 1024
const MAX_LINE_BYTES = 1024 * 1024
const MAX_TOOL_BYTES = 16 * 1024 * 1024
const TOOL_TIMEOUT_MS = 10_000
const GIT_TIMEOUT_MS = 30_000
const STOP_WAIT_MS = 10_000 // after SIGTERM
const KILL_WAIT_MS = 5_000 // after SIGKILL
const POLL_MS = 100
const MAX_LISTINGS = 10 // of one group, while its ports are checked
const DB_LEDGER = 'story-db.jsonl'
const HOOK_TIMEOUT_MS = 30 * 60_000
const CONTAINER = /^([0-9a-f]{64}) (\S{1,256})$/ // docker ps --no-trunc: a full id, then the names
const QUIET_GRACE_MS = 200 // a waitQuiet that has not ended by then waits for a quiet run: it is said
const LEASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const USAGE = [
  'usage: node .saen/run-ledger.mjs run --story S --kind K [--port P]... [--log FILE] -- <program> [args]',
  '       node .saen/run-ledger.mjs finish --story S',
  '       node .saen/run-ledger.mjs register --story S --kind K --stack ID --port P [--port P]...',
  '       node .saen/run-ledger.mjs report [--older-than-hours H] [--all]',
  '       node .saen/run-ledger.mjs db-up --story S [--port P]',
].join('\n')

// Control characters (C0, DEL, C1) and the Unicode marks that reorder the text around them or break a line:
// the same set opt-in.mjs escapes, printed the same way.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g // eslint-disable-line no-control-regex

/** A text as it may be printed. See the top of this file. */
export function safeText(text) {
  return text.replace(HIDDEN, (c) => {
    const code = c.charCodeAt(0)
    return code <= 0xff ? `\\x${code.toString(16).padStart(2, '0')}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

// ── the system ───────────────────────────────────────────────────────────────

/**
 * Everything this script asks of the system it runs on, or does to it, apart from git and the state files.
 * A test passes its own as a function argument. Nothing else can swap it: no option, variable or setting.
 */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  pid: process.pid,
  uid: process.getuid ? process.getuid() : -1,
  cwd: () => process.cwd(),
  home: () => userInfo().homedir, // from the user record: node does not read $HOME for it
  stateDir: () => process.env.SAEN_STATE_DIR,
  readFile: (path) => readFileSync(path),
  readDir: (path) => readdirSync(path),
  readLink: (path) => readlinkSync(path),
  /** A macOS tool's PID and output, or null unless it ended well and in time. */
  tool: (file, args, timeout = TOOL_TIMEOUT_MS) => {
    const env = { LC_ALL: 'C', TZ: 'UTC' }
    const stdio = ['ignore', 'pipe', 'ignore']
    const ran = spawnSync(file, args, { env, stdio, timeout, maxBuffer: MAX_TOOL_BYTES, encoding: 'latin1' })
    return ran.error || ran.status !== 0 ? null : { pid: ran.pid, text: ran.stdout }
  },
  /** Starts a program in a new group, without a shell or input. Its PID, or undefined when it cannot start. */
  start: (program, args, output, cwd) => {
    try {
      const child = spawn(program, args, { cwd, detached: true, shell: false, stdio: ['ignore', output, output] })
      child.on('error', () => {}) // it has no PID then, and this error holds the arguments: it is never shown
      child.unref()
      return child.pid
    } catch {
      return undefined
    }
  },
  /** The only way this script signals anything. One process, by its PID: 0, 1 and below would reach others. */
  signal: (pid, name) => {
    if (!Number.isSafeInteger(pid) || pid < 2 || pid >= 2 ** 31) throw new Error('not a PID that may be signalled')
    if (name !== 'SIGTERM' && name !== 'SIGKILL') throw new Error('not a signal that may be sent')
    process.kill(pid, name)
  },
  /** Runs one of the repo's database hooks as the kit runs every commands.*: { code, signal, error }. */
  hook: (command, cwd) => {
    const ran = spawnSync('/bin/bash', ['-c', command], { cwd, env: gitEnv({}), stdio: ['ignore', 2, 2], timeout: HOOK_TIMEOUT_MS })
    return { code: ran.status, signal: ran.signal, error: ran.error?.code ?? null }
  },
  /** docker with a list of arguments: { status, text }, or { why } when it is missing, late or cannot start. */
  docker: (args) => {
    const options = { env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'ignore'], timeout: TOOL_TIMEOUT_MS }
    const ran = spawnSync('docker', args, { ...options, maxBuffer: MAX_TOOL_BYTES, encoding: 'utf8' })
    if (ran.error?.code === 'ENOENT') return { why: 'missing' }
    if (ran.error?.code === 'ETIMEDOUT') return { why: `no answer in ${TOOL_TIMEOUT_MS / 1000} s` }
    return ran.error || ran.status === null ? { why: 'it could not be started' } : { status: ran.status, text: ran.stdout }
  },
  /** Resolves once no quiet run of `name` is live: broker-names.mjs's waitQuiet; without that file, at once. */
  waitQuiet: async (name) => {
    const file = new URL('./broker-names.mjs', import.meta.url).href
    const names = await import(file).catch((error) => {
      const missing = error?.url ?? /^Cannot find module '([^']+)'/.exec(String(error?.message))?.[1] // node, or a loader's
      if (error?.code === 'ERR_MODULE_NOT_FOUND' && [file, fileURLToPath(file)].includes(missing)) return null // not what it imports
      throw error
    })
    // this module itself as the ledger: broker-names.mjs importing it while it runs as main would never settle
    if (typeof names?.waitQuiet === 'function') await names.waitQuiet(name, { ledger: { SYSTEM, openState, identity } })
  },
  /** The lease this process runs in (SAEN_LEASE), or undefined. */
  lease: () => process.env.SAEN_LEASE,
  now: () => performance.now(),
  sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
})

// ── process facts ────────────────────────────────────────────────────────────

const GONE = Object.freeze({ is: 'gone' })
const unread = (why) => ({ is: 'cannot read', why })
const isPid = (value) => Number.isSafeInteger(value) && value > 0
const hasEnded = (error) => error.code === 'ENOENT' || error.code === 'ESRCH'
/** The same process: a PID can be used again, but not with the same boot and start time. */
const isSame = (a, b) => a.pid === b.pid && a.bootId === b.bootId && a.start === b.start

const MAC_COLUMNS = ['pid', 'ppid', 'pgid', 'uid', 'ruid', 'stat', 'lstart']
// No name is among these columns: a name can hold anything, even a line that looks like another process.
const MAC_PS = ['-A', '-ww', ...MAC_COLUMNS.flatMap((column) => ['-o', `${column}=`])]
const MAC_ROW = /^ *(\d+) +(\d+) +(\d+) +(-?\d+) +(-?\d+) +(\S+) *(.*?) *$/
const MAC_TIME = /^[A-Z][a-z]{2} [A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \d{4}$/

/** This boot's id, or null. */
function readBootId(system) {
  try {
    const text =
      system.platform === 'linux'
        ? system.readFile('/proc/sys/kernel/random/boot_id').toString('latin1')
        : system.tool('/usr/sbin/sysctl', ['-n', 'kern.bootsessionuuid']).text
    return /^[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}\n$/.test(text) ? text.trim() : null
  } catch {
    return null
  }
}

/**
 * Linux: one process as its stat file has it: { pid, parent, group, start, name, ended }. `ended` is true for a
 * zombie, and null when its first thread has ended but others run: then its files cannot be listed.
 * GONE when there is no such process, and null when it cannot be read.
 */
function linuxStat(pid, system) {
  let text
  try {
    text = system.readFile(`/proc/${pid}/stat`).toString('latin1')
  } catch (error) {
    return hasEnded(error) ? GONE : null
  }
  // The name can hold anything, even a `)`; only numbers follow the last one. They are, after the state: the
  // parent, the group, 14 more, the number of threads, one more and the start time.
  const match = /^(\d+) \(([^]*)\) ([A-Za-z]) (\d+) (-?\d+) (?:-?\d+ ){14}(\d+) -?\d+ (\d+) [-\d \n]*$/.exec(text)
  if (match === null || match[1] !== String(pid)) return null
  const [, , name, state, parent, group, threads, start] = match
  const zombie = /[ZXx]/.test(state)
  // the kernel gives no threads for a process that it is removing
  const ended = threads === '0' || (zombie && threads === '1') || (zombie ? null : false)
  return { pid, parent: Number(parent), group: Number(group), start, ended, name: Buffer.from(name, 'latin1').toString('utf8') }
}

/** Linux: the user of a process, or -1 when its real and effective users differ. */
function linuxUser(pid, system) {
  try {
    const match = /^Uid:\t(\d+)\t(\d+)\t/m.exec(system.readFile(`/proc/${pid}/status`).toString('latin1'))
    if (match === null) return null
    return match[1] === match[2] ? Number(match[1]) : -1
  } catch (error) {
    return hasEnded(error) ? GONE : null
  }
}

/** True when /proc shows every process, of the same set that this one's PID belongs to. */
function procIsWhole(system) {
  try {
    return system.readLink('/proc/self') === String(system.pid) && system.readFile('/proc/1/stat').length > 0
  } catch {
    return false
  }
}

/** macOS: every process by its PID, or null when anything in the output is not as expected. */
function macProcesses(system) {
  const ran = system.tool('/bin/ps', MAC_PS)
  if (ran === null) return null
  const all = new Map()
  for (const line of ran.text.split('\n').slice(0, -1)) {
    const match = MAC_ROW.exec(line)
    if (match === null) return null
    const [pid, parent, group, effective, real] = match.slice(1, 6).map(Number)
    const ended = match[6].startsWith('Z') // a zombie may have no start time
    if (all.has(pid) || (!ended && !MAC_TIME.test(match[7]))) return null
    all.set(pid, { pid, parent, group, start: match[7] || '-', ended, uid: effective === real ? real : -1 })
  }
  if (!all.has(1) || !all.has(system.pid)) return null
  // ps is a child of this script, so it is in the caller's group, and it has ended by now
  if (all.get(ran.pid)?.parent === system.pid) all.delete(ran.pid)
  return all
}

/** One process: what linuxStat or macProcesses gives with its user, GONE, or null when it cannot be read. */
function readProcess(pid, system) {
  if (system.platform === 'darwin') {
    const all = macProcesses(system)
    return all === null ? null : (all.get(pid) ?? GONE)
  }
  if (system.platform !== 'linux' || !procIsWhole(system)) return null
  const found = linuxStat(pid, system)
  if (found === null || found === GONE) return found
  const uid = linuxUser(pid, system)
  return uid === null || uid === GONE ? uid : { ...found, uid }
}

/** What identity gives. With `ended`, a zombie has an identity too. */
function identify(pid, system, ended = false) {
  const bootId = readBootId(system)
  if (!isPid(pid) || bootId === null) return unread(isPid(pid) ? 'the boot id' : 'not a PID')
  const found = readProcess(pid, system)
  if (found === null || found.ended === null) return unread(`process ${pid}`)
  if (found === GONE || (found.ended && !ended)) return GONE
  return { is: 'running', pid, bootId, start: found.start, group: found.group, uid: found.uid }
}

/** A process's identity. See the top of this file. */
export function identity(pid, system = SYSTEM) {
  return identify(pid, system)
}

/** The identity of a child just started that the caller has not yet seen end. See the top of this file. */
export function startedIdentity(pid, system = SYSTEM) {
  return identify(pid, system, true)
}

/** The members of a group as they are now, as readProcess gives them, or null when any process cannot be read. */
function listGroup(group, system) {
  if (system.platform === 'darwin') {
    const all = macProcesses(system)
    return all === null ? null : [...all.values()].filter((found) => found.group === group && !found.ended)
  }
  if (system.platform !== 'linux' || !procIsWhole(system)) return null
  let names
  try {
    names = system.readDir('/proc')
  } catch {
    return null
  }
  const members = []
  for (const pid of names.filter((name) => /^[1-9]\d*$/.test(name)).map(Number)) {
    const found = linuxStat(pid, system)
    if (found === null) return null // it may be a member
    if (found.group !== group || found.ended) continue
    const uid = found.ended === null ? null : linuxUser(pid, system)
    if (uid === null) return null
    if (uid !== GONE) members.push({ ...found, uid })
  }
  return members
}

/** A group's members. See the top of this file. */
export function groupMembers(group, system = SYSTEM) {
  const bootId = readBootId(system)
  if (!isPid(group) || bootId === null) return unread(isPid(group) ? 'the boot id' : 'not a group')
  let found = listGroup(group, system)
  // one listing can miss a child whose parent ends during it, so "none" must be seen twice
  if (found?.length === 0) found = listGroup(group, system)
  if (found === null) return unread(`the members of group ${group}`)
  return { is: 'read', members: found.map(({ pid, start, uid }) => ({ pid, bootId, start, group, uid })) }
}

/** Whether a group has no members but the caller. See the top of this file. */
export function groupEmpty(group, system = SYSTEM) {
  const listed = groupMembers(group, system)
  if (listed.is !== 'read') return 'cannot read'
  return listed.members.some((member) => member.pid !== system.pid) ? 'no' : 'yes'
}

/** Linux: the ports a process listens on, or null. A UDP socket without a peer counts: it takes anyone's data. */
function linuxPorts(pid, system) {
  const open = new Set()
  const ports = new Set()
  try {
    for (const fd of system.readDir(`/proc/${pid}/fd`)) {
      try {
        open.add(/^socket:\[(\d+)\]$/.exec(system.readLink(`/proc/${pid}/fd/${fd}`))?.[1])
      } catch (error) {
        if (!hasEnded(error)) return null // a file that was closed just now is fine
      }
    }
    for (const [file, state] of [['tcp', '0A'], ['tcp6', '0A'], ['udp', '07'], ['udp6', '07']]) {
      let text
      try {
        text = system.readFile(`/proc/${pid}/net/${file}`).toString('latin1')
      } catch (error) {
        if (file.endsWith('6') && hasEnded(error)) continue // a system without IPv6
        return null
      }
      const [head, ...rows] = text.split('\n').filter((line) => line !== '')
      if (!/^ +sl +local_address /.test(head ?? '')) return null
      for (const row of rows) {
        const match = /^ *\d+: [0-9A-F]+:([0-9A-F]{4}) [0-9A-F]+:[0-9A-F]{4} ([0-9A-F]{2}) (?:\S+ +){5}(\d+) /.exec(row)
        if (match === null) return null
        if (match[2] === state && open.has(match[3])) ports.add(parseInt(match[1], 16))
      }
    }
  } catch {
    return null
  }
  return [...ports]
}

/** macOS: the same. A bound socket without a peer counts, so it need not be known whether TCP listens on it. */
function macPorts(pid, system) {
  // It lists every open file, not only the sockets: then a process without sockets still has some output,
  // and output that says nothing cannot be read as "no ports".
  const ran = system.tool('/usr/sbin/lsof', ['-nP', '-w', '-p', String(pid), '-F', 'pftPn'])
  const [first, ...lines] = ran === null ? [] : ran.text.split('\n').slice(0, -1)
  if (first !== `p${pid}` || !lines.includes('fcwd')) return null
  const files = []
  for (const line of lines) {
    if (/^f(?!NOFD$|err$)./.test(line)) files.push({})
    else if (/^[tPn]/.test(line) && files.length > 0) files[files.length - 1][line[0]] = line.slice(1)
    else return null
  }
  const ports = new Set()
  for (const { t: type, P: protocol, n: name = '' } of files) {
    if (type !== 'IPv4' && type !== 'IPv6') continue
    if (protocol !== undefined && protocol !== 'TCP' && protocol !== 'UDP') continue
    if (protocol !== undefined && (name.includes('->') || name === '*:*')) continue // it has a peer, or no port
    const port = /:(\d{1,5})$/.exec(name)?.[1]
    if (protocol === undefined || port === undefined) return null
    ports.add(Number(port))
  }
  return [...ports]
}

/** The ports a process listens on. See the top of this file. */
export function listeners(pid, system = SYSTEM) {
  const before = identity(pid, system)
  if (before.is !== 'running') return before
  const ports = system.platform === 'darwin' ? macPorts(pid, system) : linuxPorts(pid, system)
  const after = identity(pid, system)
  if (after.is === 'gone' || (after.is === 'running' && !isSame(after, before))) return GONE
  return ports === null || after.is !== 'running' ? unread(`the ports of process ${pid}`) : { is: 'read', ports }
}

// ── the stop rule ────────────────────────────────────────────────────────────

const holds = (list, one) => list.some((other) => isSame(other, one))
const isText = (value) => typeof value === 'string' && value !== ''
const isLeader = (value) =>
  isPid(value?.pid) && value.pid > 1 && value.group === value.pid && isText(value.bootId) && isText(value.start)
const isPort = (value) => isPid(value) && value <= 65535

/** The PIDs of the caller's parents, up to the first process, or null when one cannot be read. */
function readParents(system) {
  const parents = []
  for (let pid = system.pid; pid !== 0; ) {
    const found = readProcess(pid, system)
    if (found === null || found === GONE || parents.includes(found.parent)) return null
    pid = found.parent
    parents.push(pid)
  }
  return parents
}

/** A process's name, only to be printed (escaped): '' when it cannot be read. */
function nameOf(pid, system) {
  if (system.platform !== 'darwin') return linuxStat(pid, system)?.name ?? ''
  const ran = system.tool('/bin/ps', ['-p', String(pid), '-o', 'ucomm='])
  return Buffer.from(ran?.text ?? '', 'latin1').toString('utf8').trim()
}

/**
 * The stop rule: the only place that decides who is signalled. It never throws, and it gives what stopMembers
 * gives. With `ownGroup`, the group may hold the caller, which is left alone; otherwise such a group is refused.
 *
 * Each round lists the group, checks it, and only then signals. Each member gets one SIGTERM, right after its
 * identity and group are read again. `known` holds every identity of the group so far, from its leader on. A
 * listing without any of them means the number may be another group's: it is `lost`, and nothing more is sent,
 * ever. After 10 seconds, with `force`, there are 5 more. The first listing in them that passes every check is the
 * last one that is acted on: a new member gets its SIGTERM, and then each member that was sent SIGTERM at least
 * 10 seconds before gets one SIGKILL.
 */
async function stopGroup(leader, { standingServices, force, ownGroup }, system) {
  const refuse = (why) => ({ is: 'refused', why, left: null })
  if (!isLeader(leader)) return refuse('this is not a group leader that can be stopped')
  if (!Array.isArray(standingServices) || !standingServices.every((service) => isPort(service?.port))) {
    return refuse('the list of standing services is missing or bad')
  }
  // PROD (118.12): prod-guard.mjs's protected ports and processes join the standing ones. It is loaded by name, so a copy
  // of this file without it beside it (an older layout) still loads and stops as 1.9.6 did. Only that file not being
  // there is "no prod guard": one that is there and fails to load refuses, as an unreadable machine file does
  const guard = new URL('./prod-guard.mjs', import.meta.url)
  let there = true // a folder that cannot be looked at: the import below says
  try { there = lstatSync(fileURLToPath(guard), { throwIfNoEntry: false }) !== undefined } catch {}
  const loaded = there ? await import(guard.href).then((module) => ({ module }), (error) => ({ error })) : {}
  if (loaded.error) return refuse(`prod-guard.mjs is there and cannot be loaded (${safeText(loaded.error?.message ?? loaded.error).slice(0, 120)}), so what is protected is not known`)
  const PROD = loaded.module ?? null
  const machine = PROD?.machineOf(system) ?? { protected: { ports: [] } }
  if (PROD?.unsure(machine)) return refuse(machine.reason)
  const bootId = readBootId(system)
  if (bootId === null) return { ...unread('the boot id'), left: null }
  if (bootId !== leader.bootId) return { is: 'already gone', left: [] }
  const now = identity(leader.pid, system)
  if (now.is !== 'running' && now.is !== 'gone') return { ...now, left: null }
  if (now.is === 'running') {
    if (now.start !== leader.start) return { is: 'pid reused', left: [] }
    if (now.group !== leader.group) return refuse('it is in another group now')
    if (now.uid !== system.uid) return refuse('it belongs to another user')
  }
  const parents = readParents(system)
  if (parents === null) return { ...unread('the parents of this script'), left: null }

  const standing = [...standingServices.map(({ port }) => port), ...machine.protected.ports]
  const known = [leader]
  let lost = now.is === 'gone'

  /** Lists the members and checks them: { is: 'clear', members }, or why nothing may be signalled. */
  const survey = () => {
    const checked = []
    let members = null
    for (let i = 0; i < MAX_LISTINGS; i += 1) {
      const listed = groupMembers(leader.group, system)
      if (listed.is !== 'read') return listed
      members = listed.members
      lost ||= !members.some((member) => holds(known, member))
      if (!lost) known.push(...members.filter((member) => !holds(known, member)))
      if (members.some(({ pid }) => parents.includes(pid) || (!ownGroup && pid === system.pid))) {
        return { is: 'refused', why: 'the group holds this script or one of its parents', members }
      }
      if (PROD !== null && members.some(({ pid }) => PROD.protectedPid(pid, machine, system))) {
        return { is: 'refused', why: 'the group holds a protected process (the machine file)', members }
      }
      const unchecked = standing.length === 0 ? [] : members.filter((member) => !holds(checked, member))
      if (unchecked.length === 0) return { is: 'clear', members }
      const answers = unchecked.map(({ pid }) => listeners(pid, system))
      if (answers.some(({ is, ports }) => is === 'read' && ports.some((port) => standing.includes(port)))) {
        return { is: 'standing service', members }
      }
      const failed = answers.find(({ is }) => is !== 'read' && is !== 'gone')
      if (failed) return { is: 'cannot check ports', why: failed.why, members }
      checked.push(...unchecked)
    }
    return { is: 'cannot check ports', why: 'its members keep changing', members }
  }

  // Each member that SIGTERM was tried on, and when it was sent: never, when the call threw. Such a member is named
  // and not tried again: in each try, its PID can become another process's between the check and the signal.
  const tried = []
  let signalled = false
  const send = (member, name) => {
    if (member.pid === system.pid) return
    const again = identity(member.pid, system)
    if (again.is !== 'running' || !isSame(again, member) || again.group !== leader.group || again.uid !== system.uid) return
    const one = { ...member, sentAt: Infinity }
    if (name === 'SIGTERM') tried.push(one)
    signalled = true
    try {
      system.signal(member.pid, name)
      one.sentAt = system.now()
    } catch {
      // it has ended, or it may not be signalled: the next listing shows which
    }
  }
  const ignoredIt = (member) => tried.some((one) => isSame(one, member) && system.now() - one.sentAt >= STOP_WAIT_MS)

  let end = null // of the wait
  let last = false // it is the second wait, for SIGKILL
  let done = false // nothing more is signalled
  for (;;) {
    const { is, why, members } = survey()
    const others = members?.filter(({ pid }) => pid !== system.pid)
    const answer = (word) => ({
      is: word,
      ...(why && { why }),
      left: others?.map((member) => ({ ...member, name: nameOf(member.pid, system) })) ?? null,
    })
    if (is === 'refused' || is === 'standing service' || (is !== 'clear' && !signalled)) return answer(is)
    if (is === 'clear' && others.length === 0) return answer(signalled ? 'stopped' : 'already gone')
    if (is === 'clear' && lost && !signalled) return answer('leader gone')
    if (end !== null && system.now() >= end) {
      if (force !== true || last) return answer(is === 'clear' ? 'still running' : is)
      last = true
      end = system.now() + KILL_WAIT_MS
    }
    if (is === 'clear' && !lost && !done) {
      const kill = last ? others.filter(ignoredIt) : []
      for (const member of others) if (!holds(tried, member)) send(member, 'SIGTERM')
      for (const member of kill) send(member, 'SIGKILL')
      done = last
    }
    end ??= system.now() + STOP_WAIT_MS
    await system.sleep(POLL_MS)
  }
}

/** The stop rule, for the other kit scripts. See the top of this file. */
export async function stopMembers(leader, options, system = SYSTEM) {
  const { standingServices, force } = options ?? {}
  return stopGroup(leader, { standingServices, force, ownGroup: true }, system)
}

// ── the state folder ─────────────────────────────────────────────────────────

function stateFolder(system) {
  const given = system.stateDir()
  if (given === undefined) return { path: join(system.home(), '.saen-kit'), overridden: false }
  if (!isAbsolute(given)) throw new Error('SAEN_STATE_DIR must be a full path')
  return { path: resolve(given), overridden: true } // resolve takes a last / away, which would follow a link
}

/** Throws unless what `stat` describes is this user's alone. `loose` holds the mode bits it must not have. */
function checkOwn(path, stat, uid, loose) {
  if (stat.uid !== uid) throw new Error(`${path} belongs to another user`)
  if ((stat.mode & loose) !== 0) throw new Error(`${path} has a looser mode than ${(0o777 & ~loose).toString(8)}`)
}

/**
 * Throws when the umask takes away this user's own access: a new folder or file could not be 0700 or 0600. It is
 * never set here, because what `run` starts, and a script that imports this file, would get it too. Asking for it
 * leaves it as it was, but node's manual warns that node writes it twice to read it: for a moment it is 0. Nothing
 * here makes a file or starts a program then. But a script that imports this file must not do so in another thread
 * at that time, in its own code or with node's async file functions. Node has no safer way on every system.
 */
function checkUmask() {
  const mask = process.umask()
  if ((mask & 0o700) === 0) return
  const shown = mask.toString(8).padStart(4, '0')
  throw new Error(`the umask is ${shown}, which takes away this user's own access, so no folder or file can be made safely`)
}

/** Checks one folder, without following a link. Returns false when it is missing and `create` is not set. */
function checkFolder(path, uid, create) {
  let stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat === undefined) {
    if (!create) return false
    try {
      mkdirSync(path, { mode: 0o700 })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error // another run made it just now: it is checked like any other
    }
    stat = lstatSync(path)
  }
  if (!stat.isDirectory()) throw new Error(`${path} is not a folder`)
  checkOwn(path, stat, uid, 0o077)
  return true
}

/** The full path of `name`, after a check of each folder on the way; null when one is missing and `create` is not set. */
function pathOf(state, name, create) {
  if (create) checkUmask() // before any folder is made, and so before saveOnce's draft
  const parts = name.split('/')
  if (!parts.every((part) => NAME_PART.test(part))) throw new Error(`${name} is not a name in the state folder`)
  let folder = state.path
  for (const part of parts) {
    if (!checkFolder(folder, state.uid, create)) return null
    folder = join(folder, part)
  }
  return folder
}

/** Opens a file of the state folder without following a link, and checks it. null when it is missing. */
function openOwn(path, flags, uid, maxBytes = MAX_FILE_BYTES) {
  if ((flags & constants.O_CREAT) !== 0) checkUmask() // even when the file is there: it could be gone by the open
  let fd
  try {
    // O_NONBLOCK: a pipe that took the file's place must not make this wait
    fd = openSync(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    if (error.code === 'ELOOP') throw new Error(`${path} is a symbolic link`)
    throw error
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) throw new Error(`${path} is not a regular file`)
    checkOwn(path, stat, uid, 0o177)
    if (stat.nlink !== 1) throw Object.assign(new Error(`${path} has more than one name`), { code: 'NAMES' })
    if (stat.size > maxBytes) throw new Error(`${path} is larger than ${maxBytes} bytes`)
    return fd
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

function readOwn(state, name) {
  const path = pathOf(state, name, false)
  if (path === null) return null
  for (let tries = 1; ; tries += 1) {
    let fd = null
    try {
      fd = openOwn(path, constants.O_RDONLY, state.uid)
      return fd === null ? null : readFileSync(fd)
    } catch (error) {
      // while saveOnce saves it, a new file has two names for a moment
      if (error.code !== 'NAMES' || tries === 50) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    } finally {
      if (fd !== null) closeSync(fd)
    }
  }
}

/** The state folder, checked. A folder that is missing is fine: the first save makes it. */
export function openState(system = SYSTEM) {
  const { path, overridden } = stateFolder(system)
  checkFolder(path, system.uid, false)
  const state = { path, overridden, uid: system.uid, read: (name) => readOwn(state, name) }
  return state
}

/** Opens a file to add to it, and makes it when it is missing. */
const openToAppend = (state, name) =>
  openOwn(pathOf(state, name, true), constants.O_RDWR | constants.O_APPEND | constants.O_CREAT, state.uid)

/** Adds one line. It is one write to a file opened to append, so lines that are added at once stay whole. */
export function appendLine(state, name, value) {
  const text = `${JSON.stringify(value)}\n`
  if (Buffer.byteLength(text) > MAX_LINE_BYTES) throw new Error(`the line is too long for ${name}`) // readLedger skips it
  const fd = openToAppend(state, name)
  try {
    const { size } = fstatSync(fd)
    const last = Buffer.alloc(1)
    if (size > 0) readSync(fd, last, 0, 1, size - 1)
    const cut = size > 0 && last.toString() !== '\n' // an earlier write was cut off: start on a new line
    const line = Buffer.from(`${cut ? '\n' : ''}${text}`)
    if (writeSync(fd, line) !== line.length) throw new Error(`the line was not added whole to ${name}`)
  } finally {
    closeSync(fd)
  }
}

/** Saves a whole new file: true, or false when something has its name already. A link never replaces anything. */
export function saveOnce(state, name, text) {
  const path = pathOf(state, name, true)
  const draft = join(dirname(path), `.${randomUUID()}`)
  try {
    writeFileSync(draft, text, { flag: 'wx', mode: 0o600 })
    linkSync(draft, path)
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  } finally {
    if (lstatSync(draft, { throwIfNoEntry: false })) unlinkSync(draft)
  }
}

// ── the ledger ───────────────────────────────────────────────────────────────

/** The repo's path, as entries hold it. See the top of this file. */
export function repoPath(cwd) {
  const { ok, error, top, gitDir } = openRepo(cwd)
  if (!ok) return unread(`the repo's path: ${error}`)
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    const question = ['rev-parse', '--path-format=absolute', '--git-common-dir']
    const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, ...question], {
      cwd: top,
      env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_TIMEOUT_MS,
    })
    const found = ran.status === 0 ? utf8.decode(ran.stdout).replace(/\n$/, '') : ''
    // an older git does not know --path-format, and prints it back
    if (isAbsolute(found)) {
      const path = utf8.decode(realpathSync.native(found, 'buffer'))
      // it is the git folder itself, or, for a linked worktree, the one that holds it as worktrees/<name>
      if (path === gitDir || join(path, 'worktrees') === dirname(gitDir)) return { is: 'read', path }
    }
  } catch {
    // it cannot be read
  }
  return unread("the repo's path")
}

/**
 * Whether a value has the shape of a line that `run` or `register` adds. Whether its process may be stopped is for
 * stopGroup. A `run` entry has `stack: null`; a `register` entry has a stack id, at least one port, no
 * two the same, and null for each process field, so no process is ever read or signalled for it.
 */
const isEntry = (value) =>
  [value?.id, value?.story, value?.kind].every((text) => typeof text === 'string' && ID.test(text)) &&
  [value.repo, value.bootId, value.at].every((text) => typeof text === 'string') &&
  Array.isArray(value.ports) &&
  value.ports.every(isPort) &&
  (value.stack === null
    ? [value.start, value.program].every((text) => typeof text === 'string') &&
      [value.pid, value.group].every((number) => typeof number === 'number')
    : isStack(value))
const isStack = (value) =>
  typeof value.stack === 'string' &&
  ID.test(value.stack) &&
  value.ports.length > 0 &&
  new Set(value.ports).size === value.ports.length &&
  [value.pid, value.group, value.start, value.program].every((field) => field === null)
/** A line that `finish` adds before it decides about a stack entry: the entry's id and the identity of that finish. */
const isFinishing = (value) => isText(value?.finishing) && isPid(value.pid) && isText(value.bootId) && isText(value.start)

/**
 * The open entries, oldest first, the number of bad lines, and the `finishing` lines, each with its
 * place in the ledger. A well-formed `finishing` line is not bad.
 */
function readLedger(state) {
  const ids = new Set()
  const open = new Map()
  const finishing = []
  let bad = 0
  let at = 0
  for (const line of (state.read(LEDGER) ?? '').toString().split('\n')) {
    if (line === '') continue
    at += 1
    let value = null
    try {
      if (line.length <= MAX_LINE_BYTES) value = JSON.parse(line)
    } catch {
      // it is counted as bad
    }
    if (ids.has(value?.closed)) open.delete(value.closed)
    else if (isEntry(value) && !ids.has(value.id)) {
      ids.add(value.id)
      open.set(value.id, value)
    } else if (isFinishing(value)) finishing.push({ ...value, at })
    else bad += 1
  }
  return { entries: [...open.values()], bad, finishing }
}

// ── the commands ─────────────────────────────────────────────────────────────

/** The options and the program in `args`, or null when anything is missing, unknown or badly shaped. */
function parse([command, ...args]) {
  if (['register', 'report', 'db-up'].includes(command)) return parseMore(command, args)
  const run = command === 'run'
  if (!run && command !== 'finish') return null
  const end = args.indexOf('--')
  if (run !== (end !== -1)) return null // run must have a program, and finish must not
  const program = run ? args.slice(end + 1) : []
  if (run && !program[0]) return null

  const good = {
    '--story': (value) => ID.test(value),
    ...(run && {
      '--kind': (value) => ID.test(value),
      '--port': (value) => /^[1-9][0-9]{0,4}$/.test(value) && Number(value) <= 65535,
      '--log': (value) => value !== '',
    }),
  }
  const given = run ? args.slice(0, end) : args
  const options = { '--port': [] }
  for (let i = 0; i < given.length; i += 2) {
    const [name, value] = given.slice(i, i + 2)
    if (!Object.hasOwn(good, name) || value === undefined || !good[name](value)) return null
    if (name === '--port') options[name].push(Number(value))
    else if (Object.hasOwn(options, name)) return null
    else options[name] = value
  }
  if (!options['--story'] || (run && !options['--kind'])) return null
  return { run, story: options['--story'], kind: options['--kind'], ports: options['--port'], log: options['--log'], program }
}

/** register, report and db-up: their options, or null. Each is given once, but --port, which can't repeat a port. */
function parseMore(command, args) {
  const port = /^[1-9][0-9]{0,4}$/
  const good = {
    register: { '--story': ID, '--kind': ID, '--stack': ID, '--port': port },
    report: { '--older-than-hours': /^(?:0|[1-9][0-9]{0,5})$/, '--all': null },
    'db-up': { '--story': ID, '--port': port },
  }[command]
  const options = { '--port': [] }
  for (let i = 0; i < args.length; i += 1) {
    const name = args[i]
    if (!Object.hasOwn(good, name) || (name !== '--port' && Object.hasOwn(options, name))) return null
    if (good[name] === null) {
      options[name] = true
      continue
    }
    const value = args[(i += 1)]
    if (value === undefined || !good[name].test(value)) return null
    if (name !== '--port') options[name] = value
    else if (Number(value) > 65535 || options[name].includes(Number(value))) return null
    else options[name].push(Number(value))
  }
  if (command === 'report') {
    return { command, hours: Number(options['--older-than-hours'] ?? 24), all: options['--all'] === true }
  }
  if (command === 'db-up') {
    const ok = options['--story'] && options['--port'].length <= 1
    return ok ? { command, story: options['--story'], port: options['--port'][0] ?? null } : null
  }
  if (!options['--story'] || !options['--kind'] || !options['--stack'] || options['--port'].length === 0) return null
  const ports = options['--port'].sort((a, b) => a - b)
  return { command, story: options['--story'], kind: options['--kind'], stack: options['--stack'], ports }
}

/** What stopGroup gave, as it is printed. */
function outcome({ is, why, left }) {
  const word = is === 'stopped' || is === 'already gone' ? is : `skipped: ${is}`
  const names = (left ?? []).map(({ pid, name }) => `${pid} ${name}`.trim()).join(', ')
  return `${word}${why ? ` (${why})` : ''}${names ? `; still there: ${names}` : ''}`
}

/**
 * Throws when the log is the ledger, by any name, or a file in the state folder: the program's output would be added
 * there, and a line of it could add an entry for another process, or close one. The log is found through any link,
 * and so are the folders. What cannot be read here is passed over: it needs the same access as opening the file, so
 * then the log or the ledger cannot be opened either, and openOwn refuses it with its own message.
 */
function refuseLog(path, state) {
  const read = (act) => {
    try {
      return act()
    } catch {
      return null
    }
  }
  const log = read(() => statSync(path, { bigint: true }))
  const ledger = read(() => lstatSync(join(state.path, LEDGER), { bigint: true }))
  const folder = read(() => realpathSync.native(dirname(path)))
  const home = read(() => realpathSync.native(state.path))
  const same = log !== null && ledger !== null && log.dev === ledger.dev && log.ino === ledger.ino
  const inside = folder !== null && home !== null && (folder === home || folder.startsWith(join(home, '/')))
  if (same || inside) throw new Error('the log is the ledger or a file in the state folder, so nothing was started')
}

/** Starts the program and records it. Everything that can be checked is checked before the start. */
async function run({ story, kind, ports, log, program: [program, ...args] }, { state, repo, standingServices, out, err, system }) {
  // a standing port is held by its own stack, maybe through a process outside the group, so the group
  // would be stopped while the stack is not; and a stack is registered, never run
  const standing = standingServices.find((service) => ports.includes(service.port))
  if (standing) {
    err(`port ${standing.port} is the standing service ${standing.name}: start a stack with register, so nothing was started`)
    return 3
  }
  // first, as a link to the ledger gives it a second name, and opening the ledger would refuse it for that alone
  if (log !== undefined) refuseLog(resolve(system.cwd(), log), state)
  closeSync(openToAppend(state, LEDGER))
  if (identity(system.pid, system).is !== 'running') {
    throw new Error(`cannot read process ${system.pid}, so nothing was started`)
  }
  let output = 'ignore'
  if (log !== undefined) {
    const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT
    const path = resolve(system.cwd(), log)
    refuseLog(path, state) // again: the state folder and the ledger may have been made just now
    output = openOwn(path, flags, system.uid, Infinity)
    if (output === null) throw new Error('the folder of the log is missing')
  }
  let pid
  let child
  try {
    pid = system.start(program, args, output, system.cwd())
    // At once, before node can take note that it has ended: until then even a short-lived program has an identity.
    if (pid !== undefined) child = identify(pid, system, true)
  } finally {
    if (output !== 'ignore') closeSync(output)
  }
  if (pid === undefined) throw new Error('the program could not be started')
  if (child.is !== 'running' || child.group !== pid) {
    throw new Error(`process ${pid} was started, but it could not be identified: it is not recorded, and was left as it is`)
  }

  const { group, bootId, start } = child
  const entry = { id: randomUUID(), repo, story, kind, pid, group, bootId, start, program: basename(program), ports, stack: null }
  try {
    appendLine(state, LEDGER, { ...entry, at: new Date().toISOString() })
  } catch (error) {
    err(error.message)
    err(`process ${pid} could not be recorded: ${outcome(await stopGroup(child, { standingServices }, system))}`)
    return 1
  }
  out(String(pid))
  return 0
}

/** Stops what this story recorded in this repo, one entry after the other. */
async function finish({ story }, { state, repo, standingServices, commands, out, err, system }) {
  const { entries, bad } = readLedger(state)
  let running = 0
  let stacks = 0 // registered stacks left running: not done, but no error
  let failed = false
  for (const entry of entries.filter((one) => one.repo === repo && one.story === story)) {
    if (entry.stack !== null) {
      // a stack is never stopped here, only reported
      const { text, counts, close } = finishStack(entry, { state, standingServices, err, system })
      out(`${entry.kind} stack ${entry.stack} ${entry.ports.join(',')}: ${text}`)
      if (close) {
        try {
          appendLine(state, LEDGER, { closed: entry.id })
        } catch (error) {
          err(`the entry could not be closed: ${error.message}`)
          failed = true
        }
      }
      if (counts) [running, stacks] = [running + 1, stacks + 1]
      continue
    }
    const result = await stopGroup(entry, { standingServices }, system)
    out(`${entry.kind} ${entry.program} ${entry.pid}: ${outcome(result)}`)
    if (['stopped', 'already gone', 'pid reused'].includes(result.is)) {
      try {
        appendLine(state, LEDGER, { closed: entry.id })
      } catch (error) {
        err(`the entry could not be closed: ${error.message}`)
        failed = true
      }
    } else if (result.is !== 'standing service') {
      failed = true
      if (isLeader(entry)) running += 1 // otherwise it does not name a group that can be up
    }
  }
  // the databases, then the containers: a down hook may remove its own containers. Each waits for docker to be quiet
  const quiet = quietDocker({ state, err, system })
  const databases = openDatabases(state, repo, story)
  if (databases.length > 0) await quiet()
  for (const db of databases) {
    if (!dropDatabase(db, story, { state, commands, out, err, system })) [failed, running] = [true, running + 1]
  }
  const containers = await removeContainers(story, quiet, system)
  containers.lines.forEach((line) => out(line))
  if (containers.failed) [failed, running] = [true, running + containers.left]
  if (bad > 0) out(`bad lines skipped: ${bad}`)
  // the line of a good end only with exit 0; with no error, the stacks are named in the lines above
  let last = `${running} left running`
  if (failed) last = `not done: see the errors above; left running: ${running}`
  else if (stacks > 0) last = `not done: left running: ${running} (registered stacks, see above)`
  out(`${last}${state.overridden ? ' (state folder overridden)' : ''}`)
  return failed || stacks > 0 ? 1 : 0
}

// ── databases and containers ─────────────────────────────────────────────────

/** The top folder of the repo of the working folder. Throws when it cannot be read: no hook runs anywhere else. */
function topOf(system) {
  const { ok, error, top } = openRepo(system.cwd())
  if (!ok || !isText(top)) throw new Error(error || 'the repo cannot be read')
  return top
}

/** The hook with {story} and {port} filled in, or null when it holds {port} and there is no port. */
const fillHook = (text, story, port) =>
  text.includes('{port}') && port === null ? null : text.replaceAll('{story}', story).replaceAll('{port}', String(port))

/** null when the hook ended well, otherwise how it ended. */
function hookFailed({ code, signal, error }) {
  if (error === 'ETIMEDOUT') return `no end in ${HOOK_TIMEOUT_MS / 60_000} min`
  if (error !== null) return 'it could not be started'
  return code === 0 ? null : signal ? `stopped by ${signal}` : `exit ${code}`
}

/** The databases that db-up recorded for this repo and story and no finish dropped, oldest first: { id, port, ok }. */
function openDatabases(state, repo, story) {
  const open = new Map()
  for (const line of (state.read(DB_LEDGER) ?? '').toString().split('\n')) {
    let value
    try {
      value = JSON.parse(line)
    } catch {
      continue // an empty or cut-off line
    }
    if (isText(value?.id) && value.repo === repo && value.story === story && (value.port === null || isPort(value.port))) {
      open.set(value.id, { id: value.id, port: value.port, ok: false })
    } else if (open.has(value?.up)) open.get(value.up).ok = value.ok === true
    else if (open.has(value?.closed)) open.delete(value.closed)
  }
  return [...open.values()]
}

/** Runs commands.storyDbUp once for the story and records it, so that finish runs commands.storyDbDown. */
async function dbUp({ story, port }, { state, repo, commands, out, err, system }) {
  if (commands.storyDbUp === null) {
    err('commands.storyDbUp is not set, so nothing was done')
    return 3
  }
  const text = fillHook(commands.storyDbUp, story, port)
  if (text === null) {
    err('commands.storyDbUp holds {port}: give --port')
    return 2
  }
  const [last] = openDatabases(state, repo, story)
  if (last?.ok) out(`database for story ${story}: up already`)
  if (last) {
    if (!last.ok) err(`the last commands.storyDbUp for story ${story} did not end well, or still runs: run finish first`)
    return last.ok ? 0 : 1
  }
  const top = topOf(system)
  await quietDocker({ state, err, system })()
  const id = randomUUID()
  appendLine(state, DB_LEDGER, { id, repo, story, port, at: new Date().toISOString() }) // first: a crash still leaves it for finish
  const failed = hookFailed(system.hook(text, top))
  appendLine(state, DB_LEDGER, { up: id, ok: failed === null })
  if (failed) err(`commands.storyDbUp failed (${failed}); finish --story ${story} runs commands.storyDbDown`)
  else out(`database for story ${story}: up`)
  return failed ? 1 : 0
}

/** Runs commands.storyDbDown for one recorded database: true when it is dropped and closed. */
function dropDatabase({ id, port }, story, { state, commands, out, err, system }) {
  const text = commands.storyDbDown === null ? null : fillHook(commands.storyDbDown, story, port)
  let why = text === null ? `commands.storyDbDown ${commands.storyDbDown === null ? 'is not set' : 'holds {port}, and db-up had none'}` : null
  if (why === null) {
    const failed = hookFailed(system.hook(text, topOf(system)))
    if (failed) why = `commands.storyDbDown failed (${failed})`
  }
  if (why === null) {
    try {
      appendLine(state, DB_LEDGER, { closed: id })
    } catch (error) {
      err(`the database entry could not be closed: ${error.message}`)
      why = 'dropped, but not closed'
    }
  }
  out(`database for story ${story}: ${why === null ? 'dropped' : `skipped: ${why}`}`)
  return why === null
}

/** The repo's id in a container label, so every worktree of a repo has the same id: the shared git folder's name, or
 * its parent's (the main checkout) when it is named .git; the top folder's name when it cannot be read. Only A-Z a-z
 * 0-9 . _ - are kept. */
const repoId = (system, top = topOf(system), shared = repoPath(top)) => {
  const named = shared.is !== 'read' ? top : basename(shared.path) === '.git' ? dirname(shared.path) : shared.path
  return basename(named).replace(/[^A-Za-z0-9._-]/g, '-') || '-'
}

/**
 * The wait before a step that changes containers: a function that resolves once no quiet run of docker is live
 * (broker-names.mjs), saying `waiting for docker to be quiet` once when it waits. Called again, it does not wait
 * again. Inside a quiet run of docker (SAEN_LEASE names a lease whose `quiet` holds docker) it never waits: that
 * run's own steps would wait for it to end. A wait that fails is said, and the step goes on.
 */
function quietDocker({ state, err, system }) {
  let waited = null
  return () => (waited ??= (async () => {
    const lease = system.lease()
    if (LEASE_ID.test(String(lease))) {
      let own = null
      try {
        own = JSON.parse(state.read(`leases/${lease}.json`)?.toString() ?? 'null')
      } catch {} // no such lease, or not readable: it waits
      if (Array.isArray(own?.quiet) && own.quiet.includes('docker')) return
    }
    let done = false
    const waiting = Promise.resolve().then(() => system.waitQuiet('docker')).finally(() => { done = true })
    await Promise.race([waiting.catch(() => {}), system.sleep(QUIET_GRACE_MS)])
    if (!done) err('waiting for docker to be quiet')
    await waiting.catch((error) => err(`cannot tell whether docker is quiet (${error?.message ?? error}); going on`))
  })())
}

/** Removes the containers labelled with this repo and story: { lines, failed, left }. Without docker it does not fail. */
async function removeContainers(story, quiet, system) {
  const labels = [`saen.repo=${repoId(system)}`, `saen.story=${story}`]
  const filters = [labels[1], labels[0]].flatMap((label) => ['--filter', `label=${label}`])
  const listed = system.docker(['ps', '-a', '--no-trunc', ...filters, '--format', '{{.ID}} {{.Names}}'])
  const why = listed.why ?? (listed.status === 0 ? null : `docker ps ended with exit ${listed.status}`)
  if (why !== null) return { lines: [`containers: docker not available${why === 'missing' ? '' : ` (${why})`}`], failed: false, left: 0 }
  const rows = listed.text.split('\n').filter((line) => line !== '').map((line) => CONTAINER.exec(line))
  const lines = [`containers: label ${labels.join(' and ')}`]
  if (rows.some((row) => row === null)) {
    lines.push('containers: docker gave a line that is not a container, so none was removed')
    return { lines, failed: true, left: 0 }
  }
  let left = 0
  if (rows.length > 0) await quiet()
  for (const [, id, names] of rows) {
    const removed = system.docker(['rm', '-f', id]).status === 0
    if (!removed) left += 1
    lines.push(`container ${id.slice(0, 12)} ${names}: ${removed ? 'removed' : 'skipped: docker rm failed'}`)
  }
  return { lines, failed: left > 0, left }
}

// ── stacks, leftovers and the report ────────────────────────────────────────

const LINUX_SOCKETS = [['tcp', '0A'], ['tcp6', '0A'], ['udp', '07'], ['udp6', '07']]

/**
 * Every port that anything listens on, or holds as UDP with no peer, whoever owns it, or null when that cannot be
 * read. Linux: this process's network namespace, from /proc. macOS: netstat, which shows every user's sockets.
 */
export function portsInUse(system) {
  const ports = new Set()
  if (system.platform === 'darwin') {
    for (const protocol of ['tcp', 'udp']) {
      const ran = system.tool('/usr/sbin/netstat', ['-a', '-n', '-p', protocol])
      const [title, head, ...rows] = ran === null ? [] : ran.text.split('\n').slice(0, -1)
      if (!/^Active Internet connections/.test(title ?? '') || !/^Proto /.test(head ?? '')) return null
      for (const row of rows) {
        const match = /^(tcp|udp)(?:4|6|46) +\d+ +\d+ +(\S+) +(\S+)(?: +(\S+))? *$/.exec(row)
        if (match === null || match[1] !== protocol) return null
        const port = /\.(\d{1,5})$/.exec(match[2])?.[1]
        if (port === undefined && !match[2].endsWith('.*')) return null
        if (port !== undefined && (protocol === 'tcp' ? match[4] === 'LISTEN' : match[3] === '*.*')) ports.add(Number(port))
      }
    }
    return ports
  }
  if (system.platform !== 'linux') return null
  for (const [file, state] of LINUX_SOCKETS) {
    let text
    try {
      text = system.readFile(`/proc/${system.pid}/net/${file}`).toString('latin1')
    } catch (error) {
      if (file.endsWith('6') && hasEnded(error)) continue // a system without IPv6
      return null
    }
    const [head, ...rows] = text.split('\n').filter((line) => line !== '')
    if (!/^ +sl +local_address /.test(head ?? '')) return null
    for (const row of rows) {
      const match = /^ *\d+: [0-9A-F]+:([0-9A-F]{4}) [0-9A-F]+:[0-9A-F]{4} ([0-9A-F]{2}) /.exec(row)
      if (match === null) return null
      if (match[2] === state) ports.add(parseInt(match[1], 16))
    }
  }
  return ports
}

const samePorts = (a, b) => a.length === b.length && a.every((port) => b.includes(port))
/** The standing service that a stack touches by a port or by its id, or undefined. */
const standingFor = (stack, ports, standingServices) =>
  standingServices.find((service) => ports.includes(service.port) || service.stack === stack)

/** Records a stack before it starts. It never starts or stops anything. */
function register({ story, kind, stack, ports }, { state, repo, standingServices, out, err, system }) {
  const refuse = (why) => {
    err(`${why}, so nothing was registered`)
    return 3
  }
  const standing = standingFor(stack, ports, standingServices)
  if (standing) return refuse(`the stack or one of its ports is the standing service ${standing.name} (port ${standing.port})`)
  const { entries } = readLedger(state)
  // one entry per stack id and story: finish would report the same stack twice
  const again = entries.some((other) => other.repo === repo && other.story === story && other.stack === stack)
  if (again) return refuse(`story ${story} has an open entry for stack ${stack} already`)
  const bootId = readBootId(system)
  if (bootId === null) return refuse('the boot id cannot be read')
  const joined = entries.find(
    (other) => other.repo === repo && other.stack === stack && other.bootId === bootId && samePorts(other.ports, ports),
  )
  if (joined === undefined) {
    const inUse = portsInUse(system)
    if (inUse === null) return refuse('the ports cannot be checked')
    const busy = ports.filter((port) => inUse.has(port))
    if (busy.length > 0) return refuse(`port ${busy.join(', ')} is already listening: register a stack before it starts`)
  }
  const entry = { id: randomUUID(), repo, story, kind, pid: null, group: null, bootId, start: null, program: null, ports, stack }
  appendLine(state, LEDGER, { ...entry, at: new Date().toISOString() })
  out(`registered: stack ${stack} ${ports.join(',')}${joined ? `, shared with ${joined.story}` : ''}`)
  return 0
}

/** Whether the `finish` that wrote a `finishing` line still runs. "Cannot read" counts as running. */
function writerRuns(line, system) {
  const now = identity(line.pid, system)
  return now.is === 'cannot read' || (now.is === 'running' && now.bootId === line.bootId && now.start === line.start)
}

/** What `finish` says about one stack entry: { text, counts, close }. See STACKS at the top of this file. */
function finishStack(entry, { state, standingServices, err, system }) {
  const left = (text) => ({ text, counts: true, close: false })
  const me = identity(system.pid, system)
  if (me.is !== 'running') return left(`skipped: cannot read process ${system.pid}`)
  try {
    appendLine(state, LEDGER, { finishing: entry.id, pid: me.pid, bootId: me.bootId, start: me.start })
  } catch (error) {
    err(`the finishing line could not be added: ${error.message}`)
    return left('skipped: cannot add its finishing line')
  }
  const { entries, finishing } = readLedger(state) // again, after this finish's own line
  if (standingFor(entry.stack, entry.ports, standingServices)) return { text: 'skipped: standing service', counts: false, close: false }
  const inUse = portsInUse(system)
  if (inUse === null) return left('skipped: cannot check ports')
  if (!entry.ports.some((port) => inUse.has(port))) return { text: 'already gone', counts: false, close: true }
  const bootId = readBootId(system)
  if (bootId === null) return left('skipped: cannot read the boot id')
  const own = finishing.filter((line) => line.finishing === entry.id && line.pid === me.pid && isSame(line, me)).at(-1)
  const ownAt = own?.at ?? Infinity
  const finishingFirst = (other) =>
    finishing.some((line) => line.finishing === other.id && line.at < ownAt && writerRuns(line, system))
  const sharer = entries.find(
    (other) =>
      other.id !== entry.id &&
      other.repo === entry.repo &&
      other.story !== entry.story &&
      other.stack === entry.stack &&
      other.bootId === bootId &&
      samePorts(other.ports, entry.ports) &&
      !finishingFirst(other),
  )
  // Read again, after the writers were checked: a finish closes its entry before it ends, so an entry whose finish
  // has just ended is closed by now when that finish said it was shared, and is no sharer then.
  const stillOpen = sharer !== undefined && readLedger(state).entries.some((other) => other.id === sharer.id)
  if (stillOpen) return { text: `skipped: shared with ${sharer.story}`, counts: false, close: true }
  return left(entry.bootId === bootId ? 'left running: registered by this story' : 'left running: from before a restart')
}

/** Linux: the seconds since the boot, or null. */
function uptime(system) {
  try {
    const match = /^(\d+(?:\.\d+)?) \d+(?:\.\d+)?\n$/.exec(system.readFile('/proc/uptime').toString('latin1'))
    return match === null ? null : Number(match[1])
  } catch {
    return null
  }
}

const TICKS_PER_SECOND = 100 // Linux's USER_HZ, which /proc's start times use, on every common architecture
const MAC_AGE = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/ // ps's etime: [[dd-]hh:]mm:ss

/** This user's processes, each { pid, parent, group, name, hours, ended }, or null when they cannot be read. */
function ownProcesses(system) {
  if (system.platform === 'darwin') {
    const columns = ['pid', 'ppid', 'pgid', 'uid', 'ruid', 'stat', 'etime'].flatMap((column) => ['-o', `${column}=`])
    const ran = system.tool('/bin/ps', ['-A', '-ww', ...columns])
    if (ran === null) return null
    const found = []
    for (const line of ran.text.split('\n').slice(0, -1)) {
      const match = /^ *(\d+) +(\d+) +(\d+) +(-?\d+) +(-?\d+) +(\S+) +(\S+) *$/.exec(line)
      const age = MAC_AGE.exec(match?.[7] ?? '')
      if (match === null || age === null) return null
      const [pid, parent, group, effective, real] = match.slice(1, 6).map(Number)
      const [days, hours, minutes, seconds] = age.slice(1).map((part) => Number(part ?? 0))
      if (effective === system.uid && real === system.uid) {
        const old = days * 24 + hours + minutes / 60 + seconds / 3600
        found.push({ pid, parent, group, hours: old, ended: match[6].startsWith('Z') })
      }
    }
    return found.map((one) => ({ ...one, name: nameOf(one.pid, system) }))
  }
  const since = uptime(system)
  if (since === null || !procIsWhole(system)) return null
  let names
  try {
    names = system.readDir('/proc')
  } catch {
    return null
  }
  const found = []
  for (const pid of names.filter((name) => /^[1-9]\d*$/.test(name)).map(Number)) {
    const seen = linuxStat(pid, system)
    if (seen === GONE) continue
    const uid = seen === null ? null : linuxUser(pid, system)
    if (seen === null || uid === null) return null
    if (uid !== system.uid) continue
    const hours = (since - Number(seen.start) / TICKS_PER_SECOND) / 3600
    found.push({ pid, parent: seen.parent, group: seen.group, name: seen.name, hours, ended: seen.ended !== false })
  }
  return found
}

/** A process's working folder, without a ` (deleted)` ending, or null. */
function folderOf(pid, system) {
  if (system.platform === 'darwin') {
    const ran = system.tool('/usr/sbin/lsof', ['-a', '-nP', '-w', '-p', String(pid), '-d', 'cwd', '-F', 'n'])
    const lines = ran === null ? [] : Buffer.from(ran.text, 'latin1').toString('utf8').split('\n')
    return lines[0] === `p${pid}` && lines[1] === 'fcwd' && lines[2]?.startsWith('n/') && lines[3] === '' && lines.length === 4
      ? lines[2].slice(1)
      : null
  }
  try {
    const path = system.readLink(`/proc/${pid}/cwd`)
    return isAbsolute(path) ? path.replace(/ \(deleted\)$/, '') : null
  } catch {
    return null
  }
}

/** The folders a leftover may be in: every worktree of this repo and worktreeRoot, real paths. null: cannot be read. */
function leftoverRoots(cwd) {
  const { ok, top } = openRepo(cwd)
  if (!ok) return null
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    const ran = spawnSync('git', ['--no-replace-objects', ...SAFE_GIT, 'worktree', 'list', '--porcelain', '-z'], {
      cwd: top,
      env: gitEnv({ LC_ALL: 'C', GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0' }),
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: MAX_TOOL_BYTES,
    })
    if (ran.status !== 0) return null
    const fields = utf8.decode(ran.stdout).split('\0')
    const worktrees = fields.filter((field) => field.startsWith('worktree ')).map((field) => field.slice('worktree '.length))
    if (worktrees.length === 0 || !worktrees.every((path) => isAbsolute(path))) return null
    const roots = worktrees.map((path) => {
      try {
        return realpathSync.native(path) // a removed worktree is still listed until it is pruned
      } catch {
        return path
      }
    })
    // worktreeRoot is read here, not by opt-in.mjs (BATCHES.md), and only from a regular file that is no link
    const where = join(top, '.saen', 'process.json')
    let fd = null
    try {
      if (!lstatSync(join(top, '.saen')).isDirectory()) throw new Error('not a folder')
      fd = openSync(where, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const stat = fstatSync(fd)
      const value = stat.isFile() && stat.size <= MAX_LINE_BYTES ? JSON.parse(utf8.decode(readFileSync(fd)))?.worktreeRoot : null
      if (typeof value === 'string' && value !== '') roots.push(realpathSync.native(resolve(worktrees[0], value)))
    } catch {
      // no worktreeRoot: the worktrees alone
    } finally {
      if (fd !== null) closeSync(fd)
    }
    return roots
  } catch {
    return null
  }
}

/** The leftovers, as lines to print, or a line that says why they cannot be read. See the top of this file. */
function leftovers(hours, entries, standingServices, roots, system) {
  if (roots === null) return ['leftovers: cannot read the worktrees']
  const bootId = readBootId(system)
  const all = ownProcesses(system)
  if (all === null || bootId === null) return ['leftovers: cannot read the processes']
  const parents = readParents(system) ?? []
  const managers = all.filter((one) => one.parent === 1 && one.name === 'systemd' && system.platform === 'linux')
  const groups = entries.filter((entry) => entry.stack === null && entry.bootId === bootId).map((entry) => entry.group)
  const standing = (standingServices ?? []).map(({ port }) => port)
  const lines = []
  let unread = 0
  for (const one of all) {
    if (one.ended || one.pid === system.pid || parents.includes(one.pid)) continue
    if (one.parent !== 1 && !managers.some((manager) => manager.pid === one.parent)) continue
    if (one.hours < hours || groups.includes(one.group) || managers.includes(one)) continue
    const folder = folderOf(one.pid, system)
    if (folder === null) {
      unread += 1
      continue
    }
    const root = roots.filter((path) => folder === path || folder.startsWith(join(path, '/'))).sort((a, b) => b.length - a.length)[0]
    if (root === undefined) continue
    const ports = standing.length === 0 ? null : listeners(one.pid, system)
    if (ports?.is === 'read' && ports.ports.some((port) => standing.includes(port))) continue
    const place = join(basename(root), folder.slice(root.length))
    const known = standingServices === null ? '; standing services are not known' : ''
    lines.push(`leftover: ${one.pid} ${one.name}, ${Math.floor(one.hours)} hours old, in ${place}${known}`)
  }
  if (unread > 0) lines.push(`leftovers: the working folder of ${unread} process(es) cannot be read`)
  return lines.length > 0 ? lines : ['leftovers: none']
}

/** Swap used, as a line. */
function swapLine(system) {
  try {
    if (system.platform === 'darwin') {
      const used = /\bused = (\d+(?:\.\d+)?)M\b/.exec(system.tool('/usr/sbin/sysctl', ['-n', 'vm.swapusage'])?.text ?? '')
      return used ? `swap used: ${Math.round(Number(used[1]))} MiB` : 'swap used: cannot read'
    }
    const text = system.readFile('/proc/meminfo').toString('latin1')
    const [total, free] = ['SwapTotal', 'SwapFree'].map((name) => new RegExp(`^${name}: +(\\d+) kB$`, 'm').exec(text)?.[1])
    return total && free ? `swap used: ${Math.round((Number(total) - Number(free)) / 1024)} MiB` : 'swap used: cannot read'
  } catch {
    return 'swap used: cannot read'
  }
}

/** Prints what is open and what nobody recorded. It changes nothing. */
function report({ hours, all }, { state, repo, standingServices, out, system }) {
  const { entries, bad } = readLedger(state)
  const bootId = readBootId(system)
  const inUse = portsInUse(system)
  const ports = (list) => (inUse === null ? 'cannot check ports' : list.some((port) => inUse.has(port)) ? 'up' : 'down')
  out(all ? 'open entries, every repo:' : 'open entries, this repo:')
  const shown = entries.filter((entry) => all || entry.repo === repo)
  for (const entry of shown) {
    const restart = bootId !== null && entry.bootId !== bootId ? ', from before a restart' : ''
    let now = ports(entry.ports)
    if (entry.stack === null) {
      const seen = restart ? GONE : identity(entry.pid, system)
      now = seen.is === 'running' ? (isSame(seen, entry) ? 'up' : 'gone') : seen.is
    }
    const where = entry.repo === repo ? '' : ` (repo ${basename(dirname(entry.repo))})`
    const what = entry.stack === null ? `${entry.program} ${entry.pid}` : `stack ${entry.stack} ${entry.ports.join(',')}`
    out(`  ${entry.story} ${entry.kind} ${what}${where}: ${now}${restart}`)
  }
  if (shown.length === 0) out('  none')
  if (bad > 0) out(`bad lines skipped: ${bad}`)
  out('standing services:')
  if (standingServices === null) out('  not known: the settings are in error')
  else {
    for (const { port, name, stack } of standingServices) out(`  ${name} ${port}${stack ? ` stack ${stack}` : ''}: ${ports([port])}`)
    if (standingServices.length === 0) out('  none')
  }
  for (const line of leftovers(hours, entries, standingServices, leftoverRoots(system.cwd()), system)) out(line)
  out(swapLine(system))
  return 0
}

/** Returns the exit code. A test passes its own system; the command line cannot. */
export async function main(args, system = SYSTEM) {
  const out = (text) => system.out(`${safeText(text)}\n`)
  const err = (text) => system.err(`run-ledger: ${safeText(text)}\n`)

  const asked = parse(args)
  if (asked === null) {
    err('the arguments are missing, unknown or badly shaped') // never a value: it can hold a token
    system.err(`${USAGE}\n`)
    return 2
  }
  if (system.platform !== 'linux' && system.platform !== 'darwin') {
    err(`not supported on ${system.platform}`)
    return 3
  }
  try {
    const { ok, errors, settings } = readWorkTreeSettings(system.cwd())
    const reporting = asked.command === 'report' // it changes nothing, so it also works with the switch off
    if (!ok) {
      errors.forEach((error) => err(error))
      if (!reporting) {
        err('the settings are in error, so nothing was done')
        return 3
      }
    }
    if (!settings.optIn.runLedger && !reporting) {
      err('optIn.runLedger is off, so nothing was done')
      return 3
    }

    const folder = stateFolder(system)
    if (folder.overridden) out(`state folder: ${folder.path}`)
    const state = openState(system)
    const repo = repoPath(system.cwd())
    if (repo.is !== 'read') throw new Error(`cannot read ${repo.why}`)
    const standingServices = ok ? settings.standingServices : null
    const command = { register, report, 'db-up': dbUp }[asked.command] ?? (asked.run ? run : finish)
    return await command(asked, { state, repo: repo.path, standingServices, commands: settings.commands, out, err, system })
  } catch (error) {
    err(error.message)
    return 1
  }
}

/**
 * How node started this script: 'file' from its file, also through a symbolic link; 'text' when node was given
 * its text, through stdin or with -e; 'search' when node had to look for it: for `node <folder>`, when the
 * folder's package.json (or index.js) leads to this script, and for `node x`, when x.js does; null when it was
 * not started but imported. (As in fix-lane-check.mjs.)
 */
function startedFrom() {
  try {
    const own = fileURLToPath(import.meta.url)
    // node names such code `[eval1]`, in the working folder; an imported file has its own name
    if (/^\[eval\d+\]$/.test(basename(own))) return 'text'
    // with -e or -p, argv[1] is only the code's first argument, whatever it names, so this script was imported
    const [, arg] = process.argv
    if (process.execArgv.some((option) => /^(?:-e|-p|-pe|--eval|--print)(?:=|$)/.test(option))) return null
    const script = realpathSync(own)
    if (existsSync(arg) && realpathSync(arg) === script) return 'file'
    // When node starts a file, argv[1] is a full path, and node looks for the file as require() does. The path
    // alone is not enough to tell: another script in the folder can be the one that was started, and import this one
    if (!isAbsolute(arg)) return null
    return realpathSync(createRequire(own).resolve(arg)) === script ? 'search' : null
  } catch {
    return null
  }
}

const started = startedFrom()
if (started === 'file') process.exitCode = await main(process.argv.slice(2))
else if (started !== null) {
  // doing nothing and exiting 0 would look like a good finish
  const how = 'start this script from its file, by its full name, not from a folder, through stdin or with -e'
  process.stderr.write(`run-ledger: ${how}\n${USAGE}\n`)
  process.exitCode = 2
}
