// shard-demand.mjs: whether a full run's shards were starved for CPU, measured from its cgroup's CPU pressure while it
// ran, what each shard would use when it is not starved, and the shard count that fits the grant.
//
// Part of the process kit (core layer): identical in every repo, not edited in a repo.
// It uses Node built-ins and the kit's scripts beside it. It starts only git, from a list of arguments (the commit's
// settings file). It writes only its store in the state
// folder. Importing it runs nothing; it has no command line; the system argument of each function is for tests.
// full-check-results.mjs calls it (envOf starts the watch, closeRun ends it); full-check-plan.mjs reads the suggestion.
//
// THE WATCH (watch): from when the command starts, every 5 s (and once at the end) the runner reads the run's cgroup
// (broker-caps.mjs cgroupOf: the lease's scope; a full run inside a `broker.mjs run` lease is in that lease's scope;
// its own lease has none, and then it is the runner's own cgroup, whose name the report gives): `cpu.pressure` "some"
// total, `cpu.stat` nr_throttled, nr_periods, usage_usec and throttled_usec, the CPU-seconds of the lease's work (cpuSecondsOf) and the lease's
// grant now (broker.mjs grantOf: a give-back or take-back is followed; the grant counted is its mean over the run).
// NOT MEASURED, with the reason and nothing guessed: not Linux (macOS), no lease, live caps off (broker.mjs status), a
// cgroup that cannot be read, or fewer than two readings a second or more apart.
//
// THE END REPORT (afterRun, its `cpu` lines in the run's result, printed by wait and status), for a run whose runner
// wrote its times file (its shards); a run with none gets no report:
//   cpu: starved <p>% of <m> min (pressure "some" of <cgroup>, one figure for all shards), throttled <t> of <n>
//     periods; grant <g> CPUs
//   cpu: oversubscribed: the shards waited for CPU over 20% of the run     when the starved share is over 20%
//   cpu: containers labelled saen.lease are not counted                     (their CPU is outside the cgroup)
//   shards: suggested <k> (grant <g> CPUs / <d> CPUs a shard); the next full run gets SAEN_SHARDS_SUGGESTED
//   (the parenthesis reads `throttled time of <cgroup>, beside pressure "some" <q>%, ...` when the throttled share is the larger)
// starved share = the larger of two: the pressure "some" time over the wall time, and the throttled time over the CPU
// time the shards wanted (throttled_usec / (usage_usec + throttled_usec), both of cpu.stat). Under a CPU quota "some"
// counts only part of the throttled time (8 busy loops on a 4-CPU quota: "some" 30% of the wall time, throttled_usec
// as much as usage_usec, so a share of 50%); throttled_usec sums each CPU's throttled time, so it is the waiting of
// one shard a CPU and never more than that. DEMAND of a shard (from the runner's times file,
// file-times.mjs): its cpuSeconds (the sum of its files'; when a shard's files have none, the run's CPU-seconds over the
// shard count) over its unstarved time (its real time x (1 - the starved share)); suggested = floor(grant / the median
// demand x 1.02), from 1 to MAX_SHARDS (16, full-check-plan.mjs): a fit within 2% counts, the measure's own noise (the
// scope's other processes, start-up; 8 shards on a 4-CPU quota read 1.00 to 1.01 CPUs a shard, and floor(4 / 1.005) is 3). A run starved over 95% of its time
// gives no suggestion and says why.
//
// THE STORE: `shard-demand/<repo id>/<machine id>.jsonl` in the state folder (ids as file-times.mjs has them), one line a
// suggestion: { v: 1, time, run, commit, verifyPr (the sha256 of the commit's commands.verifyPr), grant, share, demand,
// suggested }. The next full run whose commands.verifyPr has the same sha256 gets SAEN_SHARDS_SUGGESTED (the newest),
// and the plan line names it.
//
// Exports: MAX_SHARDS, EVERY_MS, watch, readingOf, measureOf, demandOf, reportLines, afterRun, linesOf (the lines wait
// and status print), suggestedFor, planNote.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { cgroupOf, cpuSecondsOf } from './broker-caps.mjs'
import { grantOf, snapshot } from './broker.mjs'
import { machineId, machineOf, readTimes, SYSTEM as TIMES_SYSTEM, TIMES_FILE } from './file-times.mjs'
import { gitEnv, SAFE_GIT } from './opt-in.mjs'
import { appendLine, openState, repoPath, safeText } from './run-ledger.mjs'

export const MAX_SHARDS = 16 // full-check-plan.mjs's; a test holds them equal
export const EVERY_MS = 5_000
const OVER = 0.2
const MOSTLY = 0.95
const FIT = 1.02
const NAME = 'shard-demand'
const WATCHES = new Map() // the run folder -> its watch
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const attempt = (fn, otherwise = null) => { try { return fn() } catch { return otherwise } }
const isNumber = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0
const min = (seconds) => `${(seconds / 60).toFixed(1)} min`
const median = (list) => {
  const sorted = [...list].sort((a, b) => a - b)
  const half = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2
}

/** One reading of the lease's cgroup: { at, cgroup, someUs, throttled, periods, usageUs, throttledUs, cpuS, grant }, or null. */
export function readingOf(entry, grant, system) {
  const dir = cgroupOf(entry, system)
  if (dir === null) return null
  const [stat, psi] = ['cpu.stat', 'cpu.pressure'].map((name) => attempt(() => system.readFile(`${dir}/${name}`).toString('latin1'), ''))
  const field = (key) => Number(new RegExp(`^${key} (\\d+)$`, 'm').exec(stat)?.[1] ?? Number.NaN)
  const someUs = Number(/^some\b.*\btotal=(\d+)\s*$/m.exec(psi)?.[1] ?? Number.NaN)
  if (!isNumber(someUs)) return null
  return { at: system.wall(), cgroup: dir.split('/').at(-1), someUs, throttled: field('nr_throttled'), periods: field('nr_periods'),
    usageUs: field('usage_usec'), throttledUs: field('throttled_usec'), cpuS: cpuSecondsOf(entry, system), grant }
}

/**
 * THE WATCH of a run: starts it and returns SAEN_SHARDS_SUGGESTED for the command when the store holds one for this
 * commit's commands.verifyPr ({} else). lease: full-check.mjs's (null without one); dir: the run's folder.
 */
export function watch(lease, dir, top, commit, system) {
  if (top === undefined || dir === undefined) return {}
  const own = { why: null, readings: [], grantS: 0, stop: () => {} }
  WATCHES.set(dir, own)
  if (system.platform !== 'linux') own.why = 'not Linux'
  else if (lease === null || lease === undefined) own.why = 'no lease (SAEN_BROKER=off, or the broker refused)'
  else {
    const view = attempt(() => (system.leaseView ?? snapshot)(system)) // a test's own view through its system
    const entry = view?.leases?.find((one) => one.id === lease.id) ?? (lease.within ? null : lease)
    if (view?.caps?.on !== true) own.why = `live caps are off${view?.caps?.reason ? ` (${safeText(view.caps.reason).slice(0, 120)})` : ''}`
    else if (entry === null) own.why = `the lease ${lease.id} cannot be read`
    else {
      own.tick = () => {
        // leaseGrant: a test's. A grant that cannot be read keeps the last one read, else the lease's
        const grant = attempt(() => (system.leaseGrant ?? grantOf)(lease.id, system)?.cpu) ?? own.readings.at(-1)?.grant ?? lease.cpu?.grant ?? null
        const reading = readingOf(entry, grant, system)
        if (reading === null) return
        const last = own.readings.at(-1)
        if (last !== undefined && isNumber(last.grant)) own.grantS += (last.grant * (reading.at - last.at)) / 1000
        own.readings = last === undefined ? [reading] : [own.readings[0], reading] // the first and the newest
      }
      own.tick()
      own.stop = (system.every ?? ((ms, fn, timer = setInterval(fn, ms)) => (timer.unref?.(), () => clearInterval(timer))))(EVERY_MS, () => attempt(own.tick))
    }
  }
  const found = attempt(() => suggestedFor(top, commit, system))
  return found === null ? {} : { SAEN_SHARDS_SUGGESTED: String(found.suggested) }
}

/** The run's measure from the first and the newest reading: { cgroup, wallS, share, pressure, held, throttled, periods, cpuS,
 * grant } or { why }. share: the larger of pressure (the "some" share) and held (the throttled share); see the top. */
export function measureOf(own) {
  if (own.why) return { why: own.why }
  const [first, last] = [own.readings[0], own.readings.at(-1)]
  if (first === undefined) return { why: 'the run\'s cgroup cannot be read' }
  const wallS = (last.at - first.at) / 1000
  if (own.readings.length < 2 || wallS < 1) return { why: 'fewer than two readings a second apart' }
  const delta = (key) => (isNumber(first[key]) && isNumber(last[key]) && last[key] >= first[key] ? last[key] - first[key] : null)
  const pressure = Math.min(1, delta('someUs') / 1e6 / wallS)
  const [usage, waited] = [delta('usageUs'), delta('throttledUs')]
  const held = isNumber(usage) && isNumber(waited) && usage + waited > 0 ? waited / (usage + waited) : 0
  return { cgroup: last.cgroup, wallS, share: Math.max(pressure, held), pressure, held, throttled: delta('throttled'), periods: delta('periods'),
    cpuS: delta('cpuS'), grant: own.grantS > 0 ? own.grantS / wallS : last.grant }
}

/** DEMAND: { demand, suggested } or { why }. lines: the runner's times lines (file-times.mjs readTimes). */
export function demandOf(measure, lines) {
  if (measure.why) return { why: measure.why }
  if (!isNumber(measure.grant) || measure.grant <= 0) return { why: 'the grant is not known' }
  if (lines.length === 0) return { why: 'the runner wrote no times (SAEN_TIMES_FILE), so its shards are not known' }
  if (1 - measure.share < 1 - MOSTLY) return { why: `the shards were starved over ${MOSTLY * 100}% of the run: their demand is not measured` }
  const shards = new Map()
  for (const one of lines) {
    const shard = shards.get(one.shard) ?? { real: 0, cpu: 0, known: true }
    shard.real += one.seconds
    if (isNumber(one.cpuSeconds)) shard.cpu += one.cpuSeconds
    else shard.known = false
    shards.set(one.shard, shard)
  }
  const each = isNumber(measure.cpuS) ? measure.cpuS / shards.size : null
  const demands = [...shards.values()].map((s) => {
    const cpu = s.known ? s.cpu : each
    const unstarved = s.real * (1 - measure.share)
    return isNumber(cpu) && unstarved > 0 ? cpu / unstarved : null
  }).filter((d) => d !== null && d > 0)
  if (demands.length === 0) return { why: 'no shard has a CPU time and a real time' }
  const demand = median(demands)
  return { demand, suggested: Math.max(1, Math.min(MAX_SHARDS, Math.floor((measure.grant / demand) * FIT + 1e-9))) }
}

const cpus = (n) => `${Math.round(n * 100) / 100} CPUs`

/** THE END REPORT's lines. */
export function reportLines(measure, demand) {
  if (measure.why) return [`cpu: starvation not measured (${measure.why})`]
  const source = Math.round(measure.held * 100) > Math.round(measure.pressure * 100) ? `throttled time of ${measure.cgroup}, beside pressure "some" ${Math.round(measure.pressure * 100)}%` : `pressure "some" of ${measure.cgroup}`
  const lines = [`cpu: starved ${Math.round(measure.share * 100)}% of ${min(measure.wallS)} (${source}, one figure for all shards), throttled ${measure.throttled ?? '?'} of ${measure.periods ?? '?'} periods; grant ${cpus(measure.grant)}`]
  if (measure.share > OVER) lines.push('cpu: oversubscribed: the shards waited for CPU over 20% of the run')
  lines.push('cpu: containers labelled saen.lease are not counted')
  lines.push(demand.why ? `shards: no suggestion (${demand.why})`
    : `shards: suggested ${demand.suggested} (grant ${cpus(measure.grant)} / ${cpus(demand.demand)} a shard); the next full run gets SAEN_SHARDS_SUGGESTED`)
  return lines.map((line) => safeText(line))
}

/** The store's file name for the repo at `top` on this machine. */
function storeName(top, system) {
  const repo = repoPath(top)
  if (repo.is !== 'read') throw new Error("the repo's path cannot be read")
  return `${NAME}/${sha256(repo.path)}/${machineId(machineOf({ ...TIMES_SYSTEM, ...system }))}.jsonl`
}
/** The commit's commands.verifyPr, as its committed `.saen/process.json` has it (opt-in.mjs does not keep it), or null. */
const verifyOf = (top, commit) => attempt(() => {
  if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(commit)) return null
  const shown = spawnSync('git', [...SAFE_GIT, 'cat-file', 'blob', `${commit}:.saen/process.json`], { cwd: top, env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'], timeout: 60_000, maxBuffer: 4 * 1024 * 1024 })
  return shown.status === 0 ? JSON.parse(shown.stdout.toString('utf8')).commands.verifyPr : null
})

/**
 * full-check-results.mjs closeRun's part: ends the watch of the run folder `dir` and gives { cpu: [lines] }, saving a
 * suggestion; {} when no watch was started for it. Never throws.
 */
export function afterRun({ top, commit, runId, dir }, system) {
  const own = WATCHES.get(dir)
  if (own === undefined) return {}
  WATCHES.delete(dir)
  attempt(own.stop)
  attempt(() => own.tick?.())
  const read = attempt(() => readTimes(join(dir, TIMES_FILE), system.uid), {})
  if (!(read?.lines?.length > 0)) return {} // a run whose runner wrote no times (no shards): no report
  const measure = measureOf(own)
  const demand = demandOf(measure, read.lines)
  const verifyPr = verifyOf(top, commit)
  if (demand.suggested !== undefined && typeof verifyPr === 'string') {
    attempt(() => appendLine(openState(system), storeName(top, system), { v: 1, time: new Date(system.wall()).toISOString(), run: runId, commit,
      verifyPr: sha256(verifyPr), grant: measure.grant, share: measure.share, demand: demand.demand, suggested: demand.suggested }))
  }
  return { cpu: reportLines(measure, demand) }
}

/** The lines wait and status print for a run's `cpu`. */
export const linesOf = (result) => (Array.isArray(result?.cpu) ? result.cpu.filter((line) => typeof line === 'string').map(safeText) : [])

/** The newest suggestion for the commit's commands.verifyPr: { suggested, commit }, or null. */
export function suggestedFor(top, commit, system) {
  const verifyPr = verifyOf(top, commit)
  if (typeof verifyPr !== 'string') return null
  const text = openState(system).read(storeName(top, system))?.toString('utf8') ?? ''
  const found = text.split('\n').map((line) => attempt(() => JSON.parse(line))).findLast((one) => one?.v === 1 && one.verifyPr === sha256(verifyPr) &&
    Number.isSafeInteger(one.suggested) && one.suggested >= 1 && one.suggested <= MAX_SHARDS)
  return found === undefined ? null : { suggested: found.suggested, commit: String(found.commit).slice(0, 40) }
}

/** What the plan line adds beside SAEN_SHARDS: `, suggested <k> (measured on <sha 12>)`, or ''. */
export const planNote = (top, commit, system) => {
  const found = attempt(() => suggestedFor(top, commit, system))
  return found === null ? '' : `, suggested ${found.suggested} (shard-demand.mjs, measured on ${found.commit.slice(0, 12)})`
}
