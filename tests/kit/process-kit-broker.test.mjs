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
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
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
let nextPid = 2_147_000_000 // above any real PID: a signal to its group (M2) reaches no process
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
 * A test system: 10 CPUs, reserve 4 capped to 2 by 106.1's quarter rule (room for 8), no load, 64 GB with 32 available. `fake: true` gives fake
 * children (lab.spawned), otherwise commands really run. lab.out and lab.err collect what is printed.
 */
function lab({ state = newState(), cpus = 10, load = 0, total = 64, available = 32, settings = SETTINGS, fake = true, env = {}, here = temp('kit-broker-here-'), repo = {}, system = {} } = {}) {
  const l = { state, out: '', err: '', spawned: [], signalHandlers: [] }
  l.system = {
    ...broker.SYSTEM,
    cwd: () => HOME,
    stateDir: () => state,
    cpus: () => cpus,
    loadavg: () => [load, load, load], busyCores: () => null, // unread: the load given stands (R13e)
    memory: () => ({ total: total * GIB, available: available * GIB }),
    memoryUse: () => 0,
    settings: () => (settings === null ? { ok: false, errors: ['a bad key'], settings: SETTINGS } : { ok: true, errors: [], settings }),
    env: () => ({ ...BASE_ENV, ...env }),
    here: () => here, // no optional modules unless a test writes them (106.1)
    repo: () => repo,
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
    const code = 'const fs = require("fs"); const [f, a, b] = process.argv.slice(1); const leaseFile = process.env.SAEN_STATE_DIR_FOR_TEST + "/leases/" + process.env.SAEN_LEASE + ".json"; for (let i = 0; i < 150 && !JSON.parse(fs.readFileSync(leaseFile, "utf8")).pgidStart; i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); fs.writeFileSync(f, JSON.stringify({ env: [process.env.SAEN_LEASE, process.env.SAEN_CPUS, process.env.SAEN_MEM_GB], a, b, mode: fs.statSync(leaseFile).mode & 0o777, lease: JSON.parse(fs.readFileSync(leaseFile, "utf8")) })); process.exit(7)'
    l.system = { ...l.system, env: () => ({ ...BASE_ENV, SAEN_STATE_DIR_FOR_TEST: l.state }) }
    const exit = await l.run(['run', '--cpu', '2-6', '--mem', '1-4G', '--what', 'unit', '--', process.execPath, '-e', code, report, '{cpus}', '$(echo hi);x'])
    expect(exit).toBe(7)
    const seen = JSON.parse(readFileSync(report, 'utf8'))
    expect(seen.env[0]).toMatch(UUID)
    expect(seen.env.slice(1)).toEqual(['6', '4'])
    expect([seen.a, seen.b]).toEqual(['6', '$(echo hi);x'])
    expect(seen.mode).toBe(0o600)
    expect(Object.keys(seen.lease).sort()).toEqual(['bootId', 'class', 'cpu', 'id', 'mem', 'pgid', 'pgidStart', 'pid', 'since', 'start', 'what'])
    expect(seen.lease.pgid).not.toBe(process.pid) // the command's own group (M2), never the broker's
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
    const high = lab({ cpus: 20, load: 11 }) // 11/20 > 0.5: lowered by 11-0-4 = 7, so 16-7 = 9
    const one = runFake(high, '--cpu', '1-16')
    await until(() => high.spawned.length === 1, 'the start')
    expect(high.spawned[0].env.SAEN_CPUS).toBe('9')
    high.spawned[0].child.end(0)
    await one
    const capped = lab({ load: 10 }) // lowered by 10-0-2 = 8, but at most (10-2)/2 = 4: 8-4 = 4
    const three = runFake(capped, '--cpu', '1-8')
    await until(() => capped.spawned.length === 1, 'the start')
    expect(capped.spawned[0].env.SAEN_CPUS).toBe('4')
    capped.spawned[0].child.end(0)
    await three
    const low = lab({ load: 5 }) // 5/10 is not over 0.5: not lowered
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
    const l = lab({ cpus: 3 }) // room for 2 (reserve 1)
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
    expect(l.err).toContain("broker: nightly 'B' waits 0 min: 2 CPUs / 0 GB short (queue 1)\n")
    expect(l.err).toContain("broker: builder 'E' waits 0 min: 2 CPUs / 0 GB short (queue 3)\n")
    expect(entries(l.state, '').filter((n) => !n.startsWith('events.jsonl'))).toEqual([]) // the event log stays (106.1)
  }, LONG)

  for (const watched of [true, false]) {
    it(`a waiting run starts within 2 s of a release (${watched ? 'the folder watch' : 'the timer alone'})`, async () => {
      const l = lab({ cpus: 3, system: watched ? {} : { watch: () => () => {} } })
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
    expect(l.err).toContain("broker: builder 'B2' waits 0 min: behind final 'FINAL' (queue 2)\n")
    expect(await broker.release(b1, l.system)).toBe(true)
    await until(() => l.spawned.length === 2, 'both start')
    expect(l.err.split('\n').filter((line) => line.includes('starts with'))).toEqual(["broker: final 'FINAL' starts with 16 CPUs, 4 GB", "broker: builder 'B2' starts with 8 CPUs, 4 GB"])
    l.spawned[0].child.end(0)
    l.spawned[1].child.end(0)
    expect(await Promise.all([fin, b2])).toEqual([0, 0])
  }, LONG)

  it('a signal while waiting leaves the queue and returns 128 + the signal', async () => {
    const l = lab({ cpus: 3 })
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
    const l = lab({ cpus: 3 })
    const a = runFake(l, '--cpu', '2-2', '--what', 'suite one')
    await until(() => l.spawned.length === 1, 'A')
    const b = runFake(l, '--class', 'final', '--cpu', '2', '--mem', '3G', '--what', 'final gate')
    await until(() => entries(l.state, '.wait').length === 1, 'B waits')
    const s = lab({ cpus: 3, state: l.state })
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
    const l = lab({ cpus: 24 })
    l.system = { ...l.system, cwd: () => dir, settings: broker.SYSTEM.settings }
    expect(await runFake(l, '--cpu', '21')).toBe(2) // 24 - 4 = 20 CPUs of room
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
    expect(l.err.split('\n').filter((line) => / waits \d+ min: .* \(queue \d+\)$/.test(line)).length).toBeGreaterThanOrEqual(16)
    expect(entries(l.state, '').filter((n) => !n.startsWith('events.jsonl'))).toEqual([]) // the event log stays (106.1)
  }, LONG)

  it('a broker killed with SIGKILL leaves a lease that is free for the next run', async () => {
    const state = newState()
    const runner = join(temp(), 'runner.mjs')
    writeFileSync(
      runner,
      `import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}\n` +
        `process.exitCode = await main(process.argv.slice(2), { ...SYSTEM, cpus: () => 12, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 64 * 2 ** 30, available: 32 * 2 ** 30 }), settings: () => ({ ok: true, errors: [], settings: ${JSON.stringify(SETTINGS)} }) })\n`,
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

  it('106.1 DW-7: reserveOf caps the reserve at a quarter of the computer; limitsOf uses it, with no line', async () => {
    const rows = [
      [{}, 2, 7.7, { reserveCpu: 1, reserveMemGb: 1.9 }],
      [{}, 4, 8, { reserveCpu: 1, reserveMemGb: 2 }],
      [{ broker: { reserveCpu: 4, reserveMemGb: 8 } }, 8, 16, { reserveCpu: 2, reserveMemGb: 4 }],
      [{ broker: { reserveCpu: 6, reserveMemGb: 12 } }, 32, 59, { reserveCpu: 6, reserveMemGb: 12 }],
      [{ broker: { reserveCpu: 9, reserveMemGb: 8 } }, 1, 2, { reserveCpu: 0, reserveMemGb: 0.5 }],
    ]
    for (const [settings, cpus, totalGb, want] of rows) expect(broker.reserveOf(settings, cpus, totalGb), `${cpus} / ${totalGb}`).toEqual(want)
    expect(broker.reserveOf({}, { cpus: () => 8, memory: () => ({ total: 16 * GIB, available: 0 }) })).toEqual({ reserveCpu: 2, reserveMemGb: 4 })
    const l = lab({ cpus: 4, total: 8, available: 8, settings: { ...SETTINGS, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'auto' } } })
    const done = runFake(l, '--cpu', '1-4', '--mem', '1-4G')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env).toMatchObject({ SAEN_CPUS: '3', SAEN_MEM_GB: '4' }) // reserve 1 CPU and 2 GB
    expect(l.err).not.toContain('leaves none')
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
  it('imports only node: modules, ./broker-caps.mjs (story 104.3), ./broker-names.mjs (story 104.7), ./broker-log.mjs and ./broker-status.mjs (106.1), ./opt-in.mjs and ./run-ledger.mjs, ./check-records.mjs (108.1), ./broker-ports.mjs (110.13), ./broker-full-only.mjs (111.2), ./broker-run.mjs and ./broker-builder.mjs (112.26), and runs no shell', () => {
    const from = [...text().matchAll(/^import .* from '([^']+)'$/gm)].map((m) => m[1])
    expect(from.length).toBeGreaterThan(0)
    for (const name of from) expect(name).toMatch(/^(?:node:[a-z_/]+|\.\/broker-(?:caps|names|log|status|ports|full-only|run|builder)\.mjs|\.\/opt-in\.mjs|\.\/run-ledger\.mjs|\.\/check-records\.mjs)$/)
    expect(text()).not.toMatch(/shell: true|\/bin\/bash|execSync/)
  })
  it('importing it runs nothing; the exports are the contract', () => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pathToFileURL(SCRIPT).href)}).then((m) => console.log(Object.keys(m).sort().join(',')))`], {
      cwd: HOME,
      env: { ...BASE_ENV, SAEN_STATE_DIR: newState() },
      encoding: 'utf8',
    })
    expect(r.stdout.trim()).toBe('SYSTEM,acquire,grantOf,main,release,reserveOf,snapshot')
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

// ── story 106.1: event log, wait reasons, progress, status, class CPUs, modules, lease end, rule 6 ──────────────

/**
 * A folder of stub modules. Each stub records its calls in globalThis.__brokerStub.calls and answers with
 * globalThis.__brokerStub.answer[fn](...args) (null when none).
 */
const STUB = (fns) =>
  fns.map((fn) => `export async function ${fn}(...args) { const s = globalThis.__brokerStub; s.calls.push({ fn, args }); return s.answer.${fn} ? s.answer.${fn}(...args) : null }`.replace('{ fn,', `{ fn: '${fn}',`)).join('\n') +
  '\nexport const SYSTEM = Object.freeze({ stub: true })\n'
function stubs(files) {
  const dir = temp('kit-broker-stubs-')
  for (const [name, fns] of Object.entries(files)) writeFileSync(join(dir, name), typeof fns === 'string' ? fns : STUB(fns))
  globalThis.__brokerStub = { calls: [], answer: {} }
  return { dir, stub: globalThis.__brokerStub }
}
const ALL = { 'broker-psi.mjs': ['pressure', 'holdNew', 'watchPressure'], 'broker-idle.mjs': ['idleOf', 'review', 'stop', 'reap'], 'broker-stacks.mjs': ['take', 'give', 'sweep', 'list'] }
const events = (state) => (existsSync(join(state, 'leases', 'events.jsonl')) ? readFileSync(join(state, 'leases', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)) : [])

describe('106.1 DW-1, DW-2: the run logs wait, grant and end', () => {
  it('a run that waits logs wait (its reason), grant (waitedS) and end (ranS), with the repo', async () => {
    const l = lab({ cpus: 3, repo: { repo: 'kit', worktree: '/w/kit' } })
    const a = runFake(l, '--cpu', '2-2', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A')
    const b = runFake(l, '--cpu', '2-2', '--what', 'B')
    await until(() => entries(l.state, '.wait').length === 1, 'B waits')
    l.spawned[0].child.end(0)
    await until(() => l.spawned.length === 2, 'B starts')
    l.spawned[1].child.end(3)
    expect(await Promise.all([a, b])).toEqual([0, 3])
    const got = events(l.state)
    expect(got.map((x) => `${x.type} ${x.what}`)).toEqual(['grant A', 'wait B', 'end A', 'grant B', 'end B'])
    expect(got[1]).toMatchObject({ type: 'wait', class: 'builder', repo: 'kit', reason: '2 CPUs / 0 GB short' })
    expect(got[3].waitedS).toBeGreaterThanOrEqual(0)
    expect(got[4].ranS).toBeGreaterThanOrEqual(0)
    expect(statSync(join(l.state, 'leases', 'events.jsonl')).mode & 0o777).toBe(0o600)
  }, LONG)

  it('a lease records expectedS: the median of the last ended runs of that what and repo', async () => {
    const l = lab({ repo: { repo: 'kit', worktree: '/w/kit' } })
    mkdirSync(leasesDir(l.state), { mode: 0o700 })
    writeFileSync(join(leasesDir(l.state), 'events.jsonl'), [40, 10, 20].map((ranS) => JSON.stringify({ type: 'end', what: 'node', repo: 'kit', ranS })).join('\n') + '\n', { mode: 0o600 })
    const done = runFake(l)
    await until(() => l.spawned.length === 1, 'the start')
    expect(leases(l.state)[0]).toMatchObject({ repo: 'kit', worktree: '/w/kit', expectedS: 20 })
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('a failing event write never fails a run (the disk is full)', async () => {
    const l = lab()
    mkdirSync(leasesDir(l.state), { mode: 0o700 })
    mkdirSync(join(leasesDir(l.state), 'events.jsonl')) // every write fails
    const done = runFake(l)
    await until(() => l.spawned.length === 1, 'the start')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    expect(l.err).toMatch(/broker: an event could not be logged/)
  })
})

describe('106.1 DW-3: the wait line and its reasons', () => {
  it('says each reason with the queue tail, when it starts to wait and when the reason changes', async () => {
    const { dir, stub } = stubs({ 'broker-psi.mjs': ALL['broker-psi.mjs'] })
    const l = lab({ cpus: 4, here: dir }) // room for 3
    const holder = writeLease(l.state, { cpu: 1 }) // a lease stays live: memory pressure never holds the only run
    const a = runFake(l, '--cpu', '2-2', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A')
    const b = runFake(l, '--cpu', '2-2', '--what', 'B')
    await until(() => l.err.includes("broker: builder 'B' waits 0 min: 2 CPUs / 0 GB short (queue 1)\n"), 'short')
    stub.answer.holdNew = () => 'memory pressure 12.5%'
    l.spawned[0].child.end(0) // B fits now, but the pressure holds it
    await until(() => l.err.includes("broker: builder 'B' waits 0 min: memory pressure 12.5% (queue 1)\n"), 'pressure')
    expect(l.spawned.length).toBe(1)
    stub.answer.holdNew = () => null
    await until(() => l.spawned.length === 2, 'B starts')
    l.spawned[1].child.end(0)
    expect(await Promise.all([a, b])).toEqual([0, 0])
    expect(l.err.split('\n').filter((x) => x.includes("'B' waits"))).toHaveLength(2)
    expect(events(l.state).filter((x) => x.type === 'psi-hold')).toMatchObject([{ what: 'B', reason: 'memory pressure 12.5%' }])
    await broker.release(holder, l.system)
  }, LONG)

  it('memory pressure never holds the only run: with no lease live it starts', async () => {
    const { dir, stub } = stubs({ 'broker-psi.mjs': ALL['broker-psi.mjs'] })
    stub.answer.holdNew = () => 'memory pressure 50%'
    const l = lab({ here: dir })
    const done = runFake(l)
    await until(() => l.spawned.length === 1, 'the start')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it("a name: canTake's text; a run behind the head: behind <class> '<what>'", async () => {
    const l = lab({ cpus: 32 })
    const holder = runFake(l, '--cpu', '20', '--needs', 'db', '--what', 'H')
    await until(() => l.spawned.length === 1, 'H')
    const named = runFake(l, '--cpu', '1', '--needs', 'db', '--what', 'N')
    const fin = runFake(l, '--class', 'final', '--cpu', '16', '--what', 'F')
    await until(() => entries(l.state, '.wait').length === 2, 'two wait')
    const behind = runFake(l, '--cpu', '2', '--what', 'Late')
    await until(() => l.err.includes("broker: builder 'Late' waits 0 min: behind final 'F' (queue 3)\n"), 'behind')
    expect(l.err).toMatch(/broker: builder 'N' waits 0 min: .*db.*'H'.* \(queue \d\)\n/)
    for (const one of l.spawned) one.child.end(0)
    await until(() => l.spawned.length === 4, 'all start')
    for (const one of l.spawned) if (one.child.exitCode === null) one.child.end(0)
    expect(await Promise.all([holder, named, fin, behind])).toEqual([0, 0, 0, 0])
  }, LONG)

  it("a --needs stack run waits with take's reason, then runs with SAEN_STACK_ID; the lease records the stack; give at its end", async () => {
    const { dir, stub } = stubs(ALL)
    let tries = 0
    stub.answer.take = () => (++tries < 3 ? { wait: 'stack: 2 of 2 busy; one more needs 1.5 GB, 0.4 GB free' } : { stack: 3 })
    const l = lab({ here: dir, system: { timer: (ms, done) => clearTimeout.bind(null, setTimeout(done, ms === 1_000 ? ms : 5)) } })
    const done = runFake(l, '--needs', 'stack', '--what', 'S')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.err.split('\n').filter((x) => x.includes("'S' waits"))).toEqual(["broker: builder 'S' waits 0 min: stack: 2 of 2 busy; one more needs 1.5 GB, 0.4 GB free (queue 1)"])
    expect(l.spawned[0].env.SAEN_STACK_ID).toBe('3')
    expect(leases(l.state)[0].stack).toBe(3)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    const order = stub.calls.map((x) => x.fn).filter((fn) => ['take', 'give', 'reap', 'sweep'].includes(fn))
    expect(order).toEqual(['take', 'take', 'take', 'give', 'reap', 'sweep'])
    expect(stub.calls.find((x) => x.fn === 'give').args[0]).toMatchObject({ stack: 3, what: 'S' })
    expect(stub.calls.find((x) => x.fn === 'take').args[2]).toMatchObject({ stub: true })
    expect(typeof stub.calls.find((x) => x.fn === 'take').args[2].log).toBe('function')
  })

  it('a stack that cannot start ends the run with its message, before the command', async () => {
    const { dir, stub } = stubs(ALL)
    stub.answer.take = () => { throw new Error('stack 1 could not start: commands.stackUp exit 4') }
    const l = lab({ here: dir })
    expect(await runFake(l, '--needs', 'stack')).toBe(1)
    expect(l.spawned).toEqual([])
    expect(l.err).toContain('broker: stack 1 could not start: commands.stackUp exit 4\n')
    expect(entries(l.state, '.json')).toEqual([])
  })
})

describe('106.1 DW-4, DW-5: the lease file and the run environment', () => {
  it('a lease adds repo and worktree, never the group its process leads (M2); a 1.7.0 lease still reads', async () => {
    const l = lab({ repo: { repo: 'kit', worktree: '/w/kit' }, system: { identity: (pid) => ({ ...broker.SYSTEM.identity(pid), ...(pid === process.pid ? { group: process.pid } : {}) }) } })
    const old = writeLease(l.state, { cpu: 1, what: 'old one' }) // 1.7.0: none of the new keys
    const done = runFake(l, '--cpu', '1')
    await until(() => l.spawned.length === 1, 'the start')
    const mine = leases(l.state).find((x) => x.id !== old)
    expect(mine).toMatchObject({ repo: 'kit', worktree: '/w/kit' })
    expect(mine.pgid).toBeUndefined()
    expect(mine.stack).toBeUndefined()
    const s = lab({ state: l.state })
    expect(await s.run(['status'])).toBe(0)
    expect(s.out).toMatch(new RegExp(`^  ${old}  builder  'old one' .* repo \\?  ends \\?$`, 'm'))
    expect(s.out).toMatch(new RegExp(`^  ${mine.id}  builder  'node' .* repo kit  ends \\?$`, 'm'))
    expect(leases(l.state).find((x) => x.id === old)).not.toHaveProperty('repo') // never rewritten
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('SAEN_PROGRESS_FILE is <state>/progress/<lease>.txt (folder 0700), removed at the end; none for off; inherited inside a lease', async () => {
    const l = lab()
    const done = runFake(l)
    await until(() => l.spawned.length === 1, 'the start')
    const { SAEN_PROGRESS_FILE: file, SAEN_LEASE: id } = l.spawned[0].env
    expect(file).toBe(join(l.state, 'progress', `${id}.txt`))
    expect(statSync(join(l.state, 'progress')).mode & 0o777).toBe(0o700)
    expect(l.spawned[0].env.SAEN_STACK_ID).toBeUndefined()
    writeFileSync(file, 'step 1 of 2\n')
    const inner = lab({ state: l.state, env: { SAEN_LEASE: id, SAEN_PROGRESS_FILE: file, SAEN_STACK_ID: '7' } })
    const nested = runFake(inner)
    await until(() => inner.spawned.length === 1, 'the inner start')
    expect(inner.spawned[0].env).toMatchObject({ SAEN_PROGRESS_FILE: file, SAEN_STACK_ID: '7' })
    inner.spawned[0].child.end(0)
    expect(await nested).toBe(0)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    expect(existsSync(file)).toBe(false)
    const off = lab({ env: { SAEN_BROKER: 'off' } })
    const direct = runFake(off)
    await until(() => off.spawned.length === 1, 'the direct start')
    expect(off.spawned[0].env.SAEN_PROGRESS_FILE).toBeUndefined()
    expect(off.spawned[0].env.SAEN_STACK_ID).toBeUndefined()
    off.spawned[0].child.end(0)
    expect(await direct).toBe(0)
  })

  it('break-it: a progress folder that is a link: no SAEN_PROGRESS_FILE, one line, the run goes on', async () => {
    const l = lab()
    symlinkSync(temp(), join(l.state, 'progress'))
    const done = runFake(l)
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env.SAEN_PROGRESS_FILE).toBeUndefined()
    expect(l.err.split('\n').filter((x) => x.includes('no progress file'))).toHaveLength(1)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })
})

describe('106.1 DW-6, DW-9: status', () => {
  it('status <id> prints that lease only (its progress line), exit 1 for none; pool, review and watchman lines', async () => {
    const { dir, stub } = stubs({ ...ALL, 'watchman.mjs': '' })
    stub.answer.list = () => [{ stack: 1, repo: 'kit', state: 'free', idleMin: 4 }]
    const l = lab({ here: dir, repo: { repo: 'kit', worktree: '/w' } })
    const done = runFake(l, '--what', 'suite')
    await until(() => l.spawned.length === 1, 'the start')
    const id = l.spawned[0].env.SAEN_LEASE
    stub.answer.review = () => [{ lease: id, act: 'report', why: 'idle 16 min: no CPU, progress or output' }, { lease: id, act: 'stop', why: 'x' }]
    writeFileSync(l.spawned[0].env.SAEN_PROGRESS_FILE, 'shard 2 of 4\n')
    mkdirSync(join(l.state, 'incidents'), { mode: 0o700 })
    writeFileSync(join(l.state, 'incidents', 'kit.jsonl'), '{"id":"a","state":"open"}\n{"id":"b","state":"open"}\n{"id":"b","state":"acked"}\n', { mode: 0o600 })
    const s = lab({ state: l.state, here: dir, repo: { repo: 'kit' } })
    expect(await s.run(['status'])).toBe(0)
    expect(s.out).toContain('    progress: shard 2 of 4 (0 min ago)\n')
    expect(s.out).toContain('stacks: 1\n  stack 1  kit  free  idle 4 min\n')
    expect(s.out).toContain("report: builder 'suite' idle 16 min: no CPU, progress or output\n")
    expect(s.out).not.toContain('stop:')
    expect(s.out).toContain('watchman: 1 open\n')
    const one = lab({ state: l.state, here: dir })
    expect(await one.run(['status', id])).toBe(0)
    expect(one.out.split('\n').filter(Boolean)).toHaveLength(2)
    expect(one.out).toMatch(new RegExp(`^  ${id}  builder  'suite' `))
    const none = lab({ state: l.state })
    expect(await none.run(['status', randomUUID()])).toBe(1)
    expect(none.out).toBe('')
    expect(stub.calls.filter((x) => x.fn === 'stop')).toEqual([]) // status never stops anything
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('DW-9: on each lease start, wait and end a quick watchman pass starts detached when watchman.enabled', async () => {
    const { dir } = stubs({ 'watchman.mjs': '' })
    const kicks = []
    const on = { ...SETTINGS, watchman: { enabled: true } }
    const l = lab({ cpus: 3, here: dir, settings: on, system: { detach: (program, args) => kicks.push(args.slice(1)) } })
    const a = runFake(l, '--cpu', '2-2')
    await until(() => l.spawned.length === 1, 'A')
    const b = runFake(l, '--cpu', '2-2')
    await until(() => entries(l.state, '.wait').length === 1, 'B waits')
    l.spawned[0].child.end(0)
    await until(() => l.spawned.length === 2, 'B')
    l.spawned[1].child.end(0)
    expect(await Promise.all([a, b])).toEqual([0, 0])
    expect(kicks.length).toBe(5) // A start, B wait, A end, B start, B end
    expect(kicks.every((x) => x.join(' ') === 'pass --quick')).toBe(true)
    const offKicks = []
    const off = lab({ here: dir, system: { detach: () => offKicks.push(1) } })
    const c = runFake(off)
    await until(() => off.spawned.length === 1, 'C')
    off.spawned[0].child.end(0)
    expect(await c).toBe(0)
    expect(offKicks).toEqual([])
    const throwing = lab({ here: dir, settings: on, system: { detach: () => { throw new Error('no node') } } })
    const d = runFake(throwing)
    await until(() => throwing.spawned.length === 1, 'D')
    throwing.spawned[0].child.end(0)
    expect(await d).toBe(0)
  }, LONG)
})

describe('106.1 DW-8, DW-12: module call points and the lease end', () => {
  it('with none of the module files a run behaves as 1.7.0 (only the 1.7.0 siblings beside it)', async () => {
    const l = lab() // its `here` holds nothing
    const done = runFake(l)
    await until(() => l.spawned.length === 1, 'the start')
    l.spawned[0].child.end(4)
    expect(await done).toBe(4)
    expect(l.err.split('\n').filter(Boolean)).toEqual(["broker: builder 'node' starts with 4 CPUs, 4 GB", "broker: builder 'node' finished with exit 4"])
  })

  it('a module that cannot be loaded is said once and the run goes on', async () => {
    const { dir } = stubs({ 'broker-idle.mjs': 'export const = 1\n', 'broker-psi.mjs': 'export const = 1\n' })
    const l = lab({ here: dir })
    for (let at = 0; at < 2; at += 1) {
      const done = runFake(l)
      await until(() => l.spawned.length === at + 1, 'a start')
      l.spawned[at].child.end(0)
      expect(await done).toBe(0)
    }
    expect(l.err.match(/broker-idle\.mjs could not be loaded/g)).toHaveLength(1)
    expect(l.err.match(/broker-psi\.mjs could not be loaded/g)).toHaveLength(1)
  })

  for (const cls of ['release', 'final', 'builder', 'nightly']) {
    it(`a ${cls} lease end calls reap(lease, system) before the lease file goes, then sweep; watchPressure only for final and release`, async () => {
      const { dir, stub } = stubs(ALL)
      let leaseThere = null
      let stopped = 0
      stub.answer.reap = (lease) => { leaseThere = existsSync(join(leasesDir(l.state), `${lease.id}.json`)) }
      stub.answer.watchPressure = () => ({ stop: () => (stopped += 1) })
      const l = lab({ here: dir })
      const done = runFake(l, '--class', cls, '--cpu', '1')
      await until(() => l.spawned.length === 1, 'the start')
      l.spawned[0].child.end(0)
      expect(await done).toBe(0)
      const reap = stub.calls.filter((x) => x.fn === 'reap')
      expect(reap).toHaveLength(1)
      expect(reap[0].args[0]).toMatchObject({ class: cls, id: l.spawned[0].env.SAEN_LEASE })
      expect(typeof reap[0].args[1].log).toBe('function')
      expect(leaseThere).toBe(true)
      expect(stub.calls.filter((x) => x.fn === 'sweep')).toHaveLength(1)
      expect(stub.calls.some((x) => x.fn === 'holdNew')).toBe(true)
      const watched = ['final', 'release'].includes(cls)
      expect(stub.calls.filter((x) => x.fn === 'watchPressure')).toHaveLength(watched ? 1 : 0)
      expect(stopped).toBe(watched ? 1 : 0)
      expect(stub.calls.some((x) => x.fn === 'take')).toBe(false) // no --needs stack
    })
  }

  it('break-it: a child left running after the command exits is reaped by its group; a same-named process outside is untouched', async () => {
    const { dir, stub } = stubs(ALL)
    const outside = spawn('sleep', ['300'], { stdio: 'ignore' })
    started.push(outside)
    let left = null
    // the stub reap does what broker-idle.mjs reap does to the lease's own group: here the command's own group
    stub.answer.reap = () => { if (left) process.kill(-left.pid, 'SIGKILL') }
    const l = lab({ here: dir, fake: false, system: { spawn: (program, args, env) => (left = spawn(program, args, { env, stdio: 'ignore', detached: true })) } })
    expect(await l.run(['run', '--', '/bin/sh', '-c', 'sleep 300 & exit 0'])).toBe(0)
    await until(() => spawnSync('pgrep', ['-g', String(left.pid)]).status === 1, 'the group gone', 10_000)
    expect(outside.exitCode).toBeNull()
    expect(outside.signalCode).toBeNull()
    outside.kill('SIGKILL')
  }, LONG)

  it('no code in broker.mjs signals a process chosen by its name', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text).not.toMatch(/pkill|killall|pgrep|chrome|chromium|firefox|\/proc\/\d*\/comm/)
  })
})

describe('106.1 DW-11: class defaults', () => {
  it('with no --cpu, final and release ask for 4 (116.5, R4: at most 1.9.2\'s least) to three quarters of the CPUs less the reserve, builder keeps 1-4', async () => {
    // 110.13: never under a builder's maximum; 111.2 and 1.8.5 A5: only with unitAll a final run on 4 CPUs asks for all 3
    for (const [cls, cpus, want, unitAll] of [['final', 32, [4, 21]], ['release', 32, [4, 21]], ['builder', 32, [1, 4]], ['nightly', 32, [1, 4]], ['final', 4, [1, 3]], ['release', 4, [1, 3]],
      ['final', 32, [4, 21], true], ['final', 4, [3, 3], true]]) {
      const l = lab({ cpus, ...(unitAll ? { settings: { ...SETTINGS, commands: { ...SETTINGS.commands, unitAll: 'npm test' } } } : {}) })
      const lease = await broker.acquire({ class: cls, what: 'x' }, l.system)
      expect([lease.cpu.min, lease.cpu.max], `${cls} on ${cpus}`).toEqual(want)
      await broker.release(lease.id, l.system)
    }
    const set = lab({ cpus: 32, settings: { ...SETTINGS, broker: { ...SETTINGS.broker, classCpu: { final: '2-3' } } } })
    const lease = await broker.acquire({ class: 'final', what: 'x' }, set.system)
    expect([lease.cpu.min, lease.cpu.max]).toEqual([2, 3])
    await broker.release(lease.id, set.system)
  })
})

describe('106.1 DW-13: the rule 6 stop line', () => {
  it("a run whose lease has idle/<lease>.stopped prints the fixed line and exits 75, whatever the command's exit; the marker goes", async () => {
    const l = lab()
    const done = runFake(l, '--what', 'idle one')
    await until(() => l.spawned.length === 1, 'the start')
    const id = l.spawned[0].env.SAEN_LEASE
    mkdirSync(join(l.state, 'idle'), { mode: 0o700 })
    writeFileSync(join(l.state, 'idle', `${id}.stopped`), JSON.stringify({ idleS: 1900 }), { mode: 0o600 })
    l.spawned[0].child.end(null, 'SIGTERM')
    expect(await done).toBe(75)
    expect(l.err).toContain("broker: stopped 'idle one' after 31 min idle (rule 6); do not retry, report it\n")
    expect(l.err).not.toContain('finished with exit')
    expect(existsSync(join(l.state, 'idle', `${id}.stopped`))).toBe(false)
    const other = lab({ state: l.state })
    const fine = runFake(other)
    await until(() => other.spawned.length === 1, 'the next')
    other.spawned[0].child.end(0)
    expect(await fine).toBe(0)
  })
})

describe('106.1 DW-10 and break-it: the header, the size, no wake storm', () => {
  it('the header says a SIGKILL of broker.mjs run leaves its command running', () => {
    expect(readFileSync(SCRIPT, 'utf8')).toMatch(/A SIGKILL of `broker\.mjs run` leaves its command running \(in its scope when it has one\)/)
  })

  it('20 waiting runs: writing events.jsonl never wakes a waiter', async () => {
    const watchers = []
    let looks = 0
    const l = lab({ cpus: 3, system: { watch: (dir, onChange) => (watchers.push(onChange), () => {}), timer: () => () => {}, loadavg: () => ((looks += 1), [0, 0, 0]) } })
    const holder = writeLease(l.state, { cpu: 2 })
    const runs = Array.from({ length: 20 }, (_, at) => runFake(l, '--cpu', '2-2', '--what', `w${at}`))
    await until(() => entries(l.state, '.wait').length === 20 && watchers.length === 20, 'all wait')
    await sleep(200)
    const before = looks
    for (let at = 0; at < 50; at += 1) for (const onChange of watchers) onChange(at % 2 ? 'events.jsonl' : 'events.jsonl.1')
    await sleep(200)
    expect(looks).toBe(before)
    for (const onChange of watchers) onChange(`${holder}.json`)
    await until(() => looks > before, 'a real change wakes them')
    await broker.release(holder, l.system)
    for (const onChange of watchers) onChange(`${holder}.json`)
    // let them finish: each start frees room for the next
    l.system.spawn = l.system.spawn
    const ender = setInterval(() => { for (const one of l.spawned) if (one.child.exitCode === null) one.child.end(0); for (const onChange of watchers) onChange('x.json') }, 20)
    expect(await Promise.all(runs)).toEqual(Array(20).fill(0))
    clearInterval(ender)
  }, LONG)
})

describe('gate 1 R47: each run reviews its own lease (rule 6 without the watchman)', () => {
  const IDLE = join(REPO, 'kit', 'core', '.saen', 'broker-idle.mjs')
  /**
   * `broker.mjs run` as its own node process (a runner file passes a test system), with broker-idle.mjs beside it
   * through a wrapper whose test clock runs 60 times as fast (a test minute is a second) and whose timer passes every
   * 100 ms. Real processes: the broker, its `sleep 600`.
   */
  function idleRun(cls) {
    const state = newState()
    const here = temp('kit-broker-r47-')
    const settings = { ...SETTINGS, broker: { ...SETTINGS.broker, caps: 'off', idle: { reportMin: 1, stopMin: 2 } } }
    writeFileSync(join(here, 'broker-idle.mjs'), [
      `import * as real from ${JSON.stringify(pathToFileURL(process.env.KIT_BROKER_IDLE_SCRIPT ?? IDLE).href)}`,
      'const T0 = Date.now()',
      'export const SYSTEM = Object.freeze({ ...real.SYSTEM, wall: () => T0 + (Date.now() - T0) * 60,',
      '  every: (ms, fn) => real.SYSTEM.every(100, fn), sleep: (ms) => new Promise((done) => setTimeout(done, ms / 60)) })',
      'export const { idleOf, review, stop, reap, watchOwn } = real',
      '',
    ].join('\n'))
    const runner = join(here, 'runner.mjs')
    writeFileSync(runner,
      `import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}\n` +
      `process.exitCode = await main(process.argv.slice(2), { ...SYSTEM, here: () => ${JSON.stringify(here)}, cpus: () => 12, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 64 * 2 ** 30, available: 32 * 2 ** 30 }), settings: () => ({ ok: true, errors: [], settings: ${JSON.stringify(settings)} }) })\n`)
    const child = spawn(process.execPath, [runner, 'run', '--class', cls, '--cpu', '1', '--what', `idle-${cls}`, '--', 'sleep', '600'], {
      cwd: HOME, env: { ...BASE_ENV, SAEN_STATE_DIR: state }, stdio: ['ignore', 'ignore', 'pipe'], detached: true,
    })
    started.push(child)
    const run = { state, child, err: '' }
    child.stderr.on('data', (data) => (run.err += data))
    run.ended = new Promise((done) => child.on('exit', (code, signal) => done({ code, signal })))
    return run
  }
  const rule6 = (run) => run.err.split('\n').filter((one) => one.startsWith('broker: rule 6: '))

  it('a sleeping builder is reported once at reportMin, stops itself at stopMin: the fixed line, exit 75, its files gone', async () => {
    const run = idleRun('builder')
    const { code, signal } = await Promise.race([run.ended, sleep(20_000).then(() => ({ code: 'still running' }))])
    expect({ code, signal }, run.err).toEqual({ code: 75, signal: null })
    expect(rule6(run)).toEqual(["broker: rule 6: builder 'idle-builder' idle 1 min: no CPU, progress or output"])
    expect(run.err).toContain("broker: stopped 'idle-builder' after 2 min idle (rule 6); do not retry, report it\n")
    expect(run.err).not.toContain('finished with exit')
    expect(entries(run.state, '.json')).toEqual([])
    expect(existsSync(join(run.state, 'idle')) ? readdirSync(join(run.state, 'idle')) : []).toEqual([])
    await until(() => events(run.state).some((e) => e.type === 'stop'), 'the stop event', 5_000)
    expect(events(run.state).map((e) => e.type)).toEqual(expect.arrayContaining(['grant', 'end', 'stop']))
  }, LONG)

  it('a sleeping final is reported at both marks and never stopped', async () => {
    const run = idleRun('final')
    await until(() => rule6(run).length === 2, 'two reports', 20_000)
    await sleep(1_500) // well past stopMin on the test clock
    expect(run.child.exitCode).toBeNull()
    expect(rule6(run)).toEqual([
      "broker: rule 6: final 'idle-final' idle 1 min: no CPU, progress or output",
      "broker: rule 6: final 'idle-final' idle 2 min: no CPU, progress or output",
    ])
    process.kill(run.child.pid, 'SIGTERM') // the broker passes it on to its sleep
    expect(await run.ended).toEqual({ code: 128 + 15, signal: null })
    expect(run.err).not.toContain('broker: stopped')
    expect(run.err).toContain("broker: final 'idle-final' finished with exit 143\n")
  }, LONG)
})

// ── story 108.1: --record writes one check record ───────────────────────────

describe('story 108.1: broker.mjs run --record', () => {
  const REPO_ID = 'fixture-0123456789ab'
  const STORE = (state) => join(state, 'check-records', `${REPO_ID}.jsonl`)
  const sha = (text) => createHash('sha256').update(text).digest('hex')
  /** A clean git repo with a.test.mjs committed; the work tree is its top folder. */
  function fixtureRepo() {
    const dir = temp('kit-broker-record-')
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, env: BASE_ENV, encoding: 'utf8' })
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
      return r.stdout.trim()
    }
    git('init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'a.test.mjs'), 'export {}\n')
    git('add', '-A')
    git('commit', '-q', '-m', 'one')
    return { dir, git, head: git('rev-parse', 'HEAD') }
  }
  const recordLab = (dir, more = {}) => {
    const l = lab({ repo: { repo: REPO_ID, worktree: dir }, ...more })
    l.system = { ...l.system, cwd: () => dir }
    return l
  }
  const records = (state) => (existsSync(STORE(state)) ? readFileSync(STORE(state), 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line)) : [])
  /** Runs `node --test a.test.mjs` with --record; ends its fake child with `code` once `before()` ran. */
  async function recordedRun(l, options, code = 0, before = () => {}) {
    const done = l.run(['run', ...options, '--', 'node', '--test', 'a.test.mjs'])
    await until(() => l.spawned.length === 1, 'the start')
    before()
    l.spawned[0].child.end(code)
    return done
  }

  it('DW-1: own-tests with --story appends one line with every key of the contract, the file and its sha256, no argument text', async () => {
    const { dir, head } = fixtureRepo()
    const l = recordLab(dir)
    expect(await recordedRun(l, ['--record', 'own-tests', '--story', '12.1', '--what', 'own tests'], 3)).toBe(3)
    const [line, ...more] = readFileSync(STORE(l.state), 'utf8').split('\n')
    expect(more).toEqual([''])
    const record = JSON.parse(line)
    // review A (R14): the stored line also carries prev, the chain hash (64 zeros for a store's first line)
    expect(Object.keys(record)).toEqual(['v', 'time', 'kind', 'story', 'epic', 'commit', 'clean', 'files', 'exit', 'signal', 'ranS', 'lease', 'what', 'argv', 'prev'])
    expect(record.prev).toBe('0'.repeat(64))
    expect(record).toMatchObject({
      v: 1, kind: 'own-tests', story: '12.1', epic: null, commit: head, clean: true, exit: 3, signal: null, what: 'own tests',
      files: [{ path: 'a.test.mjs', sha256: sha('export {}\n') }], argv: sha(['node', '--test', 'a.test.mjs'].join('\0')),
    })
    expect(record.lease).toMatch(UUID)
    expect(Number.isNaN(Date.parse(record.time))).toBe(false)
    expect(record.ranS).toBeGreaterThanOrEqual(0)
    expect(line).not.toContain('--test')
    expect(statSync(STORE(l.state)).mode & 0o777).toBe(0o600)
    expect(statSync(join(l.state, 'check-records')).mode & 0o777).toBe(0o700)
  })

  it('DW-1: the epic of a story is its docs/epics/<NN>-* folder when there is exactly one', async () => {
    const { dir } = fixtureRepo()
    mkdirSync(join(dir, 'docs', 'epics', '12-records'), { recursive: true })
    const l = recordLab(dir, { env: { SAEN_BROKER: 'off' } })
    await recordedRun(l, ['--record', 'own-tests', '--story', '12.1'])
    mkdirSync(join(dir, 'docs', 'epics', '12-other'))
    await (async () => { l.spawned.length = 0; await recordedRun(l, ['--record', 'live-call', '--story', '12.2a']) })()
    expect(records(l.state).map((r) => [r.story, r.epic])).toEqual([['12.1', '12-records'], ['12.2a', null]])
  })

  it('DW-2: written with SAEN_BROKER=off (no lease) and inside a live lease (that lease)', async () => {
    const off = fixtureRepo()
    const l = recordLab(off.dir, { env: { SAEN_BROKER: 'off', SAEN_LEASE: randomUUID() } })
    expect(await recordedRun(l, ['--record', 'light-check', '--epic', '12-records'])).toBe(0)
    expect(records(l.state)).toEqual([expect.objectContaining({ kind: 'light-check', epic: '12-records', story: null, lease: null, clean: true })])
    const inner = recordLab(off.dir)
    const outer = writeLease(inner.state, { cpu: 3, mem: 2 })
    inner.system = { ...inner.system, env: () => ({ ...BASE_ENV, SAEN_LEASE: outer }) }
    expect(await recordedRun(inner, ['--record', 'fail-before', '--epic', '12-records'], 1)).toBe(1)
    expect(inner.err).toContain(`inside lease ${outer}`)
    expect(records(inner.state)).toEqual([expect.objectContaining({ kind: 'fail-before', lease: outer, exit: 1 })])
  })

  it('DW-2: a tree dirty at the start is refused (no record); a HEAD or a file that changes during the run gives clean: false', async () => {
    const dirty = fixtureRepo()
    writeFileSync(join(dirty.dir, 'new.txt'), 'x')
    const one = recordLab(dirty.dir)
    expect(await one.run(['run', '--record', 'own-tests', '--story', '12.1', '--', 'node', '--test', 'a.test.mjs'])).toBe(1)
    expect(one.spawned).toHaveLength(0)
    expect(one.err).toBe('broker: refused: the work tree is not clean (1 path); finish it, then run again\n')
    expect(records(one.state)).toEqual([])
    const moved = fixtureRepo()
    const two = recordLab(moved.dir)
    await recordedRun(two, ['--record', 'own-tests', '--story', '12.1'], 0, () => moved.git('commit', '-q', '--allow-empty', '-m', 'two'))
    expect(records(two.state)[0]).toMatchObject({ clean: false, commit: moved.head })
    const changed = fixtureRepo()
    const three = recordLab(changed.dir)
    await recordedRun(three, ['--record', 'own-tests', '--story', '12.1'], 0, () => writeFileSync(join(changed.dir, 'a.test.mjs'), 'changed\n'))
    expect(records(three.state)[0]).toMatchObject({ clean: false, files: [{ path: 'a.test.mjs', sha256: sha('export {}\n') }] }) // bytes at the start
  })

  it('DW-2: a signal that ends the command is recorded by name, the exit is 128 + its number', async () => {
    const { dir } = fixtureRepo()
    const l = recordLab(dir)
    const done = l.run(['run', '--record', 'cut-rerun', '--epic', '12-records', '--', 'node', 'x'])
    await until(() => l.spawned.length === 1, 'the start')
    l.spawned[0].child.end(null, 'SIGTERM')
    expect(await done).toBe(143)
    expect(records(l.state)[0]).toMatchObject({ kind: 'cut-rerun', exit: 143, signal: 'SIGTERM', files: [] })
  })

  it.each([
    ['an unknown kind', ['--record', 'own-test', '--story', '12.1'], '--record must be own-tests, light-check, fail-before, cut-rerun, live-call'],
    ['own-tests without --story', ['--record', 'own-tests', '--epic', '12-records'], '--record own-tests needs --story'],
    ['live-call without --story', ['--record', 'live-call'], '--record live-call needs --story'],
    ['light-check without --epic', ['--record', 'light-check', '--story', '12.1'], '--record light-check needs --epic'],
    ['fail-before without --epic', ['--record', 'fail-before'], '--record fail-before needs --epic'],
    ['cut-rerun without --epic', ['--record', 'cut-rerun'], '--record cut-rerun needs --epic'],
    ['a story with a command in it', ['--record', 'own-tests', '--story', '12.1; rm -rf x'], '--story must be a story id'],
    ['an epic that climbs', ['--record', 'light-check', '--epic', '../..'], '--epic must be an epic folder name'],
    ['--story without --record', ['--story', '12.1'], '--story and --epic need --record'],
    ['--record twice', ['--record', 'own-tests', '--record', 'own-tests', '--story', '12.1'], 'the arguments are missing'],
  ])('DW-3: %s exits 2 before the command starts', async (_what, options, needle) => {
    const { dir } = fixtureRepo()
    for (const env of [{}, { SAEN_BROKER: 'off' }]) {
      const l = recordLab(dir, { env })
      expect(await l.run(['run', ...options, '--', 'node', 'a.test.mjs'])).toBe(2)
      expect(l.spawned).toHaveLength(0)
      expect(l.err).toContain(`broker: ${needle}`)
      expect(records(l.state)).toEqual([])
    }
  })

  it('DW-5: a store that is a link, looser than 0600 or not this user\'s is not written: one line, the exit code kept', async () => {
    const { dir } = fixtureRepo()
    const cases = [
      ['a link', (state) => { mkdirSync(join(state, 'check-records'), { mode: 0o700 }); symlinkSync(join(state, 'elsewhere'), STORE(state)) }, 'symbolic link'],
      ['0644', (state) => { mkdirSync(join(state, 'check-records'), { mode: 0o700 }); writeFileSync(STORE(state), '', { mode: 0o644 }) }, 'looser mode'],
    ]
    for (const [what, make, needle] of cases) {
      const l = recordLab(dir, { env: { SAEN_BROKER: 'off' } })
      make(l.state)
      expect(await recordedRun(l, ['--record', 'own-tests', '--story', '12.1'], 4), what).toBe(4)
      const said = l.err.split('\n').filter((line) => line.startsWith('broker: check record not written ('))
      expect(said, what).toHaveLength(1)
      expect(said[0], what).toContain(needle)
      expect(existsSync(join(l.state, 'elsewhere')), what).toBe(false)
    }
    const other = recordLab(dir, { env: { SAEN_BROKER: 'off' } })
    other.system = { ...other.system, uid: other.system.uid + 1 } // every file of the state folder is another user's
    expect(await recordedRun(other, ['--record', 'own-tests', '--story', '12.1'], 5)).toBe(5)
    expect(other.err).toMatch(/^broker: check record not written \(.*belongs to another user\)$/m)
  })

  it('a run outside a git repo says the record is not written and keeps its exit code', async () => {
    const l = lab({ env: { SAEN_BROKER: 'off' } })
    const outside = temp('kit-broker-norepo-')
    l.system = { ...l.system, cwd: () => outside }
    const done = l.run(['run', '--record', 'own-tests', '--story', '12.1', '--', 'node', 'x'])
    await until(() => l.spawned.length === 1, 'the start')
    l.spawned[0].child.end(6)
    expect(await done).toBe(6)
    expect(l.err).toContain('broker: check record not written (the working folder is not in a git repo)\n')
  })

  it('DW-11: broker.mjs stays within 500 lines and 40,960 bytes', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
  })
})

// ── story 113.3: small runs pass a young builder head; cancel; booked and used ──
//
// The real-process tests start broker.mjs as node processes of their own through a small runner file that passes a
// test system (32 CPUs, reserve 4: 28 usable; no load; caps off unless said), each with its own state folder under the
// temporary folder. They end only the processes they started, with SIGTERM, which the broker passes on to its command.
// The lending test (user scopes) stops only its own leases' scopes and skips, saying why, without user systemd.

const NODE = process.execPath
const SLEEP = 'setTimeout(() => {}, 60000)'
const OFF_113 = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } }
/** A runner file: broker.mjs main with a test system of `cpus` CPUs, no load, 64 GB (32 available) and `settings`. */
function runner113(settings = OFF_113, cpus = 32) {
  const file = join(temp('kit-broker-113-'), 'runner.mjs')
  writeFileSync(
    file,
    `import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}\n` +
      `process.exitCode = await main(process.argv.slice(2), { ...SYSTEM, cpus: () => ${cpus}, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 64 * 2 ** 30, available: 32 * 2 ** 30 }), settings: () => ({ ok: true, errors: [], settings: ${JSON.stringify(settings)} }) })\n`,
  )
  return file
}
/** A broker process of this test: its output kept, `done` its exit code (or signal name). */
function realRun(state, file, args) {
  const child = spawn(NODE, [file, ...args], { cwd: HOME, env: { ...BASE_ENV, SAEN_STATE_DIR: state }, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  started.push(child)
  Object.assign(child, { out: '', err: '' })
  child.stdout.on('data', (d) => (child.out += d))
  child.stderr.on('data', (d) => (child.err += d))
  child.done = new Promise((done) => child.on('exit', (code, signal) => done(code ?? signal)))
  return child
}
/** Ends this test's own broker processes (SIGTERM, passed on to their commands) and waits for each. */
async function endAll(children) {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  await Promise.all(children.map((child) => child.done))
}
const leaseOf = (state, what) => leases(state).find((one) => one.what === what)
const waitIds = (state) => entries(state, '.wait').map((name) => name.slice(0, 36))

describe('113.3 DW-1, DW-4: a run behind a builder or nightly head starts when it fits; behind a final head, or an old head, nothing does', () => {
  it('real processes: a 1-CPU run starts beside a waiting 18-CPU builder head (16 free), not beside an 18-CPU final head', async () => {
    for (const headClass of ['builder', 'final']) {
      const [state, file] = [newState(), runner113()]
      const holder = realRun(state, file, ['run', '--cpu', '12', '--what', 'holder', '--', NODE, '-e', SLEEP])
      await until(() => leaseOf(state, 'holder'), 'the holder')
      const head = realRun(state, file, ['run', '--class', headClass, '--cpu', '18', '--what', 'head', '--', NODE, '-e', SLEEP])
      await until(() => waitIds(state).length === 1, 'the head waits')
      const small = realRun(state, file, ['run', '--cpu', '1-1', '--what', 'small', '--', NODE, '-e', ''])
      if (headClass === 'builder') {
        expect(await small.done, small.err).toBe(0)
        expect(small.err).toContain("broker: builder 'small' starts with 1 CPUs")
        expect(waitIds(state)).toHaveLength(1) // the head still waits: 18 do not fit 16
        expect(leaseOf(state, 'head')).toBeUndefined()
        const got = events(state)
        const waited = got.find((one) => one.type === 'wait' && one.what === 'head')
        expect(waited).toMatchObject({ asked: { cpu: 18 }, machine: { booked: { cpu: 12 }, usedCpu: null, unmeasured: 1, idleCpu: 32 } })
        expect(got.find((one) => one.type === 'grant' && one.what === 'small')).toMatchObject({ booked: { cpu: 1 }, machine: { booked: { cpu: 12 }, idleCpu: 32 } })
        expect(got.find((one) => one.type === 'end' && one.what === 'small')).toMatchObject({ booked: { cpu: 1 } })
      } else {
        await until(() => waitIds(state).length === 2, 'the small run waits')
        await sleep(2_000)
        expect(small.exitCode).toBeNull()
        expect(leaseOf(state, 'small')).toBeUndefined()
        expect(small.err).toContain("broker: builder 'small' waits 0 min: behind final 'head' (queue 2)\n")
      }
      await endAll([small, head, holder])
      expect(waitIds(state)).toEqual([])
    }
  }, LONG)

  it('once the builder head has waited 10 min nothing behind it starts; a nightly head is passed as a builder head is', async () => {
    let shift = 0
    const l = lab({ cpus: 32, system: { wall: () => Date.now() + shift } }) // 28 usable
    const holder = writeLease(l.state, { cpu: 12 })
    const head = runFake(l, '--class', 'nightly', '--cpu', '18', '--what', 'HEAD')
    await until(() => entries(l.state, '.wait').length === 1, 'HEAD waits')
    const a = runFake(l, '--class', 'nightly', '--cpu', '1-1', '--what', 'A')
    await until(() => l.spawned.length === 1, 'A starts beside the young head')
    shift = 10 * 60_000 + 1_000
    const b = runFake(l, '--class', 'nightly', '--cpu', '1-1', '--what', 'B')
    await until(() => entries(l.state, '.wait').length === 2, 'B waits')
    await sleep(1_500)
    expect(l.spawned.length).toBe(1)
    expect(l.err).toContain("broker: nightly 'B' waits 0 min: behind nightly 'HEAD' (queue 2)\n")
    expect(await broker.release(holder, l.system)).toBe(true)
    await until(() => l.spawned.length === 3, 'HEAD, then B')
    expect(l.err.split('\n').filter((line) => line.includes('starts with')).map((line) => /'(\w+)'/.exec(line)[1])).toEqual(['A', 'HEAD', 'B'])
    for (const one of l.spawned) one.child.end(0)
    expect(await Promise.all([head, a, b])).toEqual([0, 0, 0])
  }, LONG)

  it('review M1, M2: a run that passes gets its minimum only, and never takes a name the head needs', async () => {
    const l = lab({ cpus: 32 }) // 28 usable
    const holder = writeLease(l.state, { cpu: 12 })
    const head = runFake(l, '--cpu', '18', '--needs', 'db', '--what', 'HEAD')
    await until(() => entries(l.state, '.wait').length === 1, 'HEAD waits')
    const named = runFake(l, '--cpu', '1-1', '--needs', 'db', '--what', 'NAMED')
    await until(() => entries(l.state, '.wait').length === 2, 'NAMED waits')
    const wide = runFake(l, '--cpu', '1-16', '--what', 'WIDE')
    await until(() => l.spawned.length === 1, 'WIDE passes')
    await sleep(1_000)
    expect(l.spawned.length).toBe(1) // NAMED would take db from HEAD: it waits
    expect(leases(l.state).find((one) => one.what === 'WIDE').cpu).toMatchObject({ min: 1, max: 16, grant: 1 })
    expect(l.spawned[0].env.SAEN_CPUS).toBe('1')
    expect(await broker.release(holder, l.system)).toBe(true)
    await until(() => l.spawned.length === 2, 'HEAD (27 free)')
    expect(l.spawned[1].env.SAEN_CPUS).toBe('18')
    await sleep(500)
    expect(l.spawned.length).toBe(2) // NAMED waits for db
    l.spawned[1].child.end(0)
    await until(() => l.spawned.length === 3 && l.err.includes("broker: builder 'NAMED' starts with"), 'NAMED once db is free')
    for (const one of l.spawned) if (one.child.exitCode === null) one.child.end(0)
    expect(await Promise.all([head, named, wide])).toEqual([0, 0, 0])
  }, LONG)

  it('review H3: a lease of acquire() alone (as a full check takes) logs its end with booked and used when released', async () => {
    const l = lab()
    const lease = await broker.acquire({ class: 'final', what: 'full check', cpu: { min: 2, max: 3 }, mem: { min: 1, max: 2 } }, l.system)
    await sleep(200)
    expect(await broker.release(lease.id, l.system)).toBe(true)
    const ended = events(l.state).filter((one) => one.type === 'end')
    expect(ended).toEqual([expect.objectContaining({ lease: lease.id, class: 'final', what: 'full check', booked: { cpu: 3, memGb: 2 } })])
    expect(ended[0].ranS).toBeGreaterThanOrEqual(0)
    expect(await broker.release(lease.id, l.system)).toBe(false)
    expect(events(l.state).filter((one) => one.type === 'end')).toHaveLength(1) // once
  })

  it('mayPass: a builder or nightly head younger than 10 min; never a final or release head', async () => {
    const { mayPass } = await import(pathToFileURL(join(SCRIPT, '..', 'broker-status.mjs')).href)
    const now = 1_700_000_000_000
    expect(mayPass({ class: 'builder', arrival: now - 599_999 }, now)).toBe(true)
    expect(mayPass({ class: 'nightly', arrival: now }, now)).toBe(true)
    expect(mayPass({ class: 'builder', arrival: now - 600_000 }, now)).toBe(false)
    expect(mayPass({ class: 'final', arrival: now }, now)).toBe(false)
    expect(mayPass({ class: 'release', arrival: now }, now)).toBe(false)
    expect(mayPass(null, now)).toBe(false)
  })
})

describe('113.3 DW-2, DW-4: broker.mjs cancel ends a waiting run for good, from its parent chain only', () => {
  it('real processes: a sibling is refused (exit 1); the run\'s parent cancels it: exit 0, the run exits 4 with one line', async () => {
    const [state, file] = [newState(), runner113()]
    const env = { ...BASE_ENV, SAEN_STATE_DIR: state }
    const holder = realRun(state, file, ['run', '--cpu', '28', '--what', 'holder', '--', NODE, '-e', SLEEP])
    await until(() => leaseOf(state, 'holder'), 'the holder')
    const waiter = realRun(state, file, ['run', '--cpu', '1', '--what', 'waiter', '--', NODE, '-e', ''])
    await until(() => waitIds(state).length === 1, 'the waiter waits')
    const [id] = waitIds(state)
    // outside the chain: a process this test started (not the waiter's parent) starts cancel
    const outside = spawnSync(NODE, ['-e', `const r = require('node:child_process').spawnSync(process.execPath, ${JSON.stringify([file, 'cancel', id])}, { stdio: 'inherit' }); process.exit(r.status ?? 9)`], { cwd: HOME, env, encoding: 'utf8' })
    expect(outside.status, outside.stderr).toBe(1)
    expect(outside.stderr).toBe(`broker: cancel refused: the caller (process ${outside.pid}) is not in the parent chain of the waiting run's process ${waiter.pid}\n`)
    await sleep(1_500)
    expect(waiter.exitCode).toBeNull()
    expect(waitIds(state)).toEqual([id])
    // a lease that runs is not a waiting run; a bad id is a bad argument
    const running = spawnSync(NODE, [file, 'cancel', leaseOf(state, 'holder').id], { cwd: HOME, env, encoding: 'utf8' })
    expect([running.status, running.stderr]).toEqual([1, `broker: no waiting run ${leaseOf(state, 'holder').id}\n`])
    expect(spawnSync(NODE, [file, 'cancel', 'nope'], { cwd: HOME, env, encoding: 'utf8' }).status).toBe(2)
    // this test process started the waiter: it is the waiter's parent
    const inside = spawnSync(NODE, [file, 'cancel', id], { cwd: HOME, env, encoding: 'utf8' })
    expect([inside.status, inside.stdout]).toEqual([0, `broker: cancelled ${id}\n`])
    expect(await waiter.done).toBe(4)
    const line = "broker: builder 'waiter' was cancelled while it waited (broker.mjs cancel); it did not start"
    expect(waiter.err.split('\n').filter((one) => one.includes('cancel'))).toEqual([line])
    expect(waiter.err.endsWith(`${line}\n`)).toBe(true)
    expect(entries(state, '.wait')).toEqual([])
    expect(entries(state, '.cancel')).toEqual([])
    expect(events(state).filter((one) => one.type === 'cancel')).toEqual([expect.objectContaining({ lease: id, what: 'waiter', by: process.pid })])
    // for good: with the room free, nothing starts in its place
    await endAll([holder])
    await sleep(1_500)
    expect(leases(state)).toEqual([])
  }, LONG)

  it('review H1, real processes: a cancel whose shell exits first (its parent is then the session manager) is refused', async () => {
    const [state, file] = [newState(), runner113()]
    const holder = realRun(state, file, ['run', '--cpu', '28', '--what', 'holder', '--', NODE, '-e', SLEEP])
    await until(() => leaseOf(state, 'holder'), 'the holder')
    const waiter = realRun(state, file, ['run', '--cpu', '1-1', '--what', 'waiter', '--', NODE, '-e', ''])
    await until(() => waitIds(state).length === 1, 'the waiter waits')
    const [id, out] = [waitIds(state)[0], join(temp('kit-broker-113-orphan-'), 'out.txt')]
    // the shell starts cancel in the background and exits: cancel is adopted by the user's systemd (or process 1)
    const shell = spawnSync('sh', ['-c', 'exec "$1" "$2" cancel "$3" > "$4" 2>&1 &', 'sh', NODE, file, id, out], { cwd: HOME, env: { ...BASE_ENV, SAEN_STATE_DIR: state } })
    expect(shell.status).toBe(0)
    await until(() => existsSync(out) && readFileSync(out, 'utf8').endsWith('\n'), 'the orphaned cancel')
    expect(readFileSync(out, 'utf8')).toMatch(/^broker: cancel refused: the caller \(process \d+\) is not in the parent chain of the waiting run's process \d+\n$/)
    await sleep(1_000)
    expect(waiter.exitCode).toBeNull()
    expect(waitIds(state)).toEqual([id])
    await endAll([waiter, holder])
  }, LONG)

  it('inChain: the parent or a parent of it, by pid and start time; a reused pid, process 1, a session manager or no caller is refused', async () => {
    const caps = await import(pathToFileURL(join(SCRIPT, '..', 'broker-caps.mjs')).href)
    // 500 <- 400 <- 300 <- 200 <- 1: the waiter is 500; 200, whose parent is process 1, is a session manager
    const parents = { 500: 400, 400: 300, 300: 200, 200: 1 }
    const starts = { 400: 's400', 300: 's300', 200: 's200', 1: 's1' }
    const system = {
      platform: 'linux',
      readFile: (path) => {
        const pid = Number(/^\/proc\/(\d+)\/stat$/.exec(path)[1])
        if (!(pid in parents)) throw new Error('ENOENT')
        return Buffer.from(`${pid} (a (b) c) S ${parents[pid]} 1 1 0`)
      },
      identity: (pid) => (pid in starts ? { is: 'running', pid, bootId: 'boot', start: starts[pid] } : { is: 'gone' }),
    }
    const waiter = { pid: 500 }
    expect(caps.inChain(waiter, { pid: 400, bootId: 'boot', start: 's400' }, system)).toBe(true)
    expect(caps.inChain(waiter, { pid: 300, bootId: 'boot', start: 's300' }, system)).toBe(true)
    expect(caps.inChain(waiter, { pid: 200, bootId: 'boot', start: 's200' }, system)).toBe(false) // it adopts orphans
    expect(caps.inChain(waiter, { pid: 400, bootId: 'boot', start: 'other' }, system)).toBe(false) // the pid was reused
    expect(caps.inChain(waiter, { pid: 400, bootId: 'other', start: 's400' }, system)).toBe(false)
    expect(caps.inChain(waiter, { pid: 1, bootId: 'boot', start: 's1' }, system)).toBe(false)
    expect(caps.inChain(waiter, { pid: 999, bootId: 'boot', start: 'x' }, system)).toBe(false)
    expect(caps.inChain(waiter, null, system)).toBe(false)
    expect(caps.parentOf(500, system)).toBe(400)
    expect(caps.parentOf(42, system)).toBeNull()
  })
})

// ── 113.3 DW-4: the smoke case under 1.9.1 lending (user scopes on this machine) ──

const scopes113 = [] // the scopes of this file's own leases
afterAll(() => { for (const unit of scopes113) spawnSync('systemctl', ['--user', 'stop', unit], { stdio: 'ignore', timeout: 10_000 }) })
const userSystemd = (() => {
  const ran = spawnSync('systemctl', ['--user', 'show', '-p', 'SystemState'], { encoding: 'utf8', timeout: 10_000 })
  if (ran.error) return `systemctl cannot be run (${ran.error.code})`
  return /^SystemState=(running|degraded)$/m.test(ran.stdout ?? '') ? null : 'user systemd is not running here'
})()

describe('113.3 DW-4, DW-3: the smoke case: 18 + 18 on 28 usable, the list using few', () => {
  it('the lent room: a list booked 18 with a minimum of 18 leaves 10 (the smoke waits); with a minimum of 4 it leaves 24', async () => {
    const caps = await import(pathToFileURL(join(SCRIPT, '..', 'broker-caps.mjs')).href)
    const list = (min) => ({ id: randomUUID(), class: 'final', cpu: { min, max: 18, grant: 18 }, mem: { min: 1, max: 1, grant: 1 } })
    const room = (one) => caps.lendRoom({ leases: [one], held: 0, limits: { cpus: 32, reserveCpu: 4, reserveMemGb: 8 }, load: 0.5, memory: { available: 32 * GIB } }, () => ({ cpu: 0.2, mem: 0.1 * GIB }))
    expect(room(list(18)).cpu).toBe(10) // 28 - 18: an 18-CPU smoke does not fit, whatever the list uses
    expect(room(list(4)).cpu).toBe(24) // 28 - 4: it fits
  })

  it('real scopes: a final list (4-18 CPUs, booked 18) using few; an 18-CPU final smoke starts at once on lent room; its end logs booked and used', async (context) => {
    if (userSystemd !== null) return (process.stdout.write(`113.3 smoke skipped: ${userSystemd}\n`), context.skip())
    const [state, here] = [newState(), temp('kit-broker-113-here-')]
    const l = { err: '' }
    const settings = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'auto' } }
    l.system = {
      ...broker.SYSTEM, cwd: () => HOME, stateDir: () => state, cpus: () => 32, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 64 * GIB, available: 32 * GIB }),
      settings: () => ({ ok: true, errors: [], settings }), env: () => ({ ...process.env, SAEN_LEASE: undefined, SAEN_BROKER: undefined }),
      here: () => here, repo: () => ({}), out: () => {}, err: (text) => (l.err += text), onSignals: () => () => {},
    }
    const own = (what) => {
      const found = leaseOf(state, what)
      if (found && !scopes113.includes(`saen-${found.id}.scope`)) scopes113.push(`saen-${found.id}.scope`)
      return found
    }
    const list = broker.main(['run', '--class', 'final', '--cpu', '4-18', '--mem', '1-1G', '--what', 'rerun list', '--', 'sleep', '90'], l.system)
    await until(() => own('rerun list'), 'the list')
    expect(own('rerun list').cpu.grant).toBe(18)
    const samples = () => { try { const s = JSON.parse(readFileSync(join(state, 'use', `${own('rerun list').id}.json`), 'utf8')).samples; return s.at(-1).at - s[0].at >= 10_000 } catch { return false } }
    await until(samples, 'two use samples 10 s apart', 30_000)
    const busy = 'const end = Date.now() + 7000; while (Date.now() < end) {}'
    const asked = Date.now()
    const smoke = broker.main(['run', '--class', 'final', '--cpu', '18', '--mem', '1-1G', '--what', 'smoke', '--', NODE, '-e', busy], l.system)
    await until(() => own('smoke'), 'the smoke on lent room', 5_000)
    expect(Date.now() - asked).toBeLessThan(5_000)
    expect(own('smoke')).toMatchObject({ lent: true, cpu: { min: 18, grant: 18 } })
    expect(await smoke).toBe(0)
    const ended = events(state).find((one) => one.type === 'end' && one.what === 'smoke')
    expect(ended).toMatchObject({ booked: { cpu: 18, memGb: 1 } })
    expect(ended.usedCpu).toBeGreaterThan(0.4) // one busy thread: about 1 CPU, read from its scope's cpu.stat
    expect(ended.usedCpu).toBeLessThan(1.6)
    expect(ended.usedPerMin).toHaveLength(1)
    const granted = events(state).find((one) => one.type === 'grant' && one.what === 'smoke')
    expect(granted).toMatchObject({ lent: true, booked: { cpu: 18 }, machine: { booked: { cpu: 18 }, unmeasured: 0 } })
    expect(granted.machine.usedCpu).toBeLessThan(2) // the list uses few
    spawnSync('systemctl', ['--user', 'stop', `saen-${own('rerun list').id}.scope`], { stdio: 'ignore', timeout: 10_000 })
    expect(await list).not.toBe(0)
  }, LONG)
})
