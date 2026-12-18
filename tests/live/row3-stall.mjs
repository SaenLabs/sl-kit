/**
 * row3-stall.mjs — proof row 3, stall judgement (story 114.2): a final lease burning CPU with an old progress file,
 * past 1.5 x its expected time, is NOT reported `final-stuck` or `run-stalled`; an idle one past the same time IS.
 *
 * The expected time is set the real way (broker-log.mjs expected: the median `ranS` of the last `end` events of the
 * same label and repo): one short `final` run labelled 'scene final' ends after about 30 s, so the two runs that follow
 * get expectedS about 30. Then two `final` runs of that label start, each writing its SAEN_PROGRESS_FILE once and
 * setting its time 20 minutes back: the busy one burns 2 CPUs (--cpu 2-2), the idle one sleeps. The broker samples
 * their use itself (live caps and lending on). Once both have run 15.5 minutes (run-stalled needs 15 minutes of run and
 * of silence; 1.5 x 30 s is long past), one real watchman pass (`pass --quick`) runs on the scene's folder.
 * PASS: no final-stuck and no run-stalled incident names the busy lease (in this pass or the broker's own quick ones),
 * and the idle lease gets final-stuck or run-stalled. 1.9.2 judges by the progress file alone: the busy run is stuck.
 *
 * Floors (else SKIP): user scopes, 8 CPUs with 4 idle beside the reserve (so the burner gets its CPUs), memory pressure
 * at most 5. The runs end by themselves after about 20 minutes, so a killed scene leaves nothing for long.
 */
import { statSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { ended, entries, incidentText, incidents, MIN, readText, RESERVE_CPU, RESERVE_MEM, runScene, say, start, until, waitFloors, waitUntil, watchmanPass } from './scene.mjs'

const [WHAT, SEED_S, RUN_MS] = ['scene final', 30, 15.5 * MIN]
// writes the progress file once and sets its time 20 min back; then burns 2 CPUs (busy) or sleeps (idle); ends by itself
const PROGRESS = "const fs = require('node:fs'); const p = process.env.SAEN_PROGRESS_FILE; fs.writeFileSync(p, 'scene: started\\n'); const t = (Date.now() - 20 * 60_000) / 1000; fs.utimesSync(p, t, t); setTimeout(() => process.exit(0), 1_200_000);"
const BUSY = `${PROGRESS} const { Worker } = require('node:worker_threads'); for (const n of [1, 2]) new Worker('for (;;) {}', { eval: true });`
const IDLE = `${PROGRESS} setInterval(() => {}, 1000);`

/** CPUs used over the kept samples of a lease (use/<id>.json, the broker's own samples), or null. */
function cpuOf(s, id) {
  try {
    const samples = JSON.parse(readText(join(s.state, 'use', `${id}.json`))).samples
    const [first, last] = [samples[0], samples.at(-1)]
    return samples.length < 2 ? null : (last.cpuS - first.cpuS) / ((last.at - first.at) / 1000)
  } catch { return null }
}

await runScene('row 3: a busy final run past its time is not stuck; an idle one is', 25 * MIN, async (ctx) => {
  const settings = { broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM }, watchman: { enabled: true } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, { load: true }, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }

  const seed = start(s, ['--class', 'final', '--cpu', '1-1', '--mem', '1-1G', '--what', WHAT], ['sleep', String(SEED_S)])
  await ended(seed)
  say(`the first '${WHAT}' run ended (exit ${seed.code}): its end event sets the expected time of the next ones`)
  const ends = readText(join(s.state, 'leases', 'events.jsonl')).split('\n').filter((line) => line.includes('"type":"end"'))
  say(`end events: ${ends.join(' | ') || 'none'}`)

  start(s, ['--class', 'final', '--cpu', '2-2', '--mem', '1-1G', '--what', WHAT], [process.execPath, '-e', BUSY])
  const busy = await until(() => entries(s).find((one) => one.what === WHAT && !one.waiting && one.cpu?.grant === 2), 'the busy lease', 60_000)
  start(s, ['--class', 'final', '--cpu', '1-1', '--mem', '1-1G', '--what', WHAT], [process.execPath, '-e', IDLE])
  const idle = await until(() => entries(s).find((one) => one.what === WHAT && !one.waiting && one.id !== busy.id), 'the idle lease', 60_000)
  say(`busy lease ${busy.id} (expectedS ${busy.expectedS}), idle lease ${idle.id} (expectedS ${idle.expectedS})`)
  if (!Number.isFinite(busy.expectedS) || !Number.isFinite(idle.expectedS)) return { pass: false, figures: `no expected time on the leases (busy ${busy.expectedS}, idle ${idle.expectedS})` }

  await waitUntil(Math.max(busy.since, idle.since) + RUN_MS, 'until both runs are 15.5 min old')
  const [busyCpu, idleCpu] = [cpuOf(s, busy.id), cpuOf(s, idle.id)]
  const progressAge = (id) => {
    try { return (Date.now() - statSync(join(s.state, 'progress', `${id}.txt`)).mtimeMs) / MIN } catch { return null }
  }
  say(`busy uses ${busyCpu?.toFixed(2)} CPUs, idle ${idleCpu?.toFixed(2)}; progress files ${progressAge(busy.id)?.toFixed(1)} and ${progressAge(idle.id)?.toFixed(1)} min old`)
  const pass = await watchmanPass(s)
  const lines = incidents(s)
  say(`incidents: ${incidentText(lines)}`)
  const named = (id, rules) => lines.filter((one) => one.subject === id && rules.includes(one.rule)).map((one) => one.rule)
  const busyBad = named(busy.id, ['final-stuck', 'run-stalled'])
  const idleGot = [...new Set(named(idle.id, ['final-stuck', 'run-stalled']))]
  const busyOther = [...new Set(lines.filter((one) => one.subject === busy.id).map((one) => one.rule))]
  const alive = entries(s).filter((one) => !one.waiting && [busy.id, idle.id].includes(one.id)).length
  const ranMin = (Date.now() - busy.since) / MIN
  const problems = [
    ...(pass.status !== 0 ? [`watchman pass exit ${pass.status}`] : []),
    ...(alive !== 2 ? [`${2 - alive} of the two runs ended early`] : []),
    ...(!(busyCpu >= 0.5) ? [`the busy run used ${busyCpu} CPUs, under 0.5: not busy enough to judge`] : []),
    ...(busyBad.length > 0 ? [`busy run reported ${[...new Set(busyBad)].join(', ')}`] : []),
    ...(idleGot.length === 0 ? ['the idle run was not reported final-stuck or run-stalled'] : []),
  ]
  const text = `busy final (${busyCpu?.toFixed(2)} CPUs, ran ${ranMin.toFixed(1)} min, expected ${busy.expectedS} s, progress ${progressAge(busy.id)?.toFixed(0)} min old): ${busyOther.join(', ') || 'no incident'}; idle final (${idleCpu?.toFixed(2)} CPUs): ${idleGot.join(', ') || 'no stall incident'}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
