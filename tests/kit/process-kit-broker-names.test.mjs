/**
 * process-kit-broker-names.test.mjs — story 104.7: named resources and the quiet window of the broker,
 * `kit/core/.saen/broker-names.mjs` and its call points in `kit/core/.saen/broker.mjs`.
 *
 * As process-kit-broker.test.mjs: main runs in this process with a test system (its own CPUs, load, memory, settings
 * and state folder, fake child processes the test ends), and process identity is the real one, so a lease "of a dead
 * process" names a process this test started and ended. Every state folder is a new folder under the system's
 * temporary folder. The test system's loadWatch gives no docker watch unless a test passes a fake one, so no test
 * here starts docker. One break-it test starts the broker as its own node process and kills it with SIGKILL.
 *
 * KIT_BROKER_SCRIPT and KIT_BROKER_NAMES_SCRIPT can name other copies of the scripts.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_BROKER_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker.mjs')
const NAMES_SCRIPT = process.env.KIT_BROKER_NAMES_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-names.mjs')
const LONG = 120_000
const GIB = 1024 ** 3

const scratch = []
const started = []
afterAll(() => {
  for (const child of started) if (child.exitCode === null && child.signalCode === null) attempt(() => process.kill(-child.pid, 'SIGKILL'))
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const attempt = (fn) => { try { return fn() } catch { return null } }
function temp(prefix = 'kit-names-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}
/** A new state folder; throws unless it is under the temporary folder. */
function newState() {
  const d = temp('kit-names-state-')
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  return d
}
const HOME = temp('kit-names-home-')
const BASE_ENV = { PATH: process.env.PATH ?? '', HOME, TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

let broker
let names
beforeAll(async () => {
  broker = await import(pathToFileURL(SCRIPT).href)
  names = await import(pathToFileURL(NAMES_SCRIPT).href)
})

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, what, limit = 30_000) {
  const end = Date.now() + limit
  for (;;) {
    if (await test()) return
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await sleep(10)
  }
}

const SETTINGS = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } }

let nextPid = 950_000
function fakeChild() {
  const child = new EventEmitter()
  Object.assign(child, { pid: nextPid++, exitCode: null, signalCode: null, signals: [] })
  child.kill = (name) => child.signals.push(name)
  child.end = (code, signal = null) => {
    Object.assign(child, { exitCode: code, signalCode: signal })
    child.emit('exit', code, signal)
  }
  return child
}

/** A test system: 40 CPUs, reserve 4 (room for 36), no load, 64 GB with 32 available; fake children; no docker watch. */
function lab({ state = newState(), cpus = 40, env = {}, system = {} } = {}) {
  const l = { state, out: '', err: '', spawned: [] }
  l.system = {
    ...broker.SYSTEM,
    cwd: () => HOME,
    stateDir: () => state,
    cpus: () => cpus,
    loadavg: () => [0, 0, 0],
    busyCores: () => null, // the machine as given: not this machine's busy cores
    memory: () => ({ total: 64 * GIB, available: 32 * GIB }),
    memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings: SETTINGS }),
    env: () => ({ ...BASE_ENV, ...env }),
    out: (text) => (l.out += text),
    err: (text) => (l.err += text),
    onSignals: () => () => {},
    loadWatch: () => null,
    spawn: (program, args, envOf) => {
      const child = fakeChild()
      l.spawned.push({ program, args, env: envOf, child })
      return child
    },
    ...system,
  }
  l.run = (args) => broker.main(args, l.system)
  return l
}

const leasesDir = (state) => join(state, 'leases')
const entries = (state, ext) => (existsSync(leasesDir(state)) ? readdirSync(leasesDir(state)).filter((n) => n.endsWith(ext)) : [])
const leases = (state) => entries(state, '.json').map((n) => attempt(() => JSON.parse(readFileSync(join(leasesDir(state), n), 'utf8')))).filter(Boolean)
const runFake = (l, ...args) => l.run(['run', ...args, '--', 'node', 'x'])
/** The spawned child of the run labelled what. */
const childOf = (l, what) => l.spawned.find((one) => one.env.SAEN_LEASE && leases(l.state).some((x) => x.id === one.env.SAEN_LEASE && x.what === what))?.child
/** The wait line of 106.1 (R8): `broker: <class> '<what>' waits <m> min: <reason> (queue <k>)`, at 0 minutes. */
const waitLine = (cls, what, reason) => new RegExp(`broker: ${cls} '${what}' waits 0 min: ${reason.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(queue \\d+\\)\\n`)
const startsOf = (l) => l.err.split('\n').filter((line) => line.includes(' starts with ')).map((line) => /'([^']+)'/.exec(line)[1])

function idOf(pid) {
  const found = broker.SYSTEM.identity(pid)
  if (found.is !== 'running') throw new Error(`process ${pid} cannot be read`)
  return { pid, bootId: found.bootId, start: found.start }
}
const deadIdent = () => ({ pid: spawnSync(process.execPath, ['-e', '']).pid, bootId: idOf(process.pid).bootId, start: '1' })
/** Writes a live (or, with ident, any) lease holding the names given. */
function writeLease(state, { ident = idOf(process.pid), cls = 'final', what = 'held', needs, quiet, changes } = {}) {
  mkdirSync(leasesDir(state), { recursive: true, mode: 0o700 })
  const id = randomUUID()
  const named = needs || quiet || changes ? { needs: needs ?? [], quiet: quiet ?? [], changes: changes ?? [] } : {}
  const lease = { id, ...ident, class: cls, what, cpu: { min: 1, max: 1, grant: 1 }, mem: { min: 1, max: 1, grant: 1 }, since: Date.now(), ...named }
  writeFileSync(join(leasesDir(state), `${id}.json`), JSON.stringify(lease), { mode: 0o600 })
  return id
}
const dropLease = (state, id) => rmSync(join(leasesDir(state), `${id}.json`), { force: true })

// ── DW-1: --needs ───────────────────────────────────────────────────────────

describe('DW-1: --needs holds a name alone; the queue goes by class, then arrival', () => {
  it('one run holds stack; a final waiter goes before an earlier builder; a run without --needs stack starts meanwhile', async () => {
    const l = lab()
    const a = runFake(l, '--needs', 'stack', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A')
    const b = runFake(l, '--needs', 'stack', '--what', 'B')
    await until(() => entries(l.state, '.wait').length === 1, 'B waits')
    const f = runFake(l, '--class', 'final', '--needs', 'stack', '--what', 'F')
    await until(() => entries(l.state, '.wait').length === 2, 'F waits')
    const c = runFake(l, '--what', 'C')
    await until(() => l.spawned.length === 2, 'C starts while stack is held')
    expect(l.err).toMatch(waitLine('builder', 'B', "stack held by builder 'A'"))
    expect(l.err).toMatch(waitLine('final', 'F', "stack held by builder 'A'"))
    expect(leases(l.state).filter((x) => x.needs?.includes('stack')).map((x) => x.what)).toEqual(['A'])
    childOf(l, 'A').end(0)
    await until(() => startsOf(l).includes('F'), 'F starts')
    await sleep(300)
    expect(startsOf(l)).toEqual(['A', 'C', 'F'])
    expect(leases(l.state).filter((x) => x.needs?.includes('stack')).map((x) => x.what)).toEqual(['F'])
    expect(l.err).toMatch(waitLine('builder', 'B', "stack held by final 'F'"))
    childOf(l, 'F').end(0)
    await until(() => startsOf(l).includes('B'), 'B starts')
    childOf(l, 'B').end(0)
    childOf(l, 'C').end(0)
    expect(await Promise.all([a, b, f, c])).toEqual([0, 0, 0, 0])
    expect(startsOf(l)).toEqual(['A', 'C', 'F', 'B'])
    expect(entries(l.state, '')).toEqual(['events.jsonl']) // only the event log stays (106.1 DW-1)
  }, LONG)
})

// ── DW-2: --quiet and --changes ─────────────────────────────────────────────

describe('DW-2: quiet runs share a name; --changes waits for them, and a running --changes holds new quiet runs', () => {
  it('two final --quiet docker runs run at once; a --changes docker run waits until both end, and says so', async () => {
    // from 1.8.0 a final run given no --cpu asks for half to three quarters of the room (106.1 DW-11), so two never
    // fit at once; broker.classCpu gives final runs 1.7.0's 1-4 here, as this test is about the names
    const l = lab({ system: { settings: () => ({ ok: true, errors: [], settings: { ...SETTINGS, broker: { ...SETTINGS.broker, classCpu: { final: '1-4' } } } }) } })
    const q1 = runFake(l, '--class', 'final', '--quiet', 'docker', '--what', 'Q1')
    const q2 = runFake(l, '--class', 'final', '--quiet', 'docker', '--what', 'Q2')
    await until(() => l.spawned.length === 2, 'both quiet runs start')
    const c = runFake(l, '--changes', 'docker', '--what', 'C')
    await until(() => entries(l.state, '.wait').length === 1, 'C waits')
    expect(l.err).toMatch(/broker: builder 'C' waits 0 min: docker held by final 'Q[12]' \(queue \d+\)\n/)
    childOf(l, 'Q1').end(0)
    await sleep(1_500)
    expect(l.spawned.length).toBe(2)
    expect(l.err).toMatch(waitLine('builder', 'C', "docker held by final 'Q2'"))
    childOf(l, 'Q2').end(0)
    await until(() => l.spawned.length === 3, 'C starts')
    childOf(l, 'C').end(0)
    expect(await Promise.all([q1, q2, c])).toEqual([0, 0, 0])
  }, LONG)

  it('a --changes docker run already running makes a new --quiet docker run wait for it', async () => {
    const l = lab()
    const c = runFake(l, '--changes', 'docker', '--what', 'C')
    await until(() => l.spawned.length === 1, 'C')
    const q = runFake(l, '--class', 'final', '--quiet', 'docker', '--what', 'Q')
    await until(() => entries(l.state, '.wait').length === 1, 'Q waits')
    expect(l.err).toMatch(waitLine('final', 'Q', "docker held by builder 'C'"))
    await sleep(1_200)
    expect(l.spawned.length).toBe(1)
    childOf(l, 'C').end(0)
    await until(() => l.spawned.length === 2, 'Q starts')
    childOf(l, 'Q').end(0)
    expect(await Promise.all([c, q])).toEqual([0, 0])
  }, LONG)
})

// ── DW-3: name rules, the lease file, a dead holder ─────────────────────────

describe('DW-3: names are [a-z0-9-]{1,32}, at most 8 a run; they live in the lease and are freed with it', () => {
  it('anything else exits 2 before a lease is asked for', async () => {
    const bad = [
      ['--needs', 'Stack'], ['--needs', ''], ['--needs', 'a,,b'], ['--needs', 'a b'], ['--needs', 'x'.repeat(33)], ['--quiet', 'dock_er'],
      ['--needs', 'a,b,c,d,e', '--quiet', 'f,g', '--changes', 'h,i'], ['--quiet', 'docker', '--changes', 'docker'], ['--needs', 'a', '--needs', 'b'],
      ['--needs', '../x'],
    ]
    for (const args of bad) {
      const l = lab()
      expect(await runFake(l, ...args), args.join(' ')).toBe(2)
      expect(l.spawned).toEqual([])
      expect(entries(l.state, '')).toEqual([])
    }
    expect(names.parseNames({ needs: 'x'.repeat(32) })).toEqual({ needs: ['x'.repeat(32)], quiet: [], changes: [] })
    expect(names.parseNames({ needs: 'a,b,c,d,e', quiet: 'f,g', changes: 'h' }).changes).toEqual(['h'])
  })

  it('parseNames: sorted lists without repeats, {} when none, an Error for a bad shape', () => {
    expect(names.parseNames({})).toEqual({})
    expect(names.parseNames({ needs: undefined, quiet: [], changes: undefined })).toEqual({})
    expect(names.parseNames({ needs: 'stack,db,stack', changes: ['docker'] })).toEqual({ needs: ['db', 'stack'], quiet: [], changes: ['docker'] })
    for (const args of [null, 'stack', { needs: 'A' }, { needs: [1] }, { quiet: 'x', changes: 'x' }, { needs: 'a,b,c,d,e,f,g,h,i' }]) {
      expect(() => names.parseNames(args), JSON.stringify(args)).toThrow(Error)
    }
  })

  it('the lease holds needs, quiet and changes (sorted, no repeats); a run without names keeps the lease as before', async () => {
    const l = lab()
    const a = runFake(l, '--needs', 'stack,db,stack', '--quiet', 'docker', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A')
    const [lease] = leases(l.state)
    expect(lease).toMatchObject({ what: 'A', needs: ['db', 'stack'], quiet: ['docker'], changes: [] })
    l.spawned[0].child.end(0)
    expect(await a).toBe(0)
    const b = runFake(l, '--what', 'B')
    await until(() => l.spawned.length === 2, 'B')
    expect(Object.keys(leases(l.state)[0]).sort()).toEqual(['bootId', 'class', 'cpu', 'id', 'mem', 'pid', 'since', 'start', 'what'])
    l.spawned[1].child.end(0)
    expect(await b).toBe(0)
  })

  it('a lease whose holder is dead frees its names: a run needing them starts at once, the stale lease is removed', async () => {
    const l = lab()
    const dead = writeLease(l.state, { ident: deadIdent(), needs: ['stack'], quiet: ['docker'] })
    const a = runFake(l, '--needs', 'stack', '--changes', 'docker', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A', 5_000)
    expect(entries(l.state, '.json')).not.toContain(`${dead}.json`)
    expect(l.err).not.toMatch(/ waits /)
    l.spawned[0].child.end(0)
    expect(await a).toBe(0)
  })
})

// ── DW-4: waitQuiet ─────────────────────────────────────────────────────────

describe('DW-4: waitQuiet(name, system)', () => {
  it('resolves at once when no live quiet run of that name is there (none, another name, a dead one, a --changes one)', async () => {
    const l = lab()
    const begun = Date.now()
    await names.waitQuiet('docker', l.system)
    writeLease(l.state, { quiet: ['other'] })
    writeLease(l.state, { ident: deadIdent(), quiet: ['docker'] })
    writeLease(l.state, { changes: ['docker'], needs: ['docker'] })
    await names.waitQuiet('docker', l.system)
    expect(Date.now() - begun).toBeLessThan(500)
  })

  it('otherwise resolves when the last quiet run ends, within 2 s; it takes a run-ledger system as well', async () => {
    const l = lab()
    for (const system of [l.system, { stateDir: () => l.state }]) {
      const one = writeLease(l.state, { quiet: ['docker'], what: 'one' })
      const two = writeLease(l.state, { quiet: ['docker', 'stack'], what: 'two' })
      let done = null
      const waiting = names.waitQuiet('docker', system).then(() => (done = Date.now()))
      await sleep(700)
      dropLease(l.state, one)
      await sleep(1_000)
      expect(done).toBe(null)
      const freed = Date.now()
      dropLease(l.state, two)
      await waiting
      expect(done - freed).toBeLessThanOrEqual(2_000)
    }
  }, LONG)

  it('with a run through main: a quiet run makes waitQuiet wait until it ends; a bad name rejects', async () => {
    const l = lab()
    const q = runFake(l, '--class', 'final', '--quiet', 'docker', '--what', 'Q')
    await until(() => l.spawned.length === 1, 'Q')
    let done = null
    const waiting = names.waitQuiet('docker', l.system).then(() => (done = Date.now()))
    await sleep(800)
    expect(done).toBe(null)
    const ended = Date.now()
    l.spawned[0].child.end(0)
    expect(await q).toBe(0)
    await waiting
    expect(done - ended).toBeLessThanOrEqual(2_000)
    await expect(names.waitQuiet('Docker', l.system)).rejects.toThrow()
  }, LONG)
})

// ── DW-5: the docker watch call point, status, inside a lease, the size ─────

describe('DW-5: broker.mjs starts and stops watchDocker for --quiet docker; status lists who holds each name', () => {
  it('calls watchDocker(lease, system) at the start of a --quiet docker run and stop() at its end; not for other runs', async () => {
    const calls = []
    const fake = { watchDocker: (lease, system) => (calls.push(['start', lease.what, lease.quiet, typeof system.err]), { stop: () => calls.push(['stop', lease.what]) }) }
    const l = lab({ system: { loadWatch: async () => fake } })
    const q = runFake(l, '--class', 'final', '--quiet', 'docker', '--what', 'Q')
    await until(() => l.spawned.length === 1, 'Q')
    expect(calls).toEqual([['start', 'Q', ['docker'], 'function']])
    l.spawned[0].child.end(0)
    expect(await q).toBe(0)
    expect(calls).toEqual([['start', 'Q', ['docker'], 'function'], ['stop', 'Q']])
    for (const args of [['--quiet', 'stack'], ['--changes', 'docker'], []]) {
      const done = runFake(l, ...args, '--what', 'other')
      await until(() => l.spawned.length === 2, 'other')
      l.spawned.pop().child.end(0)
      expect(await done).toBe(0)
    }
    expect(calls.length).toBe(2)
  })

  it('no broker-watch.mjs, a broken one or a throwing watchDocker: the run goes on (one line when it fails)', async () => {
    for (const [loadWatch, said] of [
      [() => null, null],
      [async () => { throw new Error('bad module') }, 'broker-watch.mjs could not be loaded (bad module)'],
      [async () => ({ watchDocker: () => { throw new Error('no docker') } }), 'the docker watch could not start (no docker); the run goes on'],
    ]) {
      const l = lab({ system: { loadWatch } })
      const q = runFake(l, '--quiet', 'docker', '--what', 'Q')
      await until(() => l.spawned.length === 1, 'Q')
      l.spawned[0].child.end(3)
      expect(await q).toBe(3)
      if (said === null) expect(l.err).not.toContain('watch')
      else expect(l.err.split('\n').filter((line) => line.includes(said))).toHaveLength(1)
    }
  })

  it('the default loadWatch gives broker-watch.mjs when it is there, else null', async () => {
    const there = existsSync(join(REPO, 'kit', 'core', '.saen', 'broker-watch.mjs'))
    const loaded = await names.SYSTEM.loadWatch()
    if (there) expect(typeof loaded.watchDocker).toBe('function')
    else expect(loaded).toBe(null)
  })

  it('status lists who holds each name', async () => {
    const l = lab()
    const a = runFake(l, '--needs', 'stack', '--what', 'A')
    const q = runFake(l, '--class', 'final', '--quiet', 'docker', '--what', 'Q')
    await until(() => l.spawned.length === 2, 'A and Q')
    const s = lab({ state: l.state })
    expect(await s.run(['status'])).toBe(0)
    const ids = Object.fromEntries(leases(l.state).map((x) => [x.what, x.id]))
    expect(s.out).toContain(`names: 2\n  docker  quiet  final  'Q'  ${ids.Q}\n  stack  needs  builder  'A'  ${ids.A}\n`)
    l.spawned.forEach((one) => one.child.end(0))
    expect(await Promise.all([a, q])).toEqual([0, 0])
    const empty = lab({ state: l.state })
    expect(await empty.run(['status'])).toBe(0)
    expect(empty.out).toContain('names: 0\n')
  })

  it("status adds broker-watch.mjs's statusLines(leases) for live quiet docker runs; without the file, nothing more", async () => {
    const l = lab()
    const id = writeLease(l.state, { quiet: ['docker'], what: 'Q' })
    const seen = []
    const fake = { statusLines: (list) => (seen.push(list.map((x) => x.id)), ["  quiet docker 'Q': 2 docker events"]) }
    const s = lab({ state: l.state, system: { loadWatch: async () => fake } })
    expect(await s.run(['status'])).toBe(0)
    expect(s.out).toContain(`names: 1\n  docker  quiet  final  'Q'  ${id}\n  quiet docker 'Q': 2 docker events\n`)
    expect(seen).toEqual([[id]])
    const none = lab({ state: l.state })
    expect(await none.run(['status'])).toBe(0)
    expect(none.out).not.toContain('docker events')
  })

  it('inside a lease: names the outer lease holds run within it; a name it does not hold exits 2', async () => {
    const l = lab()
    const outer = writeLease(l.state, { needs: ['stack'], quiet: ['docker'] })
    const inside = lab({ state: l.state, env: { SAEN_LEASE: outer } })
    const ok = runFake(inside, '--needs', 'stack', '--quiet', 'docker')
    await until(() => inside.spawned.length === 1, 'the inner run')
    expect(inside.spawned[0].env.SAEN_LEASE).toBe(outer)
    inside.spawned[0].child.end(0)
    expect(await ok).toBe(0)
    for (const args of [['--needs', 'db'], ['--changes', 'docker'], ['--needs', 'stack,db']]) {
      const refused = lab({ state: l.state, env: { SAEN_LEASE: outer } })
      expect(await runFake(refused, ...args)).toBe(2)
      expect(refused.spawned).toEqual([])
      expect(refused.err).toMatch(/inside lease [0-9a-f-]{36}, which does not hold --(needs db|changes docker)/)
    }
    expect(entries(l.state, '.json')).toEqual([`${outer}.json`])
  })

  it('broker-names.mjs is at most 500 lines and 40,960 bytes, imports only node: modules, and importing it runs nothing', () => {
    const text = readFileSync(NAMES_SCRIPT, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
    for (const m of text.matchAll(/^import .* from '([^']+)'$/gm)) expect(m[1]).toMatch(/^node:[a-z_/]+$/)
    expect(text).not.toMatch(/shell: true|\/bin\/bash|execSync|spawn/)
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pathToFileURL(NAMES_SCRIPT).href)}).then((m) => console.log(Object.keys(m).sort().join(',')))`], {
      cwd: HOME,
      env: { ...BASE_ENV, SAEN_STATE_DIR: newState() },
      encoding: 'utf8',
    })
    expect(r.stdout.trim()).toBe('SYSTEM,blockOf,canTake,longHolds,outerMissing,parseNames,stackArgs,statusOf,waitQuiet,watchQuiet,withLock') // stackArgs: 116.6
    expect(r.stderr).toBe('')
  })
})

// ── break-it ────────────────────────────────────────────────────────────────

describe('break-it', () => {
  it('runs needing a,b and b,a: no deadlock, and no name is ever held by two leases', async () => {
    const l = lab()
    const x = runFake(l, '--needs', 'a', '--what', 'X')
    await until(() => l.spawned.length === 1, 'X')
    const one = runFake(l, '--needs', 'a,b', '--what', 'AB')
    await until(() => entries(l.state, '.wait').length === 1, 'AB waits')
    await sleep(5) // a later arrival: two arrivals in the same millisecond are ordered by their random ids
    const two = runFake(l, '--needs', 'b,a', '--what', 'BA')
    await until(() => entries(l.state, '.wait').length === 2, 'BA waits')
    expect(leases(l.state).map((y) => y.what)).toEqual(['X']) // neither took b while a was held
    l.spawned[0].child.end(0)
    await until(() => l.spawned.length === 2, 'AB')
    expect(leases(l.state)).toEqual([expect.objectContaining({ what: 'AB', needs: ['a', 'b'] })])
    l.spawned[1].child.end(0)
    await until(() => l.spawned.length === 3, 'BA')
    expect(leases(l.state)).toEqual([expect.objectContaining({ what: 'BA', needs: ['a', 'b'] })])
    l.spawned[2].child.end(0)
    expect(await Promise.all([x, one, two])).toEqual([0, 0, 0])

    const many = []
    let worst = 0
    let watching = true
    const watch = (async () => {
      while (watching) {
        const held = leases(l.state).flatMap((y) => y.needs ?? [])
        worst = Math.max(worst, ...['a', 'b'].map((n) => held.filter((h) => h === n).length))
        await sleep(5)
      }
    })()
    for (let i = 0; i < 10; i += 1) many.push(runFake(l, '--needs', i % 2 ? 'a,b' : 'b,a', '--what', `R${i}`))
    for (let ended = 0; ended < 10; ended += 1) {
      await until(() => l.spawned.length === 4 + ended, `run ${ended + 1} of 10 starts`)
      await sleep(50)
      expect(l.spawned.filter((one) => one.child.exitCode === null)).toHaveLength(1)
      l.spawned.at(-1).child.end(0)
    }
    expect(await Promise.all(many)).toEqual(Array(10).fill(0))
    watching = false
    await watch
    expect(worst).toBe(1)
  }, LONG)

  it('a quiet run that is killed (SIGKILL) frees its quiet hold with its lease', async () => {
    const state = newState()
    const runner = join(temp(), 'runner.mjs')
    writeFileSync(
      runner,
      `import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}\n` +
        `process.exitCode = await main(process.argv.slice(2), { ...SYSTEM, loadWatch: () => null, cpus: () => 40, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 64 * 2 ** 30, available: 32 * 2 ** 30 }), settings: () => ({ ok: true, errors: [], settings: ${JSON.stringify(SETTINGS)} }) })\n`,
    )
    const child = spawn(process.execPath, [runner, 'run', '--class', 'final', '--quiet', 'docker', '--what', 'Q', '--', process.execPath, '-e', 'setTimeout(() => {}, 60000)'], {
      cwd: HOME,
      env: { ...BASE_ENV, SAEN_STATE_DIR: state },
      stdio: 'ignore',
      detached: true,
    })
    started.push(child)
    await until(() => leases(state).length === 1, 'the quiet lease')
    expect(leases(state)[0]).toMatchObject({ pid: child.pid, quiet: ['docker'] })
    const l = lab({ state })
    const c = runFake(l, '--changes', 'docker', '--what', 'C')
    await until(() => entries(state, '.wait').length === 1, 'C waits')
    let quiet = null
    const waiting = names.waitQuiet('docker', l.system).then(() => (quiet = Date.now()))
    await sleep(600)
    expect(quiet).toBe(null)
    process.kill(-child.pid, 'SIGKILL') // the broker and its command
    const killed = Date.now()
    await until(() => l.spawned.length === 1, 'C starts', 10_000)
    await waiting
    expect(quiet - killed).toBeLessThanOrEqual(2_000)
    l.spawned[0].child.end(0)
    expect(await c).toBe(0)
  }, LONG)

  it('10 --changes docker runs waiting on a quiet run all start after it ends, in class order', async () => {
    const l = lab()
    const q = runFake(l, '--class', 'release', '--quiet', 'docker', '--what', 'Q')
    await until(() => l.spawned.length === 1, 'Q')
    const classes = ['nightly', 'builder', 'final', 'builder', 'release', 'nightly', 'final', 'builder', 'release', 'nightly']
    const waiting = []
    for (const [i, cls] of classes.entries()) {
      waiting.push(runFake(l, '--class', cls, '--cpu', '1-1', '--mem', '1-1G', '--changes', 'docker', '--what', `C${i}`))
      await until(() => entries(l.state, '.wait').length === i + 1, `C${i} waits`)
      await sleep(3) // arrivals in the same millisecond are ordered by their random ids
    }
    await sleep(1_200)
    expect(l.spawned.length).toBe(1)
    l.spawned[0].child.end(0)
    expect(await q).toBe(0)
    await until(() => l.spawned.length === 11, 'all 10 start')
    const rank = ['release', 'final', 'builder', 'nightly']
    const expected = classes.map((cls, i) => ({ cls, i })).sort((a, b) => rank.indexOf(a.cls) - rank.indexOf(b.cls) || a.i - b.i).map(({ i }) => `C${i}`)
    expect(startsOf(l).slice(1)).toEqual(expected)
    l.spawned.slice(1).forEach((one) => one.child.end(0))
    expect(await Promise.all(waiting)).toEqual(Array(10).fill(0))
  }, LONG)
})

// ── story 106.2: the name reason and the lock fixes ─────────────────────────

/**
 * A node process that runs withLock of NAMES_SCRIPT. Before it imports the file it slows node:fs's readFileSync of a
 * `.lock` (0 to 6 ms after the read) and renameSync of one (0 to 4 ms after the move), so the steps of take-overs
 * meet in many orders, as they can on a loaded machine; `fail-write` makes the first writeSync throw ENOSPC.
 *   race <base> <rounds> <n>: in each round <base>/r<i> (a stale lock made by the test) the three runs meet, run
 *     n = 2 arriving 4 ms late, and each takes the lock once; work() prints a line each time it finds another inside,
 *     and the run prints { overlaps, done } at its end
 *   fail-write <dir>: withLock fails, then withLock again; prints { failed, left, got, ms }
 */
const LOCK_RUNNER = `
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
const [script, mode, base, rounds, n] = process.argv.slice(2)
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const { readFileSync, renameSync, writeSync } = fs
const some = (ms) => pause(Math.floor(Math.random() * (ms + 1)))
fs.readFileSync = (path, ...rest) => { const out = readFileSync(path, ...rest); if (String(path).endsWith('/.lock')) some(6); return out }
fs.renameSync = (from, to) => { renameSync(from, to); if (String(from).endsWith('/.lock')) some(4) }
let failOnce = mode === 'fail-write'
fs.writeSync = (...args) => { if (failOnce) { failOnce = false; throw Object.assign(new Error('no space left'), { code: 'ENOSPC' }) } return writeSync(...args) }
syncBuiltinESMExports()
const { withLock } = await import(pathToFileURL(script).href)
const system = { sleep: (ms) => new Promise((done) => setTimeout(done, ms)), wall: () => Date.now(), err: () => {} }
const me = { pid: process.pid, bootId: 'b', start: 's' }
const alive = (holder) => holder.pid !== 4194303
if (mode === 'race') {
  let overlaps = 0
  for (let i = 0; i < Number(rounds); i += 1) {
    const dir = join(base, 'r' + i)
    fs.writeFileSync(join(dir, 'arrive-' + n), '')
    while (fs.readdirSync(dir).filter((name) => name.startsWith('arrive-')).length < 3) await system.sleep(1)
    if (n === '2') pause(4)
    await withLock(dir, me, system, alive, () => {
      let mine = false
      try { fs.closeSync(fs.openSync(join(dir, 'inside'), 'wx')); mine = true } catch { overlaps += 1; fs.writeSync(1, 'overlap in round ' + i + '\\n') }
      pause(3)
      if (mine) fs.unlinkSync(join(dir, 'inside'))
    })
  }
  console.log(JSON.stringify({ overlaps, done: true }))
} else {
  let failed = null
  try { await withLock(base, me, system, alive, () => 'first') } catch (error) { failed = error.code }
  const left = fs.existsSync(join(base, '.lock'))
  const t = Date.now()
  const got = await withLock(base, me, system, alive, () => 'second')
  console.log(JSON.stringify({ failed, left, got, ms: Date.now() - t }))
}
`
function lockRunner() {
  const file = join(temp('kit-names-runner-'), 'runner.mjs')
  writeFileSync(file, LOCK_RUNNER)
  return file
}
const runNode = (args, limit = 90_000) =>
  new Promise((done) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], timeout: limit })
    let [out, err] = ['', '']
    child.stdout.on('data', (chunk) => (out += chunk))
    child.stderr.on('data', (chunk) => (err += chunk))
    child.on('exit', (code) => done({ code, out, err }))
  })
const staleLock = (dir) => writeFileSync(join(dir, '.lock'), JSON.stringify({ pid: 4194303, bootId: 'b', start: 's', at: Date.now(), token: 'stale' }), { mode: 0o600 })
const lockSystem = (wall = () => Date.now()) => ({ sleep, wall, err: () => {} })

describe('106.2 DW-4: one robber at a time through .lock.steal', () => {
  it('a stale lock and three runs, one arriving between the rename and the link, 200 rounds: never two inside', async () => {
    const base = temp('kit-names-race-')
    const rounds = 200
    for (let i = 0; i < rounds; i += 1) {
      mkdirSync(join(base, `r${i}`), { mode: 0o700 })
      staleLock(join(base, `r${i}`))
    }
    const runner = lockRunner()
    const runs = await Promise.all([0, 1, 2].map((n) => runNode([runner, NAMES_SCRIPT, 'race', base, String(rounds), String(n)])))
    // a run that did not finish in 90 s was killed: a lock moved aside while held and given back after its holder left
    // blocks a round for LIVE_STALE_MS (60 s); its overlaps so far are counted all the same
    const overlaps = runs.flatMap((run) => run.out.split('\n').filter((line) => line.startsWith('overlap')))
    expect(overlaps).toEqual([])
    for (const run of runs) expect(run, run.err).toMatchObject({ code: 0 })
    for (const run of runs) expect(JSON.parse(run.out.trim().split('\n').at(-1))).toEqual({ overlaps: 0, done: true })
    for (let i = 0; i < rounds; i += 1) expect(readdirSync(join(base, `r${i}`)).filter((name) => name.startsWith('.lock'))).toEqual([])
  }, LONG)

  it('a stale .lock.steal left by a killed robber is taken over after LOCK_STALE_MS, never blocking every run', async () => {
    const dir = temp('kit-names-steal-')
    staleLock(dir)
    writeFileSync(join(dir, '.lock.steal'), JSON.stringify({ pid: 4194303, token: 'killed' }), { mode: 0o600 })
    let offset = 0
    const ran = names.withLock(dir, { pid: process.pid, bootId: 'b', start: 's' }, lockSystem(() => Date.now() + offset), (h) => h.pid !== 4194303, () => 'in')
    let settled = false
    ran.then(() => (settled = true), () => (settled = true))
    await sleep(500)
    expect(settled).toBe(false) // a robber's steal younger than LOCK_STALE_MS is waited for
    offset = 10_001
    expect(await ran).toBe('in')
    expect(readdirSync(dir).filter((name) => name.startsWith('.lock'))).toEqual([])
  }, LONG)
})

describe('106.2 DW-5: a lock whose text could not be written is removed at once', () => {
  it('a failing write: withLock throws, no lock is left, and the next run takes the lock at once (not after 10 s)', async () => {
    const dir = temp('kit-names-write-')
    const run = await runNode([lockRunner(), NAMES_SCRIPT, 'fail-write', dir])
    expect(run, run.err).toMatchObject({ code: 0 })
    const got = JSON.parse(run.out)
    expect(got).toMatchObject({ failed: 'ENOSPC', left: false, got: 'second' })
    expect(got.ms).toBeLessThan(2_000)
  }, LONG)
})

describe("106.2 DW-6: canTake's text is `<name> held by <class> '<what>'`", () => {
  it('for --needs, --quiet and --changes', () => {
    const holder = (kind) => ({ id: 'h', class: 'builder', what: 'A', since: 1, [kind]: ['stack'] })
    const me = (kind) => ({ id: 'm', [kind]: ['stack'] })
    expect(names.canTake(me('needs'), { leases: [holder('needs')] })).toMatchObject({ ok: false, name: 'stack', text: "stack held by builder 'A'" })
    expect(names.canTake(me('changes'), { leases: [holder('quiet')] })).toMatchObject({ ok: false, name: 'stack', text: "stack held by builder 'A'" })
    expect(names.canTake(me('quiet'), { leases: [holder('changes')] })).toMatchObject({ ok: false, name: 'stack', text: "stack held by builder 'A'" })
    expect(names.canTake(me('quiet'), { leases: [holder('quiet')] })).toEqual({ ok: true })
  })
  it('the header comment says so', () => {
    const header = readFileSync(NAMES_SCRIPT, 'utf8').split('\nimport ')[0].replace(/\n\/\/\s+/g, ' ')
    expect(header).toContain("text is `<name> held by <class> '<what>'`")
    expect(header).not.toContain('to be quiet]')
  })
})

describe('gate 1 D1: the readers of the leases folder skip what is not a lease', () => {
  it('with events.jsonl, events.jsonl.1, a stray .json and an idle/ folder there: snapshot, status, waitQuiet and a run work', async () => {
    const l = lab()
    const held = writeLease(l.state, { quiet: ['docker'], what: 'held' })
    const dir = leasesDir(l.state)
    writeFileSync(join(dir, 'events.jsonl'), '{"time":"2026-12-08T10:00:00.000Z","type":"grant"}\n', { mode: 0o600 })
    writeFileSync(join(dir, 'events.jsonl.1'), 'null\n', { mode: 0o600 })
    writeFileSync(join(dir, 'notes.json'), 'null', { mode: 0o600 })
    mkdirSync(join(dir, 'idle'), { mode: 0o700 })
    writeFileSync(join(dir, 'idle', `${held}.json`), '{}', { mode: 0o600 })
    expect(broker.snapshot(l.system).leases.map((x) => x.id)).toEqual([held])
    expect(await l.run(['status'])).toBe(0)
    expect(l.out).toContain('leases: 1\n')
    let quiet = false
    const waiting = names.waitQuiet('docker', l.system).then(() => (quiet = true))
    await sleep(300)
    expect(quiet).toBe(false) // the live quiet lease is still seen beside the clutter
    dropLease(l.state, held)
    await waiting
    const done = runFake(l, '--what', 'after')
    await until(() => l.spawned.length === 1, 'the run')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    expect(l.err).not.toMatch(/failed|Cannot read/)
    expect(existsSync(join(dir, 'events.jsonl'))).toBe(true)
  }, LONG)
})

describe('PR review A M1: with a pool, `stack` is not an exclusive name (R31)', () => {
  const run = (id, pool, extra = {}) => ({ id, class: 'builder', what: id, since: 1, needs: ['stack'], ...(pool ? { pool: true } : {}), ...extra })
  it('two runs that take pool stacks never block each other on `stack`; either one with a pool does not block', () => {
    expect(names.canTake(run('B', true), { leases: [run('A', true)] })).toEqual({ ok: true })
    expect(names.canTake(run('B', false), { leases: [run('A', true)] })).toEqual({ ok: true })
    expect(names.canTake(run('B', true), { leases: [run('A', false)] })).toEqual({ ok: true })
  })
  it('without a pool `stack` stays exclusive, and every other name stays as it was', () => {
    expect(names.canTake(run('B', false), { leases: [run('A', false)] })).toMatchObject({ ok: false, name: 'stack' })
    expect(names.canTake(run('B', true, { needs: ['port', 'stack'] }), { leases: [run('A', true, { needs: ['port'] })] })).toMatchObject({ ok: false, name: 'port' })
    expect(names.canTake(run('B', true, { needs: [], quiet: ['stack'] }), { leases: [run('A', true, { needs: [], changes: ['stack'] })] })).toMatchObject({ ok: false, name: 'stack' })
  })
})

// ── story 111.2 ─────────────────────────────────────────────────────────────

describe('111.2 DW-2: a holder of a shared name over broker.stackHoldMinutes is named', () => {
  const MIN = 60_000
  const NOW = Date.UTC(2026, 11, 14, 10, 0, 0)
  const holder = (minutes, more = {}) => ({ id: 'h', class: 'builder', what: 'A', needs: ['stack'], since: NOW - minutes * MIN, ...more })
  const waiting = (what, more = { needs: ['stack'] }) => ({ id: what, class: 'builder', what, ...more })
  const look = (leases, queue, set) => ({ leases, queue, settings: { broker: set === undefined ? {} : { stackHoldMinutes: set } }, now: NOW })

  it('blockOf: the holder, since when and who waits, from 30 minutes on or the set number; before, canTake alone', () => {
    const queue = [waiting('B'), waiting('F', { class: 'final', needs: ['db', 'stack'] }), waiting('C', {})]
    const text = (minutes, set) => names.blockOf(queue[0], look([holder(minutes)], queue, set)).text
    expect(text(29)).toBe("stack held by builder 'A'")
    expect(text(30)).toBe("stack held by builder 'A' since 09:30 UTC, over 30 min; waiting: builder 'B', final 'F'")
    expect(text(30, 60)).toBe("stack held by builder 'A'")
    expect(text(5, 5)).toBe("stack held by builder 'A' since 09:55 UTC, over 5 min; waiting: builder 'B', final 'F'")
    expect(names.blockOf(queue[2], look([holder(90)], queue))).toEqual({ ok: true })
  })
  it('longHolds: a line per name, with the minutes; quiet and changes names too; none with no lease left', () => {
    const queue = [waiting('B'), waiting('D', { changes: ['docker'] })]
    const leases = [holder(95, { quiet: ['docker'] }), holder(3, { id: 'h2', needs: ['db'] })]
    expect(names.longHolds(look(leases, queue))).toEqual([
      "long hold: stack held by builder 'A' for 95 min (over 30, broker.stackHoldMinutes); waiting: builder 'B'",
      "long hold: docker held by builder 'A' for 95 min (over 30, broker.stackHoldMinutes); waiting: builder 'D'",
    ])
    expect(names.longHolds(look([holder(95)], []))).toEqual(["long hold: stack held by builder 'A' for 95 min (over 30, broker.stackHoldMinutes); waiting: none"])
    expect(names.longHolds(look([], queue))).toEqual([])
    const many = Array.from({ length: 7 }, (_, n) => waiting(`W${n}`))
    expect(names.longHolds(look([holder(95)], many))[0]).toMatch(/waiting: builder 'W0', .*'W4' and 2 more$/)
  })
  it('the wait line of each waiting run says so once, and status too; the holder is not stopped', async () => {
    const l = lab()
    const id = writeLease(l.state, { cls: 'builder', what: 'A', needs: ['stack'] })
    const file = join(leasesDir(l.state), `${id}.json`)
    const since = Date.now() - 45 * MIN
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), since }), { mode: 0o600 })
    const b = runFake(l, '--needs', 'stack', '--what', 'B')
    await until(() => entries(l.state, '.wait').length === 1, 'B waits')
    const c = runFake(l, '--needs', 'stack', '--what', 'C')
    const at = new Date(since).toISOString().slice(11, 16)
    const said = `stack held by builder 'A' since ${at} UTC, over 30 min; waiting: builder 'B', builder 'C'`
    await until(() => ['B', 'C'].every((what) => waitLine('builder', what, said).test(l.err)), 'both wait lines')
    await sleep(1_500) // a look more: nothing new to say
    expect(l.err.split(said)).toHaveLength(3)
    expect(await l.run(['status'])).toBe(0)
    expect(l.out).toContain("long hold: stack held by builder 'A' for 45 min (over 30, broker.stackHoldMinutes); waiting: builder 'B', builder 'C'\n")
    expect(existsSync(file)).toBe(true)
    expect(l.spawned).toEqual([])
    await broker.release(id, l.system)
    for (const n of [1, 2]) {
      await until(() => l.spawned.length === n, `start ${n}`)
      l.spawned[n - 1].child.end(0)
    }
    expect(await Promise.all([b, c])).toEqual([0, 0])
  }, LONG)
  it("a holder whose process is gone: no warning, the name is free", async () => {
    const l = lab()
    const id = writeLease(l.state, { ident: deadIdent(), what: 'gone', needs: ['stack'] })
    const file = join(leasesDir(l.state), `${id}.json`)
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), since: Date.now() - 90 * MIN }), { mode: 0o600 })
    expect(await l.run(['status'])).toBe(0)
    expect(l.out).not.toContain('long hold')
    const b = runFake(l, '--needs', 'stack', '--what', 'B')
    await until(() => l.spawned.length === 1, 'B starts')
    expect(l.err).not.toContain(' waits ')
    l.spawned[0].child.end(0)
    expect(await b).toBe(0)
  }, LONG)
})
