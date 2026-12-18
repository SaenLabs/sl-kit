/**
 * row15-real-room.mjs — proof row 15, free CPUs follow the measured busy cores (R13e): on a machine whose one-minute
 * load is above its CPU count while fewer cores are really busy (runnable waiters and tasks in uninterruptible sleep
 * count in the load, not in /proc/stat's busy time), a 1-CPU, 1 GB builder that fits the room the measured use leaves
 * is granted within 2 minutes. 1.9.2 subtracts the load: it sees no CPU free and the builder waits (FAIL).
 *
 * The scene does not make the load: no honest way exists to raise the load average without real work, and the kit
 * has no test hook for it. It uses the machine as it is and SKIPs when the claim cannot be shown now:
 *   - the load is under the CPU count: 1.9.2's load path leaves room too (with the booking below, 1.9.2's free CPUs
 *     are the CPUs less the load), or
 *   - the measured room (the CPUs less the reserve less the busy cores over 5 s) is under 1 CPU.
 *
 *   1. Measure: /proc/stat's busy cores over 5 s (user, nice, system, irq, softirq and steal; not idle or iowait) and
 *      the one-minute load; both go to the log.
 *   2. Shape, in the scene's own state folder (SAEN_STATE_DIR, never the machine's broker state): a `final` run books
 *      all the room beside the reserve but 1 CPU (fixed) and 1 GB, and sleeps; it uses no CPU.
 *   3. A builder of 1 CPU (fixed) and 1 GB queues. PASS: it is granted within 2 minutes. FAIL: it still waits after 2
 *      minutes (the scene broker's status, with the wait reason, goes to the log), or it started on another figure.
 *   4. Measure again (log only).
 *
 * Floors (else SKIP): user scopes, memory pressure at most 5 (a memory hold would blur the CPU claim), 8 CPUs. The
 * sleeping runs end by themselves within 15 minutes.
 */
import { readFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { entries, floors, MIN, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, sleep, start, until } from './scene.mjs'

const [GRANT_MS, SAMPLE_MS] = [2 * MIN, 5_000]

/** /proc/stat's `cpu` line: { busy, total } ticks. */
function ticks() {
  const [user, nice, sys, idle, iowait, irq, softirq, steal] = /^cpu +(.*)$/m.exec(readFileSync('/proc/stat', 'latin1'))[1].split(/ +/).map(Number)
  const busy = user + nice + sys + irq + softirq + steal
  return { busy, total: busy + idle + iowait }
}
/** The busy cores over SAMPLE_MS, and the one-minute load. */
async function measure(count) {
  const first = ticks()
  await sleep(SAMPLE_MS)
  const last = ticks()
  return { busy: ((last.busy - first.busy) / (last.total - first.total)) * count, load: loadavg()[0] }
}

await runScene('row 15: a high load with real CPU room still grants a 1-CPU builder', 10 * MIN, async (ctx) => {
  const settings = { broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  const figures = await floors(s, { load: false })
  if (figures.skip) return { skip: figures.skip }
  const count = cpus().length
  if (count < 8) return { skip: `${count} CPUs, under 8` }
  const room = count - figures.reserveCpu
  const before = await measure(count)
  const real = room - before.busy
  const machine = `load ${before.load.toFixed(2)} on ${count} CPUs, ${before.busy.toFixed(1)} busy over ${SAMPLE_MS / 1000} s, ${real.toFixed(1)} CPUs of measured room beside the reserve of ${figures.reserveCpu}`
  say(`before: ${machine}`)
  if (before.load < count) return { skip: `${machine}: the load is under the CPU count, so 1.9.2's load path leaves room too; the claim cannot be shown now (it needs a machine whose load passes its CPUs)` }
  if (real < 1) return { skip: `${machine}: under 1 CPU of measured room, so the claim cannot be tested now` }

  // 2. the shape: all the room but 1 CPU booked by a run that sleeps
  const booked = room - 1
  start(s, ['--class', 'final', '--cpu', `${booked}-${booked}`, '--mem', '1-1G', '--what', 'scene holder'], ['sleep', '900'])
  const holder = await until(() => entries(s).find((one) => one.what === 'scene holder' && !one.waiting), 'the holder lease', 60_000)
  say(`the holder books ${holder.cpu?.grant} CPUs (fixed ${booked}-${booked}) and 1 GB and sleeps: 1 CPU left by the booking`)

  // 3. the builder
  const asked = Date.now()
  start(s, ['--class', 'builder', '--cpu', '1-1', '--mem', '1-1G', '--what', 'scene builder'], ['sleep', '600'])
  const startedOf = () => entries(s).find((one) => one.what === 'scene builder' && !one.waiting) ?? null
  const builder = await until(() => startedOf() ?? (Date.now() - asked > GRANT_MS ? { late: true } : null), 'the builder', GRANT_MS + 10_000)
  const waitedS = (Date.now() - asked) / 1000
  const status = runKit(s, 'broker.mjs', ['status']).stdout
  say(`the scene broker's status:\n${status}`)
  const reason = /^ {2}1\. .*: (.*)$/m.exec(status)?.[1] ?? null

  // 4. measure again
  const after = await measure(count)
  say(`after: load ${after.load.toFixed(2)}, ${after.busy.toFixed(1)} busy over ${SAMPLE_MS / 1000} s, ${(room - after.busy).toFixed(1)} CPUs of measured room`)
  const text = `${machine}; ${booked} booked of ${room}: builder ${builder.late ? `waited over ${GRANT_MS / 1000} s (${reason ?? 'no reason shown'})` : `granted in ${waitedS.toFixed(1)} s with ${builder.cpu.grant} CPU`}; after: load ${after.load.toFixed(2)}, ${after.busy.toFixed(1)} busy`
  if (builder.late) return { pass: false, figures: `the builder was not granted within ${GRANT_MS / 1000} s under ${real.toFixed(1)} CPUs of measured room | ${text}` }
  if (builder.cpu.grant !== 1) return { pass: false, figures: `the builder was granted ${builder.cpu.grant} CPUs, not 1 | ${text}` }
  return { pass: true, figures: text }
})
