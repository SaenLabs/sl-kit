/**
 * row23-starved-shards.mjs — proof row 23, P7 of kit 1.9.7 (story 118.10): starved shards are reported. A real
 * `full-check.mjs` run, inside a real capped lease of the scene's broker (`broker.mjs run --cpu <g>-<g>`: a user
 * systemd scope with CPUQuota=<g x 100>%), whose command starts 8 shards at once, each a busy loop of a fixed amount of
 * CPU work (1 CPU each when it is not starved), and writes the runner's times file (SAEN_TIMES_FILE: one line a shard,
 * its real seconds and its CPU seconds as the shard's process measured them).
 *
 *   1. On a 4-CPU grant: the run's end report (the result's `cpu` lines, printed by `full-check.mjs wait`) gives the
 *      scope's CPU pressure share ("cpu: starved <p>% of ...") and suggests 4 shards.
 *   2. The same run on an 8-CPU grant suggests 8.
 *
 * PASS: both. 1.9.6 has no times file and no `cpu` lines: the result says nothing of starvation (FAIL).
 *
 * The kit reads the starved share from the scope's cpu.pressure "some" total, the grant from the broker, and the
 * demand from the times file; nothing here is mocked or injected. Floors (else SKIP): user scopes, memory pressure at
 * most 5, and 12 CPUs of measured room beside the reserve (the 8 loops of step 2 and a margin). Each run is about
 * 20 to 40 s of real CPU work; every program and scope ends with the scene.
 */
import { cpus } from 'node:os'
import { join } from 'node:path'
import { commit, runFile, tools } from './full-repo.mjs'
import { busyMean, ended, MIN, RESERVE_CPU, RESERVE_MEM, runScene, say, start, waitFloors } from './scene.mjs'

const SHARDS = 8
const WORK = 2e9 // loop turns a shard: about 11 CPU seconds on this machine
/** The scene's runner: 8 shards at once, each a busy loop; one times line a shard (its real and CPU seconds). */
const RUNNER = [
  "import { spawn } from 'node:child_process'",
  "import { appendFileSync } from 'node:fs'",
  `const [SHARDS, WORK] = [${SHARDS}, ${WORK}]`,
  "const loop = `let x = 0; for (let i = 0; i < ${WORK}; i++) x += i % 7; const u = process.cpuUsage(); console.log(JSON.stringify({ cpu: (u.user + u.system) / 1e6, x }))`",
  'const runs = Array.from({ length: SHARDS }, (_, shard) => new Promise((done) => {',
  '  const at = Date.now()',
  "  const child = spawn(process.execPath, ['-e', loop], { stdio: ['ignore', 'pipe', 'inherit'] })",
  "  let out = ''",
  "  child.stdout.on('data', (chunk) => (out += chunk))",
  "  child.on('close', (code) => done({ shard, file: `tests/shard${shard}.test.js`, seconds: (Date.now() - at) / 1000, cpuSeconds: JSON.parse(out).cpu, result: code === 0 ? 'passed' : 'failed' }))",
  '}))',
  'const lines = await Promise.all(runs)',
  "for (const one of lines) console.log(`shard ${one.shard}: ${one.seconds.toFixed(1)} s real, ${one.cpuSeconds.toFixed(1)} CPU s`)",
  "if (process.env.SAEN_TIMES_FILE) appendFileSync(process.env.SAEN_TIMES_FILE, lines.map((one) => JSON.stringify({ file: one.file, seconds: one.seconds, result: one.result, shard: one.shard, plannedSeconds: null, cpuSeconds: one.cpuSeconds })).join('\\n') + '\\n')",
  "else console.log('no SAEN_TIMES_FILE: no times written')",
  "process.exit(lines.every((one) => one.result === 'passed') ? 0 : 1)", ''].join('\n')

await runScene('row 23: 8 busy shards on a 4-CPU grant are reported starved and 4 shards suggested; on 8 CPUs, 8', 15 * MIN, async (ctx) => {
  const t = tools()
  const runner = t.write('shards.mjs', RUNNER)
  const settings = { layers: ['core'], optIn: { agentLimits: true }, commands: { verifyPr: `node '${runner}'` },
    fullCheck: { memoryMaxGb: 1, timeScale: 'fixed', timeoutMinutes: 10 }, broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } }
  const s = ctx.scene(settings)
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  const busy = await busyMean(5000)
  const room = cpus().length - figures.reserveCpu - (busy ?? cpus().length)
  say(`measured room beside the reserve: ${room.toFixed(1)} CPUs (busy ${busy})`)
  if (!(room >= 12)) return { skip: `${room.toFixed(1)} CPUs of measured room, under 12` }
  commit(s, 'the shards', Object.fromEntries(Array.from({ length: SHARDS }, (_, shard) => [`tests/shard${shard}.test.js`, `// shard ${shard}\n`])))

  /** One full run inside a capped lease of `grant` CPUs: { grant, cpu (the result's lines), share, suggested, state }. */
  const runOn = async (grant) => {
    const full = join(s.kit, 'full-check.mjs')
    const lease = await ended(start(s, ['--class', 'builder', '--cpu', `${grant}-${grant}`, '--mem', '2-2G', '--what', `row 23 on ${grant} CPUs`],
      ['/bin/bash', '-c', `node '${full}' start && node '${full}' wait`]))
    const id = /^started: (\S+)/m.exec(lease.said)?.[1] ?? null
    const result = id === null ? null : runFile(s, id, 'result')
    const cpu = Array.isArray(result?.cpu) ? result.cpu : []
    say(`the full run on a ${grant}-CPU grant: lease exit ${lease.code}, run ${id}, ${result?.state ?? 'no result'}\n${lease.said.trim()}`)
    const share = /^cpu: starved (\d+)% of/m.exec(cpu.join('\n'))?.[1]
    const suggested = /^shards: suggested (\d+) \(grant ([\d.]+) CPUs \/ ([\d.]+) CPUs a shard\)/m.exec(cpu.join('\n'))
    return { grant, cpu, state: result?.state ?? 'none', share: share === undefined ? null : Number(share), suggested: suggested === null ? null : Number(suggested[1]),
      measuredGrant: suggested?.[2] ?? null, demand: suggested?.[3] ?? null, line: cpu.find((one) => one.startsWith('shards:')) ?? 'no shards line' }
  }
  const four = await runOn(4)
  const eight = await runOn(8)
  const text = (one) => `${one.grant}-CPU grant: ${one.state}, starved ${one.share ?? '?'}%, ${one.suggested === null ? one.line : `suggested ${one.suggested} (grant ${one.measuredGrant}, demand ${one.demand} CPUs a shard)`}`
  const pass = four.share !== null && four.suggested === 4 && eight.share !== null && eight.suggested === 8
  return { pass, figures: `${text(four)}; ${text(eight)}${four.cpu.length + eight.cpu.length === 0 ? '; no cpu lines in either result' : ''}` }
})
