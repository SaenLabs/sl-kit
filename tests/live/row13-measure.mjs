/**
 * row13-measure.mjs — the broker items of proof row 13 (row13-soak.mjs), measured over every lease on the machine: the
 * scene's own (its temporary state folder) and the machine's (the broker state folder in the home folder), read only
 * from /proc, the leases' cgroups, the lease files and the broker event logs. Nothing here starts, stops or writes.
 *
 * Each sample (makeMeasure().sample(), every 10 s of the soak) reads the process table once (pid, parent, CPU ticks,
 * start, name, control group) and every lease file, and keeps:
 *   ITEM 1  per broker state folder, the sum of the live grants against the CPUs less the reserve that the broker's own
 *           `status` prints. A lease marked `lent` (CPU lending, counted by use) is summed apart and is data only.
 *   ITEM 2  per lease, its measured CPU averaged over a window of at least WINDOW_S seconds: its scope's cpu.stat
 *           usage_usec delta, plus the utime and stime (/proc/<pid>/stat) of the processes of its command's tree (from
 *           the lease's command process, `pgid`) that are outside its scope and outside every other lease's scope. A
 *           lease with no scope is measured by its whole tree. Over its grant (the larger of the window's two ends)
 *           plus MARGIN cores is a fault.
 *   ITEM 4  per lease with a scope, the processes of its command's tree outside its scope (row 14's method).
 *   DATA    machine-wide busy cores (/proc/stat) and the one-minute load; the CPU of every process outside every lease
 *           scope, by owner: `browser` (a control group of a browser's own, e.g. app-org.chromium...scope, or a
 *           Chromium process name), `agent` (a process with a `claude` program among its ancestors), `other`.
 * After the soak, grantsCheck() gives ITEM 3: each `grant` event of the soak's time in each state folder's event log,
 * against the busy cores of the latest sample at or before it (what the broker could have seen): the measured room is
 * the CPUs less the reserve less the busy cores, and a grant whose minimum (its `wait` event's `asked.cpu`, else its
 * lease file's cpu.min seen by a sample) it did not cover is a fault, unless no lease was live at the grant (its event's
 * machine.booked.cpu is 0: the broker's documented start at the minimum) or it was an aged grant (an `aged` event of
 * the lease: the queue's head granted its CPU minimum by the booking after broker.starveMinutes, kit 1.9.5).
 * JUDGED LEASES: a lease of the scene's state folder (the copy under test started it), or a machine lease whose broker
 * process (the lease's pid) runs a broker.mjs of the copy's kit version (the process-kit.lock.json beside it, or the kit
 * repo's package.json above it). Any other lease is an `other-broker lease`, listed as data with its kit version, and
 * counted in items 2, 3 and 4 as data only. Machine leases are named by class and id only.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { homedir, loadavg } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'

export const [WINDOW_S, MARGIN, NEAR_MS] = [20, 0.5, 15_000]
const read = (path) => { try { return readFileSync(path, 'latin1') } catch { return null } }
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
const bare = (path) => String(path ?? '').replace(/^\/+/, '').replace(/\/+$/, '')
const round = (n, places = 2) => (Number.isFinite(n) ? Number(n.toFixed(places)) : null)
const LEASE_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(json|wait)$/
const LEASE_SCOPE = /\/saen-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.scope(?:\/|$)/
const BROWSER_GROUP = /app-[^/]*chrom[^/]*\.scope/i
const BROWSER_NAME = /chrom|headless.shell/i
export const CLK = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).stdout?.trim()) || 100
/** The machine's broker state folder (the home folder's, never SAEN_STATE_DIR). */
export const machineState = () => join(homedir(), '.saen-kit')
/** The calling environment with no SAEN_* value: the machine's broker as a person's shell sees it. */
export const machineEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('SAEN_')))

// the cores busy since the last call, from the machine-wide counters of /proc/stat (user, nice, system, irq, softirq,
// steal; idle and iowait are not busy); null on the first call or when the file cannot be read
let lastStat = null
export function busyCores() {
  const text = read('/proc/stat') ?? ''
  const fields = /^cpu +(\d+(?: +\d+){7,})/m.exec(text)?.[1].split(/ +/).map(Number)
  if (fields === undefined) return null
  const [user, nice, sys, idle, iowait, irq, softirq, steal] = fields
  const [busy, total, cpus] = [user + nice + sys + irq + softirq + steal, user + nice + sys + idle + iowait + irq + softirq + steal, (text.match(/^cpu\d+ /gm) ?? []).length]
  const before = lastStat
  lastStat = { busy, total }
  return before === null || total <= before.total ? null : round(((busy - before.busy) / (total - before.total)) * cpus)
}

/** The broker's own CPUs and reserve, from `broker.mjs status` of `kit` run in `cwd`: { cpus, reserve, cap }, or null. */
export function brokerLimits(kit, cwd, env) {
  const ran = spawnSync(process.execPath, [join(kit, 'broker.mjs'), 'status'], { cwd, env, encoding: 'utf8', timeout: 60_000 })
  const found = /\(of (\d+) CPUs and [\d.]+ GB; reserve (\d+) CPUs/.exec(ran.stdout ?? '')
  return found === null ? null : { cpus: Number(found[1]), reserve: Number(found[2]), cap: Number(found[1]) - Number(found[2]) }
}

/** The kit version of a broker folder: the lock beside it, else the kit repo's package.json up to 3 folders above. */
export function versionAt(dir) {
  if (typeof dir !== 'string') return null
  const lock = json(read(join(dir, 'process-kit.lock.json')))
  if (typeof lock?.kitVersion === 'string') return lock.kitVersion
  for (let [at, up] = [dir, 0]; up < 4; [at, up] = [dirname(at), up + 1]) {
    const pkg = json(read(join(at, 'package.json')))
    if (pkg?.name === 'saenlabs-kit' && typeof pkg.version === 'string') return pkg.version
  }
  return null
}
/** The folder of the broker.mjs that process `pid` runs, or null (ended, or not a broker). */
function brokerDir(pid) {
  const script = (read(`/proc/${pid}/cmdline`) ?? '').split('\0').find((one) => one.endsWith('broker.mjs'))
  if (!script) return null
  let cwd = '/'
  try { cwd = readlinkSync(`/proc/${pid}/cwd`) } catch { /* ended or not ours */ }
  try { return dirname(realpathSync(resolve(cwd, script))) } catch { return null }
}

/** The lease files (.json live, .wait waiting) of a broker state folder. */
export function leaseFiles(state) {
  const dir = join(state, 'leases')
  const found = []
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const match = LEASE_FILE.exec(name)
    const value = match === null ? null : json(read(join(dir, name)))
    if (typeof value?.id === 'string') found.push({ ...value, waiting: match[2] === 'wait' })
  }
  return found
}
/** The broker events of a state folder, oldest first (the kept older file too). */
export const eventsOf = (state) => ['events.jsonl.1', 'events.jsonl'].flatMap((name) => (read(join(state, 'leases', name)) ?? '').split('\n').map(json).filter(Boolean))

/** One read of every process: { at, up (s since boot), table: pid -> { pid, ppid, ticks, start, comm, group } }. */
function processes() {
  const table = new Map()
  for (const name of readdirSync('/proc').filter((one) => /^[1-9]\d*$/.test(one))) {
    const stat = read(`/proc/${name}/stat`)
    if (stat === null) continue
    const close = stat.lastIndexOf(')')
    const field = stat.slice(close + 2).split(' ') // field[0] is stat's 3rd: ppid [1], utime [11], stime [12], start [19]
    const group = /^0::\/(.*)$/m.exec(read(`/proc/${name}/cgroup`) ?? '')?.[1]
    table.set(Number(name), { pid: Number(name), ppid: Number(field[1]), ticks: Number(field[11]) + Number(field[12]), start: Number(field[19]),
      comm: stat.slice(stat.indexOf('(') + 1, close), group: group === undefined ? null : bare(group) })
  }
  return { at: Date.now(), up: Number((read('/proc/uptime') ?? '0').split(' ')[0]), table }
}
const keyOf = (one) => `${one.pid}:${one.start}`
function treeOf(table, kids, root) {
  const tree = []
  for (const todo = table.has(root) ? [root] : [], seen = new Set(); todo.length > 0;) {
    const pid = todo.pop()
    if (seen.has(pid)) continue
    seen.add(pid), tree.push(table.get(pid)), todo.push(...(kids.get(pid) ?? []))
  }
  return tree
}
const inScope = (group, scope) => group === scope || group.startsWith(`${scope}/`)
const usageUsec = (scope) => Number(/^usage_usec (\d+)$/m.exec(read(`/sys/fs/cgroup/${scope}/cpu.stat`) ?? '')?.[1] ?? NaN)

/**
 * The measure of a soak. states: [{ name, dir, limits ({ cpus, reserve, cap }), all (true: every lease is judged) }];
 * version: the copy's kit version; label(state, lease): how a lease is named in the log.
 */
export function makeMeasure({ states, version, label }) {
  const info = new Map() // lease id -> { name, judged, version, scoped, cls }
  const mins = new Map() // lease id -> cpu.min
  const history = new Map() // lease id -> readings
  const samples = []
  const item1 = Object.fromEntries(states.map((st) => [st.name, { cap: st.limits.cap, maxBooked: 0, maxLent: 0, overSamples: 0, first: null }]))
  const item2 = { windows: 0, over: [], other: [], worst: null, worstOther: null }
  const item4 = { escaped: new Map(), other: new Map() } // lease id -> the distinct processes seen outside its scope
  const owners = { agent: [], browser: [], other: [] }
  let prev = null
  const infoOf = (st, lease) => {
    if (!info.has(lease.id)) {
      const kit = st.all ? version : versionAt(brokerDir(lease.pid))
      info.set(lease.id, { name: label(st, lease), judged: st.all || (kit !== null && kit === version), version: kit, scoped: typeof lease.scope === 'string', cls: lease.class })
    }
    return info.get(lease.id)
  }

  function sample() {
    const snap = processes()
    const kids = new Map()
    for (const one of snap.table.values()) (kids.get(one.ppid) ?? kids.set(one.ppid, []).get(one.ppid)).push(one.pid)
    samples.push({ at: snap.at, busy: busyCores(), load: loadavg()[0] })
    for (const st of states) {
      const all = leaseFiles(st.dir)
      for (const one of all) if (Number.isFinite(one.cpu?.min)) mins.set(one.id, one.cpu.min)
      const live = all.filter((one) => !one.waiting && Number.isFinite(one.cpu?.grant))
      const [booked, lent] = [live.filter((one) => one.lent !== true), live.filter((one) => one.lent === true)].map((list) => list.reduce((sum, one) => sum + one.cpu.grant, 0))
      const one1 = item1[st.name]
      Object.assign(one1, { maxBooked: Math.max(one1.maxBooked, booked), maxLent: Math.max(one1.maxLent, lent) })
      if (booked > st.limits.cap) (one1.overSamples += 1, (one1.first ??= `${booked} CPUs granted at ${new Date(snap.at).toISOString().slice(11, 19)}`))
      for (const lease of live) leaseSample(st, lease, snap, kids)
    }
    outside(snap)
    prev = snap
  }

  function leaseSample(st, lease, snap, kids) {
    const one = infoOf(st, lease)
    const scope = one.scoped ? bare(lease.scope) : null
    const root = Number.isSafeInteger(lease.pgid) && lease.pgid > 1 ? lease.pgid : null
    const tree = root === null ? [] : treeOf(snap.table, kids, root)
    // counted beside the scope: outside it (or all of it, with no scope), and never in another lease's scope
    const counted = tree.filter((p) => p.group !== null && !LEASE_SCOPE.test(`/${p.group}`) && (scope === null || !inScope(p.group, scope)))
    const reading = { at: snap.at, up: snap.up, usec: scope === null ? 0 : usageUsec(scope), ticks: new Map(tree.map((p) => [keyOf(p), p.ticks])), grant: lease.cpu.grant }
    const kept = [...(history.get(lease.id) ?? []).filter((r) => snap.at - r.at <= 90_000), reading]
    history.set(lease.id, kept)
    if (scope !== null && counted.length > 0) {
      const into = one.judged ? item4.escaped : item4.other
      const keys = into.get(lease.id) ?? new Set()
      for (const p of counted) keys.add(keyOf(p))
      into.set(lease.id, keys)
    }
    const base = kept.findLast((r) => snap.at - r.at >= WINDOW_S * 1000)
    if (base === undefined || !Number.isFinite(reading.usec) || !Number.isFinite(base.usec)) return
    const seconds = (snap.at - base.at) / 1000
    let ticks = 0
    for (const p of counted) {
      const then = base.ticks.get(keyOf(p))
      if (then !== undefined) ticks += p.ticks - then
      else if (p.start / CLK >= base.up) ticks += p.ticks // born inside the window
    }
    const cores = (reading.usec - base.usec) / 1e6 / seconds + ticks / CLK / seconds
    const limit = Math.max(base.grant, reading.grant) + MARGIN
    const row = { lease: one.name, cores: round(cores), grant: reading.grant, over: cores - limit, windowS: round(seconds, 0), at: new Date(snap.at).toISOString().slice(11, 19) }
    if (one.judged) {
      item2.windows += 1
      if (item2.worst === null || row.over > item2.worst.over) item2.worst = row
      if (cores > limit) item2.over.push(row)
    } else {
      if (item2.worstOther === null || row.over > item2.worstOther.over) item2.worstOther = { ...row, kit: one.version ?? 'unknown' }
      if (cores > limit) item2.other.push(row)
    }
  }

  // the CPU of the processes outside every lease scope since the last sample, by owner
  function outside(snap) {
    if (prev === null) return
    const seconds = (snap.at - prev.at) / 1000
    const agentOf = new Map()
    const hasAgent = (pid, depth = 0) => {
      if (agentOf.has(pid)) return agentOf.get(pid)
      const p = snap.table.get(pid)
      const got = p !== undefined && depth < 64 && (p.comm === 'claude' || (p.ppid > 1 && hasAgent(p.ppid, depth + 1)))
      agentOf.set(pid, got)
      return got
    }
    const sums = { agent: 0, browser: 0, other: 0 }
    for (const p of snap.table.values()) {
      if (p.group === null || LEASE_SCOPE.test(`/${p.group}`)) continue
      const before = prev.table.get(p.pid)
      const ticks = before !== undefined && before.start === p.start ? p.ticks - before.ticks : p.start / CLK >= prev.up ? p.ticks : 0
      const owner = BROWSER_GROUP.test(p.group) || BROWSER_NAME.test(p.comm) ? 'browser' : hasAgent(p.pid) ? 'agent' : 'other'
      sums[owner] += ticks / CLK / seconds
    }
    for (const owner of Object.keys(sums)) owners[owner].push(sums[owner])
  }

  /** ITEM 3 over the grants logged from t0 to t1 (ms). */
  function grantsCheck(t0, t1) {
    const rows = []
    for (const st of states) {
      const evs = eventsOf(st.dir)
      const asked = new Map(evs.filter((one) => one.type === 'wait' && Number.isFinite(one.asked?.cpu)).map((one) => [one.lease, one.asked.cpu]))
      const aged = new Set(evs.filter((one) => one.type === 'aged').map((one) => one.lease)) // the broker's AGED GRANT (1.9.5)
      for (const grant of evs.filter((one) => one.type === 'grant' && Date.parse(one.time) >= t0 && Date.parse(one.time) <= t1)) {
        const at = Date.parse(grant.time)
        const seen = samples.filter((one) => one.at <= at + 1000 && Number.isFinite(one.busy))
        const near = seen.at(-1) !== undefined && at - seen.at(-1).at <= NEAR_MS ? seen.at(-1) : samples.filter((one) => Number.isFinite(one.busy)).reduce((top, one) => (top === null || Math.abs(one.at - at) < Math.abs(top.at - at) ? one : top), null)
        const one = info.get(grant.lease)
        const min = asked.get(grant.lease) ?? mins.get(grant.lease) ?? null
        const room = near === null ? null : round(st.limits.cpus - st.limits.reserve - near.busy)
        const name = st.all ? `'${grant.what}'` : `${grant.class} ${String(grant.lease).slice(0, 8)}`
        rows.push({ name, at: grant.time.slice(11, 19), min, grant: grant.booked?.cpu ?? null, room, busy: near?.busy ?? null, lent: grant.lent === true, noLease: grant.machine?.booked?.cpu === 0,
          aged: aged.has(grant.lease), judged: st.all || one?.judged === true, kit: st.all ? version : one?.version ?? 'unknown' })
      }
    }
    const fault = (row) => !row.noLease && !row.aged && row.min !== null && row.room !== null && row.room < row.min
    const [judged, other] = [rows.filter((row) => row.judged), rows.filter((row) => !row.judged)]
    return { grants: judged.length, faults: judged.filter(fault), unknownMin: judged.filter((row) => row.min === null || row.room === null).length,
      noLease: judged.filter((row) => row.noLease).length, aged: judged.filter((row) => row.aged).length, otherGrants: other.length, otherFaults: other.filter(fault) }
  }

  /** The figures of the soak so far. */
  function figures(t0, t1) {
    const g3 = grantsCheck(t0, t1)
    const stats = (list) => (list.length === 0 ? 'none' : `max ${round(Math.max(...list))}, mean ${round(list.reduce((a, b) => a + b, 0) / list.length)}`)
    const busy = samples.map((one) => one.busy).filter(Number.isFinite)
    const others = [...info.entries()].filter(([, one]) => !one.judged)
    const row = (one) => (one === null ? 'none' : `${one.lease} ${one.cores} cores on a grant of ${one.grant} (${one.windowS} s to ${one.at}${one.kit ? `, kit ${one.kit}` : ''})`)
    return {
      item1Grants: Object.entries(item1).map(([name, one]) => `${name}: max ${one.maxBooked} of ${one.cap} booked (lent apart: max ${one.maxLent}), over in ${one.overSamples} samples${one.first ? ` (first ${one.first})` : ''}`).join('; '),
      item1Over: Object.values(item1).reduce((sum, one) => sum + one.overSamples, 0),
      item2Windows: item2.windows,
      item2Over: item2.over.length,
      item2Worst: row(item2.worst),
      item2FirstOver: item2.over.length === 0 ? 'none' : row(item2.over[0]),
      item3Grants: g3.grants,
      item3Faults: g3.faults.length,
      item3FirstFault: g3.faults.length === 0 ? 'none' : `${g3.faults[0].name} at ${g3.faults[0].at}: least ${g3.faults[0].min}, measured room ${g3.faults[0].room} (busy ${g3.faults[0].busy})`,
      item3UnknownMin: g3.unknownMin,
      item3NoLeaseStarts: g3.noLease,
      item4Escaped: [...item4.escaped.values()].reduce((sum, keys) => sum + keys.size, 0),
      item4Leases: [...item4.escaped.keys()].map((id) => info.get(id)?.name ?? id.slice(0, 8)).join(', ') || 'none',
      otherBrokerLeases: others.map(([id, one]) => `${one.cls} ${id.slice(0, 8)} (kit ${one.version ?? 'unknown'}, ${item4.other.get(id)?.size ?? 0} processes outside its scope)`).join(', ') || 'none',
      otherBrokerItem2Over: item2.other.length,
      otherBrokerItem2Worst: row(item2.worstOther),
      otherBrokerItem3: `${g3.otherFaults.length} of ${g3.otherGrants} grants not covered`,
      busyCoresMax: busy.length === 0 ? null : round(Math.max(...busy)),
      loadMax: round(Math.max(...samples.map((one) => one.load))),
      outsideAgentCores: stats(owners.agent),
      outsideBrowserCores: stats(owners.browser),
      outsideOtherCores: stats(owners.other),
      measureSamples: samples.length,
    }
  }
  return { sample, grantsCheck, figures, samples }
}
