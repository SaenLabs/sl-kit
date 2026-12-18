/**
 * row9-key-checks.mjs — proof row 9, key checks for any code change (story 116.4, ruling R3): a change of a screen
 * file, with a fresh map saved by a real full run and a commands.checksForChange that names a check, runs the named
 * check AND commands.keyChecks in the real batch check's screens part. 1.9.2 runs the named check only (FAIL). (1.9.2
 * also runs keyChecks with no map at all: that is not this scene, whose map is fresh.)
 *
 * The repo (full-repo.mjs): commands.unitAll, verifyPr (writes a map, the complete file, passes), checksForChange
 * (prints `home`), runChecks (writes the names it got) and keyChecks (writes `key`), each a script line writing into a
 * tools folder outside the repo; fullCheck.timeScale `fixed`, so that a loaded machine does not keep the map from
 * being saved (that is row 7's matter).
 *
 *   1. A (app.js): units, a green full run: its map is kept (the full check runs keyChecks as its smoke part first; what
 *      that wrote is cleared before step 2).
 *   2. B changes `src/screens/home.js` (code: no document, no test file).
 *   3. `batch-check.mjs --epic 12-x --base A --parts screens`: green; it ran `home` and keyChecks.
 *
 * Floors (else SKIP): user scopes, memory pressure at most 5. Every program ends within seconds.
 */
import { batchCheck, clearOut, commit, epicRepo, fullRun, tools, units } from './full-repo.mjs'
import { MIN, readText, RESERVE_CPU, RESERVE_MEM, runScene, say, waitFloors } from './scene.mjs'

const CHECK = ['#!/bin/bash', '# the proof scene\'s full check: writes a map and passes',
  'if [ -n "${SAEN_MAP_DIR:-}" ]; then echo map > "$SAEN_MAP_DIR/map.json"; fi',
  'echo complete > "$SAEN_COMPLETE_FILE"', 'echo green', ''].join('\n')

await runScene('row 9: a screen-file change with a fresh map runs commands.keyChecks', 15 * MIN, async (ctx) => {
  const t = tools()
  const commands = {
    verifyPr: `/bin/bash '${t.write('check.sh', CHECK)}'`,
    unitAll: 'echo units ok',
    checksForChange: 'echo home',
    runChecks: `cat "$SAEN_FILES" >> '${t.file('ran')}'; echo ran`,
    keyChecks: `echo key >> '${t.file('key')}'; echo key checks ran`,
  }
  const settings = { layers: ['core', 'guard'], optIn: { agentLimits: true }, commands,
    fullCheck: { memoryMaxGb: 1, timeScale: 'fixed', minShards: 1, cpuPerShard: 1, timeoutMinutes: 10 },
    broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  epicRepo(s, { 'src/screens/home.js': 'export const home = 1\n' })

  const A = commit(s, 'the code', { 'app.js': 'v1\n' })
  units(s)
  const run = fullRun(s)
  say(`full run on A: ${run.result?.state}, map: ${run.result?.map}`)
  if (run.result?.state !== 'passed' || run.result?.map !== 'kept') return { pass: false, figures: `the full run on A did not pass with its map kept (${run.result?.state}, map ${run.result?.map})` }
  clearOut(t)

  const B = commit(s, 'a screen file', { 'src/screens/home.js': 'export const home = 2\n' })
  const screens = batchCheck(s, ['--base', A, '--parts', 'screens'], false)
  const ran = readText(t.file('ran')).split('\n').filter(Boolean)
  const key = readText(t.file('key')).split('\n').filter(Boolean).length
  const plan = screens.said.split('\n').find((line) => /checks/.test(line) && /keyChecks|\d+ checks/.test(line))?.trim() ?? '(no screens line)'
  const problems = [
    ...(screens.status !== 0 ? [`the batch check exit ${screens.status}`] : []),
    ...(!ran.includes('home') ? [`the named check did not run (ran: ${ran.join(', ') || 'nothing'})`] : []),
    ...(key === 0 ? ['commands.keyChecks did not run'] : []),
  ]
  const text = `change ${A.slice(0, 12)}..${B.slice(0, 12)} (src/screens/home.js), map kept by the full run on A; screens part exit ${screens.status}: named checks run ${ran.join(', ') || 'none'}, keyChecks runs ${key}; '${plan}'`
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
