/**
 * row2-full-check-limit.mjs — proof row 2, full-check's memory limit follows the outer lease (story 114.3):
 * `broker.mjs run --mem 12-12G -- node full-check.mjs start` on a temp repo prints a memory limit of about 10.8 GB and
 * its source, the lease grant (1.9.2: half of the scope's 15 GB memory.max, 7.5 GB).
 *
 * The repo's commands.verifyPr is `sleep 600`: no real check runs. The scene reads the lines `start` prints, then stops
 * its own run (`full-check.mjs stop --run <id>`) and ends the lease's scope. The scope's MemoryMax is the broker's
 * (1.25 x the 12 GB grant: 15 GB), so the limit is 12 - max(1, 1.2) = 10.8 GB, under 15 - 1 GB and three quarters of
 * the computer.
 *
 * Floors (else SKIP): user scopes, memory pressure at most 5. The 12 GB is a booking in the scene's own state folder;
 * the sleeping check holds none of it.
 */
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { ended, entries, MIN, readText, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, start, until, waitFloors } from './scene.mjs'

const [GRANT, LOW, HIGH] = [12, 10.6, 11.0] // about 10.8 GB

await runScene('row 2: full-check inside a 12 GB lease takes its limit from the lease grant', 6 * MIN, async (ctx) => {
  const settings = { optIn: { agentLimits: true }, commands: { verifyPr: 'sleep 600' }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  if (figures.total - figures.reserveMem < GRANT) return { skip: `this computer has ${(figures.total - figures.reserveMem).toFixed(1)} GB beside the reserve, under ${GRANT} GB` }

  const outer = start(s, ['--cpu', '1-1', '--mem', `${GRANT}-${GRANT}G`, '--what', 'scene full check'], [process.execPath, join(s.kit, 'full-check.mjs'), 'start'])
  let runId = null
  s.stops.push(async () => {
    if (runId === null) return
    const stopped = runKit(s, 'full-check.mjs', ['stop', '--run', runId], 60_000)
    say(`full-check.mjs stop --run ${runId}: exit ${stopped.status}\n${(stopped.stdout ?? '').trim()}\n${(stopped.stderr ?? '').trim()}`)
  })
  const lease = await until(() => entries(s).find((one) => one.what === 'scene full check' && !one.waiting) ?? (outer.ended ? { gone: true } : null), 'the outer lease', 60_000)
  if (!lease.gone) say(`outer lease ${lease.id}: mem ${JSON.stringify(lease.mem)}, scope ${lease.scope}`)
  await Promise.race([ended(outer), new Promise((done) => setTimeout(done, 90_000))])
  runId = /^(?:started|queued): (\S+)/m.exec(outer.said)?.[1] ?? null
  for (const record of runId === null ? [] : records(s, runId)) if (record.runner?.group > 1) s.groups.add(record.runner.group) // the runner's own group, ours
  say(`what the outer run printed:\n${outer.said.trim()}`)
  const limit = /^memory limit: ([\d.]+) GB/m.exec(outer.said)
  const from = /^memory limit from: (.+)$/m.exec(outer.said)?.[1] ?? '(no source line)'
  if (limit === null) return { pass: false, figures: `no memory limit line (exit ${outer.code}); run ${runId ?? 'none'}` }
  const gb = Number(limit[1])
  const fits = gb >= LOW && gb <= HIGH && /^lease grant \(12 GB of lease /.test(from)
  return { pass: fits, figures: `memory limit ${gb.toFixed(2)} GB, from: ${from} (wanted about 10.8 GB from the lease grant); --mem ${GRANT}-${GRANT}G, run ${runId}` }
})

/** The run records of the scene's state folder for a run id (checks/<repo>/<run>/record). */
function records(s, runId) {
  const found = []
  const checks = join(s.state, 'checks')
  for (const repo of readdirOr(checks)) {
    const text = readText(join(checks, repo, runId, 'record'))
    try { if (text) found.push(JSON.parse(text)) } catch { /* not a record */ }
  }
  return found
}
function readdirOr(path) {
  try { return readdirSync(path) } catch { return [] }
}
