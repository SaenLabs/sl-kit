/**
 * row6-red-cut.mjs — proof row 6, a full run both red and cut starts a chain (story 116.1, ruling R6): a real
 * `full-check.mjs` run that fails 4 checks and cuts 109 files (no `group:` line) reaches a green PR gate with no second
 * full run, and a later fix that breaks a cut check is caught. 1.9.2 keeps such a list "not complete": its re-run
 * refuses and only a second full run would do (FAIL).
 *
 * The repo (full-repo.mjs): settings on main with the re-run commands (failureList, checksForChange, runChecks),
 * commands.unitAll, the guard layer (checks.pr on) and fullCheck.timeScale `fixed` (the grant part of the load scale
 * would call a run "loaded" when the broker grants less than its class maximum, and a loaded run keeps no map: that is
 * the machine, not this rule). 109 files `e2e/c001.js` .. `e2e/c109.js` on main. commands.verifyPr is a script outside
 * the repo: while the file `red` is in the tree it writes 4 failures, cuts the 109 files, writes a map and exits 1;
 * otherwise it writes a map and passes.
 *
 *   1. A0 (app.js and a test file): the real batch check's unit part, then a green full run: the map of the chain's
 *      own code is kept (no map is put in by hand).
 *   2. A (the file `red`): units, then the red and cut full run (`--again`, as the green run on A0 asks for).
 *   3. The cut files are cleared on A by a real `broker.mjs run --record cut-rerun` of the 109 files.
 *   4. C1, the fix: units; the real fail-before run of the test file (the PR rule asks for it); `rerun.mjs --since A`
 *      runs the 4 failures, the checks the fix touches and every cut file; commands.checksForChange gets the map of A0.
 *      `check-gate.mjs pr` is then green, and the store holds no full run after the red one.
 *   5. The negative case: C2 adds the file `broken`, which makes `e2e/c007.js` fail; checksForChange does not name it.
 *      `rerun.mjs --since C1` runs the cut files again and fails on c007; the PR gate is red.
 *
 * Floors (else SKIP): user scopes, memory pressure at most 5. Every program ends by itself within seconds; the full
 * check's own lease asks 1 CPU (fullCheck.minShards 1 x cpuPerShard 1).
 */
import { join } from 'node:path'
import { BRANCH, clearOut, commit, EPIC, epicRepo, fullRun, fullRuns, tools, units } from './full-repo.mjs'
import { ended, MIN, readText, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, start, waitFloors } from './scene.mjs'

const MANY = Array.from({ length: 109 }, (_, at) => `e2e/c${String(at + 1).padStart(3, '0')}.js`)
const FAILED = ['f1', 'f2', 'f3', 'f4']
const CHECK = ['#!/bin/bash', '# the proof scene\'s full check: red and cut while the file `red` is in the tree',
  'if [ -f red ]; then',
  "  printf 'f1\\tone\\nf2\\ttwo\\nf3\\tthree\\nf4\\tfour\\n' > \"$SAEN_RUN_DIR/failures.txt\"",
  '  for i in $(seq -w 1 109); do echo "e2e/c$i.js"; done >> "$SAEN_CUT_FILE"',
  '  if [ -n "${SAEN_MAP_DIR:-}" ]; then echo partial > "$SAEN_MAP_DIR/map.json"; fi',
  '  echo complete > "$SAEN_COMPLETE_FILE"', '  echo red and cut', '  exit 1', 'fi',
  'if [ -n "${SAEN_MAP_DIR:-}" ]; then echo whole > "$SAEN_MAP_DIR/map.json"; fi',
  'echo complete > "$SAEN_COMPLETE_FILE"', 'echo green', ''].join('\n')
const TEST = "const fs = require('node:fs')\nif (!fs.existsSync('app.js')) { console.log(`${__filename}: app.js is missing`); process.exit(1) }\nconsole.log('ok')\n"
const AGAIN = 'the red and cut run of the live proof scene, row 6'
const tail = (text, n = 4) => String(text ?? '').trim().split('\n').slice(-n).join(' | ')

await runScene('row 6: a red and cut full run reaches a green gate with no second full run', 25 * MIN, async (ctx) => {
  const t = tools()
  const check = t.write('check.sh', CHECK)
  const commands = {
    verifyPr: `/bin/bash '${check}'`,
    unitAll: 'echo units ok',
    failureList: 'cat "$SAEN_RUN_DIR/failures.txt"',
    checksForChange: `cat "$SAEN_MAP_DIR/map.json" > '${t.file('map')}' && echo x`,
    runChecks: `cat "$SAEN_FILES" > '${t.file('ran')}'; if grep -qx e2e/c007.js "$SAEN_FILES" && test -f broken; then echo c007 broke; exit 1; fi; echo ran`,
  }
  const settings = { layers: ['core', 'guard'], optIn: { agentLimits: true }, commands,
    fullCheck: { memoryMaxGb: 1, timeScale: 'fixed', minShards: 1, cpuPerShard: 1, timeoutMinutes: 10 },
    broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  epicRepo(s, Object.fromEntries(MANY.map((path) => [path, `${path}\n`])))
  say(`the repo is on ${BRANCH}; ${MANY.length} cut-to-be files on main`)
  const problems = []
  const want = (ok, why) => ok || problems.push(why)

  // 1. a green run on A0 keeps the map of the chain's own code
  const A0 = commit(s, 'the code', { 'app.js': 'v0\n', 'tests/app.test.js': TEST })
  units(s)
  const green = fullRun(s)
  say(`green run on A0: ${green.result?.state}, map: ${green.result?.map}`)
  if (green.result?.state !== 'passed' || green.result?.map !== 'kept') return { pass: false, figures: `the green run on A0 did not pass with its map kept (${green.result?.state}, map ${green.result?.map}): nothing to prove on` }

  // 2. the red and cut run on A
  const A = commit(s, 'red', { red: 'yes\n' })
  units(s)
  const red = fullRun(s, ['--again', AGAIN])
  const result = red.result ?? {}
  say(`red run on A: ${result.state}; failed ${JSON.stringify(result.failed)}; cut ${result.cut?.length}; complete ${result.complete}; redCut ${result.redCut}`)
  if (result.state !== 'failed' || result.cut?.length !== MANY.length) return { pass: false, figures: `the red run is not red and cut (${result.state}, ${result.cut?.length} cut)` }
  want(JSON.stringify(result.failed) === JSON.stringify(FAILED), `the red run's failed checks are ${JSON.stringify(result.failed)}`)

  // 3. the cut files cleared on A by a real cut re-run
  const cut = await ended(start(s, ['--record', 'cut-rerun', '--epic', EPIC, '--class', 'final', '--cpu', '1-1', '--mem', '1-1G', '--what', 'cut'], ['cat', ...MANY]))
  say(`cut re-run of ${MANY.length} files on A: exit ${cut.code}; ${tail(cut.said, 2)}`)
  want(cut.code === 0, `the cut re-run ended ${cut.code}`)

  // 4. the fix, its units and fail-before, one re-run of everything, the gate
  const C1 = commit(s, 'fix one', { 'app.js': 'v1\n' })
  units(s)
  const before = runKit(s, 'fail-before.mjs', ['run', '--epic', EPIC, '--', 'node', '{file}'], 5 * MIN)
  say(`fail-before: exit ${before.status}; ${tail(before.stdout)}`)
  want(before.status === 0, `the fail-before run exit ${before.status}: ${tail(before.stdout, 2)}`)
  clearOut(t)
  const rerun = runKit(s, 'rerun.mjs', ['--epic', EPIC, '--since', A], 10 * MIN)
  const rerunSaid = `${rerun.stdout ?? ''}${rerun.stderr ?? ''}`
  const ran = readText(t.file('ran')).split('\n').filter(Boolean)
  say(`rerun --since A: exit ${rerun.status}; ran ${ran.length} checks; the map it was given: ${readText(t.file('map')).trim() || 'none'}\n${rerunSaid.trim()}`)
  const wanted = [...FAILED, ...MANY, 'x'].sort()
  want(rerun.status === 0, `rerun --since A exit ${rerun.status}: ${tail(rerunSaid, 2)}`)
  want(JSON.stringify([...ran].sort()) === JSON.stringify(wanted), `the re-run ran ${ran.length} checks, not the 4 failures, the 109 cut files and x`)
  want(readText(t.file('map')).trim() === 'whole', `checksForChange got the map '${readText(t.file('map')).trim()}', not the green run's`)
  const gate = runKit(s, 'check-gate.mjs', ['pr', '--epic', EPIC], 5 * MIN)
  say(`check-gate pr on C1: exit ${gate.status}\n${`${gate.stdout}${gate.stderr}`.trim()}`)
  want(gate.status === 0, `the PR gate on C1 exit ${gate.status}: ${tail(gate.stdout, 2)}`)
  const runs = await fullRuns(s)
  const after = runs.filter((one) => one.commit !== A0 && one.commit !== A)
  want(after.length === 0, `${after.length} full runs after the red one`)

  // 5. the negative case: a fix that breaks a cut check is caught
  const C2 = commit(s, 'fix two breaks c007', { broken: 'yes\n' })
  units(s)
  clearOut(t)
  const caught = runKit(s, 'rerun.mjs', ['--epic', EPIC, '--since', C1], 10 * MIN)
  const caughtSaid = `${caught.stdout ?? ''}${caught.stderr ?? ''}`
  const ranAgain = readText(t.file('ran')).split('\n').filter(Boolean)
  say(`rerun --since C1 on C2: exit ${caught.status}; ran ${ranAgain.length}\n${caughtSaid.trim()}`)
  want(caught.status === 1 && caughtSaid.includes('c007 broke'), `the fix that breaks e2e/c007.js was not caught (exit ${caught.status})`)
  want(ranAgain.includes('e2e/c007.js'), 'the re-run after the second fix did not run the cut files again')
  const redGate = runKit(s, 'check-gate.mjs', ['pr', '--epic', EPIC], 5 * MIN)
  say(`check-gate pr on C2: exit ${redGate.status}; ${tail(redGate.stdout, 3)}`)
  want(redGate.status !== 0, 'the PR gate is green on the commit that broke a cut check')

  const text = `red run on ${A.slice(0, 12)}: ${result.failed?.length} failed, ${result.cut?.length} cut (redCut ${result.redCut === true}); cut re-run exit ${cut.code}; ` +
    `rerun --since A exit ${rerun.status}, ${ran.length} checks, map ${readText(join(t.out, 'map')).trim() || 'none'}; gate on ${C1.slice(0, 12)} exit ${gate.status}; ` +
    `full runs ${runs.length} (green A0, red A; ${after.length} after); negative: rerun exit ${caught.status}${caughtSaid.includes('c007 broke') ? ' (c007 broke)' : ''}, gate on ${C2.slice(0, 12)} exit ${redGate.status}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
