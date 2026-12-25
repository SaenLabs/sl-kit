/**
 * row30-watchman-main-run.mjs — proof row 30, R5 of Epic 119 (kit 1.9.8; stories 119.6 and 119.7, lead rulings R25
 * and R26): the watchman reports the four ways the release rule is broken, once each; and the default branch's full run
 * starts on the repo's timing (idle) as a broker lease, once per commit, and a red run names the epics merged since the
 * last green one.
 *
 * Part 1, the watchman (a scene of its own: repo, state folder, fixture home by prove.mjs fixtureEnv). main commits the
 * settings (watchman on, fix off) and a kit lock of 1.9.8; the epics 8-new and 9-later have no Ready yet, so both are
 * under the 1.9.8 rules. Staged with the kit's own commands where it has them:
 *   a. feature/epic-8-new merged into main with no checklist file (epic-no-entries).
 *   b. feature/epic-9-later with `release-checks.mjs add --none`, merged; S = main's tip; `release-checks.mjs start
 *      --version 1.0.0`, committed; the tag v1.0.0 on S; a release-run record of 1.0.0 on S dated 25 h ago (a fixture
 *      record, written by the kit's own check-records-next.mjs writeReleaseRun: no run can be 25 h old in a scene)
 *      (release-open).
 *   c. the 9-later checklist file removed by hand and committed on main: a row gone, while every file left still reads
 *      (an edited row would break the file's hash chain, and a checklist that cannot be read is a note, never a
 *      finding) (checklist-hand-edit).
 *   d. a scratch branch off the base commit (before S, so off any release start line, R25) in a worktree of its own,
 *      one empty commit, and a live `final` lease there with no ruling: `broker.mjs run --class final -- sleep`
 *      (full-outside-release).
 *   Then two full `watchman.mjs pass` runs. PASS: the first opens exactly one incident of each of the four rules, the
 *   second opens none of them.
 * Part 2, the main run (a second scene; a bare origin; worktreeRoot a temp folder). main sets mainRun { idle: { minutes:
 *   5, maxLoadShare: 0.9 } } and no nightly window; the state folder's broker event log holds one builder lease end
 *   dated 6 minutes ago (a fixture line, written by the kit's own broker-log.mjs write).
 *   e. `nightly.mjs run`: while its command waits, `broker.mjs status` shows a `nightly` lease `main-run <commit 12>`;
 *      it passes. A second tick on the same commit: `skipped: <commit 12> already ran`.
 *   f. feature/epic-13-a and feature/epic-14-b (which adds the file `red`) merged into main, then optIn.nightly and a
 *      nightly.window around now set (so that 1.9.7 runs at all), pushed: the next tick runs red and its report's
 *      `## Merged since the last green run` names 13-a and 14-b.
 * 1.9.7 (L1): it has no release-checks.mjs and no release-run record (b and c are done the way 1.9.7 allows: the tag,
 * a hand-written checklist file and its edit), its pass opens none of the four incidents; with mainRun set and no
 * nightly.window no run starts, and its red report names no epic. FAIL, quoting those.
 * Floors (else SKIP): user scopes, memory pressure at most 5, the load per CPU under 0.8 (mainRun's 0.9). Every
 * command ends within seconds; the lease of d sleeps at most 3 minutes and is ended by the cleanup. All in temp folders.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { commit, put, tools } from './full-repo.mjs'
import { fixtureEnv, realHomeCalls } from './prove.mjs'
import { entries, git, incidents, incidentText, MIN, readText, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, temp, until, waitFloors } from './scene.mjs'

const FOUR = ['epic-no-entries', 'full-outside-release', 'release-open', 'checklist-hand-edit']
const LOCK = `${JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.8', layers: ['core'], files: {} }, null, 2)}\n`
const NONE = 'nothing to check at release for this epic'
const both = (ran) => `${ran.stdout ?? ''}${ran.stderr ?? ''}`
const tail = (text, n = 2) => String(text ?? '').trim().split('\n').slice(-n).join(' | ')
const hhmm = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
const merge = (s, branch) => git(s, 'merge', '-q', '--no-ff', '-m', `Merge branch '${branch}'`, branch)
/** A kit program, its output said: { status, said }. */
function kit(s, script, args, cwd = s.dir) {
  const ran = spawnSync(process.execPath, [join(s.kit, script), ...args], { cwd, env: s.env, encoding: 'utf8', timeout: 5 * MIN })
  say(`${script} ${args.join(' ')}: exit ${ran.status}\n${both(ran).trim()}`)
  return { status: ran.status, said: both(ran) }
}
/** Node code run in the scene's repo with the scene's environment (the fixture home): the kit's own writers. */
function nodeIn(s, code) {
  const ran = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: MIN })
  say(`node -e (${code.length} chars): exit ${ran.status} ${tail(both(ran))}`)
  return { status: ran.status, said: both(ran) }
}
const url = (s, name) => JSON.stringify(pathToFileURL(join(s.kit, name)).href)
/** A kit program started in `cwd`, tracked like scene.mjs startKit, so the cleanup ends it. */
function startIn(s, cwd, script, args, label) {
  const child = spawn(process.execPath, [join(s.kit, script), ...args], { cwd, env: s.env, stdio: ['ignore', 'pipe', 'pipe'] })
  const run = { label, child, said: '', ended: false, code: null }
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (run.said += chunk))
  child.on('exit', (code, signal) => ((run.ended = true), (run.code = code ?? signal)))
  s.runs.push(run)
  return run
}
const has = (s, name) => existsSync(join(s.kit, name))

/** Part 1: the four cases staged, then two full passes: { first, second, notes }. */
async function watchmanPart(ctx, t) {
  const s = ctx.scene({ layers: ['core'], watchman: { enabled: true, everyMin: 5, fix: 'off' }, commands: { verifyPr: `/bin/bash '${t.write('check1.sh', 'exit 0\n')}'` },
    broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } })
  fixtureEnv(s.env)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip, s }
  const base = commit(s, 'base', { '.saen/process-kit.lock.json': LOCK, 'app.js': 'one\n', 'docs/epics/8-new/README.md': '# Epic 8\n', 'docs/epics/9-later/README.md': '# Epic 9\n' })
  const notes = []
  // a. an epic merged with no entries
  git(s, 'checkout', '-q', '-b', 'feature/epic-8-new'), commit(s, 'new work', { 'new.js': 'new\n' }), git(s, 'checkout', '-q', 'main'), merge(s, 'feature/epic-8-new')
  // b. an epic with a --none entry, merged; the release started, tagged, its release run 25 h old, never closed
  git(s, 'checkout', '-q', '-b', 'feature/epic-9-later')
  const checklist = 'docs/releases/checks/next/9-later.md'
  if (has(s, 'release-checks.mjs')) kit(s, 'release-checks.mjs', ['add', '--epic', '9-later', '--none', NONE])
  else (put(s, checklist, `| none | 9-1 | ${NONE} |\n`), notes.push('no release-checks.mjs: the checklist file written by hand'))
  commit(s, 'checks of 9-later'), git(s, 'checkout', '-q', 'main'), merge(s, 'feature/epic-9-later')
  const S = git(s, 'rev-parse', 'HEAD').trim()
  if (has(s, 'release-checks.mjs')) kit(s, 'release-checks.mjs', ['start', '--version', '1.0.0'])
  else notes.push('no release start row')
  commit(s, 'release: start 1.0.0')
  git(s, 'tag', 'v1.0.0', S)
  const record = `const r = await import(${url(s, 'check-records.mjs')}); const n = await import(${url(s, 'check-records-next.mjs')})
if (typeof n.writeReleaseRun !== 'function') { console.log('no writeReleaseRun in this kit'); process.exit(4) }
n.writeReleaseRun({ v: 1, time: new Date(Date.now() - 25 * 3600000).toISOString(), kind: 'release-run', version: '1.0.0', commit: ${JSON.stringify(S)}, clean: true, what: 'pass', run: 'w0123456789ab-20261224T110000000-0123abcd', lease: null },
  { ...r.SYSTEM, stateDir: () => process.env.SAEN_STATE_DIR, cwd: () => process.cwd() }, { chained: r.chained, appendChained: r.appendChained, storeName: r.storeName, isRecord: r.isRecord })`
  if (nodeIn(s, record).status !== 0) notes.push('no release-run record kind')
  // c. a hand edit of the checklist on main: its file removed (a row gone; every file left still reads)
  rmSync(join(s.dir, checklist), { force: true })
  commit(s, 'hand edit of the checklist')
  // d. a live final lease on a scratch branch off the base commit, no ruling
  const wt = join(temp('kit-live-scratch-'), 'scratch')
  git(s, 'worktree', 'add', '-q', '-b', 'scratch', wt, base)
  spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'scratch'], { cwd: wt, env: s.env })
  const held = startIn(s, wt, 'broker.mjs', ['run', '--class', 'final', '--cpu', '1-1', '--mem', '1-1G', '--what', 'full run on scratch', '--', 'sleep', '180'], 'final lease on scratch')
  await until(() => entries(s).some((one) => one.class === 'final' && !one.waiting) || held.ended, 'the final lease on scratch', 2 * MIN)
  say(`the final lease on scratch: ${held.ended ? `ENDED ${held.code}: ${tail(held.said)}` : 'held'}`)
  const pass = async (n) => { // a full pass of its own: the broker's quick passes are waited out (scene.mjs watchmanPass)
    let ran
    await until(() => !/a pass is running/.test((ran = spawnSync(process.execPath, [join(s.kit, 'watchman.mjs'), 'pass'], { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: 5 * MIN })).stdout ?? ''), `watchman pass ${n}`, 2 * MIN)
    const mine = incidents(s).filter((one) => FOUR.includes(one.rule))
    say(`watchman pass ${n}: exit ${ran.status}\n${both(ran).trim() || '(no lines)'}\nincidents of the four rules: ${incidentText(mine)}`)
    return { status: ran.status, said: both(ran), mine, all: incidents(s) }
  }
  const first = await pass(1)
  const second = await pass(2)
  return { s, first, second, notes, leaseHeld: !held.ended }
}

/** One `nightly.mjs run` tick: while its command waits, `broker.mjs status`; then the command is let go. */
async function tick(s, t, n) {
  for (const name of ['started', 'go']) rmSync(t.file(name), { force: true })
  const run = startIn(s, s.dir, 'nightly.mjs', ['run'], `nightly tick ${n}`)
  await until(() => existsSync(t.file('started')) || run.ended, `tick ${n}`, 2 * MIN)
  const status = run.ended ? null : runKit(s, 'broker.mjs', ['status'], MIN)
  writeFileSync(t.file('go'), '')
  await until(() => run.ended, `tick ${n} to end`, 3 * MIN)
  say(`nightly run (tick ${n}): exit ${run.code}\n${run.said.trim()}${status ? `\nbroker status while it ran:\n${both(status).trim()}` : ''}`)
  return { code: run.code, said: run.said, status: status ? both(status) : null }
}
/** The reports, oldest first: by the name's stamp, then its -<n> (main-run.mjs readReports's order). */
function reports(root) {
  const dir = join(root, 'saen-nightly', 'reports')
  const key = (name) => { const m = /^(\d{4}-\d{2}-\d{2}-\d{4})(?:-(\d{1,2}))?\.md$/.exec(name); return m ? `${m[1]} ${String(m[2] ?? 1).padStart(2, '0')}` : name }
  return existsSync(dir) ? readdirSync(dir).sort((a, b) => key(a).localeCompare(key(b))).map((name) => readText(join(dir, name))) : []
}

/** Part 2: the idle main run: { ticks, red, report }. */
async function mainRunPart(ctx, t) {
  const root = temp('kit-live-nightly-')
  const check = t.write('check2.sh', ['#!/bin/bash', `touch '${t.file('started')}'`, `for i in $(seq 600); do [ -e '${t.file('go')}' ] && break; sleep 0.1; done`,
    'if [ -e red ]; then echo red; exit 1; fi', 'echo green', ''].join('\n'))
  const settings = { layers: ['core'], worktreeRoot: root, commands: { verifyPr: `/bin/bash '${check}'` }, mainRun: { idle: { minutes: 5, maxLoadShare: 0.9 } },
    fullCheck: { memoryMaxGb: 1, timeoutMinutes: 5 }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  fixtureEnv(s.env)
  commit(s, 'base', { '.saen/process-kit.lock.json': LOCK, 'app.js': 'one\n' })
  const origin = join(temp('kit-live-origin-'), 'origin.git')
  mkdirSync(origin)
  spawnSync('git', ['init', '-q', '--bare', origin], { env: s.env })
  git(s, 'remote', 'add', 'origin', origin), git(s, 'push', '-q', 'origin', 'main'), git(s, 'fetch', '-q', 'origin'), git(s, 'remote', 'set-head', 'origin', 'main')
  const M0 = git(s, 'rev-parse', 'HEAD').trim()
  const event = `const m = await import(${url(s, 'broker-log.mjs')}); m.write({ type: 'end', time: new Date(Date.now() - 6 * 60000).toISOString(), class: 'builder', what: 'an earlier builder', lease: '11111111-1111-4111-8111-111111111111', ranS: 60 }, { ...m.SYSTEM, stateDir: () => process.env.SAEN_STATE_DIR })`
  nodeIn(s, event)
  const ticks = [await tick(s, t, 1), await tick(s, t, 2)]
  // f. two epics merged, the second makes the run red; a window around now so that 1.9.7 runs at all
  for (const [epic, files] of [['13-a', { 'a.js': 'a\n' }], ['14-b', { red: 'yes\n' }]]) {
    git(s, 'checkout', '-q', '-b', `feature/epic-${epic}`), commit(s, `epic ${epic}`, { [`docs/epics/${epic}/README.md`]: `# Epic ${epic}\n`, ...files })
    git(s, 'checkout', '-q', 'main'), merge(s, `feature/epic-${epic}`)
  }
  const window = `${hhmm(Date.now() - 60 * MIN)}-${hhmm(Date.now() + 120 * MIN)}`
  commit(s, 'the nightly window', { '.saen/process.json': JSON.stringify({ ...settings, optIn: { nightly: true }, nightly: { window, maxLoad: 2 } }) })
  git(s, 'push', '-q', 'origin', 'main'), git(s, 'fetch', '-q', 'origin')
  ticks.push(await tick(s, t, 3))
  const all = reports(root)
  say(`reports: ${all.length}; the newest:\n${all.at(-1) ?? '(none)'}`)
  return { s, M0, ticks, all, red: all.at(-1) ?? '' }
}

await runScene('row 30: the watchman sees the release rule broken; the main run starts when idle, once a commit, a red run names the epics', 20 * MIN, async (ctx) => {
  const share = loadavg()[0] / cpus().length
  if (share >= 0.8) return (process.stdout.write('real home calls: 0\n'), { skip: `the load is ${share.toFixed(2)} per CPU, not under 0.8 (mainRun.idle.maxLoadShare 0.9 in part 2)` })
  const t = tools()
  const w = await watchmanPart(ctx, t)
  if (w.skip) return (process.stdout.write(`real home calls: ${realHomeCalls([w.s.env.HOME])}\n`), { skip: w.skip })
  const m = await mainRunPart(ctx, t)
  const problems = []
  const want = (ok, why) => ok || problems.push(why)

  const count = (rule) => w.first.mine.filter((one) => one.rule === rule).length
  want(FOUR.every((rule) => count(rule) === 1) && w.first.status === 0, `pass 1 (exit ${w.first.status}) opened ${FOUR.map((rule) => `${rule} ${count(rule)}`).join(', ')}, not one each`)
  const reopened = FOUR.filter((rule) => new RegExp(`opened lead ${rule} `).test(w.second.said))
  want(w.second.mine.length === w.first.mine.length && reopened.length === 0, `pass 2 opened ${w.second.mine.length - w.first.mine.length} more of the four rules (${reopened.join(', ') || 'none named'})`)
  want(w.leaseHeld, 'the final lease on scratch was not held for the passes')

  const [t1, t2, t3] = m.ticks
  const commit12 = m.M0.slice(0, 12)
  const shown = t1.status !== null && /\bnightly\b/.test(t1.status) && t1.status.includes(`main-run ${commit12}`)
  want(t1.code === 0 && shown && /result: passed/.test(m.all[0] ?? ''), `tick 1: exit ${t1.code}, ${shown ? 'shown' : 'NOT shown'} as a nightly lease 'main-run ${commit12}', ${m.all.length ? 'first report ' + (/result: passed/.test(m.all[0]) ? 'passed' : 'not passed') : 'no report'} ('${tail(t1.said, 1)}')`)
  want(t2.code === 0 && t2.said.includes(`skipped: ${commit12} already ran`), `tick 2: exit ${t2.code}, not 'skipped: ${commit12} already ran' ('${tail(t2.said, 1)}')`)
  const section = /## Merged since the last green run\n([\s\S]*?)(?:\n## |$)/.exec(m.red)?.[1] ?? ''
  const named = ['13-a', '14-b'].filter((epic) => new RegExp(`^- [0-9a-f]{12} ${epic}$`, 'm').test(section))
  want(t3.code === 1 && /result: failed/.test(m.red) && named.length === 2, `tick 3: exit ${t3.code}, the red report names ${named.join(' and ') || 'no epic'}`)

  const text = `${w.notes.length ? `this kit: ${w.notes.join(', ')}; ` : ''}watchman pass 1: ${FOUR.map((rule) => `${rule} ${count(rule)}`).join(', ')} (all incidents: ${incidentText(w.first.all)}); ` +
    `pass 2: ${w.second.mine.length - w.first.mine.length} more; main run: tick 1 exit ${t1.code} '${tail(t1.said, 1)}'${shown ? `, broker status shows nightly 'main-run ${commit12}'` : ', no nightly lease shown'}; ` +
    `tick 2 '${tail(t2.said, 1)}'; red tick 3 exit ${t3.code} '${tail(t3.said, 1)}', report names ${named.join(' and ') || 'no epic'}${section ? '' : ' (no Merged since section)'}`
  process.stdout.write(`real home calls: ${realHomeCalls([w.s.env.HOME, m.s.env.HOME])}\n`)
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
