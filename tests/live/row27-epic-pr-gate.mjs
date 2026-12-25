/**
 * row27-epic-pr-gate.mjs — proof row 27, R2 of Epic 119 (kit 1.9.8; stories 119.3 and 119.4): the epic PR gate asks
 * for release entries that cover what the epic changed and a green batch check, never a full run; and a full run off
 * the default branch needs an owner ruling, used once.
 *
 * The repo (full-repo.mjs epicRepo, a fixture home by prove.mjs fixtureEnv): settings on main with commands.unitAll, a
 * route map (`app/billing/**` -> route:/billing, `app/home/**` -> route:/home) and a kit lock of 1.9.8, so the epic
 * 12-x (Ready today) is under the 1.9.8 rules; the epic branch `feature/epic-12-x` checked out. commands.verifyPr is a
 * script outside the repo that exits 0 at once. The owner's session log (in the fixture home) holds the Ready message
 * and two messages that ask for a full run.
 *
 *   1. C1 changes app/billing/pay.js and adds a test file: the batch check's unit part and the fail-before run, then
 *      `check-gate.mjs pr --epic 12-x`: refused, `epic 12-x registered no release check`.
 *   2. `release-checks.mjs add` of route:/home only, committed, units: pr refused naming route:/billing.
 *   3. `release-checks.mjs add` of route:/billing, committed, units, the final review of the head (review-record.mjs
 *      start, done; no guard layer: self-attested): pr passes (exit 0), with no full-run record.
 *   4. On the integration branch `full-check.mjs start` is refused naming the touched check (`batch-check.mjs --epic 12-x`); with
 *      `--owner-ruling` quoting the first owner message it starts, its lease label `<run id> rv <8 hex> ruling <8 hex>`
 *      (lead rulings R22, R24).
 *   5. A scratch branch with an empty commit: start refused; with `--epic 12-x --owner-ruling` quoting the second
 *      message it starts, label `<run id> ruling <8 hex>`; the same quote again is refused (used once).
 *
 * PASS: every step as said. 1.9.7 has no release-checks.mjs and no --owner-ruling: its pr asks for a full run at every
 * step and never names an entry, and both full-check starts with no ruling start (FAIL, quoting them).
 * Floors (else SKIP): user scopes, memory pressure at most 5. Each full run's lease asks 1 CPU and ends at once.
 * Everything is in temp folders: repo, state folder, home and session log.
 */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BRANCH, commit, EPIC, epicRepo, fullRuns, startFull, tools, units, waitFull } from './full-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { git, MIN, readText, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, waitFloors } from './scene.mjs'

const CHECK = ['#!/bin/bash', "# the proof scene's full check: green at once",
  'if [ -n "${SAEN_COMPLETE_FILE:-}" ]; then echo complete > "$SAEN_COMPLETE_FILE"; fi', 'echo full green', ''].join('\n')
const TEST = "const fs = require('node:fs')\nif (fs.readFileSync('app/billing/pay.js', 'utf8') !== 'two\\n') { console.log(`${__filename}: pay.js is not two`); process.exit(1) }\nconsole.log('ok')\n"
const ROUTES = { 'app/billing/**': ['route:/billing'], 'app/home/**': ['route:/home'] }
const TODAY = new Date().toISOString().slice(0, 10)
const READY = 'yes, ready to implement epic 12'
const Q1 = 'one full run on the integration branch for epic 12 now'
const Q2 = 'a full run on the scratch branch for epic 12 is fine'
const LOCK = `${JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.8', layers: ['core'], files: {} }, null, 2)}\n`
const json = (text) => { try { return JSON.parse(text) } catch { return null } }
const both = (ran) => `${ran.stdout ?? ''}${ran.stderr ?? ''}`
const first = (text, re) => String(text ?? '').split('\n').find((line) => re.test(line))?.trim() ?? 'no such line'
const hex8 = (text) => createHash('sha256').update(text).digest('hex').slice(0, 8)

/** `check-gate.mjs pr --epic 12-x`: { status, said }. */
function pr(s, step) {
  const ran = runKit(s, 'check-gate.mjs', ['pr', '--epic', EPIC], 5 * MIN)
  say(`check-gate pr (${step}): exit ${ran.status}\n${both(ran).trim()}`)
  return { status: ran.status, said: both(ran) }
}
/** A kit program, its output said: { status, said }. */
function kit(s, script, args) {
  const ran = runKit(s, script, args, 5 * MIN)
  say(`${script} ${args.join(' ')}: exit ${ran.status}\n${both(ran).trim()}`)
  return { status: ran.status, said: both(ran) }
}
/** The owner's session log of the repo in the fixture home: the Ready message 10 min ago, then the two rulings. */
function ownerLog(s) {
  const folder = join(s.env.HOME, '.claude', 'projects', s.dir.replace(/[^A-Za-z0-9]/g, '-'))
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const said = (text, ago) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: new Date(Date.now() - ago).toISOString(), message: { role: 'user', content: text } })
  const path = join(folder, `${randomUUID()}.jsonl`)
  writeFileSync(path, `${[said(READY, 10 * MIN), said(Q1, 5 * MIN), said(Q2, 4 * MIN)].join('\n')}\n`, { mode: 0o600 })
  say(`the owner's session log (fixture home): ${path}`)
}
/** The lease label of the broker's grant for run `id` ('none' when there is none); the run id in it may be cut. */
function labelOf(s, id) {
  const grants = readText(join(s.state, 'leases', 'events.jsonl')).split('\n').map(json).filter((one) => one?.type === 'grant')
  return grants.map((one) => String(one.what ?? '')).find((what) => id !== null && what.length > 0 && id.startsWith(what.split(' ')[0])) ?? 'none'
}
/** start, then (when it started) wait for its tiny run: { status, said, id, state }. */
function startAndWait(s, args) {
  const got = startFull(s, args)
  const state = got.id === null ? null : waitFull(s, got.id, 5 * MIN).result?.state ?? 'no result'
  return { ...got, state }
}

await runScene('row 27: the epic PR gate takes release entries and a green batch check; a full run needs an owner ruling', 20 * MIN, async (ctx) => {
  const t = tools()
  const check = t.write('check.sh', CHECK)
  const settings = { layers: ['core'], optIn: { agentLimits: true }, commands: { verifyPr: `/bin/bash '${check}'`, unitAll: 'echo units ok' },
    releaseChecks: { routeMap: ROUTES }, fullCheck: { memoryMaxGb: 1, timeScale: 'fixed', minShards: 1, cpuPerShard: 1, timeoutMinutes: 5 },
    broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  fixtureEnv(s.env)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return (process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`), { skip: figures.skip })
  epicRepo(s, { '.saen/process-kit.lock.json': LOCK, 'app/billing/pay.js': 'one\n', 'app/home/index.js': 'one\n',
    [`docs/epics/${EPIC}/README.md`]: `# Epic 12: the proof scene\n\n## Approvals\n\n- **Ready to implement**: ${TODAY}, the owner: "${READY}"\n` })
  ownerLog(s)
  say(`the repo is on ${BRANCH}; main has the route map and a 1.9.8 lock`)
  const problems = []
  const want = (ok, why) => ok || problems.push(why)

  // 1. a billing change with no entry
  commit(s, 'the billing change', { 'app/billing/pay.js': 'two\n', 'tests/pay.test.js': TEST })
  units(s)
  const before = kit(s, 'fail-before.mjs', ['run', '--epic', EPIC, '--', 'node', '{file}'])
  want(before.status === 0, `the fail-before run exit ${before.status}`)
  const none = pr(s, 'no entry')
  want(none.status === 1 && none.said.includes(`checks: epic ${EPIC} registered no release check`), `pr with no entry: exit ${none.status}, not 'registered no release check'`)

  // 2. an entry that misses the route
  const home = kit(s, 'release-checks.mjs', ['add', '--epic', EPIC, '--what', 'the home page', '--verify', 'route:/home', '--evidence', 'test'])
  commit(s, 'the home entry')
  units(s)
  const miss = pr(s, 'route:/home only')
  want(home.status === 0 && miss.status === 1 && miss.said.includes('checks: no release entry for route:/billing (app/billing/pay.js)'), `pr with route:/home only: add exit ${home.status}, pr exit ${miss.status}, not naming route:/billing`)

  // 3. a covering entry and a green batch check: passed, with no full run
  const billing = kit(s, 'release-checks.mjs', ['add', '--epic', EPIC, '--what', 'the billing page', '--verify', 'route:/billing', '--evidence', 'test'])
  commit(s, 'the billing entry')
  units(s)
  // the final review of the head comes before the epic PR (the PR fix pass; lead ruling R40); no guard layer here, so
  // its done is self-attested, as step 4 said before
  const head = git(s, 'rev-parse', 'HEAD').trim()
  const review = kit(s, 'review-record.mjs', ['start', '--epic', EPIC, '--commit', head, '--kind', 'final'])
  const rid = /^(r[0-9a-f]{12})$/m.exec(review.said)?.[1] ?? null
  const done = rid === null ? { status: null } : kit(s, 'review-record.mjs', ['done', '--id', rid, '--findings', 'none'])
  want(rid !== null && done.status === 0, `the final review: start exit ${review.status}, done exit ${done.status}`)
  const covered = pr(s, 'covering entry')
  const runsAtPr = (await fullRuns(s)).length
  want(billing.status === 0 && covered.status === 0 && runsAtPr === 0, `pr with a covering entry: add exit ${billing.status}, pr exit ${covered.status}, full-run records ${runsAtPr}`)

  // 4. the integration branch (its final review done in step 3): refused with no ruling, started with one
  const onEpic = startAndWait(s, [])
  want(onEpic.id === null && onEpic.status === 3 && onEpic.said.includes(`node .saen/batch-check.mjs --epic ${EPIC}`), `full-check start on ${BRANCH} with no ruling: ${onEpic.id ? `STARTED (${onEpic.state})` : `exit ${onEpic.status}`}, not refused naming the touched check`)
  const ruled = startAndWait(s, ['--owner-ruling', Q1])
  const ruledLabel = labelOf(s, ruled.id)
  want(ruled.id !== null && ruled.state === 'passed' && rid !== null && ruledLabel.endsWith(` rv ${rid.slice(1, 9)} ruling ${hex8(Q1)}`), `full-check start --owner-ruling on ${BRANCH}: ${ruled.id ? `${ruled.state}, label '${ruledLabel}'` : `exit ${ruled.status}`}`)

  // 5. a scratch branch: refused with no ruling, started with one, the same quote again refused
  git(s, 'switch', '-q', '-c', 'scratch')
  commit(s, 'scratch')
  const onScratch = startAndWait(s, [])
  want(onScratch.id === null && onScratch.status === 3 && /full run rule: /.test(onScratch.said), `full-check start on scratch with no ruling: ${onScratch.id ? `STARTED (${onScratch.state})` : `exit ${onScratch.status}`}, not refused by the full run rule`)
  const scratchRuled = startAndWait(s, ['--epic', EPIC, '--owner-ruling', Q2])
  const scratchLabel = labelOf(s, scratchRuled.id)
  want(scratchRuled.id !== null && scratchRuled.state === 'passed' && scratchLabel === `${scratchRuled.id} ruling ${hex8(Q2)}`.slice(0, 64), `full-check start --owner-ruling on scratch: ${scratchRuled.id ? `${scratchRuled.state}, label '${scratchLabel}'` : `exit ${scratchRuled.status}`}`)
  const again = startAndWait(s, ['--epic', EPIC, '--owner-ruling', Q2])
  want(again.id === null && again.status === 3 && /used for full run \S+ already/.test(again.said), `the same quote again: ${again.id ? 'STARTED' : `exit ${again.status}`}, not refused as used`)

  const started = (run) => (run.id ? `STARTED (${run.state})` : `refused exit ${run.status}`)
  const quote = (run) => (run.status === 0 ? 'exit 0' : `exit ${run.status} '${first(run.said, /^checks: /)}'`)
  const lacks = [existsSync(join(s.kit, 'release-checks.mjs')) ? '' : 'release-checks.mjs', /--owner-ruling/.test(both(runKit(s, 'full-check.mjs', ['--help'], MIN))) ? '' : '--owner-ruling'].filter(Boolean)
  const text = `${lacks.length ? `this kit has no ${lacks.join(' and no ')}; ` : ''}pr: no entry ${quote(none)}; route:/home only ${quote(miss)}; covering entry ${quote(covered)}, full-run records ${runsAtPr}` +
    `${covered.status === 0 ? '' : `, entry lines ${(covered.said.match(/release entr|release check/g) ?? []).length}`}; ` +
    `full-check on ${BRANCH}: no ruling ${started(onEpic)}${onEpic.id ? '' : ` '${first(onEpic.said, /refused/)}'`}, ruled ${started(ruled)} label '${ruledLabel.replace(/^\S+ /, '<run> ')}'; ` +
    `scratch: no ruling ${started(onScratch)}, ruled ${started(scratchRuled)} label '${scratchLabel.replace(/^\S+ /, '<run> ')}', same quote again ${started(again)}${again.id ? '' : ` '${first(again.said, /used for full run/)}'`}`
  process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
