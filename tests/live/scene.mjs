/**
 * scene.mjs — what the live proof scenes (tests/live/row*.mjs) share: a repo and a state folder of their own, real
 * `broker.mjs run` programs in real user systemd scopes, the floors below which a scene does not run, a real watchman
 * pass, the incident files, and the cleanup of every program, process group and scope a scene started.
 *
 * No reader is mocked and no clock is injected: the programs are the kit's own files (`--kit <folder>`, the folder of
 * broker.mjs), started as a person would start them, with SAEN_STATE_DIR naming a new folder under the temporary
 * folder (never ~/.saen-kit) and no SAEN_* value of the calling process.
 *
 * A scene is a program: `node tests/live/row<n>-<name>.mjs --kit <folder> [--side head|base] [--floor-wait <min>]
 * [--root <the copy's top folder>] [--out <the proof folder>]`.
 * It prints what it does, and its last line is `RESULT: PASS|FAIL|SKIP <figures>` (exit 0, 1 or 3). SKIP: a floor was
 * not met (not measured). SIGTERM, SIGINT, SIGHUP or the scene's own time limit end it as FAIL, after the cleanup.
 *
 * macOS (the Mac rows m1 to m5 of prove.mjs, kit 1.9.6): no systemd and no /proc. There the floors pass over the scopes
 * check, free memory comes from vm_stat, and the cleanup asks no systemctl; Linux reads exactly as before.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, loadavg, tmpdir, totalmem } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { vmAvailableGb } from './mac-measure.mjs'

export const GIB = 1024 ** 3
export const MIN = 60_000
export const [RESERVE_CPU, RESERVE_MEM] = [4, 8] // the scenes' settings; the broker takes at most a quarter of the computer
const LEASE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(json|wait)$/

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
export const say = (text) => process.stdout.write(`${new Date().toISOString().slice(11, 19)} ${text}\n`)
export const readText = (path) => { try { return readFileSync(path, 'utf8') } catch { return '' } }
/** Free memory in GB: MemAvailable; on macOS (no /proc) vm_stat's free, inactive and speculative pages (mac-measure.mjs). */
export const available = () => process.platform === 'darwin' ? vmAvailableGb(spawnSync('/usr/bin/vm_stat', [], { encoding: 'utf8', timeout: 10_000 }).stdout) ?? 0 : Number(/^MemAvailable:\s+(\d+) kB$/m.exec(readText('/proc/meminfo'))?.[1] ?? 0) / 1024 ** 2
export const pressure = () => Number(/^some avg10=([\d.]+)/m.exec(readText('/proc/pressure/memory'))?.[1] ?? 0)
export const alive = (pid) => { try { return process.kill(pid, 0) } catch (error) { return error.code === 'EPERM' } }
const json = (text) => { try { return JSON.parse(text) } catch { return null } }

/** The command line of a scene: { kit, side, floorWaitMin, root, out }. out: where a scene keeps a file past its end
 * (row 12's drive log, row 13's figures); prove.mjs passes its own, else <this repo>/../release-1.9.5/proof. */
export function argsOf(argv = process.argv.slice(2)) {
  const asked = { kit: null, side: 'head', floorWaitMin: 20, root: null, out: resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'release-1.9.5', 'proof') }
  for (let at = 0; at < argv.length; at += 2) {
    const [option, value] = [argv[at], argv[at + 1]]
    if (option === '--kit' && value) asked.kit = realpathSync(value)
    else if (option === '--root' && value) asked.root = realpathSync(value) // the copy's top folder (prove.mjs passes it)
    else if (option === '--out' && value) asked.out = resolve(value)
    else if (option === '--side' && ['head', 'base'].includes(value)) asked.side = value
    else if (option === '--floor-wait' && /^\d{1,3}$/.test(value ?? '')) asked.floorWaitMin = Number(value)
    else throw new Error(`usage: node <scene> --kit <folder of broker.mjs> [--side head|base] [--floor-wait <min>] [--root <folder>] [--out <folder>] (not: ${option})`)
  }
  if (asked.kit === null || !existsSync(join(asked.kit, 'broker.mjs'))) throw new Error('--kit must name a folder that holds broker.mjs')
  return asked
}

const scratch = []
/** A new folder under the temporary folder, removed at the end. */
export function temp(prefix) {
  const made = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!made.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(made)
  return made
}

/** A repo of its own with `settings` committed on `main`, a state folder and a home of its own, and an environment with
 * no SAEN_* of ours. */
export function makeScene(kit, settings) {
  const [state, dir, home] = [temp('kit-live-state-'), temp('kit-live-repo-'), temp('kit-live-home-')]
  const kept = ['PATH', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'LANG'].filter((name) => process.env[name])
  const env = { ...Object.fromEntries(kept.map((name) => [name, process.env[name]])), HOME: home, SAEN_STATE_DIR: state, GIT_CONFIG_NOSYSTEM: '1' }
  mkdirSync(join(dir, '.saen'))
  writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(settings))
  const s = { kit, broker: join(kit, 'broker.mjs'), state, dir, env, runs: [], units: new Set(), groups: new Set(), stops: [] }
  git(s, 'init', '-q', '-b', 'main'), git(s, 'add', '-A'), git(s, 'commit', '-qm', 'settings')
  return s
}
export function git(s, ...args) {
  const ran = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd: s.dir, env: s.env, encoding: 'utf8' })
  if (ran.status !== 0) throw new Error(`git ${args[0]} failed: ${ran.stderr}`)
  return ran.stdout
}

/** A program of the kit (`<kit>/<script> <args>`), started in the scene's repo; what it prints is kept. */
export function startKit(s, script, args, label = script) {
  const child = spawn(process.execPath, [join(s.kit, script), ...args], { cwd: s.dir, env: s.env, stdio: ['ignore', 'pipe', 'pipe'] })
  const run = { label, child, said: '', ended: false, code: null }
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (run.said += chunk))
  child.on('exit', (code, signal) => ((run.ended = true), (run.code = code ?? signal)))
  s.runs.push(run)
  return run
}
/** `broker.mjs run <args> -- <command>`. */
export const start = (s, args, command) => startKit(s, 'broker.mjs', ['run', ...args, '--', ...command], args[args.indexOf('--what') + 1] ?? 'a run')
/** Until the program ends: { code, said }. */
export const ended = (run) => new Promise((done) => (run.ended ? done(run) : run.child.on('close', () => done(run))))
/** A kit program run to its end (at most `ms`): { status, stdout, stderr }. */
export const runKit = (s, script, args, ms = 60_000) => spawnSync(process.execPath, [join(s.kit, script), ...args], { cwd: s.dir, env: s.env, encoding: 'utf8', timeout: ms })

/** The entries of the scene's lease folder (.json leases, .wait waiting runs); each one's scope and group is noted. */
export function entries(s) {
  const dir = join(s.state, 'leases')
  const found = []
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    const match = LEASE.exec(name)
    const value = match === null ? null : json(readText(join(dir, name)))
    if (value === null) continue
    s.units.add(`saen-${match[1]}.scope`)
    if (value.pgid > 1) s.groups.add(value.pgid)
    found.push({ ...value, waiting: match[2] === 'wait' })
  }
  return found
}
/** Every lease id the broker's event log names: their scopes are noted too (a lease that ended before a look). */
function logged(s) {
  for (const line of readText(join(s.state, 'leases', 'events.jsonl')).split('\n')) {
    const id = json(line)?.lease
    if (typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id)) s.units.add(`saen-${id}.scope`)
  }
}

/** Polls test() every 500 ms until it gives something; throws after `limit` ms. */
export async function until(test, what, limit) {
  const end = Date.now() + limit
  for (;;) {
    const got = test()
    if (got) return got
    if (Date.now() > end) throw new Error(`waited ${Math.round(limit / 1000)} s for ${what}`)
    await sleep(500)
  }
}
/** Sleeps until `at` (ms), saying how long is left once a minute (so the outer lease sees output). */
export async function waitUntil(at, what) {
  for (let left = at - Date.now(); left > 0; left = at - Date.now()) {
    say(`${what}: ${(left / MIN).toFixed(1)} min left`)
    await sleep(Math.min(left, MIN))
  }
}

export const active = (unit, env) => process.platform !== 'darwin' && /^ActiveState=(active|activating|deactivating)$/m.test(spawnSync('systemctl', ['--user', 'show', '-p', 'ActiveState', unit], { env, encoding: 'utf8', timeout: 10_000 }).stdout ?? '')

/** The cores busy on average over `ms` (two samples of /proc/stat's `cpu` line: user, nice, system, irq, softirq and
 * steal are busy), or null when it cannot be read. */
export async function busyMean(ms = 5000) {
  const tick = () => {
    const text = readText('/proc/stat')
    const f = /^cpu +(\d+(?: +\d+){7,})/m.exec(text)?.[1].split(/ +/).map(Number)
    return f === undefined ? null : { busy: f[0] + f[1] + f[2] + f[5] + f[6] + f[7], total: f[0] + f[1] + f[2] + f[3] + f[4] + f[5] + f[6] + f[7], cpus: (text.match(/^cpu\d+ /gm) ?? []).length }
  }
  const before = tick()
  await sleep(ms)
  const after = tick()
  return before === null || after === null || after.total <= before.total ? null : Number((((after.busy - before.busy) / (after.total - before.total)) * after.cpus).toFixed(2))
}

/** The floors: { skip: <reason> } below one, else the figures. need: { memGb (MemAvailable at least), load (true: at
 * least 4 CPUs idle beside the reserve, and 8 CPUs), busyCap (with load: instead of the load, the busy cores averaged
 * over 5 s (busyMean) at most busyCap; the load stays in the log) }. */
export async function floors(s, need = {}) {
  const caps = await import(pathToFileURL(join(s.kit, 'broker-caps.mjs')).href)
  const scopes = caps.capsAvailable({ caps: 'auto' }, { ...caps.SYSTEM, env: () => s.env })
  if (!scopes.on && process.platform !== 'darwin') return { skip: `no user scopes: ${scopes.reason}` } // macOS has none (soft limits, 1.9.6)
  const [total, count] = [totalmem() / GIB, cpus().length]
  const reserveMem = Math.min(RESERVE_MEM, total / 4)
  const reserveCpu = Math.max(0, Math.min(RESERVE_CPU, Math.max(1, Math.floor(count / 4)), count - 1))
  const [free, load, psi] = [available(), loadavg()[0], pressure()]
  say(`MemAvailable ${free.toFixed(1)} GB (floor ${(need.memGb ?? 0).toFixed(1)}), load ${load.toFixed(2)} on ${count} CPUs, memory pressure ${psi}`)
  if (need.load && count < 8) return { skip: `${count} CPUs, under 8` }
  if (free < (need.memGb ?? 0)) return { skip: `MemAvailable ${free.toFixed(1)} GB is under ${need.memGb.toFixed(1)} GB` }
  if (need.load && Number.isFinite(need.busyCap)) {
    const busy = await busyMean(5000)
    say(`busy cores ${busy ?? '?'} (mean over 5 s; floor at most ${need.busyCap}), load ${load.toFixed(2)} (data only)`)
    if (busy === null || busy > need.busyCap) return { skip: `busy cores ${busy ?? 'not read'} over ${need.busyCap} (the CPUs less the reserve)` }
  } else if (need.load && load > count - reserveCpu - 4) return { skip: `load ${load.toFixed(2)} leaves under 4 of ${count} CPUs idle beside the reserve` }
  if (psi > 5) return { skip: `memory pressure ${psi} is over 5` }
  return { total, count, reserveMem, reserveCpu }
}
/** floors() again every 30 s while one is not met, for at most `minutes`. */
export async function waitFloors(s, need, minutes) {
  const end = Date.now() + minutes * MIN
  for (;;) {
    const got = await floors(s, need)
    if (!got.skip || Date.now() >= end) return got
    say(`below a floor (${got.skip}); looking again in 30 s, for ${((end - Date.now()) / MIN).toFixed(1)} min more`)
    await sleep(30_000)
  }
}

/** One watchman pass of the scene's folder (`pass --quick`: no judgement agent, no transcripts); waits out the broker's
 * own quick passes. Returns { status, stdout, stderr }. */
export async function watchmanPass(s) {
  let pass
  await until(() => {
    pass = runKit(s, 'watchman.mjs', ['pass', '--quick'], 120_000)
    return !/a pass is running/.test(pass.stdout ?? '')
  }, 'a watchman pass of its own', 120_000)
  say(`watchman pass exit ${pass.status}:\n${(pass.stdout ?? '').trim() || '(no lines)'}${pass.stderr ? `\nstderr: ${pass.stderr.trim()}` : ''}`)
  return pass
}
/** Every incident line of the scene's state folder. */
export function incidents(s) {
  const folder = join(s.state, 'incidents')
  return (existsSync(folder) ? readdirSync(folder) : []).flatMap((name) => readText(join(folder, name)).split('\n').map(json).filter(Boolean))
}
export const incidentText = (lines) => lines.map((one) => `${one.level} ${one.rule} ${one.state} (${String(one.subject).slice(0, 36)})`).join(', ') || 'none'

/** What each program said. */
export const said = (s) => s.runs.map((run) => `--- ${run.label} (${run.ended ? `ended ${run.code}` : 'running'}):\n${run.said.trim()}`).join('\n')

/** Ends every program, process group and scope the scene started, and waits for the broker's quick watchman passes.
 * s.stops: functions run first (a scene's own polite stop, e.g. full-check.mjs stop). */
export async function cleanup(s) {
  for (const stop of s.stops) try { await stop() } catch (error) { say(`cleanup: ${error.message}`) }
  entries(s), logged(s)
  for (const run of s.runs) if (!run.ended) run.child.kill('SIGTERM') // passed on to its command's group
  const wait = async (test, ms) => { for (const end = Date.now() + ms; !test() && Date.now() < end; ) await sleep(200) }
  await wait(() => s.runs.every((run) => run.ended), 15_000)
  for (const unit of s.units) if (active(unit, s.env)) spawnSync('systemctl', ['--user', 'stop', unit], { env: s.env, stdio: 'ignore', timeout: 30_000 })
  for (const group of s.groups) if (alive(-group)) try { process.kill(-group, 'SIGKILL') } catch { /* ended */ }
  for (const run of s.runs) if (!run.ended) run.child.kill('SIGKILL')
  await wait(() => s.runs.every((run) => run.ended) && !existsSync(join(s.state, 'watchman', 'pass.lock')), 30_000)
}
/** What is still running of what the scene started: [] when nothing. */
export const leftovers = (s) => [...[...s.units].filter((unit) => active(unit, s.env)), ...[...s.groups].filter((group) => alive(-group)).map((group) => `group ${group}`),
  ...s.runs.filter((run) => !run.ended).map((run) => `program '${run.label}'`)]

/**
 * Runs a scene: body(ctx) returns { pass: boolean, figures } or { skip: reason }; ctx.scene(settings) makes a scene
 * that is cleaned up whatever happens. Prints `RESULT: ...` last and sets the exit code (0 PASS, 1 FAIL, 3 SKIP).
 * limitMs: the scene's own time limit, to which --floor-wait is added.
 */
export async function runScene(title, limitMs, body) {
  let asked
  try { asked = argsOf() } catch (error) { return void (process.stdout.write(`RESULT: FAIL ${error.message}\n`), (process.exitCode = 2)) }
  say(`${title}; kit ${asked.kit} (${asked.side}); node ${process.version}`)
  const made = []
  let finished = false
  const finish = async (outcome) => {
    for (const s of made) await cleanup(s)
    for (const s of made) say(`what the programs said:\n${said(s)}`)
    const left = made.flatMap(leftovers)
    if (left.length > 0) outcome = { pass: false, figures: `${outcome.figures ?? outcome.skip}; LEFT RUNNING: ${left.join(', ')}` }
    else say('every program, process group and scope it started has ended')
    for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
    const word = outcome.skip !== undefined && left.length === 0 ? 'SKIP' : outcome.pass ? 'PASS' : 'FAIL'
    process.stdout.write(`RESULT: ${word} ${outcome.skip ?? outcome.figures}\n`)
    return word === 'PASS' ? 0 : word === 'SKIP' ? 3 : 1
  }
  const stop = async (why) => {
    if (finished) return
    finished = true
    say(`stopped: ${why}`)
    process.exit(await finish({ pass: false, figures: `stopped: ${why}` }))
  }
  for (const name of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(name, () => void stop(name))
  const limit = limitMs + asked.floorWaitMin * MIN // the scene's own time, and the wait for its floors
  const timer = setTimeout(() => void stop(`over the scene's limit of ${limit / MIN} min`), limit)
  const ctx = { ...asked, scene: (settings) => { const s = makeScene(asked.kit, settings); made.push(s); return s } }
  let outcome
  try { outcome = await body(ctx) } catch (error) { say(`error: ${error.stack ?? error}`); outcome = { pass: false, figures: `error: ${String(error.message ?? error).split('\n')[0]}` } }
  if (finished) return
  finished = true
  clearTimeout(timer)
  process.exitCode = await finish(outcome)
}
