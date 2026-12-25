/**
 * row28-release-gate.mjs — proof row 28, R3 of Epic 119 (kit 1.9.8): the full run at release (stories 119.4 and the
 * checklist part of 119.2). On the default branch, after `release-checks.mjs start` and a done release review of that
 * start commit, the full run takes a lease of class `release` (as `broker.mjs status` shows it, labelled
 * `<run id> rel <v> rv <8 hex>`, lead rulings R22/R24) and leaves a `release-run` record; `--no-review` is refused on a
 * release run. 1.9.7 starts it as class `final` with no review, no checklist and no record of the release (FAIL).
 *
 * The repo (scene.mjs makeScene): settings on main (the full check of row 17: 1 CPU; commands.verifyPr a script outside
 * the repo that waits, up to 60 s, for the scene to look at the broker), a kit lock naming 1.9.8 (the repo has taken
 * 1.9.8, as the unit tests' repos do: the copy's own kit.json still says 1.9.7 until the release bump), a merged epic
 * 12-alpha, pushed to a bare origin of the scene's own with origin/HEAD set. Every program is the copy's own (`--kit`),
 * with the scene's state folder and the fixture home (prove.mjs fixtureEnv).
 *
 *   1. S = main's tip. `release-checks.mjs start --version 1.0.0`; the start row committed on main (C, documents only
 *      after S, lead ruling R25/R26: a release start commit) and pushed; the unit part of the batch check on C (a
 *      1.9.7 full run asks for it; a 1.9.8 release run does not wait for it).
 *   2. The release review: `review-record.mjs start --kind release --version 1.0.0 --commit S`, then `done --id <id>
 *      --findings none` (no guard layer: self-attested).
 *   3. `full-check.mjs start --no-review "<reason>"`: refused, naming the release review.
 *   4. `full-check.mjs start`: while its check runs, `broker.mjs status` shows its lease as class release, labelled
 *      `<run id> rel 1.0.0 rv <the review id's 8 hex>`; it ends passed.
 *   5. `check-records.mjs list`: a release-run record of 1.0.0 on S, of that run, clean, result pass.
 *
 * PASS: every step as said. On 1.9.7 step 1 writes no start row (no release-checks.mjs), step 2's --kind release is
 * refused, step 3's run starts (no review asked on main) and step 4's lease is class final; no release-run record:
 * FAIL, quoting its output. Floors (else SKIP): user scopes, memory pressure at most 5. Everything is in temp folders,
 * removed at the end.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { commit, startFull, tools, waitFull } from './full-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { git, MIN, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, temp, until, waitFloors } from './scene.mjs'

const EPIC = '12-alpha'
const both = (ran) => `${ran.stdout ?? ''}${ran.stderr ?? ''}`.trim()
const first = (text) => String(text ?? '').split('\n')[0].slice(0, 220)
/** The line of full-check start that says what it did. */
const told = (text) => (String(text ?? '').split('\n').find((line) => /^(started|queued): |refused/.test(line)) ?? first(text)).slice(0, 220)

/** A lease as broker.mjs status showed it: `class <class> '<label>'`. */
const leaseText = (lease) => (lease === null ? 'not seen' : typeof lease === 'string' ? `'${lease.trim()}'` : `class ${lease.kind} '${lease.label}'`)

/** A kit program of the copy, to its end: { status, said }; one that is not in the copy is said so, not run. */
function kit(s, script, args) {
  if (!existsSync(join(s.kit, script))) {
    say(`${script} ${args.join(' ')}: ${script} is not in this copy of the kit`)
    return { status: null, said: `${script} is not in this copy of the kit` }
  }
  const ran = runKit(s, script, args, 10 * MIN)
  say(`${script} ${args.join(' ')}: exit ${ran.status}\n${both(ran)}`)
  return { status: ran.status, said: both(ran) }
}

/** full-check start <args>; when it starts, broker.mjs status while its check runs, then the check let go and waited
 * for. -> { start, lease (the status line of its lease, or null), ended }. */
async function fullAndLook(s, t, args) {
  const start = startFull(s, args)
  if (start.id === null) return { start, lease: null, ended: null }
  let lease = null
  try {
    await until(() => existsSync(t.file('seen')), 'the check to run', 3 * MIN)
    const status = runKit(s, 'broker.mjs', ['status'], MIN)
    say(`broker.mjs status while ${start.id} runs: exit ${status.status}\n${both(status)}`)
    const line = both(status).split('\n').find((one) => one.includes(start.id) && /'/.test(one)) ?? null
    const got = line === null ? null : /^\s*\S+\s+(\S+)\s+'([^']*)'/.exec(line) // `<lease id>  <class>  '<label>'  ...`
    lease = got === null ? line : { kind: got[1], label: got[2] }
  } finally {
    writeFileSync(t.file('go'), '')
  }
  const ended = waitFull(s, start.id)
  rmSync(t.file('go'), { force: true }), rmSync(t.file('seen'), { force: true })
  return { start, lease, ended }
}

await runScene('row 28: the full run at release (R3)', 20 * MIN, async (ctx) => {
  const t = tools()
  const check = t.write('check.sh', ['#!/bin/bash', '# the proof scene\'s full check: says it runs, waits for the scene to look (at most 60 s), green',
    `echo running > '${t.file('seen')}'`, `for i in $(seq 600); do [ -e '${t.file('go')}' ] && break; sleep 0.1; done`,
    'if [ -n "${SAEN_COMPLETE_FILE:-}" ]; then echo complete > "$SAEN_COMPLETE_FILE"; fi', 'echo full green', ''].join('\n'))
  const settings = { schemaVersion: 1, layers: ['core'], optIn: { agentLimits: true }, commands: { verifyPr: `/bin/bash '${check}'`, unitAll: 'echo units ok' },
    fullCheck: { memoryMaxGb: 1, timeScale: 'fixed', minShards: 1, cpuPerShard: 1, timeoutMinutes: 10 }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  fixtureEnv(s.env)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const base = git(s, 'rev-parse', 'HEAD').trim()
  commit(s, 'the kit lock', { '.saen/process-kit.lock.json': `${JSON.stringify({ kitVersion: '1.9.8' })}\n` })
  git(s, 'checkout', '-q', '-b', `feature/epic-${EPIC}`)
  commit(s, 'epic 12', { [`docs/epics/${EPIC}/README.md`]: '# Epic 12: alpha\n', 'app.js': 'one\n' })
  git(s, 'checkout', '-q', 'main'), git(s, 'merge', '-q', '--no-ff', `feature/epic-${EPIC}`, '-m', `merge ${EPIC}`)
  const origin = join(temp('kit-live-origin-'), 'origin.git')
  mkdirSync(origin)
  spawnSync('git', ['init', '-q', '--bare', origin], { env: s.env })
  git(s, 'remote', 'add', 'origin', origin)
  const push = () => (git(s, 'push', '-q', 'origin', 'main'), git(s, 'fetch', '-q', 'origin'))
  push(), git(s, 'remote', 'set-head', 'origin', 'main')
  const problems = []
  const want = (ok, why) => ok || problems.push(why)

  // 1. the release start on main, committed; the unit part on C
  const S = git(s, 'rev-parse', 'HEAD').trim()
  const started = kit(s, 'release-checks.mjs', ['start', '--version', '1.0.0'])
  want(started.status === 0, `release-checks start exit ${started.status}: ${first(started.said)}`)
  const C = commit(s, 'the release start row')
  push()
  kit(s, 'batch-check.mjs', ['--epic', EPIC, '--base', base, '--parts', 'units'])

  // 2. the release review of S
  const opened = kit(s, 'review-record.mjs', ['start', '--kind', 'release', '--version', '1.0.0', '--commit', S])
  const review = /^(r[0-9a-f]{12})$/m.exec(opened.said)?.[1] ?? null
  const done = review === null ? { status: null, said: 'no review id' } : kit(s, 'review-record.mjs', ['done', '--id', review, '--findings', 'none'])
  want(review !== null && done.status === 0, `the release review: start exit ${opened.status} '${first(opened.said)}', done exit ${done.status}`)

  // 3. --no-review on the release run
  const skipped = await fullAndLook(s, t, ['--no-review', 'the lead wants it without the review'])
  const skipText = skipped.start.id === null ? `refused (exit ${skipped.start.status}): ${told(skipped.start.said)}` : `STARTED ${skipped.start.id}, lease ${leaseText(skipped.lease)}, ended ${skipped.ended?.result?.state ?? '?'}`
  want(skipped.start.id === null && /--no-review is refused on a release run/.test(skipped.start.said), `--no-review on the release run: ${skipText}`)

  // 4. the release run: class release, its label, passed
  const run = await fullAndLook(s, t, [])
  const label = review === null || run.start.id === null ? null : `${run.start.id} rel 1.0.0 rv ${review.slice(1, 9)}`
  const leaseOk = label !== null && run.lease?.kind === 'release' && run.lease.label === label
  const runText = run.start.id === null ? `refused (exit ${run.start.status}): ${told(run.start.said)}` : `started ${run.start.id}, lease ${leaseText(run.lease)}, ended ${run.ended?.result?.state ?? '?'}`
  want(leaseOk && run.ended?.result?.state === 'passed', `the release run on C ${C.slice(0, 12)}: ${runText}${label ? `, not class release '${label}'` : ''}`)

  // 5. the release-run record
  const listed = kit(s, 'check-records.mjs', ['list'])
  const recordLine = listed.said.split('\n').find((line) => / release-run /.test(line)) ?? null
  const recordOk = run.start.id !== null && recordLine !== null && recordLine.includes(` 1.0.0 ${run.start.id} clean result pass`) && recordLine.includes(S.slice(0, 12))
  const kinds = [...new Set(listed.said.split('\n').map((line) => / (full-run|release-run|light-check|own-tests) /.exec(line)?.[1]).filter(Boolean))]
  want(recordOk, `check-records list: ${recordLine === null ? `no release-run record (kinds: ${kinds.join(', ') || 'none'})` : `'${recordLine.trim()}'`}`)

  const text = `start: exit ${started.status}; release review: ${review ?? `refused (exit ${opened.status}: ${first(opened.said)})`}${done.status === 0 ? ' done' : ''}; ` +
    `--no-review: ${skipText}; the run: ${runText}; record: ${recordLine === null ? `none (kinds: ${kinds.join(', ') || 'none'})` : recordLine.trim()}`
  process.stdout.write(`real home calls: ${realHomeCalls([s.env.HOME])}\n`)
  if (!existsSync(join(s.kit, 'release-checks.mjs'))) { // 1.9.7: the bad outcome it allows, from its own programs
    const quoted = `1.9.7: no release-checks.mjs, so no start row; review-record start --kind release exit ${opened.status} '${first(opened.said)}'; ` +
      `full-check start --no-review on main: ${skipText}; full-check start: ${runText}; no release-run record (kinds: ${kinds.join(', ') || 'none'})`
    return { pass: false, figures: `${quoted} | ${text}` }
  }
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
