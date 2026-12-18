/**
 * row1-lending.mjs — proof row 1, memory lending (stories 114.1, 115.6): an idle fixed booking (CPUs and memory) holds
 * all the booked room; three 1 GB builders AND a waiter with `--needs stack --stacks 1` start with no human, on lent
 * memory, within 2 minutes.
 *
 * One `final` run books a fixed range (1 CPU, and as much memory as the computer holds beside the reserve) and sleeps
 * holding 200 MB. Once its lease is 60 s old, three builders of 1 CPU and 1 GB and then the stack waiter (a trivial pool:
 * commands.stackUp and stackDown are `true`) are queued. PASS: all four start within 2 minutes, each `lent` with its
 * memory lent (`lentMem`), the stack waiter holding a pool stack; the lent grants stay within the reserve; one watchman
 * pass opens no final-stuck, fix-failed or wait-queue; nothing was stopped. 1.9.2 counts the booking whole: the
 * builders wait (FAIL).
 *
 * Floors (else SKIP, not proven): user scopes, 8 CPUs with 4 idle beside the reserve, MemAvailable for the reserve, the
 * lender's held-back part, the four runs, a first stack (1.5 GB) and 1 GB to spare, memory pressure at most 5.
 */
import { loadavg } from 'node:os'
import process from 'node:process'
import { available, entries, floors, incidentText, incidents, MIN, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, sleep, start, until, waitFloors, watchmanPass } from './scene.mjs'

const [OLD_MS, START_MS] = [61_000, 120_000]
const BUILDERS = ['scene builder 1', 'scene builder 2', 'scene builder 3']
const STACKER = 'scene stack waiter'
// the lender's little memory; it and the builders end by themselves after about 400 s, so a killed scene leaves nothing
const HOLD = 'const b = Buffer.alloc(200 * 1024 * 1024, 1); setInterval(() => b[0], 1000); setTimeout(() => process.exit(0), 400_000)'

await runScene('row 1: an idle fixed booking lends its memory to three builders and a stack waiter', 12 * MIN, async (ctx) => {
  const settings = { broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM }, watchman: { enabled: true }, commands: { stackUp: 'true', stackDown: 'true' } }
  const s = ctx.scene(settings)
  const needOf = (figures) => figures.reserveMem + Math.max(1, 0.15 * Math.floor(figures.total - figures.reserveMem)) + 4 + 1.5 + 1
  const first = await floors(s, {})
  if (first.skip) return { skip: first.skip }
  const figures = await waitFloors(s, { load: true, memGb: needOf(first) }, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const booking = Math.floor(figures.total - figures.reserveMem)

  start(s, ['--class', 'final', '--cpu', '1-1', '--mem', `${booking}-${booking}G`, '--what', 'scene lender'], [process.execPath, '-e', HOLD])
  const lender = await until(() => entries(s).find((one) => one.what === 'scene lender' && !one.waiting), 'the lender lease', 30_000)
  say(`the lender books 1 CPU and ${booking} GB, fixed (lease ${lender.id}, scope ${lender.scope}); waiting until it is 60 s old`)
  if (lender.mem?.min !== booking || lender.mem?.max !== booking || typeof lender.scope !== 'string') return { pass: false, figures: `the lender's lease is not a fixed ${booking} GB booking in a scope` }
  await sleep(Math.max(0, lender.since + OLD_MS - Date.now()))

  const again = await floors(s, { load: true, memGb: needOf(figures) }) // again, now that the lender holds its booking
  if (again.skip) return { skip: `${again.skip} (just before queuing the builders)` }
  say(`queuing 3 builders and the stack waiter; MemAvailable ${available().toFixed(1)} GB, load ${loadavg()[0].toFixed(2)}`)
  const queued = Date.now()
  for (const what of BUILDERS) start(s, ['--class', 'builder', '--cpu', '1-1', '--mem', '1-1G', '--what', what], ['sleep', '400'])
  start(s, ['--class', 'builder', '--cpu', '1-1', '--mem', '1-1G', '--needs', 'stack', '--stacks', '1', '--what', STACKER], ['sleep', '400'])
  const started = () => entries(s).filter((one) => [...BUILDERS, STACKER].includes(one.what) && !one.waiting)
  const ready = () => started().length === BUILDERS.length + 1 && started().some((one) => one.what === STACKER && Number.isInteger(one.stack))
  try {
    await until(ready, 'all three builders and the stack waiter (with its stack) to start', START_MS)
  } catch {
    const got = started()
    const waiting = entries(s).filter((one) => one.waiting).map((one) => one.what)
    say(`broker status:\n${runKit(s, 'broker.mjs', ['status']).stdout}`)
    return { pass: false, figures: `${got.length} of 4 started in ${START_MS / 1000} s (${got.map((one) => one.what).join(', ') || 'none'}); still waiting: ${waiting.join(', ') || 'none'}; fixed booking ${booking} GB` }
  }
  const tookS = (Date.now() - queued) / 1000
  const runs = started()
  const status = runKit(s, 'broker.mjs', ['status']).stdout
  say(`all 4 started after ${tookS.toFixed(1)} s; broker status:\n${status}`)
  for (const one of runs) say(`${one.what}: lent ${one.lent}, lentMem ${one.lentMem}, cpu ${JSON.stringify(one.cpu)}, mem ${JSON.stringify(one.mem)}${Number.isInteger(one.stack) ? `, stack ${one.stack}` : ''}`)
  const problems = []
  for (const one of runs) if (one.lent !== true || one.lentMem !== true || one.cpu?.grant !== 1 || one.mem?.grant !== 1) problems.push(`${one.what} not on lent memory at 1 CPU, 1 GB`)
  const lentGb = runs.reduce((total, one) => total + one.mem.grant, 0)
  if (lentGb > figures.reserveMem) problems.push(`lent ${lentGb} GB, over the reserve ${figures.reserveMem} GB`)
  if (!/^free: \d+ CPUs and 0 GB booked, [\d.]+ GB lent/m.test(status)) problems.push('broker status does not show 0 GB booked free beside the lent figure')

  const pass = await watchmanPass(s)
  if (pass.status !== 0) problems.push(`watchman pass exit ${pass.status}`)
  if ((pass.stdout ?? '').includes('off in this repo')) problems.push('the watchman is off in the scene repo')
  const lines = incidents(s)
  say(`incidents: ${incidentText(lines)}`)
  const bad = lines.filter((one) => ['final-stuck', 'fix-failed', 'wait-queue'].includes(one.rule) || (one.level === 'fixed' && one.state !== 'done'))
  if (bad.length > 0) problems.push(`incidents: ${incidentText(bad)}`)
  const stopped = s.runs.filter((run) => run.ended)
  if (stopped.length > 0) problems.push(`stopped or ended early: ${stopped.map((run) => run.label).join(', ')}`)
  const stack = runs.find((one) => one.what === STACKER).stack
  const figuresText = `4 of 4 started in ${tookS.toFixed(1)} s on lent memory (fixed booking ${booking} GB; lent ${lentGb} GB of the ${figures.reserveMem} GB cap; stack waiter holds stack ${stack}); watchman incidents: ${incidentText(lines)}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? figuresText : `${problems.join('; ')} | ${figuresText}` }
})
