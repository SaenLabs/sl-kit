#!/usr/bin/env node
// stop-server.mjs: stops the server that listens on one TCP port, and nothing else.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. It uses Node built-ins and starts
// only lsof (or ss where lsof is missing) and, where /proc is missing, ps, each from a list of arguments.
//
//   node .saen/stop-server.mjs <port>   SIGTERM to each process LISTENING on the port that is this user's, never a
//                                       connected client, never this process or its parent. Exit 0: each signalled, one
//                                       line. Exit 1, one line: a port that is no number 1 to 65535, no listener, a
//                                       listener of another user (then nothing is signalled), or no lsof and no ss.
//
// FOR TESTS. Importing this file runs nothing; the system argument of main is for tests.
import { spawnSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

export const SYSTEM = Object.freeze({
  run: (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', shell: false, timeout: 10_000 }),
  /** The user id of a process, or null. */
  uidOf: (pid, run) => {
    try { return Number(/^Uid:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'latin1'))[1]) } catch {}
    const got = run('ps', ['-o', 'uid=', '-p', String(pid)])
    return got.status === 0 && got.stdout.trim() !== '' ? Number(got.stdout.trim()) : null
  },
  uid: process.getuid?.(), self: [process.pid, process.ppid],
  kill: (pid) => process.kill(pid, 'SIGTERM'),
  out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text),
})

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
  const pids = found.filter((pid) => !system.self.includes(pid) && pid > 1)
  if (pids.length === 0) return no(`nothing of yours listens on port ${port}`)
  if (pids.some((pid) => system.uidOf(pid, system.run) !== system.uid)) return no(`the listener on port ${port} is another user's`)
  try { for (const pid of pids) system.kill(pid) } catch (error) { return no(`port ${port}: could not stop (${error.code ?? 'error'})`) }
  system.out(`stop-server: stopped pid ${pids.join(', ')} (port ${port})\n`)
  return 0
}

if (process.argv[1] && (() => { try { return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]) } catch { return false } })()) process.exitCode = main(process.argv.slice(2))
