/**
 * process-kit-live-lend-scene.test.mjs — story 114.4: a booking that sits unused no longer stops small runs, replayed
 * on a real broker. Real `broker.mjs run` programs, real user systemd scopes, and no injected memory, load or clock.
 *
 * One `final` run books a fixed amount of memory as large as the computer holds beside the reserve, so no booked
 * memory is left, and sleeps holding a little of it. Once its lease is 60 s old, three builders of 1 CPU and 1 GB are
 * queued (the floors read again first): all three must start within 2 minutes on lent memory (`lent` in their lease).
 * Then one quick watchman pass of that folder runs; it shows only that this pass opens no final-stuck, fix-failed or
 * wait-queue for these leases, not how the watchman judges a long run (114.2's unit tests cover that).
 *
 * The state folder is a new one under the temporary folder (SAEN_STATE_DIR), never ~/.saen-kit, and no SAEN_* value of
 * this process reaches the programs. Every process and scope the scene starts is ended, also when it fails. It skips,
 * with the reason, without user scopes or below the floors of MemAvailable, CPUs, load and memory pressure.
 *
 * KIT_BROKER_SCRIPT can name another copy of broker.mjs, with its modules beside it (the fail-before run).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, tmpdir, totalmem } from 'node:os'
import { dirname, join, sep } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const BROKER = process.env.KIT_BROKER_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker.mjs')
const KIT = dirname(BROKER)
const GIB = 1024 ** 3
const [RESERVE_CPU, RESERVE_MEM] = [4, 8] // the settings below; the broker takes at most a quarter of the computer
const [OLD_MS, START_MS, TEST_MS] = [61_000, 120_000, 360_000]
const BUILDERS = ['scene builder 1', 'scene builder 2', 'scene builder 3']
// the lender's little memory; it and the builders end by themselves after about 400 s, so a killed test leaves nothing
const HOLD = 'const b = Buffer.alloc(200 * 1024 * 1024, 1); setInterval(() => b[0], 1000); setTimeout(() => process.exit(0), 400_000)'
const BUILDER_SLEEP = '400'
const STACKER = 'scene stack waiter'

const scratch = []
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const say = (text) => process.stdout.write(`114.4 scene: ${text}\n`)
const readText = (path) => { try { return readFileSync(path, 'utf8') } catch { return '' } }
const available = () => Number(/^MemAvailable:\s+(\d+) kB$/m.exec(readText('/proc/meminfo'))?.[1] ?? 0) / 1024 ** 2
const alive = (pid) => { try { return process.kill(pid, 0) } catch { return false } }

/** The floors: { skip: <reason> } below one, else the figures the scene books by. */
async function floors(env) {
  const caps = await import(pathToFileURL(join(KIT, 'broker-caps.mjs')).href)
  const scopes = caps.capsAvailable({ caps: 'auto' }, { ...caps.SYSTEM, env: () => env })
  if (!scopes.on) return { skip: `no user scopes: ${scopes.reason}` }
  const [total, count] = [totalmem() / GIB, cpus().length]
  const reserveMem = Math.min(RESERVE_MEM, total / 4)
  const reserveCpu = Math.min(RESERVE_CPU, Math.max(1, Math.floor(count / 4)))
  const booking = Math.floor(total - reserveMem)
  // the reserve, what the lender holds back (15%), the three builders and the stack waiter at 1 GB each, the first
  // stack's assumed size (1.5 GB), and 1 GB to spare
  const need = reserveMem + Math.max(1, 0.15 * booking) + 4 + 1.5 + 1
  const [free, load] = [available(), loadavg()[0]]
  const pressure = Number(/^some avg10=([\d.]+)/m.exec(readText('/proc/pressure/memory'))?.[1] ?? 0)
  say(`MemAvailable ${free.toFixed(1)} GB (floor ${need.toFixed(1)}), load ${load.toFixed(2)} on ${count} CPUs, memory pressure ${pressure}`)
  if (count < 8) return { skip: `${count} CPUs, under 8` }
  if (free < need) return { skip: `MemAvailable ${free.toFixed(1)} GB is under ${need.toFixed(1)} GB` }
  if (load > count - reserveCpu - 4) return { skip: `load ${load.toFixed(2)} leaves under 4 of ${count} CPUs idle` }
  if (pressure > 5) return { skip: `memory pressure ${pressure} is over 5` }
  return { booking, reserveMem }
}

/** A repo of its own (the watchman enabled), a state folder of its own and an environment with no SAEN_* of ours. */
function scene() {
  const [state, dir, home] = [temp('kit-scene-state-'), temp('kit-scene-repo-'), temp('kit-scene-home-')]
  const kept = ['PATH', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'LANG'].filter((name) => process.env[name])
  const env = {
    ...Object.fromEntries(kept.map((name) => [name, process.env[name]])),
    HOME: home, SAEN_STATE_DIR: state, GIT_CONFIG_NOSYSTEM: '1',
  }
  // a trivial stack pool: a stack is a name only, so the stack waiter's take has a command to run and nothing to clean
  const settings = { broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM }, watchman: { enabled: true }, commands: { stackUp: 'true', stackDown: 'true' } }
  mkdirSync(join(dir, '.saen'))
  writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(settings))
  const git = (...args) => {
    const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: dir, env, encoding: 'utf8' })
    if (ran.status !== 0) throw new Error(`git ${args[0]} failed: ${ran.stderr}`)
  }
  git('init', '-q', '-b', 'main'), git('add', '-A'), git('commit', '-qm', 'settings')
  return { state, dir, env, runs: [], units: new Set(), groups: new Set() }
}

/** `broker.mjs run` as a program of its own; what it prints is kept. */
function start(s, args, command) {
  const child = spawn(process.execPath, [BROKER, 'run', ...args, '--', ...command], { cwd: s.dir, env: s.env, stdio: ['ignore', 'pipe', 'pipe'] })
  const run = { child, said: '', ended: false }
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (run.said += chunk))
  child.on('exit', () => (run.ended = true))
  s.runs.push(run)
  return run
}

/** The entries of the scene's lease folder (.json leases, .wait waiting runs); each one's scope and group is noted. */
function entries(s) {
  const dir = join(s.state, 'leases')
  const found = []
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const match = /^([0-9a-f-]{36})\.(json|wait)$/.exec(name)
    if (match === null) continue
    let value
    try { value = JSON.parse(readFileSync(join(dir, name), 'utf8')) } catch { continue }
    s.units.add(`saen-${match[1]}.scope`)
    if (value.pgid > 1) s.groups.add(value.pgid)
    found.push({ ...value, waiting: match[2] === 'wait' })
  }
  return found
}

async function until(test, what, limit, s) {
  const end = Date.now() + limit
  for (;;) {
    const got = test()
    if (got) return got
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}\n${s.runs.map((run) => run.said).join('---\n')}`)
    await sleep(500)
  }
}

const active = (unit, env) => /^ActiveState=(active|activating|deactivating)$/m.test(spawnSync('systemctl', ['--user', 'show', '-p', 'ActiveState', unit], { env, encoding: 'utf8', timeout: 10_000 }).stdout ?? '')

/** Ends every program, process group and scope the scene started, and waits for the broker's quick watchman passes. */
async function cleanup(s) {
  entries(s)
  for (const run of s.runs) if (!run.ended) run.child.kill('SIGTERM') // passed on to its command's group
  const wait = async (test, ms) => { for (const end = Date.now() + ms; !test() && Date.now() < end; ) await sleep(200) }
  await wait(() => s.runs.every((run) => run.ended), 15_000)
  for (const unit of s.units) if (active(unit, s.env)) spawnSync('systemctl', ['--user', 'stop', unit], { env: s.env, stdio: 'ignore', timeout: 30_000 })
  for (const group of s.groups) if (alive(-group)) try { process.kill(-group, 'SIGKILL') } catch { /* ended */ }
  for (const run of s.runs) if (!run.ended) run.child.kill('SIGKILL')
  await wait(() => s.runs.every((run) => run.ended) && !existsSync(join(s.state, 'watchman', 'pass.lock')), 30_000)
}

const made = []
afterAll(async () => {
  for (const s of made) await cleanup(s)
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
}, 120_000)

describe('114.4: the incident on a real broker: a large booking that sits unused does not stop small builders', () => {
  it('three 1 CPU, 1 GB builders start on lent memory within 2 minutes; one quick watchman pass of that folder opens no final-stuck, fix-failed or wait-queue', async (context) => {
    const s = scene()
    const figures = await floors(s.env)
    if (figures.skip) {
      say(`skipped: ${figures.skip}`)
      return context.skip()
    }
    const { booking, reserveMem } = figures
    made.push(s)
    try {
      start(s, ['--class', 'final', '--cpu', '1-1', '--mem', `${booking}-${booking}G`, '--what', 'scene lender'], [process.execPath, '-e', HOLD])
      const lender = await until(() => entries(s).find((one) => one.what === 'scene lender' && !one.waiting), 'the lender lease', 30_000, s)
      expect(lender.mem).toEqual({ min: booking, max: booking, grant: booking })
      expect(lender.scope).toContain(`saen-${lender.id}.scope`)
      say(`the lender books ${booking} GB, fixed; waiting until its lease is 60 s old`)
      await sleep(Math.max(0, lender.since + OLD_MS - Date.now()))
      expect(active(`saen-${lender.id}.scope`, s.env)).toBe(true)

      const again = await floors(s.env) // the floors again, now that the lender holds its booking
      if (again.skip) {
        say(`skipped: ${again.skip} (just before queuing the builders)`)
        return context.skip()
      }
      say(`queuing 3 builders; MemAvailable ${available().toFixed(1)} GB, load ${loadavg()[0].toFixed(2)}`)
      const queued = Date.now()
      for (const what of BUILDERS) start(s, ['--class', 'builder', '--cpu', '1-1', '--mem', '1-1G', '--what', what], ['sleep', BUILDER_SLEEP])
      // and a run that needs a pool stack, queued behind them: it borrows as they do, then takes its stack
      start(s, ['--class', 'builder', '--cpu', '1-1', '--mem', '1-1G', '--needs', 'stack', '--stacks', '1', '--what', STACKER], ['sleep', BUILDER_SLEEP])
      const started = () => entries(s).filter((one) => [...BUILDERS, STACKER].includes(one.what) && !one.waiting)
      const ready = () => started().length === BUILDERS.length + 1 && started().some((one) => one.what === STACKER && Number.isInteger(one.stack))
      const runs = await until(() => (ready() ? started() : null), 'all three builders and the stack waiter (with its stack) to start', START_MS, s)
      say(`all 3 builders and the stack waiter started after ${((Date.now() - queued) / 1000).toFixed(1)} s`)

      for (const one of runs) expect(one, one.what).toMatchObject({ lent: true, lentMem: true, cpu: { grant: 1 }, mem: { grant: 1 } })
      say(`the stack waiter holds stack ${runs.find((one) => one.what === STACKER).stack} on lent memory`)
      expect(runs.reduce((total, one) => total + one.mem.grant, 0)).toBeLessThanOrEqual(reserveMem) // the lent cap
      const status = spawnSync(process.execPath, [BROKER, 'status'], { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: 30_000 }).stdout
      say(`broker status:\n${status}`)
      expect(status).toMatch(/^free: \d+ CPUs and 0 GB booked, [\d.]+ GB lent/m) // no booked room: the start was lent

      // a watchman pass of this folder (the broker's own quick passes write to the same incident files)
      let pass
      await until(() => {
        pass = spawnSync(process.execPath, [join(KIT, 'watchman.mjs'), 'pass', '--quick'], { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: 60_000 })
        return !/a pass is running/.test(pass.stdout)
      }, 'a watchman pass of its own', 60_000, s)
      expect(pass.status, pass.stderr).toBe(0)
      expect(pass.stdout).not.toContain('off in this repo')
      const folder = join(s.state, 'incidents')
      const lines = (existsSync(folder) ? readdirSync(folder) : []).flatMap((name) => readText(join(folder, name)).split('\n').filter(Boolean).map((line) => JSON.parse(line)))
      say(`watchman pass exit ${pass.status}; incidents: ${lines.map((one) => `${one.level} ${one.rule} ${one.state}`).join(', ') || 'none'}`)
      expect(lines.filter((one) => ['final-stuck', 'fix-failed', 'wait-queue'].includes(one.rule) || (one.level === 'fixed' && one.state !== 'done'))).toEqual([])
      expect(s.runs.filter((run) => run.ended)).toEqual([]) // nothing was stopped or killed
    } finally {
      await cleanup(s)
    }
    expect([...s.units].filter((unit) => active(unit, s.env))).toEqual([])
    expect([...s.groups].filter((group) => alive(-group))).toEqual([])
    expect(s.runs.filter((run) => !run.ended)).toEqual([])
    say('every program, process group and scope it started has ended')
  }, TEST_MS)
})
