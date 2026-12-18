/**
 * process-kit-broker-lend-memory.test.mjs — story 114.1: booked but unused memory is lent by measured use.
 * `kit/core/.saen/broker-caps.mjs` (the hold-back, used, activity, the lent leases' memory limit), `broker.mjs` (the
 * borrow judged per part, the minimum while others wait, the shift for a head that fits the lent room) and
 * `broker-status.mjs` (judgedRoom, the free line, the wait reason).
 *
 * Every test runs on a fake system: no systemctl, no scope and no process is started or signalled. Each state folder is
 * a new folder under the temporary folder, never ~/.saen-kit. The leases a test writes name this test process (it is
 * alive), so the broker counts them.
 *
 * KIT_BROKER_SCRIPT can name another copy of broker.mjs, with broker-caps.mjs and broker-status.mjs beside it (the
 * fail-before run).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const BROKER_SCRIPT = process.env.KIT_BROKER_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker.mjs')
const KIT = dirname(BROKER_SCRIPT)
const GIB = 1024 ** 3
const ROOT = 'user.slice/user-1000.slice/user@1000.service'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-lend-mem-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let caps
let broker
let status
beforeAll(async () => {
  broker = await import(pathToFileURL(BROKER_SCRIPT).href)
  caps = await import(pathToFileURL(join(KIT, 'broker-caps.mjs')).href)
  status = await import(pathToFileURL(join(KIT, 'broker-status.mjs')).href)
})

/** A lease for the pure functions. cpu and mem: [min, max, grant]. */
function lease(cls, what, cpu, mem, extra = {}) {
  const id = randomUUID()
  return { id, pid: 4242, bootId: 'b', start: 's', class: cls, what, cpu: { min: cpu[0], max: cpu[1], grant: cpu[2] }, mem: { min: mem[0], max: mem[1], grant: mem[2] }, since: 1_000, scope: `${ROOT}/app.slice/saen-${id}.scope`, ...extra }
}
const usedGb = (gb) => () => ({ cpu: 0, mem: gb === null ? null : gb * GIB })
/** Writes a lease's use samples: each { ago (ms before now), cpuS, mem (GB) or no mem }. */
function writeSamples(state, id, now, samples) {
  mkdirSync(join(state, 'use'), { recursive: true, mode: 0o700 })
  const list = samples.map((one) => ({ at: now - one.ago, cpuS: one.cpuS, ...(one.mem === undefined ? {} : { mem: Math.round(one.mem * GIB) }) }))
  writeFileSync(join(state, 'use', `${id}.json`), JSON.stringify({ samples: list }), { mode: 0o600 })
}

// ── broker-caps.mjs ─────────────────────────────────────────────────────────

describe('114.1 DW-1: a lease holds back max(0, min(grant - used, margin)); margin max(1 GB, 15% of the grant); its minimum plays no part', () => {
  const look = (one, availableGb, reserveMemGb = 8) => ({ leases: [one], held: 0, limits: { cpus: 32, reserveCpu: 4, reserveMemGb }, load: 0, memory: { available: availableGb * GIB } })
  it('the measured case: a fixed 24 GB booking that uses 8.9 GB holds back 3.6 GB and lends the rest', () => {
    const final = lease('final', 'full run', [24, 24, 24], [24, 24, 24]) // min = grant: 1.9.2 lent nothing
    const room = caps.lendRoom(look(final, 14), usedGb(8.9))
    expect(room.counted[0].mem).toBeCloseTo(3.6, 5) // 15% of 24
    expect(room.mem).toBe(2.4) // 14 - 8 (reserve) - 3.6
  })
  it('the margin is at least 1 GB, never more than the unused part, never below 0; unread holds the whole grant', () => {
    const held = (mem, gb) => caps.lendRoom(look(lease('builder', 'b', [1, 1, 1], mem), 64, 64), usedGb(gb)).counted[0].mem
    expect(held([4, 4, 4], 1)).toBe(1) // 15% of 4 is 0.6: 1 GB
    expect(held([4, 4, 4], 3.5)).toBeCloseTo(0.5, 5) // grant - used
    expect(held([4, 4, 4], 5)).toBe(0) // above its grant
    expect(held([4, 4, 4], null)).toBe(4)
    expect(held([2, 8, 8], 0.5)).toBeCloseTo(1.2, 5) // not its minimum (1.9.2: 2 - 0.5 = 1.5)
    expect(held([8, 8, 8], 0.5)).toBeCloseTo(1.2, 5) // a fixed booking lends as any other
  })
})

describe('114.1 DW-3: the memory grants of the live lent leases together never pass reserveMemGb; under the reserve nothing is lent', () => {
  const limits = { cpus: 32, reserveCpu: 4, reserveMemGb: 8 }
  it('lendRoom: at most reserveMemGb less what the lent leases hold; MemAvailable under the reserve lends nothing', () => {
    const final = lease('final', 'full run', [24, 24, 24], [24, 24, 24])
    const room = (leases, availableGb) => caps.lendRoom({ leases, held: 0, limits, load: 0, memory: { available: availableGb * GIB } }, (one) => ({ cpu: 0, mem: (one.id === final.id ? 8.9 : one.mem.grant) * GIB }))
    expect(room([final], 20).mem).toBe(8) // 20 - 8 - 3.6 = 8.4, but at most the reserve
    const lent = lease('builder', 'b', [1, 4, 6], [1, 4, 6], { lent: true })
    expect(room([final, lent], 40).mem).toBe(2) // 8 - 6
    expect(room([final, lent, lease('builder', 'c', [1, 4, 2], [1, 4, 2], { lent: true })], 40).mem).toBe(0)
    expect(room([final], 7).mem).toBe(0) // MemAvailable under the reserve
  })
  it('M1: a borrower whose memory fit the booked room (lentMem false) does not count towards the limit', () => {
    const final = lease('final', 'full run', [24, 24, 24], [24, 24, 24])
    const room = (leases) => caps.lendRoom({ leases, held: 0, limits, load: 0, memory: { available: 60 * GIB } }, (one) => ({ cpu: 0, mem: (one.id === final.id ? 8.9 : one.mem.grant) * GIB }))
    const cpuOnly = lease('final', 'cpu borrower', [1, 8, 8], [6, 6, 6], { lent: true, lentMem: false })
    expect(room([final, cpuOnly]).mem).toBe(8) // 1.9.3 at dfa6d69: 8 - 6 = 2
    expect(room([final, { ...cpuOnly, lentMem: true }]).mem).toBe(2)
  })
  it('M1: CPU take-back still lowers a borrower that borrowed CPUs only', () => {
    const calls = []
    const system = { platform: 'linux', env: () => ({ PATH: '/usr/bin:/bin' }), readFile: () => { throw new Error('no') }, memoryUse: () => 0, exec: (...call) => (calls.push(call), { status: 0, text: '' }), err: () => {} }
    const cpuOnly = lease('final', 'cpu borrower', [1, 8, 8], [6, 6, 6], { lent: true, lentMem: false })
    const changes = caps.takeBack([cpuOnly], { short: { cpu: 3 }, counted: [{ cpu: 8, mem: 0 }] }, system)
    expect(changes.map((c) => c.lease.cpu.grant)).toEqual([5])
  })
  /** A fake systemctl and scopes: scope files from files[what] ({ high, use } in GB). */
  function capsFake(files = {}) {
    const f = { calls: [], err: '', dirs: new Map() }
    f.system = {
      platform: 'linux',
      env: () => ({ PATH: '/usr/bin:/bin', XDG_RUNTIME_DIR: '/run/user/1000' }),
      readFile: (path) => {
        const one = f.dirs.get(path.slice(0, path.lastIndexOf('/')))
        const value = { 'memory.high': one?.high, 'memory.current': one?.use, 'memory.max': 'max' }[path.slice(path.lastIndexOf('/') + 1)]
        if (one === undefined || value === undefined) throw Object.assign(new Error('no'), { code: 'ENOENT' })
        return Buffer.from(value === 'max' ? 'max\n' : `${Math.round(value * GIB)}\n`)
      },
      memoryUse: () => 0,
      exec: (program, args) => (f.calls.push([program, ...args]), { status: 0, text: '' }),
      err: (text) => (f.err += text),
    }
    f.lease = (cls, what, cpu, mem, extra) => {
      const one = lease(cls, what, cpu, mem, { memCap: true, ...extra })
      f.dirs.set(`/sys/fs/cgroup/${one.scope}`, files[what])
      return one
    }
    return f
  }
  const ON = { on: true, reason: 'user systemd scopes', root: ROOT }
  it('raise-back raises a lent lease\'s memory only within the limit (snapshot.lentCapGb; none given: not at all)', () => {
    const f = capsFake()
    const small = f.lease('builder', 'small', [1, 4, 4], [1, 4, 1], { lent: true })
    const other = f.lease('builder', 'other', [1, 4, 4], [6, 6, 6], { lent: true })
    const changes = caps.rebalance({ leases: [small, other], queue: [], head: null, free: { cpu: 0, mem: 20 }, caps: ON, lentCapGb: 8 }, f.system)
    expect(changes.map((c) => [c.lease.what, c.lease.mem.grant])).toEqual([['small', 2]]) // 8 - 6 - 1 = 1 GB more, not 3
    const g = capsFake()
    const again = g.lease('builder', 'small', [1, 4, 4], [1, 4, 1], { lent: true })
    expect(caps.rebalance({ leases: [again], queue: [], head: null, free: { cpu: 0, mem: 20 }, caps: ON }, g.system)).toEqual([])
    const booked = g.lease('builder', 'booked', [1, 4, 4], [1, 4, 1]) // a lease that did not borrow is raised as before
    expect(caps.rebalance({ leases: [booked], queue: [], head: null, free: { cpu: 0, mem: 20 }, caps: ON }, g.system).map((c) => c.lease.mem.grant)).toEqual([4])
  })
  it('the squeeze raises a lent lease\'s MemoryHigh only within the limit', () => {
    const f = capsFake({ small: { high: 1, use: 1 } })
    const small = f.lease('builder', 'small', [1, 4, 4], [1, 4, 1], { lent: true })
    const other = lease('builder', 'other', [1, 4, 4], [6, 6, 6], { lent: true })
    expect(caps.squeeze({ leases: [small, other], free: { cpu: 0, mem: 20 }, caps: ON, lentCapGb: 7 }, f.system)).toEqual([]) // 7 - 6 - 1 = 0
    const changes = caps.squeeze({ leases: [small, other], free: { cpu: 0, mem: 20 }, caps: ON, lentCapGb: 8 }, f.system)
    expect(f.calls).toEqual([['systemctl', '--user', 'set-property', '--runtime', `saen-${small.id}.scope`, 'MemoryHigh=2G']]) // not its max of 4
    expect(changes.map((c) => c.lease.mem.grant)).toEqual([2])
  })
})

describe('114.1 DW-2, DW-8: used() and activity() read the use samples, which carry the memory', () => {
  function sampling() {
    const s = { state: temp(), now: 1_700_000_000_000, usec: 0, memGb: 2, memRead: true }
    s.lease = { ...lease('final', 'f', [1, 8, 8], [8, 8, 8]), pid: 4242, since: s.now }
    s.system = {
      ...caps.SYSTEM,
      stateDir: () => s.state,
      wall: () => s.now,
      readFile: (path) => {
        if (path === `/sys/fs/cgroup/${s.lease.scope}/cpu.stat`) return Buffer.from(`usage_usec ${s.usec}\n`)
        if (path === `/sys/fs/cgroup/${s.lease.scope}/memory.current` && s.memRead) return Buffer.from(`${Math.round(s.memGb * GIB)}\n`)
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      },
    }
    s.tick = (ms, usedS, memGb) => ((s.now += ms), (s.usec += usedS * 1e6), (s.memGb = memGb), caps.sampleCpu(s.lease, s.system))
    return s
  }
  it('each sample carries `mem` (bytes); one that cannot be read has none', () => {
    const s = sampling()
    s.tick(0, 0, 2)
    s.memRead = false
    s.tick(5_000, 1, 3)
    const kept = JSON.parse(readFileSync(join(s.state, 'use', `${s.lease.id}.json`), 'utf8')).samples
    expect(kept.map((one) => one.mem)).toEqual([2 * GIB, undefined])
  })
  it('used: a lease younger than 60 s counts its whole grant; then the highest reading of the last 60 s', () => {
    const s = sampling()
    s.tick(0, 0, 2)
    s.tick(10_000, 10, 3)
    expect(caps.used(s.lease, s.system)).toEqual({ cpu: 1, mem: null }) // 10 s old
    writeSamples(s.state, s.lease.id, (s.now += 60_000), [{ ago: 70_000, cpuS: 0, mem: 9 }, { ago: 50_000, cpuS: 10, mem: 3 }, { ago: 20_000, cpuS: 20, mem: 5 }, { ago: 5_000, cpuS: 30, mem: 4 }])
    expect(caps.used(s.lease, s.system).mem).toBe(5 * GIB) // the 9 GB reading is older than 60 s
  })
  it('used: a lease older than 60 s with no memory samples (a 1.9.2 lease) is read live; unreadable counts its grant', () => {
    const s = sampling()
    s.now += 120_000
    writeSamples(s.state, s.lease.id, s.now, [{ ago: 15_000, cpuS: 0 }, { ago: 2_000, cpuS: 13 }])
    s.memGb = 6.5
    expect(caps.used(s.lease, s.system)).toEqual({ cpu: 1, mem: 6.5 * GIB })
    s.memRead = false
    expect(caps.used(s.lease, s.system).mem).toBeNull()
  })
  it('activity: the CPUs over the kept 60 s and the spread of the memory readings; null without two', () => {
    const s = sampling()
    expect(caps.activity(s.lease, s.system)).toEqual({ cpu: null, memDelta: null })
    writeSamples(s.state, s.lease.id, s.now, [{ ago: 90_000, cpuS: 0, mem: 1 }, { ago: 40_000, cpuS: 100, mem: 3 }, { ago: 20_000, cpuS: 120, mem: 2.5 }, { ago: 0, cpuS: 180 }])
    expect(caps.activity(s.lease, s.system)).toEqual({ cpu: 2, memDelta: 0.5 * GIB }) // 80 CPU-s in 40 s; 3 - 2.5
    writeSamples(s.state, s.lease.id, s.now, [{ ago: 10_000, cpuS: 0, mem: 1 }, { ago: 0, cpuS: 0 }])
    expect(caps.activity(s.lease, s.system)).toEqual({ cpu: 0, memDelta: null })
  })
})

// ── broker.mjs and broker-status.mjs ────────────────────────────────────────

/** broker.mjs's test system: 10 CPUs (reserve 2), 64 GB with availableGb available (reserve 8), live caps on through a
 * fake systemctl (every command kept in l.calls), lend on unless `lend` says off; each lease's memory from l.mem. */
function lab({ lend = 'on', capsOn = true, availableGb = 20, load = 0 } = {}) {
  const l = { state: temp(), here: temp('kit-lend-mem-here-'), out: '', err: '', calls: [], mem: new Map() }
  const settings = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 2, reserveMemGb: 8, caps: capsOn ? 'auto' : 'off', lend } }
  const controllers = ['/sys/fs/cgroup/cgroup.controllers', `/sys/fs/cgroup/${ROOT}/cgroup.controllers`]
  l.system = {
    ...broker.SYSTEM,
    cwd: () => REPO,
    stateDir: () => l.state,
    cpus: () => 10,
    loadavg: () => [load, load, load],
    memory: () => ({ total: 64 * GIB, available: availableGb * GIB }),
    memoryUse: (one) => l.mem.get(one.id) ?? 0,
    settings: () => ({ ok: true, errors: [], settings }),
    env: () => ({ PATH: '/usr/bin:/bin', XDG_RUNTIME_DIR: '/run/user/1000' }),
    readFile: (path) => {
      if (controllers.includes(path)) return Buffer.from('cpu memory pids\n')
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    },
    exec: (program, args) => {
      l.calls.push([program, ...args])
      if (program === 'systemctl' && args[1] === 'show') return { status: 0, text: `SystemState=running\nControlGroup=/${ROOT}\nVersion=255\n` }
      return program === 'systemctl' ? { status: 0, text: '' } : { why: 'missing' }
    },
    here: () => l.here,
    repo: () => ({}),
    out: (text) => (l.out += text),
    err: (text) => (l.err += text),
    onSignals: () => () => {},
    every: () => () => {}, // no sampler ticks
  }
  const me = broker.SYSTEM.identity(process.pid)
  mkdirSync(join(l.state, 'leases'), { recursive: true, mode: 0o700 })
  /** A running lease of this process: cpu and mem [min, max, grant], `useGb` its memory, `cpuUse` the CPUs it used. */
  l.lease = (cls, what, cpu, mem, { useGb = 0, cpuUse = null, ageS = 120, extra = {} } = {}) => {
    const now = Date.now()
    const one = { id: randomUUID(), pid: process.pid, bootId: me.bootId, start: me.start, class: cls, what, cpu: { min: cpu[0], max: cpu[1], grant: cpu[2] }, mem: { min: mem[0], max: mem[1], grant: mem[2] }, since: now - ageS * 1000, ...extra }
    one.scope = `${ROOT}/app.slice/saen-${one.id}.scope`
    one.memCap = true
    writeFileSync(join(l.state, 'leases', `${one.id}.json`), JSON.stringify(one), { mode: 0o600 })
    l.mem.set(one.id, useGb * GIB)
    if (cpuUse !== null) writeSamples(l.state, one.id, now, [{ ago: 15_000, cpuS: 0, mem: useGb }, { ago: 1_000, cpuS: cpuUse * 14, mem: useGb }])
    return one
  }
  /** A waiting run of this process (a run of `broker.mjs run`: scoped). */
  l.wait = (cls, what, cpu, mem) => {
    const one = { id: randomUUID(), pid: process.pid, bootId: me.bootId, start: me.start, class: cls, what, cpu: { min: cpu[0], max: cpu[1] }, mem: { min: mem[0], max: mem[1] }, arrival: Date.now(), scoped: true, memCap: true }
    writeFileSync(join(l.state, 'leases', `${one.id}.wait`), JSON.stringify(one), { mode: 0o600 })
    return one
  }
  l.read = (id) => JSON.parse(readFileSync(join(l.state, 'leases', `${id}.json`), 'utf8'))
  l.files = () => readdirSync(join(l.state, 'leases')).filter((n) => n.endsWith('.json'))
  /** acquire, given up after `ms` (a run that would wait for ever fails the test instead). */
  l.acquire = async (spec, ms = 5_000) => {
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), ms)
    try { return await broker.acquire({ scoped: true, memCap: true, ...spec, abort: abort.signal }, l.system) } finally { clearTimeout(timer) }
  }
  return l
}
const setProperties = (l) => l.calls.filter((call) => call[0] === 'systemctl' && call[2] === 'set-property')

describe('114.1 DW-4, DW-5, DW-6: a run borrows memory a fixed booking leaves unused; its CPUs judged by the booked room', () => {
  // 10 CPUs, reserve 2 CPUs and 8 GB, 20 GB available, load 7 (by the booking, with the load: 3 CPUs free; idle by load: 1)
  const final = (l) => l.lease('final', 'full run', [2, 4, 4], [24, 24, 24], { useGb: 8.9, cpuUse: 3.2 })
  it('the booked CPUs fit, memory is lent: the builder starts with the booked CPUs and its maximum memory; the lender is not changed', async () => {
    const l = lab({ load: 7 })
    const lender = final(l)
    const before = l.read(lender.id)
    const got = await l.acquire({ class: 'builder', what: 'unit', cpu: { min: 1, max: 4 }, mem: { min: 1, max: 4 } })
    expect(got).toMatchObject({ lent: true, cpu: { grant: 3 }, mem: { grant: 4 } }) // 3: the booked figure, not the lent 1
    expect(l.read(lender.id)).toEqual(before) // its grant, MemoryHigh and MemoryMax are not changed
    expect(setProperties(l)).toEqual([])
    expect(l.calls.some((call) => call.includes('stop') || call.includes('kill'))).toBe(false)
    await broker.release(got.id, l.system)
  })
  it('with another run waiting behind it, the borrower is granted its minimum CPUs and memory', async () => {
    const l = lab({ load: 7 })
    final(l)
    l.wait('nightly', 'later', [1, 4], [1, 4])
    const got = await l.acquire({ class: 'builder', what: 'unit', cpu: { min: 1, max: 4 }, mem: { min: 1, max: 4 } })
    expect(got).toMatchObject({ lent: true, cpu: { grant: 1 }, mem: { grant: 1 } })
    await broker.release(got.id, l.system)
  })
  it('a lent run is granted no more memory than the lent leases\' limit leaves', async () => {
    const l = lab() // 20 GB available: no booked memory is free
    final(l)
    l.lease('builder', 'lent before', [1, 1, 1], [5, 5, 5], { useGb: 4.9, cpuUse: 1, extra: { lent: true } })
    const got = await l.acquire({ class: 'builder', what: 'unit', cpu: { min: 1, max: 1 }, mem: { min: 1, max: 6 } })
    expect(got).toMatchObject({ lent: true, lentMem: true, mem: { grant: 3 } }) // 8 - 5
  })
  it('M1: a large run whose memory fits the booked room borrows idle CPUs even with the lent memory used up', async () => {
    const l = lab({ availableGb: 60 }) // 52 GB booked free less the unused grants: memory is not short
    l.lease('final', 'cpu heavy', [1, 6, 6], [2, 2, 2], { useGb: 1.9, cpuUse: 1 }) // booked 6 CPUs, uses 1
    l.lease('builder', 'lent before', [1, 1, 1], [8, 8, 8], { useGb: 7.9, cpuUse: 1, extra: { lent: true, lentMem: true } }) // the lent memory cap is full
    const got = await l.acquire({ class: 'final', what: 'large', cpu: { min: 3, max: 3 }, mem: { min: 12, max: 12 } }, 2_000)
    expect(got).toMatchObject({ lent: true, lentMem: false, cpu: { grant: 3 }, mem: { grant: 12 } }) // 1.9.3 at dfa6d69 waited
    await broker.release(got.id, l.system)
  })
  it('release: the shift gives nothing back for a head that fits only the lent room; with broker.lend off it gives as before', async () => {
    const shifted = async (lend) => {
      const l = lab({ lend, availableGb: 30 })
      l.lease('final', 'full run', [2, 4, 4], [24, 24, 24], { useGb: 8.9, cpuUse: 0.8 })
      const night = l.lease('nightly', 'night', [1, 4, 4], [1, 6, 6], { useGb: 1, cpuUse: 0.4 })
      const done = l.lease('builder', 'done', [1, 1, 1], [1, 1, 1])
      l.wait('builder', 'head', [1, 1], [2, 2]) // fits no booked CPU and 1.9 of its 2 GB
      expect(await broker.release(done.id, l.system)).toBe(true)
      return { calls: setProperties(l), night }
    }
    const on = await shifted('on')
    expect(on.calls).toEqual([])
    const off = await shifted('off')
    expect(off.calls.map((call) => call[4])).toEqual([`saen-${off.night.id}.scope`]) // 1.9.2's give-back
  })
})

describe('114.1 DW-9: status shows the lent memory beside the booked free figure; a waiting run\'s reason uses the figure it is judged by', () => {
  const look = async (options) => {
    const l = lab(options)
    l.lease('final', 'full run', [2, 4, 4], [24, 24, 24], { useGb: 8.9, cpuUse: 3.2 })
    l.wait('builder', 'unit', [1, 4], [10, 10])
    expect(await broker.main(['status'], l.system)).toBe(0)
    return l.out.split('\n')
  }
  it('lend on: `booked, <l> GB lent` and the reason by the lent memory', async () => {
    const lines = await look({})
    expect(lines.find((line) => line.startsWith('free:'))).toMatch(/^free: 4 CPUs and 0 GB booked, 8 GB lent \(of 10 CPUs/)
    expect(lines.find((line) => line.includes("'unit'"))).toMatch(/: 0 CPUs \/ 2 GB short$/) // 10 - 8 lent, not 10 - 0
  })
  it('broker.lend off, and caps off: the free line and the reason as 1.9.2', async () => {
    for (const options of [{ lend: 'off' }, { capsOn: false }]) {
      const lines = await look(options)
      expect(lines.find((line) => line.startsWith('free:'))).toMatch(/^free: 4 CPUs and 0 GB \(of 10 CPUs/)
      expect(lines.find((line) => line.includes("'unit'"))).toMatch(/: 0 CPUs \/ 10 GB short$/)
    }
  })
  it('judgedRoom: per part, the booked figure when it fits, else the lent one; a run not in a scope, or no lent room: booked', () => {
    const one = { scoped: true, cpu: { min: 2 }, mem: { min: 3 } }
    expect(status.judgedRoom(one, { cpu: 4, mem: 1 }, { cpu: 1, mem: 6 })).toEqual({ cpu: 4, mem: 6 })
    expect(status.judgedRoom(one, { cpu: 1, mem: 5 }, { cpu: 3, mem: 4 })).toEqual({ cpu: 3, mem: 5 }) // memory fits booked: booked alone (M1)
    expect(status.judgedRoom(one, { cpu: 1, mem: 5 }, { cpu: 3, mem: 0 })).toEqual({ cpu: 3, mem: 5 }) // a full lent cap does not stop it
    expect(status.judgedRoom(one, { cpu: 4, mem: 5 }, { cpu: 0, mem: 0 })).toEqual({ cpu: 4, mem: 5 })
    expect(status.judgedRoom({ ...one, scoped: undefined }, { cpu: 4, mem: 1 }, { cpu: 1, mem: 6 })).toEqual({ cpu: 4, mem: 1 })
    expect(status.judgedRoom(one, { cpu: 4, mem: 1 }, null)).toEqual({ cpu: 4, mem: 1 })
  })
})
