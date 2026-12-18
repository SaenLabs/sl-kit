/**
 * row4-no-failed-giveback.mjs — proof row 4, no failed give-back (story 114.2): a waiter that nothing can make room for
 * waits past 10 minutes on a real broker, and real watchman passes open no failed `give-back` and no `fix-failed`
 * (1.9.2: `give-back` fails with "nothing could be given back", and a second pass opens `fix-failed`).
 *
 * A `final` run books every CPU beside the reserve as a fixed range (and 1 GB) and sleeps: a final run is never
 * stopped, its fixed booking has nothing to give back, and it uses no CPU, so no lent CPU room exists either. A builder
 * of 1 CPU and 1 GB then queues behind it. Once the builder has waited 10.5 minutes (the watchman's wait-long), two
 * watchman passes (`pass --quick`, a few seconds apart) run on the scene's folder. PASS: the builder still waits, the
 * passes report it waiting (wait-long), and no `give-back` fix failed and no `fix-failed` incident exists (in these
 * passes or the broker's own quick ones).
 *
 * Floors (else SKIP): user scopes, memory pressure at most 5. The booking is in the scene's own state folder; its run
 * only sleeps. Both runs end by themselves after about 15 minutes, so a killed scene leaves nothing for long.
 */
import { entries, incidentText, incidents, MIN, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, sleep, start, until, waitFloors, waitUntil, watchmanPass } from './scene.mjs'

const WAIT_MS = 10.5 * MIN

await runScene('row 4: a waiter nothing can make room for waits 10 minutes with no failed give-back', 20 * MIN, async (ctx) => {
  const settings = { broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM }, watchman: { enabled: true } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const booked = figures.count - figures.reserveCpu

  start(s, ['--class', 'final', '--cpu', `${booked}-${booked}`, '--mem', '1-1G', '--what', 'scene holder'], ['sleep', '900'])
  const holder = await until(() => entries(s).find((one) => one.what === 'scene holder' && !one.waiting), 'the holder lease', 60_000)
  say(`the holder books ${holder.cpu?.grant} CPUs (fixed ${booked}-${booked}) and 1 GB: lease ${holder.id}, scope ${holder.scope}`)
  start(s, ['--class', 'builder', '--cpu', '1-1', '--mem', '1-1G', '--what', 'scene waiter'], ['sleep', '60'])
  const waiter = await until(() => entries(s).find((one) => one.what === 'scene waiter'), 'the waiter entry', 60_000)
  if (!waiter.waiting) return { pass: false, figures: `the waiter started at once (cpu ${JSON.stringify(waiter.cpu)}): nothing was held` }
  say(`the waiter ${waiter.id} waits since ${new Date(waiter.arrival).toISOString()}`)

  await waitUntil(waiter.arrival + WAIT_MS, 'until the waiter has waited 10.5 min')
  const status = runKit(s, 'broker.mjs', ['status']).stdout
  say(`broker status:\n${status}`)
  const first = await watchmanPass(s)
  await sleep(5_000)
  const second = await watchmanPass(s)
  const lines = incidents(s)
  say(`incidents: ${incidentText(lines)}`)
  const still = entries(s).find((one) => one.id === waiter.id)
  const waitedMin = (Date.now() - waiter.arrival) / MIN
  const failedGiveBack = lines.filter((one) => one.rule === 'give-back' && one.level === 'fixed' && one.state !== 'done')
  const fixFailed = lines.filter((one) => one.rule === 'fix-failed')
  const waitLong = lines.filter((one) => one.rule === 'wait-long' && one.subject === waiter.id)
  const others = [...new Set(lines.filter((one) => one.subject === waiter.id || String(one.subject).includes(waiter.id)).map((one) => `${one.level} ${one.rule}`))]
  const problems = [
    ...([first, second].some((pass) => pass.status !== 0) ? [`watchman pass exit ${first.status}, ${second.status}`] : []),
    ...(still?.waiting !== true ? ['the waiter is no longer waiting: room was made, so nothing is proven'] : []),
    ...(waitLong.length === 0 ? ['no wait-long for the waiter: the pass did not judge the long wait'] : []),
    ...(failedGiveBack.length > 0 ? [`give-back fix failed: ${failedGiveBack.map((one) => one.action).join('; ')}`] : []),
    ...(fixFailed.length > 0 ? [`fix-failed opened (${fixFailed.length})`] : []),
  ]
  const text = `waiter waited ${waitedMin.toFixed(1)} min behind a fixed ${booked}-CPU final booking; two watchman passes: for the waiter ${others.join(', ') || 'nothing'}; failed give-back ${failedGiveBack.length}, fix-failed ${fixFailed.length}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
