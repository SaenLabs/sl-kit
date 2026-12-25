/**
 * row26-release-checklist.mjs — proof row 26, R1 of Epic 119 (kit 1.9.8): the release checklist (story 119.2). Each
 * epic adds what the release must verify to its own chained file through `release-checks.mjs add`, on its integration
 * branch; the release goes start, release run, tick, close; a hand edit is found; a tick before the start is refused.
 * 1.9.7 has no checklist: two epics merge and a release run starts on the default branch with nothing registered and
 * nothing refused (FAIL).
 *
 * The repo (scene.mjs makeScene): settings on main (the full check of row 17: 1 CPU, a 2 s green script outside the
 * repo) and a kit lock naming 1.9.8 (the repo has taken 1.9.8, as the unit tests' repos do: the copy's own kit.json
 * still says 1.9.7 until the release bump), the folders of epics 12-alpha and 13-beta, pushed to a bare origin of the
 * scene's own with origin/HEAD set. Every program is the copy's own (`--kit`), with the scene's state folder and the
 * fixture home (prove.mjs fixtureEnv), so the owner's session log is <fixture home>/.claude/projects/<repo>/<id>.jsonl.
 *
 *   1. feature/epic-12-alpha: `add --epic 12-alpha --verify route:/billing --evidence test` (with a test file in the
 *      same commit); feature/epic-13-beta: `add --epic 13-beta --verify manual:phone checkout --evidence manual`.
 *      Both merged into main (--no-ff) and pushed.
 *   2. The release run on the default branch: `full-check.mjs start` on main's tip, waited to its end, and `status`
 *      at that commit: 1.9.8 lists both entries open (registered); 1.9.7 has no checklist at all.
 *   3. `tick --id 12-1` before any start: refused.
 *   4. `start --version 1.0.0`; a fixture passing release-run record of 1.0.0 on the start commit, written by the
 *      copy's own check-records-next.mjs writeReleaseRun (the kind 119.4's runner writes; row 28 makes a real one).
 *   5. `tick --id 12-1 --evidence run:<record id> --evidence test:<file>`; the owner's message in the fixture session
 *      log (CLAUDE_CODE_SESSION_ID names it), then `tick --id 13-1 --evidence quote:<words of it>`; status: 0 open,
 *      2 ticked.
 *   6. A hand edit of one row of next/12-alpha.md (its text changed, its hash kept): `status` exits 1 naming the row;
 *      the file is put back.
 *   7. `close --version 1.0.0`: docs/releases/checks/1.0.0/ holds both epic files and _release.md; next/ only a new
 *      _release.md.
 *
 * PASS: every step as said. On 1.9.7 step 1 registers nothing (no release-checks.mjs), step 2's full run starts and
 * ends on main with no checklist, nothing is refused, and no version folder is written: FAIL, quoting its output.
 * Floors (else SKIP): user scopes, memory pressure at most 5. Everything is in temp folders, removed at the end.
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { commit, put, startFull, tools, waitFull } from './full-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { git, MIN, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, temp, waitFloors } from './scene.mjs'

const [A, B] = ['12-alpha', '13-beta']
const CHECK = ['#!/bin/bash', '# the proof scene\'s full check: green in 2 s', 'sleep 2',
  'if [ -n "${SAEN_COMPLETE_FILE:-}" ]; then echo complete > "$SAEN_COMPLETE_FILE"; fi', 'echo full green', ''].join('\n')
const NEXT = 'docs/releases/checks/next'
const OWNER_WORDS = 'I checked 13-1 myself: the phone checkout works end to end on my phone' // the quote names the entry (R40)
const RUN_ID = `w${'0123456789ab'}-20261225T100000000-0123abcd` // the shape full-check.mjs names a run
const both = (ran) => `${ran.stdout ?? ''}${ran.stderr ?? ''}`.trim()
const first = (text) => String(text ?? '').split('\n')[0].slice(0, 220)
/** The line of full-check start that says what it did. */
const told = (text) => (String(text ?? '').split('\n').find((line) => /^(started|queued): |refused/.test(line)) ?? first(text)).slice(0, 220)

/** `release-checks.mjs <args>` of the copy, in the scene's repo: { status, said }. */
function rc(s, args, env = {}) {
  if (!existsSync(join(s.kit, 'release-checks.mjs'))) { // 1.9.7: no checklist program, so nothing is registered or refused
    say(`release-checks ${args.join(' ')}: release-checks.mjs is not in this copy of the kit`)
    return { status: null, said: 'release-checks.mjs is not in this copy of the kit' }
  }
  const ran = spawnSync(process.execPath, [join(s.kit, 'release-checks.mjs'), ...args], { cwd: s.dir, env: { ...s.env, ...env }, encoding: 'utf8', timeout: 2 * MIN })
  say(`release-checks ${args.join(' ')}: exit ${ran.status}\n${both(ran)}`)
  return { status: ran.status, said: both(ran) }
}

/** The fixture release-run record, written by the copy's own writeReleaseRun in a child with the scene's env (the
 * fixture home's guard included). -> its id (12 hex) or null, and what the child said. */
function releaseRecord(s, version, commitId) {
  const record = { v: 1, time: new Date().toISOString(), kind: 'release-run', version, commit: commitId, clean: true, what: 'pass', run: RUN_ID, lease: null }
  const code = [`const r = await import(${JSON.stringify(pathToFileURL(join(s.kit, 'check-records.mjs')).href)})`,
    `const n = await import(${JSON.stringify(pathToFileURL(join(s.kit, 'check-records-next.mjs')).href)})`,
    `const store = { chained: r.chained, appendChained: r.appendChained, storeName: r.storeName, isRecord: r.isRecord }`,
    `const hash = n.writeReleaseRun(${JSON.stringify(record)}, { ...r.SYSTEM, cwd: () => process.cwd() }, store)`,
    'console.log(`record: ${hash.slice(0, 12)}`)'].join('\n')
  const ran = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: MIN })
  say(`the fixture release-run record (writeReleaseRun of the copy): exit ${ran.status}\n${both(ran)}`)
  return { id: /^record: ([0-9a-f]{12})$/m.exec(ran.stdout ?? '')?.[1] ?? null, said: ran.status === 0 ? both(ran) : (both(ran).split('\n').find((line) => /Error/.test(line)) ?? both(ran)) }
}

/** The owner's session log of the repo in the fixture home: one typed message, now. -> the session id. */
function ownerSays(s, text) {
  const session = randomUUID()
  const folder = join(s.env.HOME, '.claude', 'projects', s.dir.replace(/[^A-Za-z0-9]/g, '-'))
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const line = { type: 'user', origin: { kind: 'human' }, sessionId: session, timestamp: new Date().toISOString(), message: { role: 'user', content: text } }
  writeFileSync(join(folder, `${session}.jsonl`), `${JSON.stringify(line)}\n`, { mode: 0o600 })
  say(`the owner's message in the fixture session log ${session}.jsonl: "${text}"`)
  return session
}

/** An epic's integration branch from main: `add` (its own args), the add's commit with `files`, merged into main. */
function epicAdds(s, epic, addArgs, files = {}) {
  git(s, 'checkout', '-q', '-b', `feature/epic-${epic}`, 'main')
  const added = rc(s, ['add', '--epic', epic, ...addArgs])
  commit(s, `the checks of ${epic}`, files)
  git(s, 'checkout', '-q', 'main')
  git(s, 'merge', '-q', '--no-ff', `feature/epic-${epic}`, '-m', `merge ${epic}`)
  return { ...added, id: /^(\d+-\d+)$/m.exec(added.said)?.[1] ?? null }
}

await runScene('row 26: the release checklist (R1)', 20 * MIN, async (ctx) => {
  const t = tools()
  const check = t.write('check.sh', CHECK)
  const settings = { schemaVersion: 1, layers: ['core'], optIn: { agentLimits: true }, commands: { verifyPr: `/bin/bash '${check}'`, unitAll: 'echo units ok' },
    fullCheck: { memoryMaxGb: 1, timeScale: 'fixed', minShards: 1, cpuPerShard: 1, timeoutMinutes: 10 }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  fixtureEnv(s.env)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const base = commit(s, 'the kit lock and the epics', { '.saen/process-kit.lock.json': `${JSON.stringify({ kitVersion: '1.9.8' })}\n`,
    [`docs/epics/${A}/README.md`]: '# Epic 12: alpha\n', [`docs/epics/${B}/README.md`]: '# Epic 13: beta\n', 'app/billing.js': 'one\n' })
  const origin = join(temp('kit-live-origin-'), 'origin.git')
  mkdirSync(origin)
  spawnSync('git', ['init', '-q', '--bare', origin], { env: s.env })
  git(s, 'remote', 'add', 'origin', origin)
  const push = () => (git(s, 'push', '-q', 'origin', 'main'), git(s, 'fetch', '-q', 'origin'))
  push(), git(s, 'remote', 'set-head', 'origin', 'main')
  const problems = []
  const want = (ok, why) => ok || problems.push(why)

  // 1. two epics add on their integration branches, then merge
  const route = epicAdds(s, A, ['--what', 'the billing page', '--verify', 'route:/billing', '--paths', 'app/**', '--evidence', 'test'],
    { 'tests/billing.test.mjs': "import assert from 'node:assert'\nassert.ok(true)\n" })
  const manual = epicAdds(s, B, ['--what', 'checkout on a phone', '--verify', 'manual:phone checkout', '--evidence', 'manual'])
  push()
  want(route.id === '12-1' && manual.id === '13-1', `add printed ${route.id ?? `nothing (exit ${route.status}: ${first(route.said)})`} and ${manual.id ?? `nothing (exit ${manual.status}: ${first(manual.said)})`}, not 12-1 and 13-1`)

  // 2. the release run on the default branch, and what is registered at that commit
  const mainTip = git(s, 'rev-parse', 'HEAD').trim()
  const unitsRun = runKit(s, 'batch-check.mjs', ['--epic', A, '--base', base, '--parts', 'units'], 10 * MIN)
  say(`batch-check --epic ${A} --parts units on main: exit ${unitsRun.status}\n${both(unitsRun)}`)
  const full = startFull(s)
  const ended = full.id === null ? null : waitFull(s, full.id)
  const registered = rc(s, ['status'])
  const listed = registered.status === 0 && /^12-1 12-alpha open the billing page$/m.test(registered.said) && /^13-1 13-beta open checkout on a phone$/m.test(registered.said)
  const files = existsSync(join(s.dir, NEXT)) ? readdirSync(join(s.dir, NEXT)).sort() : []
  const runText = full.id === null ? `full-check start exit ${full.status}: ${told(full.said)}` : `full-check start on main ${mainTip.slice(0, 12)} '${told(full.said)}', ended ${ended?.result?.state ?? '?'}`
  want(full.id !== null && ended?.result?.state === 'passed', `the release run on main: ${runText}`)
  want(listed, `the release run on main: ${runText}, with ${files.length === 0 ? 'no checklist file (docs/releases/checks/next absent)' : `next/ ${files.join(', ')}`} and status exit ${registered.status} '${first(registered.said)}': both epics' entries not registered`)

  // 3. tick before start
  const early = rc(s, ['tick', '--id', '12-1', '--evidence', 'test:tests/billing.test.mjs'])
  want(early.status === 1 && /refused: no start row/.test(early.said), `tick before start: exit ${early.status} '${first(early.said)}', not refused for no start row`)

  // 4. start; the fixture release-run record on the start commit
  const startCommit = git(s, 'rev-parse', 'HEAD').trim()
  const started = rc(s, ['start', '--version', '1.0.0'])
  want(started.status === 0 && started.said.startsWith(`started: release 1.0.0 on ${startCommit.slice(0, 12)}`), `start exit ${started.status}: ${first(started.said)}`)
  const record = releaseRecord(s, '1.0.0', startCommit)
  want(record.id !== null, `no fixture release-run record: ${first(record.said)}`)

  // 5. the ticks: the route entry with the record id, the manual one with the owner's words
  const tickRoute = rc(s, ['tick', '--id', '12-1', '--evidence', `run:${record.id ?? '000000000000'}`, '--evidence', 'test:tests/billing.test.mjs'])
  want(tickRoute.status === 0 && /^ticked: 12-1$/m.test(tickRoute.said), `tick 12-1 exit ${tickRoute.status}: ${first(tickRoute.said)}`)
  await new Promise((done) => setTimeout(done, 1100)) // the owner's message is newer than the start row
  const session = ownerSays(s, OWNER_WORDS)
  const tickManual = rc(s, ['tick', '--id', '13-1', '--evidence', 'quote:13-1 myself: the phone checkout works end to end'], { CLAUDE_CODE_SESSION_ID: session })
  want(tickManual.status === 0 && /^ticked: 13-1$/m.test(tickManual.said), `tick 13-1 exit ${tickManual.status}: ${first(tickManual.said)}`)
  const ticked = rc(s, ['status'])
  want(/^entries: 0 open, 2 ticked$/m.test(ticked.said), `status after the ticks: ${ticked.said.split('\n').at(-1)}`)

  // 6. a hand edit of one row: status exits 1 naming it; put back
  const path = join(s.dir, NEXT, `${A}.md`)
  const was = existsSync(path) ? readFileSync(path, 'utf8') : null
  let edited = { status: null, said: 'no epic file to edit' }
  if (was !== null) {
    put(s, `${NEXT}/${A}.md`, was.replace('the billing page', 'the billing pages'))
    edited = rc(s, ['status'])
    put(s, `${NEXT}/${A}.md`, was)
  }
  want(edited.status === 1 && /12-alpha\.md/.test(edited.said) && /12-1/.test(edited.said), `status after a hand edit: exit ${edited.status} '${first(edited.said)}'`)

  // 7. close writes the version folder
  const closed = rc(s, ['close', '--version', '1.0.0'])
  const folder = join(s.dir, 'docs', 'releases', 'checks', '1.0.0')
  const kept = existsSync(folder) ? readdirSync(folder).sort() : []
  const left = existsSync(join(s.dir, NEXT)) ? readdirSync(join(s.dir, NEXT)).sort() : []
  want(closed.status === 0 && kept.join() === `${A}.md,${B}.md,_release.md` && left.join() === '_release.md',
    `close exit ${closed.status} '${first(closed.said)}': 1.0.0/ holds ${kept.join(', ') || 'nothing'}, next/ ${left.join(', ') || 'nothing'}`)

  const text = `add: ${route.id ?? 'none'} and ${manual.id ?? 'none'}; release run on main: ${runText}; status there: ${listed ? 'both open' : `exit ${registered.status}`}; ` +
    `tick before start: exit ${early.status}; start: exit ${started.status}; record ${record.id ?? 'none'}; ticks: 12-1 exit ${tickRoute.status}, 13-1 exit ${tickManual.status}; ` +
    `hand edit: status exit ${edited.status}; close: exit ${closed.status}, 1.0.0/ ${kept.join(', ') || 'not written'}`
  process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
  if (!existsSync(join(s.kit, 'release-checks.mjs'))) { // 1.9.7: the bad outcome it allows, from its own programs
    const quoted = `1.9.7: epics ${A} and ${B} merged into main with nothing registered (no release-checks.mjs; docs/releases/checks ${existsSync(join(s.dir, 'docs', 'releases', 'checks')) ? 'there' : 'not there'}); ` +
      `${runText}, nothing refused; no tick, start or close to refuse or record; ${existsSync(folder) ? 'a' : 'no'} docs/releases/checks/1.0.0`
    return { pass: false, figures: `${quoted} | ${text}` }
  }
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
