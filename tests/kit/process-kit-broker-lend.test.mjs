/**
 * process-kit-broker-lend.test.mjs — story 112.43: the broker lends booked but unused room (`broker.lend`), and takes
 * lent CPUs back when a lender's use rises. `kit/core/.saen/broker-caps.mjs` (lendRoom, takeBack, the use samples),
 * `kit/core/.saen/broker.mjs` (the lent start, the sampler), `broker-status.mjs`, `broker-log.mjs` and `opt-in.mjs`.
 *
 * The free count and the take-back run with fake systems. Three tests (DW-5) start real processes in user scopes through
 * broker.mjs on this machine, with a test system of 4 CPUs and no load; they skip, saying why, where user systemd is
 * missing. Each scope they start is one of their own leases' (its id read from their own state folder), stopped at the
 * end; nothing else is signalled. Every state folder is a new folder under the temporary folder, never ~/.saen-kit.
 *
 * KIT_BROKER_SCRIPT can name another copy of broker.mjs, with its broker-caps.mjs beside it (the fail-before run).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const BROKER_SCRIPT = process.env.KIT_BROKER_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker.mjs')
const KIT = dirname(BROKER_SCRIPT)
const GIB = 1024 ** 3
const LONG = 120_000
const ROOT = 'user.slice/user-1000.slice/user@1000.service'

const scratch = []
const units = [] // the scopes of this file's own leases
afterAll(() => {
  for (const unit of units) spawnSync('systemctl', ['--user', 'stop', unit], { stdio: 'ignore', timeout: 10_000 })
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function newState(prefix = 'kit-broker-lend-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let caps
let broker
let status
let optIn
beforeAll(async () => {
  broker = await import(pathToFileURL(BROKER_SCRIPT).href)
  caps = await import(pathToFileURL(join(KIT, 'broker-caps.mjs')).href)
  status = await import(pathToFileURL(join(KIT, 'broker-status.mjs')).href)
  optIn = await import(pathToFileURL(join(KIT, 'opt-in.mjs')).href)
})

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, what, limit = 30_000) {
  const end = Date.now() + limit
  for (;;) {
    if (await test()) return
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await sleep(50)
  }
}

let since = 1_000
/** A lease. cpu and mem: [min, max, grant]. */
function lease(cls, what, cpu, mem, extra = {}) {
  const id = randomUUID()
  return {
    id, pid: 4242, bootId: 'b', start: 's', class: cls, what, cpu: { min: cpu[0], max: cpu[1], grant: cpu[2] }, mem: { min: mem[0], max: mem[1], grant: mem[2] },
    since: since++, scope: `${ROOT}/app.slice/saen-${id}.scope`, ...extra,
  }
}
/** use: lease id -> { cpu (CPUs), mem (GB) }; a lease not in it is unmeasured. */
const usedFrom = (use) => (one) => (use[one.id] ? { cpu: use[one.id].cpu, mem: use[one.id].mem * GIB } : { cpu: null, mem: null })

// ── DW-1 and DW-5: the free count ───────────────────────────────────────────

describe('DW-1, DW-5: the free count counts each lease at what it uses (lendRoom)', () => {
  const LIMITS = { cpus: 32, reserveCpu: 4, reserveMemGb: 8 }
  it("the product's case: 32 CPUs, load 8.3; a final booked 24 CPUs and 20 GB, uses 8; 0 CPUs free by booking; a 1-CPU builder fits", () => {
    // the final's minimum is classRange's for 32 CPUs (12 with commands.unitAll); 4 CPUs are held by workers.mjs, so by
    // booking 32 - 4 (reserve) - 24 (the final) - 4 (holds) = 0 CPUs are free, and 28 - 8 - 20 = 0 GB
    const final = lease('final', 'full run', [12, 21, 24], [2, 20, 20])
    const room = caps.lendRoom({ leases: [final], held: 4, limits: LIMITS, load: 8.3, memory: { available: 28 * GIB } }, usedFrom({ [final.id]: { cpu: 8, mem: 6 } }))
    // CPUs: the final counts max(12, 1.25 x 8 = 10) = 12, so 32 - 4 - 4 - 12 = 12; idle by load 32 - 8.3 - 4 = 19.7
    // memory (story 114.1): it holds back min(20 - 6, max(1, 15% of 20)) = 3 GB, so 28 - 8 - 3 = 17, but the lent leases'
    // memory stays within the reserve: 8 (1.9.2: max(2, 1.25 x 6) - 6 = 1.5 GB held, 18.5)
    expect(room).toMatchObject({ cpu: 12, mem: 8, short: { cpu: 0 } })
    const builder = { cpu: { min: 1 }, mem: { min: 1 } }
    expect(builder.cpu.min <= room.cpu && builder.mem.min <= room.mem).toBe(true)
    // eight builders of 1 to 2 CPUs: room for 6 at 2 CPUs, 12 at 1
    expect(Math.floor(room.cpu / 2)).toBe(6)
  })
  it('an unmeasured lease counts its booking: nothing is lent', () => {
    const final = lease('final', 'full run', [12, 21, 24], [2, 20, 20])
    expect(caps.lendRoom({ leases: [final], held: 4, limits: LIMITS, load: 8.3, memory: { available: 28 * GIB } }, usedFrom({}))).toMatchObject({ cpu: 0, mem: 0 })
  })
  it('never below the minimum, never above the grant; 1.25 x the use in between', () => {
    const at = (cpu) => caps.lendRoom({ leases: [lease('builder', 'b', [2, 8, 8], [1, 1, 1])], limits: { cpus: 16, reserveCpu: 4, reserveMemGb: 0 }, load: 0, memory: { available: 64 * GIB } }, () => ({ cpu, mem: 0 })).counted[0].cpu
    expect([at(0), at(1), at(4), at(6.4), at(12)]).toEqual([2, 2, 5, 8, 8])
  })
  it('memory (story 114.1): it holds back max(0, min(grant - used, the larger of 1 GB and 15% of the grant)); unread holds its grant', () => {
    const one = lease('builder', 'b', [1, 1, 1], [2, 8, 8])
    const held = (gb) => caps.lendRoom({ leases: [one], limits: { cpus: 8, reserveCpu: 1, reserveMemGb: 4 }, load: 0, memory: { available: 20 * GIB } }, () => ({ cpu: 0, mem: gb === null ? null : gb * GIB })).counted[0].mem
    expect(held(0)).toBeCloseTo(1.2, 5) // 15% of 8, not its minimum of 2 (1.9.2)
    expect(held(4)).toBeCloseTo(1.2, 5) // 1.9.2: 5 - 4 = 1
    expect(held(7.5)).toBeCloseTo(0.5, 5)
    expect(held(null)).toBe(8)
  })
  it('capped by the machine: never more CPUs than idle by load, never more memory than MemAvailable, less the reserve', () => {
    const one = lease('final', 'f', [1, 8, 8], [1, 8, 8])
    const room = (load, available) => caps.lendRoom({ leases: [one], limits: { cpus: 16, reserveCpu: 4, reserveMemGb: 8 }, load, memory: available === null ? null : { available: available * GIB } }, () => ({ cpu: 0, mem: 0 }))
    expect(room(0, 64)).toMatchObject({ cpu: 11, mem: 8 }) // 16 - 4 - 1; 64 - 8 - 1.2, at most the reserve (114.1; 1.9.2: 55)
    expect(room(9.5, 64).cpu).toBe(2) // 16 - 9.5 - 4 = 2.5
    expect(room(20, 64).cpu).toBe(0)
    expect(room(NaN, 64).cpu).toBe(0) // a load that cannot be read lends nothing
    expect(room(0, 8.5).mem).toBe(0) // 8.5 - 8 - 1 below 0
    expect(room(0, null).mem).toBe(0)
  })
  it('short: how far the counted CPUs pass the room', () => {
    const lender = lease('final', 'f', [1, 3, 3], [1, 1, 1])
    const borrower = lease('builder', 'b', [1, 2, 2], [1, 1, 1], { lent: true })
    const look = { leases: [lender, borrower], limits: { cpus: 4, reserveCpu: 1, reserveMemGb: 0 }, load: 0, memory: { available: 8 * GIB } }
    expect(caps.lendRoom(look, usedFrom({ [lender.id]: { cpu: 0, mem: 0 } })).short.cpu).toBe(0) // 1 + 2 = 3
    expect(caps.lendRoom(look, usedFrom({ [lender.id]: { cpu: 2, mem: 0 }, [borrower.id]: { cpu: 0, mem: 0 } })).short.cpu).toBeCloseTo(0.5) // 2.5 + 1
  })
})

// ── DW-3: taking it back ────────────────────────────────────────────────────

/** A fake systemctl: f.calls holds each command; `gone` scopes answer 1. */
function fakeSystemctl(gone = []) {
  const f = { calls: [], err: '' }
  f.system = {
    platform: 'linux',
    env: () => ({ PATH: '/usr/bin:/bin', XDG_RUNTIME_DIR: '/run/user/1000' }),
    memoryUse: () => 0,
    exec: (program, args) => (f.calls.push([program, ...args]), program === 'systemctl' ? { status: gone.includes(args[3]) ? 1 : 0, text: '' } : { why: 'missing' }),
    err: (text) => (f.err += text),
  }
  return f
}
describe('DW-3: takeBack lowers the borrowers, newest first, towards their minimum; never a lender, never memory, never a stop', () => {
  const limits = { cpus: 10, reserveCpu: 2, reserveMemGb: 0 }
  it('the newest borrower first, then the next, each never below its minimum; CPUQuota only', () => {
    const f = fakeSystemctl()
    const lender = lease('final', 'gate', [2, 6, 6], [1, 1, 1])
    const old = lease('builder', 'old', [1, 4, 4], [1, 1, 1], { lent: true })
    const young = lease('nightly', 'young', [1, 3, 3], [1, 1, 1], { lent: true })
    const leases = [lender, old, young]
    // the lender now uses 4.8 (counts 6), the borrowers use all they have: 6 + 4 + 3 = 13, room 8: 5 short
    const room = caps.lendRoom({ leases, limits, load: 0, memory: { available: 32 * GIB } }, usedFrom({ [lender.id]: { cpu: 4.8, mem: 0 }, [old.id]: { cpu: 4, mem: 0 }, [young.id]: { cpu: 3, mem: 0 } }))
    expect(room.short.cpu).toBeCloseTo(5)
    const changes = caps.takeBack(leases, room, f.system)
    expect(changes.map((c) => [c.lease.what, c.lease.cpu.grant, c.cpu, c.mem, c.back])).toEqual([['young', 1, -2, 0, true], ['old', 1, -3, 0, true]])
    expect(f.calls).toEqual([
      ['systemctl', '--user', 'set-property', '--runtime', `saen-${young.id}.scope`, 'CPUQuota=100%'],
      ['systemctl', '--user', 'set-property', '--runtime', `saen-${old.id}.scope`, 'CPUQuota=100%'],
    ])
    expect(changes.every((c) => c.lease.id !== lender.id && c.lease.mem.grant === 1)).toBe(true)
  })
  it('takes only what is short; nothing when the room fits; a memory cap is never lowered below use', () => {
    const f = fakeSystemctl()
    const lender = lease('final', 'gate', [2, 6, 6], [1, 1, 1])
    const borrower = lease('builder', 'b', [1, 4, 4], [1, 4, 4], { lent: true, memCap: true })
    const leases = [lender, borrower]
    const use = (cpu) => usedFrom({ [lender.id]: { cpu, mem: 0 }, [borrower.id]: { cpu: 4, mem: 3 } })
    expect(caps.takeBack(leases, caps.lendRoom({ leases, limits, load: 0, memory: { available: 32 * GIB } }, use(1.6)), f.system)).toEqual([]) // 2 + 4 = 6
    const changes = caps.takeBack(leases, caps.lendRoom({ leases, limits, load: 0, memory: { available: 32 * GIB } }, use(4.8)), f.system) // 6 + 4: 2 short
    expect(changes.map((c) => [c.lease.cpu.grant, c.cpu])).toEqual([[2, -2]])
    expect(f.calls).toEqual([['systemctl', '--user', 'set-property', '--runtime', `saen-${borrower.id}.scope`, 'CPUQuota=200%', 'MemoryHigh=4G', 'MemoryMax=5G']])
  })
  it('a lease that did not borrow is never lowered; a borrower whose scope ended is passed over', () => {
    const lender = lease('final', 'gate', [2, 8, 8], [1, 1, 1])
    const other = lease('builder', 'booked', [1, 4, 4], [1, 1, 1])
    const ended = lease('builder', 'ended', [1, 2, 2], [1, 1, 1], { lent: true })
    const f = fakeSystemctl([`saen-${ended.id}.scope`])
    const leases = [lender, other, ended]
    const room = caps.lendRoom({ leases, limits, load: 0, memory: { available: 32 * GIB } }, usedFrom({ [lender.id]: { cpu: 8, mem: 0 }, [other.id]: { cpu: 4, mem: 0 }, [ended.id]: { cpu: 2, mem: 0 } }))
    expect(room.short.cpu).toBe(6)
    expect(caps.takeBack(leases, room, f.system)).toEqual([])
    expect(f.calls.map((c) => c[4])).toEqual([`saen-${ended.id}.scope`])
  })
  it('settle says it on stderr; broker-log logs a take-back event', async () => {
    const f = fakeSystemctl()
    const borrower = lease('builder', 'b', [1, 4, 1], [1, 1, 1], { lent: true })
    caps.settle([{ lease: borrower, cpu: -3, mem: 0, for: null, back: true }], { ...f.system, exec: () => ({ why: 'missing' }) })
    expect(f.err).toContain("broker: took back 3 CPUs from builder 'b' (lent room short)\n")
    const log = await import(pathToFileURL(join(KIT, 'broker-log.mjs')).href)
    const state = newState()
    const system = { ...log.SYSTEM, stateDir: () => state, err: () => {} }
    log.givebacks([{ lease: borrower, cpu: -3, mem: 0, for: null, back: true }], system)
    expect(log.history({ type: 'take-back' }, system)).toMatchObject([{ lease: borrower.id, class: 'builder', what: 'b', reason: '3 CPUs: lent room short', cpu: 1 }])
  })
})

// ── the use samples ─────────────────────────────────────────────────────────

describe('DW-1: the use samples (sampleCpu, cpuUsed): two samples 10 s or more apart, else unmeasured', () => {
  function sampling() {
    const s = { state: newState(), now: 1_700_000_000_000, usec: 0 }
    const one = lease('final', 'f', [1, 8, 8], [1, 1, 1])
    s.lease = one
    s.system = {
      ...caps.SYSTEM,
      stateDir: () => s.state,
      wall: () => s.now,
      readFile: (path) => {
        if (path === `/sys/fs/cgroup/${one.scope}/cpu.stat`) return Buffer.from(`usage_usec ${s.usec}\nuser_usec 0\nsystem_usec 0\n`)
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      },
    }
    s.tick = (ms, usedS) => ((s.now += ms), (s.usec += usedS * 1e6), caps.sampleCpu(one, s.system))
    return s
  }
  it('one sample, or two less than 10 s apart: null; 10 s apart: the CPUs used', () => {
    const s = sampling()
    expect(s.tick(0, 0)).toBe(0)
    expect(caps.cpuUsed(s.lease, s.system)).toBeNull()
    s.tick(5_000, 10)
    expect(caps.cpuUsed(s.lease, s.system)).toBeNull()
    s.tick(5_000, 20)
    expect(caps.cpuUsed(s.lease, s.system)).toBe(3) // 30 CPU-s in 10 s
    s.tick(5_000, 5)
    expect(caps.cpuUsed(s.lease, s.system)).toBe(2.5) // from the latest sample 10 s or more before the newest: 25 in 10 s
  })
  it('a newest sample older than 30 s, or a count that went down: null; the file is 0600 in a 0700 folder; dropUse removes it', () => {
    const s = sampling()
    s.tick(0, 0)
    s.tick(10_000, 10)
    expect(caps.cpuUsed(s.lease, s.system)).toBe(1)
    s.now += 31_000
    expect(caps.cpuUsed(s.lease, s.system)).toBeNull()
    const file = join(s.state, 'use', `${s.lease.id}.json`)
    expect(spawnSync('stat', ['-c', '%a', file, dirname(file)], { encoding: 'utf8' }).stdout.split('\n').slice(0, 2)).toEqual(['600', '700'])
    s.usec = 0
    s.tick(1_000, 0)
    s.tick(10_000, 0)
    writeFileSync(file, JSON.stringify({ samples: [{ at: s.now - 10_000, cpuS: 9 }, { at: s.now, cpuS: 2 }] }), { mode: 0o600 })
    expect(caps.cpuUsed(s.lease, s.system)).toBeNull()
    caps.dropUse(s.lease.id, s.system)
    expect(existsSync(file)).toBe(false)
  })
  it('a scope that cannot be read keeps nothing; not Linux: nothing', () => {
    const s = sampling()
    const other = { ...s.lease, id: randomUUID(), scope: `${ROOT}/app.slice/saen-gone.scope` }
    expect(caps.sampleCpu(other, s.system)).toBeNull()
    expect(existsSync(join(s.state, 'use', `${other.id}.json`))).toBe(false)
    expect(caps.sampleCpu(s.lease, { ...s.system, platform: 'darwin' })).toBeNull()
  })
})

// ── DW-2, DW-4: status and the setting ──────────────────────────────────────

describe('DW-2, DW-4: status says lend on or off once, and marks a borrower `lent`; broker.lend is on or off', () => {
  const system = { wall: () => 1_700_000_000_000, loadavg: () => [0, 0, 0], uid: process.getuid(), stateDir: () => newState() }
  const look = (lend, leases = []) => ({ leases, queue: [], free: { cpu: 0, mem: 0 }, caps: { on: true, reason: 'user systemd scopes' }, lend, limits: { cpus: 4, totalGb: 8, reserveCpu: 1, reserveMemGb: 1 } })
  it('one lend line after caps', () => {
    const borrower = lease('builder', 'b', [1, 2, 2], [1, 1, 1], { lent: true })
    const on = status.statusLines(look({ on: true, room: { cpu: 2, mem: 3.5 } }, [borrower]), {}, system)
    expect(on.slice(0, 2)).toEqual(['caps: on (user systemd scopes)', 'lend: on (counted by use: 2 CPUs and 3.5 GB free)'])
    expect(on.find((line) => line.includes(borrower.id))).toMatch(/  lent$/)
    const off = status.statusLines(look({ on: false, reason: 'broker.lend is off' }), {}, system)
    expect(off.filter((line) => line.startsWith('lend:'))).toEqual(['lend: off (broker.lend is off)'])
  })
  it('opt-in reads broker.lend on and off, leaves it out when not set, and calls any other value an error', () => {
    const read = (broker) => {
      const dir = newState('kit-broker-lend-repo-')
      spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir })
      mkdirSync(join(dir, '.saen'))
      writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ schemaVersion: 1, layers: ['core'], broker }))
      return optIn.readWorkTreeSettings(dir)
    }
    expect(read({ lend: 'off' }).settings.broker.lend).toBe('off')
    expect(read({ lend: 'on' }).settings.broker.lend).toBe('on')
    expect(read({}).settings.broker.lend).toBeUndefined()
    const bad = read({ lend: true })
    expect(bad.ok).toBe(false)
    expect(bad.errors.join('\n')).toContain('broker.lend')
  })
})

// ── DW-5: real processes in user scopes (this machine) ──────────────────────

const real = (() => {
  const ran = spawnSync('systemctl', ['--user', 'show', '-p', 'SystemState'], { encoding: 'utf8', timeout: 10_000 })
  if (ran.error) return `systemctl cannot be run (${ran.error.code})`
  if (!/^SystemState=(running|degraded)$/m.test(ran.stdout ?? '')) return 'user systemd is not running here'
  return null
})()
const show = (unit) => {
  const ran = spawnSync('systemctl', ['--user', 'show', '-p', 'CPUQuotaPerSecUSec', '-p', 'ActiveState', unit], { encoding: 'utf8', timeout: 10_000 })
  return Object.fromEntries(ran.stdout.trim().split('\n').map((line) => line.split('=')))
}
const leaseFiles = (state) => (existsSync(join(state, 'leases')) ? readdirSync(join(state, 'leases')).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(readFileSync(join(state, 'leases', n), 'utf8'))) : [])
const waits = (state) => (existsSync(join(state, 'leases')) ? readdirSync(join(state, 'leases')).filter((n) => n.endsWith('.wait')) : [])

/** A test system on this machine: 4 CPUs (reserve 1, room 3), no load, 32 GB available, no optional modules. */
function machine(lend) {
  const l = { state: newState(), out: '', err: '', here: newState('kit-broker-lend-here-') }
  const settings = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 1, reserveMemGb: 1, caps: 'auto', ...(lend ? { lend } : {}) } }
  l.system = {
    ...broker.SYSTEM,
    cwd: () => REPO,
    stateDir: () => l.state,
    cpus: () => 4,
    loadavg: () => [0, 0, 0],
    busyCores: () => null, // the machine as given: not this machine's busy cores
    memory: () => ({ total: 64 * GIB, available: 32 * GIB }),
    settings: () => ({ ok: true, errors: [], settings }),
    env: () => ({ ...process.env, SAEN_LEASE: undefined, SAEN_BROKER: undefined }),
    here: () => l.here,
    repo: () => ({}),
    out: (text) => (l.out += text),
    err: (text) => (l.err += text),
    onSignals: () => () => {},
  }
  l.run = (args) => broker.main(['run', ...args], l.system)
  /** The lease named `what`, its scope noted for the clean-up at the end. */
  l.lease = (what) => {
    const found = leaseFiles(l.state).find((one) => one.what === what)
    if (found && !units.includes(`saen-${found.id}.scope`)) units.push(`saen-${found.id}.scope`)
    return found
  }
  l.stop = (what) => spawnSync('systemctl', ['--user', 'stop', `saen-${l.lease(what).id}.scope`], { stdio: 'ignore', timeout: 10_000 })
  /** Waits until the lease has two use samples 10 s apart (or 20 s: a broker that takes none). */
  l.measured = async (what) => {
    const file = () => join(l.state, 'use', `${l.lease(what).id}.json`)
    const spans = () => { try { const s = JSON.parse(readFileSync(file(), 'utf8')).samples; return s.at(-1).at - s[0].at >= 10_000 } catch { return false } }
    await until(spans, 'two samples', 20_000).catch(() => {})
  }
  return l
}
const skipped = (context, name) => (process.stdout.write(`${name} skipped: ${real}\n`), context.skip())
const LENDER = ['--class', 'final', '--cpu', '1-3', '--mem', '1G', '--what', 'lender', '--']
const BORROWER = ['--class', 'builder', '--cpu', '1-2', '--mem', '1G', '--what', 'borrower', '--', 'sleep', '60']

describe('DW-5: real runs in user scopes (this machine)', () => {
  it('a final lease booking all CPUs and using few lets a 1-CPU builder start at once, marked lent', async (context) => {
    if (real !== null) return skipped(context, 'DW-5 lend')
    const l = machine()
    const lender = l.run([...LENDER, 'sleep', '60'])
    await until(() => l.lease('lender'), 'the lender')
    expect(l.lease('lender').cpu.grant).toBe(3) // all the room: by booking, nothing is free
    await until(() => show(`saen-${l.lease('lender').id}.scope`).ActiveState === 'active', 'the lender scope')
    await l.measured('lender')
    const asked = Date.now()
    const borrower = l.run(BORROWER)
    await until(() => l.lease('borrower'), 'the borrower to start on lent room', 5_000)
    expect(Date.now() - asked).toBeLessThan(5_000)
    expect(l.lease('borrower')).toMatchObject({ lent: true, cpu: { grant: 2 } })
    expect(l.lease('lender').cpu.grant).toBe(3) // a lender's own limits never change
    expect(await broker.main(['status'], l.system)).toBe(0)
    expect(l.out).toMatch(/^lend: on \(counted by use: \d+ CPUs and [\d.]+ GB free\)$/m)
    expect(l.out).toMatch(new RegExp(`${l.lease('borrower').id}  builder  'borrower'.*  lent$`, 'm'))
    l.stop('borrower')
    l.stop('lender')
    expect(await borrower).not.toBe(0)
    expect(await lender).not.toBe(0)
  }, LONG)

  it("the lender's use rising lowers the borrower within 30 s; the borrower keeps running", async (context) => {
    if (real !== null) return skipped(context, 'DW-5 take-back')
    const l = machine()
    const [go, end] = [join(l.state, 'go'), Date.now() + 75_000]
    // waits for the file `go`, then keeps two CPUs busy until `end` (never longer)
    const busy = `const { Worker } = require('node:worker_threads'); const fs = require('node:fs'); const [go, end] = [process.argv[1], Number(process.argv[2])];
      const spin = 'const end = ' + end + '; while (Date.now() < end) {}';
      const wait = setInterval(() => { if (Date.now() > end) process.exit(0); if (fs.existsSync(go)) { clearInterval(wait); new Worker(spin, { eval: true }); new Worker(spin, { eval: true }) } }, 200)`
    const lender = l.run([...LENDER, process.execPath, '-e', busy, go, String(end)])
    await until(() => l.lease('lender'), 'the lender')
    await l.measured('lender')
    const borrower = l.run(BORROWER)
    await until(() => l.lease('borrower'), 'the borrower', 5_000)
    const unit = `saen-${l.lease('borrower').id}.scope`
    await until(() => show(unit).ActiveState === 'active', 'the borrower scope')
    expect(show(unit).CPUQuotaPerSecUSec).toBe('2s')
    writeFileSync(go, '')
    const rose = Date.now()
    await until(() => show(unit).CPUQuotaPerSecUSec === '1s', 'the take-back', 30_000)
    expect(Date.now() - rose).toBeLessThan(30_000)
    expect(l.lease('borrower').cpu.grant).toBe(1)
    expect(l.lease('lender').cpu.grant).toBe(3)
    expect(show(unit).ActiveState).toBe('active') // lowered, never stopped
    await until(() => l.err.includes("broker: took back 1 CPUs from builder 'borrower' (lent room short)\n"), 'the line', 10_000)
    l.stop('lender')
    l.stop('borrower')
    expect(await lender).not.toBe(0)
    expect(await borrower).not.toBe(0)
  }, LONG)

  it('broker.lend off keeps the 1.9.0 queue: the builder waits until the lender ends; status says off once', async (context) => {
    if (real !== null) return skipped(context, 'DW-5 off')
    const l = machine('off')
    const lender = l.run([...LENDER, 'sleep', '60'])
    await until(() => l.lease('lender'), 'the lender')
    await sleep(11_000) // as long as the lent run waits for its samples
    expect(existsSync(join(l.state, 'use'))).toBe(false) // nothing measured
    const borrower = l.run(BORROWER)
    await until(() => waits(l.state).length === 1, 'the waiting builder', 5_000)
    await sleep(3_000)
    expect(l.lease('borrower')).toBeUndefined()
    expect(await broker.main(['status'], l.system)).toBe(0)
    expect(l.out.split('\n').filter((line) => line.startsWith('lend:'))).toEqual(['lend: off (broker.lend is off)'])
    l.stop('lender')
    await until(() => l.lease('borrower'), 'the builder after the lender ended')
    expect(l.lease('borrower').lent).toBeUndefined()
    l.stop('borrower')
    expect(await lender).not.toBe(0)
    expect(await borrower).not.toBe(0)
  }, LONG)
})
