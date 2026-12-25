#!/usr/bin/env node
// stop-server.mjs: stops the server that listens on one TCP port, and nothing else.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins, the kit's
// attention.mjs (the process list and the standing ports), run-ledger.mjs (a process's identity) and opt-in.mjs (the
// settings at HEAD), and starts only git, lsof (or ss where lsof is missing) and, where /proc is missing, ps, each from
// a list of arguments.
//
//   node .saen/stop-server.mjs <port>   SIGTERM to each process LISTENING on the port that is this user's, never a
//                                       connected client, never this process or an ancestor of it, and only one whose
//                                       working folder is inside the git work tree this command runs in. Exit 0: each
//                                       signalled, one line. Exit 1, one line, nothing signalled: a port that is no
//                                       number 1 to 65535, no listener, a listener of another user, no work tree here,
//                                       a port in standingServices of this work tree or of any repo the watchman knows
//                                       (<state>/watchman/repos.json), settings that cannot be read (this work tree's,
//                                       a known repo's at every folder of it that exists, or that list; a folder under
//                                       the temp folder that is gone or unreadable is left out: TEMP-FOLDER REPOS), a process list
//                                       that cannot be read, a Claude program (named `claude`, or an executable under a
//                                       `claude/versions/` folder), an ancestor of any live Claude program, a listener
//                                       with a terminal no live Claude program holds (a person's server), a container
//                                       or tunnel program (CARRIERS: stopping it cuts more than one server) or one with
//                                       no readable name, a listener whose working folder cannot be read or is outside
//                                       this work tree (naming its pid and program), or no lsof and no ss. Just before
//                                       the signal it reads each listener again: the same pid, start time (this boot)
//                                       and port, or nothing is signalled. Exit 1 also for a failed signal (saying what
//                                       was stopped). A watchman alert is not permission to stop a process.
//                                       Exit 1 too (118.12, prod-guard.mjs): a protected port or process of the
//                                       machine file, or a machine file that is missing or bad once seen.
//
// FOR TESTS. Importing this file runs nothing; the system argument of main is for tests.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { processTable, guarded, standingOf } from './attention.mjs'
import { isProtectedPort, isProtectedProcess, machineOf, protectedPid, unsure } from './prod-guard.mjs'
import { identity, openState, safeText, SYSTEM as LEDGER_SYSTEM } from './run-ledger.mjs'
import { readCommitSettings } from './opt-in.mjs'

export const SYSTEM = Object.freeze({
  run: (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', shell: false, timeout: 10_000 }),
  /** The user id of a process, or null. */
  uidOf: (pid, run) => {
    try { return Number(/^Uid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'latin1'))[1]) } catch {}
    const got = run('ps', ['-o', 'uid=', '-p', String(pid)])
    return got.status === 0 && got.stdout.trim() !== '' ? Number(got.stdout.trim()) : null
  },
  /** The program name of a process, or null. */
  nameOf: (pid, run) => {
    try { return readFileSync(`/proc/${pid}/comm`, 'utf8').trim() } catch {}
    const got = run('ps', ['-o', 'comm=', '-p', String(pid)])
    return got.status === 0 && got.stdout.trim() !== '' ? basename(got.stdout.trim()) : null
  },
  /** The parent's pid, or null. */
  parentOf: (pid, run) => {
    try { return Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'latin1'))[1]) } catch {}
    const got = run('ps', ['-o', 'ppid=', '-p', String(pid)])
    return got.status === 0 && got.stdout.trim() !== '' ? Number(got.stdout.trim()) : null
  },
  /** The real path of a process's working folder, or null when it cannot be read. */
  cwdOf: (pid, run) => {
    try { return realpathSync(`/proc/${pid}/cwd`) } catch {}
    const got = run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])
    const path = got.status === 0 ? String(got.stdout).split('\n').find((one) => one.startsWith('n/'))?.slice(1) : undefined
    try { return path === undefined ? null : realpathSync(path) } catch { return null }
  },
  /** The real path of the git work tree this command runs in, or null. */
  tree: (run) => {
    const got = run('git', ['rev-parse', '--show-toplevel'])
    try { return got.status === 0 && got.stdout.trim() !== '' ? realpathSync(got.stdout.trim()) : null } catch { return null }
  },
  /** Every live process (attention.mjs processTable), or null. */
  processes: () => processTable({ platform: process.platform }),
  /** { is: 'running', bootId, start, ... } of a process (run-ledger.mjs identity), or another `is`. */
  identity: (pid) => identity(pid),
  /** The state folder (run-ledger.mjs: SAEN_STATE_DIR, else ~/.saen-kit). */
  stateDir: () => process.env.SAEN_STATE_DIR,
  /** { ports, unread, left, folderOf, list }: standingServices of this work tree and of every repo the watchman knows
   * (TEMP-FOLDER REPOS below: `left` is how many folders were left out; folderOf(label) a known repo's folder). */
  standing: (tree, system) => {
    const folders = new Map([['this work tree', [tree]]])
    const state = openState({ ...LEDGER_SYSTEM, stateDir: system.stateDir }).path
    const path = join(state, 'watchman', 'repos.json')
    const read = (at) => readCommitSettings('HEAD', at)
    let left = 0
    const named = new Map()
    if (existsSync(path)) {
      let seen
      try { seen = JSON.parse(readFileSync(path, 'utf8')) } catch { return { ports: new Set(), unread: ['the watchman\'s list of repos'] } }
      if (seen === null || typeof seen !== 'object' || Array.isArray(seen)) return { ports: new Set(), unread: ['the watchman\'s list of repos'] }
      for (const [repo, paths] of Object.entries(seen)) {
        const kept = [paths].flat().filter((at) => {
          const out = typeof at === 'string' && underTemp(at) && (lstatSync(at, { throwIfNoEntry: false }) === undefined || read(at)?.ok !== true)
          if (out) left++
          return !out
        })
        folders.set(`repo ${repo}`, kept)
        named.set(`repo ${repo}`, kept.find((at) => typeof at === 'string' && existsSync(at)))
      }
    }
    return { ...standingOf(folders, read, existsSync), left, folderOf: (label) => named.get(label), list: path }
  },
  uid: process.getuid?.(), pid: process.pid,
  kill: (pid) => process.kill(pid, 'SIGTERM'),
  out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text),
})

const clean = (text) => text.replace(/[^A-Za-z0-9._ -]/g, '?')
const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
const real = (path) => { try { return realpathSync(path) } catch { return null } }

// TEMP-FOLDER REPOS (1.9.8, story 119.19; A2-M22). A folder of the watchman's list of repos whose real path is under
// the temp folder (os.tmpdir()'s real path, /tmp, /private/tmp or /private/var/folders), and which is gone or whose
// settings cannot be read, is left out (a test's repo left behind), with one note line naming how many. A temp-folder
// repo whose settings read counts as in 1.9.7 (its standing ports too). Any other folder whose settings cannot be read
// still refuses, naming the folder and the fix.
/** The real path of `path`, or of its deepest folder that exists with the rest as written (for a folder that is gone). */
function realUp(path) {
  for (let head = path, tail = []; ; tail.unshift(basename(head)), head = dirname(head)) {
    const found = real(head)
    if (found !== null) return join(found, ...tail)
    if (dirname(head) === head) return resolve(path)
  }
}
/** True when the real path of `path` is under a temp folder (TEMP-FOLDER REPOS). */
export function underTemp(path) {
  const roots = [real(tmpdir()), '/tmp', '/private/tmp', '/private/var/folders'].filter(Boolean).flatMap((root) => [root, real(root)]).filter(Boolean)
  const at = realUp(resolve(path))
  return roots.some((root) => inside(at, root))
}
const CARRIERS = /^(?:rootless(?:kit|port)|docker|containerd|slirp4netns|pasta|passt|vpnkit|conmon|podman|gvproxy|ssh|autossh|cloudflared|ngrok|com\.docker|kubectl)/

/** This process and every ancestor of it. */
function line(system) {
  const own = new Set()
  for (let pid = system.pid; Number.isInteger(pid) && pid > 1 && !own.has(pid); pid = system.parentOf(pid, system.run)) own.add(pid)
  return own
}

/** The pids listening on the port, or null when neither lsof nor ss is there. */
export function listenersOn(port, run) {
  const lsof = run('lsof', [`-tiTCP:${port}`, '-sTCP:LISTEN'])
  if (!lsof.error) return [...new Set(String(lsof.stdout).split('\n').filter(Boolean).map(Number))]
  const ss = run('ss', ['-ltnpH'])
  if (ss.error || ss.status !== 0) return null
  const mine = String(ss.stdout).split('\n').filter((line) => line.trim().split(/\s+/)[3]?.endsWith(`:${port}`))
  return [...new Set(mine.flatMap((line) => [...line.matchAll(/pid=(\d+)/g)].map((m) => Number(m[1]))))]
}

/** The command line. See the top of this file. */
export function main(args, system = SYSTEM) {
  const no = (text) => (system.err(`stop-server: ${text}\n`), 1)
  const port = args.length === 1 && /^\d{1,5}$/.test(args[0]) ? Number(args[0]) : 0
  if (port < 1 || port > 65535) return no('usage: node .saen/stop-server.mjs <port> (a number 1 to 65535)')
  const found = listenersOn(port, system.run)
  if (found === null) return no('neither lsof nor ss is here')
  const own = line(system)
  const pids = found.filter((pid) => !own.has(pid) && pid > 1)
  if (pids.length === 0) return no(`nothing of yours listens on port ${port}`)
  if (pids.some((pid) => system.uidOf(pid, system.run) !== system.uid)) return no(`the listener on port ${port} is another user's`)
  const tree = system.tree(system.run)
  if (tree === null) return no('not inside a git work tree: nothing stopped')
  let standing
  try { standing = system.standing(tree, system) } catch { standing = { unread: ['the state folder'] } }
  if (standing?.left > 0) system.out(`stop-server: note: ${standing.left} folder(s) under the temp folder in the watchman's list of repos left out (gone, or their settings cannot be read)\n`)
  const known = standing?.unread?.[0] === undefined ? undefined : standing.folderOf?.(standing.unread[0]) // a repo of the watchman's list
  if (standing?.ports instanceof Set && known !== undefined) return no(`the settings of ${clean(String(standing.unread[0])).slice(0, 120)} at ${safeText(known).slice(0, 300)} cannot be read: restore its .saen/process.json, or remove the folder from ${safeText(String(standing.list)).slice(0, 300)}; nothing stopped`)
  if (!(standing?.ports instanceof Set) || standing.unread?.length > 0) return no(`the settings of ${clean(String(standing?.unread?.[0] ?? 'this work tree')).slice(0, 120)} cannot be read: nothing stopped`)
  if (standing.ports.has(port)) return no(`port ${port} is a standing service: nothing stopped`)
  const machine = machineOf(system) // PROD (118.12): prod-guard.mjs's machine file
  if (unsure(machine)) return no(`${machine.reason}; nothing stopped`)
  if (isProtectedPort(port, machine)) return no(`port ${port} is protected (the machine file): nothing stopped`)
  let table = null
  try { table = system.processes() } catch {}
  if (!(table instanceof Map)) return no('the process list cannot be read: nothing stopped')
  const guard = guarded(table)
  for (const pid of pids) {
    if (guard.claude.has(pid)) return no(`port ${port}: pid ${pid} is a Claude program: nothing stopped`)
    if (guard.ancestors.has(pid)) return no(`port ${port}: pid ${pid} is an ancestor of a live Claude program: nothing stopped`)
    if (isProtectedProcess({ ...table.get(pid), pid }, machine) || protectedPid(pid, machine, system)) return no(`port ${port}: pid ${pid} is a protected process (the machine file): nothing stopped`)
    const tty = table.get(pid)?.tty
    if (tty && !guard.ttys.has(tty)) return no(`port ${port}: pid ${pid} has a terminal no live Claude program holds (a person's server): nothing stopped`)
  }
  for (const pid of pids) {
    const name = system.nameOf(pid, system.run)
    if (name === null || CARRIERS.test(name)) return no(`port ${port} is held by ${name === null ? 'a program with no readable name' : `${clean(name)}, a container or tunnel program`}: nothing stopped`)
    const cwd = system.cwdOf(pid, system.run)
    if (cwd === null || !inside(cwd, tree)) return no(`port ${port}: pid ${pid} (${clean(name)}) ${cwd === null ? 'has a working folder that cannot be read' : 'runs outside this work tree'}: nothing stopped`)
  }
  const before = new Map(pids.map((pid) => [pid, system.identity(pid)]))
  for (const [pid, one] of before) if (one?.is !== 'running') return no(`port ${port}: pid ${pid} cannot be identified: nothing stopped`)
  // just before the signal: the same pid, start time and port, or nothing is signalled
  const again = listenersOn(port, system.run) ?? []
  for (const [pid, one] of before) {
    const now = system.identity(pid)
    if (now?.is !== 'running' || now.start !== one.start || now.bootId !== one.bootId || !again.includes(pid)) return no(`port ${port}: pid ${pid} changed before the signal: nothing stopped`)
  }
  const done = []
  for (const pid of pids) {
    try { system.kill(pid) } catch (error) { return no(`port ${port}: could not stop pid ${pid} (${error.code ?? 'error'}); stopped already: ${done.join(', ') || 'none'}`) }
    done.push(pid)
  }
  system.out(`stop-server: stopped pid ${pids.join(', ')} (port ${port})\n`)
  return 0
}

if (process.argv[1] && (() => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]) } catch { return false } })()) process.exitCode = main(process.argv.slice(2))
