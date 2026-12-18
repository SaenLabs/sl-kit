/**
 * process-kit-broker-shared.test.mjs — story 113.7, its follow-up: broker.shared (DW-5d), `broker.mjs run --stacks <n>`
 * (DW-2, review M2), no quiet grant while a pool stack starts or stops (review M3), one lock for the lease ports and the
 * stack ports (review L1) and broker.portBlock (DW-5c).
 *
 * The broker tests run main in this process with a test system, as process-kit-broker-ports.test.mjs does: its own
 * state folder (a new folder under the temporary folder, never the real broker state), CPUs, memory and settings, fake
 * children, live caps off and no docker watch. Where a pool is needed, the real broker-stacks.mjs is loaded through a
 * one-line module that gives it a fixed memory figure; its stack commands are `true <name>`, run by bash. The pool tests
 * call broker-stacks.mjs with a test system whose runner records the command texts and starts nothing. No test starts a
 * container or signals a process it did not start.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = join(SAEN, 'broker.mjs')
const GIB = 1024 ** 3
const T = (k) => Array.from({ length: k }, (_, i) => `t${i + 1}`)
const STACK_COMMANDS = { stackUp: 'true up {stack}', stackDown: 'true down {stack}', stackReset: 'true reset {stack}' }

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix = 'kit-broker-shared-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const HOME = temp('kit-broker-shared-home-')
const BASE_ENV = { PATH: process.env.PATH ?? '', HOME, TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, what, limit = 30_000) {
  const end = Date.now() + limit
  for (;;) {
    if (await test()) return
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await sleep(10)
  }
}

let broker
let NAMES
let stacks
beforeAll(async () => {
  broker = await import(pathToFileURL(SCRIPT).href)
  NAMES = await import(pathToFileURL(join(SAEN, 'broker-names.mjs')).href)
  stacks = await import(pathToFileURL(join(SAEN, 'broker-stacks.mjs')).href)
})

let nextPid = 2_147_200_000 // above any real PID: a signal to its group reaches no process
function fakeChild() {
  const child = new EventEmitter()
  Object.assign(child, { pid: nextPid++, exitCode: null, signalCode: null })
  child.kill = () => {}
  child.end = (code) => (Object.assign(child, { exitCode: code }), child.emit('exit', code, null))
  return child
}
const NET_HEAD = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n'
const NETSTAT_HEAD = 'Active Internet connections (including servers)\nProto Recv-Q Send-Q  Local Address          Foreign Address        (state)\n'
const settingsWith = (broker_ = {}, commands = {}) => ({ workers: { max: 4, maxLoad: 0.5 }, commands, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off', ports: '40000-40999', ...broker_ } })
/** A test system: 10 CPUs (room 8), no load, 64 GB, fake children, no optional module unless `here` holds one. */
function lab({ state = temp('kit-broker-shared-state-'), settings = settingsWith(), env = {}, here = temp('kit-broker-shared-here-'), repo = {} } = {}) {
  const l = { state, out: '', err: '', spawned: [] }
  l.system = {
    ...broker.SYSTEM,
    cwd: () => HOME, stateDir: () => state, cpus: () => 10, loadavg: () => [0, 0, 0], busyCores: () => null,
    memory: () => ({ total: 64 * GIB, available: 32 * GIB }), memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings }), env: () => ({ ...BASE_ENV, ...env }),
    here: () => here, repo: () => repo, loadWatch: () => null, // no docker watch
    readFile: (path) => (/\/net\/(?:tcp|udp)6?$/.test(path) ? Buffer.from(NET_HEAD) : broker.SYSTEM.readFile(path)), // nothing listens
    tool: (program, args) => (program === '/usr/sbin/netstat' ? { status: 0, text: NETSTAT_HEAD } : broker.SYSTEM.tool(program, args)),
    out: (text) => (l.out += text), err: (text) => (l.err += text), onSignals: () => () => {},
    spawn: (program, args, envOf) => {
      const child = fakeChild()
      l.spawned.push({ program, args, env: envOf, child })
      return child
    },
  }
  l.run = (args) => broker.main(args, l.system)
  return l
}
const runFake = (l, ...args) => l.run(['run', ...args, '--', 'node', 'x'])
const leasesDir = (state) => join(state, 'leases')
const entries = (state, ext) => (existsSync(leasesDir(state)) ? readdirSync(leasesDir(state)).filter((n) => n.endsWith(ext)) : [])
const leaseFiles = (state) => entries(state, '.json').map((n) => JSON.parse(readFileSync(join(leasesDir(state), n), 'utf8')))
const events = (state) => (existsSync(join(leasesDir(state), 'events.jsonl')) ? readFileSync(join(leasesDir(state), 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)) : [])
function idOf(pid) {
  const found = broker.SYSTEM.identity(pid)
  if (found.is !== 'running') throw new Error(`process ${pid} cannot be read`)
  return { pid, bootId: found.bootId, start: found.start }
}
/** A live lease of this test process. */
function writeLease(state, more = {}) {
  mkdirSync(leasesDir(state), { recursive: true, mode: 0o700 })
  const id = randomUUID()
  const lease = { id, ...idOf(process.pid), class: 'builder', what: 'outer', cpu: { min: 1, max: 2, grant: 2 }, mem: { min: 1, max: 1, grant: 1 }, since: Date.now(), ...more }
  writeFileSync(join(leasesDir(state), `${id}.json`), JSON.stringify(lease), { mode: 0o600 })
  return id
}
/** A folder holding broker-stacks.mjs: the real one, with a fixed memory figure (32 of 64 GB free). */
function realStacks() {
  const dir = temp('kit-broker-shared-mod-')
  const real = JSON.stringify(pathToFileURL(join(SAEN, 'broker-stacks.mjs')).href)
  writeFileSync(join(dir, 'broker-stacks.mjs'), `import * as real from ${real}\nexport * from ${real}\nexport const SYSTEM = Object.freeze({ ...real.SYSTEM, memory: () => ({ total: 64 * 1024 ** 3, available: 32 * 1024 ** 3 }) })\n`)
  return dir
}
const POOL_FILE = 'acme-shared-0123456789abcdef.json'
/** Writes a pool file with one stack t1 in `state`, its `by` this test process. */
function writePool(state, stackState) {
  mkdirSync(join(state, 'stacks'), { recursive: true, mode: 0o700 })
  const pool = { repo: 'acme/shared', commands: STACK_COMMANDS, limits: {}, sizes: [], stacks: [{ n: 1, name: 't1', state: stackState, worktree: HOME, since: 0, by: idOf(process.pid) }] }
  const draft = join(state, 'stacks', `.${randomUUID()}`)
  writeFileSync(draft, JSON.stringify(pool), { mode: 0o600 })
  renameSync(draft, join(state, 'stacks', POOL_FILE))
}

// ── DW-5d: broker.shared ──────────────────────────────────────────────────────────────────────────────────────────
describe('113.7 DW-5d: a service that is one by design is never a lock; its users are counted', () => {
  it('parseNames moves a needed shared name to uses, never stack, and leaves the rest', () => {
    expect(NAMES.parseNames({ needs: 'gpu,db', quiet: 'docker', shared: ['gpu'] })).toEqual({ needs: ['db'], quiet: ['docker'], changes: [], uses: ['gpu'], machineWide: true }) // 116.6: docker named, a shared service
    expect(NAMES.parseNames({ needs: ['gpu'], shared: ['gpu'] })).toEqual({ needs: [], quiet: [], changes: [], uses: ['gpu'] })
    expect(NAMES.parseNames({ needs: 'stack', shared: ['stack'] })).toEqual({ needs: ['stack'], quiet: [], changes: [] })
    expect(NAMES.parseNames({ needs: 'db', shared: ['gpu'] })).toEqual({ needs: ['db'], quiet: [], changes: [] })
    expect(NAMES.parseNames({ shared: ['gpu'] })).toEqual({})
  })

  it('two runs that need a shared name run at once; the leases, status and grant and end events count its users', async () => {
    const l = lab({ settings: settingsWith({ shared: ['gpu'] }) })
    const a = runFake(l, '--needs', 'gpu', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A starts')
    const b = runFake(l, '--needs', 'gpu', '--what', 'B')
    await until(() => l.spawned.length === 2, 'B starts beside A')
    expect(entries(l.state, '.wait')).toEqual([])
    for (const lease of leaseFiles(l.state)) expect(lease).toMatchObject({ needs: [], uses: ['gpu'] })
    expect(await l.run(['status'])).toBe(0)
    expect(l.out).toContain('shared: gpu 2 users')
    expect(l.out).toMatch(/ {2}gpu {2}uses {2}builder {2}'A'/)
    l.spawned[0].child.end(0)
    l.spawned[1].child.end(0)
    expect(await Promise.all([a, b])).toEqual([0, 0])
    const got = events(l.state)
    expect(got.filter((x) => x.type === 'grant').map((x) => [x.what, x.shared])).toEqual([['A', { gpu: 1 }], ['B', { gpu: 2 }]])
    expect(got.filter((x) => x.type === 'end').map((x) => x.shared)).toEqual([{ gpu: 1 }, { gpu: 2 }])
  })

  it('the same name not in broker.shared is still a lock: the second run waits for the first', async () => {
    const l = lab()
    const a = runFake(l, '--needs', 'gpu', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A starts')
    const b = runFake(l, '--needs', 'gpu', '--what', 'B')
    await until(() => l.err.includes("broker: builder 'B' waits 0 min: gpu held by builder 'A'"), 'B waits')
    expect(l.spawned).toHaveLength(1)
    l.spawned[0].child.end(0)
    await until(() => l.spawned.length === 2, 'B starts after A')
    l.spawned[1].child.end(0)
    expect(await Promise.all([a, b])).toEqual([0, 0])
    expect(events(l.state).find((x) => x.type === 'grant')).not.toHaveProperty('shared')
  })

  it('inside a lease that uses the name, a run that needs it runs within the grant', async () => {
    const l = lab({ settings: settingsWith({ shared: ['gpu'] }) })
    const id = writeLease(l.state, { needs: [], quiet: [], changes: [], uses: ['gpu'] })
    const inner = lab({ state: l.state, env: { SAEN_LEASE: id }, settings: settingsWith({ shared: ['gpu'] }) })
    const done = runFake(inner, '--needs', 'gpu')
    await until(() => inner.spawned.length === 1, 'the inner start')
    expect(inner.err).toContain(`broker: inside lease ${id}, running within its grant`)
    inner.spawned[0].child.end(0)
    expect(await done).toBe(0)
    const outerWithout = writeLease(l.state, { needs: [], quiet: [], changes: [] })
    const refused = lab({ state: l.state, env: { SAEN_LEASE: outerWithout } })
    expect(await runFake(refused, '--needs', 'gpu')).toBe(2)
    expect(refused.err).toContain(`inside lease ${outerWithout}, which does not hold --needs gpu`)
  })
})

// ── DW-2 and review M2: --stacks <n> ──────────────────────────────────────────────────────────────────────────────
describe('113.7 DW-2, review M2: a run asks for N stacks with --stacks <n> and gets each one\'s id and name', () => {
  it('--stacks 3 --needs stack: three pool stacks together, in the variables, the lease and status; all given back', async () => {
    const worktree = temp('kit-broker-shared-wt-')
    const settings = settingsWith({ stacks: { names: T(8) } }, STACK_COMMANDS)
    const l = lab({ here: realStacks(), repo: { repo: 'acme/shared', worktree }, settings })
    const done = runFake(l, '--needs', 'stack', '--stacks', '3', '--what', 'full')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env).toMatchObject({ SAEN_STACK_ID: '1', SAEN_STACK_NAME: 't1', SAEN_STACK_IDS: '1,2,3', SAEN_STACK_NAMES: 't1,t2,t3' })
    expect(leaseFiles(l.state)[0]).toMatchObject({ stackCount: 3, stack: 1, stacks: [1, 2, 3] })
    expect(await l.run(['status'])).toBe(0)
    expect(l.out).toMatch(/'full' .* stacks 1,2,3 /)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    const pool = JSON.parse(readFileSync(join(l.state, 'stacks', readdirSync(join(l.state, 'stacks')).find((n) => n.endsWith('.json'))), 'utf8'))
    expect(pool.stacks.map((one) => [one.name, one.state])).toEqual([['t1', 'free'], ['t2', 'free'], ['t3', 'free']])
  })

  it('one stack: SAEN_STACK_NAME is its name, and the lists hold it alone', async () => {
    const worktree = temp('kit-broker-shared-wt-')
    const l = lab({ here: realStacks(), repo: { repo: 'acme/one', worktree }, settings: settingsWith({}, STACK_COMMANDS) })
    const done = runFake(l, '--needs', 'stack')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env).toMatchObject({ SAEN_STACK_ID: '1', SAEN_STACK_NAME: '1', SAEN_STACK_IDS: '1', SAEN_STACK_NAMES: '1' })
    expect(leaseFiles(l.state)[0]).not.toHaveProperty('stackCount')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it.each([
    ['without --needs stack', ['--stacks', '2'], '--stacks <n> needs --needs stack'],
    ['0', ['--needs', 'stack', '--stacks', '0'], 'the arguments are missing'],
    ['65', ['--needs', 'stack', '--stacks', '65'], 'the arguments are missing'],
    ['a word', ['--needs', 'stack', '--stacks', 'all'], 'the arguments are missing'],
  ])('--stacks %s is usage, exit 2, before anything', async (_what, args, text) => {
    const l = lab()
    expect(await runFake(l, ...args)).toBe(2)
    expect(l.err).toContain(text)
    expect(l.err).toContain('[--stacks <n>]')
    expect(l.spawned).toEqual([])
    expect(existsSync(leasesDir(l.state))).toBe(false)
  })
})

// ── review M3: no quiet grant while a stack starts or stops ───────────────────────────────────────────────────────
describe('113.7 review M3: no --quiet docker run starts while a pool stack starts or stops', () => {
  it('a quiet run waits with the reason and is passed over; it starts once the stack is up', async () => {
    const l = lab({ here: realStacks() })
    writePool(l.state, 'starting')
    const quiet = runFake(l, '--quiet', 'docker', '--what', 'Q')
    await until(() => l.err.includes("broker: builder 'Q' waits 0 min: stack t1 is starting; a --quiet docker run starts after it (queue 1)"), 'Q waits')
    const plain = runFake(l, '--what', 'P') // behind Q in the queue, but Q is passed over
    await until(() => l.spawned.length === 1, 'P starts')
    expect(leaseFiles(l.state).map((one) => one.what)).toEqual(['P'])
    writePool(l.state, 'free')
    await until(() => l.spawned.length === 2, 'Q starts')
    for (const one of l.spawned) one.child.end(0)
    expect(await Promise.all([quiet, plain])).toEqual([0, 0])
  })

  it('a stopping stack holds a quiet run too; one whose process is gone does not', async () => {
    const l = lab({ here: realStacks() })
    writePool(l.state, 'stopping')
    const quiet = runFake(l, '--quiet', 'docker', '--what', 'Q')
    await until(() => l.err.includes('stack t1 is stopping; a --quiet docker run starts after it'), 'Q waits')
    expect(l.spawned).toEqual([])
    const file = join(l.state, 'stacks', POOL_FILE)
    const pool = JSON.parse(readFileSync(file, 'utf8'))
    pool.stacks[0].by = { pid: spawnSync('true').pid, bootId: 'x', start: 'x' } // its process ended
    writeFileSync(file, JSON.stringify(pool), { mode: 0o600 })
    await until(() => l.spawned.length === 1, 'Q starts')
    l.spawned[0].child.end(0)
    expect(await quiet).toBe(0)
  })

  it('moving: the stack that starts or stops, of any pool; null when none or its process is gone', () => {
    const state = temp('kit-broker-shared-state-')
    const system = { stateDir: () => state }
    expect(stacks.moving(system)).toBeNull()
    writePool(state, 'starting')
    expect(stacks.moving(system)).toEqual({ name: 't1', state: 'starting', repo: 'acme/shared' })
    writePool(state, 'busy')
    expect(stacks.moving(system)).toBeNull()
  })
})

// ── the pool: quiet runs (M3) and the one lock (L1) ───────────────────────────────────────────────────────────────
/** A pool test world: its own state folder, live pids, memory and a runner that records texts and starts nothing. */
function world() {
  const state = temp('kit-broker-shared-pool-')
  const w = { state, calls: [], live: new Set([4242]), wt: temp('kit-broker-shared-wt-'), available: 40, now: Date.parse('2026-12-17T08:00:00Z') }
  w.system = {
    pid: 4242, uid: process.getuid(), stateDir: () => state, home: () => state,
    identity: (pid) => (w.live.has(pid) ? { is: 'running', pid, bootId: 'boot', start: `s${pid}` } : { is: 'gone' }),
    memory: () => ({ total: 64 * GIB, available: w.available * GIB }), wall: () => w.now, sleep,
    env: () => ({ PATH: '/usr/bin' }), err: () => {}, log: () => {}, worktrees: () => [w.wt],
    run: async (text) => (w.calls.push(text), 0),
  }
  w.settings = (more = {}) => ({ commands: STACK_COMMANDS, broker: { reserveMemGb: 0, ...more } })
  let next = 10_000
  w.lease = (more = {}, kind = 'json') => {
    const one = { id: randomUUID(), pid: (next += 1), bootId: 'boot', class: 'builder', what: 'e2e', needs: ['stack'], repo: 'acme/site', worktree: w.wt, ...more }
    w.live.add(one.pid)
    one.start = `s${one.pid}`
    mkdirSync(join(state, 'leases'), { recursive: true, mode: 0o700 })
    writeFileSync(join(state, 'leases', `${one.id}.${kind}`), JSON.stringify(one), { mode: 0o600 })
    return one
  }
  return w
}

describe('113.7 review M3: a quiet run that is granted but not yet running still holds stack starts', () => {
  it('a quiet lease that needs no stack holds a start before its command runs; one still taking its stack does not', async () => {
    const w = world()
    const browser = w.lease({ needs: [], quiet: ['docker'], what: 'browser run' }) // granted, no pgid yet
    expect(await stacks.take(w.lease(), w.settings(), w.system)).toEqual({ wait: "stack: a start waits for builder 'browser run' (--quiet docker)" })
    expect(w.calls).toEqual([])
    w.live.delete(browser.pid)
    const taker = w.lease({ quiet: ['docker'], what: 'taker' }) // quiet, still taking its own stack: not counted (review H1)
    expect(await stacks.take(w.lease(), w.settings(), w.system)).toEqual({ stack: 1 })
    expect(await stacks.take(taker, w.settings(), w.system)).toEqual({ stack: 2 })
    const holding = w.lease({ quiet: ['docker'], what: 'holder', stack: 2 }) // took its stack: counted
    expect(await stacks.take(w.lease(), w.settings(), w.system)).toEqual({ wait: "stack: a start waits for builder 'holder' (--quiet docker)" })
    w.live.delete(holding.pid)
  })
})

describe('113.7 review L1: the stack ports and the lease ports are picked under one lock', () => {
  const holdLeaseLock = (w) => {
    w.live.add(777)
    const lock = join(w.state, 'leases', '.lock')
    mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
    writeFileSync(lock, JSON.stringify({ pid: 777, bootId: 'boot', start: 's777', at: w.system.wall() }), { mode: 0o600 })
    return lock
  }
  it('with broker.stacks.ports, a held leases/.lock holds the stack\'s port pick back until it is gone', async () => {
    const w = world()
    const lock = holdLeaseLock(w)
    const taking = stacks.take(w.lease(), w.settings({ ports: '20000-20009', stacks: { ports: 2 } }), w.system)
    await sleep(300)
    expect(w.calls).toEqual([])
    expect(existsSync(join(w.state, 'stacks'))).toBe(true)
    rmSync(lock)
    expect(await taking).toEqual({ stack: 1 })
    expect(w.calls).toEqual(['true up 1'])
    expect(existsSync(lock)).toBe(false) // given back
  })
  it('review 113.7b L1: without stack ports too, every pool write (a start, a give, a sweep) waits for leases/.lock', async () => {
    const w = world()
    const one = w.lease()
    const lock = holdLeaseLock(w)
    const taking = stacks.take(one, w.settings(), w.system)
    await sleep(300)
    expect(w.calls).toEqual([])
    rmSync(lock)
    expect(await taking).toEqual({ stack: 1 })
    holdLeaseLock(w)
    const giving = stacks.give(one, w.system)
    await sleep(300)
    expect(w.calls).toEqual(['true up 1'])
    rmSync(lock)
    expect(await giving).toEqual({ stack: 1, act: 'free' })
    holdLeaseLock(w)
    let swept = false
    const sweeping = stacks.sweep(w.settings(), w.system).then(() => (swept = true))
    await sleep(300)
    expect(swept).toBe(false)
    rmSync(lock)
    await sweeping
  })
  it('withLock holds the lock until a promise of work settles', async () => {
    const dir = temp('kit-broker-shared-lock-')
    const me = { pid: process.pid, bootId: 'b', start: 's' }
    const system = { wall: () => Date.now(), sleep, err: () => {} }
    let seen = null
    await NAMES.withLock(dir, me, system, () => true, async () => {
      await sleep(50)
      seen = existsSync(join(dir, '.lock'))
    })
    expect(seen).toBe(true)
    expect(existsSync(join(dir, '.lock'))).toBe(false)
  })
})

// ── DW-5c: the port block ─────────────────────────────────────────────────────────────────────────────────────────
describe('113.7 DW-5c: every run gets its own port block; the block size is broker.portBlock (64)', () => {
  it('--ports block takes 64 ports when broker.portBlock is not set; two runs get blocks apart', async () => {
    const l = lab()
    const a = runFake(l, '--ports', 'block', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A starts')
    const b = runFake(l, '--ports', 'block', '--what', 'B')
    await until(() => l.spawned.length === 2, 'B starts')
    const [pa, pb] = ['A', 'B'].map((what) => leaseFiles(l.state).find((one) => one.what === what).ports)
    expect([pa.length, pb.length]).toEqual([64, 64])
    expect(pa.filter((port) => pb.includes(port))).toEqual([])
    expect(l.spawned[0].env.SAEN_PORTS.split(',')).toHaveLength(64)
    for (const one of l.spawned) one.child.end(0)
    expect(await Promise.all([a, b])).toEqual([0, 0])
  })

  it('broker.portBlock sets the block: 20 for --ports block, --ports 21 refused, 100 above the old 64', async () => {
    const twenty = lab({ settings: settingsWith({ portBlock: 20 }) })
    const done = runFake(twenty, '--ports', 'block')
    await until(() => twenty.spawned.length === 1, 'the start')
    expect(leaseFiles(twenty.state)[0].ports).toEqual(Array.from({ length: 20 }, (_, i) => 40000 + i))
    twenty.spawned[0].child.end(0)
    expect(await done).toBe(0)
    const over = lab({ settings: settingsWith({ portBlock: 20 }) })
    expect(await runFake(over, '--ports', '21')).toBe(2)
    expect(over.err).toBe('broker: --ports must be 1 to 20 (broker.portBlock, at most 64) or block\n')
    const wide = lab({ settings: settingsWith({ portBlock: 100 }) })
    const big = runFake(wide, '--ports', 'block')
    await until(() => wide.spawned.length === 1, 'the start')
    expect(leaseFiles(wide.state)[0].ports).toHaveLength(100)
    wide.spawned[0].child.end(0)
    expect(await big).toBe(0)
  })

  it('a block larger than broker.ports is refused before any wait', async () => {
    const l = lab({ settings: settingsWith({ ports: '40000-40009' }) })
    expect(await runFake(l, '--ports', 'block')).toBe(2)
    expect(l.err).toBe('broker: --ports 64 is more than broker.ports holds (10)\n')
  })

  it('inside a lease, --ports block is the outer lease\'s ports', async () => {
    const l = lab()
    const id = writeLease(l.state, { ports: [40010, 40011, 40012] })
    const inner = lab({ state: l.state, env: { SAEN_LEASE: id } })
    const done = runFake(inner, '--ports', 'block')
    await until(() => inner.spawned.length === 1, 'the inner start')
    expect(inner.spawned[0].env).toMatchObject({ SAEN_PORTS: '40010,40011,40012', SAEN_PORT: '40010' })
    inner.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })
})

// ── the settings ──────────────────────────────────────────────────────────────────────────────────────────────────
describe('113.7: broker.shared and broker.portBlock in the settings', () => {
  const settingsOf = async (brokerPart) => {
    const dir = temp('kit-broker-shared-optin-')
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env: { ...BASE_ENV, HOME: dir } })
    mkdirSync(join(dir, '.saen'))
    const file = { ...JSON.parse(readFileSync(join(REPO, 'tests', 'fixtures', 'kit', 'opt-in', 'repo-d.json'), 'utf8')), broker: brokerPart }
    writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(file))
    return (await import(pathToFileURL(join(SAEN, 'opt-in.mjs')).href)).readWorkTreeSettings(dir)
  }
  it('reads good values, and leaves them out when not set', async () => {
    const good = await settingsOf({ shared: ['speech-gpu', 'grammar'], portBlock: 20 })
    expect(good.errors).toEqual([])
    expect(good.settings.broker).toMatchObject({ shared: ['speech-gpu', 'grammar'], portBlock: 20 })
    const none = await settingsOf({})
    expect(none.settings.broker).not.toHaveProperty('shared')
    expect(none.settings.broker).not.toHaveProperty('portBlock')
    expect((await settingsOf({ portBlock: 4096 })).errors).toEqual([])
  })
  it('names each bad value', async () => {
    for (const shared of [[], ['stack'], ['GPU'], ['a', 'a'], 'gpu', Array.from({ length: 33 }, (_, i) => `s${i}`)]) {
      expect(JSON.stringify((await settingsOf({ shared })).errors), JSON.stringify(shared)).toContain('broker.shared: must be a list of 1 to 32 names')
    }
    for (const portBlock of [0, 4097, 1.5, '64']) {
      expect(JSON.stringify((await settingsOf({ portBlock })).errors), String(portBlock)).toContain('broker.portBlock: must be a whole number from 1 to 4096')
    }
  })
  it('settingsSilenced may not name them (an older reader calls them unknown)', async () => {
    const got = await settingsOf({})
    expect(got.errors).toEqual([])
    const silenced = async (name) => {
      const dir = temp('kit-broker-shared-optin-')
      spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env: { ...BASE_ENV, HOME: dir } })
      mkdirSync(join(dir, '.saen'))
      const file = { ...JSON.parse(readFileSync(join(REPO, 'tests', 'fixtures', 'kit', 'opt-in', 'repo-d.json'), 'utf8')), settingsSilenced: { [name]: 'not needed in this repo at all' } }
      writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(file))
      return (await import(pathToFileURL(join(SAEN, 'opt-in.mjs')).href)).readWorkTreeSettings(dir)
    }
    for (const name of ['broker.shared', 'broker.portBlock']) expect(JSON.stringify((await silenced(name)).errors), name).toContain('settingsSilenced')
    expect((await silenced('broker.ports')).errors).toEqual([])
  })
})

// ── review 113.7b: the fix round ──────────────────────────────────────────────────────────────────────────────────
const waitOf = (state) => JSON.parse(readFileSync(join(leasesDir(state), entries(state, '.wait')[0]), 'utf8'))
describe('review 113.7b M1: a quiet run held only by a moving stack holds new stack starts back', () => {
  it('broker.mjs marks its wait `stilled` only when nothing else holds it; it starts once the stack is up', async () => {
    const l = lab({ here: realStacks() })
    writePool(l.state, 'starting')
    const holder = runFake(l, '--needs', 'db', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A starts')
    const quiet = runFake(l, '--quiet', 'docker', '--needs', 'db', '--what', 'Q')
    await until(() => entries(l.state, '.wait').length === 1, 'Q waits')
    await sleep(300)
    expect(waitOf(l.state).stilled).toBeUndefined() // a name holds it too: not marked
    l.spawned[0].child.end(0)
    expect(await holder).toBe(0)
    await until(() => entries(l.state, '.wait').length === 1 && Number.isFinite(waitOf(l.state).stilled), 'Q marked')
    writePool(l.state, 'free')
    await until(() => l.spawned.length === 2, 'Q starts')
    l.spawned[1].child.end(0)
    expect(await quiet).toBe(0)
  })
  it('a marked quiet wait holds take\'s start; one not marked does not', async () => {
    const w = world()
    const held = w.lease({ needs: [], quiet: ['docker'], what: 'browser run', stilled: w.now }, 'wait')
    expect(await stacks.take(w.lease(), w.settings(), w.system)).toEqual({ wait: "stack: a start waits for builder 'browser run' (--quiet docker)" })
    expect(w.calls).toEqual([])
    w.live.delete(held.pid)
    w.lease({ needs: [], quiet: ['docker'], what: 'not marked' }, 'wait')
    expect(await stacks.take(w.lease(), w.settings(), w.system)).toEqual({ stack: 1 })
  })
})

const STUB_STACKS = `const s = () => globalThis.__stacksStub
export async function take() { s().moving = { name: 't2', state: 'starting', repo: 'r' }; return { stack: 1 } }
export async function give() { return null }
export async function sweep() { return [] }
export function list() { return [] }
export function moving() { return s().moving }
export const SYSTEM = Object.freeze({})
`
describe('review 113.7b M2: a quiet run that took its stack waits, before its command, while another stack starts', () => {
  it('one line, no command until the stack is up', async () => {
    const dir = temp('kit-broker-shared-mod-')
    writeFileSync(join(dir, 'broker-stacks.mjs'), STUB_STACKS)
    globalThis.__stacksStub = { moving: null }
    const l = lab({ here: dir, settings: settingsWith({}, STACK_COMMANDS) })
    const done = runFake(l, '--needs', 'stack', '--quiet', 'docker', '--what', 'Q')
    await until(() => l.err.includes("broker: builder 'Q' waits for stack t2 (starting) before its command (--quiet docker)"), 'Q waits')
    await sleep(300)
    expect(l.spawned).toEqual([])
    globalThis.__stacksStub.moving = null
    await until(() => l.spawned.length === 1, 'Q runs')
    expect(l.spawned[0].env.SAEN_STACK_ID).toBe('1')
    expect(l.err.split('\n').filter((line) => line.includes('before its command'))).toHaveLength(1)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })
})

describe('review 113.7b M3: --stacks is never a partial or empty grant', () => {
  it('inside a lease, --stacks over the stacks the outer run took exits 2; within them it runs', async () => {
    const l = lab()
    const id = writeLease(l.state, { needs: ['stack'], quiet: [], changes: [], stack: 1, stacks: [1, 2] })
    const over = lab({ state: l.state, env: { SAEN_LEASE: id } })
    expect(await runFake(over, '--needs', 'stack', '--stacks', '3')).toBe(2)
    expect(over.err).toContain(`inside lease ${id}, which holds 2 pool stacks: pass --stacks to the outer run`)
    const within = lab({ state: l.state, env: { SAEN_LEASE: id } })
    const done = runFake(within, '--needs', 'stack', '--stacks', '2')
    await until(() => within.spawned.length === 1, 'the inner start')
    within.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })
  it('with no pool to take from, a --stacks run ends with exit 1 before its command', async () => {
    for (const l of [lab(), lab({ here: realStacks(), repo: { repo: 'acme/none', worktree: temp('kit-broker-shared-wt-') } })]) {
      expect(await runFake(l, '--needs', 'stack', '--stacks', '2')).toBe(1)
      expect(l.err).toContain('--stacks 2: no pool stack was taken')
      expect(l.spawned).toEqual([])
    }
  })
})

describe('review 113.7b M4, M5: N stacks against the pool\'s limit and against later runs', () => {
  it('M4: --stacks over a whole broker.stacks.max throws at once, naming both', async () => {
    const w = world()
    await expect(stacks.take({ ...w.lease(), stackCount: 5 }, w.settings({ stacks: { max: 4 } }), w.system)).rejects.toThrow('--stacks 5 is more than broker.stacks.max (4): the pool can never give that many')
    expect(w.calls).toEqual([])
  })
  it('M5: a run that comes after one waiting for 3 stacks waits behind it; when that one is gone it takes its turn', async () => {
    const w = world()
    w.available = 2 // room for one stack of 1.5 GB, not three
    const full = { ...w.lease(), stackCount: 3 }
    expect(await stacks.take(full, w.settings(), w.system)).toEqual({ wait: expect.stringMatching(/^stack: \d+ of \d+ busy/) })
    w.now += 1000
    const single = w.lease()
    expect(await stacks.take(single, w.settings(), w.system)).toEqual({ wait: 'stack: behind a run that waits for 3 stacks together' })
    expect(w.calls).toEqual([])
    w.live.delete(full.pid)
    expect(await stacks.take(single, w.settings(), w.system)).toEqual({ stack: 1 })
  })
})

describe('review 113.7b L2 and L4', () => {
  it('L2: a run that needs a name alone and the users of that shared name wait for each other', () => {
    const users = { id: 'a', class: 'builder', what: 'U', needs: [], quiet: [], changes: [], uses: ['gpu'], since: 1 }
    const alone = { id: 'b', class: 'builder', what: 'X', needs: ['gpu'], quiet: [], changes: [], since: 2 }
    expect(NAMES.canTake(alone, { leases: [users] })).toMatchObject({ ok: false, name: 'gpu', text: "gpu held by builder 'U'" })
    expect(NAMES.canTake(users, { leases: [alone] })).toMatchObject({ ok: false, name: 'gpu' })
    expect(NAMES.canTake({ ...users, id: 'c' }, { leases: [users] })).toEqual({ ok: true })
  })
  it('L4: with a block over 64, --ports 65 is still usage', async () => {
    const l = lab({ settings: settingsWith({ portBlock: 100 }) })
    expect(await runFake(l, '--ports', '65')).toBe(2)
    expect(l.err).toMatch(/^broker: the arguments are missing/)
  })
})
