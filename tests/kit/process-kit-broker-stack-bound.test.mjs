/**
 * process-kit-broker-stack-bound.test.mjs — story 116.6 (kit 1.9.5): a run that changes one stack does not wait behind
 * a `--quiet docker` holder that is stack-bound (broker-names.mjs STACK-BOUND), and every other case keeps the block.
 *
 * The cases, each lifted or blocked: no stack named, another repo's pool, the holder's own stack, a shared network
 * (broker.stacks.sharedNetwork) or a broker.shared service, a holder that is quiet on every stack, a pool holder that
 * has not taken its stacks yet, the holder and the changer in either place. Then the arguments (`--stack`,
 * `--own-stacks`) and the lease record through broker.mjs main, the wait reason naming the stack, the docker watch
 * skipping the events of the stacks the holder does not use, and the setting in opt-in.mjs.
 *
 * As process-kit-broker-names.test.mjs: main runs in this process with a test system (fake children, its own state
 * folder under the temporary folder, no docker). Process identity is the real one: a live lease names this process.
 *
 * KIT_BROKER_SCRIPT, KIT_BROKER_NAMES_SCRIPT and KIT_BROKER_WATCH_SCRIPT can name other copies of the scripts.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { PassThrough } from 'node:stream'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_BROKER_SCRIPT ?? join(SAEN, 'broker.mjs')
const NAMES_SCRIPT = process.env.KIT_BROKER_NAMES_SCRIPT ?? join(SAEN, 'broker-names.mjs')
const WATCH_SCRIPT = process.env.KIT_BROKER_WATCH_SCRIPT ?? join(SAEN, 'broker-watch.mjs')
const LONG = 60_000
const GIB = 1024 ** 3
const R = 'kit-repo-0123456789ab' // the repo id of every lease of this test (broker-log.mjs repoOf's shape)

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const HOME = temp('kit-bound-home-')
const BASE_ENV = { PATH: process.env.PATH ?? '', HOME, TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

let broker
let names
let watch
beforeAll(async () => {
  broker = await import(pathToFileURL(SCRIPT).href)
  names = await import(pathToFileURL(NAMES_SCRIPT).href)
  watch = await import(pathToFileURL(WATCH_SCRIPT).href)
})

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, what, limit = 20_000) {
  const end = Date.now() + limit
  for (;;) {
    if (await test()) return
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await sleep(10)
  }
}

// ── canTake: the rule ────────────────────────────────────────────────────────

/** A pool holder: quiet on docker, the pool gave it `stack` (its lease's `stack`, `stacks`). */
const holder = (more = {}) => ({ id: 'h', class: 'final', what: 'H', since: 1, needs: ['stack'], quiet: ['docker'], changes: [], pool: true, repo: R, stack: 1, ...more })
/** A changer of docker, naming its stacks (stackIds) or none. */
const changer = (more = {}) => ({ id: 'c', class: 'builder', what: 'C', needs: [], quiet: [], changes: ['docker'], pool: true, repo: R, ...more })
const take = (me, live) => names.canTake(me, { leases: [live] })

describe('116.6: the block of --changes docker against --quiet docker is lifted only for a stack-bound holder', () => {
  it('lifted: a pool holder (no flag) on stack 1, a change of stack 2 of the same repo pool starts', () => {
    expect(take(changer({ stackIds: [2] }), holder())).toEqual({ ok: true })
    // N together: the holder's stacks are all of `stacks`
    expect(take(changer({ stackIds: [3] }), holder({ stack: 1, stacks: [1, 2] }))).toEqual({ ok: true })
  })

  it("blocked: the holder's own stack, named in the reason", () => {
    expect(take(changer({ stackIds: [1] }), holder())).toMatchObject({ ok: false, name: 'docker', text: "docker held by final 'H' (stack 1: the quiet run's own stack)" })
    expect(take(changer({ stackIds: [2] }), holder({ stack: 1, stacks: [1, 2] }))).toMatchObject({ ok: false, text: "docker held by final 'H' (stack 2: the quiet run's own stack)" })
    // one of several named; and a stack the changer took from the pool counts as one it changes
    expect(take(changer({ stackIds: [1, 4] }), holder())).toMatchObject({ ok: false, text: "docker held by final 'H' (stack 1: the quiet run's own stack)" })
    expect(take(changer({ stackIds: [4], stack: 1 }), holder())).toMatchObject({ ok: false, text: "docker held by final 'H' (stack 1: the quiet run's own stack)" })
  })

  it('blocked: no stack named, with the text as before 1.9.5', () => {
    expect(take(changer(), holder())).toEqual({ ok: false, name: 'docker', holder: holder(), text: "docker held by final 'H'" })
    expect(take(changer({ stackIds: [] }), holder())).toMatchObject({ ok: false, text: "docker held by final 'H'" })
  })

  it("blocked: another repo's pool, or a changer without a pool, or a holder without a repo", () => {
    const why = "docker held by final 'H' (stack 2: another repo's pool)"
    expect(take(changer({ stackIds: [2], repo: 'other-repo-ffffffffffff' }), holder())).toMatchObject({ ok: false, text: why })
    expect(take(changer({ stackIds: [2], pool: undefined }), holder())).toMatchObject({ ok: false, text: why })
    expect(take(changer({ stackIds: [2], repo: undefined }), holder())).toMatchObject({ ok: false, text: why })
    expect(take(changer({ stackIds: [2] }), holder({ repo: undefined }))).toMatchObject({ ok: false })
  })

  it('blocked: a shared network (broker.stacks.sharedNetwork) or a broker.shared service, on either side', () => {
    const why = "docker held by final 'H' (stack 2: a shared network or broker.shared service is declared)"
    expect(take(changer({ stackIds: [2] }), holder({ machineWide: true }))).toMatchObject({ ok: false, text: why })
    expect(take(changer({ stackIds: [2], machineWide: true }), holder())).toMatchObject({ ok: false, text: why })
  })

  it('blocked: a holder quiet on every stack (no pool stack, no --own-stacks), as before 1.9.5', () => {
    const why = "docker held by final 'H' (stack 2: the quiet run is quiet on every stack)"
    expect(take(changer({ stackIds: [2] }), holder({ needs: [], stack: undefined }))).toMatchObject({ ok: false, text: why })
    expect(take(changer({ stackIds: [2] }), holder({ pool: undefined }))).toMatchObject({ ok: false, text: why })
    // naming stacks without --own-stacks binds nothing
    expect(take(changer({ stackIds: [2] }), holder({ needs: [], stack: undefined, stackIds: [1] }))).toMatchObject({ ok: false, text: why })
  })

  it('blocked: a pool holder that has not taken its stacks yet (its stack is not known)', () => {
    expect(take(changer({ stackIds: [2] }), holder({ stack: undefined }))).toMatchObject({ ok: false, text: "docker held by final 'H' (stack 2: the quiet run has not taken its pool stacks yet)" })
  })

  it('--own-stacks: a holder that names its stacks, or uses none from the pool, opts in', () => {
    const own = (more) => holder({ needs: [], stack: undefined, ownStacks: ['docker'], ...more })
    expect(take(changer({ stackIds: [2] }), own({ stackIds: [3] }))).toEqual({ ok: true })
    expect(take(changer({ stackIds: [3] }), own({ stackIds: [3] }))).toMatchObject({ ok: false, text: "docker held by final 'H' (stack 3: the quiet run's own stack)" })
    expect(take(changer({ stackIds: [2] }), own({}))).toEqual({ ok: true }) // uses no pool stack
    expect(take(changer(), own({}))).toMatchObject({ ok: false, text: "docker held by final 'H'" })
    // --own-stacks and the pool: its pool stacks count too, and wait until taken
    expect(take(changer({ stackIds: [1] }), own({ needs: ['stack'], stack: 1, stackIds: [3] }))).toMatchObject({ ok: false })
    expect(take(changer({ stackIds: [2] }), own({ needs: ['stack'], stackIds: [3] }))).toMatchObject({ ok: false })
  })

  it('either place: a waiting holder against a live changer goes by the same rule', () => {
    const waiting = holder({ needs: [], stack: undefined, ownStacks: ['docker'], stackIds: [3] })
    expect(take(waiting, changer({ stackIds: [2] }))).toEqual({ ok: true })
    expect(take(waiting, changer({ stackIds: [3] }))).toMatchObject({ ok: false, text: "docker held by builder 'C' (stack 3: the quiet run's own stack)" })
    expect(take(waiting, changer())).toMatchObject({ ok: false, text: "docker held by builder 'C'" })
    // a pool holder waiting has no stack yet: it waits for any changer, as before
    expect(take(holder({ stack: undefined }), changer({ stackIds: [2] }))).toMatchObject({ ok: false })
  })

  it('other names and other kinds are untouched: --needs docker, a quiet name that is not docker', () => {
    expect(take(changer({ changes: [], needs: ['docker'], stackIds: [2] }), holder({ quiet: [], needs: ['docker'] }))).toMatchObject({ ok: false, text: "docker held by final 'H'" })
    expect(take(changer({ changes: ['db'], stackIds: [2] }), holder({ quiet: ['db'] }))).toMatchObject({ ok: false, text: "db held by final 'H'" })
    expect(take(holder({ id: 'h2' }), holder())).toEqual({ ok: true }) // quiet runs share docker
  })
})

// ── parseNames and the arguments ─────────────────────────────────────────────

describe('116.6: parseNames reads --stack and --own-stacks; machineWide from the settings', () => {
  it('stackIds sorted without repeats; ownStacks with --quiet docker; machineWide from shared, network or the broker group', () => {
    expect(names.parseNames({ changes: 'docker', stackIds: '3,1,3' })).toEqual({ needs: [], quiet: [], changes: ['docker'], stackIds: [1, 3] })
    expect(names.parseNames({ quiet: 'docker', ownStacks: ['docker'], stackIds: [2] })).toEqual({ needs: [], quiet: ['docker'], changes: [], stackIds: [2], ownStacks: ['docker'] })
    expect(names.parseNames({ quiet: 'docker', ownStacks: true })).toMatchObject({ ownStacks: ['docker'] })
    expect(names.parseNames({ changes: 'docker', shared: ['gpu'] })).toMatchObject({ machineWide: true })
    expect(names.parseNames({ changes: 'docker', network: true })).toMatchObject({ machineWide: true })
    expect(names.parseNames({ quiet: 'docker', broker: { stacks: { sharedNetwork: true } } })).toMatchObject({ machineWide: true })
    expect(names.parseNames({ quiet: 'docker', broker: { shared: ['gpu'] } })).toMatchObject({ machineWide: true })
    expect(names.parseNames({ quiet: 'docker', broker: { stacks: { sharedNetwork: false } } })).not.toHaveProperty('machineWide')
    expect(names.parseNames({ needs: 'gpu', broker: { shared: ['gpu'] } })).toEqual({ needs: [], quiet: [], changes: [], uses: ['gpu'] }) // no docker: no flag
    expect(names.parseNames({ quiet: 'db', network: true })).not.toHaveProperty('machineWide')
    // its own output reads the same (broker.mjs parses again in acquire)
    const once = names.parseNames({ quiet: 'docker', ownStacks: ['docker'], stackIds: '4' })
    expect(names.parseNames(once)).toEqual(once)
  })

  it('a bad --stack or a flag without its docker name is an Error', () => {
    for (const [args, said] of [
      [{ changes: 'docker', stackIds: '0' }, '--stack: a pool stack number'],
      [{ changes: 'docker', stackIds: '65' }, '--stack: a pool stack number'],
      [{ changes: 'docker', stackIds: 'a' }, '--stack: a pool stack number'],
      [{ changes: 'docker', stackIds: '' }, '--stack: a pool stack number'],
      [{ changes: 'docker', stackIds: '1,2,3,4,5,6,7,8,9' }, '--stack: a pool stack number'],
      [{ stackIds: '2' }, '--stack <n> needs --changes docker'],
      [{ quiet: 'docker', stackIds: '2' }, '--stack <n> needs --changes docker'],
      [{ changes: 'docker', ownStacks: true }, '--own-stacks needs --quiet docker'],
      [{ ownStacks: true }, '--own-stacks needs --quiet docker'],
    ]) expect(() => names.parseNames(args), JSON.stringify(args)).toThrow(said)
  })
})

let nextPid = 990_000
function fakeChild() {
  const child = new EventEmitter()
  Object.assign(child, { pid: nextPid++, exitCode: null, signalCode: null })
  child.kill = () => true
  child.end = (code) => (Object.assign(child, { exitCode: code }), child.emit('exit', code, null))
  return child
}
const SETTINGS = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' }, commands: { stackUp: 'true' } }
/** A test system as process-kit-broker-names.test.mjs's: 40 CPUs, fake children, no docker watch; every run in repo R with a pool. */
function lab({ settings = SETTINGS, system = {} } = {}) {
  const state = temp('kit-bound-state-')
  const l = { state, out: '', err: '', spawned: [] }
  l.system = {
    ...broker.SYSTEM,
    cwd: () => HOME,
    stateDir: () => state,
    repo: () => ({ repo: R, worktree: HOME }),
    cpus: () => 40,
    loadavg: () => [0, 0, 0],
    busyCores: () => null, // the machine as given: not this machine's busy cores
    memory: () => ({ total: 64 * GIB, available: 32 * GIB }),
    memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings }),
    env: () => ({ ...BASE_ENV }),
    out: (text) => (l.out += text),
    err: (text) => (l.err += text),
    onSignals: () => () => {},
    loadWatch: () => null,
    spawn: (program, args, env) => {
      const child = fakeChild()
      l.spawned.push({ program, args, env, child })
      return child
    },
    ...system,
  }
  l.run = (...args) => broker.main(['run', ...args, '--', 'node', 'x'], l.system)
  return l
}
const leasesDir = (state) => join(state, 'leases')
const files = (state, ext) => (existsSync(leasesDir(state)) ? readdirSync(leasesDir(state)).filter((n) => n.endsWith(ext)) : [])
const leases = (state) => files(state, '.json').map((n) => JSON.parse(readFileSync(join(leasesDir(state), n), 'utf8')))
const childOf = (l, what) => l.spawned.find((one) => leases(l.state).some((x) => x.id === one.env.SAEN_LEASE && x.what === what))?.child
const startsOf = (l) => l.err.split('\n').filter((line) => line.includes(' starts with ')).map((line) => /'([^']+)'/.exec(line)[1])
function me() {
  const found = broker.SYSTEM.identity(process.pid)
  return { pid: process.pid, bootId: found.bootId, start: found.start }
}
/** A live lease of this process, as broker.mjs writes one. */
function writeLease(state, fields) {
  mkdirSync(leasesDir(state), { recursive: true, mode: 0o700 })
  const lease = { id: randomUUID(), ...me(), class: 'final', what: 'H', cpu: { min: 1, max: 1, grant: 1 }, mem: { min: 1, max: 1, grant: 1 }, since: Date.now(), needs: [], quiet: [], changes: [], ...fields }
  writeFileSync(join(leasesDir(state), `${lease.id}.json`), JSON.stringify(lease), { mode: 0o600 })
  return lease
}

describe('116.6: broker.mjs reads --stack and --own-stacks into the lease record', () => {
  it('the lease records stackIds, ownStacks and its repo and pool', async () => {
    const l = lab()
    const q = l.run('--class', 'final', '--quiet', 'docker', '--own-stacks', '--stack', '3,1', '--what', 'Q')
    await until(() => l.spawned.length === 1, 'Q starts')
    expect(leases(l.state)[0]).toMatchObject({ what: 'Q', quiet: ['docker'], stackIds: [1, 3], ownStacks: ['docker'], repo: R, pool: true })
    expect(leases(l.state)[0]).not.toHaveProperty('machineWide')
    l.spawned[0].child.end(0)
    expect(await q).toBe(0)
  }, LONG)

  it('a repo with broker.shared or broker.stacks.sharedNetwork: the lease is machineWide', async () => {
    for (const broker2 of [{ shared: ['gpu'] }, { stacks: { sharedNetwork: true } }]) {
      const l = lab({ settings: { ...SETTINGS, broker: { ...SETTINGS.broker, ...broker2 } } })
      const c = l.run('--changes', 'docker', '--stack', '2', '--what', 'C')
      await until(() => l.spawned.length === 1, 'C starts')
      expect(leases(l.state)[0]).toMatchObject({ changes: ['docker'], stackIds: [2], machineWide: true })
      l.spawned[0].child.end(0)
      expect(await c).toBe(0)
    }
  }, LONG)

  it('bad arguments exit 2 before a lease is asked for, with the usage', async () => {
    for (const args of [
      ['--stack', '2'], // no --changes docker
      ['--changes', 'docker', '--stack', '0'],
      ['--changes', 'docker', '--stack', '2', '--stack', '3'],
      ['--changes', 'docker', '--own-stacks'],
      ['--quiet', 'docker', '--own-stacks', '--own-stacks'],
      ['--quiet', 'docker', '--stack'],
    ]) {
      const l = lab()
      expect(await l.run(...args), args.join(' ')).toBe(2)
      expect(l.err).toContain('usage: node .saen/broker.mjs run')
      expect(files(l.state, '')).toEqual([])
    }
    const l = lab()
    expect(await l.run('--changes', 'docker', '--stack', '2', '--own-stacks')).toBe(2)
    expect(l.err).toContain('--own-stacks needs --quiet docker')
  }, LONG)

  it('after --, --stack and --own-stacks are the command\'s own', async () => {
    const l = lab()
    const done = broker.main(['run', '--what', 'X', '--', 'node', '--stack', '2', '--own-stacks'], l.system)
    await until(() => l.spawned.length === 1, 'X starts')
    expect(l.spawned[0].args).toEqual(['--stack', '2', '--own-stacks'])
    expect(leases(l.state)[0]).not.toHaveProperty('stackIds')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  }, LONG)

  it('stackArgs: status, release and cancel go through as before', () => {
    const seen = []
    names.stackArgs(['status'], (rest) => seen.push(rest), () => new Error('x'))
    expect(seen).toEqual([['status']])
  })
})

describe('116.6: a quiet pool holder on stack 1 (no flag); resets of stack 2, stack 1 and no stack', () => {
  it('stack 2 starts at once; stack 1 and no stack wait, each wait line naming why; both start once the holder ends', async () => {
    const l = lab()
    const held = writeLease(l.state, { needs: ['stack'], quiet: ['docker'], pool: true, repo: R, stack: 1, what: 'H' })
    const b = l.run('--changes', 'docker', '--stack', '2', '--what', 'B')
    await until(() => startsOf(l).includes('B'), 'the reset of stack 2 starts')
    const a = l.run('--changes', 'docker', '--stack', '1', '--what', 'A')
    const n = l.run('--changes', 'docker', '--what', 'N')
    await until(() => files(l.state, '.wait').length === 2, 'A and N wait')
    await sleep(500)
    expect(startsOf(l)).toEqual(['B'])
    expect(l.err).toMatch(/broker: builder 'A' waits 0 min: docker held by final 'H' \(stack 1: the quiet run's own stack\) \(queue \d+\)\n/)
    expect(l.err).toMatch(/broker: builder 'N' waits 0 min: docker held by final 'H' \(queue \d+\)\n/)
    rmSync(join(leasesDir(l.state), `${held.id}.json`))
    await until(() => startsOf(l).length === 3, 'A and N start')
    for (const what of ['A', 'B', 'N']) childOf(l, what).end(0)
    expect(await Promise.all([a, b, n])).toEqual([0, 0, 0])
  }, LONG)

  it('another repo, or a shared network in this repo: the reset of stack 2 waits', async () => {
    const l = lab()
    const held = writeLease(l.state, { needs: ['stack'], quiet: ['docker'], pool: true, repo: 'other-repo-ffffffffffff', stack: 1, what: 'H' })
    const b = l.run('--changes', 'docker', '--stack', '2', '--what', 'B')
    await until(() => files(l.state, '.wait').length === 1, 'B waits')
    expect(l.err).toMatch(/docker held by final 'H' \(stack 2: another repo's pool\)/)
    rmSync(join(leasesDir(l.state), `${held.id}.json`))
    await until(() => l.spawned.length === 1, 'B starts')
    l.spawned[0].child.end(0)
    expect(await b).toBe(0)

    const s = lab({ settings: { ...SETTINGS, broker: { ...SETTINGS.broker, stacks: { sharedNetwork: true } } } })
    const held2 = writeLease(s.state, { needs: ['stack'], quiet: ['docker'], pool: true, repo: R, stack: 1, what: 'H' })
    const b2 = s.run('--changes', 'docker', '--stack', '2', '--what', 'B')
    await until(() => files(s.state, '.wait').length === 1, 'B waits')
    expect(s.err).toMatch(/docker held by final 'H' \(stack 2: a shared network or broker.shared service is declared\)/)
    rmSync(join(leasesDir(s.state), `${held2.id}.json`))
    await until(() => s.spawned.length === 1, 'B starts')
    s.spawned[0].child.end(0)
    expect(await b2).toBe(0)
  }, LONG)
})

// ── the docker watch ─────────────────────────────────────────────────────────

describe("116.6: the holder's docker watch skips the events of stacks it does not use", () => {
  /** A fake docker events child and a system for watchDocker. */
  function watchLab(state) {
    const f = { lines: [], children: [] }
    f.system = {
      ...watch.SYSTEM,
      stateDir: () => state,
      env: () => ({ PATH: '/usr/bin' }),
      err: (text) => f.lines.push(...text.trimEnd().split('\n')),
      wall: () => Date.UTC(2026, 11, 17),
      timer: () => () => {},
      dockerChild: (args) => {
        const child = new EventEmitter()
        Object.assign(child, { pid: nextPid++, args, stdout: new PassThrough(), kill: () => true })
        f.children.push(child)
        return child
      },
    }
    f.write = (name, Type = 'container', Action = 'start', labels = {}) =>
      f.children.find((c) => c.args[0] === 'events').stdout.write(`${JSON.stringify({ Type, Action, Actor: { ID: 'a'.repeat(64), Attributes: { name, ...labels } }, time: 1_766_000_000 })}\n`)
    return f
  }
  const flush = () => new Promise((done) => setImmediate(done))

  it('watchDocker(lease, system, { skips }): a skipped event is neither recorded nor printed; the record has no tags', async () => {
    const state = temp('kit-bound-watch-')
    const f = watchLab(state)
    const asked = []
    const l = { id: randomUUID(), what: 'Q', quiet: ['docker'] }
    const w = watch.watchDocker(l, f.system, { skips: (event) => (asked.push(event), event.tags.stack === '2' || event.name.startsWith('t2')) })
    f.write('t2-db-1')
    f.write('db', 'container', 'stop', { 'saen.stack': '2' })
    f.write('t1-db-1')
    f.write('t2_default', 'network', 'connect')
    f.write('bridge', 'network', 'disconnect')
    await flush()
    w.stop()
    expect(watch.eventsOf(l.id, f.system).map((e) => `${e.type} ${e.action} ${e.name}`)).toEqual(['container start t1-db-1', 'network disconnect bridge'])
    expect(readFileSync(join(state, 'quiet', `${l.id}.jsonl`), 'utf8')).not.toContain('tags')
    expect(f.lines).toEqual(["broker: docker changed during quiet run 'Q': container start t1-db-1", "broker: docker changed during quiet run 'Q': network disconnect bridge"])
    expect(asked[1].tags).toEqual({ stack: '2', project: undefined })
  })

  it('a skips that throws keeps the event; without a scope every event is kept as before', async () => {
    const state = temp('kit-bound-watch-')
    const f = watchLab(state)
    const l = { id: randomUUID(), what: 'Q', quiet: ['docker'] }
    const w = watch.watchDocker(l, f.system, { skips: () => { throw new Error('x') } })
    f.write('t2-db-1')
    await flush()
    w.stop()
    expect(watch.eventsOf(l.id, f.system).length).toBe(1)
  })

  it("watchQuiet's skips: by the repo's pool file and the holder's lease as now noted; none while it is not bound", async () => {
    const l = lab()
    mkdirSync(join(l.state, 'stacks'), { recursive: true, mode: 0o700 })
    const pool = { repo: R, stacks: [{ n: 1, name: 't1', state: 'busy' }, { n: 2, name: 't2', state: 'free' }, { n: 10, name: 't10', state: 'free' }, { n: 3, state: 'free' }] }
    writeFileSync(join(l.state, 'stacks', `kit-repo-${'0'.repeat(16)}.json`), JSON.stringify(pool), { mode: 0o600 })
    writeFileSync(join(l.state, 'stacks', `other-${'1'.repeat(16)}.json`), JSON.stringify({ repo: 'x', stacks: [{ n: 1, name: 'u1' }] }), { mode: 0o600 })
    const held = writeLease(l.state, { needs: ['stack'], quiet: ['docker'], pool: true, repo: R, what: 'Q' }) // no stack yet
    let scope = null
    const fake = { watchDocker: (lease, system, given) => ((scope = given), { stop: () => {} }) }
    const w = await names.watchQuiet(held, { ...l.system, loadWatch: async () => fake })
    const skips = (name, tags = {}) => scope.skips({ time: 't', type: 'container', action: 'start', name, tags })
    expect(skips('t2-db-1')).toBe(false) // its stack is not taken yet: every event is kept
    writeFileSync(join(leasesDir(l.state), `${held.id}.json`), JSON.stringify({ ...held, stack: 1 }), { mode: 0o600 })
    expect(skips('t2-db-1')).toBe(true)
    expect(skips('t2_default')).toBe(true)
    expect(skips('x', { stack: '2' })).toBe(true)
    expect(skips('t1-db-1')).toBe(false)
    expect(skips('x', { stack: '1' })).toBe(false)
    expect(skips('u1-db-1')).toBe(false) // another repo's name is not a stack of this pool
    expect(skips('bridge')).toBe(false)
    // a saen.stack label, a compose project, a name or a name prefix; never a digits-only name or a number past 64
    expect(skips('t2')).toBe(true)
    expect(skips('x', { project: 't10' })).toBe(true)
    expect(skips('t10-db-1')).toBe(true)
    expect(skips('t1-web-1')).toBe(false) // t1 is not t10's prefix match, and its own
    expect(skips('x', { project: 't1' })).toBe(false)
    expect(skips('3-db-1')).toBe(false)
    expect(skips('t3-db-1')).toBe(false)
    expect(skips('x', { stack: '99' })).toBe(false)
    expect(skips('x', { stack: '3' })).toBe(true)
    // its stacks as now noted: with stacks [1, 2] (N together) stack 2 is its own
    writeFileSync(join(leasesDir(l.state), `${held.id}.json`), JSON.stringify({ ...held, stack: 1, stacks: [1, 2] }), { mode: 0o600 })
    expect(skips('t2-db-1')).toBe(false)
    expect(skips('t10-db-1')).toBe(true)
    writeFileSync(join(leasesDir(l.state), `${held.id}.json`), JSON.stringify({ ...held, stack: 1, machineWide: true }), { mode: 0o600 })
    expect(skips('t2-db-1')).toBe(false)
    // a holder quiet on every stack (no pool, no --own-stacks): nothing is skipped
    writeFileSync(join(leasesDir(l.state), `${held.id}.json`), JSON.stringify({ ...held, needs: [], pool: undefined, stack: 1 }), { mode: 0o600 })
    expect(skips('t2-db-1')).toBe(false)
    // --own-stacks naming stack 3, no pool stack: the events of 1 and 2 are skipped, 3's kept
    writeFileSync(join(leasesDir(l.state), `${held.id}.json`), JSON.stringify({ ...held, needs: [], ownStacks: ['docker'], stackIds: [3] }), { mode: 0o600 })
    expect(skips('t2-db-1')).toBe(true)
    expect(skips('x', { stack: '3' })).toBe(false)
    w.stop()
  }, LONG)
})

// ── the setting ──────────────────────────────────────────────────────────────

describe('116.6: broker.stacks.sharedNetwork in the settings', () => {
  const settingsOf = async (stacksPart) => {
    const dir = temp('kit-bound-optin-')
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env: { ...BASE_ENV, HOME: dir } })
    mkdirSync(join(dir, '.saen'))
    const file = { ...JSON.parse(readFileSync(join(REPO, 'tests', 'fixtures', 'kit', 'opt-in', 'repo-d.json'), 'utf8')), broker: { stacks: stacksPart } }
    writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(file))
    return (await import(pathToFileURL(join(SAEN, 'opt-in.mjs')).href)).readWorkTreeSettings(dir)
  }
  it('true or false when given, absent when not; anything else is an error naming the key', async () => {
    for (const value of [true, false]) {
      const read = await settingsOf({ sharedNetwork: value })
      expect(read.errors).toEqual([])
      expect(read.settings.broker.stacks.sharedNetwork).toBe(value)
    }
    expect((await settingsOf({})).settings.broker.stacks).not.toHaveProperty('sharedNetwork')
    expect(JSON.stringify((await settingsOf({ sharedNetwork: 'yes' })).errors)).toContain('broker.stacks.sharedNetwork')
  })
})
