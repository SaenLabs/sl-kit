/**
 * row22-file-times.mjs — proof row 22, P6 of kit 1.9.7 (story 118.6): plans come from real times. Three real
 * `full-check.mjs` runs, each inside a real capped lease of the scene's broker (`broker.mjs run --cpu 2-2`), whose
 * command is a runner of the scene's own: it asks the kit's planner helper (`file-times.mjs plan --shards 2 --json`)
 * for its 2 shards when the copy has one (else it deals the files out in turn), runs each test file as a real node
 * process (a busy loop of the time the file names), the 2 shards side by side, and writes the runner's times file
 * (SAEN_TIMES_FILE: one line a file, its real and CPU seconds, its shard and its planned seconds).
 *
 *   1. Runs 1 and 2 (two commits): four files of 2 s each.
 *   2. Run 3, under real load: a busy-loop neighbour (12 loops in a real 12-CPU lease of the scene's broker) runs
 *      for at least a minute and until the one-minute load is at least 8; the commit sets workers.maxLoad so that a load
 *      of 6 gives the load scale 1.3 (fullCheck.maxScale 1.3; the neighbour alone passes it), and changes the code:
 *      tests/b.test.js takes 6 s and a new tests/long.test.js takes 85 s.
 *   3. After run 3: `file-times.mjs plan --shards 2` gives tests/a.test.js the median of 3 runs.
 *   4. A commit sets commands.unitAll (batch-check runs only with it); `batch-check.mjs --epic 12-x --base <run 3's
 *      commit> --parts units` warns "split this" for tests/long.test.js while it is in the tree.
 *
 * PASS: run 3's result says its times were saved with the load noted, and its store line has `loaded: true` and the
 * load; its end report gives each shard's planned and real time, names tests/b.test.js and tests/long.test.js over
 * 1.5x the plan, "plan stale" and "split this: tests/long.test.js"; the planner says "median of 3"; batch-check warns.
 * 1.9.6 gives the command no SAEN_TIMES_FILE, saves nothing, prints no report and no warning (FAIL).
 *
 * Floors (else SKIP): user scopes, memory pressure at most 5, 16 CPUs of measured room beside the reserve (the
 * neighbour's 12 and the run's 2). The neighbour's loops end with its lease after run 3, or with the scene.
 */
import { existsSync, readdirSync } from 'node:fs'
import { cpus, loadavg } from 'node:os'
import { join } from 'node:path'
import { batchCheck, commit, epicRepo, runFile, tools } from './full-repo.mjs'
import { busyMean, ended, git, MIN, readText, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, sleep, start, until, waitFloors } from './scene.mjs'

const json = (text) => { try { return JSON.parse(text) } catch { return null } }
/** A test file of the scene: a busy loop of `ms`, then its CPU seconds on its last line. */
const TEST = (ms) => `const end = Date.now() + ${ms}\nwhile (Date.now() < end) {}\nconst u = process.cpuUsage()\nconsole.log(JSON.stringify({ cpu: (u.user + u.system) / 1e6 }))\n`
/** The scene's runner (argv[2]: the copy's file-times.mjs): 2 shards side by side, a times line a file. */
const RUNNER = [
  "import { spawn, spawnSync } from 'node:child_process'",
  "import { appendFileSync, existsSync, writeFileSync } from 'node:fs'",
  "import { join, relative } from 'node:path'",
  "const planner = process.argv[2]",
  "const files = spawnSync('git', ['ls-files', 'tests'], { encoding: 'utf8' }).stdout.split('\\n').filter(Boolean)",
  'let shards = [[], []]',
  'if (existsSync(planner)) {',
  "  const list = join(process.env.SAEN_RUN_DIR ?? process.env.TMPDIR ?? '/tmp', `files-${process.pid}.txt`)",
  "  writeFileSync(list, files.join('\\n') + '\\n')",
  "  const plan = JSON.parse(spawnSync(process.execPath, [planner, 'plan', '--shards', '2', '--json', '--files', relative(process.cwd(), list)], { encoding: 'utf8' }).stdout)",
  '  shards = plan.shards.map((one) => one.files.map((f) => ({ file: f.file, planned: f.seconds })))',
  "  console.log(`plan (${plan.note}): ${plan.shards.map((one) => `shard ${one.shard} ${one.seconds.toFixed(1)} s`).join(', ')}`)",
  "} else { files.forEach((file, at) => shards[at % 2].push({ file, planned: null })); console.log('no planner in this copy: the files dealt out in turn') }",
  'const runFile = (file) => new Promise((done) => {',
  '  const at = Date.now()',
  "  const child = spawn(process.execPath, [file], { stdio: ['ignore', 'pipe', 'inherit'] })",
  "  let out = ''",
  "  child.stdout.on('data', (chunk) => (out += chunk))",
  "  child.on('close', (code) => done({ seconds: (Date.now() - at) / 1000, cpu: JSON.parse(out.trim().split('\\n').at(-1)).cpu, code }))",
  '})',
  'const lines = []',
  'await Promise.all(shards.map(async (list, shard) => {',
  '  for (const one of list) {',
  '    const ran = await runFile(one.file)',
  "    lines.push({ file: one.file, seconds: ran.seconds, result: ran.code === 0 ? 'passed' : 'failed', shard: shard + 1, plannedSeconds: one.planned, cpuSeconds: ran.cpu })",
  "    console.log(`shard ${shard + 1}: ${one.file} ${ran.seconds.toFixed(1)} s (plan ${one.planned === null ? 'none' : one.planned.toFixed(1)} s)`)",
  '  }',
  '}))',
  "if (process.env.SAEN_TIMES_FILE) appendFileSync(process.env.SAEN_TIMES_FILE, lines.map((one) => JSON.stringify(one)).join('\\n') + '\\n')",
  "else console.log('no SAEN_TIMES_FILE: no times written')",
  "process.exit(lines.every((one) => one.result === 'passed') ? 0 : 1)", ''].join('\n')
const SMALL = ['a', 'b', 'c', 'd'].map((name) => `tests/${name}.test.js`)

await runScene('row 22: a loaded full run saves its times with the load noted; the plan, the end report and the split warning', 20 * MIN, async (ctx) => {
  const t = tools()
  const runner = t.write('runner.mjs', RUNNER)
  const commands = { verifyPr: `node '${runner}' '${join(ctx.kit, 'file-times.mjs')}'` }
  const settings = { layers: ['core'], optIn: { agentLimits: true }, commands, fullCheck: { memoryMaxGb: 1, timeScale: 'load', maxScale: 1.3, timeoutMinutes: 10 },
    broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const busy = await busyMean(5000)
  const room = cpus().length - figures.reserveCpu - (busy ?? cpus().length)
  say(`measured room beside the reserve: ${room.toFixed(1)} CPUs (busy ${busy})`)
  if (!(room >= 16)) return { skip: `${room.toFixed(1)} CPUs of measured room, under 16` }
  epicRepo(s, Object.fromEntries(SMALL.map((file) => [file, TEST(2000)])))
  git(s, 'checkout', '-q', 'main'), git(s, 'branch', '-q', '-D', 'feature/epic-12-x') // main: no integration branch, so no review rule

  /** One full run inside a capped 2-CPU lease: { id, result, said }. */
  const runOne = async (label) => {
    const full = join(s.kit, 'full-check.mjs')
    const lease = await ended(start(s, ['--class', 'builder', '--cpu', '2-2', '--mem', '2-2G', '--what', `row 22 ${label}`], ['/bin/bash', '-c', `node '${full}' start && node '${full}' wait`]))
    const id = /^started: (\S+)/m.exec(lease.said)?.[1] ?? null
    const result = id === null ? null : runFile(s, id, 'result')
    say(`${label}: lease exit ${lease.code}, run ${id}, ${result?.state ?? 'no result'}, scale ${runFile(s, id ?? '-', 'started')?.scale ?? '?'}\n${lease.said.trim()}`)
    return { id, result: result ?? {}, said: lease.said }
  }
  const one = await runOne('run 1')
  commit(s, 'run 2', { 'notes.txt': 'two\n' })
  const two = await runOne('run 2')

  // run 3: the neighbour, the load, the changed code
  const before = loadavg()[0]
  const maxLoad = Math.ceil((6 / (cpus().length * 1.3)) * 1000) / 1000 // scale 1.3 from a load of 6: the neighbour's 12 loops alone pass it within a minute
  const neighbour = start(s, ['--class', 'builder', '--cpu', '12-12', '--mem', '1-1G', '--what', 'row 22 neighbour'],
    ['/bin/bash', '-c', "for i in $(seq 12); do node -e 'const e = Date.now() + 600000; while (Date.now() < e) {}' & done; wait"])
  say(`load before the neighbour ${before.toFixed(2)}; workers.maxLoad ${maxLoad} (loaded over a load of ${(maxLoad * cpus().length * 1.2).toFixed(2)}; scale 1.3 at ${(maxLoad * cpus().length * 1.3).toFixed(2)})`)
  const neighbourAt = Date.now()
  const loadAt = await until(() => (Date.now() - neighbourAt >= MIN && loadavg()[0] >= 8 ? loadavg()[0] : null), 'a minute of the neighbour and the load past its mark', 5 * MIN).catch((error) => (say(error.message), null))
  if (loadAt === null) return { pass: false, figures: 'the load did not pass 8 within 5 min with the neighbour' }
  const settings3 = { ...settings, workers: { maxLoad } }
  const third3 = commit(s, 'run 3: b is slower, a long file', { '.saen/process.json': JSON.stringify(settings3), 'tests/b.test.js': TEST(6000), 'tests/long.test.js': TEST(85_000) })
  say(`load ${loadAt.toFixed(2)}: run 3 starts`)
  const three = await runOne('run 3')
  neighbour.child.kill('SIGTERM')
  await sleep(1000)

  // what was saved, the planner, the warning
  const folder = join(s.state, 'file-times')
  const stored = existsSync(folder) ? readdirSync(folder, { recursive: true }).filter((name) => String(name).endsWith('.jsonl'))
    .flatMap((name) => readText(join(folder, String(name))).split('\n').map(json).filter(Boolean)) : []
  const third = stored.find((line) => line.run === three.id)
  say(`the store: ${stored.length} runs; run 3's line: ${JSON.stringify(third ? { ...third, files: Object.keys(third.files) } : null)}`)
  const planned = runKit(s, 'file-times.mjs', ['plan', '--shards', '2'])
  const planText = `${planned.stdout ?? ''}${planned.stderr ?? ''}`
  say(`file-times.mjs plan --shards 2: exit ${planned.status}\n${planText.trim()}`)
  commit(s, 'the batch check is set up', { '.saen/process.json': JSON.stringify({ ...settings3, commands: { ...commands, unitAll: 'echo units ok' } }) }) // batch-check runs only with commands.unitAll
  const batch = batchCheck(s, ['--base', third3, '--parts', 'units'], false) // main: the batch starts at run 3's commit
  const report = Array.isArray(three.result.times) ? three.result.times : []
  const has = (pattern) => report.some((line) => pattern.test(line))
  const checks = {
    'saved, load noted': has(/^times: saved \d+ files \(scale 1\.3, loaded: noted;/) && third?.loaded === true && typeof third?.load === 'number',
    'plan and real per shard': has(/^times: shard 1: planned [\d.]+ min, real [\d.]+ min$/) && has(/^times: shard 2: planned [\d.]+ min, real [\d.]+ min$/),
    'b over 1.5x': has(/^times: over 1\.5x the plan: tests\/b\.test\.js /),
    'long over 1.5x': has(/^times: over 1\.5x the plan: tests\/long\.test\.js /),
    'plan stale': has(/^times: plan stale: /),
    'split this': has(/^times: split this: tests\/long\.test\.js /),
    'median of 3': /^\d+ [\d.]+ s \(median of 3\) tests\/a\.test\.js$/m.test(planText),
    'batch-check warns': /warning: split this: tests\/long\.test\.js /.test(batch.said),
  }
  say(`run 3's end report:\n${report.join('\n') || '(none)'}`)
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name)
  const text = `runs ${[one, two, three].map((r) => r.result.state ?? 'none').join('/')}; run 3 at load ${loadAt.toFixed(2)} (before ${before.toFixed(2)}, maxLoad ${maxLoad}), ` +
    `scale ${runFile(s, three.id ?? '-', 'started')?.scale ?? '?'}; store ${stored.length} runs, run 3 loaded ${third?.loaded ?? 'not saved'} load ${third?.load ?? '-'}; ` +
    `report ${report.length} lines (${report.filter((line) => /^times: (shard|plan stale|split this|over)/.test(line)).map((line) => line.replace(/ \(limit.*$/, '').slice(0, 70)).join(' | ') || 'none'}); ` +
    `planner ${/median of 3\) tests\/a/.test(planText) ? 'median of 3 for tests/a.test.js' : `no median of 3 (exit ${planned.status})`}; batch-check ${checks['batch-check warns'] ? 'warns split this' : 'no warning'}`
  return { pass: failed.length === 0, figures: failed.length === 0 ? text : `missing: ${failed.join(', ')} | ${text}` }
})
