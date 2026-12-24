// broker-escape.mjs: keeps a lease's processes inside its systemd scope, so its CPU and memory caps and its reap cover
// every process its command starts.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker-run.mjs (the
// `run` of a lease with a scope); it has no command line. It uses Node built-ins only and starts nothing. Importing it
// runs nothing; the system argument of each function is for tests.
//
// WHY. A program can ask the user's systemd, over the session bus, to put itself in a scope of its own (StartTransientUnit).
// Chromium-based browsers do this on Linux at every start (`app-org.chromium.Chromium-<pid>.scope`, for the desktop
// portal), so a test browser started inside a lease left the lease's scope: its CPU, its memory and the reap at the
// lease's end did not cover it. Measured: the browser does not ask when DBUS_SESSION_BUS_ADDRESS is not set, and
// systemctl, systemd-run, GDBus and other sd-bus clients still find the same bus through $XDG_RUNTIME_DIR/bus.
//
//   withoutBus(env)                    PREVENTION. The environment for a scoped lease's command: DBUS_SESSION_BUS_ADDRESS
//                                      left out when it is exactly `unix:path=$XDG_RUNTIME_DIR/bus` (the address a
//                                      client finds without it); any other address is kept (leaving it out could cut
//                                      the command off from its bus), and then only the watch below acts.
//   escapes(lease, root, system)       root: the command's process, a PID or { pid, start } (its leader's start, which
//                                      must still match, this user's: a PID used again by another process is no root).
//                                      The processes of `root` and its descendants that are not
//                                      in the lease's scope (nor below it) and not in another lease's scope
//                                      (`saen-<id>.scope`: a run of its own, never moved), and not a protected process
//                                      of prod-guard.mjs's machine file (none while that file is missing or bad, 118.12),
//                                      as [{ pid, start, from }]
//                                      (from: the control group it is in). Linux /proc; [] when it cannot be read or
//                                      the scope's cgroup.procs cannot be read (it has ended).
//   moveBack(lease, found, system)     Writes each one's PID, after it was identified again (this user's, same start),
//                                      to the scope's cgroup.procs: { moved, failed }. Its children started after the
//                                      move are born in the scope; the scope it left ends when empty.
//   watchEscapes(lease, rootOf, system) THE WATCH. For a lease with a scope on Linux: a pass every EVERY_MS (rootOf()
//                                      gives the command's PID once it runs, else undefined), first one line on stderr
//                                      `broker: moved <n> processes that left the lease's scope back into it (<from>)`,
//                                      after that a count only; stop() ends the timer and, when more were moved, says
//                                      the total. Returns { stop() }; a lease without a scope gets a no-op.
// The watch is the backstop for what the prevention does not cover (another address, a program that starts a scope
// over a bus it finds itself): what leaves between two passes, or after the command ended (its parent is then the user's
// systemd, no longer in the tree), is not moved.
import { writeFileSync } from 'node:fs'
import { machineOf, protectedPid, unsure } from './prod-guard.mjs'
import { identity, SYSTEM as LEDGER_SYSTEM, safeText } from './run-ledger.mjs'

const NAME = 'broker'
const EVERY_MS = 5_000
const BUS = 'DBUS_SESSION_BUS_ADDRESS'
const LEASE_SCOPE = /\/saen-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.scope(?:\/|$)/
const CGROUP_PATH = /^[\w@.:-]+(?:\/[\w@.:-]+)*$/
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isPid = (value) => Number.isSafeInteger(value) && value > 1 && value < 2 ** 31
const bare = (path) => String(path).replace(/^\/+/, '').replace(/\/+$/, '')

/** run-ledger.mjs's system and what this file needs besides. A test passes its own. */
export const SYSTEM = Object.freeze({
  ...LEDGER_SYSTEM,
  identity: (pid) => identity(pid, LEDGER_SYSTEM),
  /** Moves a process into a control group (its folder under /sys/fs/cgroup). */
  moveTo: (folder, pid) => writeFileSync(`${folder}/cgroup.procs`, String(pid)),
  err: (text) => process.stderr.write(text),
  every: (ms, fn) => { const timer = setInterval(fn, ms); timer.unref?.(); return () => clearInterval(timer) },
})
const full = (system) => (system === SYSTEM ? SYSTEM : { ...SYSTEM, ...system })

/** The environment for a scoped lease's command. See the top of this file. */
export function withoutBus(env) {
  const runtime = env?.XDG_RUNTIME_DIR
  if (typeof runtime !== 'string' || !runtime.startsWith('/') || env[BUS] !== `unix:path=${runtime.replace(/\/+$/, '')}/bus`) return env
  const { [BUS]: _left, ...rest } = env
  return rest
}

/** The scope's control group folder under /sys/fs/cgroup, or null when the lease names none that can be read. */
function scopeDir(lease) {
  const path = bare(lease?.scope ?? '')
  return CGROUP_PATH.test(path) && !path.split('/').some((part) => /^\.+$/.test(part)) ? `/sys/fs/cgroup/${path}` : null
}
/** pid -> parent, from /proc. */
function parents(system) {
  const table = new Map()
  for (const name of system.readDir('/proc').filter((one) => /^[1-9]\d*$/.test(one))) {
    const stat = attempt(() => system.readFile(`/proc/${name}/stat`).toString('latin1'), '')
    const parent = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) // the name may hold anything
    if (isPid(Number(name)) && Number.isSafeInteger(parent)) table.set(Number(name), parent)
  }
  return table
}
/** root and its descendants. */
function treeOf(table, root) {
  const children = new Map()
  for (const [pid, parent] of table) (children.get(parent) ?? children.set(parent, []).get(parent)).push(pid)
  const tree = new Set()
  for (const todo = table.has(root) ? [root] : []; todo.length > 0; ) {
    const pid = todo.pop()
    if (tree.has(pid)) continue
    tree.add(pid)
    todo.push(...(children.get(pid) ?? []))
  }
  return [...tree]
}
/** The control group of a process (cgroup v2, `0::<path>`), without its leading slash; null when it cannot be read. */
const groupOf = (pid, system) => {
  const line = attempt(() => system.readFile(`/proc/${pid}/cgroup`).toString('latin1').split('\n').find((one) => one.startsWith('0::')))
  return typeof line === 'string' ? bare(line.slice(3)) : null
}

/** The processes of the command's tree outside the lease's scope. See the top of this file. */
export function escapes(lease, named, given = SYSTEM) {
  const system = full(given)
  const root = typeof named === 'object' && named !== null ? named.pid : named
  if (system.platform !== 'linux' || !isPid(root) || scopeDir(lease) === null) return []
  if (typeof named === 'object') { // { pid, start }: the root is still the command's leader (security review L6)
    const now = attempt(() => system.identity(root))
    if (typeof named.start !== 'string' || now?.is !== 'running' || now.uid !== system.uid || now.start !== named.start) return []
  }
  if (attempt(() => system.readFile(`${scopeDir(lease)}/cgroup.procs`)) === null) return [] // no such scope (now)
  const scope = bare(lease.scope)
  const table = attempt(() => parents(system))
  const machine = machineOf(system) // PROD (118.12): a protected process is never moved; none while the file is unsure
  if (table === null || unsure(machine)) return []
  const found = []
  for (const pid of treeOf(table, root)) {
    const from = groupOf(pid, system)
    if (from === null || from === scope || from.startsWith(`${scope}/`) || LEASE_SCOPE.test(`/${from}`) || protectedPid(pid, machine, system)) continue
    const one = attempt(() => system.identity(pid))
    if (one?.is === 'running' && one.uid === system.uid) found.push({ pid, start: one.start, from })
  }
  return found
}

/** Moves the processes escapes() found back into the lease's scope. See the top of this file. */
export function moveBack(lease, found, given = SYSTEM) {
  const system = full(given)
  const [folder, machine] = [scopeDir(lease), machineOf(system)]
  let [moved, failed] = [0, 0]
  for (const one of folder === null || unsure(machine) ? [] : found) {
    const again = attempt(() => system.identity(one.pid))
    if (again?.is !== 'running' || again.uid !== system.uid || again.start !== one.start) continue // gone or another one
    if (protectedPid(one.pid, machine, system)) continue // PROD (118.12): checked again, just before the move
    if (attempt(() => (system.moveTo(folder, one.pid), true), false)) moved += 1
    else failed += 1
  }
  return { moved, failed }
}

/** The watch of a lease's scope. See the top of this file. */
export function watchEscapes(lease, rootOf, given = SYSTEM) {
  const system = full(given)
  if (system.platform !== 'linux' || scopeDir(lease) === null) return { stop: () => {} }
  let [total, said, failedSaid, over] = [0, 0, false, false]
  const pass = () => {
    if (over) return
    const found = escapes(lease, attempt(rootOf), system)
    if (found.length === 0) return
    const { moved, failed } = moveBack(lease, found, system)
    total += moved
    const from = [...new Set(found.map((one) => one.from.split('/').pop()))].slice(0, 3).join(', ')
    if (moved > 0 && said === 0) (said = moved, attempt(() => system.err(`${NAME}: moved ${moved} processes that left the lease's scope back into it (${safeText(from).slice(0, 300)})\n`)))
    if (failed > 0 && !failedSaid) (failedSaid = true, attempt(() => system.err(`${NAME}: ${failed} processes left the lease's scope and could not be moved back (${safeText(from).slice(0, 300)}); its caps do not cover them\n`)))
  }
  const go = () => attempt(pass)
  const end = attempt(() => system.every(EVERY_MS, go), () => {})
  go()
  return {
    stop: () => {
      if (over) return
      over = true
      attempt(() => end())
      if (total > said) attempt(() => system.err(`${NAME}: moved ${total} processes back into the lease's scope in all\n`))
    },
  }
}
