/**
 * process-kit-workers.test.mjs — story 102.4: workers.max and the load check, `kit/core/.saen/workers.mjs`; story 104.4:
 * may-start asks the broker (broker.mjs's snapshot, read with the test system), and the rule of 102.4 decides only
 * with SAEN_BROKER=off or when the broker cannot answer.
 *
 * Each test makes its own git repos in a temporary folder and its own state folder (SAEN_STATE_DIR), which every
 * process of the test shares, so no test reads or writes the real state folder (~/.saen-kit). `may-start` is run in
 * this process through main with a test system: its own load, number of CPUs and state folder. The holds come from
 * real processes: a full check started in a second repo, turn.mjs in another clone, local-gate.mjs's verify, and
 * `workers.mjs hold`, each run with node as a person runs it. A command a test runs waits for a file the test makes,
 * so nothing depends on timing. A test signals only the processes it started itself, by their exact PID.
 *
 * KIT_WORKERS_SCRIPT can name another copy of the script (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const KIT = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_WORKERS_SCRIPT ?? join(KIT, 'workers.mjs')
const LONG = 120_000 // the limit of a test that starts processes: far above what it needs, for a machine under load
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// ── the state folder: never the real one ─────────────────────────────────────

/** Throws unless `dir` is inside the system's temporary folder. Every SAEN_STATE_DIR of this file passes it. */
function checkStateDir(dir) {
  const real = realpathSync(dir)
  const temporary = realpathSync(tmpdir())
  if (!real.startsWith(`${temporary}${sep}`)) throw new Error(`refused: SAEN_STATE_DIR ${dir} is not under ${temporary}`)
  return real
}

const scratch = []
const started = []
afterAll(() => {
  for (const child of started) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-workers-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-workers-home-')
const BASE_ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
/** The environment of a process that shares `state`. */
const envFor = (state, extra = {}) => ({ ...BASE_ENV, SAEN_STATE_DIR: checkStateDir(state), ...extra })

let workers
beforeAll(async () => {
  workers = await import(pathToFileURL(SCRIPT).href)
})

function git(dir, ...args) {
  const ran = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: BASE_ENV,
  })
  if (ran.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${ran.stderr}`)
  return ran.stdout.trim()
}

/** A repo with `.saen/process.json` committed. */
function repo(settings = {}, dir = join(temp(), 'repo')) {
  mkdirSync(join(dir, '.saen'), { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, '.saen', 'process.json'), `${JSON.stringify({ schemaVersion: 1, ...settings }, null, 2)}\n`)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-qm', 'settings')
  return dir
}

/** A new state folder in the temporary folder. */
const newState = () => checkStateDir(temp('kit-workers-state-'))

const GIB = 1024 ** 3
/** The rule without the broker: SAEN_BROKER=off. */
const OFF = { SAEN_BROKER: 'off' }
/** Runs main in this process with a test system: { code, out, err, lines }. The broker sees 32 CPUs (4 kept) and
 * 48 GB available of 64 (8 kept) unless a test says otherwise; `env` is the environment main reads. */
async function ask(dir, args, { state = newState(), load = 0, cpus = 32, env = {}, system = {} } = {}) {
  let out = ''
  let err = ''
  const code = await workers.main(args, {
    ...workers.SYSTEM,
    cwd: () => dir,
    stateDir: () => checkStateDir(state),
    loadavg: () => [load, load, load],
    busyCores: () => null, // the machine as given: not this machine's busy cores
    cpus: () => cpus,
    memory: () => ({ total: 64 * GIB, available: 48 * GIB }),
    env: () => env,
    out: (text) => (out += text),
    err: (text) => (err += text),
    ...system,
  })
  return { code, out, err, lines: out.split('\n').filter(Boolean) }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, what, limit = 60_000) {
  const end = Date.now() + limit
  for (;;) {
    if (await test()) return
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await sleep(50)
  }
}

/** A program that waits until `file` exists, then exits with `code`. */
const WAIT = 'const [f, c] = process.argv.slice(1); const t = setInterval(() => { if (require("fs").existsSync(f)) { clearInterval(t); process.exit(Number(c)) } }, 50)'
const waitFor = (file, code = 0) => [process.execPath, '-e', WAIT, file, String(code)]

/** Starts a node script as a person runs it: { child, done, output() }; output() is what it printed so far. */
function startNode(args, { cwd, env }) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  started.push(child)
  let output = ''
  child.stdout.on('data', (chunk) => (output += chunk))
  child.stderr.on('data', (chunk) => (output += chunk))
  // 'exit', not 'close': a command that outlives a killed parent keeps the pipes open
  const done = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  return { child, done, output: () => output }
}

const holdsFile = (state) => join(state, 'holds.jsonl')
const holdLines = (state) => (existsSync(holdsFile(state)) ? readFileSync(holdsFile(state), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [])

/** A hold line for a process, as addHold writes it. */
function holdFor(pid, what = 'suite', extra = {}) {
  const stat = readFileSync(`/proc/${pid}/stat`, 'latin1')
  const start = /\) \S+ (?:-?\d+ ){18}(\d+)/.exec(stat)[1] // field 22, the start time
  const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'latin1').trim()
  return { hold: randomUUID(), pid, bootId, start, what, since: Date.now(), ...extra }
}
const writeHolds = (state, lines) => writeFileSync(holdsFile(state), lines.map((line) => (typeof line === 'string' ? line : JSON.stringify(line))).join('\n') + '\n', { mode: 0o600 })

const LINUX = process.platform === 'linux'
/** CPUs for a test system that leaves the broker one CPU beside its reserve: one hold or lease fills it. From 1.8.0
 * (106.1 DW-7) the reserve of 4 is cut to a quarter of the CPUs, at least 1 and at most all but 1: 2 CPUs keep 1. */
const ONE_FREE = 2
/** The leases in a state folder (broker.mjs's files), as their JSON. */
const leasesIn = (state) =>
  existsSync(join(state, 'leases')) ? readdirSync(join(state, 'leases')).filter((name) => name.endsWith('.json')).map((name) => JSON.parse(readFileSync(join(state, 'leases', name), 'utf8'))) : []

// ── DW-11: never the real state folder ───────────────────────────────────────

describe('DW-11: the state folder of these tests', () => {
  it('refuses to start with a SAEN_STATE_DIR that is not under the temporary folder', () => {
    const real = join(homedir(), '.saen-kit')
    mkdirSync(join(HOME, '.saen-kit'), { recursive: true })
    expect(() => checkStateDir(join(HOME, '..'))).toThrow(/refused: SAEN_STATE_DIR/)
    expect(() => checkStateDir(tmpdir())).toThrow(/refused: SAEN_STATE_DIR/)
    if (!realpathSync(homedir()).startsWith(realpathSync(tmpdir()))) {
      expect(() => checkStateDir(existsSync(real) ? real : homedir())).toThrow(/refused: SAEN_STATE_DIR/)
    }
    expect(checkStateDir(newState())).toMatch(new RegExp(`^${realpathSync(tmpdir())}`))
  })
})

// ── DW-2, DW-10: the settings ────────────────────────────────────────────────

describe('DW-2: bad workers settings: exit 3, naming the key', () => {
  const cases = [
    ...[0, 9, 4.5, '4', null, true].map((v) => [{ max: v }, 'workers.max']),
    ...[0, -0.1, 1.01, '0.5'].map((v) => [{ maxLoad: v }, 'workers.maxLoad']),
    [{ maxx: 5 }, 'workers.maxx'],
    [[8], 'workers'],
  ]
  it.each(cases)('workers %j', async (value, key) => {
    const dir = repo({ workers: value })
    const r = await ask(dir, ['may-start', '--running', '0'])
    expect(r.code).toBe(3)
    expect(r.out).toBe('')
    expect(r.err).toContain(`${key}:`)
  })
})

describe('DW-10: HEAD\'s committed copy counts, not the file on disk', () => {
  it('workers.max 8 on disk but 4 at HEAD: --running 4 says no (workers.max is 4)', async () => {
    const dir = repo({ workers: { max: 4 } })
    writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ schemaVersion: 1, workers: { max: 8 } }))
    const r = await ask(dir, ['may-start', '--running', '4'])
    expect(r).toMatchObject({ code: 1, lines: ['no: 4 builders run; workers.max is 4'] })
  })
})

// ── DW-3, DW-4: the cap and the load ─────────────────────────────────────────

describe('DW-3: within four, and the cap (SAEN_BROKER=off: the rule without the broker)', () => {
  it('--running 0 to 3 with workers.max 4: yes, at a load of 10 per CPU and with a hold present', async () => {
    const dir = repo({ workers: { max: 4 } })
    const state = newState()
    writeHolds(state, [holdFor(process.pid, 'suite')])
    for (const n of [0, 1, 2, 3]) {
      expect(await ask(dir, ['may-start', '--running', String(n)], { env: OFF, state, load: 320, cpus: 32 })).toMatchObject({ code: 0, lines: ['yes: within four'] })
    }
    expect(await ask(dir, ['may-start', '--running', '4'], { env: OFF, state })).toMatchObject({ code: 1, lines: ['no: 4 builders run; workers.max is 4'] })
  })

  it('with no workers group the cap is 4', async () => {
    const dir = repo()
    expect(await ask(dir, ['may-start', '--running', '3'], { env: OFF })).toMatchObject({ code: 0, lines: ['yes: within four'] })
    expect(await ask(dir, ['may-start', '--running', '4'], { env: OFF })).toMatchObject({ code: 1, lines: ['no: 4 builders run; workers.max is 4'] })
  })

  it('workers.max 2: --running 1 says yes, --running 2 says no', async () => {
    const dir = repo({ workers: { max: 2 } })
    expect(await ask(dir, ['may-start', '--running', '1'], { env: OFF })).toMatchObject({ code: 0, lines: ['yes: within four'] })
    expect(await ask(dir, ['may-start', '--running', '2'], { env: OFF })).toMatchObject({ code: 1, lines: ['no: 2 builders run; workers.max is 2'] })
  })
})

describe('DW-4: above four, the load (SAEN_BROKER=off)', () => {
  it('workers.max 8, --running 4 to 7, no hold: 15.68 on 32 CPUs (0.49) says yes; 16 on 32 (0.50) says no', async () => {
    const dir = repo({ workers: { max: 8 } })
    for (const n of [4, 5, 6, 7]) {
      const yes = await ask(dir, ['may-start', '--running', String(n)], { env: OFF, load: 15.68 })
      expect(yes.code).toBe(0)
      expect(yes.lines).toEqual([`yes: builder ${n + 1} of 8; load 0.49 per CPU, under 0.5; no hold`])
      const no = await ask(dir, ['may-start', '--running', String(n)], { env: OFF, load: 16 })
      expect(no.code).toBe(1)
      expect(no.lines[0]).toMatch(/^no: /)
      expect(no.lines.slice(1)).toEqual(['load: 0.50 per CPU (16 on 32 CPUs), limit 0.5'])
    }
    expect(await ask(dir, ['may-start', '--running', '8'], { env: OFF, load: 0 })).toMatchObject({ code: 1, lines: ['no: 8 builders run; workers.max is 8'] })
  })

  it('workers.maxLoad 0.25: the limit follows', async () => {
    const dir = repo({ workers: { max: 8, maxLoad: 0.25 } })
    expect((await ask(dir, ['may-start', '--running', '4'], { env: OFF, load: 7.84 })).code).toBe(0)
    const no = await ask(dir, ['may-start', '--running', '4'], { env: OFF, load: 8 })
    expect(no.code).toBe(1)
    expect(no.lines.slice(1)).toEqual(['load: 0.25 per CPU (8 on 32 CPUs), limit 0.25'])
    expect((await ask(dir, ['may-start', '--running', '4'], { env: OFF, load: 15.68 })).lines[1]).toBe('load: 0.49 per CPU (15.68 on 32 CPUs), limit 0.25')
  })
})

// ── story 104.4 DW-1: may-start asks the broker ─────────────────────────────

/** Writes a lease (or, with `wait`, a run in line) of this process into a state folder, as broker.mjs does. */
function writeLease(state, { what = 'suite', cls = 'builder', cpu = 1, mem = 1, wait = false, needs = [] } = {}) {
  const me = holdFor(process.pid)
  const entry = { id: randomUUID(), pid: me.pid, bootId: me.bootId, start: me.start, class: cls, what }
  Object.assign(entry, wait ? { cpu: { min: cpu, max: cpu }, mem: { min: mem, max: mem }, arrival: Date.now() } : { cpu: { min: 1, max: cpu, grant: cpu }, mem: { min: 1, max: mem, grant: mem }, since: Date.now() })
  if (needs.length > 0) Object.assign(entry, { needs, quiet: [], changes: [] })
  mkdirSync(join(state, 'leases'), { recursive: true, mode: 0o700 })
  chmodSync(join(state, 'leases'), 0o700)
  writeFileSync(join(state, 'leases', `${entry.id}.${wait ? 'wait' : 'json'}`), JSON.stringify(entry), { mode: 0o600 })
  return entry
}

describe('104.4 DW-1: may-start asks the broker whether one more builder\'s minimum fits now', () => {
  const RUN = 'w0123456789ab-20261205T120000000-0123abcd'

  it('a free computer: yes at any count up to workers.max, naming what is free; the load lowers it', async () => {
    const dir = repo({ workers: { max: 8 } })
    for (const n of [0, 3, 4, 7]) {
      const r = await ask(dir, ['may-start', '--running', String(n)])
      expect(r).toMatchObject({ code: 0, lines: [`yes: builder ${n + 1} of 8; the broker has 28 CPUs and 40 GB free; a builder needs 1 CPU and 1 GB`] })
    }
    // 10 per CPU: the broker takes off at most half of the 28 CPUs beside the reserve
    // (kit 1.9.5: the cap is the load-average fallback; with busy cores readable the broker uses them, so none here)
    expect((await ask(dir, ['may-start', '--running', '4'], { load: 320, system: { busyCores: () => null } })).lines).toEqual(['yes: builder 5 of 8; the broker has 14 CPUs and 40 GB free; a builder needs 1 CPU and 1 GB'])
    expect(await ask(dir, ['may-start', '--running', '8'])).toMatchObject({ code: 1, lines: ['no: 8 builders run; workers.max is 8'] })
  })

  it.runIf(LINUX)('leases fill the CPUs: no, naming each lease and the runs in line; --own <a lease id> or <a full check run id> leaves that one out', async () => {
    const state = newState()
    const dir = repo({ workers: { max: 8 } })
    const suite = writeLease(state, { what: 'suite', cpu: 27 })
    expect((await ask(dir, ['may-start', '--running', '0'], { state })).code).toBe(0)
    writeLease(state, { what: RUN, cls: 'final', cpu: 1 })
    writeLease(state, { what: 'later', cls: 'nightly', cpu: 2, wait: true })
    const no = await ask(dir, ['may-start', '--running', '0'], { state })
    expect(no.code).toBe(1)
    expect(no.lines[0]).toMatch(/^no: the broker cannot give builder 1 its minimum \(1 CPU, 1 GB\) now: 0 CPUs and [\d.]+ GB free$/)
    expect(no.lines.slice(1).sort()).toEqual([`lease: builder 'suite', 27 CPUs, 1 GB, for 0 min`, `lease: final '${RUN}', 1 CPUs, 1 GB, for 0 min`, 'queue: 1 run waits'].sort())
    expect(await ask(dir, ['may-start', '--running', '0', '--own', suite.id], { state })).toMatchObject({ code: 0, lines: [expect.stringMatching(/^yes: builder 1 of 8; the broker has 27 CPUs and /)] })
    expect(await ask(dir, ['may-start', '--running', '0', '--own', RUN], { state })).toMatchObject({ code: 0, lines: [expect.stringMatching(/^yes: builder 1 of 8; the broker has 1 CPUs and /)] })
  })

  it('too little memory: no below 1 GB free beside the reserve and the grants', async () => {
    const dir = repo()
    const yes = await ask(dir, ['may-start', '--running', '0'], { system: { memory: () => ({ total: 64 * GIB, available: 9 * GIB }) } })
    expect(yes.lines).toEqual(['yes: builder 1 of 4; the broker has 28 CPUs and 1 GB free; a builder needs 1 CPU and 1 GB'])
    const no = await ask(dir, ['may-start', '--running', '0'], { system: { memory: () => ({ total: 64 * GIB, available: 8.5 * GIB }) } })
    expect(no).toMatchObject({ code: 1, lines: ['no: the broker cannot give builder 1 its minimum (1 CPU, 1 GB) now: 28 CPUs and 0.5 GB free'] })
  })

  it.runIf(LINUX)('a hold takes its CPU, and holds.jsonl that cannot be read safely still fails closed', async () => {
    const state = newState()
    const dir = repo()
    const hold = holdFor(process.pid, 'suite')
    writeHolds(state, [hold, '{not json'])
    const no = await ask(dir, ['may-start', '--running', '0'], { state, cpus: ONE_FREE })
    expect(no).toMatchObject({ code: 1, lines: [expect.stringMatching(/^no: .* now: 0 CPUs and /), `hold: suite, pid ${process.pid}, for 0 min`, 'bad lines skipped: 1'] })
    expect((await ask(dir, ['may-start', '--running', '0', '--own', hold.hold], { state, cpus: ONE_FREE })).code).toBe(0)
    const linked = newState()
    const elsewhere = join(temp(), 'holds.jsonl')
    writeFileSync(elsewhere, '', { mode: 0o600 })
    symlinkSync(elsewhere, holdsFile(linked))
    const closed = await ask(dir, ['may-start', '--running', '0'], { state: linked })
    expect(closed.code).toBe(1)
    expect(closed.lines.slice(1)).toEqual([expect.stringMatching(/^cannot tell: holds\.jsonl: .*symbolic link/)])
  })

  it.runIf(LINUX)('SAEN_BROKER=off: the rule without the broker decides, even with every CPU leased', async () => {
    const state = newState()
    writeLease(state, { cpu: 28 })
    const dir = repo()
    expect(await ask(dir, ['may-start', '--running', '0'], { state })).toMatchObject({ code: 1 })
    expect(await ask(dir, ['may-start', '--running', '0'], { state, env: OFF })).toMatchObject({ code: 0, err: '', lines: ['yes: within four'] })
  })

  it('break-it: a broker that throws, or that cannot read its settings or this computer: one line, then the rule without it', async () => {
    const dir = repo()
    const thrown = await ask(dir, ['may-start', '--running', '0'], { system: { loadavg: () => { throw new Error('a bug') } } }) // prettier-ignore
    expect(thrown).toMatchObject({ code: 0, err: 'workers: the broker cannot answer (a bug); the rule without it decides\n', lines: ['yes: within four'] })
    const unread = await ask(dir, ['may-start', '--running', '0'], { system: { memory: () => null } })
    expect(unread).toMatchObject({ code: 0, err: 'workers: the broker cannot answer (its settings or this computer cannot be read); the rule without it decides\n', lines: ['yes: within four'] })
    // R12: a reserve of more than the computer has is lowered, so the broker still answers. From 1.8.0 (106.1 DW-7)
    // it is lowered to a quarter of the memory (16 of 64 GB): 16 GB available leaves 0 GB free
    const lowered = await ask(repo({ broker: { reserveMemGb: 1000 } }), ['may-start', '--running', '0'], { system: { memory: () => ({ total: 64 * GIB, available: 16 * GIB }) } })
    expect(lowered).toMatchObject({ code: 1, err: '', lines: [expect.stringMatching(/^no: .* now: \d+ CPUs and 0 GB free$/)] })
  })
})

// ── story 106.6 DW-6: may-start sees the queue ──────────────────────────────

describe('106.6 DW-6: may-start says no while a more important run waits in the broker\'s queue', () => {
  it.runIf(LINUX)('a waiting release, final or builder run: no, naming how many wait ahead, with room free', async () => {
    const dir = repo({ workers: { max: 8 } })
    for (const cls of ['release', 'final', 'builder']) {
      const state = newState()
      writeLease(state, { what: 'first', cls, wait: true })
      expect(await ask(dir, ['may-start', '--running', '0'], { state })).toMatchObject({ code: 1, lines: ['no: 1 runs wait ahead'] })
      writeLease(state, { what: 'second', cls: 'builder', wait: true })
      expect(await ask(dir, ['may-start', '--running', '3'], { state })).toMatchObject({ code: 1, lines: ['no: 2 runs wait ahead'] })
    }
  })

  it.runIf(LINUX)('nightly waits do not count: yes, as before', async () => {
    const state = newState()
    const dir = repo()
    writeLease(state, { what: 'later', cls: 'nightly', wait: true })
    writeLease(state, { what: 'later too', cls: 'nightly', wait: true })
    const r = await ask(dir, ['may-start', '--running', '0'], { state })
    expect(r).toMatchObject({ code: 0, lines: [expect.stringMatching(/^yes: builder 1 of 4; the broker has 28 CPUs and /)] })
  })

  it.runIf(LINUX)('break-it: only the coordinator\'s own run waits (--own <its lease id> or <its full check run id>): yes, as 1.7.0', async () => {
    const state = newState()
    const dir = repo()
    const RUN = 'w0123456789ab-20261205T120000000-0123abcd'
    const own = writeLease(state, { what: RUN, cls: 'final', wait: true })
    expect((await ask(dir, ['may-start', '--running', '0'], { state })).lines).toEqual(['no: 1 runs wait ahead'])
    for (const id of [own.id, RUN]) {
      const r = await ask(dir, ['may-start', '--running', '0', '--own', id], { state })
      expect(r).toMatchObject({ code: 0, lines: [expect.stringMatching(/^yes: builder 1 of 4; the broker has 28 CPUs and /)] })
    }
  })

  it.runIf(LINUX)('SAEN_BROKER=off: the queue is not read; the rule without the broker decides', async () => {
    const state = newState()
    writeLease(state, { what: 'first', cls: 'final', wait: true })
    expect(await ask(repo(), ['may-start', '--running', '0'], { state, env: OFF })).toMatchObject({ code: 0, err: '', lines: ['yes: within four'] })
  })
})

describe('111.2 DW-1: only a waiting run that no name blocks comes before a builder', () => {
  it.runIf(LINUX)('runs wait for `stack`, which another run holds, with room free: yes', async () => {
    const [state, dir] = [newState(), repo()]
    writeLease(state, { what: 'holder', needs: ['stack'] })
    for (const cls of ['builder', 'final']) writeLease(state, { what: `waits ${cls}`, cls, wait: true, needs: ['stack'] })
    const r = await ask(dir, ['may-start', '--running', '1'], { state })
    expect(r).toMatchObject({ code: 0, lines: [expect.stringMatching(/^yes: builder 2 of 4; the broker has 27 CPUs and /)] })
  })
  it.runIf(LINUX)('a run that waits for CPUs counts, and is the only one counted', async () => {
    const [state, dir] = [newState(), repo()]
    writeLease(state, { what: 'holder', needs: ['stack'] })
    writeLease(state, { what: 'for the stack', wait: true, needs: ['stack'] })
    writeLease(state, { what: 'for CPUs', wait: true, cpu: 28 })
    expect(await ask(dir, ['may-start', '--running', '1'], { state })).toMatchObject({ code: 1, lines: ['no: 1 runs wait ahead'] })
  })
  it.runIf(LINUX)('a name that nobody holds blocks nobody: no', async () => {
    const state = newState()
    writeLease(state, { what: 'next', wait: true, needs: ['stack'] })
    expect(await ask(repo(), ['may-start', '--running', '1'], { state })).toMatchObject({ code: 1, lines: ['no: 1 runs wait ahead'] })
  })
  it.runIf(LINUX)('a queue of only nightly runs, blocked or not: yes', async () => {
    const state = newState()
    writeLease(state, { what: 'holder', needs: ['stack'] })
    writeLease(state, { what: 'night', cls: 'nightly', wait: true, needs: ['stack'] })
    writeLease(state, { what: 'night too', cls: 'nightly', wait: true })
    expect((await ask(repo(), ['may-start', '--running', '1'], { state })).code).toBe(0)
  })
})

// ── DW-5: a full check in another repo ──────────────────────────────────────

describe('DW-5: a real full check in a second repo holds a final lease (story 104.4)', () => {
  it.runIf(LINUX || process.platform === 'darwin')('no while it runs, naming its lease; yes with --own <its run id>; yes after full-check.mjs stop', async () => {
    const state = newState()
    const dir = repo({ workers: { max: 8 } })
    const release = join(temp(), 'release')
    // no reserve and no live caps in the full check's repo: the default reserve (4 CPUs, 8 GB) leaves a 2-CPU, 7 GB
    // runner no room for the final lease's 2 GB minimum, and the broker then refuses it
    const other = repo({ optIn: { agentLimits: true }, broker: { reserveCpu: 0, reserveMemGb: 0, caps: 'off' }, commands: { verifyPr: `node -e '${WAIT}' '${release}' 0` } })
    const env = envFor(state)
    const startRun = spawnSync(process.execPath, [join(KIT, 'full-check.mjs'), 'start'], { cwd: other, env, encoding: 'utf8', timeout: 60_000 })
    expect(startRun.status, startRun.stderr).toBe(0)
    const runId = /w[0-9a-f]{12}-\d{8}T\d{9}-[0-9a-f]{8}/.exec(startRun.stdout)[0]
    try {
      const [lease] = leasesIn(state)
      expect(lease).toMatchObject({ class: 'final', what: runId })
      // the broker here sees exactly the reserve and this lease's CPUs: none is left for a builder. From 1.8.0 (106.1
      // DW-7) the reserve of 4 is cut to a quarter of the CPUs (at least 1, at most all but 1), so 4 + grant is right
      // only for a grant of 12 or more: take the smallest machine whose room beside its reserve is the grant
      const cpus = Array.from({ length: 4 * lease.cpu.grant }, (_, i) => i + 2).find((c) => c - Math.min(4, Math.max(1, Math.floor(c / 4)), c - 1) === lease.cpu.grant)
      const no = await ask(dir, ['may-start', '--running', '4'], { state, cpus })
      expect(no.code).toBe(1)
      expect(no.lines[0]).toMatch(/^no: the broker cannot give builder 5 its minimum \(1 CPU, 1 GB\) now: 0 CPUs and [\d.]+ GB free$/)
      expect(no.lines.slice(1)).toEqual([`lease: final '${runId}', ${lease.cpu.grant} CPUs, ${Math.floor(lease.mem.grant * 10) / 10} GB, for 0 min`])
      expect(await ask(dir, ['may-start', '--running', '4', '--own', runId], { state, cpus })).toMatchObject({ code: 0 })
    } finally {
      const stopped = spawnSync(process.execPath, [join(KIT, 'full-check.mjs'), 'stop', '--run', runId], { cwd: other, env, encoding: 'utf8', timeout: 90_000 })
      expect(stopped.status, stopped.stdout + stopped.stderr).toBe(0)
      writeFileSync(release, '')
    }
    expect(leasesIn(state)).toEqual([])
    expect(await ask(dir, ['may-start', '--running', '4'], { state, cpus: ONE_FREE })).toMatchObject({ code: 0 })
  }, LONG)
})

// ── DW-6: a turn in another clone ────────────────────────────────────────────

describe('DW-6: turn.mjs holding a turn in another clone is a hold', () => {
  it('no naming turn x while it holds; a waiter adds no hold; yes after it ends; a holder killed with SIGKILL is stale', async () => {
    const state = newState()
    const dir = repo({ workers: { max: 8 } })
    const clone = repo({}, join(temp(), 'clone'))
    const env = envFor(state)
    const turn = join(KIT, 'turn.mjs')
    const [first, second, third] = [join(clone, '..', 'first'), join(clone, '..', 'second'), join(clone, '..', 'third')]

    const holder = startNode([turn, 'run', 'x', '--gap', '0', '--', ...waitFor(first)], { cwd: clone, env })
    await until(() => holdLines(state).length === 1, 'the hold of turn x')
    const no = await ask(dir, ['may-start', '--running', '4'], { state, cpus: ONE_FREE })
    expect(no.code).toBe(1)
    expect(no.lines.slice(1)).toEqual([`hold: turn x, pid ${holder.child.pid}, for 0 min`])

    const waiter = startNode([turn, 'run', 'x', '--gap', '0', '--', ...waitFor(second)], { cwd: clone, env })
    await until(() => /waiting for the turn x/.test(waiter.output()), 'the waiter to wait')
    expect(holdLines(state)).toHaveLength(1) // a waiter holds nothing
    waiter.child.kill('SIGTERM')
    expect((await waiter.done).code).toBe(143)
    expect(holdLines(state)).toHaveLength(1)

    writeFileSync(first, '')
    expect((await holder.done).code).toBe(0)
    expect(holdLines(state).map((line) => Object.keys(line)[0])).toEqual(['hold', 'released'])
    expect(await ask(dir, ['may-start', '--running', '4'], { state, cpus: ONE_FREE })).toMatchObject({ code: 0 })

    const killed = startNode([turn, 'run', 'x', '--gap', '0', '--', ...waitFor(third)], { cwd: clone, env })
    await until(() => holdLines(state).length === 3, 'the hold of the third run')
    expect((await ask(dir, ['may-start', '--running', '4'], { state, cpus: ONE_FREE })).code).toBe(1)
    killed.child.kill('SIGKILL')
    await killed.done
    expect(holdLines(state)).toHaveLength(3) // no release: the hold is stale by its process's identity
    expect(await ask(dir, ['may-start', '--running', '4'], { state, cpus: ONE_FREE })).toMatchObject({ code: 0 })
    writeFileSync(third, '') // the command it started outlives it, as turn.mjs says
  }, LONG)
})

// ── DW-7: workers.mjs hold ───────────────────────────────────────────────────

describe('DW-7: workers.mjs hold', () => {
  it('while it runs, may-start says no naming suite; the command\'s code comes back; no argument is stored', async () => {
    const state = newState()
    const dir = repo({ workers: { max: 8 } })
    const go = join(temp(), 'go')
    const marker = `marker-${randomUUID()}`
    const run = startNode([SCRIPT, 'hold', '--what', 'suite', '--', ...waitFor(go, 3), marker], { cwd: dir, env: envFor(state) })
    await until(() => holdLines(state).length === 1, 'the hold')
    const id = holdLines(state)[0].hold
    expect(id).toMatch(UUID)
    await until(() => run.output().includes(`workers: hold ${id}`), 'the printed id')
    const no = await ask(dir, ['may-start', '--running', '4'], { state, cpus: ONE_FREE })
    expect(no.code).toBe(1)
    expect(no.lines.slice(1)).toEqual([`hold: suite, pid ${run.child.pid}, for 0 min`])
    expect(await ask(dir, ['may-start', '--running', '4', '--own', id], { state, cpus: ONE_FREE })).toMatchObject({ code: 0 })
    writeFileSync(go, '')
    expect((await run.done).code).toBe(3)
    expect(holdLines(state)).toEqual([expect.objectContaining({ hold: id, what: 'suite' }), { released: id }])
    expect(readFileSync(holdsFile(state), 'utf8')).not.toContain(marker)
    expect(readFileSync(holdsFile(state), 'utf8')).not.toContain(go)
    expect(await ask(dir, ['may-start', '--running', '4'], { state, cpus: ONE_FREE })).toMatchObject({ code: 0 })
  }, LONG)

  it('exit 0 comes back, and `a run` is the label when --what is not given', async () => {
    const state = newState()
    const r = spawnSync(process.execPath, [SCRIPT, 'hold', '--', process.execPath, '-e', 'process.exit(0)'], { cwd: HOME, env: envFor(state), encoding: 'utf8', timeout: 60_000 })
    expect(r.status).toBe(0)
    expect(holdLines(state)[0].what).toBe('a run')
  })

  it('SIGTERM to hold reaches the command, a released line is written, and the code is 128 + 15', async () => {
    const state = newState()
    const go = join(temp(), 'never')
    const run = startNode([SCRIPT, 'hold', '--what', 'suite', '--', ...waitFor(go)], { cwd: HOME, env: envFor(state) })
    await until(() => holdLines(state).length === 1, 'the hold')
    await sleep(200) // the command has started once the hold is written; give node time to set its handlers
    run.child.kill('SIGTERM')
    expect((await run.done).code).toBe(143)
    const lines = holdLines(state)
    expect(lines).toEqual([expect.objectContaining({ what: 'suite' }), { released: lines[0].hold }])
  }, LONG)

  it('an argument $(touch x) reaches no shell: no file x is made', async () => {
    const state = newState()
    const cwd = temp()
    const r = spawnSync(process.execPath, [SCRIPT, 'hold', '--', process.execPath, '-e', 'process.exit(0)', '$(touch x)', '`touch y`'], { cwd, env: envFor(state), encoding: 'utf8', timeout: 60_000 })
    expect(r.status).toBe(0)
    expect(readdirSync(cwd)).toEqual([])
    expect(readFileSync(holdsFile(state), 'utf8')).not.toContain('touch')
  })

  it('a command that cannot be found: 127, and the hold is released', () => {
    const state = newState()
    const r = spawnSync(process.execPath, [SCRIPT, 'hold', '--', join(HOME, 'no-such-program')], { cwd: HOME, env: envFor(state), encoding: 'utf8', timeout: 60_000 })
    expect(r.status).toBe(127)
    expect(r.stderr).not.toContain('no-such-program')
    expect(holdLines(state).map((line) => Object.keys(line)[0])).toEqual(['hold', 'released'])
  })

  it('a state folder it cannot write: the command still runs, with one line on stderr', () => {
    const state = newState()
    chmodSync(state, 0o500)
    try {
      const r = spawnSync(process.execPath, [SCRIPT, 'hold', '--', process.execPath, '-e', 'process.exit(4)'], { cwd: HOME, env: envFor(state), encoding: 'utf8', timeout: 60_000 })
      expect(r.status).toBe(4)
      expect(r.stderr).toMatch(/^workers: the machine-wide hold could not be written: /m)
    } finally {
      chmodSync(state, 0o700)
    }
  })
})

// ── DW-8: fails closed above four ────────────────────────────────────────────

describe('DW-8: above four it fails closed (SAEN_BROKER=off)', () => {
  const quiet = async (state, extra = {}) => ask(repo({ workers: { max: 8 } }), ['may-start', '--running', '4'], { state, env: OFF, ...extra })

  it('holds.jsonl a symbolic link: cannot tell', async () => {
    const state = newState()
    const elsewhere = join(temp(), 'holds.jsonl')
    writeFileSync(elsewhere, '', { mode: 0o600 })
    symlinkSync(elsewhere, holdsFile(state))
    const r = await quiet(state)
    expect(r.code).toBe(1)
    expect(r.lines.slice(1)).toEqual([expect.stringMatching(/^cannot tell: holds\.jsonl: .*symbolic link/)])
  })

  it('holds.jsonl with mode 0644: cannot tell', async () => {
    const state = newState()
    writeHolds(state, [])
    chmodSync(holdsFile(state), 0o644)
    const r = await quiet(state)
    expect(r.code).toBe(1)
    expect(r.lines.slice(1)).toEqual([expect.stringMatching(/^cannot tell: holds\.jsonl: .*looser mode/)])
  })

  it('holds.jsonl of another user: cannot tell (the test system reads this user as another one)', async () => {
    // A test cannot make a file of another user; run-ledger.mjs's own check refuses it, so a system whose uid is
    // not the file's owner reaches the same check.
    const state = newState()
    writeHolds(state, [])
    const r = await quiet(state, { system: { uid: process.getuid() + 1 } })
    expect(r.code).toBe(1)
    expect(r.lines.slice(1).some((line) => /^cannot tell: .*another user/.test(line))).toBe(true)
  })

  it.runIf(LINUX)('a hold whose process cannot be read: cannot tell', async () => {
    const state = newState()
    const hold = holdFor(process.pid, 'suite')
    writeHolds(state, [hold])
    const readFile = (path) => {
      if (path === `/proc/${process.pid}/stat`) throw Object.assign(new Error('permission denied'), { code: 'EACCES' })
      return readFileSync(path)
    }
    const r = await quiet(state, { system: { readFile } })
    expect(r.code).toBe(1)
    expect(r.lines.slice(1)).toEqual([`cannot tell: the process of the hold suite (pid ${process.pid}) cannot be read`])
  })

  it('a full-check run that cannot be read: cannot tell', async () => {
    const state = newState()
    mkdirSync(join(state, 'checks', 'a'.repeat(64), 'w0123456789ab-20261204T223000000-0123abcd'), { recursive: true, mode: 0o700 })
    chmodSync(join(state, 'checks'), 0o700)
    chmodSync(join(state, 'checks', 'a'.repeat(64)), 0o700)
    const r = await quiet(state)
    expect(r.code).toBe(1)
    expect(r.lines.slice(1)).toEqual(['cannot tell: full check, repo aaaaaaaaaaaa, run w0123456789ab-20261204T223000000-0123abcd: it cannot be read'])
  })

  it('a line that is not JSON: bad lines skipped: 1, and with nothing else, yes', async () => {
    const state = newState()
    writeHolds(state, ['{not json'])
    const r = await quiet(state)
    expect(r.code).toBe(0)
    expect(r.lines.slice(1)).toEqual(['bad lines skipped: 1'])
  })

  it('a hold of a process that is gone, or whose PID now has another start time, is stale', async () => {
    const state = newState()
    const gone = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' })
    const own = holdFor(process.pid, 'reused', { start: '1' })
    writeHolds(state, [{ ...holdFor(process.pid, 'x'), pid: Number(gone.stdout.trim()) }, own])
    const r = await quiet(state)
    expect(r).toMatchObject({ code: 0, lines: [expect.stringMatching(/^yes: /)] })
  })
})

// ── DW-9: bad arguments ──────────────────────────────────────────────────────

describe('DW-9: bad arguments: exit 2 and nothing written', () => {
  const cases = [
    ['may-start'],
    ['may-start', '--running'],
    ['may-start', '--running', '-1'],
    ['may-start', '--running', '4.5'],
    ['may-start', '--running', '65'],
    ['may-start', '--running', '3;x'],
    ['may-start', '--running', '01'],
    ['may-start', '--running', '4', '--own', 'not-a-run'],
    ['may-start', '--running', '4', '--own'],
    ['may-start', '--running', '4', '--other', 'x'],
    ['start'],
    [],
    ['hold'],
    ['hold', process.execPath],
    ['hold', '--'],
    ['hold', '--what', 'a/b', '--', process.execPath],
    ['hold', '--what', '', '--', process.execPath],
    ['hold', '--what', 'x'.repeat(65), '--', process.execPath],
  ]
  it.each(cases)('%j', async (...args) => {
    const state = newState()
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: repo(), env: envFor(state), encoding: 'utf8', timeout: 60_000 })
    expect(r.status).toBe(2)
    expect(r.stdout).toBe('')
    expect(r.stderr).toMatch(/^workers: the arguments are missing, unknown or badly shaped\n/)
    expect(readdirSync(state)).toEqual([])
  })

  it('a system that is neither Linux nor macOS: exit 3, for both commands', async () => {
    const dir = repo()
    for (const args of [['may-start', '--running', '0'], ['hold', '--', process.execPath, '-e', '0']]) {
      const state = newState()
      const r = await ask(dir, args, { state, system: { platform: 'win32' } })
      expect(r.code).toBe(3)
      expect(readdirSync(state)).toEqual([])
    }
  })
})

// ── DW-12, DW-15: the local gate ─────────────────────────────────────────────

describe('DW-12, DW-15: local-gate.mjs verify is a hold', () => {
  it('no with a hold: local gate verify line while verify runs; yes with --own <the printed id>; yes after', async () => {
    const state = newState()
    const dir = repo({ workers: { max: 8 } })
    const go = join(temp(), 'go')
    const gate = repo({ optIn: { localGate: true }, commands: { verifyPr: `node -e '${WAIT}' '${go}' 0` } }, join(temp(), 'gate'))
    const run = startNode([join(KIT, 'local-gate.mjs'), 'verify'], { cwd: gate, env: envFor(state) })
    await until(() => /local-gate: machine-wide hold [0-9a-f-]{36}/.test(run.output()), 'the printed hold id')
    const id = /local-gate: machine-wide hold ([0-9a-f-]{36})/.exec(run.output())[1]
    const no = await ask(dir, ['may-start', '--running', '4'], { state, cpus: ONE_FREE })
    expect(no.code).toBe(1)
    expect(no.lines.slice(1)).toEqual([`hold: local gate verify, pid ${run.child.pid}, for 0 min`])
    expect(await ask(dir, ['may-start', '--running', '4', '--own', id], { state, cpus: ONE_FREE })).toMatchObject({ code: 0 })
    writeFileSync(go, '')
    expect((await run.done).code).toBe(0)
    expect(holdLines(state)).toEqual([expect.objectContaining({ hold: id, what: 'local gate verify' }), { released: id }])
    expect(await ask(dir, ['may-start', '--running', '4'], { state, cpus: ONE_FREE })).toMatchObject({ code: 0 })
  }, LONG)
})

// ── DW-13: the shape of the script ───────────────────────────────────────────

describe('DW-13: imports, no shell, size', () => {
  const text = () => readFileSync(SCRIPT, 'utf8')
  it('imports only node: modules, ./opt-in.mjs, ./run-ledger.mjs, ./full-check.mjs, ./broker.mjs and ./broker-names.mjs (111.2)', () => {
    const from = [...text().matchAll(/^import .* from '([^']+)'$/gm)].map((m) => m[1])
    expect(from.length).toBeGreaterThan(0)
    for (const name of from) expect(name).toMatch(/^(?:node:[a-z_/]+|\.\/opt-in\.mjs|\.\/run-ledger\.mjs|\.\/full-check\.mjs|\.\/broker\.mjs|\.\/broker-names\.mjs)$/)
  })
  it('runs no shell', () => {
    expect(text()).not.toMatch(/shell: true|\/bin\/bash|execSync/)
  })
  it('turn.mjs and local-gate.mjs take only addHold and releaseHold from it', () => {
    for (const name of ['turn.mjs', 'local-gate.mjs']) {
      const lines = readFileSync(join(KIT, name), 'utf8').split('\n').filter((line) => line.includes("'./workers.mjs'"))
      expect(lines.length, name).toBe(1)
      expect(lines[0], name).toMatch(/\{ addHold, releaseHold \}/)
    }
  })
  it('at most 500 lines and 40,960 bytes', () => {
    expect(text().split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text())).toBeLessThanOrEqual(40_960)
  })
  it('importing it runs nothing', () => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pathToFileURL(SCRIPT).href)}).then((m) => console.log(Object.keys(m).sort().join(',')))`], {
      cwd: HOME,
      env: envFor(newState()),
      encoding: 'utf8',
    })
    expect(r.stdout.trim()).toBe('SYSTEM,addHold,main,releaseHold')
    expect(r.stderr).toBe('')
  })
})
