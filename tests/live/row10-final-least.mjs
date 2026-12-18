/**
 * row10-final-least.mjs — proof row 10, a final run with no --cpu starts on a small least (story 116.5, rulings R4 and
 * R9): with 7 CPUs free (shaped with real leases) and a builder queued behind it, a `final` run with no --cpu starts at
 * once with 4 to 7 CPUs, and the builder is not held; the full check still waits for its own minimum
 * (fullCheck.minShards x cpuPerShard, 6 x 2 = 12 here) before it starts. 1.9.2's least for that final is 12 (with
 * commands.unitAll set): it waits at the head and holds the builder behind it (FAIL).
 *
 * The repo (full-repo.mjs): commands.unitAll set, the default fullCheck shards, broker.lend `off` (the free room is the
 * booked room only: lent room would blur the 7 CPUs), reserve 4 CPUs and 8 GB.
 *
 *   1. Units on the epic's commit (the real batch check), for step 4.
 *   2. Shape: lease X books all the room but 7 CPUs (fixed), lease Y books the 7 (fixed); both sleep.
 *   3. A final with no --cpu (`--mem 1-1G`) queues, then a builder (1 to 4 CPUs, 1 GB) queues behind it. Y ends: 7 CPUs
 *      are free. PASS here: within 30 s the final starts with 4 to 7 CPUs, and the builder starts within 30 s too.
 *   4. The final and the builder end (7 free again). `full-check.mjs start`: it is queued, its lease asks at least 12
 *      CPUs (or all the room on a smaller computer), and 20 s later it is still queued, its command not started.
 *
 * Floors (else SKIP): user scopes, 16 CPUs (12 of room beside the reserve, so that 1.9.2's least of 12 is over the 7
 * free), memory pressure at most 5. The sleeping runs end by themselves within 15 minutes.
 */
import { commit, epicRepo, runFile, startFull, units } from './full-repo.mjs'
import { ended, entries, MIN, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, sleep, start, until, waitFloors } from './scene.mjs'

const [FREE, START_MS, HOLD_MS] = [7, 30_000, 20_000]

await runScene('row 10: a final with no --cpu starts with 4 to 7 of 7 free CPUs and holds no builder', 15 * MIN, async (ctx) => {
  const settings = { layers: ['core', 'guard'], optIn: { agentLimits: true }, commands: { verifyPr: 'echo green', unitAll: 'echo units ok' },
    fullCheck: { memoryMaxGb: 1, timeoutMinutes: 10 }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM, lend: 'off' } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const room = figures.count - figures.reserveCpu
  if (room < 12) return { skip: `${room} CPUs of room beside the reserve, under 12: 1.9.2's least would not be over the ${FREE} free` }
  const fullLeast = Math.min(room, 12)
  epicRepo(s)
  commit(s, 'the code', { 'app.js': 'v1\n' })
  units(s)

  // 2. the shape: X holds all but 7, Y holds the 7
  start(s, ['--class', 'final', '--cpu', `${room - FREE}-${room - FREE}`, '--mem', '1-1G', '--what', 'scene X'], ['sleep', '900'])
  await until(() => entries(s).find((one) => one.what === 'scene X' && !one.waiting), 'lease X', 60_000)
  const yRun = start(s, ['--class', 'final', '--cpu', `${FREE}-${FREE}`, '--mem', '1-1G', '--what', 'scene Y'], ['sleep', '900'])
  await until(() => entries(s).find((one) => one.what === 'scene Y' && !one.waiting), 'lease Y', 60_000)
  say(`X books ${room - FREE} CPUs, Y books ${FREE}: no CPU free`)

  // 3. the final, the builder behind it, then Y ends
  const finalRun = start(s, ['--class', 'final', '--mem', '1-1G', '--what', 'scene final'], ['sleep', '600'])
  const queued = await until(() => entries(s).find((one) => one.what === 'scene final'), 'the final in the queue', 30_000)
  const builderRun = start(s, ['--class', 'builder', '--mem', '1-1G', '--what', 'scene builder'], ['sleep', '600'])
  await until(() => entries(s).find((one) => one.what === 'scene builder'), 'the builder in the queue', 30_000)
  say(`the final waits asking ${JSON.stringify(queued.cpu)} CPUs; the builder waits behind it; ending Y`)
  yRun.child.kill('SIGTERM')
  await ended(yRun)
  const freed = Date.now()
  const startedOf = (what) => entries(s).find((one) => one.what === what && !one.waiting) ?? null
  const final = await until(() => startedOf('scene final') ?? (Date.now() - freed > START_MS ? { late: true } : null), 'the final', START_MS + 5_000)
  const finalS = (Date.now() - freed) / 1000
  const builder = await until(() => startedOf('scene builder') ?? (Date.now() - freed > START_MS ? { late: true } : null), 'the builder', START_MS + 5_000)
  const builderS = (Date.now() - freed) / 1000
  const problems = []
  if (final.late) problems.push(`the final did not start within ${START_MS / 1000} s of ${FREE} CPUs coming free (asks ${JSON.stringify(queued.cpu)})`)
  else if (!(final.cpu.grant >= 4 && final.cpu.grant <= FREE)) problems.push(`the final started with ${final.cpu.grant} CPUs, not 4 to ${FREE}`)
  if (builder.late) problems.push(`the builder was held: it did not start within ${START_MS / 1000} s`)
  say(`final: ${final.late ? 'still waiting' : `started after ${finalS.toFixed(1)} s with ${final.cpu.grant} CPUs (asked ${final.cpu.min}-${final.cpu.max})`}; builder: ${builder.late ? 'still waiting' : `started after ${builderS.toFixed(1)} s with ${builder.cpu.grant} CPUs`}`)
  say(`broker status:\n${runKit(s, 'broker.mjs', ['status']).stdout}`)

  // 4. the full check still waits for its own minimum
  for (const run of [finalRun, builderRun]) if (!run.ended) run.child.kill('SIGTERM')
  await Promise.all([ended(finalRun), ended(builderRun)])
  const full = startFull(s)
  await sleep(HOLD_MS)
  const fullWait = entries(s).find((one) => one.waiting && one.class === 'final')
  const fullStarted = full.id === null ? null : runFile(s, full.id, 'started')
  say(`the full check: ${full.queued ? 'queued' : full.id ? 'started' : 'refused'}; its lease asks ${JSON.stringify(fullWait?.cpu)}; started file ${fullStarted ? 'written' : 'none'} after ${HOLD_MS / 1000} s`)
  if (!full.queued || fullStarted !== null) problems.push(`the full check did not wait for its own minimum (${full.queued ? 'queued, then started' : `start exit ${full.status}`})`)
  else if (!(fullWait?.cpu?.min >= fullLeast)) problems.push(`the full check's lease asks ${JSON.stringify(fullWait?.cpu)}, not at least ${fullLeast} CPUs`)

  const text = `${FREE} of ${room} CPUs free, a builder queued behind: final ${final.late ? `waited over ${START_MS / 1000} s (asks ${queued.cpu?.min})` : `started in ${finalS.toFixed(1)} s with ${final.cpu.grant} CPUs (asked ${final.cpu.min}-${final.cpu.max})`}; ` +
    `builder ${builder.late ? 'held' : `started in ${builderS.toFixed(1)} s with ${builder.cpu.grant} CPUs`}; full check ${full.queued ? 'queued' : 'not queued'} asking ${fullWait?.cpu?.min ?? '?'} CPUs (its minimum ${fullLeast}), ${fullStarted === null ? 'not started' : 'started'} after ${HOLD_MS / 1000} s`
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
