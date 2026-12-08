/**
 * process-kit-broker-psi.test.mjs — story 106.2: `kit/core/.saen/broker-psi.mjs`, Linux memory pressure (PSI) for the
 * broker: what `pressure` reads from `/proc/pressure/memory`, when `holdNew` holds a new lease, and when
 * `watchPressure` logs a `final` or `release` run as disturbed.
 *
 * Every test passes a system whose readPressure gives a fixture text (or null: no PSI), so no test reads this
 * machine's file; the watch's 10 s look runs on vitest's fake timers.
 *
 * KIT_BROKER_PSI_SCRIPT can name another copy (to show these tests failing on a missing one).
 */
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_BROKER_PSI_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-psi.mjs')

let psi
beforeAll(async () => {
  psi = await import(pathToFileURL(SCRIPT).href)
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
