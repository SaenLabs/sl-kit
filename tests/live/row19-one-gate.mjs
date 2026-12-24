/**
 * row19-one-gate.mjs — proof row 19, P3 of kit 1.9.7: one full gate per commit (story 118.2, with 118.3 folded in). A
 * green brokered full check left no pass record, so the push ran the whole check again, outside the broker (about 20
 * minutes on a product).
 *
 * The repo: the copy's kit/core/.saen in the scene's repo as `.saen/` (as row 16), the settings committed on main with
 * optIn.localGate and optIn.agentLimits on, no light branch (localGate.lightBranches not set), commands.verifyPr a script outside the repo that appends
 * one line per run (the time, SAEN_LEASE or `none`) to a file and sleeps 6 s, and the full check's own settings of row
 * 6. The hooks are the repo's own (`node .saen/local-gate.mjs install`); the origin is a bare repo of the scene's.
 * Every program is the repo's copy, with the scene's state folder and home.
 *
 *   1. C1: `full-check.mjs start`, then `wait`: passed. `local-gate.mjs status` on C1. Then `git push origin main`,
 *      timed: the hook must accept the pass record and run nothing (the run file has the full check's one line).
 *   2. C2 (no record): `git push origin C2:main`. While the hook runs, `broker.mjs status` is read every 500 ms: the
 *      hook's own run must show as a lease (`local-gate pre-push`), and its command line must name a SAEN_LEASE.
 *
 * PASS: C1 passed with `local-gate pass record: saved`, its push exit 0 in under 60 s with no verifyPr run; C2's push
 * ran verifyPr once inside a lease that `broker.mjs status` showed. On 1.9.6 the full check saves no pass record, so
 * the push of C1 runs verifyPr again, and C2's run is outside the broker (FAIL).
 *
 * Floors: user scopes, memory pressure at most 5. The full check's lease and the hook's final lease ask 1 CPU each.
 */
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { commit, fullRun, tools } from './full-repo.mjs'
import { git, MIN, readText, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, temp, waitFloors } from './scene.mjs'

const CHECK = (file) => ['#!/bin/bash', "# the proof scene's verifyPr: one line per run, then a short wait",
  `echo "$(date +%s.%N) lease=\${SAEN_LEASE:-none}" >> '${file}'`, 'sleep 6', 'echo complete > "${SAEN_COMPLETE_FILE:-/dev/null}"', 'echo green', ''].join('\n')
const runsOf = (file) => readText(file).split('\n').filter(Boolean)
const tail = (text, n = 4) => String(text ?? '').trim().split('\n').slice(-n).join(' | ')

/** `git push <args>` in the scene's repo with its hooks (never core.hooksPath), timed; status read while it runs. */
async function push(s, args, watch) {
  const began = Date.now()
  const child = spawn('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'push', ...args], { cwd: s.dir, env: s.env, stdio: ['ignore', 'pipe', 'pipe'] })
  let said = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (said += chunk))
  const seen = []
  const done = new Promise((resolve) => child.on('close', (code) => resolve(code)))
  let code = null
  done.then((got) => (code = got))
  while (code === null) {
    if (watch) {
      const status = runKit(s, 'broker.mjs', ['status'], 30_000)
      const line = `${status.stdout ?? ''}`.split('\n').find((one) => one.includes('local-gate pre-push'))
      if (line) seen.push(line.trim())
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  const seconds = (Date.now() - began) / 1000
  say(`git push ${args.join(' ')}: exit ${code} in ${seconds.toFixed(1)} s\n${said.trim()}`)
  return { code, seconds, said, seen }
}

await runScene('row 19: one full gate per commit: the push takes the full check\'s pass record; its own run is a lease', 20 * MIN, async (ctx) => {
  const t = tools()
  const file = t.file('verifypr-runs')
  const check = t.write('check.sh', CHECK(file))
  const settings = { layers: ['core'], optIn: { localGate: true, agentLimits: true },
    commands: { verifyCommit: 'true', verifyPr: `/bin/bash '${check}'` },
    fullCheck: { memoryMaxGb: 1, timeScale: 'fixed', minShards: 1, cpuPerShard: 1, timeoutMinutes: 10 },
    broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }

  // the copy in the repo as .saen/, its hooks, a bare origin
  for (const one of readdirSync(ctx.kit, { withFileTypes: true })) if (one.isFile() && one.name !== 'process.json') copyFileSync(join(ctx.kit, one.name), join(s.dir, '.saen', one.name))
  git(s, 'add', '-A'), git(s, 'commit', '-qm', 'the kit')
  Object.assign(s, { kit: join(s.dir, '.saen'), broker: join(s.dir, '.saen', 'broker.mjs') })
  const origin = join(temp('kit-live-origin-'), 'origin.git')
  mkdirSync(origin)
  git({ ...s, dir: origin }, 'init', '-q', '--bare')
  git(s, 'remote', 'add', 'origin', origin)
  const installed = runKit(s, 'local-gate.mjs', ['install'], 30_000)
  say(`local-gate install: exit ${installed.status}: ${tail(`${installed.stdout}${installed.stderr}`)}`)
  if (installed.status !== 0) return { pass: false, figures: `local-gate install exit ${installed.status}: ${tail(`${installed.stdout}${installed.stderr}`, 2)}` }

  // 1. a green full check on C1, then the push
  const C1 = commit(s, 'C1', { 'app.js': 'v1\n' })
  const run = fullRun(s)
  const passRecord = /^local-gate pass record: (.*)$/m.exec(run.said)?.[1] ?? 'no line'
  const status = runKit(s, 'local-gate.mjs', ['status', C1], 30_000)
  say(`local-gate status ${C1.slice(0, 12)}: exit ${status.status}: ${tail(`${status.stdout}${status.stderr}`)}`)
  const afterFull = runsOf(file).length
  say(`verifyPr ran ${afterFull} times so far: ${runsOf(file).join(' | ')}`)
  if (run.result?.state !== 'passed') return { pass: false, figures: `the full check on C1 did not pass (${run.result?.state})` }
  const first = await push(s, ['origin', 'main'], false)
  const rerunOnPush = runsOf(file).length - afterFull

  // 2. C2, no record: the hook's own run
  const C2 = commit(s, 'C2', { 'app.js': 'v2\n' })
  const before = runsOf(file).length
  const second = await push(s, ['origin', `${C2}:refs/heads/main`], true)
  const own = runsOf(file).slice(before)
  const inLease = own.length === 1 && !own[0].endsWith('lease=none')
  say(`C2's push: verifyPr ran ${own.length} times (${own.join(' | ') || 'none'}); broker status showed the hook's lease ${second.seen.length} times${second.seen[0] ? `: ${second.seen[0]}` : ''}`)

  const pass = passRecord === 'saved' && status.status === 0 && first.code === 0 && first.seconds < 60 && rerunOnPush === 0 &&
    second.code === 0 && inLease && second.seen.length > 0
  const text = `full check on ${C1.slice(0, 12)}: ${run.result?.state}, pass record ${passRecord}; local-gate status exit ${status.status}; ` +
    `push of C1 exit ${first.code} in ${first.seconds.toFixed(1)} s, verifyPr runs during it ${rerunOnPush}; ` +
    `push of C2 (no record) exit ${second.code} in ${second.seconds.toFixed(1)} s, verifyPr runs ${own.length} (${own.map((one) => one.split(' ')[1]).join(',') || 'none'}), ` +
    `the hook's lease in broker status ${second.seen.length > 0 ? `seen (${second.seen.length} reads)` : 'never seen'}`
  return { pass, figures: text }
})
