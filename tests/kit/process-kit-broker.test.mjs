/**
 * process-kit-broker.test.mjs — story 104.2: the resource broker core, `kit/core/.saen/broker.mjs`.
 *
 * Most tests run main or acquire in this process with a test system: its own CPUs, load, memory, settings, state
 * folder and, where a test needs to say when a command ends, a fake child process. Process identity is the real
 * one (run-ledger.mjs's), so a lease or a lock "of a dead process" names a process this test started and waited
 * for. Every state folder is a new folder under the system's temporary folder, never ~/.saen-kit. One test starts
 * the broker as its own node process and kills it with SIGKILL; it is started through a small runner file that
 * passes a test system, because this machine's own load must not decide the test.
 *
 * KIT_BROKER_SCRIPT can name another copy of the script (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { cpus as osCpus, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_BROKER_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker.mjs')
const LONG = 120_000
const GIB = 1024 ** 3
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

const scratch = []
const started = []
afterAll(() => {
  for (const child of started) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-broker-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}
/** A new state folder; throws unless it is under the temporary folder. */
function newState() {
  const d = temp('kit-broker-state-')
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  return d
}
const HOME = temp('kit-broker-home-')
const BASE_ENV = { PATH: process.env.PATH ?? '', HOME, TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

let broker
beforeAll(async () => {
  broker = await import(pathToFileURL(SCRIPT).href)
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

const SETTINGS = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'auto' } }

/** A fake child process: the test ends it with end(code, signal). */
let nextPid = 900_000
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

/**
 * A test system: 12 CPUs, reserve 4 (room for 8), no load, 64 GB with 32 available. `fake: true` gives fake
 * children (lab.spawned), otherwise commands really run. lab.out and lab.err collect what is printed.
 */
function lab({ state = newState(), cpus = 12, load = 0, total = 64, available = 32, settings = SETTINGS, fake = true, env = {}, system = {} } = {}) {
  const l = { state, out: '', err: '', spawned: [], signalHandlers: [] }
  l.system = {
    ...broker.SYSTEM,
    cwd: () => HOME,
    stateDir: () => state,
    cpus: () => cpus,
    loadavg: () => [load, load, load],
    memory: () => ({ total: total * GIB, available: available * GIB }),
    memoryUse: () => 0,
    settings: () => (settings === null ? { ok: false, errors: ['a bad key'], settings: SETTINGS } : { ok: true, errors: [], settings }),
    env: () => ({ ...BASE_ENV, ...env }),
    out: (text) => (l.out += text),
    err: (text) => (l.err += text),
    onSignals: (handler) => {
      l.signalHandlers.push(handler)
      return () => l.signalHandlers.splice(l.signalHandlers.indexOf(handler), 1)
    },
    ...(fake
      ? {
          spawn: (program, args, envOf) => {
            const child = fakeChild()
            l.spawned.push({ program, args, env: envOf, child })
            return child
          },
        }
      : {}),
    ...system,
  }
  l.run = (args) => broker.main(args, l.system)
  return l
}

const leasesDir = (state) => join(state, 'leases')
const entries = (state, ext) => (existsSync(leasesDir(state)) ? readdirSync(leasesDir(state)).filter((n) => n.endsWith(ext)) : [])
const leases = (state) => entries(state, '.json').map((n) => JSON.parse(readFileSync(join(leasesDir(state), n), 'utf8')))

/** The identity of a real process, as the broker reads it. */
function idOf(pid) {
  const found = broker.SYSTEM.identity(pid)
  if (found.is !== 'running') throw new Error(`process ${pid} cannot be read`)
  return { pid, bootId: found.bootId, start: found.start }
}
/** A process that has ended: its identity is gone. */
function deadPid() {
  return spawnSync(process.execPath, ['-e', '']).pid
}
function writeLease(state, { pid = process.pid, cpu = 2, mem = 1, cls = 'builder', what = 'other', ident = null } = {}) {
  mkdirSync(leasesDir(state), { recursive: true, mode: 0o700 })
  const id = randomUUID()
  const who = ident ?? idOf(pid)
  const lease = { id, ...who, class: cls, what, cpu: { min: 1, max: cpu, grant: cpu }, mem: { min: 1, max: mem, grant: mem }, since: Date.now() }
  writeFileSync(join(leasesDir(state), `${id}.json`), JSON.stringify(lease), { mode: 0o600 })
  return id
}
/** Starts one run with a fake child; resolves to its exit code. */
const runFake = (l, ...args) => l.run(['run', ...args, '--', 'node', 'x'])

// ── DW-1: leases and grants ─────────────────────────────────────────────────

describe('DW-1: run grants from free CPU and memory, runs the command, frees the lease', () => {
  it('runs the command without a shell with SAEN_LEASE, SAEN_CPUS, SAEN_MEM_GB and {cpus}, returns its code, removes the lease', async () => {
    const l = lab({ fake: false })
    const report = join(temp(), 'report.json')
    const code = 'const fs = require("fs"); const [f, a, b] = process.argv.slice(1); const leaseFile = process.env.SAEN_STATE_DIR_FOR_TEST + "/leases/" + process.env.SAEN_LEASE + ".json"; fs.writeFileSync(f, JSON.stringify({ env: [process.env.SAEN_LEASE, process.env.SAEN_CPUS, process.env.SAEN_MEM_GB], a, b, mode: fs.statSync(leaseFile).mode & 0o777, lease: JSON.parse(fs.readFileSync(leaseFile, "utf8")) })); process.exit(7)'
    l.system = { ...l.system, env: () => ({ ...BASE_ENV, SAEN_STATE_DIR_FOR_TEST: l.state }) }
    const exit = await l.run(['run', '--cpu', '2-6', '--mem', '1-4G', '--what', 'unit', '--', process.execPath, '-e', code, report, '{cpus}', '$(echo hi);x'])
    expect(exit).toBe(7)
    const seen = JSON.parse(readFileSync(report, 'utf8'))
    expect(seen.env[0]).toMatch(UUID)
    expect(seen.env.slice(1)).toEqual(['6', '4'])
    expect([seen.a, seen.b]).toEqual(['6', '$(echo hi);x'])
    expect(seen.mode).toBe(0o600)
    expect(Object.keys(seen.lease).sort()).toEqual(['bootId', 'class', 'cpu', 'id', 'mem', 'pid', 'since', 'start', 'what'])
    expect(seen.lease).toMatchObject({ id: seen.env[0], pid: process.pid, class: 'builder', what: 'unit', cpu: { min: 2, max: 6, grant: 6 }, mem: { min: 1, max: 4, grant: 4 } })
    expect(entries(l.state, '.json')).toEqual([])
    expect(l.err).toContain("broker: builder 'unit' starts with 6 CPUs, 4 GB\n")
    expect(l.err).toContain("broker: builder 'unit' finished with exit 7\n")
  }, LONG)

  it('other live leases take their grant; a lease whose process is gone is free and removed', async () => {
    const l = lab()
    writeLease(l.state, { cpu: 5, mem: 10 })
    const dead = writeLease(l.state, { ident: { pid: deadPid(), bootId: idOf(process.pid).bootId, start: '1' }, cpu: 8, mem: 20 })
    const done = runFake(l, '--cpu', '1-8', '--mem', '1-30G')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env).toMatchObject({ SAEN_CPUS: '3', SAEN_MEM_GB: '14' }) // 8-5 CPUs; 32-8-10 GB
    expect(entries(l.state, '.json')).not.toContain(`${dead}.json`)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('a load per CPU over workers.maxLoad lowers free CPU by the load beyond the grants and the reserve, at most half the room', async () => {
    const high = lab({ load: 7 }) // 7/12 > 0.5: lowered by 7-0-4 = 3, so 8-3 = 5
    const one = runFake(high, '--cpu', '1-8')
    await until(() => high.spawned.length === 1, 'the start')
    expect(high.spawned[0].env.SAEN_CPUS).toBe('5')
    high.spawned[0].child.end(0)
    await one
    const capped = lab({ load: 10 }) // lowered by 10-0-4 = 6, but at most (12-4)/2 = 4: 8-4 = 4
    const three = runFake(capped, '--cpu', '1-8')
    await until(() => capped.spawned.length === 1, 'the start')
    expect(capped.spawned[0].env.SAEN_CPUS).toBe('4')
    capped.spawned[0].child.end(0)
    await three
    const low = lab({ load: 5 }) // 5/12 < 0.5: not lowered
    const two = runFake(low, '--cpu', '1-8')
    await until(() => low.spawned.length === 1, 'the start')
    expect(low.spawned[0].env.SAEN_CPUS).toBe('8')
    low.spawned[0].child.end(0)
    await two
  })

  it('returns 128 + the signal for a command a signal ended, 127 for a missing one, and forwards signals', async () => {
    const l = lab()
    const done = runFake(l)
    await until(() => l.spawned.length === 1, 'the start')
    for (const handler of [...l.signalHandlers]) handler('SIGTERM')
    expect(l.spawned[0].child.signals).toEqual(['SIGTERM'])
    l.spawned[0].child.end(null, 'SIGTERM')
    expect(await done).toBe(143)
    const real = lab({ fake: false })
    expect(await real.run(['run', '--', join(temp(), 'no-such-program')])).toBe(127)
    expect(entries(real.state, '.json')).toEqual([])
  })
})

// ── DW-2: the queue, the classes, the wake-up ────────────────────────────────

describe('DW-2: the queue waits in class order and is woken within 2 s', () => {
  it('starts the waiting runs in class order (release, final, builder, nightly), then arrival', async () => {
    const l = lab({ cpus: 6 }) // room for 2
    const first = runFake(l, '--cpu', '2-2', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A')
    const waiting = []
    for (const [cls, what] of [['nightly', 'B'], ['builder', 'C'], ['release', 'D'], ['builder', 'E']]) {
      waiting.push(runFake(l, '--class', cls, '--cpu', '2-2', '--what', what))
      await until(() => entries(l.state, '.wait').length === waiting.length, `${what} waits`)
    }
    for (let at = 0; at < 4; at += 1) {
      l.spawned[at].child.end(0)
      await until(() => l.spawned.length === at + 2, 'the next start')
    }
    l.spawned[4].child.end(0)
    expect(await Promise.all([first, ...waiting])).toEqual([0, 0, 0, 0, 0])
    const order = l.err.split('\n').filter((line) => line.includes('starts with')).map((line) => /'(\w)'/.exec(line)[1])
    expect(order).toEqual(['A', 'D', 'C', 'E', 'B'])
    expect(l.err).toContain("broker: nightly 'B' waits for 2 CPUs and 1 GB (queue 1)\n")
    expect(l.err).toContain("broker: builder 'E' waits for 2 CPUs and 1 GB (queue 3)\n")
    expect(entries(l.state, '')).toEqual([])
  }, LONG)

  for (const watched of [true, false]) {
    it(`a waiting run starts within 2 s of a release (${watched ? 'the folder watch' : 'the timer alone'})`, async () => {
      const l = lab({ cpus: 6, system: watched ? {} : { watch: () => () => {} } })
      const a = runFake(l, '--cpu', '2-2', '--what', 'A')
      await until(() => l.spawned.length === 1, 'A')
      const b = runFake(l, '--cpu', '2-2', '--what', 'B')
      await until(() => entries(l.state, '.wait').length === 1, 'B waits')
      await sleep(300)
      expect(l.spawned.length).toBe(1)
      const freed = Date.now()
      l.spawned[0].child.end(0)
      await until(() => l.spawned.length === 2, 'B starts', 5_000)
      expect(Date.now() - freed).toBeLessThan(2_000)
      l.spawned[1].child.end(0)
      expect(await Promise.all([a, b])).toEqual([0, 0])
    }, LONG)
  }

  it('F6: a later lower run waits behind a waiting higher run, even when it would fit; only the first in line starts', async () => {
    const l = lab({ cpus: 32 }) // room for 28
    const b1 = writeLease(l.state, { cpu: 20 })
    const fin = runFake(l, '--class', 'final', '--cpu', '16', '--what', 'FINAL')
    await until(() => entries(l.state, '.wait').length === 1, 'FINAL waits')
    await sleep(5) // a later arrival
    const b2 = runFake(l, '--cpu', '4-8', '--what', 'B2')
    await until(() => entries(l.state, '.wait').length === 2, 'B2 waits')
    await sleep(300)
    expect(l.spawned.length).toBe(0)
    expect(l.err).toContain("broker: builder 'B2' waits for 4 CPUs and 1 GB (queue 2)\n")
    expect(await broker.release(b1, l.system)).toBe(true)
    await until(() => l.spawned.length === 2, 'both start')
    expect(l.err.split('\n').filter((line) => line.includes('starts with'))).toEqual(["broker: final 'FINAL' starts with 16 CPUs, 4 GB", "broker: builder 'B2' starts with 8 CPUs, 4 GB"])
    l.spawned[0].child.end(0)
    l.spawned[1].child.end(0)
    expect(await Promise.all([fin, b2])).toEqual([0, 0])
  }, LONG)

  it('a signal while waiting leaves the queue and returns 128 + the signal', async () => {
    const l = lab({ cpus: 6 })
    const a = runFake(l, '--cpu', '2-2')
    await until(() => l.spawned.length === 1, 'A')
    const b = runFake(l, '--cpu', '2-2')
    await until(() => entries(l.state, '.wait').length === 1, 'B waits')
    for (const handler of [...l.signalHandlers]) handler('SIGINT')
    expect(await b).toBe(130)
    expect(entries(l.state, '.wait')).toEqual([])
    l.spawned[0].child.end(0)
    expect(await a).toBe(0)
    expect(l.spawned.length).toBe(1)
  })
})

// ── DW-3: the lock and the holds ─────────────────────────────────────────────

// ── lead rulings R1-R3 ───────────────────────────────────────────────────────

describe('R1: default ranges', () => {
  it('without --cpu and --mem a run asks for 1-4 CPUs and 1-4 GB; a minimum alone keeps a maximum of 4, never below it', async () => {
    const l = lab()
    const runs = [runFake(l), runFake(l, '--cpu', '3', '--mem', '2G'), runFake(l, '--cpu', '6', '--mem', '5G')]
    await until(() => l.spawned.length === 2, 'two starts')
    await until(() => entries(l.state, '.wait').length === 1, 'the third waits') // 8 - 4 - 4 = 0 CPUs left
    expect(leases(l.state).map((x) => [x.cpu.min, x.cpu.max, x.cpu.grant, x.mem.min, x.mem.max, x.mem.grant]).sort()).toEqual([
      [1, 4, 4, 1, 4, 4],
      [3, 4, 4, 2, 4, 4],
    ])
    l.spawned[0].child.end(0)
    l.spawned[1].child.end(0)
    await until(() => l.spawned.length === 3, 'the third starts')
    expect(leases(l.state)[0]).toMatchObject({ cpu: { min: 6, max: 6, grant: 6 }, mem: { min: 5, max: 5, grant: 5 } })
    l.spawned[2].child.end(0)
    expect(await Promise.all(runs)).toEqual([0, 0, 0])
  })
})

describe('R2: memory is counted once', () => {
  it("another lease takes only the part of its grant it does not use yet", async () => {
    const l = lab({ system: { memoryUse: () => 6 * GIB } })
    writeLease(l.state, { mem: 10 })
    expect(broker.snapshot(l.system).free.mem).toBe(20) // 32 - 8 - (10 - 6)
    const over = lab({ state: l.state, system: { memoryUse: () => 12 * GIB } })
    expect(broker.snapshot(over.system).free.mem).toBe(24) // using more than its grant takes nothing more
    const unread = lab({ state: l.state, system: { memoryUse: () => null } })
    expect(broker.snapshot(unread.system).free.mem).toBe(14) // what cannot be read counts as the whole grant
  })

  it("reads a lease's scope from memory.current through the system", async () => {
    const l = lab()
    const read = []
    const readFile = (path) => {
      read.push(path)
      return path.endsWith('memory.current') ? Buffer.from(`${6 * GIB}\n`) : broker.SYSTEM.readFile(path)
    }
    const system = { ...l.system, memoryUse: broker.SYSTEM.memoryUse, readFile }
    const id = writeLease(l.state, { mem: 10 })
    const file = join(leasesDir(l.state), `${id}.json`)
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), scope: 'user.slice/app.slice/saen-x.scope' }), { mode: 0o600 })
    expect(broker.snapshot(system).free.mem).toBe(20)
    expect(read).toContain('/sys/fs/cgroup/user.slice/app.slice/saen-x.scope/memory.current')
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), scope: '../../etc/x.scope' }), { mode: 0o600 })
    expect(broker.snapshot(system).free.mem).toBe(14) // a scope that leaves the cgroup folder is not read
  })

  it.runIf(process.platform === 'linux')("without a scope, reads the RSS of the lease process's tree", async () => {
    const child = spawn(process.execPath, ['-e', 'const b = Buffer.alloc(300 * 2 ** 20, 1); setInterval(() => b[0]++, 1000)'], { stdio: 'ignore' })
    started.push(child)
    const l = lab()
    l.system = { ...l.system, memoryUse: broker.SYSTEM.memoryUse }
    writeLease(l.state, { mem: 4 }) // the lease of this process, whose child holds 300 MB
    await until(() => broker.snapshot(l.system).free.mem >= 20.3, 'the child counted')
    expect(broker.snapshot(l.system).free.mem).toBeLessThan(24)
    child.kill('SIGKILL')
  }, LONG)
})

describe('R3: progress under outside load', () => {
  it('with load 60 on 32 CPUs and no lease, a builder starts; with no free room at all it starts at its minimum', async () => {
    const plain = lab({ cpus: 32, load: 60 })
    const one = runFake(plain, '--cpu', '2-8')
    await until(() => plain.spawned.length === 1, 'the start')
    expect(plain.spawned[0].env.SAEN_CPUS).toBe('8') // 28 - min(52, 14) = 14 free
    plain.spawned[0].child.end(0)
    await one
    const full = lab({ cpus: 32, load: 60, available: 9 }) // 1 GB of memory free: below the minimum asked
    writeFileSync(join(full.state, 'holds.jsonl'), `${JSON.stringify({ hold: randomUUID(), ...idOf(process.pid), what: 'suite', since: Date.now(), cpu: 28 })}\n`, { mode: 0o600 })
    const two = runFake(full, '--cpu', '2-8', '--mem', '3-4G')
    await until(() => full.spawned.length === 1, 'the start')
    expect(full.spawned[0].env).toMatchObject({ SAEN_CPUS: '2', SAEN_MEM_GB: '3' })
    const three = runFake(full, '--cpu', '2-8')
    await until(() => entries(full.state, '.wait').length === 1, 'the next waits: a lease is live')
    full.spawned[0].child.end(0)
    await until(() => full.spawned.length === 2, 'the next starts')
    full.spawned[1].child.end(0)
    expect(await Promise.all([two, three])).toEqual([0, 0])
  })

  it('with a live lease and the same load, free CPU never drops below (CPUs - reserve) / 2 less the grants', async () => {
    const l = lab({ cpus: 32, load: 60 })
    writeLease(l.state, { cpu: 4 })
    expect(broker.snapshot(l.system).free.cpu).toBe(10) // 28 - 4 - min(60 - 4 - 4, 14)
    const more = lab({ cpus: 32, load: 200, state: l.state })
    expect(broker.snapshot(more.system).free.cpu).toBe(10)
  })
})

describe('DW-3: one lock with a stale rule; holds take their share', () => {
  const lockFile = (state) => join(leasesDir(state), '.lock')
  const writeLock = (state, holder) => {
    mkdirSync(leasesDir(state), { recursive: true, mode: 0o700 })
    writeFileSync(lockFile(state), JSON.stringify(holder), { mode: 0o600 })
  }

  it('a lock whose holder is dead is taken over', async () => {
    const l = lab()
    writeLock(l.state, { pid: deadPid(), bootId: idOf(process.pid).bootId, start: '1', at: Date.now(), token: 'x' })
    const done = runFake(l)
    await until(() => l.spawned.length === 1, 'the start', 10_000)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    expect(existsSync(lockFile(l.state))).toBe(false)
  })

  it('a lock older than the stale limit is taken over, even with a live holder', async () => {
    const l = lab()
    writeLock(l.state, { ...idOf(process.pid), at: Date.now() - 60_000, token: 'x' })
    const done = runFake(l)
    await until(() => l.spawned.length === 1, 'the start', 10_000)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('a fresh lock of a live holder makes the run wait; leases change only once it is gone', async () => {
    const l = lab()
    writeLock(l.state, { ...idOf(process.pid), at: Date.now(), token: 'x' })
    const done = runFake(l)
    await sleep(500)
    expect(l.spawned.length).toBe(0)
    expect(entries(l.state, '.json')).toEqual([])
    rmSync(lockFile(l.state))
    await until(() => l.spawned.length === 1, 'the start', 10_000)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('F8: a live holder keeps its lock for 60 s (a 12 s old lock makes the run wait); then it is taken over with one line', async () => {
    const l = lab()
    const me = idOf(process.pid)
    writeLock(l.state, { ...me, at: Date.now() - 12_000, token: 'x' })
    const done = runFake(l)
    await sleep(500)
    expect(l.spawned.length).toBe(0)
    writeLock(l.state, { ...me, at: Date.now() - 61_000, token: 'x' })
    await until(() => l.spawned.length === 1, 'the start', 10_000)
    expect(l.err).toContain(`broker: the lock's holder (pid ${process.pid}) is alive but held it for 60 s; taken over\n`)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('F8: a lock that cannot be read is taken over by its age, 10 s', async () => {
    const l = lab()
    writeLock(l.state, {})
    writeFileSync(lockFile(l.state), '')
    const fresh = runFake(l)
    await sleep(500)
    expect(l.spawned.length).toBe(0)
    const old = new Date(Date.now() - 11_000)
    utimesSync(lockFile(l.state), old, old)
    await until(() => l.spawned.length === 1, 'the start', 10_000)
    l.spawned[0].child.end(0)
    expect(await fresh).toBe(0)
  })

  it('live holds take their stated CPUs, or 1; released and dead holds take none', async () => {
    const l = lab()
    const me = idOf(process.pid)
    const lines = [
      { hold: randomUUID(), ...me, what: 'suite', since: Date.now(), cpu: 3 },
      { hold: randomUUID(), ...me, what: 'turn x', since: Date.now() },
      { hold: randomUUID(), ...me, pid: deadPid(), what: 'gone', since: Date.now(), cpu: 4 },
    ]
    const released = { hold: randomUUID(), ...me, what: 'done', since: Date.now(), cpu: 2 }
    writeFileSync(join(l.state, 'holds.jsonl'), [...lines, released, { released: released.hold }].map((x) => JSON.stringify(x)).join('\n') + '\n', { mode: 0o600 })
    const done = runFake(l, '--cpu', '1-8')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env.SAEN_CPUS).toBe('4') // 8 - 3 - 1
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })
})

// ── DW-4: status, release, SAEN_BROKER=off, exit codes, exports ─────────────

describe('DW-4: status, release, the off switch, exit codes and exports', () => {
  it('status prints the leases with their grants, the queue and caps', async () => {
    const l = lab({ cpus: 6 })
    const a = runFake(l, '--cpu', '2-2', '--what', 'suite one')
    await until(() => l.spawned.length === 1, 'A')
    const b = runFake(l, '--class', 'final', '--cpu', '2', '--mem', '3G', '--what', 'final gate')
    await until(() => entries(l.state, '.wait').length === 1, 'B waits')
    const s = lab({ cpus: 6, state: l.state })
    expect(await s.run(['status'])).toBe(0)
    const id = l.spawned[0].env.SAEN_LEASE
    expect(s.out).toMatch(/^caps: off \(/m)
    expect(s.out).toContain('free: 0 CPUs and')
    expect(s.out).toContain('leases: 1\n')
    expect(s.out).toMatch(new RegExp(`^  ${id}  builder  'suite one'  2 CPUs \\(2-2\\)  \\d+(\\.\\d)? GB`, 'm'))
    expect(s.out).toContain('queue: 1\n')
    expect(s.out).toMatch(/^ {2}1\. [0-9a-f-]{36}  final  'final gate'  needs 2 CPUs and 3 GB/m)
    l.spawned[0].child.end(0)
    await until(() => l.spawned.length === 2, 'B')
    l.spawned[1].child.end(0)
    expect(await Promise.all([a, b])).toEqual([0, 0])
  })

  it('release <id> frees a lease; an unknown id exits 1, a bad one 2', async () => {
    const l = lab()
    const id = writeLease(l.state, { cpu: 8 })
    expect(broker.grantOf(id, l.system)).toEqual({ cpu: 8, mem: 1 })
    expect(await l.run(['release', id])).toBe(0)
    expect(entries(l.state, '.json')).toEqual([])
    expect(broker.grantOf(id, l.system)).toBeNull()
    expect(await l.run(['release', id])).toBe(1)
    expect(await l.run(['release', 'nope'])).toBe(2)
  })

  it('SAEN_BROKER=off runs the command directly and says so', async () => {
    const l = lab({ env: { SAEN_BROKER: 'off' } })
    const done = runFake(l, '--cpu', '3-5')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.err).toBe('broker: off (SAEN_BROKER=off), running directly\n')
    expect(l.spawned[0].env.SAEN_LEASE).toBeUndefined()
    expect(l.spawned[0].env).toMatchObject({ SAEN_CPUS: '5', SAEN_MEM_GB: '4' })
    expect(existsSync(leasesDir(l.state))).toBe(false)
    l.spawned[0].child.end(4)
    expect(await done).toBe(4)
  })

  it('F11: SAEN_BROKER=off says which names it does not hold, and sets SAEN_MEM_GB to the --mem maximum', async () => {
    const l = lab({ env: { SAEN_BROKER: 'off' } })
    const done = runFake(l, '--mem', '2-6G', '--needs', 'stack', '--quiet', 'docker')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.err).toBe('broker: off (SAEN_BROKER=off), running directly; not held: --needs stack, --quiet docker\n')
    expect(l.spawned[0].env).toMatchObject({ SAEN_CPUS: '4', SAEN_MEM_GB: '6' })
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('a signal before a failed spawn reports its error signals nobody: a child with no PID is never killed (PID 0 is the group)', async () => {
    const l = lab()
    let child
    l.system = { ...l.system, spawn: () => ((child = Object.assign(fakeChild(), { pid: undefined })), child) }
    const done = runFake(l)
    await until(() => child !== undefined, 'the spawn')
    for (const handler of [...l.signalHandlers]) handler('SIGTERM')
    expect(child.signals).toEqual([])
    child.emit('error', Object.assign(new Error('spawn x ENOENT'), { code: 'ENOENT' }))
    expect(await done).toBe(127)
  })

  it('exit 2 for bad arguments and an unknown class, 3 for settings in error and another platform', async () => {
    for (const args of [[], ['run'], ['run', '--'], ['run', '--cpu', '0', '--', 'x'], ['run', '--cpu', '4-2', '--', 'x'], ['run', '--mem', '2', '--', 'x'], ['run', '--what', 'a/b', '--', 'x'], ['status', 'x'], ['other']]) {
      expect(await lab().run(args), JSON.stringify(args)).toBe(2)
    }
    const odd = lab()
    expect(await odd.run(['run', '--class', 'urgent', '--', 'x'])).toBe(2)
    expect(odd.err).toContain('the class must be release, final, builder or nightly')
    expect(await lab({ settings: null }).run(['run', '--', 'x'])).toBe(3)
    expect(await lab({ system: { platform: 'win32' } }).run(['run', '--', 'x'])).toBe(3)
    for (const reserveCpu of [-1, 1.5, '4']) {
      const bad = lab({ settings: { ...SETTINGS, broker: { reserveCpu, reserveMemGb: 8, caps: 'auto' } } })
      expect(await bad.run(['run', '--', 'x']), String(reserveCpu)).toBe(3) // a settings shape error, never clamped
    }
    const badMem = lab({ settings: { ...SETTINGS, broker: { reserveCpu: 4, reserveMemGb: -1, caps: 'auto' } } })
    expect(await badMem.run(['run', '--', 'x'])).toBe(3)
  })

  it('reads the settings through opt-in.mjs at HEAD; without a broker group the defaults hold (reserve 4)', async () => {
    const dir = join(temp(), 'repo')
    mkdirSync(join(dir, '.saen'), { recursive: true })
    const git = (...args) => spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, env: BASE_ENV })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(dir, '.saen', 'process.json'), '{ "schemaVersion": 1 }\n')
    git('add', '-A')
    git('commit', '-qm', 'settings')
    const l = lab({ cpus: 6 })
    l.system = { ...l.system, cwd: () => dir, settings: broker.SYSTEM.settings }
    expect(await runFake(l, '--cpu', '3')).toBe(2) // 6 - 4 = 2 CPUs of room
    const done = runFake(l, '--cpu', '2')
    await until(() => l.spawned.length === 1, 'the start')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('exports SYSTEM, main, acquire, release, grantOf and snapshot; acquire and snapshot work as the contract says', async () => {
    const l = lab()
    const lease = await broker.acquire({ class: 'final', cpu: { min: 2, max: 3 }, mem: { min: 1, max: 2 }, what: 'from a script' }, l.system)
    expect(lease).toMatchObject({ class: 'final', what: 'from a script', cpu: { grant: 3 }, mem: { grant: 2 }, pid: process.pid })
    const view = broker.snapshot(l.system)
    expect(Object.keys(view).sort()).toEqual(['caps', 'free', 'leases', 'queue'])
    expect(view.leases.map((x) => x.id)).toEqual([lease.id])
    expect(view.free).toEqual({ cpu: 5, mem: 22 })
    expect(view.caps).toMatchObject({ on: false })
    expect(await broker.release(lease.id, l.system)).toBe(true)
    expect(broker.snapshot(l.system).leases).toEqual([])
  })
})

// ── the break-it list ────────────────────────────────────────────────────────

describe('break-it', () => {
  it('20 runs at once with room for 4: 4 run, 16 wait, all finish, no lease left', async () => {
    const l = lab() // room for 8 CPUs, 2 each (and 2 GB each: without --mem the first run would take all the free memory)
    let running = 0
    let most = 0
    const spawn = l.system.spawn
    l.system = {
      ...l.system,
      spawn: (...args) => {
        const child = spawn(...args)
        running += 1
        most = Math.max(most, running)
        setTimeout(() => {
          running -= 1
          child.end(0)
        }, 20 + Math.floor(Math.random() * 60))
        return child
      },
    }
    const runs = Array.from({ length: 20 }, (_, at) => runFake(l, '--cpu', '2-2', '--mem', '1-2G', '--what', `r${at}`))
    await until(() => entries(l.state, '.wait').length === 16 || l.spawned.length > 4, 'the queue')
    const codes = await Promise.all(runs)
    expect(codes).toEqual(Array(20).fill(0))
    expect(l.spawned.length).toBe(20)
    expect(most).toBe(4)
    expect(l.err.split('\n').filter((line) => line.includes(' waits for ')).length).toBeGreaterThanOrEqual(16)
    expect(entries(l.state, '')).toEqual([])
  }, LONG)

  it('a broker killed with SIGKILL leaves a lease that is free for the next run', async () => {
    const state = newState()
    const runner = join(temp(), 'runner.mjs')
    writeFileSync(
      runner,
      `import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}\n` +
        `process.exitCode = await main(process.argv.slice(2), { ...SYSTEM, cpus: () => 12, loadavg: () => [0, 0, 0], memory: () => ({ total: 64 * 2 ** 30, available: 32 * 2 ** 30 }), settings: () => ({ ok: true, errors: [], settings: ${JSON.stringify(SETTINGS)} }) })\n`,
    )
    const child = spawn(process.execPath, [runner, 'run', '--cpu', '8', '--', process.execPath, '-e', 'setTimeout(() => {}, 60000)'], {
      cwd: HOME,
      env: { ...BASE_ENV, SAEN_STATE_DIR: state },
      stdio: 'ignore',
      detached: true,
    })
    started.push(child)
    await until(() => entries(state, '.json').length === 1, 'the lease')
    expect(leases(state)[0]).toMatchObject({ pid: child.pid, cpu: { grant: 8 } })
    process.kill(-child.pid, 'SIGKILL') // the broker and its command
    await until(() => child.exitCode !== null || child.signalCode !== null, 'the kill')
    const l = lab({ state })
    const done = runFake(l, '--cpu', '8')
    await until(() => l.spawned.length === 1, 'the next run', 10_000)
    expect(leases(state).map((x) => x.pid)).toEqual([process.pid])
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  }, LONG)

  it('a minimum larger than the machine minus the reserve exits 2 at once and never waits', async () => {
    for (const args of [['--cpu', '9'], ['--mem', '57G']]) {
      const l = lab()
      const begun = Date.now()
      expect(await runFake(l, ...args)).toBe(2)
      expect(Date.now() - begun).toBeLessThan(1_000)
      expect(entries(l.state, '.wait')).toEqual([])
      expect(l.err).toContain('more than this computer has beside the reserve')
    }
  })
})

// ── R12: nested runs, the machine's CPUs, a reserve that leaves nothing ─────

describe('R12: a run inside a lease, the machine CPUs and a reserve that leaves nothing', () => {
  it("SYSTEM.cpus is the machine's os.cpus(), not the quota of the scope this process may run in", () => {
    expect(broker.SYSTEM.cpus()).toBe(osCpus().length)
  })

  it('inside a live lease (SAEN_LEASE): no second lease; the command runs within the grant, one line says so', async () => {
    const l = lab({ settings: null }) // the settings are not even read
    const outer = writeLease(l.state, { cpu: 3, mem: 2 })
    l.system = { ...l.system, env: () => ({ ...BASE_ENV, SAEN_LEASE: outer }) }
    const done = l.run(['run', '--cpu', '2-8', '--mem', '1-4G', '--', 'node', 'x', '{cpus}'])
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env).toMatchObject({ SAEN_LEASE: outer, SAEN_CPUS: '3', SAEN_MEM_GB: '2' })
    expect(l.spawned[0].args).toEqual(['x', '3'])
    expect(l.err).toBe(`broker: inside lease ${outer}, running within its grant (3 CPUs, 2 GB)\n`)
    expect(entries(l.state, '.json')).toEqual([`${outer}.json`])
    expect(entries(l.state, '.wait')).toEqual([])
    l.spawned[0].child.end(5)
    expect(await done).toBe(5)
    expect(entries(l.state, '.json')).toEqual([`${outer}.json`]) // the outer lease is left alone
    const less = lab({ state: l.state, env: { SAEN_LEASE: outer } })
    const small = less.run(['run', '--cpu', '1-2', '--mem', '1G', '--', 'node', 'x', '{cpus}'])
    await until(() => less.spawned.length === 1, 'the start')
    expect(less.spawned[0].env).toMatchObject({ SAEN_CPUS: '2', SAEN_MEM_GB: '2' }) // the maximum when it is below the grant
    expect(less.spawned[0].args).toEqual(['x', '2'])
    less.spawned[0].child.end(0)
    expect(await small).toBe(0)
  })

  it('a SAEN_LEASE that names no live lease of this user is ignored with one line, and a lease is taken', async () => {
    const state = newState()
    const dead = writeLease(state, { ident: { pid: deadPid(), bootId: idOf(process.pid).bootId, start: '1' }, cpu: 8, mem: 8 })
    for (const named of [dead, randomUUID(), 'not-a-lease']) {
      const l = lab({ state, env: { SAEN_LEASE: named } })
      const done = runFake(l, '--cpu', '2-6')
      await until(() => l.spawned.length === 1, 'the start')
      expect(l.err.split('\n')[0]).toBe('broker: SAEN_LEASE names no live lease of this user; it is ignored')
      expect(l.err).toContain("broker: builder 'node' starts with 6 CPUs")
      expect(l.spawned[0].env.SAEN_LEASE).toMatch(UUID)
      expect(l.spawned[0].env.SAEN_LEASE).not.toBe(named)
      l.spawned[0].child.end(0)
      expect(await done).toBe(0)
    }
  })

  it('a reserve that leaves nothing of this computer is lowered to leave 1 CPU and 1 GB, with one line each, never exit 3', async () => {
    const l = lab({ cpus: 4, total: 8, available: 8, settings: { ...SETTINGS, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'auto' } } })
    const done = runFake(l, '--cpu', '1-4', '--mem', '1-4G')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env).toMatchObject({ SAEN_CPUS: '1', SAEN_MEM_GB: '1' })
    expect(l.err.split('\n').filter((line) => line.includes('leaves'))).toEqual([
      "broker: broker.reserveCpu 4 leaves none of this computer's 4 CPUs; 3 are kept free",
      "broker: broker.reserveMemGb 8 leaves none of this computer's 8 GB; 7 are kept free",
    ])
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    const status = lab({ cpus: 2, settings: { ...SETTINGS, broker: { reserveCpu: 9, reserveMemGb: 8, caps: 'off' } } })
    expect(await status.run(['status'])).toBe(0)
    expect(status.out).toContain('reserve 1 CPUs and 8 GB')
  })

  it('the reproduction: a broker run inside a broker run (real processes, the settings at HEAD) runs within the outer grant', () => {
    const dir = join(temp(), 'repo')
    mkdirSync(join(dir, '.saen'), { recursive: true })
    const git = (...args) => spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: dir, env: BASE_ENV })
    git('init', '-q', '-b', 'main')
    // reserve 1: inside an outer scope of CPUQuota=100%, availableParallelism() is 1, which the old broker took as the machine
    writeFileSync(join(dir, '.saen', 'process.json'), '{ "schemaVersion": 1, "broker": { "reserveCpu": 1, "reserveMemGb": 0 } }\n')
    git('add', '-A')
    git('commit', '-qm', 'settings')
    const report = join(temp(), 'inner.json')
    const probe = 'require("fs").writeFileSync(process.argv[1], JSON.stringify({ lease: process.env.SAEN_LEASE, cpus: process.env.SAEN_CPUS, mem: process.env.SAEN_MEM_GB, arg: process.argv[2], quota: require("os").availableParallelism() }))'
    const inner = [process.execPath, SCRIPT, 'run', '--cpu', '1-8', '--what', 'inner', '--', process.execPath, '-e', probe, report, '{cpus}']
    // the user session, where there is one, so that live caps put the inner run in the outer lease's scope
    const session = Object.fromEntries(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].filter((key) => process.env[key]).map((key) => [key, process.env[key]]))
    const outer = (env, ...before) =>
      spawnSync(process.execPath, [SCRIPT, 'run', '--cpu', '1-1', '--mem', '1-1G', '--what', 'outer', '--', ...before, ...inner], { cwd: dir, env: { ...BASE_ENV, ...session, ...env }, encoding: 'utf8', timeout: LONG })
    const state = newState()
    const r = outer({ SAEN_STATE_DIR: state })
    expect(r.status, r.stderr).toBe(0)
    const seen = JSON.parse(readFileSync(report, 'utf8'))
    const id = /^broker: builder 'outer' starts with 1 CPUs, 1 GB$/m.test(r.stderr) && /^broker: inside lease ([0-9a-f-]{36}), running within its grant \(1 CPUs, 1 GB\)$/m.exec(r.stderr)?.[1]
    expect(id, r.stderr).toMatch(UUID)
    expect(seen).toMatchObject({ lease: id, cpus: '1', mem: '1', arg: '1' })
    expect(r.stderr).not.toMatch(/'inner' starts with|reserveCpu must/)
    // the same inner run with its own state folder: the outer lease is not its user's to see, so it takes its own,
    // counting the machine's CPUs even inside the outer scope's quota
    const r2 = outer({ SAEN_STATE_DIR: state }, 'env', `SAEN_STATE_DIR=${newState()}`)
    expect(r2.status, r2.stderr).toBe(0)
    expect(r2.stderr).toContain('broker: SAEN_LEASE names no live lease of this user; it is ignored\n')
    expect(r2.stderr).toMatch(/^broker: builder 'inner' starts with \d+ CPUs/m)
    expect(r2.stderr).not.toMatch(/reserveCpu must|leaves none/)
  }, LONG)
})

// ── DW-5: the shape of the script ───────────────────────────────────────────

describe('DW-5: size, imports, no shell', () => {
  const text = () => readFileSync(SCRIPT, 'utf8')
  it('at most 500 lines and 40,960 bytes', () => {
    expect(text().split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text())).toBeLessThanOrEqual(40_960)
  })
  it('imports only node: modules, ./broker-caps.mjs (story 104.3), ./broker-names.mjs (story 104.7), ./opt-in.mjs and ./run-ledger.mjs, and runs no shell', () => {
    const from = [...text().matchAll(/^import .* from '([^']+)'$/gm)].map((m) => m[1])
    expect(from.length).toBeGreaterThan(0)
    for (const name of from) expect(name).toMatch(/^(?:node:[a-z_/]+|\.\/broker-caps\.mjs|\.\/broker-names\.mjs|\.\/opt-in\.mjs|\.\/run-ledger\.mjs)$/)
    expect(text()).not.toMatch(/shell: true|\/bin\/bash|execSync/)
  })
  it('importing it runs nothing; the exports are the contract', () => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pathToFileURL(SCRIPT).href)}).then((m) => console.log(Object.keys(m).sort().join(',')))`], {
      cwd: HOME,
      env: { ...BASE_ENV, SAEN_STATE_DIR: newState() },
      encoding: 'utf8',
    })
    expect(r.stdout.trim()).toBe('SYSTEM,acquire,grantOf,main,release,snapshot')
    expect(r.stderr).toBe('')
  })
  it('the lease folder is 0700 and a lease file 0600', async () => {
    const l = lab()
    const lease = await broker.acquire({ class: 'builder', what: 'x' }, l.system)
    expect(statSync(leasesDir(l.state)).mode & 0o777).toBe(0o700)
    expect(statSync(join(leasesDir(l.state), `${lease.id}.json`)).mode & 0o777).toBe(0o600)
    await broker.release(lease.id, l.system)
  })
})
