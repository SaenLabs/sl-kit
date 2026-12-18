// broker-status.mjs: the `status` output of broker.mjs, and why a run waits.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo. Imported by broker.mjs, which
// always ships with it; it has no command line. It uses Node built-ins and starts nothing. Importing it runs nothing;
// the system argument of each function is for tests.
//
// WHY A RUN WAITS (waitReason), the first that holds:
//   `stack: <k> of <k> busy; one more needs <g> GB, <f> GB free`  broker-stacks.mjs's take() said wait (look.stack), or
//   `stack <name> is starting; a --quiet docker run starts after it`  broker.mjs's QUIET GRANT (look.stack too)
//   `<name> held by <class> '<what>'`                         a name blocks it (broker-names.mjs canTake's text; in
//                                                             the wait line blockOf's, which names a long holder)
//   `ports: <n> wanted, <m> free`                             too few ports of broker.ports are free (look.ports)
//   `memory pressure <p>%`                                    it fits, but broker-psi.mjs holdNew() holds new runs
//   `behind <class> '<what>'`                                 it fits, but waits behind the head of the queue: a final
//                                                             or release head, or one that waited PASS_MS (mayPass)
//   `<n> CPUs / <m> GB short`                                 what it lacks of its minimum
// THE FIGURE A RUN IS JUDGED BY (judgedRoom, story 114.1; broker.mjs starts it by this one rule too): the booked free
// room; with lending on (look.lentRoom, broker-caps.mjs lendRoom) and a run that starts in a scope, each part (CPUs,
// memory) whose minimum does not fit the booked figure is judged by the lent figure instead; memory whose minimum fits
// the booked figure is judged by it alone (it borrows no memory: lentMem false). Every reason above uses it.
// THE WAIT LINE (waitLine): `broker: <class> '<what>' waits <m> min: <reason> (queue <k>)`; full-check.mjs reads the
// ` (queue <k>)` tail. broker.mjs prints it when a run starts to wait, when the reason changes and every 10 minutes.
//
//   waitReason(look, system)  look: { me (the waiting entry), free ({ cpu, mem }), lentRoom (lendRoom's, or absent),
//                             blocked (canTake's answer), head (the head of the queue, or null), hold (holdNew's
//                             reason, or null), stack (take's wait), ports (broker-ports.mjs shortOf, when too few) }
//   judgedRoom(one, free, lentRoom)  { cpu, mem }: THE FIGURE A RUN IS JUDGED BY
//   fitsIn(room, one), lendsTo(head, free, lent, queue)  its minimum fits a room; the head fits only the lent room
//                             (broker.mjs); never for a `small` head with a run queued behind it
//   freeOf(others, held, limits, system)  { cpu, mem, short }: broker.mjs's FREE CPU and FREE MEMORY (moved here, 1.9.5)
//                             MEASURED USE (R13e): the use the grants and holds leave unexplained is the busy cores
//                             (system.busyCores()), whatever the one-minute load (a burst that fills the cores for 10 to
//                             20 s while the load is still low counts), not the load, which also counts runnable waiters
//                             and tasks in uninterruptible sleep (a load of 45 on 32 CPUs with 26 busy). Only where busy
//                             cores cannot be read (macOS, a failed read, no sample to pair under the lock) is the load
//                             the figure, and then only when the load per CPU passes workers.maxLoad. Measured: free
//                             = CPUs - reserve - grants - holds - max(0, busy - leases' use - holds), each lease's use
//                             (system.cpuUse, broker-caps.mjs used) at most its grant and its grant when unread, so free
//                             <= CPUs - reserve - busy always. The load path keeps 1.9.2's figure (the reserve explains
//                             use) capped at half of the CPUs less the reserve. `wait` (false under the lock) goes to busyCores
//   agedOf(me, head, leases, free, limits, now)  AGED GRANT (story 116.16): true when this look may grant `me`, the
//                             head, its CPU minimum though the measured room above does not cover it: it has waited
//                             broker.starveMinutes (2 when not set) as head, a lease is live (with none it starts at its
//                             minimum anyway), its CPU minimum fits the booking (CPUs - reserve - the live grants) and
//                             its memory minimum fits free memory as for every grant. THE CLOCK counts from the later of
//                             when this run first saw itself head (me.headSince, kept in its own process and dropped at
//                             any look where it is not head) and the `since` of the latest live aged lease. A head
//                             becomes head only once the run before it has its lease, so the next head starts its own
//                             full clock at the previous aged grant: one aged grant at a time, never a chain of them
//   busyCores(system, wait)   Linux: the CPUs busy between two samples of /proc/stat's `cpu` line (user, nice, system,
//                             irq, softirq and steal are busy; idle and iowait are not), or null. The earlier sample is
//                             the oldest one kept 5 to 30 s old in `use/machine.json` of the state folder (0600), so
//                             the figure is the MEAN over that window and one short burst does not empty the room;
//                             each read adds to it (one a second at most), so a waiting run's looks pair with no sleep.
//                             With none 5 s old: `wait` false (freeOf under the lock) pairs with the newest kept PAIR_MS
//                             old, or gives null (the load path for that look); `wait` true (the default; `status`, and
//                             broker.mjs's acquire once before its first look, outside the lock) pairs with the newest
//                             kept 1 s old or samples twice PAIR_MS apart (a short sleep, once) and keeps both samples
//   waitLine(wait, system)    wait: { class, what, since (ms), reason, place }
//   mayPass(head, now)        THE PASS RULE (story 113.3): true when a run behind this head may start before it: the
//                             head is a builder or nightly run that has waited less than PASS_MS (10 min). broker.mjs
//                             starts such a run only when its own minimum fits the free room and the head's does not
//                             (nor, with lending on, the head's lent room), and never while no lease is live
//   statusLines(snapshot, settings, system)  the lines of `broker.mjs status [<lease>]`. snapshot: broker.mjs's view
//                             ({ leases, queue, free, caps, head }) and { limits, hold, names (lines), pool
//                             (broker-stacks.mjs list(), or null), actions (broker-idle.mjs review(), or null),
//                             watchman (open incidents, or null), only (a lease id, or undefined) }
//                             After the names, a `long hold:` line per name held long (broker-names.mjs longHolds).
//                             With snapshot.lend (broker.lend, story 112.43), one line after `caps:`: `lend: on
//                             (counted by use: <n> CPUs and <m> GB free)` or `lend: off (<why>)`; a lease that
//                             borrowed ends its line with `  lent`, one granted by age with `  aged grant`. Lend on:
//                             the free line reads `free: <n> CPUs and <m> GB booked, <l> GB lent (of ...)` (114.1), and each waiting run's reason is judged
//                             by judgedRoom. A lease's line has `  stack <n>`, or `  stacks
//                             <n>,<m>,...` for one that took several (--stacks); a shared name's users are in the names
//                             lines (broker-names.mjs statusOf: `shared: <name> <k> users`)
//   progressOf(id, system)    { line, ageS } of the lease's progress file: at most READ_MAX bytes of its first line,
//                             cut to SHOWN_MAX characters and escaped; null when it is missing, a link or not this
//                             user's own
//   openIncidents(repo, system)  how many incidents of `incidents/<repo>.jsonl` are open (the last line of each id)
//   statusOf(look, limits, on, only, system)  a promise of statusLines for broker.mjs's view: it asks the modules
//                             (broker-log.mjs modules' on) for holdNew, list and review, and counts the incidents
//                             when watchman.mjs is beside broker.mjs
import { randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canTake, longHolds, statusOf as namesStatus } from './broker-names.mjs'
import { openState, safeText } from './run-ledger.mjs'

const PASS_MS = 10 * 60_000
const READ_MAX = 4096
const SHOWN_MAX = 200
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const tenth = (n) => Math.floor(n * 10 + 1e-9) / 10
const gb = (n) => String(tenth(n))
const minutes = (ms) => Math.max(0, Math.floor(ms / 60_000))
const age = (ms) => `${minutes(ms)} min`

/** THE PASS RULE. See the top of this file. */
export const mayPass = (head, now) => ['builder', 'nightly'].includes(head?.class) && Number.isFinite(head.arrival) && now - head.arrival < PASS_MS

/** THE FIGURE A RUN IS JUDGED BY. See the top of this file. */
export function judgedRoom(one, free, lentRoom) {
  const [cpu, mem] = [one?.cpu?.min <= free.cpu, one?.mem?.min <= free.mem] // each part fits the booked room
  if (one?.scoped !== true || !lentRoom || (cpu && mem)) return free
  return { cpu: cpu ? free.cpu : lentRoom.cpu, mem: mem ? free.mem : lentRoom.mem } // memory that fits: booked alone
}

/** Whether a run's minimum fits a room ({ cpu, mem }). */
export const fitsIn = (room, one) => one.cpu.min <= room.cpu && one.mem.min <= room.mem
/** True when the head fits only the lent room (judgedRoom): then broker.mjs's shift gives nothing back for it (114.1).
 * A SMALL LEAST head (`small`, broker.mjs) that is not last in the queue never borrows, so it is not lent to: the
 * give-back makes its room (final review M1). */
export const lendsTo = (head, free, lent, queue = [head]) => head !== null && lent !== null && !(head.small === true && queue.at(-1)?.id !== head.id) &&
  !fitsIn(free, head) && fitsIn(judgedRoom(head, free, lent), head)
/** broker.mjs's FREE CPU and FREE MEMORY (see its top) beside the leases `others` and the `held` CPUs. */
export function freeOf(others, held, limits, system, wait = false) {
  const [GIB, sum] = [1024 ** 3, (list, of) => list.reduce((total, one) => total + of(one), 0)]
  const cpuGranted = sum(others, (lease) => lease.cpu.grant)
  let cpu = limits.cpus - limits.reserveCpu - cpuGranted - held
  const load = system.loadavg()[0]
  const busy = attempt(() => system.busyCores?.(wait) ?? null) // MEASURED USE, whatever the load; the load where unread
  if (Number.isFinite(busy) && busy >= 0) {
    // free <= CPUs - reserve - busy: the busy cores less what the leases use (each at most its grant; its grant when
    // unread) and the holds are taken whole, the reserve explaining none of them (1.9.5 fix round, R13e-cap)
    const use = sum(others, (lease) => { const u = attempt(() => system.cpuUse?.(lease)); return Number.isFinite(u) && u >= 0 ? Math.min(u, lease.cpu.grant) : lease.cpu.grant })
    cpu -= Math.max(0, Math.ceil(busy - use - held))
  } else if (Number.isFinite(load) && load / limits.cpus > limits.maxLoad) cpu -= Math.min(Math.max(0, Math.ceil(load - cpuGranted - held - limits.reserveCpu)), Math.floor((limits.cpus - limits.reserveCpu) / 2)) // the load: capped
  const unused = (lease, used = system.memoryUse(lease)) => (Number.isFinite(used) ? Math.max(0, lease.mem.grant - used / GIB) : lease.mem.grant)
  const memory = system.memory()
  const mem = memory === null ? 0 : memory.available / GIB - limits.reserveMemGb - sum(others, unused)
  // short: what is missing below 0 (other work holds it), which a give-back must make too
  const raw = { cpu: Math.floor(cpu), mem: tenth(mem) }
  return { cpu: Math.max(0, raw.cpu), mem: Math.max(0, raw.mem), short: { cpu: Math.max(0, -raw.cpu), mem: Math.max(0, -raw.mem) } }
}

/** AGED GRANT: whether `me` may be granted its CPU minimum by age. Sets me.headSince. See the top of this file. */
export function agedOf(me, head, leases, free, limits, now) {
  const isHead = head?.id === me.id
  me.headSince = isHead ? (me.headSince ?? now) : undefined
  if (!isHead || leases.length === 0) return false
  const since = Math.max(me.headSince, ...leases.filter((one) => one.aged === true && Number.isFinite(one.since)).map((one) => one.since))
  const booking = limits.cpus - limits.reserveCpu - leases.reduce((total, one) => total + one.cpu.grant, 0)
  return now - since >= (limits.settings?.broker?.starveMinutes ?? 2) * 60_000 && me.cpu.min <= booking && me.mem.min <= free.mem
}

const [BUSY_MIN_MS, BUSY_KEEP_MS, PAIR_MS, KEPT_MAX, MEAN_MIN_MS] = [1_000, 30_000, 500, 40, 5_000]
/** /proc/stat's text: { busy, total } ticks of its `cpu` line and the CPUs it lists (`cpu<n>` lines), or null. Guest
 * time is inside user and nice already. */
export function cpuTicks(text) {
  const fields = /^cpu +(\d+(?: +\d+){7,})/m.exec(String(text))?.[1].split(/ +/).map(Number)
  if (fields === undefined) return null
  const [user, nice, sys, idle, iowait, irq, softirq, steal] = fields
  const busy = user + nice + sys + irq + softirq + steal
  const cpus = (String(text).match(/^cpu\d+ /gm) ?? []).length
  return Number.isSafeInteger(busy + idle + iowait) && cpus > 0 ? { busy, total: busy + idle + iowait, cpus } : null
}
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
/** The samples kept in use/machine.json, oldest first, each at most BUSY_KEEP_MS old and not in the future. */
function keptTicks(system, now) {
  const kept = attempt(() => JSON.parse(openState(system).read('use/machine.json')?.toString() ?? 'null'))
  const fine = (one) => Number.isFinite(one?.at) && one.at <= now && one.at >= now - BUSY_KEEP_MS && Number.isSafeInteger(one.busy) && Number.isSafeInteger(one.total)
  return Array.isArray(kept?.samples) ? kept.samples.filter(fine).sort((a, b) => a.at - b.at) : []
}
function keepTicks(system, samples) {
  const folder = join(openState(system).path, 'use')
  attempt(() => mkdirSync(folder, { mode: 0o700 }))
  const stat = lstatSync(folder)
  if (!stat.isDirectory() || stat.uid !== system.uid || (stat.mode & 0o077) !== 0) return // not this user's own folder
  const draft = join(folder, `.${randomUUID()}`)
  writeFileSync(draft, JSON.stringify({ samples: samples.slice(-KEPT_MAX) }), { flag: 'wx', mode: 0o600 })
  renameSync(draft, join(folder, 'machine.json'))
}
/** The CPUs busy now, measured (Linux), or null. See the top of this file. */
export function busyCores(system, wait = true) {
  if (system.platform !== 'linux') return null
  const read = () => ({ at: system.wall(), ...cpuTicks(system.readFile('/proc/stat').toString('latin1')) })
  return attempt(() => {
    let now = read()
    if (!(now.total > 0)) return null
    const kept = keptTicks(system, now.at)
    // no wait (under the lease lock): the newest kept PAIR_MS old, so the pair broker.mjs's acquire took before the lock
    // (both of its samples are kept) measures its first look; with none, null and the load path for this look
    let base = kept.find((one) => one.at <= now.at - MEAN_MIN_MS) ?? kept.findLast((one) => one.at <= now.at - (wait ? BUSY_MIN_MS : PAIR_MS)) ?? (wait ? undefined : null)
    let fresh = [now]
    if (base === undefined) [base, now] = [now, ((system.pause ?? pause)(PAIR_MS), read())], fresh = [base, now]
    const add = fresh.filter((one) => !(kept.at(-1)?.at > one.at - BUSY_MIN_MS)).map((one) => ({ at: one.at, busy: one.busy, total: one.total }))
    if (add.length > 0) attempt(() => keepTicks(system, [...kept, ...add]))
    if (base === null) return null
    const [busy, total] = [now.busy - base.busy, now.total - base.total]
    return total > 0 && busy >= 0 && busy <= total ? (busy / total) * now.cpus : null
  })
}

/** Why a waiting run waits. See the top of this file. */
export function waitReason(look, system) {
  const { me, blocked, head, hold, stack } = look
  const free = judgedRoom(me, look.free, look.lentRoom)
  if (typeof stack === 'string') return stack
  if (blocked && blocked.ok === false) return blocked.text
  if (typeof look.ports === 'string') return look.ports
  const fits = me.cpu.min <= free.cpu && me.mem.min <= free.mem
  if (fits && hold) return hold
  if (fits && head && head.id !== me.id) return `behind ${head.class} '${head.what}'`
  return `${Math.max(0, me.cpu.min - free.cpu)} CPUs / ${gb(Math.max(0, me.mem.min - free.mem))} GB short`
}

/** The line a waiting run prints. See the top of this file. */
export function waitLine(wait, system) {
  return safeText(`broker: ${wait.class} '${wait.what}' waits ${minutes(system.wall() - wait.since)} min: ${wait.reason} (queue ${wait.place})`)
}

/** The first line of a lease's progress file, and its age. See the top of this file. */
export function progressOf(id, system) {
  const state = attempt(() => openState(system))
  if (state === null) return null
  const folder = join(state.path, 'progress')
  const dir = lstatSync(folder, { throwIfNoEntry: false })
  if (!dir?.isDirectory() || dir.uid !== system.uid || (dir.mode & 0o077) !== 0) return null
  let fd = null
  try {
    // never a link, never a pipe that would make this wait
    fd = openSync(join(folder, `${id}.txt`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.uid !== system.uid) return null
    const bytes = Buffer.alloc(READ_MAX)
    const read = readSync(fd, bytes, 0, READ_MAX, 0)
    const line = bytes.subarray(0, read).toString('utf8').split('\n')[0].slice(0, SHOWN_MAX)
    return { line: safeText(line), ageS: Math.max(0, Math.floor((system.wall() - stat.mtimeMs) / 1000)) }
  } catch {
    return null
  } finally {
    if (fd !== null) closeSync(fd)
  }
}

/** How many incidents of the repo are open now. See the top of this file. */
export function openIncidents(repo, system) {
  const text = attempt(() => openState(system).read(`incidents/${repo}.jsonl`)?.toString() ?? '', '')
  const last = new Map()
  for (const line of text.split('\n')) {
    const value = attempt(() => JSON.parse(line))
    if (typeof value?.id === 'string' && typeof value.state === 'string') last.set(value.id, value.state)
  }
  return [...last.values()].filter((state) => state === 'open').length
}

/** When a lease should end: `ends ~HH:MM UTC` from its expected time, or `ends ?`. */
const endsOf = (lease) =>
  typeof lease.ends === 'string' && Number.isFinite(Date.parse(lease.ends)) ? `ends ${new Date(lease.ends).toISOString().slice(11, 16)} UTC` : Number.isFinite(lease.expectedS) && Number.isFinite(lease.since) ? `ends ~${new Date(lease.since + lease.expectedS * 1000).toISOString().slice(11, 16)} UTC` : 'ends ?'

function leaseLines(one, system) {
  const range = (part, unit) => `${unit === 'GB' ? gb(part.grant) : part.grant} ${unit} (${part.min}-${part.max})`
  const many = Array.isArray(one.stacks) && one.stacks.length > 1 && one.stacks.every(Number.isInteger) // --stacks <n> (113.7)
  const stack = many ? `  stacks ${one.stacks.join(',')}` : Number.isInteger(one.stack) ? `  stack ${one.stack}` : ''
  const ports = Array.isArray(one.ports) && one.ports.length > 0 && one.ports.every(Number.isSafeInteger) ? `  ports ${one.ports.join(',')}` : '' // a 1.8.3 lease has none
  const lines = [`  ${one.id}  ${one.class}  '${one.what}'  ${range(one.cpu, 'CPUs')}  ${range(one.mem, 'GB')}  pid ${one.pid}  for ${age(system.wall() - one.since)}  repo ${one.repo ?? '?'}${stack}${ports}  ${endsOf(one)}${one.lent === true ? '  lent' : ''}${one.aged === true ? '  aged grant' : ''}`]
  const progress = progressOf(one.id, system)
  if (progress !== null) lines.push(`    progress: ${progress.line} (${Math.floor(progress.ageS / 60)} min ago)`)
  return lines
}

/** The lines of `broker.mjs status [<lease>]`. See the top of this file. */
export function statusLines(snapshot, settings, system) {
  const { leases, queue, free, caps, head = null, limits = null, hold = null } = snapshot
  if (snapshot.only !== undefined) return leases.filter((one) => one.id === snapshot.only).flatMap((one) => leaseLines(one, system)).map(safeText)
  const lines = [`caps: ${caps.on ? 'on' : 'off'} (${caps.reason})`]
  const lend = snapshot.lend
  if (lend?.on === true && lend.room) lines.push(`lend: on (counted by use: ${lend.room.cpu} CPUs and ${gb(lend.room.mem)} GB free)`)
  else if (lend?.on === false) lines.push(`lend: off (${lend.reason})`)
  if (free !== null && limits !== null) {
    const load = system.loadavg()[0] / limits.cpus
    const of = `${limits.cpus} CPUs and ${gb(limits.totalGb)} GB; reserve ${limits.reserveCpu} CPUs and ${gb(limits.reserveMemGb)} GB`
    const lent = lend?.on === true && lend.room ? ` booked, ${gb(lend.room.mem)} GB lent` : ''
    lines.push(`free: ${free.cpu} CPUs and ${gb(free.mem)} GB${lent} (of ${of}; load ${Number.isFinite(load) ? load.toFixed(2) : '?'} per CPU)`)
  }
  lines.push(`leases: ${leases.length}`, ...leases.flatMap((one) => leaseLines(one, system)))
  lines.push(`queue: ${queue.length}`)
  queue.forEach((one, at) => {
    const reason = free === null ? '?' : waitReason({ me: one, free, lentRoom: lend?.on === true ? lend.room : null, blocked: canTake(one, { leases }), head, hold }, system)
    lines.push(`  ${at + 1}. ${one.id}  ${one.class}  '${one.what}'  needs ${one.cpu.min} CPUs and ${gb(one.mem.min)} GB  for ${age(system.wall() - one.arrival)}: ${reason}`)
  })
  lines.push(...(snapshot.names ?? []), ...longHolds({ leases, queue, settings, now: system.wall() }))
  if (Array.isArray(snapshot.pool)) {
    lines.push(`stacks: ${snapshot.pool.length}`)
    for (const one of snapshot.pool) {
      const lease = typeof one?.lease === 'string' ? `  lease ${one.lease}` : ''
      const idle = Number.isFinite(one?.idleMin) ? `  idle ${one.idleMin} min` : ''
      lines.push(`  stack ${one?.stack}  ${one?.repo ?? '?'}  ${one?.state ?? '?'}${lease}${idle}`)
    }
  }
  const named = new Map(leases.map((one) => [one.id, `${one.class} '${one.what}'`]))
  for (const action of Array.isArray(snapshot.actions) ? snapshot.actions : []) {
    if (action?.act !== 'report' && action?.act !== 'wall') continue // status only shows; a stop is the watchman's
    const id = typeof action.lease === 'object' ? action.lease?.id : action.lease
    lines.push(`${action.act}: ${named.get(id) ?? id} ${String(action.why ?? '').slice(0, SHOWN_MAX)}`)
  }
  if (Number.isInteger(snapshot.watchman)) lines.push(`watchman: ${snapshot.watchman} open`)
  return lines.map(safeText)
}

/** The status lines for broker.mjs's view. See the top of this file. */
export async function statusOf(look, limits, on, only, system) {
  const settings = limits?.settings ?? {}
  const repo = attempt(() => system.repo(system.cwd()).repo)
  const watchman = typeof repo === 'string' && system.exists(join(system.here(), 'watchman.mjs')) ? openIncidents(repo, system) : null
  const scopes = (look.leases ?? []).map((one) => one.scope).filter((one) => typeof one === 'string') // one at its own limit holds nothing (113.3)
  const [hold, pool] = [await on('psi', 'holdNew', settings, scopes), await on('stacks', 'list')]
  const actions = await on('idle', 'review', { leases: look.leases, queue: look.queue, free: look.free, caps: look.caps, readOnly: true }, settings) // H2
  const names = await namesStatus(look.leases, system)
  return statusLines({ ...look, limits, hold: typeof hold === 'string' ? hold : null, names, pool, actions, watchman, only }, settings, system)
}
