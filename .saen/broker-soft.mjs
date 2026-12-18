// broker-soft.mjs: soft CPU limits on macOS. A lease whose command uses more CPU than it was granted gets its priority
// lowered (its processes reniced) and is reported.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Loaded by broker-run.mjs (the
// `run` of a lease) on macOS only, by name beside broker.mjs (broker-log.mjs optional): a copy without this file runs
// as before. It has no command line. It uses Node built-ins only and starts only /bin/ps and /usr/bin/renice, from lists
// of arguments and never through a shell. Importing it runs nothing; the system argument of each function is for tests.
//
// WHY. macOS has no cgroups: no hard CPU or memory limit per run exists there (Linux keeps its scope caps, and this
// watch never starts on Linux). What a user can do on macOS is raise a process's nice value; lowering it back needs
// root. So a run that went over its grant keeps its lowered priority until it ends: the kit never tries to lower it
// back, and the event says so (`restored: false`). Never a kill, never a signal of any kind.
// WHAT IT DOES NOT DO. It lowers a run's priority and reports it; it does not cap the run. Nice 10 changes nothing while
// cores are idle: it only gives way when another process wants the CPU. A process that calls setsid (or setpgid) leaves
// the command's process group: it is neither sampled nor reniced. %cpu is a decayed average, so short-lived children
// are mostly missed and a burst shows late. A process already at nice 10 or more is left as it is.
//
//   sample(system)                     The processes as `/bin/ps -A -ww -o pid= -o ppid= -o pgid= -o nice= -o %cpu=
//                                      -o lstart=` gives them (LC_ALL=C, TZ=UTC): [{ pid, ppid, pgid, nice, cpu, start,
//                                      startS }] (cpu: %cpu / 100, cores; on macOS %cpu is a decayed average and can pass
//                                      100 for a process on more than one core), or null when ps is missing or fails.
//                                      A row of another shape is skipped.
//   membersOf(rows, root, system)      root: { pid, start } of the command's group (broker-log.mjs runCommand's pgid and
//                                      pgidStart, the leader's lstart). The rows of that group, only while its leader is
//                                      still there with that same start (a group number used again is another group),
//                                      and only those that did not start before the group was made (a PID used again);
//                                      never the broker itself (system.pid) nor any of its parents. [] otherwise.
//   watchSoft(lease, rootOf, system)   THE WATCH. On macOS (system.platform 'darwin') a sample every EVERY_MS. A sample
//                                      whose group uses over its grant (lease.cpu.grant, the CPUs it was granted) +
//                                      MARGIN starts or continues a streak over; one at or under it, or a sample that
//                                      cannot be read or finds no member, ends it, and so does a gap of over two EVERY_MS
//                                      (the Mac slept, the broker was suspended). The streak starts at its first sample
//                                      over; once it is OVER_MS long from that sample, each
//                                      member whose nice is below NICE is reniced to NICE (`/usr/bin/renice 10 -p
//                                      <pid>`, one process at a time) and ONE `soft-limit` event is logged: { lease,
//                                      class, what, repo, usedCpu, grant, overSince, overS, reniced, failed,
//                                      restored: false, reason }; one line on stderr. After that, a process that joins
//                                      the group later is reniced too, with no second event. Returns { stop() }; on
//                                      another platform, or for a lease with no CPU grant, a no-op. Its timer never
//                                      keeps the process alive; it is stopped with the lease (broker-run.mjs).
// The watchman (watchman-rules.mjs measureFindings, rule `soft-limit`) lists a live lease whose `soft-limit` event is
// 10 minutes old or more as a lead item (reniced N min ago, what it used then, its grant), until the lease ends; it
// reads the events through watchman-checks.mjs measures, and no watchman file imports this one.
import { spawnSync } from 'node:child_process'
import process from 'node:process'
import { SYSTEM as LEDGER_SYSTEM, safeText } from './run-ledger.mjs'

const NAME = 'broker'
export const EVERY_MS = 5_000
export const OVER_MS = 30_000
export const MARGIN = 0.5
export const NICE = 10
const TOOL_MS = 5_000
const PS = ['-A', '-ww', '-o', 'pid=', '-o', 'ppid=', '-o', 'pgid=', '-o', 'nice=', '-o', '%cpu=', '-o', 'lstart=']
const ROW = /^ *(\d+) +(\d+) +(\d+) +(-?\d+) +(\d+(?:\.\d+)?) +([A-Z][a-z]{2} ([A-Z][a-z]{2}) +(\d{1,2}) (\d\d):(\d\d):(\d\d) (\d{4})) *$/
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const REASON = 'an unprivileged user cannot lower a nice value back: the run keeps it until it ends'
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isPid = (value) => Number.isSafeInteger(value) && value > 1 && value < 2 ** 31
const tenth = (n) => Math.round(n * 10) / 10

/** What this file needs. A test passes its own. */
export const SYSTEM = Object.freeze({
  platform: process.platform,
  pid: process.pid,
  /** ps's text, or null when it is missing or fails (run-ledger.mjs's tool: LC_ALL=C, TZ=UTC, a time limit). */
  ps: () => LEDGER_SYSTEM.tool('/bin/ps', PS)?.text ?? null,
  /** Sets one process's nice value: { ok } or { ok: false, why }. */
  renice: (pid, value) => {
    const ran = spawnSync('/usr/bin/renice', [String(value), '-p', String(pid)], { env: { LC_ALL: 'C' }, stdio: ['ignore', 'ignore', 'pipe'], timeout: TOOL_MS, encoding: 'latin1', shell: false })
    return ran.error || ran.status !== 0 ? { ok: false, why: ran.error?.code ?? (String(ran.stderr ?? '').trim().split('\n')[0] || `exit ${ran.status}`) } : { ok: true }
  },
  now: () => Date.now(),
  err: (text) => process.stderr.write(text),
  log: () => {},
  every: (ms, fn) => { const timer = setInterval(fn, ms); timer.unref?.(); return () => clearInterval(timer) },
})
const full = (system) => (system === SYSTEM ? SYSTEM : { ...SYSTEM, ...system })

/** ps's lstart (`Fri Dec 18 18:09:34 2026`, UTC) as seconds, or null. */
function startSeconds(match) {
  const month = MONTHS.indexOf(match[7])
  if (month < 0) return null
  const ms = Date.UTC(Number(match[12]), month, Number(match[8]), Number(match[9]), Number(match[10]), Number(match[11]))
  return Number.isFinite(ms) ? ms / 1000 : null
}

/** The processes as ps gives them, or null. See the top of this file. */
export function sample(given = SYSTEM) {
  const system = full(given)
  const text = attempt(() => system.ps())
  if (typeof text !== 'string') return null
  const rows = []
  for (const line of text.split('\n')) {
    const match = ROW.exec(line)
    if (match === null) continue
    const [pid, ppid, pgid, nice] = match.slice(1, 5).map(Number)
    const startS = startSeconds(match)
    if (startS !== null) rows.push({ pid, ppid, pgid, nice, cpu: Number(match[5]) / 100, start: match[6], startS })
  }
  return rows
}

/** The members of the command's group. See the top of this file. */
export function membersOf(rows, root, given = SYSTEM) {
  const system = full(given)
  const group = root?.pid
  if (!Array.isArray(rows) || !isPid(group) || typeof root.start !== 'string') return []
  const leader = rows.find((one) => one.pid === group)
  if (leader === undefined || leader.pgid !== group || leader.start !== root.start) return [] // ended, or another group now
  const byPid = new Map(rows.map((one) => [one.pid, one]))
  const own = new Set()
  for (let pid = system.pid; isPid(pid) && !own.has(pid); pid = byPid.get(pid)?.ppid) own.add(pid) // the broker, its parents
  return rows.filter((one) => one.pgid === group && one.startS >= leader.startS && !own.has(one.pid))
}

/** The watch of a lease's CPU on macOS. See the top of this file. */
export function watchSoft(lease, rootOf, given = SYSTEM) {
  const system = full(given)
  const grant = Number(lease?.cpu?.grant)
  if (system.platform !== 'darwin' || !(grant > 0)) return { stop: () => {} }
  let [last, since, slowed, over, unread] = [system.now(), null, false, false, false]
  const done = new Set() // `<pid>@<start>` of each process reniced (or tried): never twice
  const slow = (members) => {
    let [reniced, failed] = [0, 0]
    for (const one of members) {
      const key = `${one.pid}@${one.start}`
      if (done.has(key) || one.nice >= NICE) continue
      done.add(key)
      if (attempt(() => system.renice(one.pid, NICE))?.ok === true) reniced += 1
      else failed += 1
    }
    return { reniced, failed }
  }
  const pass = () => {
    if (over) return
    const now = system.now()
    const before = last
    last = now
    const root = attempt(rootOf)
    const rows = root === null || root === undefined ? [] : sample(system)
    if (rows === null && !unread) (unread = true, attempt(() => system.err(`${NAME}: /bin/ps could not be read, so this run's CPU is not watched (soft limit, macOS) while it cannot; the run goes on\n`)))
    const members = membersOf(rows, root, system)
    if (members.length === 0) return void (since = null) // not running yet, ended, or unread: no event
    if (slowed) return void slow(members) // a process that joined the group later
    const used = members.reduce((sum, one) => sum + one.cpu, 0)
    if (used <= grant + MARGIN || now - before > 2 * EVERY_MS) since = null // under, or a gap (sleep, a suspended broker): a new streak
    if (used <= grant + MARGIN) return
    since ??= now // the streak starts at its first sample over: OVER_MS counts from there
    if (now - since < OVER_MS) return
    slowed = true
    const { reniced, failed } = slow(members)
    const overS = Math.round((now - since) / 1000)
    attempt(() => system.log({ type: 'soft-limit', lease: lease.id, class: lease.class, what: lease.what, ...(lease.repo ? { repo: lease.repo } : {}), usedCpu: tenth(used), grant, overSince: new Date(since).toISOString(), overS, reniced, failed, restored: false, reason: REASON }))
    attempt(() => system.err(`${NAME}: ${lease.class} '${safeText(String(lease.what)).slice(0, 200)}' used ${tenth(used)} CPUs for ${overS} s, over its grant of ${grant}: ${reniced} of its processes now run at nice ${NICE} until it ends${failed > 0 ? ` (${failed} could not be reniced)` : ''} (soft limit, macOS)\n`))
  }
  const go = () => attempt(pass)
  const end = attempt(() => system.every(EVERY_MS, go), () => {})
  go()
  return {
    stop: () => {
      if (over) return
      over = true
      attempt(() => end())
    },
  }
}
