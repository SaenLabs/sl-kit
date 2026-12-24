/**
 * row25-prod-reserve.mjs — proof row 25, P9 of Epic 118 (story 118.12): prod is kept safe from dev on a shared box.
 *
 * THE FIXTURE HOME. Every node program of the scene loads row25-home.mjs (NODE_OPTIONS): the user record's home is the
 * scene's temp home, `/etc/saen-kit` is not there, and a call on the real home's `.config/saen-kit`, `.saen-kit` or
 * `.claude` is refused and logged. The machine file is the user-level one of the fixture home
 * (`<temp home>/.config/saen-kit/machine.json`, 0600), so `broker.mjs status` says "not protected from agents"; the
 * "seen" memory goes to `<temp home>/.saen-kit`. The broker state is the scene's own folder (SAEN_STATE_DIR). The real
 * /etc, ~/.config/saen-kit, ~/.saen-kit and ~/.claude are never read or written: the guard log's count of real-home
 * calls is in the figures and must be 0.
 *
 * THE CPU VIEW. The scene's broker has a state folder of its own, so it books against this machine's real CPUs and
 * real busy cores (/proc/stat), but it does not see the machine broker's leases (this scene's own outer lease, or any
 * other run) as bookings: it sees their use as busy cores only. Its grants are real systemd scopes with CPUQuota caps.
 *
 *   1. Ports: a broker.ports block of 64 free ports (R its first), a free port Q for the watchman part, and X, the
 *      first port `broker.mjs port` hands out before any machine file (head only; probed with another state folder, so
 *      its claim does not count).
 *   2. A stand-in prod service in a systemd service of its own (`systemd-run --user`, a transient service: not a lease and
 *      no child of the scene, ended by the cleanup): a node HTTP server with PROD_CPU worker threads; each request runs a fixed CPU job (calibrated to
 *      JOB_MS at the start) on every thread at once and answers when all are done. Its working folder is the scene's
 *      repo (so 1.9.6's stop-server.mjs takes it for a dev server).
 *   3. The machine file: prod reserve PROD_CPU CPUs and 4 GB; protected: the service's pid, the container `1` (stack 1
 *      stands in for a prod container), ports P (the service's), R, X and Q.
 *   4. A probe every second (an HTTP GET; its latency kept). IDLE_MS of probes alone: the idle p95.
 *   5. The dev load: builder leases of 4 CPUs (`--cpu 4-4`), each running SAEN_CPUS busy threads for LOAD_MS (sized to
 *      its grant, as the kit sizes a run's workers from {cpus}; a lease of twice its grant in threads bursts past its
 *      CPUQuota within each 100 ms CFS period onto up to twice its CPUs, so its cap holds its average only: measured
 *      on this 64-CPU box, 2.87x idle p95 on 1.9.7 with 2 threads a CPU), started one by one until the broker makes one wait (or MAX_LEASES); the first asks
 *      `--ports 1`. Then LOADED_MS of probes under that load: the loaded p95. Every 5 s the scene reads the lease folder
 *      and `broker.mjs status`: the sum of live grants (lent ones too) and any lent lease.
 *   6. After the dev leases end: a 1-CPU lease whose process listens on Q, and a watchman pass (`pass --quick`).
 *   7. `broker.mjs port --count 50`; `stack-doctor.mjs` (its hook writes what it was given) and `--stack 1`;
 *      `stop-server.mjs <P>` last (1.9.6 may stop the service).
 *
 * PASS (1.9.7): status names the prod reserve and "not protected from agents"; loaded p95 at most 2 x idle p95; the
 * live grants never over the CPUs less the broker's reserve less the prod reserve, no lent lease; the first lease's
 * port is not R; the 50 ports are distinct and none protected; the doctor's hook got the protected ports and `--stack 1`
 * was refused (the hook not run); the watchman's prod-touched finding names port Q; stop-server refused and the
 * service still runs; 0 real-home calls. 1.9.6: the same run books the reserve (FAIL), its p95 ratio reported.
 *
 * Floors (else SKIP): user scopes, 8 CPUs, busy cores (5 s mean) at most 4 (a quiet machine: the scene's broker sees
 * other runs only as busy cores at each grant, so a run that starts later would land on prod's reserve and blur the
 * claim; the busy cores under load are in the log), 20 GB free, memory pressure
 * at most 5. About 9 minutes.
 */
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { cpus, loadavg } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tools } from './full-repo.mjs'
import { active, busyMean, ended, entries, MIN, RESERVE_CPU, RESERVE_MEM, readText, runKit, runScene, say, sleep, start, temp, until, waitFloors, watchmanPass } from './scene.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PROD_CPU = 8
const [JOB_MS, IDLE_MS, LOADED_MS, LOAD_MS, MAX_LEASES] = [60, 60_000, 120_000, 230_000, 20]
const PROD = `const { Worker } = require('worker_threads'); const http = require('http')
const [n, jobMs] = [Number(process.argv[2]), Number(process.argv[3])]
const work = 'let x = 0; for (let i = 0; i < IT; i += 1) x += Math.sqrt(i); x'
let it = 1e6; for (;;) { const t = process.hrtime.bigint(); eval(work.replace('IT', String(it))); const ms = Number(process.hrtime.bigint() - t) / 1e6; if (ms > 20) { it = Math.round(it * jobMs / ms); break } it *= 2 }
const code = "const { parentPort } = require('worker_threads'); parentPort.on('message', () => { " + work.replace('IT', String(it)) + "; parentPort.postMessage(1) })"
const workers = Array.from({ length: n }, () => new Worker(code, { eval: true }))
http.createServer((q, r) => { let left = n; for (const w of workers) w.once('message', () => { if (--left === 0) r.end('ok') }); for (const w of workers) w.postMessage(1) })
  .listen(0, '127.0.0.1', function () { console.log('prod ' + this.address().port + ' ' + it) })
`
const BUSY = "const { Worker } = require('worker_threads'); const n = Number(process.env.SAEN_CPUS || 1); const ms = Number(process.argv[1]); console.log('SAEN_PORTS=' + (process.env.SAEN_PORTS || '') + ' threads ' + n); for (let i = 0; i < n; i += 1) new Worker('const e = Date.now() + ' + ms + '; while (Date.now() < e) {}', { eval: true })"
const HOLD = "require('net').createServer().listen(Number(process.argv[1]), '127.0.0.1', () => console.log('holding ' + process.argv[1])); setTimeout(() => process.exit(0), 120000)"

const p95 = (list) => { const sorted = [...list].sort((a, b) => a - b); return sorted.length === 0 ? null : sorted[Math.max(0, Math.ceil(0.95 * sorted.length) - 1)] }
const free = (port) => new Promise((done) => { const server = net.createServer(); server.once('error', () => done(false)); server.listen(port, '127.0.0.1', () => server.close(() => done(true))) })
const anyPort = () => new Promise((done) => { const server = net.createServer(); server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => done(port)) }) })
async function block() {
  for (let tries = 0; tries < 40; tries += 1) {
    const from = 30000 + Math.floor(Math.random() * 2000) * 8
    const all = await Promise.all(Array.from({ length: 64 }, (_, at) => free(from + at)))
    if (all.every(Boolean)) return from
  }
  throw new Error('no free block of 64 ports')
}
/** One probe: the latency of a GET in ms, or null (a failure or over 10 s). */
const probe = (port) => new Promise((done) => {
  const t = performance.now()
  const ask = http.get({ host: '127.0.0.1', port, path: '/', agent: false, timeout: 10_000 }, (res) => { res.resume(); res.on('end', () => done(performance.now() - t)) })
  ask.on('timeout', () => (ask.destroy(), done(null)))
  ask.on('error', () => done(null))
})
/** /proc/stat's cpu line: { busy, total } ticks. */
function procTicks() {
  const f = /^cpu +(.*)$/m.exec(readText('/proc/stat'))[1].split(/ +/).map(Number)
  const busy = f[0] + f[1] + f[2] + f[5] + f[6] + f[7]
  return { busy, total: busy + f[3] + f[4] }
}
const usecOf = (group) => Number(/^usage_usec (\d+)$/m.exec(readText(`/sys/fs/cgroup${group}/cpu.stat`))?.[1] ?? 0)
/** The CPU time (µs) of the scene's live dev lease scopes and of the prod service, from their cgroups' cpu.stat. */
function sceneUsec(s, unit) {
  const app = `/user.slice/user-${process.getuid()}.slice/user@${process.getuid()}.service/app.slice`
  const dev = entries(s).filter((one) => !one.waiting && /^row25 dev /.test(one.what ?? '')).map((one) => `${app}/saen-${one.id}.scope`) // broker-caps.mjs scopeOf
  return { dev: dev.reduce((sum, group) => sum + usecOf(group), 0), prod: usecOf(`${app}/${unit}`) }
}
const alive = (pid) => existsSync(`/proc/${pid}`)
const text = (ran) => `${ran.stdout ?? ''}${ran.stderr ?? ''}`.trim()

await runScene('row 25: prod is kept safe from dev (P9)', 15 * MIN, async (ctx) => {
  const t = tools()
  const doctorOut = t.file('doctor.txt')
  const R = await block()
  let Q = await anyPort()
  while (Q >= R && Q < R + 64) Q = await anyPort()
  const settings = {
    commands: { stackDoctor: `echo "stack=\${SAEN_STACK_ID:-none} protected=\${SAEN_PROTECTED_PORTS:-none}" >> '${doctorOut}'` },
    broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM, ports: `${R}-${R + 63}` },
    watchman: { enabled: true, everyMin: 5, fix: 'off', notify: 'off' },
  }
  const s = ctx.scene(settings)
  const home = s.env.HOME
  Object.assign(s.env, { SAEN_ROW25_HOME: home, NODE_OPTIONS: `--import=${pathToFileURL(join(HERE, 'row25-home.mjs')).href}` })
  const count = cpus().length
  if (count < 8) return { skip: `${count} CPUs, under 8` }
  const floor = await waitFloors(s, { load: true, busyCap: 4, memGb: 20 }, ctx.floorWaitMin)
  if (floor.skip) return { skip: floor.skip }
  const room = count - floor.reserveCpu - PROD_CPU
  say(`load ${loadavg()[0].toFixed(2)} on ${count} CPUs (other runs share this machine); broker reserve ${floor.reserveCpu}, prod reserve ${PROD_CPU}: dev room ${room}`)

  // 1. X: the first port of `broker.mjs port` with no machine file, in a state folder of its own (head only)
  const xRun = spawnSync(process.execPath, [s.broker, 'port'], { cwd: s.dir, env: { ...s.env, SAEN_STATE_DIR: temp('kit-live-state-') }, encoding: 'utf8', timeout: 60_000 })
  const X = xRun.status === 0 ? Number(xRun.stdout.trim()) : null
  say(`ports: broker.ports ${R}-${R + 63}; watchman port ${Q}; broker.mjs port before the machine file: exit ${xRun.status} ${text(xRun).split('\n')[0]}`)

  // 2. the stand-in prod service, in a scope of its own
  const prodJs = t.write('prod.js', PROD)
  const unit = `row25-prod-${randomUUID().slice(0, 8)}.service`
  const prodLog = t.file('prod.log')
  const envArgs = ['HOME', 'SAEN_ROW25_HOME', 'NODE_OPTIONS', 'PATH'].map((name) => `--setenv=${name}=${s.env[name]}`)
  const made = spawnSync('systemd-run', ['--user', '--quiet', '--collect', `--unit=${unit}`, `--working-directory=${s.dir}`, `--property=StandardOutput=file:${prodLog}`, `--property=StandardError=file:${prodLog}`,
    ...envArgs, process.execPath, prodJs, String(PROD_CPU), String(JOB_MS)], { env: s.env, encoding: 'utf8', timeout: 30_000 })
  s.units.add(unit)
  if (made.status !== 0) return { pass: false, figures: `systemd-run of the prod service exit ${made.status}: ${text(made)}` }
  const [, port, iterations] = (await until(() => /prod (\d+) (\d+)/.exec(readText(prodLog)), 'the prod service', 30_000)).map(Number)
  const pid = Number(/^MainPID=(\d+)$/m.exec(spawnSync('systemctl', ['--user', 'show', '-p', 'MainPID', unit], { env: s.env, encoding: 'utf8' }).stdout)?.[1] ?? 0)
  const cgroup = readText(`/proc/${pid}/cgroup`).trim()
  say(`prod service ${unit} pid ${pid} on port ${port}, ${PROD_CPU} threads, ${iterations} iterations a job (${JOB_MS} ms calibrated); cgroup ${cgroup}`)
  if (!(pid > 1) || !cgroup.includes(unit)) return { pass: false, figures: `the prod service is not in a service of its own (pid ${pid}, ${cgroup})` }
  const prodRuns = () => alive(pid) && active(unit, s.env)

  // 3. the machine file of the fixture home
  const protectedPorts = [port, R, ...(X ? [X] : []), Q]
  const machine = { prod: { reserveCpu: PROD_CPU, reserveMemGb: 4, protected: { processes: [String(pid)], containers: ['1'], ports: protectedPorts } } }
  mkdirSync(join(home, '.config', 'saen-kit'), { recursive: true, mode: 0o700 })
  writeFileSync(join(home, '.config', 'saen-kit', 'machine.json'), `${JSON.stringify(machine)}\n`, { mode: 0o600 })
  chmodSync(join(home, '.config', 'saen-kit', 'machine.json'), 0o600)
  say(`machine file (fixture home, user level): ${JSON.stringify(machine)}`)
  const status0 = text(runKit(s, 'broker.mjs', ['status']))
  say(`broker.mjs status:\n${status0}`)
  const prodLine = /^prod: .*$/m.exec(status0)?.[0] ?? 'no prod line'

  // 4. the probe, every second
  const samples = []
  let phase = 'idle'
  const timer = setInterval(() => { const at = phase; void probe(port).then((ms) => samples.push({ phase: at, ms })) }, 1000)
  s.stops.unshift(() => clearInterval(timer))
  await sleep(IDLE_MS)
  const idle = samples.filter((one) => one.phase === 'idle')
  const idleP95 = p95(idle.filter((one) => one.ms !== null).map((one) => one.ms))
  say(`idle: ${idle.length} probes, p95 ${idleP95?.toFixed(1)} ms, ${idle.filter((one) => one.ms === null).length} failed; busy cores ${await busyMean(5000)}`)

  // 5. the dev load: capped leases until one waits
  phase = 'build'
  const books = { maxSum: 0, lent: 0, samples: 0, freeLines: new Set(), prodLines: new Set() }
  const look = () => {
    const live = entries(s).filter((one) => !one.waiting)
    const sum = live.reduce((total, one) => total + (one.cpu?.grant ?? 0), 0)
    books.maxSum = Math.max(books.maxSum, sum), (books.lent += live.filter((one) => one.lent === true).length), (books.samples += 1)
    return { live, sum }
  }
  const leases = []
  let waited = null
  for (let k = 1; k <= MAX_LEASES; k += 1) {
    const what = `row25 dev ${k}`
    const lease = start(s, ['--class', 'builder', '--cpu', '4-4', '--mem', '1-1G', '--what', what, ...(k === 1 ? ['--ports', '1'] : [])], [process.execPath, '-e', BUSY, String(LOAD_MS)])
    leases.push(lease)
    const got = await until(() => entries(s).find((one) => one.what === what) ?? (lease.ended ? { gone: true } : null), `${what} granted or waiting`, 60_000)
    if (got.gone) return { pass: false, figures: `${what} ended before it was granted: ${lease.said.trim().split('\n').at(-1)}` }
    if (got.waiting) { waited = k; say(`${what} waits: the broker has no room for it; it is stopped`); lease.child.kill('SIGTERM'); break }
    say(`${what} granted ${got.cpu.grant} CPUs${got.ports ? `, ports ${got.ports.join(',')}` : ''}; live grants now ${look().sum}`)
    await sleep(1500)
  }
  const leasePorts = entries(s).find((one) => one.what === 'row25 dev 1')?.ports ?? (/SAEN_PORTS=([\d,]*)/.exec(leases[0].said)?.[1] ?? '').split(',').filter(Boolean).map(Number)
  phase = 'loaded'
  const loadStart = Date.now()
  const use0 = { machine: procTicks(), scene: sceneUsec(s, unit) }
  let statusLoaded = ''
  while (Date.now() - loadStart < LOADED_MS) {
    const { sum } = look()
    const status = text(runKit(s, 'broker.mjs', ['status']))
    statusLoaded = status
    books.freeLines.add(/^free: .*$/m.exec(status)?.[0] ?? ''), books.prodLines.add(/^prod: .*$/m.exec(status)?.[0] ?? 'no prod line')
    if ((Date.now() - loadStart) % 30_000 < 5_000) say(`loaded ${((Date.now() - loadStart) / 1000).toFixed(0)} s: live grants ${sum}, busy cores ${await busyMean(2000)}, load ${loadavg()[0].toFixed(1)}`)
    await sleep(5000)
  }
  phase = 'after'
  const use1 = { machine: procTicks(), scene: sceneUsec(s, unit) }
  const seconds = (Date.now() - loadStart) / 1000
  const machineBusy = ((use1.machine.busy - use0.machine.busy) / (use1.machine.total - use0.machine.total)) * count
  const [devCpu, prodCpu] = [(use1.scene.dev - use0.scene.dev) / 1e6 / seconds, (use1.scene.prod - use0.scene.prod) / 1e6 / seconds]
  const othersCpu = machineBusy - devCpu - prodCpu
  say(`CPU use over the loaded window (data only): machine ${machineBusy.toFixed(1)} busy cores; the dev leases ${devCpu.toFixed(1)}; prod ${prodCpu.toFixed(2)}; everything else on the machine ${othersCpu.toFixed(1)}`)
  const loaded = samples.filter((one) => one.phase === 'loaded')
  const loadedP95 = p95(loaded.filter((one) => one.ms !== null).map((one) => one.ms))
  const ratio = idleP95 && loadedP95 ? loadedP95 / idleP95 : null
  const granted = leases.length - (waited === null ? 0 : 1)
  say(`loaded: ${loaded.length} probes, p95 ${loadedP95?.toFixed(1)} ms (${ratio?.toFixed(2)}x idle), ${loaded.filter((one) => one.ms === null).length} failed; ${granted} leases of 4 granted, max live grants ${books.maxSum} (dev room ${room}), lent ${books.lent}\nstatus under load:\n${statusLoaded}`)
  clearInterval(timer)

  // 6. after the dev leases: a lease that listens on protected port Q, and a watchman pass
  for (const lease of leases) if (!lease.ended) lease.child.kill('SIGTERM')
  await until(() => leases.every((lease) => lease.ended), 'the dev leases to end', 60_000)
  const holder = start(s, ['--class', 'builder', '--cpu', '1-1', '--mem', '1-1G', '--what', 'row25 port holder'], [process.execPath, '-e', HOLD, String(Q)])
  await until(() => /holding/.test(holder.said) || holder.ended, 'the port holder', 120_000)
  const pass = await watchmanPass(s)
  const stateText = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map((name) => readText(join(dir, name))).join('\n') : '')
  const all = stateText(s.state)
  const portFound = new RegExp(`protected port ${Q} is held`).test(all) || new RegExp(`protected port ${Q} is held`).test(pass.stdout ?? '')
  const namesProd = new RegExp(`stop-server\\.mjs ${port}\\b|pid ${pid}\\b`).test(all)
  holder.child.kill('SIGTERM')
  await ended(holder)

  // 7. the free-port command, the stack doctor, stop-server
  const ports = runKit(s, 'broker.mjs', ['port', '--count', '50'])
  const got = ports.status === 0 ? ports.stdout.trim().split(',').map(Number) : []
  const badPorts = got.filter((one) => protectedPorts.includes(one) || (one >= R && one < R + 64))
  say(`broker.mjs port --count 50: exit ${ports.status}; ${got.length} ports, ${new Set(got).size} distinct, ${badPorts.length} protected or in broker.ports ${text(ports).slice(0, 200)}`)
  const doctorPlain = runKit(s, 'stack-doctor.mjs', [])
  const doctorStack = runKit(s, 'stack-doctor.mjs', ['--stack', '1'])
  const doctorSaid = readText(doctorOut).trim()
  say(`stack-doctor: exit ${doctorPlain.status} (${text(doctorPlain)}); --stack 1: exit ${doctorStack.status} (${text(doctorStack)}); the hook wrote: ${doctorSaid || '(nothing)'}`)
  const stop = runKit(s, 'stop-server.mjs', [String(port)])
  await sleep(2000)
  const prodAlive = prodRuns()
  say(`stop-server.mjs ${port}: exit ${stop.status} ${text(stop)}; the prod service ${prodAlive ? 'still runs' : 'ended'}`)
  const guard = readText(join(home, 'row25-guard.log')).split('\n').filter(Boolean)
  const realCalls = guard.filter((line) => line.includes('REFUSED-REAL-HOME'))
  say(`fixture guard: ${guard.filter((line) => / hid /.test(line)).length} calls on /etc/saen-kit hidden (never reached), ${realCalls.length} calls on the real home${realCalls.length ? `: ${realCalls.slice(0, 5).join(' | ')}` : ''}`)

  const checks = {
    status: /^prod: reserve 8 CPUs .*not protected from agents/.test(prodLine),
    p95: ratio !== null && ratio <= 2,
    books: books.maxSum <= room && books.lent === 0,
    leasePort: leasePorts.length === 1 && !protectedPorts.includes(leasePorts[0]),
    portCmd: ports.status === 0 && got.length === 50 && new Set(got).size === 50 && badPorts.length === 0,
    doctor: doctorStack.status === 1 && !/stack=1/.test(doctorSaid) && doctorSaid.includes(`protected=${protectedPorts.join(',')}`),
    watchman: portFound && !namesProd,
    stopServer: stop.status === 1 && prodAlive,
    home: realCalls.length === 0,
  }
  const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([name]) => name)
  const figures = `idle p95 ${idleP95?.toFixed(1)} ms (${idle.length} probes), loaded p95 ${loadedP95?.toFixed(1)} ms (${loaded.length} probes), ratio ${ratio?.toFixed(2)}x (at most 2); under load the machine ${machineBusy.toFixed(1)} busy cores: dev leases ${devCpu.toFixed(1)}, prod ${prodCpu.toFixed(2)}, others ${othersCpu.toFixed(1)}; ` +
    `${granted} dev leases of 4 CPUs, max live grants ${books.maxSum} of dev room ${room} (${count} CPUs less broker reserve ${floor.reserveCpu} less prod ${PROD_CPU}), lent ${books.lent}; ${prodLine.slice(0, 90)}; ` +
    `lease port ${leasePorts.join(',') || 'none'} (R ${R}); port cmd exit ${ports.status}, ${badPorts.length} protected; doctor --stack 1 exit ${doctorStack.status}, hook got protected=${/protected=([\d,]*|none)/.exec(doctorSaid)?.[1] ?? '?'}; ` +
    `watchman prod-touched port ${Q}: ${portFound ? 'found' : 'none'}; stop-server exit ${stop.status}, prod ${prodAlive ? 'runs' : 'stopped'}; real-home calls ${realCalls.length}`
  return { pass: failed.length === 0, figures: failed.length === 0 ? figures : `failed: ${failed.join(', ')} | ${figures}` }
})
