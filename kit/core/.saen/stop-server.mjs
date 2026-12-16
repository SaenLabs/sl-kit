#!/usr/bin/env node
// stop-server.mjs: stops the server that listens on one TCP port, and nothing else.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and starts
// only lsof (or ss where lsof is missing) and, where /proc is missing, ps, each from a list of arguments.
//
//   node .saen/stop-server.mjs <port>   SIGTERM to each process LISTENING on the port that is this user's, never a
//                                       connected client, never this process or an ancestor of it, and only one whose
//                                       working folder is inside the git work tree this command runs in. Exit 0: each
//                                       signalled, one line. Exit 1, one line: a port that is no number 1 to 65535, no
//                                       listener, a listener of another user, a container or tunnel program (CARRIERS:
//                                       stopping it cuts more than one server) or one with no readable name, a
//                                       listener whose working folder cannot be read or is outside this work tree
//                                       (naming its pid and program), no work tree here (then nothing is signalled),
//                                       a failed signal (saying what was stopped), or no lsof and no ss.
//
// FOR TESTS. Importing this file runs nothing; the system argument of main is for tests.
import { spawnSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import process from 'node:process'
import { basename, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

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
  uid: process.getuid?.(), pid: process.pid,
  kill: (pid) => process.kill(pid, 'SIGTERM'),
  out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text),
})

const inside = (path, root) => path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)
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
  for (const pid of pids) {
    const name = system.nameOf(pid, system.run)
    if (name === null || CARRIERS.test(name)) return no(`port ${port} is held by ${name === null ? 'a program with no readable name' : `${name.replace(/[^A-Za-z0-9._-]/g, '?')}, a container or tunnel program`}: nothing stopped`)
    const cwd = system.cwdOf(pid, system.run)
    if (cwd === null || !inside(cwd, tree)) return no(`port ${port}: pid ${pid} (${name.replace(/[^A-Za-z0-9._-]/g, '?')}) ${cwd === null ? 'has a working folder that cannot be read' : 'runs outside this work tree'}: nothing stopped`)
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
