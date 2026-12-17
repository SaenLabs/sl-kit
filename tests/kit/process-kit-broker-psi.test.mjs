/**
 * process-kit-broker-psi.test.mjs — story 106.2: `kit/core/.saen/broker-psi.mjs`, Linux memory pressure (PSI) for the
 * broker: what `pressure` reads from `/proc/pressure/memory`, when `holdNew` holds a new lease, and when
 * `watchPressure` logs a `final` or `release` run as disturbed.
 *
 * Every test passes a system whose readPressure gives a fixture text (or null: no PSI), so no test reads this
 * machine's file; the watch's 10 s look runs on vitest's fake timers.
 *
 * KIT_BROKER_PSI_SCRIPT can name another copy (to show these tests failing on a missing one).
 *
 * Story 113.3, DW-3b (the memory squeeze) has both halves here: holdNew with the leases' scopes, and broker-caps.mjs
 * squeezed and squeeze (KIT_BROKER_CAPS_SCRIPT can name another copy) on a fake system; one test starts a real scope
 * with a 48M MemoryHigh on this machine (skipped without user systemd), raises it and stops it.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_BROKER_PSI_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-psi.mjs')
const CAPS_SCRIPT = process.env.KIT_BROKER_CAPS_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-caps.mjs')

let psi
let caps
beforeAll(async () => {
  psi = await import(pathToFileURL(SCRIPT).href)
  caps = await import(pathToFileURL(CAPS_SCRIPT).href)
})
const units = [] // real scopes this file started
afterAll(() => {
  for (const unit of units) spawnSync('systemctl', ['--user', 'stop', unit], { stdio: 'ignore', timeout: 10_000 })
})
afterEach(() => vi.useRealTimers())

/** The file's text at a given some avg10 (the rest as the kernel writes it). */
const text = (avg10) =>
  `some avg10=${avg10} avg60=1.00 avg300=0.50 total=123456\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=4567\n`
/** A system whose file holds what read() gives (a string, or null when there is no PSI); log calls kept in f.logs. */
function fake(read) {
  const f = { logs: [], reads: 0 }
  f.system = {
    ...psi.SYSTEM,
    readPressure: () => {
      f.reads += 1
      return typeof read === 'function' ? read() : read
    },
    log: (event) => f.logs.push(event),
  }
  return f
}
const settings = (psiPart) => ({ broker: { reserveCpu: 1, ...(psiPart === undefined ? {} : { psi: psiPart }) } })
const lease = (cls) => ({ id: '0b6d8a52-3f0e-4b8e-9d55-3c0f3a1d2e10', class: cls, what: `${cls}-run`, repo: 'repo-1' })

describe('DW-1: pressure(system) reads the some avg10 of /proc/pressure/memory', () => {
  it('a kernel text: { avg10, ok: true }', () => {
    expect(psi.pressure(fake(text('3.14')).system)).toEqual({ avg10: 3.14, ok: true })
    expect(psi.pressure(fake(text('0.00')).system)).toEqual({ avg10: 0, ok: true })
    expect(psi.pressure(fake(text('100.00')).system)).toEqual({ avg10: 100, ok: true })
  })
  it('a text it cannot parse: { avg10: null, ok: false }', () => {
    for (const bad of ['', 'some avg10=abc avg60=1 avg300=1 total=1\n', 'full avg10=5.00 avg60=0 avg300=0 total=0\n', 'garbage', text('-1'), text('250.00')]) {
      expect(psi.pressure(fake(bad).system), JSON.stringify(bad)).toEqual({ avg10: null, ok: false })
    }
    expect(psi.pressure(fake(() => { throw new Error('EACCES') }).system)).toEqual({ avg10: null, ok: false })
  })
  it('no PSI (no file: macOS, an old kernel, a container without it): null', () => {
    expect(psi.pressure(fake(null).system)).toBeNull()
  })
  it("the default readPressure gives null for a missing file and the text of a real one (this machine's, read only)", () => {
    const real = psi.SYSTEM.readPressure()
    let there = null
    try { there = readFileSync('/proc/pressure/memory', 'utf8') } catch { there = null }
    if (there === null) expect(real).toBeNull()
    else expect(psi.pressure(psi.SYSTEM)).toMatchObject({ ok: true })
  })
})

describe('DW-2: holdNew(settings, system)', () => {
  it('holds at or above broker.psi.holdAvg10, the reason to one decimal; null below', () => {
    const at = (avg10, part) => psi.holdNew(settings(part), fake(text(avg10)).system)
    expect(at('9.99', { holdAvg10: 10, disturbAvg10: 25 })).toBeNull()
    expect(at('9.90', { holdAvg10: 10 })).toBeNull()
    expect(at('10.00', { holdAvg10: 10 })).toBe('memory pressure 10.0%')
    expect(at('40.00', { holdAvg10: 10 })).toBe('memory pressure 40.0%')
    expect(at('12.34', { holdAvg10: 12 })).toBe('memory pressure 12.3%')
    expect(at('11.00', { holdAvg10: 12 })).toBeNull()
  })
  it('uses 10 when the settings have no broker.psi (or no settings at all)', () => {
    for (const given of [settings(undefined), {}, null, undefined, settings({ disturbAvg10: 30 })]) {
      expect(psi.holdNew(given, fake(text('9.90')).system)).toBeNull()
      expect(psi.holdNew(given, fake(text('10.00')).system)).toBe('memory pressure 10.0%')
      expect(psi.holdNew(given, fake(text('40.00')).system)).toBe('memory pressure 40.0%')
    }
  })
  it('null whenever pressure is null or not ok', () => {
    expect(psi.holdNew(settings({ holdAvg10: 0 }), fake(null).system)).toBeNull()
    expect(psi.holdNew(settings({ holdAvg10: 0 }), fake('some avg10=abc').system)).toBeNull()
  })
})

// ── story 113.3, DW-3b: pressure from one scope at its own limit holds nothing ──
const MIB = 1024 ** 2
const SCOPE_A = 'user.slice/user-1000.slice/user@1000.service/app.slice/saen-0b6d8a52-3f0e-4b8e-9d55-3c0f3a1d2e10.scope'
const SCOPE_B = 'user.slice/user-1000.slice/user@1000.service/app.slice/saen-1c7e9b63-4a1f-4c9f-8e66-4d1a4b2e3f21.scope'
/** A system with the machine's file at `machine` and each scope's files: { high (bytes or 'max'), current, avg10 } or
 * 'unreadable'. The scope files read are kept in f.scopeReads. */
function scoped(machine, scopes) {
  const f = fake(text(machine))
  f.scopeReads = []
  f.system.readScope = (scope, name) => {
    f.scopeReads.push(`${scope} ${name}`)
    const one = scopes[scope]
    if (one === undefined) return null
    if (one === 'unreadable') throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    if (name === 'memory.high') return `${one.high}\n`
    if (name === 'memory.current') return `${one.current}\n`
    if (name === 'memory.pressure') return text(one.avg10)
    return null
  }
  return f
}
const atLimit = (avg10) => ({ high: 1024 * MIB, current: 1020 * MIB, avg10 }) // 99.6 % of its MemoryHigh

describe('113.3 DW-3b: holdNew(settings, scopes, system) does not hold for one scope at its own limit', () => {
  it('the product case: the machine at 75 %, all of it one unit run held at its MemoryHigh: no hold', () => {
    const f = scoped('75.00', { [SCOPE_A]: atLimit('75.00') })
    expect(psi.holdNew(settings(undefined), [SCOPE_A], f.system)).toBeNull()
    expect(f.scopeReads).toEqual([`${SCOPE_A} memory.high`, `${SCOPE_A} memory.current`, `${SCOPE_A} memory.pressure`])
  })
  it('only what that one scope does not explain holds: 75 % with 30 % in the scope leaves 45 %, which holds', () => {
    expect(psi.holdNew(settings(undefined), [SCOPE_A], scoped('75.00', { [SCOPE_A]: atLimit('30.00') }).system)).toBe('memory pressure 75.0%')
    expect(psi.holdNew(settings(undefined), [SCOPE_A], scoped('75.00', { [SCOPE_A]: atLimit('66.00') }).system)).toBeNull() // 9 % left
    expect(psi.holdNew(settings(undefined), [SCOPE_A], scoped('75.00', { [SCOPE_A]: atLimit('65.00') }).system)).toBe('memory pressure 75.0%') // 10 % left
  })
  it('one scope only: two scopes at their limits, 40 % each, the machine at 80 %: the larger is taken off, 40 % holds', () => {
    const f = scoped('80.00', { [SCOPE_A]: atLimit('40.00'), [SCOPE_B]: atLimit('40.00') })
    expect(psi.holdNew(settings(undefined), [SCOPE_A, SCOPE_B], f.system)).toBe('memory pressure 80.0%')
  })
  it('a scope below its limit (pressure from the machine, not its own limit) explains nothing', () => {
    const below = { high: 1024 * MIB, current: 900 * MIB, avg10: '75.00' } // 88 %
    expect(psi.holdNew(settings(undefined), [SCOPE_A], scoped('75.00', { [SCOPE_A]: below }).system)).toBe('memory pressure 75.0%')
    const noHigh = { high: 'max', current: 900 * MIB, avg10: '75.00' } // a run without --mem has no MemoryHigh
    expect(psi.holdNew(settings(undefined), [SCOPE_A], scoped('75.00', { [SCOPE_A]: noHigh }).system)).toBe('memory pressure 75.0%')
  })
  it('a measurement that cannot be read changes nothing: the hold stands', () => {
    const cases = [
      { [SCOPE_A]: 'unreadable' },
      {}, // the scope has ended: no files
      { [SCOPE_A]: { high: 'abc', current: 1020 * MIB, avg10: '75.00' } },
      { [SCOPE_A]: { high: 1024 * MIB, current: '', avg10: '75.00' } },
      { [SCOPE_A]: { high: 1024 * MIB, current: 1020 * MIB, avg10: 'abc' } },
    ]
    for (const files of cases) expect(psi.holdNew(settings(undefined), [SCOPE_A], scoped('75.00', files).system), JSON.stringify(files)).toBe('memory pressure 75.0%')
  })
  it('below holdAvg10 no scope is read; with no scopes holdNew(settings, system) is as before', () => {
    const f = scoped('5.00', { [SCOPE_A]: atLimit('5.00') })
    expect(psi.holdNew(settings(undefined), [SCOPE_A], f.system)).toBeNull()
    expect(f.scopeReads).toEqual([])
    expect(psi.holdNew(settings(undefined), [], scoped('75.00', {}).system)).toBe('memory pressure 75.0%')
    expect(psi.holdNew(settings(undefined), scoped('75.00', {}).system)).toBe('memory pressure 75.0%')
  })
  it('the default readScope reads only a plain control group path and the three memory files', () => {
    for (const bad of ['../etc', 'a/../../b', 'a b', '', null]) expect(() => psi.SYSTEM.readScope(bad, 'memory.high')).toThrow(/not a control group/)
    expect(() => psi.SYSTEM.readScope('user.slice', 'cgroup.procs')).toThrow(/not a control group/)
    expect(psi.SYSTEM.readScope('no-such-group-113-3b.scope', 'memory.high')).toBeNull()
  })
})

describe('DW-3: watchPressure(lease, settings, system)', () => {
  it('a final lease: one disturbed each time avg10 rises from below disturbAvg10 to at or above it, every 10 s', () => {
    vi.useFakeTimers()
    const samples = ['5.00', '24.90', '25.00', '30.00', '26.00', '10.00', '40.00', '40.00']
    const f = fake(() => text(samples.shift() ?? '1.00'))
    const watch = psi.watchPressure(lease('final'), settings(undefined), f.system)
    const readsAtStart = f.reads
    vi.advanceTimersByTime(9_999)
    expect(f.reads).toBe(readsAtStart)
    vi.advanceTimersByTime(1) // 10 s: the first look
    expect(f.reads).toBe(readsAtStart + 1)
    vi.advanceTimersByTime(70_000)
    expect(f.logs).toEqual([
      { type: 'disturbed', lease: lease('final').id, class: 'final', what: 'final-run', repo: 'repo-1', reason: 'memory pressure 25.0%' },
      { type: 'disturbed', lease: lease('final').id, class: 'final', what: 'final-run', repo: 'repo-1', reason: 'memory pressure 40.0%' },
    ])
    watch.stop()
  })
  it('a release lease is watched too, with broker.psi.disturbAvg10 from the settings', () => {
    vi.useFakeTimers()
    const f = fake(text('15.00'))
    const watch = psi.watchPressure(lease('release'), settings({ holdAvg10: 10, disturbAvg10: 15 }), f.system)
    vi.advanceTimersByTime(30_000)
    expect(f.logs).toHaveLength(1)
    expect(f.logs[0]).toMatchObject({ type: 'disturbed', class: 'release', reason: 'memory pressure 15.0%' })
    watch.stop()
  })
  it('builder, nightly or no PSI: nothing (no read on a timer, no log)', () => {
    vi.useFakeTimers()
    for (const [cls, read] of [['builder', text('90.00')], ['nightly', text('90.00')], ['final', null], ['release', null]]) {
      const f = fake(read)
      const watch = psi.watchPressure(lease(cls), settings(undefined), f.system)
      const before = f.reads
      vi.advanceTimersByTime(600_000)
      expect(f.reads, cls).toBe(before)
      expect(f.logs, cls).toEqual([])
      expect(() => watch.stop()).not.toThrow()
    }
  })
  it('stop() ends the looks and is safe to repeat', () => {
    vi.useFakeTimers()
    const f = fake(text('50.00'))
    const watch = psi.watchPressure(lease('final'), settings(undefined), f.system)
    watch.stop()
    watch.stop()
    const before = f.reads
    vi.advanceTimersByTime(600_000)
    expect(f.reads).toBe(before)
    expect(f.logs).toEqual([])
  })
  it('a log that throws, or a system without log, never fails the watch', () => {
    vi.useFakeTimers()
    const f = fake(text('50.00'))
    const watch = psi.watchPressure(lease('final'), settings(undefined), { ...f.system, log: () => { throw new Error('disk full') } })
    expect(() => vi.advanceTimersByTime(30_000)).not.toThrow()
    watch.stop()
    const { log, ...without } = f.system
    const other = psi.watchPressure(lease('final'), settings(undefined), without)
    expect(() => vi.advanceTimersByTime(30_000)).not.toThrow()
    other.stop()
  })
})

describe('DW-8: the script conventions', () => {
  it('importing runs nothing; the exports; a frozen SYSTEM; no child process; ≤ 500 lines and 40,960 bytes', () => {
    const source = readFileSync(SCRIPT, 'utf8')
    expect(source.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(source)).toBeLessThanOrEqual(40_960)
    const imports = [...source.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
    expect(imports.every((name) => name.startsWith('node:'))).toBe(true)
    expect(imports).not.toContain('node:child_process')
    expect(source).not.toMatch(/child_process|\bspawn(Sync)?\(/)
    expect(Object.isFrozen(psi.SYSTEM)).toBe(true)
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(SCRIPT).href)}); console.log(Object.keys(m).sort().join(','))`], { encoding: 'utf8' })
    expect(r.status).toBe(0)
    expect(r.stderr).toBe('')
    expect(r.stdout.trim()).toBe('SYSTEM,holdNew,pressure,watchPressure')
  })
})

describe('break-it', () => {
  it('avg10 jumps between 24.9 and 25.1 every sample: one disturbed per rise, not one per sample', () => {
    vi.useFakeTimers()
    let n = 0
    const f = fake(() => text(n++ % 2 === 0 ? '24.90' : '25.10'))
    const watch = psi.watchPressure(lease('final'), settings(undefined), f.system)
    const startReads = f.reads
    vi.advanceTimersByTime(200_000) // 20 looks
    const looks = f.reads - startReads
    expect(looks).toBe(20)
    const rises = Math.floor(looks / 2) // below, above, below, above ...
    expect(f.logs).toHaveLength(rises)
    expect(new Set(f.logs.map((one) => one.reason))).toEqual(new Set(['memory pressure 25.1%']))
    watch.stop()
  })
  it('some avg10=abc, or 1 MB of text: ok false, no hold, no disturbed', () => {
    vi.useFakeTimers()
    const big = `${text('50.00')}${'x'.repeat(1024 * 1024)}`
    for (const bad of ['some avg10=abc avg60=0.00 avg300=0.00 total=0\n', big]) {
      const f = fake(bad)
      expect(psi.pressure(f.system)).toEqual({ avg10: null, ok: false })
      expect(psi.holdNew(settings(undefined), f.system)).toBeNull()
      const watch = psi.watchPressure(lease('final'), settings(undefined), f.system)
      vi.advanceTimersByTime(60_000)
      expect(f.logs).toEqual([])
      watch.stop()
    }
  })
  it('pressure high for an hour: every look holds with the reason, one disturbed, and nothing else is touched', () => {
    vi.useFakeTimers()
    const used = new Set()
    const f = fake(text('60.00'))
    const system = new Proxy(f.system, { get: (target, key) => (used.add(key), target[key]) })
    for (let minute = 0; minute < 60; minute += 1) expect(psi.holdNew(settings(undefined), system)).toBe('memory pressure 60.0%')
    const watch = psi.watchPressure(lease('final'), settings(undefined), system)
    vi.advanceTimersByTime(3_600_000)
    watch.stop()
    expect(f.logs).toHaveLength(1)
    // the lease is never taken back: no system member but the file's read, the timer and log is used
    expect([...used].filter((key) => typeof key === 'string').sort()).toEqual(['every', 'log', 'readPressure'])
  })
})

// ── story 113.3, DW-3b: broker-caps.mjs raises a MemoryHigh the run sits at ──
const GIB = 1024 ** 3
const ROOT = 'user.slice/user-1000.slice/user@1000.service'
const ON = { on: true, reason: 'user systemd scopes', root: ROOT }
/** A caps system: each lease's scope files from scopes[what] ({ high (GB, or 'max'), use (GB) } or 'unreadable');
 * every command kept in f.calls and answered `answer` (default: set-property succeeds). */
function capsFake(scopes, answer = () => ({ status: 0, text: '' })) {
  const f = { calls: [], err: '', dirs: new Map() }
  f.system = {
    platform: 'linux',
    env: () => ({ PATH: '/usr/bin:/bin', XDG_RUNTIME_DIR: '/run/user/1000' }),
    readFile: (path) => {
      const one = f.dirs.get(path.slice(0, path.lastIndexOf('/')))
      const file = path.slice(path.lastIndexOf('/') + 1)
      if (one === undefined || one === 'unreadable' || !['memory.high', 'memory.current'].includes(file)) throw Object.assign(new Error('no'), { code: 'EACCES' })
      if (file === 'memory.high') return Buffer.from(one.high === 'max' ? 'max\n' : `${Math.round(one.high * GIB)}\n`)
      return Buffer.from(`${Math.round(one.use * GIB)}\n`)
    },
    memoryUse: () => 0,
    exec: (program, args) => (f.calls.push([program, ...args]), answer(program, args)),
    err: (text) => (f.err += text),
  }
  f.lease = (cls, what, cpu, mem, memCap = true) => {
    const id = randomUUID()
    const l = { id, pid: 4242, bootId: 'b', start: 's', class: cls, what, cpu: { min: cpu[0], max: cpu[1], grant: cpu[2] }, mem: { min: mem[0], max: mem[1], grant: mem[2] }, since: f.calls.length + f.dirs.size, scope: `${ROOT}/app.slice/saen-${id}.scope`, ...(memCap ? { memCap: true } : {}) }
    f.dirs.set(`/sys/fs/cgroup/${l.scope}`, scopes[what])
    return l
  }
  return f
}
const setHigh = (l, gbText) => ['systemctl', '--user', 'set-property', '--runtime', `saen-${l.id}.scope`, `MemoryHigh=${gbText}G`]

describe('113.3 DW-3b: squeezed and squeeze raise a MemoryHigh the run sits at, within the free memory', () => {
  it('the product case: a unit run booked 1-3 GB held at 1 GB while 29 GB are free: MemoryHigh only, to its max, one line', () => {
    const f = capsFake({ unit: { high: 1, use: 0.98 } })
    const unit = f.lease('builder', 'unit', [1, 4, 4], [1, 3, 1])
    expect(caps.squeezed(unit, f.system)).toEqual({ highGb: 1, useGb: expect.closeTo(0.98, 5) })
    const changes = caps.rebalance({ leases: [unit], queue: [], head: null, free: { cpu: 4, mem: 29 }, caps: ON }, f.system)
    expect(f.calls).toEqual([setHigh(unit, '3')])
    expect(changes).toHaveLength(1)
    expect(changes[0]).toMatchObject({ lease: { id: unit.id, mem: { min: 1, max: 3, grant: 3 } }, cpu: 0, mem: 2, for: null })
    caps.settle(changes, f.system)
    expect(f.err).toBe("broker: raised MemoryHigh of builder 'unit' to 3 GB (it used 0.9 GB at its limit of 1 GB; 29 GB free)\n")
    expect(f.calls).toHaveLength(1) // no docker update: the CPUs did not change; nothing is stopped
  })
  it('its max does not fit the free room: 1.25 x its use, within the free room; never into the reserve', () => {
    const f = capsFake({ big: { high: 2, use: 2 } })
    const big = f.lease('builder', 'big', [1, 4, 4], [1, 8, 2])
    const changes = caps.squeeze({ leases: [big], free: { cpu: 0, mem: 1 }, caps: ON }, f.system) // 8 GB does not fit 1 GB free
    expect(f.calls).toEqual([setHigh(big, '2.5')])
    expect(changes[0].lease.mem.grant).toBe(2.5)
    const tight = capsFake({ big: { high: 2, use: 2 } })
    const again = tight.lease('builder', 'big', [1, 4, 4], [1, 8, 2])
    caps.squeeze({ leases: [again], free: { cpu: 0, mem: 0.3 }, caps: ON }, tight.system)
    expect(tight.calls).toEqual([setHigh(again, '2.3')]) // only the 0.3 GB free: free.mem is already less the reserve
  })
  it('the free room is shared: the higher class first, the next gets what is left', () => {
    const f = capsFake({ a: { high: 2, use: 2 }, b: { high: 2, use: 2 } })
    const b = f.lease('nightly', 'b', [1, 4, 4], [1, 2, 2])
    const a = f.lease('builder', 'a', [1, 4, 4], [1, 2, 2])
    const changes = caps.squeeze({ leases: [b, a], free: { cpu: 0, mem: 0.7 }, caps: ON }, f.system)
    expect(f.calls).toEqual([setHigh(a, '2.5'), setHigh(b, '2.2')])
    expect(changes.map((c) => c.squeeze.tookGb)).toEqual([0.5, expect.closeTo(0.2, 5)])
  })
  it('nothing changes: no free memory, below its limit, no MemoryHigh, no --mem, an unreadable scope, under 0.1 GB, caps off', () => {
    const f = capsFake({ low: { high: 2, use: 1.5 }, max: { high: 'max', use: 3 }, gone: 'unreadable', edge: { high: 2, use: 2 }, plain: { high: 2, use: 2 } })
    const [low, max, gone, edge] = ['low', 'max', 'gone', 'edge'].map((what) => f.lease('builder', what, [1, 4, 4], [1, 4, 2]))
    const plain = f.lease('builder', 'plain', [1, 4, 4], [1, 4, 2], false)
    for (const free of [{ cpu: 0, mem: 0 }, null]) expect(caps.squeeze({ leases: [edge], free, caps: ON }, f.system)).toEqual([])
    expect(caps.squeeze({ leases: [low, max, gone, plain], free: { cpu: 0, mem: 20 }, caps: ON }, f.system)).toEqual([])
    expect(caps.squeeze({ leases: [edge], free: { cpu: 0, mem: 0.05 }, caps: ON }, f.system)).toEqual([]) // 2.05 GB: under 0.1 GB more
    expect(caps.squeeze({ leases: [edge], free: { cpu: 0, mem: 20 }, caps: { on: false } }, f.system)).toEqual([])
    expect(f.calls).toEqual([])
    for (const one of [low, max, gone]) expect(caps.squeezed(one, f.system)).toBeNull()
  })
  it('a scope that has ended, or a systemctl that does not answer: no change; a late one is not called again', () => {
    const f = capsFake({ a: { high: 2, use: 2 }, b: { high: 2, use: 2 } }, () => ({ why: 'no answer in 10 s' }))
    const [a, b] = ['a', 'b'].map((what) => f.lease('builder', what, [1, 4, 4], [1, 4, 2]))
    expect(caps.squeeze({ leases: [a, b], free: { cpu: 0, mem: 20 }, caps: ON }, f.system)).toEqual([])
    expect(f.calls).toHaveLength(1)
    expect(f.err).toMatch(/systemctl did not answer/)
    const g = capsFake({ a: { high: 2, use: 2 } }, () => ({ status: 1, text: '' }))
    expect(caps.squeeze({ leases: [g.lease('builder', 'a', [1, 4, 4], [1, 4, 2])], free: { cpu: 0, mem: 20 }, caps: ON }, g.system)).toEqual([])
  })
  it('rebalance squeezes first, from the free room, and a waiting head still gets its give-back', () => {
    const f = capsFake({ unit: { high: 1, use: 1 }, night: { high: 'max', use: 0.5 } })
    const unit = f.lease('builder', 'unit', [1, 2, 2], [1, 3, 1])
    const night = f.lease('nightly', 'night', [1, 4, 4], [1, 2, 2])
    const head = { id: randomUUID(), class: 'final', what: 'gate', cpu: { min: 3, max: 3 }, mem: { min: 1, max: 1 }, arrival: 1 }
    const changes = caps.rebalance({ leases: [unit, night], queue: [head], head, free: { cpu: 0, mem: 4 }, caps: ON }, f.system)
    expect(f.calls[0]).toEqual(setHigh(unit, '3'))
    expect(changes.map((c) => [c.lease.what, c.squeeze ? 'squeeze' : c.for?.what])).toEqual([['unit', 'squeeze'], ['night', 'gate']])
  })
})

// ── story 113.3, DW-3b: a real scope held at its MemoryHigh (this machine) ──
const userSystemd = (() => {
  const ran = spawnSync('systemctl', ['--user', 'show', '-p', 'SystemState'], { encoding: 'utf8', timeout: 10_000 })
  if (ran.error) return `systemctl cannot be run (${ran.error.code})`
  return /^SystemState=(running|degraded)$/m.test(ran.stdout ?? '') ? null : 'user systemd is not running here'
})()
const show = (unit) => {
  const ran = spawnSync('systemctl', ['--user', 'show', '-p', 'MemoryHigh', '-p', 'ActiveState', unit], { encoding: 'utf8', timeout: 10_000 })
  return Object.fromEntries((ran.stdout ?? '').trim().split('\n').map((line) => line.split('=')))
}
async function until(test, what, limit) {
  for (const end = Date.now() + limit; !(await test()); await new Promise((done) => setTimeout(done, 100))) {
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
  }
}

describe('113.3 DW-3b: a real scope held at its MemoryHigh is raised live (this machine)', () => {
  it('a scope with MemoryHigh 48M whose process wants about 90 MB: squeeze raises it to its max; systemctl --user show reads it back', async (context) => {
    const system = { ...caps.SYSTEM, env: () => process.env, err: (text) => err.push(text) }
    const err = []
    const on = userSystemd === null ? caps.capsAvailable({ caps: 'auto' }, system) : { on: false, reason: userSystemd }
    if (!on.on) {
      process.stdout.write(`DW-3b real scope skipped: ${on.reason}\n`)
      return context.skip()
    }
    const id = randomUUID()
    const unit = `saen-${id}.scope`
    units.push(unit)
    const program = 'const b = Buffer.alloc(48 * 1024 * 1024, 1); setInterval(() => (b[0] += 1), 1000)'
    const child = spawn('systemd-run', ['--user', '--scope', '--quiet', `--unit=saen-${id}`, '--slice=app.slice', '-p', 'MemoryHigh=48M', '--', process.execPath, '-e', program], { stdio: 'ignore' })
    try {
      await until(() => show(unit).ActiveState === 'active', 'the scope', 20_000)
      const l = { id, pid: child.pid, bootId: 'b', start: 's', class: 'builder', what: 'real squeeze', cpu: { min: 1, max: 1, grant: 1 }, mem: { min: 0.05, max: 0.3, grant: 0.05 }, since: 1, scope: caps.scopeOf(on, id), memCap: true }
      await until(() => caps.squeezed(l, system) !== null, 'the run at its MemoryHigh', 20_000)
      const changes = caps.squeeze({ leases: [l], free: { cpu: 0, mem: 1 }, caps: on }, system)
      expect(changes).toHaveLength(1)
      expect(Math.abs(Number(show(unit).MemoryHigh) - 0.3 * GIB)).toBeLessThan(1024 * 1024)
      caps.settle(changes, system)
      expect(err.join('')).toMatch(/^broker: raised MemoryHigh of builder 'real squeeze' to 0\.3 GB \(it used [\d.]+ GB at its limit of [\d.]+ GB; 1 GB free\)\n$/)
      process.stdout.write(`DW-3b read back: ${JSON.stringify(show(unit))}\n`)
    } finally {
      spawnSync('systemctl', ['--user', 'stop', unit], { stdio: 'ignore', timeout: 10_000 })
      child.kill()
    }
  }, 60_000)
})
