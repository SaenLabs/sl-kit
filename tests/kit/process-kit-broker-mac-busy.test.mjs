/**
 * process-kit-broker-mac-busy.test.mjs — story 117.1: on macOS the broker counts the CPUs really in use from
 * os.cpus()'s times, as Linux does from /proc/stat, and not from the load average.
 * `kit/core/.saen/broker-status.mjs` (timesTicks, busyCores, freeOf, statusLines) and `broker.mjs` (acquire).
 *
 * No test needs a Mac: os.cpus() is faked through `system.cpuTimes` (each entry's `times`: user, nice, sys, idle and
 * irq, cumulative milliseconds since boot). Each state folder is a new folder under the temporary folder.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const GIB = 1024 ** 3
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

/** One os.cpus() entry. */
const core = (user, nice, sys, idle, irq, model = 'Apple M2 (performance)') => ({ model, speed: 3_500, times: { user, nice, sys, idle, irq } })
/** n cores, each `busy` ms in user and `idle` ms idle. */
const even = (n, busy, idle) => Array.from({ length: n }, () => core(busy, 0, 0, idle, 0))
/** A kept macOS sample of the list at `at`, as busyCores writes it. */
const keptOf = (at, list) => ({ at, source: 'darwin', ...status.timesTicks(list) })
function keptAt(samples) {
  const state = temp('kit-mac-busy-')
  mkdirSync(join(state, 'use'), { mode: 0o700 })
  writeFileSync(join(state, 'use', 'machine.json'), JSON.stringify({ samples }), { mode: 0o600 })
  return state
}
const read = (state) => JSON.parse(readFileSync(join(state, 'use', 'machine.json'), 'utf8')).samples
/** A macOS system: its state folder, its clock, the os.cpus() lists it returns in turn (the last one again after). */
function mac(state, at, lists, pauses = []) {
  const clock = { at }
  const system = {
    platform: 'darwin', uid: process.getuid(), stateDir: () => state, wall: () => clock.at,
    cpuTimes: () => (lists.length > 1 ? lists.shift() : lists[0]), pause: (ms) => (pauses.push(ms), (clock.at += ms)),
    readFile: () => { throw new Error('no /proc on macOS') },
  }
  return { system, clock, pauses }
}

describe('timesTicks: os.cpus() summed over every core listed', () => {
  it('user, nice, sys and irq are busy, idle is not; efficiency and performance cores all count', () => {
    const list = [core(100, 10, 50, 800, 5, 'Apple M2 (efficiency)'), core(300, 0, 100, 600, 0, 'Apple M2 (performance)')]
    expect(status.timesTicks(list)).toEqual({ busy: 565, total: 1_965, cpus: 2, cores: [[100, 10, 50, 800, 5], [300, 0, 100, 600, 0]] })
  })
  it('an empty list, a missing, negative or non-number time gives null', () => {
    expect(status.timesTicks([])).toBe(null)
    expect(status.timesTicks(null)).toBe(null)
    expect(status.timesTicks([core(1, 1, 1, 1, 1), { times: { user: 1, nice: 1, sys: 1, idle: 1 } }])).toBe(null)
    expect(status.timesTicks([core(1, 1, -1, 1, 1)])).toBe(null)
    expect(status.timesTicks([core(1, 1, 1, Number.NaN, 1)])).toBe(null)
    expect(status.timesTicks([{ model: 'x' }])).toBe(null)
  })
})

describe('busyCores on macOS: two samples of os.cpus(), the Linux rules', () => {
  it('cold: it samples twice, a short pause apart, and keeps both, tagged darwin, in use/machine.json', () => {
    const state = temp('kit-mac-busy-')
    // 2 cores; 150 busy of 300 ms between the samples: half of 2 CPUs
    const m = mac(state, 10_000, [[core(400, 0, 100, 500, 0), core(400, 0, 100, 500, 0)], [core(475, 0, 100, 575, 0), core(475, 0, 100, 575, 0)]])
    expect(status.busyCores(m.system)).toBeCloseTo(1, 6)
    expect(m.pauses).toEqual([500])
    expect(read(state)).toEqual([
      { at: 10_000, source: 'darwin', busy: 1_000, total: 2_000, cpus: 2, cores: [[400, 0, 100, 500, 0], [400, 0, 100, 500, 0]] },
      { at: 10_500, source: 'darwin', busy: 1_150, total: 2_300, cpus: 2, cores: [[475, 0, 100, 575, 0], [475, 0, 100, 575, 0]] },
    ])
  })
  it('mean: half busy for 8 s, then a 2 s burst on both cores, reads 1.2 CPUs (the window), never sleeping', () => {
    const state = keptAt([keptOf(10_000, even(2, 0, 1_000)), keptOf(18_000, even(2, 400, 1_400))])
    for (const wait of [false, true]) {
      const m = mac(state, 20_000, [even(2, 600, 1_400)])
      expect(status.busyCores(m.system, wait)).toBeCloseTo(1.2, 6) // 1,200 busy of 2,000 ms on 2 cores
      expect(m.pauses).toEqual([])
    }
  })
  it('no wait (under the lock): with no sample 0.5 s old it sleeps not and gives null; an empty file keeps this one', () => {
    const state = keptAt([keptOf(19_800, even(2, 400, 1_400))])
    const m = mac(state, 20_000, [even(2, 600, 1_400)])
    expect(status.busyCores(m.system, false)).toBe(null)
    expect(m.pauses).toEqual([])
    const empty = keptAt([])
    expect(status.busyCores(mac(empty, 20_000, [even(2, 600, 1_400)], m.pauses).system, false)).toBe(null)
    expect(m.pauses).toEqual([])
    expect(read(empty).map((one) => one.at)).toEqual([20_000])
  })
  it('no wait: with no sample 5 s old it pairs with the newest at least 0.5 s old', () => {
    const state = keptAt([keptOf(18_000, even(2, 400, 1_400))])
    const m = mac(state, 20_000, [even(2, 600, 1_400)])
    expect(status.busyCores(m.system, false)).toBeCloseTo(2, 6) // 400 busy of 400 ms on 2 cores
    expect(m.pauses).toEqual([])
  })
  it('a kept sample over 30 s old is not paired: a fresh pair is taken', () => {
    const state = keptAt([keptOf(10_000, even(2, 0, 1_000))])
    const m = mac(state, 41_000, [even(2, 600, 1_400), even(2, 650, 1_450)])
    expect(status.busyCores(m.system)).toBeCloseTo(1, 6)
    expect(m.pauses).toEqual([500])
  })
})

describe('busyCores on macOS: an unreadable pair gives null (the load path)', () => {
  const BASE = [core(100, 100, 100, 100, 100), core(100, 100, 100, 100, 100)]
  it('a kept macOS sample without whole per-core times is not paired', () => {
    for (const bad of [{ cores: undefined }, { cores: [[1, 1, 1, 1, 1]] }, { cores: [[1, 1, 1, 1], [1, 1, 1, 1, 1]] }, { cores: [[1, 1, 1, 1, 'x'], [1, 1, 1, 1, 1]] }]) {
      const m = mac(keptAt([{ ...keptOf(12_000, even(2, 0, 1_000)), ...bad }]), 20_000, [even(2, 600, 1_400)])
      expect(status.busyCores(m.system, false)).toBe(null)
    }
  })
  it('any one summed time that went back (sleep and wake, a wrap) gives null, though busy and total grew', () => {
    for (const name of ['user', 'nice', 'sys', 'idle', 'irq']) {
      const times = { user: 300, nice: 300, sys: 300, idle: 300, irq: 300, [name]: 50 }
      const now = [core(times.user, times.nice, times.sys, times.idle, times.irq), core(times.user, times.nice, times.sys, times.idle, times.irq)]
      const m = mac(keptAt([keptOf(10_000, BASE)]), 20_000, [now])
      expect(status.busyCores(m.system, false), name).toBe(null)
    }
  })
  it('every counter lower (counters reset) gives null; a total that did not grow gives null', () => {
    expect(status.busyCores(mac(keptAt([keptOf(10_000, BASE)]), 20_000, [even(2, 10, 10)]).system, false)).toBe(null)
    expect(status.busyCores(mac(keptAt([keptOf(10_000, BASE)]), 20_000, [BASE]).system, false)).toBe(null)
    const cold = mac(temp('kit-mac-busy-'), 10_000, [BASE, BASE])
    expect(status.busyCores(cold.system)).toBe(null)
  })
  it('wake from sleep between the two samples of a cold pair: a counter went back, so null (the load path)', () => {
    const before = [core(5_000, 0, 2_000, 90_000, 0), core(4_000, 0, 1_000, 95_000, 0)]
    const woke = [core(5_100, 0, 2_050, 80_000, 0), core(4_100, 0, 1_050, 120_000, 0)] // idle of core 0 went back
    const cold = mac(temp('kit-mac-busy-'), 10_000, [before, woke])
    expect(status.busyCores(cold.system)).toBe(null)
    expect(cold.pauses).toEqual([500])
    const freeLook = { ...cold.system, loadavg: () => [45, 45, 45], memory: () => ({ total: 128 * GIB, available: 64 * GIB }), memoryUse: () => 0 }
    const woken = mac(temp('kit-mac-busy-'), 10_000, [before, woke]).system
    expect(status.freeOf([], 0, { cpus: 32, reserveCpu: 4, reserveMemGb: 8, maxLoad: 0.5 }, { ...freeLook, busyCores: (wait) => status.busyCores(woken, wait) }, true)).toMatchObject({ cpu: 14, source: 'load' })
  })
  it('a pair whose core count differs gives null', () => {
    const three = [0, 1, 2].map(() => core(300, 300, 300, 300, 300)) // every summed time grew, but 3 cores, not 2
    expect(status.busyCores(mac(keptAt([keptOf(10_000, BASE)]), 20_000, [three]).system, false)).toBe(null)
  })
  it('os.cpus() that throws, is empty or has a bad time gives null', () => {
    const state = temp('kit-mac-busy-')
    const base = mac(state, 10_000, [[]]).system
    expect(status.busyCores({ ...base, cpuTimes: () => { throw new Error('unread') } })).toBe(null)
    expect(status.busyCores({ ...base, cpuTimes: () => [] })).toBe(null)
    expect(status.busyCores({ ...base, cpuTimes: () => [core(1, 1, 1, -5, 1)] })).toBe(null)
  })
  it('a Linux sample (no tag) is never paired on macOS, nor a macOS one on Linux', () => {
    const linux = keptAt([{ at: 12_000, busy: 0, total: 1_000 }])
    expect(status.busyCores(mac(linux, 20_000, [even(2, 600, 1_400)]).system, false)).toBe(null)
    const darwin = keptAt([keptOf(12_000, even(2, 0, 1_000))])
    const stat = Buffer.from('cpu  1200 0 0 2800 0 0 0 0 0 0\ncpu0 1 1 1 1 1 1 1 1 0 0\ncpu1 1 1 1 1 1 1 1 1 0 0\n')
    const onLinux = { platform: 'linux', uid: process.getuid(), stateDir: () => darwin, wall: () => 20_000, readFile: () => stat, pause: () => {} }
    expect(status.busyCores(onLinux, false)).toBe(null)
    // the Linux look kept its own sample, with no tag as in 1.9.5, and dropped the macOS one it ignored
    expect(read(darwin).at(-1)).toEqual({ at: 20_000, busy: 1_200, total: 4_000 })
  })
  it('the default reader is os.cpus(): a macOS system with no cpuTimes reads this machine', () => {
    const m = mac(temp('kit-mac-busy-'), Date.now(), [[]])
    delete m.system.cpuTimes
    m.system.pause = () => (m.clock.at += 500)
    const got = status.busyCores(m.system)
    expect(got === null || (got >= 0 && got <= 4096)).toBe(true)
    expect(read(m.system.stateDir()).every((one) => one.source === 'darwin')).toBe(true)
  })
})

describe('the real os.cpus() on a Mac (skipped elsewhere; the Mac proof runs it)', () => {
  it.runIf(process.platform === 'darwin')('over about 1 s: total grows by cores x 1000 ms (within 30%), no time goes back, busyCores is in 0..cores', () => {
    const first = status.timesTicks(cpus())
    const start = Date.now()
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1_000)
    const second = status.timesTicks(cpus())
    const elapsed = Date.now() - start
    expect(first).not.toBe(null)
    expect(second.cpus).toBe(first.cpus)
    expect((second.total - first.total) / (first.cpus * elapsed)).toBeGreaterThan(0.7)
    expect((second.total - first.total) / (first.cpus * elapsed)).toBeLessThan(1.3)
    expect(first.cores.every((times, n) => times.every((value, k) => second.cores[n][k] >= value))).toBe(true)
    const state = temp('kit-mac-busy-')
    const system = { platform: 'darwin', uid: process.getuid(), stateDir: () => state, wall: () => Date.now() } // os.cpus(), a real pause
    const busy = status.busyCores(system)
    expect(Number.isFinite(busy)).toBe(true)
    expect(busy).toBeGreaterThanOrEqual(0)
    expect(busy).toBeLessThanOrEqual(cpus().length)
  })
})

describe('freeOf on macOS: measured busy cores, not the load', () => {
  const LIMITS = { cpus: 32, reserveCpu: 4, reserveMemGb: 8, maxLoad: 0.5 }
  /** freeOf's system on macOS: the load given, os.cpus() pairs measuring `busy` of 32 cores (cold, one pause). */
  const machine = (load, busy) => {
    const per = Math.round((busy / 32) * 1_000)
    const m = mac(temp('kit-mac-busy-'), 10_000, [even(32, 0, 1_000), even(32, per, 2_000 - per)])
    return { ...m.system, loadavg: () => [load, load, load], memory: () => ({ total: 128 * GIB, available: 64 * GIB }), memoryUse: () => 0, busyCores(wait) { return status.busyCores(this, wait) } }
  }
  it('a high load with few busy cores gives room: load 45, 4 busy, reserve 4: 24 free (the load path said 14)', () => {
    const got = status.freeOf([], 0, LIMITS, machine(45, 4), true)
    expect(got.cpu).toBe(24)
    expect(got.source).toBe('busy')
  })
  it('a low load with busy cores gives none: load 2, 31 busy: 0 free (the load path said 28)', () => {
    const got = status.freeOf([], 0, LIMITS, machine(2, 31), true)
    expect(got.cpu).toBe(0)
    expect(got.source).toBe('busy')
  })
  it('unread (os.cpus() throws): the load average is the figure and the source is `load`', () => {
    const got = status.freeOf([], 0, LIMITS, { ...machine(45, 4), cpuTimes: () => { throw new Error('unread') } }, true)
    expect(got).toMatchObject({ cpu: 14, source: 'load' })
  })
  it('seeded property check, 300 cases of 1 to 24 mixed cores, grants, use, holds: 0 <= free <= CPUs - reserve - busy', () => {
    let seed = 1176
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
    const state = temp('kit-mac-busy-')
    let at = 100_000
    for (let n = 0; n < 300; n += 1) {
      at += 60_000 // every kept sample is over 30 s old: each case takes a cold pair of its own
      const cpus = 1 + Math.floor(rand() * 24)
      const base = Array.from({ length: cpus }, (_, i) => core(...[0, 0, 0, 0, 0].map(() => Math.floor(rand() * 1e7)), i % 3 === 0 ? 'efficiency' : 'performance'))
      const spent = base.map(() => Math.floor(rand() * 501)) // busy ms of the 500 ms pause, per core
      const later = base.map((one, i) => {
        const t = one.times
        const [u, s, q] = [Math.floor(spent[i] / 2), Math.floor(spent[i] / 4), spent[i] - Math.floor(spent[i] / 2) - Math.floor(spent[i] / 4)]
        return core(t.user + u, t.nice, t.sys + s, t.idle + 500 - spent[i], t.irq + q, one.model)
      })
      const limits = { cpus, reserveCpu: Math.floor(cpus / 4), reserveMemGb: 1, maxLoad: 0.5 }
      const m = mac(state, at, [base, later])
      const busy = status.busyCores(m.system)
      expect(busy, `case ${n}`).toBeCloseTo(spent.reduce((a, b) => a + b, 0) / 500, 6)
      const leases = Array.from({ length: Math.floor(rand() * 4) }, () => { const g = 1 + Math.floor(rand() * 4); return { cpu: { min: g, max: g, grant: g }, mem: { min: 1, max: 1, grant: 1 } } })
      const uses = new Map(leases.map((one) => [one, rand() < 0.2 ? null : rand() * one.cpu.grant * 1.3]))
      const held = Math.floor(rand() * 3)
      const system = { loadavg: () => [rand() * 64, 0, 0], busyCores: () => busy, cpuUse: (one) => uses.get(one), memory: () => ({ total: 8 * GIB, available: 4 * GIB }), memoryUse: () => 0 }
      const free = status.freeOf(leases, held, limits, system).cpu
      expect(free, `case ${n}: ${cpus} cores, busy ${busy}`).toBeGreaterThanOrEqual(0)
      expect(free, `case ${n}: ${cpus} cores, busy ${busy}`).toBeLessThanOrEqual(Math.max(0, cpus - limits.reserveCpu - busy))
    }
  })
})

describe('broker.mjs status names the source on the free line', () => {
  const snapshot = (source) => ({
    leases: [], queue: [], free: { cpu: 6, mem: 20, source }, caps: { on: false, reason: 'set off' }, head: null,
    limits: { cpus: 12, totalGb: 64, reserveCpu: 3, reserveMemGb: 8 }, hold: null, names: [], pool: null, actions: null, watchman: null,
  })
  const freeLine = (source, platform) => status.statusLines(snapshot(source), {}, { platform, wall: () => 0, loadavg: () => [6, 6, 6] }).find((one) => one.startsWith('free: '))
  const LINE = 'free: 6 CPUs and 20 GB (of 12 CPUs and 64 GB; reserve 3 CPUs and 8 GB; load 0.50 per CPU)'
  it('macOS measured: `; busy cores, measured`; the load path anywhere: `; load average`', () => {
    expect(freeLine('busy', 'darwin')).toBe(`${LINE}; busy cores, measured`)
    expect(freeLine('load', 'darwin')).toBe(`${LINE}; load average`)
    expect(freeLine('load', 'linux')).toBe(`${LINE}; load average`)
  })
  it('Linux measured, or a free figure with no source: the line as in 1.9.5', () => {
    expect(freeLine('busy', 'linux')).toBe(LINE)
    expect(freeLine(undefined, 'darwin')).toBe(LINE)
  })
})

describe('acquire on macOS: a cold first look is judged by measured busy cores', () => {
  // 16 cores, reserve 2, 12 busy outside the kit, a load of 2, no leases, no kept sample. os.cpus() is read from a
  // clock: each core spends every ms since the start, 12 of 16 busy. The load path would leave 14 - 0 = 14 free.
  it('the grant never passes CPUs - reserve - busy (2); acquire primed a pair outside the lock', async () => {
    const [state, here, home] = [temp('kit-mac-busy-state-'), temp('kit-mac-busy-here-'), temp('kit-mac-busy-home-')]
    const zero = Date.now() - 100_000
    const cpuTimes = () => {
      const ms = Date.now() - zero
      return Array.from({ length: 16 }, (_, n) => (n < 12 ? core(ms, 0, 0, 0, 0) : core(0, 0, 0, ms, 0)))
    }
    const settings = { commands: {}, workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 2, reserveMemGb: 8, caps: 'off' } }
    const system = {
      ...broker.SYSTEM, platform: 'darwin', uid: process.getuid(), cpuTimes,
      cwd: () => home, stateDir: () => state, cpus: () => 16, loadavg: () => [2, 2, 2],
      memory: () => ({ total: 64 * GIB, available: 48 * GIB }), memoryUse: () => 0,
      settings: () => ({ ok: true, errors: [], settings }), env: () => ({ PATH: '/usr/bin:/bin', HOME: home }),
      here: () => here, repo: () => ({}), loadWatch: () => null, out: () => {}, err: () => {}, onSignals: () => () => {}, every: () => () => {},
    }
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), 3_000)
    let got
    try { got = await broker.acquire({ class: 'builder', what: 'cold mac run', cpu: { min: 1, max: 14 }, mem: { min: 1, max: 1 }, abort: abort.signal }, system) } catch (error) { got = error } finally { clearTimeout(timer) }
    expect(got instanceof Error ? got.message : got.cpu.grant).toBeLessThanOrEqual(16 - 2 - 12)
    expect(got.cpu.grant).toBeGreaterThanOrEqual(1)
    expect(read(state).every((one) => one.source === 'darwin')).toBe(true)
    await broker.release(got.id, system)
  })
})
