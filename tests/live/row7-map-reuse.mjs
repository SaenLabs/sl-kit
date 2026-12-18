/**
 * row7-map-reuse.mjs — proof row 7, the full check does not rebuild a map that stands for its code (story 116.2): two
 * real full runs on the same commit; the second one's command sees no SAEN_MAP_DIR (an inherited one is removed too)
 * and its result says `map: kept from <commit>`; a run on a newer commit still gets one. 1.9.2 hands the second run a
 * new SAEN_MAP_DIR (FAIL).
 *
 * The repo (full-repo.mjs): commands.unitAll set (the map rules apply only then), fullCheck.timeScale `load` (the
 * default): a run counts as loaded when the one-minute load is over 0.6 of the CPUs (workers.maxLoad 0.5 x 1.2) and a
 * loaded run keeps no map, so the scene first waits for a low load (scene.mjs floors, `load`), and a first run that
 * was still scaled over 1.2 is a SKIP, not a result. commands.verifyPr prints `SEEN_MAP_DIR=<value or absent>`, writes
 * a map when it got a folder, writes the complete file and passes.
 *
 *   1. A: units (the real batch check), the first full run: it gets a folder and keeps its map.
 *   2. The second run on A (`--again`: the first one passed), started with SAEN_MAP_DIR=<a folder of ours> in its
 *      environment: its command prints `absent`, and its result's map is `kept from <A>`.
 *   3. B (a code change): units, a third run (`--again`): its command gets a folder again (the map is one commit old).
 *
 * Floors (else SKIP): user scopes, 8 CPUs with 4 idle beside the reserve, memory pressure at most 5.
 */
import { join } from 'node:path'
import { commit, epicRepo, fullRun, printed, tools, units } from './full-repo.mjs'
import { MIN, RESERVE_CPU, RESERVE_MEM, runScene, say, waitFloors } from './scene.mjs'

const CHECK = ['#!/bin/bash', '# the proof scene\'s full check: says what SAEN_MAP_DIR it got, writes a map there',
  'echo "SEEN_MAP_DIR=${SAEN_MAP_DIR-absent}"',
  'if [ -n "${SAEN_MAP_DIR:-}" ]; then echo map > "$SAEN_MAP_DIR/map.json"; fi',
  'echo complete > "$SAEN_COMPLETE_FILE"', 'echo green', ''].join('\n')
const AGAIN = 'the live proof scene of row 7 runs the same commit twice'

await runScene('row 7: a second full run on the same commit gets no SAEN_MAP_DIR', 20 * MIN, async (ctx) => {
  const t = tools()
  const commands = { verifyPr: `/bin/bash '${t.write('check.sh', CHECK)}'`, unitAll: 'echo units ok' }
  const settings = { layers: ['core', 'guard'], optIn: { agentLimits: true }, commands,
    fullCheck: { memoryMaxGb: 1, minShards: 1, cpuPerShard: 1, timeoutMinutes: 10 }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, { load: true }, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  epicRepo(s)
  const inherited = join(t.dir, 'inherited-map')
  const problems = []
  const want = (ok, why) => ok || problems.push(why)

  const A = commit(s, 'the code', { 'app.js': 'v1\n' })
  units(s)
  const first = fullRun(s)
  const seen1 = printed(first.log, 'SEEN_MAP_DIR')
  say(`first run on A: ${first.result?.state}, scale ${first.started?.scale}, SEEN_MAP_DIR=${seen1}, map: ${first.result?.map}`)
  if (first.started?.scale > 1.2) return { skip: `the first run was scaled ${first.started.scale} (loaded): it keeps no map, so nothing is measured` }
  if (first.result?.state !== 'passed' || first.result?.map !== 'kept') return { pass: false, figures: `the first run did not pass with its map kept (${first.result?.state}, map ${first.result?.map}, SEEN_MAP_DIR=${seen1})` }
  want(seen1 !== null && seen1 !== 'absent', `the first run's command got no map folder (${seen1})`)

  const second = fullRun(s, ['--again', AGAIN], { SAEN_MAP_DIR: inherited })
  const seen2 = printed(second.log, 'SEEN_MAP_DIR')
  say(`second run on A: ${second.result?.state}, SEEN_MAP_DIR=${seen2}, map: ${second.result?.map}`)
  want(seen2 === 'absent', `the second run's command saw SAEN_MAP_DIR=${seen2}${seen2 === inherited ? ' (the inherited one)' : ''}`)
  want(second.result?.map === `kept from ${A.slice(0, 12)}`, `the second run's map line is '${second.result?.map}', not 'kept from ${A.slice(0, 12)}'`)
  want(second.result?.state === 'passed', `the second run ${second.result?.state}`)

  const B = commit(s, 'newer code', { 'app.js': 'v2\n' })
  units(s)
  const third = fullRun(s, ['--again', AGAIN])
  const seen3 = printed(third.log, 'SEEN_MAP_DIR')
  say(`third run on B: ${third.result?.state}, SEEN_MAP_DIR=${seen3}, map: ${third.result?.map}`)
  want(seen3 !== null && seen3 !== 'absent', `the run on the newer commit got no map folder (${seen3})`)

  const text = `A ${A.slice(0, 12)}: first run map folder ${seen1 === 'absent' ? 'absent' : 'given'}, map ${first.result?.map}; second run (inherited SAEN_MAP_DIR set) ` +
    `SAEN_MAP_DIR ${seen2 === 'absent' ? 'absent' : seen2 === inherited ? 'the inherited one' : 'a new folder'}, map ${second.result?.map}; ` +
    `B ${B.slice(0, 12)}: SAEN_MAP_DIR ${seen3 === 'absent' ? 'absent' : 'given'}, map ${third.result?.map}; first run's scale ${first.started?.scale}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
