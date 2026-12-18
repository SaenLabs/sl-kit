/**
 * process-kit-broker-busy-room.test.mjs — R13e: the CPU use the leases leave unexplained is measured busy cores, not the
 * one-minute load. `kit/core/.saen/broker-status.mjs` (freeOf, busyCores, cpuTicks) and `broker.mjs` (acquire).
 *
 * The machine of every test: 32 CPUs, reserve 4, workers.maxLoad 0.5, a one-minute load of 45 (runnable waiters and
 * tasks in uninterruptible sleep, not CPU work), and, for acquire, a live `final` lease of this test process that books
 * 27 CPUs: one CPU is left by the booking. Live caps are off: no systemctl, no scope, no command starts. Each state folder
 * is a new folder under the temporary folder.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const GIB = 1024 ** 3
const LOAD = 45
const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
let broker
let status
beforeAll(async () => {
  ;[broker, status] = await Promise.all(['broker.mjs', 'broker-status.mjs'].map((name) => import(/* @vite-ignore */ pathToFileURL(join(CORE, name)).href)))
})

const SETTINGS = { commands: {}, workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } }
const LIMITS = { cpus: 32, reserveCpu: 4, reserveMemGb: 8, maxLoad: 0.5 }
/** freeOf's system: the load of 45, the busy cores given (a function), 64 GB available. */
const machine = (busyCores) => ({ loadavg: () => [LOAD, LOAD, LOAD], busyCores, memory: () => ({ total: 128 * GIB, available: 64 * GIB }), memoryUse: () => 0 })
const booked = (cpu) => ({ cpu: { min: cpu, max: cpu, grant: cpu }, mem: { min: 1, max: 1, grant: 1 } })

/** A broker system whose busy cores are `busy` (a function), with the holder lease of 27 CPUs written. */
function lab(busy) {
  const [state, here, home] = [temp('kit-busy-state-'), temp('kit-busy-here-'), temp('kit-busy-home-')]
  const l = { state, err: '' }
  l.system = {
    ...broker.SYSTEM, cwd: () => home, stateDir: () => state, cpus: () => 32, loadavg: () => [LOAD, LOAD, LOAD], busyCores: busy,
    memory: () => ({ total: 128 * GIB, available: 64 * GIB }), memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings: SETTINGS }), env: () => ({ PATH: '/usr/bin:/bin', HOME: home }),
    here: () => here, repo: () => ({}), loadWatch: () => null, out: () => {}, err: (text) => (l.err += text), onSignals: () => () => {}, every: () => () => {},
  }
  const me = broker.SYSTEM.identity(process.pid)
  mkdirSync(join(state, 'leases'), { mode: 0o700 })
  const holder = { id: randomUUID(), pid: process.pid, bootId: me.bootId, start: me.start, class: 'final', what: 'holder', ...booked(27), since: Date.now() }
  writeFileSync(join(state, 'leases', `${holder.id}.json`), JSON.stringify(holder), { mode: 0o600 })
  /** A 1-CPU, 1 GB builder: its lease, or the error once it waited `ms` (aborted). */
  l.builder = async (ms) => {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), ms)
    try { return await broker.acquire({ class: 'builder', what: 'one cpu', cpu: { min: 1, max: 1 }, mem: { min: 1, max: 1 }, abort: abort.signal }, l.system) } catch (error) { return error } finally { clearTimeout(timer) }
  }
  return l
}

describe('R13e (1): a high load with few busy cores gives room', () => {
  it('load 45, 26.4 CPUs busy, 27 booked: the booking leaves 1 CPU and nothing is unexplained, so it is free', () => {
    expect(status.freeOf([booked(27)], 0, LIMITS, machine(() => 26.4)).cpu).toBe(1)
  })
  it('a 1-CPU, 1 GB builder is granted at once', async () => {
    const l = lab(() => 26.4)
    const got = await l.builder(5_000)
    expect(got instanceof Error ? got.message : got.cpu.grant).toBe(1)
  })
})

describe('R13e (2): busy cores that pass the booking leave no room', () => {
  it('31.5 CPUs busy beside the 27 booked and the reserve of 4: 1 unexplained, 0 free', () => {
    expect(status.freeOf([booked(27)], 0, LIMITS, machine(() => 31.5)).cpu).toBe(0)
  })
  it('the 1-CPU builder is not granted: it still waits after 1.5 s', async () => {
    const l = lab(() => 31.5)
    const got = await l.builder(1_500)
    expect(got).toBeInstanceOf(Error)
    expect(got.message).toMatch(/stopped while it waited/)
  })
})

describe('R13e (3): busy cores that cannot be read fall back to the load', () => {
  it('null, a throw, NaN or no reader at all: the load of 45 leaves 14 unexplained (the cap), so 0 free', () => {
    for (const busy of [() => null, () => { throw new Error('unread') }, () => Number.NaN, undefined]) {
      expect(status.freeOf([booked(27)], 0, LIMITS, machine(busy)).cpu).toBe(0)
    }
  })
  it('the 1-CPU builder waits on the load path', async () => {
    const l = lab(() => null)
    expect(await l.builder(1_500)).toBeInstanceOf(Error)
  })
  it('a system that is neither Linux nor macOS reads no busy cores (macOS reads os.cpus() since 117.1)', () => {
    for (const platform of ['win32', 'freebsd', undefined, 'constructor']) {
      expect(status.busyCores({ platform, readFile: () => { throw new Error('not read') }, cpuTimes: () => { throw new Error('not read') }, wall: () => 0 })).toBe(null)
    }
  })
  it('a /proc/stat that cannot be read or parsed gives null', () => {
    const base = { platform: 'linux', wall: () => 1_000, stateDir: () => temp('kit-busy-state-'), uid: process.getuid(), pause: () => {} }
    expect(status.busyCores({ ...base, readFile: () => { throw new Error('EACCES') } })).toBe(null)
    expect(status.busyCores({ ...base, readFile: () => Buffer.from('intr 1 2 3\n') })).toBe(null)
  })
})

describe('R13e (4): measured busy cores count whole; only the load is capped at half of the CPUs less the reserve', () => {
  // ruling R13e-cap (1.9.5 fix round): the half cap is dropped on the measured path and kept on the load fallback
  // the lead's invariant (R13e-cap ruling): on the measured path free <= CPUs - reserve - busy, and free >= 0. The fix
  // round's first figure (5 free at 27 busy) broke it: the reserve was taken to explain 4 of the busy cores. A bug, fixed.
  const roomOf = (busy) => LIMITS.cpus - LIMITS.reserveCpu - busy
  it('(1) no leases, 27 busy of 32, reserve 4: 1 free; 10 busy: 18 free', () => {
    expect(status.freeOf([], 0, LIMITS, machine(() => 27)).cpu).toBe(1)
    expect(status.freeOf([], 0, LIMITS, machine(() => 10)).cpu).toBe(18)
  })
  it('(2) 32 busy: 0 free; 31 busy: 0 free', () => {
    expect(status.freeOf([], 0, LIMITS, machine(() => 32)).cpu).toBe(0)
    expect(status.freeOf([], 0, LIMITS, machine(() => 31)).cpu).toBe(0)
  })
  it('(3) one lease of grant 12 using 4, 27 busy: 32 - 4 - 12 - 23 goes to 0, never below', () => {
    const got = status.freeOf([booked(12)], 0, LIMITS, { ...machine(() => 27), cpuUse: () => 4 })
    expect(got.cpu).toBe(0)
    expect(got.short.cpu).toBe(7) // what is missing below 0: 32 - 4 - 12 - 23
  })
  it('(4) seeded property check, 400 cases of grants G, use U <= G (or unread), holds and busy B: 0 <= free <= CPUs - reserve - busy', () => {
    let seed = 1955
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
    for (let n = 0; n < 400; n += 1) {
      const leases = Array.from({ length: Math.floor(rand() * 5) }, () => booked(1 + Math.floor(rand() * 10)))
      const uses = new Map(leases.map((one) => [one, rand() < 0.2 ? null : rand() * one.cpu.grant * 1.3])) // a lease may pass its grant
      const [held, busy] = [Math.floor(rand() * 3), rand() * 32]
      const free = status.freeOf(leases, held, LIMITS, { ...machine(() => busy), cpuUse: (one) => uses.get(one) }).cpu
      expect(free, `case ${n}: busy ${busy}`).toBeGreaterThanOrEqual(0)
      expect(free, `case ${n}: busy ${busy}`).toBeLessThanOrEqual(Math.max(0, roomOf(busy)))
    }
  })
  it('the load fallback keeps the cap: load 45 with no busy cores read leaves 14 free', () => {
    expect(status.freeOf([], 0, LIMITS, machine(() => null)).cpu).toBe(14)
  })
  it('freeOf asks busyCores not to wait (it runs under the lease lock), unless told to', () => {
    const seen = []
    status.freeOf([], 0, LIMITS, machine((wait) => (seen.push(wait), 10)))
    status.freeOf([], 0, LIMITS, machine((wait) => (seen.push(wait), 10)), true)
    expect(seen).toEqual([false, true])
  })
  it('a load at or under maxLoad per CPU: measured busy cores still count; unread, nothing is subtracted', () => {
    // delta review L1: a burst that fills the cores while the one-minute load is still low is deducted
    const quiet = (busy) => ({ ...machine(busy), loadavg: () => [16, 16, 16] })
    expect(status.freeOf([], 0, LIMITS, quiet(() => 31)).cpu).toBe(0)
    expect(status.freeOf([], 0, LIMITS, quiet(() => 20)).cpu).toBe(8)
    expect(status.freeOf([], 0, LIMITS, quiet(() => null)).cpu).toBe(28)
    expect(status.freeOf([], 0, LIMITS, quiet(undefined)).cpu).toBe(28)
  })
})

describe('busyCores: two samples of /proc/stat', () => {
  // the `cpu` line: user nice system idle iowait irq softirq steal guest guest_nice; two cpu<n> lines
  const stat = (busy, idle, iowait = 0) => Buffer.from(`cpu  ${busy - 30} 10 10 ${idle} ${iowait} 5 5 0 7 0\ncpu0 1 1 1 1 1 1 1 1 0 0\ncpu1 1 1 1 1 1 1 1 1 0 0\nintr 9\n`)
  it('cpuTicks: user, nice, system, irq, softirq and steal are busy; idle and iowait are not; guest is not added again', () => {
    expect(status.cpuTicks(stat(100, 300, 50))).toEqual({ busy: 100, total: 450, cpus: 2 })
    expect(status.cpuTicks('cpu 1 2 3\n')).toBe(null)
  })
  it('cold: it samples twice, a short pause apart, and keeps both samples in use/machine.json (0600)', () => {
    const state = temp('kit-busy-state-')
    const texts = [stat(1_000, 1_000), stat(1_150, 1_050, 100)] // 150 busy of 300 ticks: half of 2 CPUs
    let [at, pauses] = [10_000, []]
    const system = { platform: 'linux', uid: process.getuid(), stateDir: () => state, wall: () => at, readFile: () => texts.shift(), pause: (ms) => (pauses.push(ms), (at += ms)) }
    expect(status.busyCores(system)).toBeCloseTo(1, 6)
    expect(pauses).toEqual([500])
    const kept = JSON.parse(readFileSync(join(state, 'use', 'machine.json'), 'utf8'))
    // both, so a look under the lock right after (no wait) pairs with the earlier one (delta review M1)
    expect(kept.samples).toEqual([{ at: 10_000, busy: 1_000, total: 2_000 }, { at: 10_500, busy: 1_150, total: 2_300 }])
  })
  it('warm: a kept sample 1 to 30 s old pairs with no pause; one over 30 s old is not used', () => {
    const state = temp('kit-busy-state-')
    mkdirSync(join(state, 'use'), { mode: 0o700 })
    // one kept sample, 2 s old: none is 5 s old, so (wait, the default) the newest 1 s old pairs, as before
    writeFileSync(join(state, 'use', 'machine.json'), JSON.stringify({ samples: [{ at: 18_000, busy: 1_000, total: 2_000 }] }), { mode: 0o600 })
    let pauses = 0
    const system = (at, text) => ({ platform: 'linux', uid: process.getuid(), stateDir: () => state, wall: () => at, readFile: () => text, pause: () => (pauses += 1) })
    // 20 s: the 18 s sample pairs: 1,600 - 1,000 busy of 3,000 - 2,000 ticks on 2 CPUs (0.6 x 2)
    expect(status.busyCores(system(20_000, stat(1_600, 1_400)))).toBeCloseTo(1.2, 6)
    expect(pauses).toBe(0)
    // 51 s: every kept sample is over 30 s old: a fresh pair (the same text twice: 0 busy of 0 ticks gives null)
    expect(status.busyCores(system(51_000, stat(1_600, 1_400)))).toBe(null)
    expect(pauses).toBe(1)
  })
  // final review L1 and ruling R13e: the figure is the mean over the kept window (5 to 30 s), and under the lock
  // (wait false) a missing pair never sleeps: the sample is kept and the look takes the load path
  const keptAt = (samples) => {
    const state = temp('kit-busy-state-')
    mkdirSync(join(state, 'use'), { mode: 0o700 })
    writeFileSync(join(state, 'use', 'machine.json'), JSON.stringify({ samples }), { mode: 0o600 })
    return state
  }
  const ticks = (busy, total) => Buffer.from(`cpu  ${busy} 0 0 ${total - busy} 0 0 0 0 0 0\ncpu0 1 1 1 1 1 1 1 1 0 0\ncpu1 1 1 1 1 1 1 1 1 0 0\n`)
  it('mean: half busy for 8 s, then a 2 s burst on both CPUs, reads 1.2 CPUs (the window), not 2 (the burst)', () => {
    const state = keptAt([{ at: 10_000, busy: 0, total: 2_000 }, { at: 18_000, busy: 800, total: 3_600 }])
    let pauses = 0
    for (const wait of [false, true]) {
      const system = { platform: 'linux', uid: process.getuid(), stateDir: () => state, wall: () => 20_000, readFile: () => ticks(1_200, 4_000), pause: () => (pauses += 1) }
      expect(status.busyCores(system, wait)).toBeCloseTo(1.2, 6)
    }
    expect(pauses).toBe(0)
  })
  it('no wait: with no sample 5 s old it pairs with the newest at least 0.5 s old, and sleeps not', () => {
    const state = keptAt([{ at: 18_000, busy: 800, total: 3_600 }])
    let pauses = 0
    const system = { platform: 'linux', uid: process.getuid(), stateDir: () => state, wall: () => 20_000, readFile: () => ticks(1_200, 4_000), pause: () => (pauses += 1) }
    expect(status.busyCores(system, false)).toBeCloseTo(2, 6) // 400 busy of 400 ticks on 2 CPUs
    expect(pauses).toBe(0)
    expect(JSON.parse(readFileSync(join(state, 'use', 'machine.json'), 'utf8')).samples.map((one) => one.at)).toEqual([18_000, 20_000])
  })
  it('no wait: with no sample 0.5 s old it keeps this one, sleeps not, and gives null', () => {
    const state = keptAt([{ at: 19_800, busy: 800, total: 3_600 }])
    let pauses = 0
    const system = { platform: 'linux', uid: process.getuid(), stateDir: () => state, wall: () => 20_000, readFile: () => ticks(1_200, 4_000), pause: () => (pauses += 1) }
    expect(status.busyCores(system, false)).toBe(null)
    expect(pauses).toBe(0)
    const empty = keptAt([])
    expect(status.busyCores({ ...system, stateDir: () => empty }, false)).toBe(null)
    expect(JSON.parse(readFileSync(join(empty, 'use', 'machine.json'), 'utf8')).samples.map((one) => one.at)).toEqual([20_000])
  })
})

describe('delta review M1: a cold run is judged by measured busy cores on its first look', () => {
  // 32 CPUs, reserve 2, 28 cores busy outside the kit, a load of 30, no leases, no kept sample. /proc/stat is read
  // from a clock: 32 CPUs' ticks (100 a second each), 28 of them busy. Before the fix the first look under the lock had
  // no sample to pair, took the load path (min(28, 15) = 15 off) and granted 15 CPUs where 2 were free.
  const CPUS = Array.from({ length: 32 }, (_, n) => `cpu${n} 1 1 1 1 1 1 1 1 0 0\n`).join('')
  it('one acquire on an empty use/machine.json: the grant never passes CPUs - reserve - busy (2)', async () => {
    const [state, here, home] = [temp('kit-busy-state-'), temp('kit-busy-here-'), temp('kit-busy-home-')]
    const zero = Date.now() - 100_000
    const proc = () => {
      const ms = Date.now() - zero
      const [total, busy] = [Math.floor((ms * 32) / 10), Math.floor((ms * 28) / 10)]
      return Buffer.from(`cpu  ${busy} 0 0 ${total - busy} 0 0 0 0 0 0\n${CPUS}intr 1\n`)
    }
    const settings = { commands: {}, workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 2, reserveMemGb: 8, caps: 'off' } }
    const system = {
      ...broker.SYSTEM, platform: 'linux', uid: process.getuid(), readFile: (path) => (path === '/proc/stat' ? proc() : broker.SYSTEM.readFile(path)),
      cwd: () => home, stateDir: () => state, cpus: () => 32, loadavg: () => [30, 30, 30],
      memory: () => ({ total: 128 * GIB, available: 64 * GIB }), memoryUse: () => 0,
      settings: () => ({ ok: true, errors: [], settings }), env: () => ({ PATH: '/usr/bin:/bin', HOME: home }),
      here: () => here, repo: () => ({}), loadWatch: () => null, out: () => {}, err: () => {}, onSignals: () => () => {}, every: () => () => {},
    }
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), 3_000)
    let got
    try { got = await broker.acquire({ class: 'builder', what: 'cold run', cpu: { min: 1, max: 30 }, mem: { min: 1, max: 1 }, abort: abort.signal }, system) } catch (error) { got = error } finally { clearTimeout(timer) }
    expect(got instanceof Error ? got.message : got.cpu.grant).toBeLessThanOrEqual(32 - 2 - 28)
    expect(got.cpu.grant).toBeGreaterThanOrEqual(1)
    await broker.release(got.id, system)
  })
})
