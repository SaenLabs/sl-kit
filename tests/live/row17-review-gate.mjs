/**
 * row17-review-gate.mjs — proof row 17, P1 of Epic 118 (kit 1.9.7): no full check before the final review (stories
 * 118.2, 118.7, 118.13). On an epic's integration branch a run of commands.verifyPr needs a done final review of the
 * same code; 1.9.6 starts a full check with no review at all (FAIL).
 *
 * The repo (full-repo.mjs epicRepo): settings on main (the local gate on, the watchman on with fix off, the full check
 * of row 6: 1 CPU, timeScale fixed), pushed to a bare origin of the scene's own with origin/HEAD set, so the default
 * branch's checks settings are read as a product reads them; the epic branch `feature/epic-12-x` checked out.
 * commands.verifyPr is a script outside the repo that passes in 2 s. Every program is the copy's own (`--kit`), with
 * the scene's state folder and home; nothing is mocked.
 *
 *   1. A (app.js and a test file): the batch check's unit part, then `full-check.mjs start`: refused, and the refusal
 *      names `review-record.mjs start --epic 12-x`. `local-gate.mjs verify` and the pre-push hook (`local-gate.mjs
 *      hook pre-push`, git's stdin line for the epic branch) are refused by the same rule.
 *   2. `review-record.mjs start --epic 12-x --commit A --kind final`, then `done --findings M1` (no guard layer:
 *      self-attested).
 *   3. B (the fix of M1, app.js) bound with `review-record.mjs fixed --id <id> --commit B`; C (a test file changed). On
 *      C: units, then the full check starts and passes; the broker's grant event names `<run id> review <id>`; verify
 *      runs and passes, and the pre-push hook lets the branch go.
 *   4. D (app.js changed again, no record): the full check, verify and the pre-push hook are refused, naming app.js.
 *   5. The driver's order: the copy's drive-steps.mjs next(), fed a one-story epic whose every step ends ok (the final
 *      review with 1 finding): the final gate runs units, fail-before, the security and final reviews, the fix, units,
 *      and one full run, in that order.
 *   6. An old kit's full run (kit/core/.saen of v1.9.6, `git archive 79211c2` of this repo) started on D, with no
 *      record: one full watchman pass (`watchman.mjs pass`, fix off) of the copy opens a `full-before-review` item.
 *
 * PASS: every step as said. On 1.9.6, step 1 starts the full run (and the record commands do not exist): FAIL.
 * Floors (else SKIP): user scopes, memory pressure at most 5. The full check's lease asks 1 CPU.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { BRANCH, commit, EPIC, epicRepo, startFull, tools, units, waitFull } from './full-repo.mjs'
import { git, incidents, incidentText, MIN, readText, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, temp, waitFloors } from './scene.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '..', '..')
const OLD = '79211c2' // v1.9.6
const CHECK = ['#!/bin/bash', '# the proof scene\'s full check: green in 2 s', 'sleep 2',
  'if [ -n "${SAEN_COMPLETE_FILE:-}" ]; then echo complete > "$SAEN_COMPLETE_FILE"; fi', 'echo full green', ''].join('\n')
const TEST = "const fs = require('node:fs')\nif (!fs.existsSync('app.js')) process.exit(1)\nconsole.log('ok')\n"
const ZERO = '0'.repeat(40)
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
const tail = (text, n = 3) => String(text ?? '').trim().split('\n').slice(-n).join(' | ')
const both = (ran) => `${ran.stdout ?? ''}${ran.stderr ?? ''}`

/** The pre-push hook as git runs it for the epic branch at `sha`: { status, said }. */
function prePush(s, origin, sha) {
  const ran = spawnSync(process.execPath, [join(s.kit, 'local-gate.mjs'), 'hook', 'pre-push', 'origin', origin],
    { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: 10 * MIN, input: `refs/heads/${BRANCH} ${sha} refs/heads/${BRANCH} ${ZERO}\n` })
  say(`pre-push on ${sha.slice(0, 12)}: exit ${ran.status}\n${both(ran).trim()}`)
  return { status: ran.status, said: both(ran) }
}
/** `local-gate.mjs verify`: { status, said }. */
function verify(s) {
  const ran = runKit(s, 'local-gate.mjs', ['verify'], 10 * MIN)
  say(`local-gate verify: exit ${ran.status}\n${both(ran).trim()}`)
  return { status: ran.status, said: both(ran) }
}
/** `review-record.mjs <args>`: { status, said }. */
function record(s, args) {
  const ran = runKit(s, 'review-record.mjs', args, MIN)
  say(`review-record ${args.join(' ')}: exit ${ran.status}\n${both(ran).trim()}`)
  return { status: ran.status, said: both(ran) }
}
/** The driver's final-gate order from the copy's drive-steps.mjs next(): every step it asks for ends ok (the final
 * review with one finding), until full:1 or the end. -> the steps in the order asked, or an error text. */
async function driverOrder(kit) {
  try {
    const { next } = await import(pathToFileURL(join(kit, 'drive-steps.mjs')).href)
    const steps = Object.fromEntries(['build:1.1', 'review:1.1', 'ready:1.1', 'merge:1.1', 'check:1.1'].map((id) => [id, { state: 'ok' }]))
    const f = { stories: [{ id: '1.1', batch: 1, model: 'sonnet', screens: false }], merged: ['1.1'], steps, slots: 4, noPush: true, first: '1.1', screens: false }
    const order = []
    for (let round = 0; round < 30; round += 1) {
      const got = next(f)
      if (got.done || got.stop || got.start.length === 0) break
      order.push(got.start.join('+'))
      for (const id of got.start) steps[id] = { state: 'ok', ...(id === 'final' ? { findings: 1 } : id === 'security' ? { findings: 0 } : {}) }
      if (got.start.includes('full:1')) break
    }
    return order
  } catch (error) {
    return `error: ${String(error.message ?? error).split('\n')[0]}`
  }
}

await runScene('row 17: no full check before the final review', 25 * MIN, async (ctx) => {
  const t = tools()
  const check = t.write('check.sh', CHECK)
  const settings = { layers: ['core'], optIn: { localGate: true, agentLimits: true }, commands: { verifyPr: `/bin/bash '${check}'`, unitAll: 'echo units ok' },
    fullCheck: { memoryMaxGb: 1, timeScale: 'fixed', minShards: 1, cpuPerShard: 1, timeoutMinutes: 10 },
    watchman: { enabled: true, everyMin: 5, fix: 'off' }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  epicRepo(s)
  const origin = join(temp('kit-live-origin-'), 'origin.git')
  mkdirSync(origin)
  spawnSync('git', ['init', '-q', '--bare', origin], { env: s.env })
  git(s, 'remote', 'add', 'origin', origin), git(s, 'push', '-q', 'origin', 'main'), git(s, 'fetch', '-q', 'origin'), git(s, 'remote', 'set-head', 'origin', 'main')
  say(`the repo is on ${BRANCH}; origin ${origin} has main`)
  const problems = []
  const want = (ok, why) => ok || problems.push(why)

  // 1. no review record: the full check, verify and the push are refused
  const A = commit(s, 'the code', { 'app.js': 'v0\n', 'tests/app.test.js': TEST })
  units(s)
  const none = startFull(s)
  const named = /review-record\.mjs start --epic 12-x/.test(none.said)
  want(none.id === null && none.status !== 0 && named, `with no review record the full check ${none.id ? `started (${none.id})` : `exit ${none.status}`}${named ? '' : ', not naming review-record.mjs start'}`)
  if (none.id !== null) waitFull(s, none.id)
  const verifyNone = verify(s)
  want(verifyNone.status !== 0 && /review/.test(verifyNone.said), `verify with no review record exit ${verifyNone.status}`)
  const pushNone = prePush(s, origin, A)
  want(pushNone.status !== 0 && /final review comes before/.test(pushNone.said), `the pre-push hook with no review record exit ${pushNone.status}`)

  // 2. the final review of A, with one finding
  const started = record(s, ['start', '--epic', EPIC, '--commit', A, '--kind', 'final'])
  const id = /^(r[0-9a-f]{12})$/m.exec(started.said)?.[1] ?? null
  want(started.status === 0 && id !== null, `review-record start exit ${started.status}`)
  const done = id === null ? { status: null } : record(s, ['done', '--id', id, '--findings', 'M1'])
  want(done.status === 0, `review-record done exit ${done.status}`)

  // 3. the fix, recorded; a test change; the full check starts and passes
  const B = commit(s, 'fix M1', { 'app.js': 'v1\n' })
  const fixed = id === null ? { status: null } : record(s, ['fixed', '--id', id, '--commit', B])
  want(fixed.status === 0, `review-record fixed exit ${fixed.status}`)
  const C = commit(s, 'a test change', { 'tests/app.test.js': `${TEST}// one more line\n` })
  units(s)
  const go = startFull(s)
  const ran = go.id === null ? null : waitFull(s, go.id)
  want(go.id !== null && ran?.result?.state === 'passed', `after the review, the fix and a test change the full check ${go.id === null ? `did not start (exit ${go.status}: ${tail(go.said, 1)})` : `ended ${ran?.result?.state}`}`)
  const grants = readText(join(s.state, 'leases', 'events.jsonl')).split('\n').map(json).filter((one) => one?.type === 'grant')
  const label = grants.map((one) => String(one.what ?? '')).find((what) => go.id !== null && what.startsWith(go.id)) ?? 'none'
  want(id !== null && label === `${go.id} review ${id}`, `the full run's lease label is '${label}', not '<run> review ${id}'`)
  const verifyC = verify(s)
  want(verifyC.status === 0 && /review rule: final review/.test(verifyC.said), `verify on C exit ${verifyC.status}`)
  const pushC = prePush(s, origin, C)
  want(pushC.status === 0, `the pre-push hook on C exit ${pushC.status}`)

  // 4. an unrecorded code change after the review is refused
  const D = commit(s, 'a code change with no record', { 'app.js': 'v2\n' })
  units(s)
  const after = startFull(s)
  want(after.id === null && after.status !== 0 && /code changed: app\.js/.test(after.said), `after an unrecorded code change the full check ${after.id ? 'started' : `exit ${after.status}`}`)
  if (after.id !== null) waitFull(s, after.id)
  const verifyD = verify(s)
  want(verifyD.status !== 0 && /code changed: app\.js/.test(verifyD.said), `verify on D exit ${verifyD.status}`)
  const pushD = prePush(s, origin, D)
  want(pushD.status !== 0 && /code changed: app\.js/.test(pushD.said), `the pre-push hook on D exit ${pushD.status}`)

  // 5. the driver's order
  const order = await driverOrder(s.kit)
  const at = (step) => (Array.isArray(order) ? order.findIndex((one) => one.split('+').includes(step)) : -1)
  const orderOk = Array.isArray(order) && at('units:1') === 0 && at('failbefore') > at('units:1') && at('final') > at('failbefore') && at('security') === at('final') &&
    at('finalfix') > at('final') && at('units:2') > at('finalfix') && at('full:1') > at('units:2') && order.filter((one) => one.includes('full:')).length === 1
  say(`the driver's final gate: ${Array.isArray(order) ? order.join(' > ') : order}`)
  want(orderOk, `the driver's order is ${Array.isArray(order) ? order.join(' > ') : order}`)

  // 6. an old kit's full run with no record, then one full watchman pass
  const oldKit = temp('kit-live-old-')
  const archived = spawnSync('bash', ['-c', `git -C '${REPO}' archive ${OLD} kit/core/.saen | tar -x -C '${oldKit}'`], { encoding: 'utf8', timeout: 60_000 })
  const oldFull = join(oldKit, 'kit', 'core', '.saen', 'full-check.mjs')
  let oldRun = 'not run'
  if (archived.status !== 0 || !existsSync(oldFull)) want(false, `the v1.9.6 kit could not be taken from ${OLD}: ${tail(archived.stderr, 1)}`)
  else {
    const old = spawnSync(process.execPath, [oldFull, 'start'], { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: 120_000 })
    const oldId = /^(?:started|queued): (\S+)/m.exec(both(old))?.[1] ?? null
    say(`the v1.9.6 full-check start on D: exit ${old.status}\n${both(old).trim()}`)
    if (oldId !== null) {
      if (s.fullRuns === undefined) s.fullRuns = []
      s.fullRuns.push(oldId)
      const waited = spawnSync(process.execPath, [join(oldKit, 'kit', 'core', '.saen', 'full-check.mjs'), 'wait', '--run', oldId], { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: 10 * MIN })
      oldRun = `${oldId.slice(0, 14)}…, wait exit ${waited.status}`
    } else oldRun = `did not start (exit ${old.status})`
    want(oldId !== null, `the v1.9.6 full run on D ${oldRun}`)
  }
  const pass = spawnSync(process.execPath, [join(s.kit, 'watchman.mjs'), 'pass'], { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: 5 * MIN })
  say(`watchman pass: exit ${pass.status}\n${both(pass).trim() || '(no lines)'}`)
  const items = incidents(s).filter((one) => one.rule === 'full-before-review')
  const seen = items.length > 0 || /full-before-review/.test(both(pass))
  want(seen, `the watchman pass opened no full-before-review item (incidents: ${incidentText(incidents(s))})`)

  const text = `no record: full-check ${none.id ? 'STARTED' : `refused (exit ${none.status}${named ? ', names review-record.mjs start' : ''})`}, verify exit ${verifyNone.status}, pre-push exit ${pushNone.status}; ` +
    `review ${id ?? 'none'} (start ${started.status}, done ${done.status}, fixed ${fixed.status}); after fix + test change: full-check ${go.id ? ran?.result?.state : `not started (exit ${go.status})`}, lease '${label.replace(/^w\S+ /, '<run> ')}', verify exit ${verifyC.status}, pre-push exit ${pushC.status}; ` +
    `unrecorded code change: full-check ${after.id ? 'STARTED' : `refused (exit ${after.status})`}, verify exit ${verifyD.status}, pre-push exit ${pushD.status}; ` +
    `driver: ${Array.isArray(order) ? order.join(' > ') : order}; old-kit run ${oldRun}: watchman full-before-review items ${items.length}${seen && items.length === 0 ? ' (in its output)' : ''}`
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
