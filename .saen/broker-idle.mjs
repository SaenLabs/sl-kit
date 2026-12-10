// broker-idle.mjs: rule 6 of the broker: how long a lease has been idle, what to report or stop, the stop of an idle
// run, and the reap of what a lease leaves behind when it ends.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs (the
// reap at each lease end, and watchOwn for its own lease) and by the watchman (review and stop on a timer); it has no
// command line. It uses Node
// built-ins and starts only docker (`docker ps`) and, on macOS, /bin/ps, each from a list of arguments and never
// through a shell. Importing it runs nothing; the system argument of each function is for tests. Events go through
// system.log (broker-log.mjs when that file is there): `stop` and `reap`.
//
//   idleOf(lease, system)              { idleS, cpuS, progressAgeS }. cpuS: the lease's scope's cpu.stat usage_usec
//                                      when it has a scope, else the user and system time of the lease's process and
//                                      its descendants (Linux /proc, with the time of the children they waited for;
//                                      macOS /bin/ps, untested), plus the CPU of the containers labelled
//                                      saen.lease=<lease> or saen.stack=<n> of the stack it holds (ids from
//                                      `docker ps --no-trunc --filter label=<l> --format {{.ID}}`, each read from its
//                                      cgroup cpu.stat). No docker or no cgroup file: the tree only, one stderr line
//                                      once. progressAgeS: the age of progress/<lease>.txt, null when there is none.
//                                      idleS: the seconds since the latest of: CPU growth of 1 CPU-second or more since
//                                      the last reading, a change of the progress file, a change in size of the
//                                      lease process's stdout or stderr when it is a regular file, and growth of the
//                                      bytes the lease's processes wrote (/proc/<pid>/io wchar, which covers output to
//                                      a pipe). What was seen last
//                                      is kept in idle/<lease>.json (0600; broker-log.mjs dropRun removes it at the
//                                      lease end). That file, when it is a link, not this user's alone, or holds a
//                                      time in the future or before the lease, is ignored: the count starts now.
//                                      Anything that cannot be read counts as activity. A lease of `run` with its
//                                      command's group (`pgid`, read from the lease file, M2): for every reader the
//                                      work is that command's tree and group only, never the broker's process or its
//                                      output sizes (H2). Otherwise, read by the lease's own process (watchOwn), that
//                                      process's own CPU and writes and output sizes are not counted: its tree's are.
//                                      keep false (third argument): nothing is written (status reads only).
//   review(snapshot, settings, system) [{ lease (its id), act: report|stop|wall, why }] (snapshot.readOnly: idleOf
//                                      keeps nothing, for status): `report` once idle for
//                                      broker.idle.reportMin minutes (15), `stop` at stopMin (30) for `builder` and
//                                      `nightly`, `report` for `final` and `release`; `wall` (a report) when a lease
//                                      has run longer than broker.maxWall[<class>] minutes. On macOS a stop is a
//                                      report until one recorded Mac run; on other systems no actions.
//   stop(lease, system)                a promise of { stopped, why? }. Refuses a `final` or `release` lease (the lease
//                                      file read again decides), a lease whose process is not the one it recorded
//                                      (pid, boot, start), and any system but Linux. Writes idle/<lease>.stopped
//                                      (0600; broker.mjs run prints the stop line and exits 75), sends SIGTERM to the
//                                      processes of the lease's scope, else of its command's own group (`pgid`, as
//                                      reap checks it), else to its process alone (which passes it on); SIGKILL to what is
//                                      left after 30 s; removes the lease file; event `stop`.
//   watchOwn(lease, settings, system) rule 6 for the caller's own lease (broker.mjs run, R47), as review and stop
//                                      say: a pass at once (the idle count starts at the grant) and every EVERY_MS
//                                      (system.every). It prints `broker: rule 6: <class> '<what>' <why>` on stderr
//                                      once per mark (report, stop, wall; R38), again for a new idle spell after the
//                                      lease was active; at `stop` it stops its own command as stop() does (SIGTERM
//                                      to its scope, else to its command's group, else to its child processes; never
//                                      to itself), so the run prints the stop line and exits 75. A stop that is
//                                      refused is reported once. Returns { stop() }, which ends the timer (repeatable).
//   reap(lease, system)                a promise of { reaped }: at a lease's end (any class), SIGTERM to what is left in
//                                      its scope, else in its command's own group, recorded as `pgid` with its
//                                      leader's start `pgidStart` (never the lease's process's own group; only while
//                                      the leader is the one recorded or gone, same boot),
//                                      SIGKILL after 30 s to what is left; event `reap` with the count. A lease with
//                                      neither reaps nothing. Linux only.
//
// WHO IS SIGNALLED. Only processes of this user, each checked by its identity (run-ledger.mjs) right before its signal,
// one PID at a time through system.signal; never the caller or one of its parents; never a process chosen by its
// name. A group is signalled member by member, and only the one broker.mjs made for the lease's command (R11, M2).
import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SYSTEM as CAPS_SYSTEM } from './broker-caps.mjs'
import { groupMembers, identity, openState, SYSTEM as LEDGER_SYSTEM, safeText } from './run-ledger.mjs'

const NAME = 'broker'
const CLASSES = ['release', 'final', 'builder', 'nightly']
const STOPPABLE = ['builder', 'nightly']
const DEFAULT_IDLE = Object.freeze({ reportMin: 15, stopMin: 30 })
const KILL_AFTER_MS = 30_000
const POLL_MS = 1_000
const EVERY_MS = 60_000 // between two passes of watchOwn
const CPU_FLOOR_S = 1 // CPU growth below this between readings is clock ticks, not work (R31)
const USER_HZ = 100 // the unit of /proc/<pid>/stat times on Linux
const EARLIEST = Date.UTC(2020, 0, 1) // a kept time before this (or before the lease) is not believed
const LEASE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const CGROUP_PATH = /^[\w@.:-]+(?:\/[\w@.:-]+)*$/
const CONTAINER = /^[0-9a-f]{64}$/
const STACK = /^[A-Za-z0-9_.-]{1,64}$/
const TOOL_ENV = ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT']
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isPid = (value) => Number.isSafeInteger(value) && value > 1 && value < 2 ** 31
const isLease = (lease) =>
  LEASE_ID.test(lease?.id ?? '') && isPid(lease.pid) && typeof lease.bootId === 'string' && typeof lease.start === 'string' && CLASSES.includes(lease.class)
const sameProcess = (now, lease) => now?.is === 'running' && now.pid === lease.pid && now.bootId === lease.bootId && now.start === lease.start

/** run-ledger.mjs's and broker-caps.mjs's system and what this file needs besides. A test passes its own. */
export const SYSTEM = Object.freeze({
  ...CAPS_SYSTEM,
  wall: () => Date.now(),
  lstat: (path) => lstatSync(path, { throwIfNoEntry: false }),
  stat: (path) => statSync(path, { throwIfNoEntry: false }),
  identity: (pid) => identity(pid, LEDGER_SYSTEM),
  /** A repeating timer that keeps nothing alive; returns the function that ends it. */
  every: (ms, fn) => { const timer = setInterval(fn, ms); timer.unref?.(); return () => clearInterval(timer) },
  /** One event, to broker-log.mjs when that file is there; never fails the caller. */
  log: (event) => void import(new URL('./broker-log.mjs', import.meta.url).href).then((m) => m.log?.(event)).catch(() => {}),
})
/** A system given by a caller (broker.mjs's own) gets what it lacks from here. */
const full = (system) => (system === SYSTEM ? SYSTEM : { ...SYSTEM, ...system })
const said = new WeakSet() // the systems that were told once that containers are not counted
const sayOnce = (given, system, text) => { if (!said.has(given)) (said.add(given), system.err(`${NAME}: ${text}; rule 6 counts the lease's processes only\n`)) }
const emit = (system, event) => attempt(() => system.log({ time: new Date(system.wall()).toISOString(), ...event }))
const toolEnv = (system) => {
  const env = attempt(() => system.env(), {}) ?? {}
  return Object.fromEntries([...TOOL_ENV.filter((key) => typeof env[key] === 'string').map((key) => [key, env[key]]), ['LC_ALL', 'C']])
}
const text = (system, path) => system.readFile(path).toString('latin1')

// ── processes ────────────────────────────────────────────────────────────────
/** Linux: every process's parent and its stat numbers after the name. */
function linuxTable(system) {
  const table = new Map()
  for (const name of system.readDir('/proc').filter((one) => /^[1-9]\d*$/.test(one))) {
    const stat = attempt(() => text(system, `/proc/${name}/stat`), '')
    const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(' ') // the name may hold anything
    if (fields.length > 14) table.set(Number(name), { parent: Number(fields[1]), fields })
  }
  return table
}
/** The lease's process and its descendants (PIDs), from a table of pid -> { parent }. */
function treeIn(table, root) {
  const children = new Map()
  for (const [pid, { parent }] of table) (children.get(parent) ?? children.set(parent, []).get(parent)).push(pid)
  const tree = []
  for (const todo = table.has(root) ? [root] : []; todo.length > 0; ) {
    const pid = todo.pop()
    if (tree.includes(pid)) continue
    tree.push(pid)
    todo.push(...(children.get(pid) ?? []))
  }
  return tree
}
/** macOS: pid -> { parent, cpuS } from /bin/ps (untested: no Mac in the epic). */
function macTable(system) {
  const ran = system.tool('/bin/ps', ['-A', '-o', 'pid=', '-o', 'ppid=', '-o', 'time='])
  const table = new Map()
  for (const line of ran?.text.split('\n') ?? []) {
    const match = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s*$/.exec(line)
    if (match) table.set(Number(match[1]), { parent: Number(match[2]), cpuS: (Number(match[3] ?? 0) * 24 + Number(match[4] ?? 0)) * 3600 + Number(match[5]) * 60 + Number(match[6]) })
  }
  return table
}
/** A scope's control group folder under /sys/fs/cgroup, or null when the path is not one. */
function scopeDir(lease) {
  const path = String(lease.scope).replace(/^\/+/, '')
  return CGROUP_PATH.test(path) && !path.split('/').some((part) => /^\.+$/.test(part)) ? `/sys/fs/cgroup/${path}` : null
}
const usage = (system, folder) => {
  const found = /^usage_usec (\d+)$/m.exec(text(system, `${folder}/cpu.stat`))
  if (found === null) throw new Error('no usage_usec')
  return Number(found[1]) / 1e6
}

// ── what idleOf reads ────────────────────────────────────────────────────────
/** The CPU-seconds of the lease's own work: its scope, else its tree; null when it cannot be read. */
function ownCpu(lease, table, tree, work, system) {
  if (lease.scope !== undefined) {
    const folder = scopeDir(lease)
    return folder === null ? null : attempt(() => usage(system, folder))
  }
  if (!tree.includes(lease.pid)) return null
  if (system.platform === 'darwin') return work.reduce((total, pid) => total + table.get(pid).cpuS, 0)
  // utime, stime, cutime, cstime: a child that ended and was waited for stays counted in its parent
  return work.reduce((total, pid) => total + table.get(pid).fields.slice(11, 15).reduce((a, b) => a + Number(b), 0), 0) / USER_HZ
}
/** The CPU-seconds of the containers of the lease and of its held stack; 0 when docker or a cgroup file is missing. */
function containerCpu(lease, given, system) {
  const labels = [`saen.lease=${lease.id}`, ...(lease.stack !== undefined && STACK.test(String(lease.stack)) ? [`saen.stack=${lease.stack}`] : [])]
  const ids = new Set()
  for (const label of labels) {
    const ran = system.exec('docker', ['ps', '--no-trunc', '--filter', `label=${label}`, '--format', '{{.ID}}'], toolEnv(system))
    if (ran.why || ran.status !== 0) return (sayOnce(given, system, `docker cannot be reached (${safeText(ran.why ?? 'its daemon did not answer')})`), 0)
    for (const id of ran.text.split('\n').map((one) => one.trim()).filter((one) => CONTAINER.test(one))) ids.add(id)
  }
  const uid = system.uid
  let total = 0
  for (const id of ids) {
    const folders = [`system.slice/docker-${id}.scope`, `docker/${id}`, `user.slice/user-${uid}.slice/user@${uid}.service/user.slice/docker-${id}.scope`]
    const found = folders.map((folder) => attempt(() => usage(system, `/sys/fs/cgroup/${folder}`))).find((one) => one !== null)
    if (found === undefined) sayOnce(given, system, `no cgroup cpu.stat for container ${id.slice(0, 12)}`)
    else total += found
  }
  return total
}
/** The sizes of the lease process's stdout and stderr where they are regular files, as one text; null when neither. */
function outputOf(lease, system) {
  if (system.platform !== 'linux') return null
  const sizes = [1, 2].map((fd) => {
    const target = attempt(() => system.readLink(`/proc/${lease.pid}/fd/${fd}`))
    const stat = typeof target === 'string' && target.startsWith('/') ? attempt(() => system.stat(target)) : null
    return stat?.isFile() ? stat.size : null
  })
  return sizes.every((one) => one === null) ? null : sizes.join(':')
}
/** The bytes the tree's processes wrote (wchar), or null when none can be read. */
function wcharOf(tree, system) {
  if (system.platform !== 'linux') return null
  const read = tree.map((pid) => Number(/^wchar: (\d+)$/m.exec(attempt(() => text(system, `/proc/${pid}/io`), ''))?.[1] ?? NaN)).filter(Number.isFinite)
  return read.length === 0 ? null : read.reduce((a, b) => a + b, 0)
}
const progressPath = (system, lease) => join(openState(system).path, 'progress', `${lease.id}.txt`)
/** The progress file's change time, or null when there is none (a link or anything but a file counts as none). */
const progressOf = (lease, system) => attempt(() => {
  const stat = system.lstat(progressPath(system, lease))
  return stat?.isFile() ? stat.mtimeMs : null
})

// ── idle/<lease>.json ────────────────────────────────────────────────────────
/** Writes idle/<name> (0600) through a draft and a rename, in a folder that is this user's alone (0700). */
function writeOwn(system, name, value) {
  const state = openState(system)
  attempt(() => mkdirSync(state.path, { mode: 0o700 }))
  const folder = join(openState(system).path, 'idle')
  attempt(() => mkdirSync(folder, { mode: 0o700 }))
  const stat = lstatSync(folder)
  if (!stat.isDirectory() || stat.uid !== system.uid || (stat.mode & 0o077) !== 0) throw new Error(`${folder} must be this user's own folder (mode 0700)`)
  const draft = join(folder, `.${randomUUID()}`)
  writeFileSync(draft, JSON.stringify(value), { flag: 'wx', mode: 0o600 })
  renameSync(draft, join(folder, name))
}
/** What was kept for the lease, or null when there is none or it may not be believed. */
function readKept(lease, now, system) {
  const kept = attempt(() => JSON.parse(openState(system).read(`idle/${lease.id}.json`)?.toString() ?? 'null'))
  const floor = Math.max(EARLIEST, Number.isFinite(lease.since) ? lease.since : EARLIEST)
  const isTime = (value) => Number.isFinite(value) && value >= floor && value <= now
  return kept !== null && typeof kept === 'object' && isTime(kept.activeAt) && isTime(kept.at) ? kept : null
}

/** How long a lease has been idle. See the top of this file. keep false (status): nothing is written. */
export function idleOf(asked, given = SYSTEM, keep = true) {
  const system = full(given)
  const now = system.wall()
  const lease = withFile(asked, system)
  const table = attempt(() => (system.platform === 'darwin' ? macTable(system) : system.platform === 'linux' ? linuxTable(system) : new Map()), new Map())
  const tree = treeIn(table, lease.pid)
  // `run`'s command group (M2): its tree and its members are the work, whoever reads (H2); never the broker's process
  const group = lease.pgid !== undefined && attempt(() => notOwnGroup(lease, system)) === null
  const self = lease.pid === system.pid // read by the lease's own broker (watchOwn): its own reads and writes are not work
  const members = group ? [...table].filter(([, one]) => Number(one.fields?.[2]) === lease.pgid).map(([pid]) => pid) : []
  const work = group ? [...new Set([...treeIn(table, lease.pgid), ...members])].filter((pid) => pid !== lease.pid) : self ? tree.filter((pid) => pid !== lease.pid) : tree
  const own = attempt(() => ownCpu(lease, table, tree, work, system))
  const cpuS = own === null ? null : own + (attempt(() => containerCpu(lease, given, system)) ?? 0)
  const progress = progressOf(lease, system)
  const seen = { cpuS, progress, output: self || group ? null : attempt(() => outputOf(lease, system)), wchar: attempt(() => wcharOf(work, system)) }
  const kept = readKept(lease, now, system)
  let activeAt = kept?.activeAt ?? now
  if (kept !== null) {
    // the floor is between one reading and the next (R31); a reading that failed counts as activity
    const grew = cpuS === null || !Number.isFinite(kept.cpuS) || cpuS - kept.cpuS >= CPU_FLOOR_S
    if (grew || progress !== kept.progress || seen.output !== kept.output || (seen.wchar !== null && !(seen.wchar <= kept.wchar))) activeAt = now
  }
  if (keep) attempt(() => writeOwn(system, `${lease.id}.json`, { activeAt, at: now, ...seen }))
  return {
    idleS: Math.max(0, Math.floor((now - activeAt) / 1000)),
    cpuS: cpuS === null ? null : Math.round(cpuS * 1000) / 1000,
    progressAgeS: progress === null ? null : Math.max(0, Math.floor((now - progress) / 1000)),
  }
}

/** The lease as given, with the command group and stack its file records now (written after the grant). */
function withFile(lease, system) {
  const now = attempt(() => leaseNow(lease.id, system))
  if (now?.id !== lease.id || now.pid !== lease.pid || now.start !== lease.start) return lease
  return { ...lease, ...Object.fromEntries(['pgid', 'pgidStart', 'stack'].filter((key) => now[key] !== undefined).map((key) => [key, now[key]])) }
}

// ── review ───────────────────────────────────────────────────────────────────
const minutes = (value, otherwise) => (Number.isFinite(value) && value > 0 ? value : otherwise)
/** What to report or stop. See the top of this file. */
export function review(snapshot, settings, given = SYSTEM) {
  const leases = Array.isArray(snapshot?.leases) ? snapshot.leases : []
  return leases.flatMap((lease) => marksOf(lease, settings, given, snapshot.readOnly !== true).map(({ mark, ...action }) => action))
}
/** The actions of one lease, each with its mark (report, stop or wall: the stop mark of a reported class too). */
function marksOf(lease, settings, given, keep = true) {
  const system = full(given)
  if (system.platform !== 'linux' && system.platform !== 'darwin') return []
  if (!isLease(lease) || !sameProcess(attempt(() => system.identity(lease.pid)), lease)) return []
  const broker = settings?.broker ?? {}
  const reportMin = minutes(broker.idle?.reportMin, DEFAULT_IDLE.reportMin)
  const stopMin = minutes(broker.idle?.stopMin, DEFAULT_IDLE.stopMin)
  const now = system.wall()
  const actions = []
  const { idleS } = attempt(() => idleOf(lease, given, keep), { idleS: 0 })
  const why = `idle ${Math.floor(idleS / 60)} min: no CPU, progress or output`
  if (idleS >= stopMin * 60) actions.push({ lease: lease.id, act: STOPPABLE.includes(lease.class) && system.platform === 'linux' ? 'stop' : 'report', why, mark: 'stop' })
  else if (idleS >= reportMin * 60) actions.push({ lease: lease.id, act: 'report', why, mark: 'report' })
  const wall = minutes(broker.maxWall?.[lease.class], null)
  const ageMin = Number.isFinite(lease.since) ? (now - lease.since) / 60_000 : null
  if (wall !== null && ageMin !== null && ageMin > wall) {
    actions.push({ lease: lease.id, act: 'wall', why: `running ${Math.floor(ageMin)} min: past broker.maxWall.${lease.class} (${wall} min)`, mark: 'wall' })
  }
  return actions
}

// ── watchOwn ─────────────────────────────────────────────────────────────────
/** Rule 6 for the caller's own lease, on a timer. See the top of this file. */
export function watchOwn(lease, settings, given = SYSTEM) {
  const system = full(given)
  if (!isLease(lease) || lease.pid !== system.pid) return { stop: () => {} }
  const said = new Set()
  const tell = (mark, why) => { if (!said.has(mark)) (said.add(mark), attempt(() => system.err(`${NAME}: rule 6: ${lease.class} '${safeText(lease.what)}' ${why}\n`))) }
  let [busy, over] = [false, false]
  const pass = async () => {
    if (busy || over) return
    busy = true
    try {
      const actions = marksOf(lease, settings, given)
      if (!actions.some((one) => one.mark !== 'wall')) (said.delete('report'), said.delete('stop')) // active again
      for (const one of actions) {
        if (one.act !== 'stop') { tell(one.mark, one.why); continue }
        if (said.has('stop')) continue
        const done = await stopLease(lease, given, true)
        if (done.stopped) return void (over = true)
        tell('stop', `${one.why}; not stopped: ${done.why}`)
      }
    } finally {
      busy = false
    }
  }
  const go = () => void pass().catch(() => {})
  const end = attempt(() => system.every(EVERY_MS, go), () => {})
  go()
  return { stop: () => ((over = true), attempt(() => end())) }
}

// ── signals ──────────────────────────────────────────────────────────────────
/** The caller and its parents (Linux), which are never signalled; null when they cannot be read. */
function protectedPids(system) {
  const table = attempt(() => linuxTable(system))
  if (table === null || !table.has(system.pid)) return null
  const found = new Set()
  for (let pid = system.pid; pid > 0 && !found.has(pid); pid = table.get(pid)?.parent ?? 0) found.add(pid)
  return found
}
/** The processes now in a scope's control group, as identities of this user; null when it cannot be read. */
function scopeMembers(folder, keep, system) {
  let listed
  try {
    listed = text(system, `${folder}/cgroup.procs`).split('\n').filter((one) => /^[1-9]\d*$/.test(one)).map(Number)
  } catch (error) {
    return error.code === 'ENOENT' ? [] : null // the scope has ended
  }
  return listed.map((pid) => attempt(() => system.identity(pid))).filter((one) => keep(one))
}
/** The members of a group, as identities of this user; null when they cannot be read. */
function groupOf(pgid, keep, system) {
  const listed = attempt(() => groupMembers(pgid, system))
  return listed?.is === 'read' ? listed.members.map((member) => ({ is: 'running', ...member })).filter((one) => keep(one)) : null
}
/**
 * Sends SIGTERM to each process list() gives, then waits up to 30 s for them to end and sends SIGKILL to what list()
 * still gives. list() returns identities, or null when it cannot be read (then nothing more is sent). Each process
 * is identified again right before its signal (`check`): another process with its PID is never signalled.
 */
async function end(list, check, system) {
  const send = (one, name) => {
    const again = attempt(() => system.identity(one.pid))
    if (!check(again) || again.start !== one.start || again.bootId !== one.bootId) return false
    try { return system.signal(one.pid, name), true } catch { return false }
  }
  const first = list() ?? []
  const termed = first.filter((one) => send(one, 'SIGTERM')).length
  const until = system.wall() + KILL_AFTER_MS
  let left = first
  while (left !== null && left.length > 0 && system.wall() < until) {
    await system.sleep(POLL_MS)
    left = list()
  }
  const killed = left === null || left.length === 0 ? 0 : (list() ?? []).filter((one) => send(one, 'SIGKILL')).length
  return { termed, killed }
}
/** Why the lease's `pgid` is not the group broker.mjs made for its command (M2), or null when it is: never the group
 * of the lease's own process; its leader is the one recorded (pgidStart, same boot) or gone (a group id is not used
 * again while the group has members). */
function notOwnGroup(lease, system) {
  if (!isPid(lease.pgid) || lease.pgid === lease.pid || typeof lease.pgidStart !== 'string') return 'the lease names no group of its command'
  const mine = attempt(() => system.identity(system.pid))
  if (mine?.is !== 'running' || mine.bootId !== lease.bootId) return 'the lease is from another boot'
  const leader = attempt(() => system.identity(lease.pgid))
  const same = leader?.is === 'running' && leader.bootId === lease.bootId && leader.start === lease.pgidStart && leader.group === lease.pgid
  return same || leader?.is === 'gone' ? null : 'the group is not the lease\'s now'
}
/** Whether an identity is a running process of this user that the caller may signal. */
const mayTouch = (system, keepOut) => (one) => one?.is === 'running' && one.uid === system.uid && isPid(one.pid) && !keepOut.has(one.pid)

// ── stop ─────────────────────────────────────────────────────────────────────
/** The lease file read again, or null. */
const leaseNow = (id, system) => attempt(() => JSON.parse(openState(system).read(`leases/${id}.json`)?.toString() ?? 'null'))

/** Stops an idle builder or nightly run. See the top of this file. */
export const stop = (lease, given = SYSTEM) => stopLease(lease, given, false)
/** stop(); self: the caller is the lease's own process (watchOwn), which signals its command and never itself. */
async function stopLease(lease, given, self) {
  const system = full(given)
  const no = (why) => ({ stopped: false, why })
  if (system.platform === 'darwin') return no('on macOS rule 6 only reports, until one recorded Mac run')
  if (system.platform !== 'linux') return no('rule 6 stops runs on Linux only')
  if (!isLease(lease)) return no('not a lease')
  if (!STOPPABLE.includes(lease.class)) return no(`a ${lease.class} run is only reported, never stopped`)
  const now = leaseNow(lease.id, system)
  if (!isLease(now) || now.id !== lease.id) return no('the lease is gone')
  if (!STOPPABLE.includes(now.class)) return no(`a ${now.class} run is only reported, never stopped`)
  if (now.pid !== lease.pid || now.bootId !== lease.bootId || now.start !== lease.start) return no('the lease names another process now')
  const me = attempt(() => system.identity(now.pid))
  if (!sameProcess(me, now) || me.uid !== system.uid) return no("the lease's process is not the one it recorded")
  const keepOut = protectedPids(system)
  if (keepOut === null) return no('the parents of this process cannot be read')
  if (self ? now.pid !== system.pid : keepOut.has(now.pid)) return no(self ? 'the lease is not this process\'s' : 'the lease is this process or one of its parents')
  const touch = mayTouch(system, keepOut)

  let list
  let check = touch
  let how
  if (now.scope !== undefined) {
    const folder = scopeDir(now)
    if (folder === null) return no('the lease names no scope that can be read')
    ;[list, how] = [() => scopeMembers(folder, touch, system), 'scope']
  } else if (now.pgid !== undefined && notOwnGroup(now, system) === null) { // the command's own group (M2)
    check = (one) => touch(one) && one.group === now.pgid
    ;[list, how] = [() => groupOf(now.pgid, touch, system), 'group']
  } else {
    // its process alone (self: its child processes), then for the SIGKILL its tree as it was at the SIGTERM
    const table = attempt(() => linuxTable(system))
    const known = (table === null ? [now.pid] : treeIn(table, now.pid)).map((pid) => attempt(() => system.identity(pid))).filter(touch)
    const firstOnes = known.filter((one) => (self ? table?.get(one.pid)?.parent === now.pid : one.pid === now.pid))
    let first = true
    list = () => (first ? ((first = false), firstOnes) : known.filter((one) => sameProcess(attempt(() => system.identity(one.pid)), one)))
    how = 'process'
  }
  const kept = readKept(now, system.wall(), system)
  const idleMin = kept === null ? null : Math.floor((system.wall() - kept.activeAt) / 60_000)
  try {
    writeOwn(system, `${now.id}.stopped`, { time: new Date(system.wall()).toISOString(), what: now.what, idleMin })
  } catch (error) {
    return no(`idle/${now.id}.stopped cannot be written (${safeText(error.message)})`)
  }
  const done = await end(list, check, system)
  attempt(() => unlinkSync(join(openState(system).path, 'leases', `${now.id}.json`)))
  const reason = `rule 6: idle ${idleMin ?? '?'} min; SIGTERM to its ${how}${done.killed > 0 ? `, SIGKILL to ${done.killed} after 30 s` : ''}`
  emit(system, { type: 'stop', lease: now.id, class: now.class, what: now.what, repo: now.repo, reason })
  return { stopped: true, how, ...done }
}

// ── reap ─────────────────────────────────────────────────────────────────────
/** Ends what a lease left behind. See the top of this file. */
export async function reap(lease, given = SYSTEM) {
  const system = full(given)
  const none = (why) => ({ reaped: 0, why })
  if (system.platform !== 'linux') return none('the reap runs on Linux only')
  if (!isLease(lease)) return none('not a lease')
  const keepOut = protectedPids(system)
  if (keepOut === null) return none('the parents of this process cannot be read')
  const touch = mayTouch(system, keepOut)
  let list
  let check = touch
  if (lease.scope !== undefined) {
    const folder = scopeDir(lease)
    if (folder === null) return none('the lease names no scope that can be read')
    list = () => scopeMembers(folder, touch, system)
  } else if (lease.pgid !== undefined) {
    const not = notOwnGroup(lease, system)
    if (not !== null) return none(not)
    check = (one) => touch(one) && one.group === lease.pgid
    list = () => groupOf(lease.pgid, touch, system)
  } else {
    return none('the lease has neither a scope nor a group')
  }
  const done = await end(list, check, system)
  emit(system, { type: 'reap', lease: lease.id, class: lease.class, what: lease.what, repo: lease.repo, count: done.termed })
  return { reaped: done.termed, killed: done.killed }
}
