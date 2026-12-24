/**
 * process-kit-broker-caps.test.mjs — story 104.3: live caps and give-back, `kit/core/.saen/broker-caps.mjs`, and the
 * calls into it from `kit/core/.saen/broker.mjs`.
 *
 * Most tests pass a fake system that records every command (systemctl, docker) instead of running it, and answers
 * as a machine with user systemd would. Those that go through broker.mjs use a test system as its own tests do: its
 * CPUs, load, memory, settings and a state folder under the temporary folder. One test (DW-1) starts a real scope
 * with systemd-run on this machine, lowers and raises it live and reads it back with `systemctl --user show`; it
 * skips, saying why, where user systemd is missing. Every scope it starts is stopped at the end.
 *
 * KIT_BROKER_CAPS_SCRIPT and KIT_BROKER_SCRIPT can name other copies (to show these tests failing on missing ones).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const CAPS_SCRIPT = process.env.KIT_BROKER_CAPS_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-caps.mjs')
const BROKER_SCRIPT = process.env.KIT_BROKER_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker.mjs')
const GIB = 1024 ** 3
const ROOT = 'user.slice/user-1000.slice/user@1000.service'
const LONG = 120_000

const scratch = []
const units = [] // real scopes started by DW-1
afterAll(() => {
  for (const unit of units) spawnSync('systemctl', ['--user', 'stop', unit], { stdio: 'ignore', timeout: 10_000 })
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function newState() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-broker-caps-')))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let caps
let broker
beforeAll(async () => {
  caps = await import(pathToFileURL(CAPS_SCRIPT).href)
  broker = await import(pathToFileURL(BROKER_SCRIPT).href)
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

/**
 * A fake system with user systemd: it records each command in f.calls (program first) and answers it.
 * manager: 'running' | 'down' (systemd-run there, the user manager not answering) | 'missing' (no systemctl).
 * gone: unit names whose scope has exited. docker: 'ok' | 'missing' | 'down'. containers: lease id → container ids.
 * use: lease id → GB in use. version: what systemctl gives as `Version` (null: no such line).
 */
function fake({ manager = 'running', gone = [], docker = 'ok', containers = {}, use = {}, xdg = true, cgroup = true, delegated = 'cpu memory pids', platform = 'linux', late = false, version = null } = {}) {
  const f = { calls: [], err: '' }
  const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' })
  f.system = {
    platform,
    env: () => ({ PATH: '/usr/bin:/bin', ...(xdg ? { XDG_RUNTIME_DIR: '/run/user/1000' } : {}) }),
    readFile: (path) => {
      if (path === '/sys/fs/cgroup/cgroup.controllers' && cgroup) return Buffer.from('cpuset cpu io memory pids\n')
      if (path === `/sys/fs/cgroup/${ROOT}/cgroup.controllers` && cgroup) return Buffer.from(`${delegated}\n`)
      throw missing()
    },
    memoryUse: (lease) => (use[lease.id] ?? 0) * GIB,
    exec: (program, args) => {
      f.calls.push([program, ...args])
      if (program === 'systemctl' && args[1] === 'show') {
        if (manager === 'missing') return { why: 'missing' }
        if (manager === 'down') return { status: 1, text: '' }
        return { status: 0, text: `SystemState=${manager}\nControlGroup=/${ROOT}\n${version === null ? '' : `Version=${version}\n`}` }
      }
      if (program === 'systemctl' && args[1] === 'set-property') return late ? { why: 'no answer in 10 s' } : { status: gone.includes(args[3]) ? 1 : 0, text: '' }
      if (program === 'docker') {
        if (docker === 'missing') return { why: 'missing' }
        if (docker === 'down') return { status: 1, text: '' }
        if (args[0] === 'ps') return { status: 0, text: (containers[args[3].replace('label=saen.lease=', '')] ?? []).map((id) => `${id}\n`).join('') }
        return { status: 0, text: '' }
      }
      return { why: 'missing' }
    },
    err: (text) => (f.err += text),
  }
  return f
}
const ON = { on: true, reason: 'user systemd scopes', root: ROOT }
let since = 1_000
/** A lease with a scope, of a run that stated its memory range (`memCap`, as `run --mem` records). cpu and mem: [min, max, grant]. */
function lease(cls, what, cpu, mem, extra = {}) {
  const id = randomUUID()
  return {
    id, pid: 4242, bootId: 'b', start: 's', class: cls, what,
    cpu: { min: cpu[0], max: cpu[1], grant: cpu[2] }, mem: { min: mem[0], max: mem[1], grant: mem[2] },
    since: since++, scope: `${ROOT}/app.slice/saen-${id}.scope`, memCap: true, ...extra,
  }
}
/** The same lease without `memCap`: a run that passed no --mem gets no memory cap (R18). */
const undeclared = (...args) => { const { memCap, ...rest } = lease(...args); return rest }
const waiter = (cls, what, cpuMin, memMin = 1) => ({ id: randomUUID(), pid: 4243, bootId: 'b', start: 's', class: cls, what, cpu: { min: cpuMin, max: cpuMin }, mem: { min: memMin, max: memMin }, arrival: 1 })
const setProperty = (l, cpu, high, max) => ['systemctl', '--user', 'set-property', '--runtime', `saen-${l.id}.scope`, `CPUQuota=${cpu * 100}%`, `MemoryHigh=${high}G`, `MemoryMax=${max}G`]
const setCpu = (l, cpu) => ['systemctl', '--user', 'set-property', '--runtime', `saen-${l.id}.scope`, `CPUQuota=${cpu * 100}%`]
const hasMemory = (call) => call.some((arg) => /^--memory|^Memory/.test(arg))
const isStop = (call) => call.some((arg) => /^(stop|kill|kill-.*|--signal.*|rm|pause)$/.test(arg))

// ── DW-2: give-back order and limits, with a fake system ────────────────────

describe('DW-2: give-back order (nightly, then builder), never below the minimum, never the same or a higher class', () => {
  it('lowers nightly first, then builder, towards their minimum, with exact set-property commands; rewrites the grants', () => {
    const f = fake()
    const night = lease('nightly', 'n1', [1, 4, 4], [1, 4, 4])
    const build = lease('builder', 'b1', [1, 4, 4], [1, 4, 4])
    const head = waiter('final', 'gate', 5)
    const changes = caps.rebalance({ leases: [build, night], queue: [head], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)
    expect(f.calls).toEqual([setProperty(night, 1, 4, 5), setProperty(build, 2, 4, 5)])
    expect(changes.map((c) => [c.lease.id, c.lease.cpu.grant, c.cpu, c.mem, c.for.what])).toEqual([[night.id, 1, -3, 0, 'gate'], [build.id, 2, -2, 0, 'gate']])
    expect(changes[0].lease).toEqual({ ...night, cpu: { ...night.cpu, grant: 1 } })
  })

  it('within a class, the most recently started run gives first', () => {
    const f = fake()
    const old = lease('nightly', 'old', [1, 4, 4], [1, 2, 2])
    const fresh = lease('nightly', 'fresh', [1, 4, 4], [1, 2, 2])
    caps.rebalance({ leases: [old, fresh], queue: [waiter('builder', 'w', 2)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)
    expect(f.calls).toEqual([setProperty(fresh, 2, 2, 2.5)])
  })

  it('never below a run minimum; when the minimums cannot make room, nothing is changed', () => {
    const f = fake()
    const night = lease('nightly', 'n1', [3, 6, 6], [1, 2, 2])
    expect(caps.rebalance({ leases: [night], queue: [waiter('final', 'w', 4)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)).toEqual([])
    expect(f.calls).toEqual([])
    const changes = caps.rebalance({ leases: [night], queue: [waiter('final', 'w', 3)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)
    expect(f.calls).toEqual([setProperty(night, 3, 2, 2.5)])
    expect(changes[0].lease.cpu.grant).toBe(3)
  })

  it('never lowers a run of the same or a higher class than the waiting run', () => {
    const f = fake()
    const build = lease('builder', 'b1', [1, 8, 8], [1, 4, 4])
    const fin = lease('final', 'f1', [1, 8, 8], [1, 4, 4])
    const rel = lease('release', 'r1', [1, 8, 8], [1, 4, 4])
    expect(caps.rebalance({ leases: [build, fin, rel], queue: [waiter('builder', 'w', 2)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)).toEqual([])
    expect(caps.rebalance({ leases: [build, fin, rel], queue: [waiter('nightly', 'w', 2)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)).toEqual([])
    expect(caps.rebalance({ leases: [fin, rel], queue: [waiter('final', 'w', 2)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)).toEqual([])
    expect(f.calls).toEqual([])
    caps.rebalance({ leases: [build, fin, rel], queue: [waiter('final', 'w', 2)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)
    expect(f.calls).toEqual([setProperty(build, 6, 4, 5)])
  })

  it('memory: gives back only down to max(minimum, 1.25 x use); MemoryHigh and MemoryMax never below 1.25 x use (R18)', () => {
    const f = fake({ use: {} })
    const night = lease('nightly', 'n1', [1, 2, 2], [1, 6, 6])
    f.system.memoryUse = () => 2 * GIB
    const changes = caps.rebalance({ leases: [night], queue: [waiter('builder', 'w', 1, 3)], free: { cpu: 4, mem: 0 }, caps: ON }, f.system)
    expect(f.calls).toEqual([setProperty(night, 2, 3, 6)])
    expect(changes.map((c) => [c.lease.mem.grant, c.mem])).toEqual([[3, -3]])
    // with 2.5 GB in use the floor is 1.25 x 2.5 = 3.2 GB: 2.8 GB can be given, not the 3 GB the waiting run lacks
    const tight = fake()
    tight.system.memoryUse = () => 2.5 * GIB
    expect(caps.rebalance({ leases: [lease('nightly', 'n2', [1, 2, 2], [1, 6, 6])], queue: [waiter('builder', 'w', 1, 3)], free: { cpu: 4, mem: 0 }, caps: ON }, tight.system)).toEqual([])
    expect(tight.calls).toEqual([])
    // a run already above its grant and minimum: its memory grant is left, MemoryHigh and MemoryMax follow its use (1.25 x 7 GB)
    const heavy = lease('nightly', 'heavy', [1, 4, 4], [1, 4, 4])
    const g = fake()
    g.system.memoryUse = () => 7 * GIB
    caps.rebalance({ leases: [heavy], queue: [waiter('builder', 'w', 2)], free: { cpu: 0, mem: 10 }, caps: ON }, g.system)
    expect(g.calls).toEqual([setProperty(heavy, 2, 8.8, 8.8)])
    expect(caps.rebalance({ leases: [heavy], queue: [waiter('builder', 'w', 1, 2)], free: { cpu: 4, mem: 0 }, caps: ON }, g.system)).toEqual([])
  })

  it('never stops a process: the only commands are set-property; a scope that has exited is skipped without an error', () => {
    const night = lease('nightly', 'n1', [1, 4, 4], [1, 2, 2])
    const build = lease('builder', 'b1', [1, 4, 4], [1, 2, 2])
    const f = fake({ gone: [`saen-${night.id}.scope`] })
    const changes = caps.rebalance({ leases: [night, build], queue: [waiter('final', 'w', 2)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)
    expect(f.calls).toEqual([setProperty(night, 2, 2, 2.5), setProperty(build, 2, 2, 2.5)])
    expect(changes.map((c) => c.lease.id)).toEqual([build.id])
    expect(f.calls.some(isStop)).toBe(false)
    expect(f.err).toBe('')
  })

  it('F8: after one set-property that does not answer, this process calls systemctl no more (the lock is never held for long)', () => {
    const f = fake({ late: true })
    const night = lease('nightly', 'n1', [1, 4, 4], [1, 2, 2])
    const build = lease('builder', 'b1', [1, 4, 4], [1, 2, 2])
    expect(caps.rebalance({ leases: [night, build], queue: [waiter('final', 'w', 6)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)).toEqual([])
    expect(caps.rebalance({ leases: [night, build], queue: [], free: { cpu: 8, mem: 10 }, caps: ON }, f.system)).toEqual([])
    expect(f.calls.filter((call) => call[2] === 'set-property')).toHaveLength(1)
    expect(f.err).toBe('broker: systemctl did not answer (no answer in 10 s); live caps are not changed again by this run\n')
  })

  it('raises runs back towards their maximum when nothing waits: higher class first, within the free room', () => {
    const f = fake()
    const night = lease('nightly', 'n1', [1, 4, 1], [1, 4, 1])
    const build = lease('builder', 'b1', [1, 4, 2], [1, 4, 4])
    const changes = caps.rebalance({ leases: [night, build], queue: [], free: { cpu: 3, mem: 2 }, caps: ON }, f.system)
    expect(f.calls).toEqual([setProperty(build, 4, 4, 5), setProperty(night, 2, 3, 4)])
    expect(changes.map((c) => [c.lease.what, c.cpu, c.mem, c.for])).toEqual([['b1', 2, 0, null], ['n1', 1, 2, null]])
    expect(caps.rebalance({ leases: [night], queue: [], free: { cpu: 0, mem: 0 }, caps: ON }, f.system)).toEqual([])
  })

  it('F7a: when other work holds memory (free below 0), the need counts what is short: no squeeze that cannot make the room', () => {
    const f = fake()
    const b1 = lease('builder', 'B1', [1, 4, 4], [1, 8, 8])
    f.system.memoryUse = () => 3 * GIB // floor 1.25 x 3 = 3.8: 4.2 GB could be given
    const fin = waiter('final', 'FINAL', 1, 4)
    expect(caps.rebalance({ leases: [b1], queue: [fin], head: fin, free: { cpu: 8, mem: 0, short: { cpu: 0, mem: 7 } }, caps: ON }, f.system)).toEqual([])
    expect(f.calls).toEqual([])
    // with nothing short, the same 4 GB is given
    expect(caps.rebalance({ leases: [b1], queue: [fin], head: fin, free: { cpu: 8, mem: 0, short: { cpu: 0, mem: 0 } }, caps: ON }, f.system).map((c) => c.mem)).toEqual([-4])
  })

  it('F7b: a waiting run that a name blocks is not the head: nobody is squeezed for it', () => {
    const f = fake()
    const b2 = lease('builder', 'B2', [1, 24, 24], [1, 4, 4])
    const blocked = waiter('final', 'FINAL', 6)
    expect(caps.rebalance({ leases: [b2], queue: [blocked], head: null, free: { cpu: 0, mem: 10 }, caps: ON }, f.system)).toEqual([])
    expect(f.calls).toEqual([])
  })

  it('F7c: while a lower run waits and nothing can be squeezed, running runs of a higher class are raised back', () => {
    const f = fake()
    const fin = lease('final', 'FINAL', [1, 24, 8], [1, 4, 4])
    const night = waiter('nightly', 'N', 24)
    const changes = caps.rebalance({ leases: [fin], queue: [night], head: night, free: { cpu: 20, mem: 10 }, caps: ON }, f.system)
    expect(changes.map((c) => [c.lease.what, c.lease.cpu.grant, c.for])).toEqual([['FINAL', 24, null]])
    caps.settle(changes, f.system)
    expect(f.err).toBe("broker: raised final 'FINAL' back to 24 CPUs, 4 GB\n")
    // a run of the head's class or lower keeps the room for the head
    const build = lease('builder', 'B', [1, 8, 2], [1, 4, 4])
    expect(caps.rebalance({ leases: [build], queue: [waiter('builder', 'W', 9)], head: waiter('builder', 'W', 9), free: { cpu: 6, mem: 10 }, caps: ON }, fake().system)).toEqual([])
  })

  it('N1: when the head fits now, nothing is raised: the free room is the head\'s, even beside a higher run below its maximum', () => {
    const f = fake()
    const rel = lease('release', 'R', [4, 24, 4], [1, 4, 1])
    const build = lease('builder', 'B', [1, 8, 1], [1, 4, 1]) // already squeezed for the head
    const head = waiter('final', 'H', 7)
    expect(caps.rebalance({ leases: [rel, build], queue: [waiter('builder', 'W', 2), head], head, free: { cpu: 7, mem: 10 }, caps: ON }, f.system)).toEqual([])
    expect(f.calls).toEqual([])
    // the head lacks room and none can be made: the higher run is still raised (F7c)
    const raised = caps.rebalance({ leases: [rel, build], queue: [head], head: waiter('final', 'H', 9), free: { cpu: 7, mem: 10 }, caps: ON }, f.system)
    expect(raised.map((c) => [c.lease.what, c.lease.cpu.grant, c.for])).toEqual([['R', 11, null]])
  })

  it('does nothing with caps off, nor to a lease without a scope', () => {
    const f = fake()
    const night = lease('nightly', 'n1', [1, 4, 4], [1, 4, 4])
    expect(caps.rebalance({ leases: [night], queue: [waiter('final', 'w', 2)], free: { cpu: 0, mem: 10 }, caps: { on: false, reason: 'x' } }, f.system)).toEqual([])
    const { scope, ...bare } = night
    expect(caps.rebalance({ leases: [bare], queue: [waiter('final', 'w', 2)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)).toEqual([])
    expect(f.calls).toEqual([])
  })

  it('settle prints the give-back and raise lines of the contract', () => {
    const f = fake()
    const night = lease('nightly', 'n1', [1, 4, 4], [1, 6, 6])
    f.system.memoryUse = () => 1 * GIB
    const changes = caps.rebalance({ leases: [night], queue: [waiter('final', 'gate', 3, 2)], free: { cpu: 0, mem: 0 }, caps: ON }, f.system)
    caps.settle(changes, f.system)
    expect(f.err).toBe("broker: gave back 3 CPUs from nightly 'n1' for final 'gate'\nbroker: gave back 2 GB from nightly 'n1' for final 'gate'\n")
    const up = caps.rebalance({ leases: [changes[0].lease], queue: [], free: { cpu: 8, mem: 8 }, caps: ON }, f.system)
    f.err = ''
    caps.settle(up, f.system)
    expect(f.err).toBe("broker: raised nightly 'n1' back to 4 CPUs, 6 GB\n")
  })
})

// ── DW-3: caps off ───────────────────────────────────────────────────────────

describe('DW-3: without user systemd or with broker.caps off: no scope, and the reason', () => {
  const settings = { caps: 'auto' }
  it('N1: a builder squeezed for a final head; a second waiter\'s look raises no release run while the head waits; the head starts', async () => {
    const f = fake()
    const l = brokerLab(f)
    const b = broker.main(['run', '--class', 'builder', '--cpu', '1-7', '--what', 'B', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 1, 'B')
    const r = broker.main(['run', '--class', 'release', '--cpu', '1-8', '--what', 'R', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 2, 'R')
    const id = (what) => leaseFiles(l.state).find((one) => one.what === what).id
    const [bId, rId] = [id('B'), id('R')]
    expect([broker.grantOf(bId, l.system).cpu, broker.grantOf(rId, l.system).cpu]).toEqual([7, 1])
    const stop = new AbortController()
    const w = broker.acquire({ class: 'builder', cpu: { min: 2, max: 2 }, what: 'W', abort: stop.signal }, l.system).catch((error) => error.exit)
    await until(() => readdirSync(join(l.state, 'leases')).some((n) => n.endsWith('.wait')), 'W waits')
    // the head looks again later than W (as when settle runs docker ps in a real process)
    const slow = { ...l.system, watch: (dir, cb) => broker.SYSTEM.watch(dir, (name) => setTimeout(() => cb(name), 300)) }
    const h = await broker.acquire({ class: 'final', cpu: { min: 6, max: 6 }, what: 'H', abort: AbortSignal.timeout(5_000) }, slow).catch((error) => error)
    expect(h.cpu?.grant).toBe(6)
    expect(broker.grantOf(bId, l.system).cpu).toBe(1)
    expect(broker.grantOf(rId, l.system).cpu).toBe(1)
    expect(l.err).not.toContain("raised release 'R'")
    if (h.id) await broker.release(h.id, l.system)
    stop.abort()
    await w
    for (const one of l.spawned) one.child.end(0)
    expect(await Promise.all([b, r])).toEqual([0, 0])
  })

  it.each([
    ['broker.caps off', { caps: 'off' }, {}, 'broker.caps is off'],
    ['not Linux', settings, { platform: 'darwin' }, 'live caps need Linux with user systemd'],
    ['no cgroup v2', settings, { cgroup: false }, 'no cgroup v2 at /sys/fs/cgroup'],
    ['no user session', settings, { xdg: false }, 'no user session (XDG_RUNTIME_DIR is not set)'],
    ['no systemctl', settings, { manager: 'missing' }, 'systemctl is missing'],
    ['systemd-run there, the user manager not running', settings, { manager: 'down' }, 'user systemd is not running'],
    ['the user manager stopping', settings, { manager: 'stopping' }, 'user systemd is not running (stopping)'],
    ['cpu and memory not delegated', settings, { delegated: 'pids' }, 'cpu and memory are not delegated to user systemd'],
  ])('%s: off, with the reason', (_, given, how, reason) => {
    const f = fake(how)
    expect(caps.capsAvailable(given, f.system)).toEqual({ on: false, reason: expect.stringContaining(reason) })
    expect(f.calls.every((call) => call[0] === 'systemctl' && call[2] === 'show')).toBe(true)
  })

  it('on with user systemd running (or degraded), cpu and memory delegated: the root of its control groups', () => {
    for (const manager of ['running', 'degraded']) {
      const f = fake({ manager })
      expect(caps.capsAvailable(settings, f.system)).toEqual({ on: true, reason: 'user systemd scopes', root: ROOT })
      expect(f.calls).toEqual([['systemctl', '--user', 'show', '-p', 'SystemState', '-p', 'ControlGroup', '-p', 'Version']])
    }
  })

  it.each([
    ['259.9-0ubuntu0.1', true], ['254', true], ['v254.1', true], ['253.5-1', false], ['249', false],
    ['unknown', false], ['', false], [null, false],
  ])('111.2, R6: Version=%s: caps stay on, and --expand-environment=no is given: %s', async (version, known) => {
    const on = caps.capsAvailable(settings, fake({ version }).system)
    expect(on).toEqual({ on: true, reason: 'user systemd scopes', root: ROOT, ...(known ? { literal: true } : {}) })
    const l = brokerLab(fake({ version }))
    const done = broker.main(['run', '--cpu', '1-1', '--what', 'x', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 1, 'the start')
    const option = known ? ['--expand-environment=no'] : []
    expect(l.spawned[0].args.slice(4)).toEqual(['--slice=app.slice', ...option, '-p', 'CPUQuota=100%', '--', 'node', 'x'])
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('startArgs: the exact systemd-run prefix; scopeOf names its control group', () => {
    const l = lease('builder', 'b', [1, 8, 4], [1, 2, 2])
    expect(caps.startArgs(l)).toEqual(['systemd-run', '--user', '--scope', '--quiet', `--unit=saen-${l.id}`, '--slice=app.slice', '-p', 'CPUQuota=400%', '-p', 'MemoryHigh=2G', '-p', 'MemoryMax=2.5G', '--'])
    expect(caps.startArgs({ ...l, mem: { min: 1, max: 4, grant: 1.5 } }).slice(-5)).toEqual(['-p', 'MemoryHigh=1.5G', '-p', 'MemoryMax=4G', '--'])
    expect(caps.scopeOf(ON, l.id)).toBe(`${ROOT}/app.slice/saen-${l.id}.scope`)
    expect(() => caps.startArgs({ ...l, id: '../x' })).toThrow()
  })

  it('F3: a run that stated no --mem gets no MemoryHigh or MemoryMax, at start or at a give-back (R18)', () => {
    const l = undeclared('builder', 'b', [1, 8, 4], [1, 4, 1])
    expect(caps.startArgs(l)).toEqual(['systemd-run', '--user', '--scope', '--quiet', `--unit=saen-${l.id}`, '--slice=app.slice', '-p', 'CPUQuota=400%', '--'])
    const f = fake()
    caps.rebalance({ leases: [l], queue: [waiter('final', 'w', 6)], free: { cpu: 3, mem: 10 }, caps: ON }, f.system)
    expect(f.calls).toEqual([setCpu(l, 1)])
    expect(f.calls.some(hasMemory)).toBe(false)
  })
})

// ── DW-4: Docker ─────────────────────────────────────────────────────────────

describe('DW-4: containers labelled saen.lease=<id> follow the grant; Docker missing is said once, not an error', () => {
  it('updates the labelled containers with the CPU grant only, never --memory (exact commands); none labelled: no update', () => {
    const l = lease('nightly', 'n', [1, 4, 2], [1, 4, 1.5])
    const f = fake({ containers: { [l.id]: ['0123456789ab', 'ba9876543210'] } })
    expect(caps.containers(l, f.system)).toBe(2)
    expect(f.calls).toEqual([
      ['docker', 'ps', '-q', '--filter', `label=saen.lease=${l.id}`],
      ['docker', 'update', '--cpus', '2', '0123456789ab', 'ba9876543210'],
    ])
    const none = fake()
    expect(caps.containers(l, none.system)).toBe(0)
    expect(none.calls.length).toBe(1)
  })

  it('apply sets the scope and updates the containers', () => {
    const l = lease('nightly', 'n', [1, 4, 2], [1, 4, 2])
    const f = fake({ containers: { [l.id]: ['0123456789ab'] } })
    expect(caps.apply(l, f.system)).toEqual({ scope: true, containers: 1 })
    expect(f.calls[0]).toEqual(setProperty(l, 2, 2, 4))
  })

  it.each(['missing', 'down'])('docker %s: said once, never thrown, not asked again', (docker) => {
    const f = fake({ docker })
    const l = lease('nightly', 'n', [1, 4, 2], [1, 4, 2])
    expect(caps.containers(l, f.system)).toBeNull()
    expect(caps.containers(l, f.system)).toBeNull()
    expect(f.err).toMatch(/^broker: docker cannot be reached \([^)]+\); containers are not capped\n$/)
    expect(f.calls.length).toBe(1)
  })

  it('settle updates the containers of each changed lease', () => {
    const night = lease('nightly', 'n1', [1, 4, 4], [1, 2, 2])
    const f = fake({ containers: { [night.id]: ['0123456789ab'] } })
    const changes = caps.rebalance({ leases: [night], queue: [waiter('final', 'w', 2)], free: { cpu: 0, mem: 10 }, caps: ON }, f.system)
    caps.settle(changes, f.system)
    expect(f.calls.at(-1)).toEqual(['docker', 'update', '--cpus', '2', '0123456789ab'])
  })

  it('F2: no docker call ever holds --memory; a change of memory alone updates no container', () => {
    const night = lease('nightly', 'n1', [1, 4, 4], [1, 6, 6])
    const f = fake({ containers: { [night.id]: ['0123456789ab'] } })
    f.system.memoryUse = () => 1 * GIB
    const changes = caps.rebalance({ leases: [night], queue: [waiter('final', 'w', 1, 2)], free: { cpu: 4, mem: 0 }, caps: ON }, f.system)
    expect(changes.map((c) => [c.cpu === 0, c.mem])).toEqual([[true, -2]])
    caps.settle(changes, f.system)
    expect(f.calls.filter((call) => call[0] === 'docker')).toEqual([])
    const both = caps.rebalance({ leases: [night], queue: [waiter('final', 'w', 6)], free: { cpu: 3, mem: 10 }, caps: ON }, f.system)
    caps.settle(both, f.system)
    caps.apply(night, f.system)
    expect(f.calls.filter((call) => call[0] === 'docker' && call[1] === 'update').length).toBe(2)
    expect(f.calls.filter((call) => call[0] === 'docker').some(hasMemory)).toBe(false)
  })
})

// ── through broker.mjs, with a fake system ──────────────────────────────────

const SETTINGS = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 2, reserveMemGb: 8, caps: 'auto' } }
/** broker.mjs's test system (10 CPUs, reserve 2: the set reserve and 106.1's quarter cap agree; room 8, 32 GB free) on top of a caps fake; commands do not really run. */
function brokerLab(f, settings = SETTINGS) {
  const l = { state: newState(), out: '', err: '', spawned: [] }
  l.system = {
    ...broker.SYSTEM,
    ...f.system,
    cwd: () => REPO,
    stateDir: () => l.state,
    cpus: () => 10,
    loadavg: () => [0, 0, 0],
    busyCores: () => null, // the machine as given: not this machine's busy cores
    memory: () => ({ total: 64 * GIB, available: 32 * GIB }),
    settings: () => ({ ok: true, errors: [], settings }),
    out: (text) => (l.out += text),
    err: (text) => (l.err += text),
    onSignals: () => () => {},
    spawn: (program, args, env) => {
      const child = new EventEmitter()
      Object.assign(child, { pid: 900_100 + l.spawned.length, exitCode: null, signalCode: null, kill: () => {} })
      child.end = (code) => (Object.assign(child, { exitCode: code }), child.emit('exit', code, null))
      l.spawned.push({ program, args, env, child })
      return child
    },
  }
  return l
}
const leaseFiles = (state) => (existsSync(join(state, 'leases')) ? readdirSync(join(state, 'leases')).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(readFileSync(join(state, 'leases', n), 'utf8'))) : [])

describe('broker.mjs calls the caps', () => {
  it('caps on: the run starts under systemd-run, its lease records the scope; status says caps on', async () => {
    const l = brokerLab(fake())
    const done = broker.main(['run', '--class', 'nightly', '--cpu', '2-8', '--mem', '1-2G', '--what', 'night', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 1, 'the start')
    const [file] = leaseFiles(l.state)
    expect(file.scope).toBe(`${ROOT}/app.slice/saen-${file.id}.scope`)
    expect(l.spawned[0].program).toBe('systemd-run')
    expect(l.spawned[0].args).toEqual(['--user', '--scope', '--quiet', `--unit=saen-${file.id}`, '--slice=app.slice', '-p', 'CPUQuota=800%', '-p', 'MemoryHigh=2G', '-p', 'MemoryMax=2.5G', '--', 'node', 'x'])
    expect(await broker.main(['status'], l.system)).toBe(0)
    expect(l.out).toMatch(/^caps: on \(user systemd scopes\)$/m)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('F3: run without --mem, 6 GB available: only CPUQuota, no memCap on the lease; run --mem 2-8G: MemoryHigh=2G (R18)', async () => {
    const f = fake()
    const l = brokerLab(f)
    l.system = { ...l.system, memory: () => ({ total: 64 * GIB, available: 6 * GIB }) }
    const plain = broker.main(['run', '--cpu', '2-8', '--what', 'plain', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 1, 'the plain start')
    const [file] = leaseFiles(l.state)
    expect(l.spawned[0].args).toEqual(['--user', '--scope', '--quiet', `--unit=saen-${file.id}`, '--slice=app.slice', '-p', 'CPUQuota=800%', '--', 'node', 'x'])
    expect(file.memCap).toBeUndefined()
    l.spawned[0].child.end(0)
    expect(await plain).toBe(0)
    const declared = broker.main(['run', '--cpu', '2-8', '--mem', '2-8G', '--what', 'declared', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 2, 'the declared start')
    const [second] = leaseFiles(l.state)
    expect(second.memCap).toBe(true)
    expect(l.spawned[1].args.slice(4, 11)).toEqual(['--slice=app.slice', '-p', 'CPUQuota=800%', '-p', 'MemoryHigh=2G', '-p', 'MemoryMax=8G'])
    l.spawned[1].child.end(0)
    expect(await declared).toBe(0)
  })

  it('F5: a lease taken through acquire() records no scope (its command is not in one); run records one', async () => {
    const f = fake()
    const l = brokerLab(f)
    const lease = await broker.acquire({ class: 'final', cpu: { min: 1, max: 2 }, what: 'api' }, l.system)
    expect(lease.scope).toBeUndefined()
    expect(leaseFiles(l.state)[0].scope).toBeUndefined()
    await broker.release(lease.id, l.system)
  })

  it('F7b: a final run that waits for a name squeezes nobody (through broker.mjs)', async () => {
    const f = fake()
    const l = brokerLab(f)
    const x = broker.main(['run', '--cpu', '1-1', '--needs', 'stack', '--what', 'X', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 1, 'X')
    const b2 = broker.main(['run', '--cpu', '2-7', '--mem', '1-2G', '--what', 'B2', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 2, 'B2')
    const stop = new AbortController()
    const fin = broker.acquire({ class: 'final', cpu: { min: 4, max: 4 }, what: 'FINAL', names: { needs: 'stack' }, abort: stop.signal }, l.system).catch((error) => error.exit)
    await until(() => readdirSync(join(l.state, 'leases')).some((n) => n.endsWith('.wait')), 'FINAL waits')
    await sleep(300)
    stop.abort()
    expect(await fin).toBe(1)
    expect(f.calls.filter((call) => call[2] === 'set-property')).toEqual([])
    for (const one of l.spawned) one.child.end(0)
    expect(await Promise.all([x, b2])).toEqual([0, 0])
  })

  it('F7c: a squeezed run is raised back when the waiting run it waited behind leaves the queue', async () => {
    const f = fake()
    const l = brokerLab(f)
    const night = broker.main(['run', '--class', 'nightly', '--cpu', '2-8', '--mem', '1-2G', '--what', 'night', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 1, 'the nightly start')
    const nightId = leaseFiles(l.state)[0].id
    const gate = await broker.acquire({ class: 'final', cpu: { min: 6, max: 6 }, what: 'gate' }, l.system)
    expect(broker.grantOf(nightId, l.system).cpu).toBe(2)
    const stop = new AbortController()
    const waiting = broker.acquire({ class: 'builder', cpu: { min: 7, max: 7 }, what: 'W', abort: stop.signal }, l.system).catch((error) => error.exit)
    await until(() => readdirSync(join(l.state, 'leases')).some((n) => n.endsWith('.wait')), 'W waits')
    await broker.release(gate.id, l.system)
    expect(broker.grantOf(nightId, l.system).cpu).toBe(2) // the room is kept for W, a higher class than the nightly run
    stop.abort()
    expect(await waiting).toBe(1)
    expect(broker.grantOf(nightId, l.system).cpu).toBe(8)
    expect(l.err).toContain("broker: raised nightly 'night' back to 8 CPUs, 2 GB\n")
    l.spawned[0].child.end(0)
    expect(await night).toBe(0)
  })

  it.each([
    ['broker.caps off', {}, { ...SETTINGS, broker: { ...SETTINGS.broker, caps: 'off' } }, 'broker.caps is off'],
    ['the user manager not running', { manager: 'down' }, SETTINGS, 'user systemd is not running'],
  ])('%s: the run still starts, without a scope; status says caps off (reason)', async (_, how, settings, reason) => {
    const f = fake(how)
    const l = brokerLab(f, settings)
    const done = broker.main(['run', '--cpu', '2-8', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].program).toBe('node')
    expect(l.spawned[0].args).toEqual(['x'])
    expect(leaseFiles(l.state)[0].scope).toBeUndefined()
    expect(await broker.main(['status'], l.system)).toBe(0)
    expect(l.out).toContain(`caps: off (${reason}`)
    expect(broker.snapshot(l.system).caps).toMatchObject({ on: false })
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    expect(f.calls.filter((call) => call[2] === 'set-property')).toEqual([])
  })

  it('a final run that waits squeezes the nightly run live, starts, and the nightly run is raised back when it ends', async () => {
    const f = fake()
    const l = brokerLab(f)
    const night = broker.main(['run', '--class', 'nightly', '--cpu', '2-8', '--mem', '1-2G', '--what', 'night', '--', 'node', 'x'], l.system)
    await until(() => l.spawned.length === 1, 'the nightly start')
    const nightId = leaseFiles(l.state)[0].id
    const lease = await broker.acquire({ class: 'final', cpu: { min: 4, max: 4 }, mem: { min: 1, max: 1 }, what: 'gate' }, l.system)
    expect(lease.cpu.grant).toBe(4)
    expect(f.calls.filter((call) => call[2] === 'set-property')).toEqual([['systemctl', '--user', 'set-property', '--runtime', `saen-${nightId}.scope`, 'CPUQuota=400%', 'MemoryHigh=2G', 'MemoryMax=2.5G']])
    expect(leaseFiles(l.state).find((x) => x.id === nightId).cpu.grant).toBe(4)
    expect(broker.grantOf(nightId, l.system)).toEqual({ cpu: 4, mem: 2 })
    expect(l.err).toContain("broker: gave back 4 CPUs from nightly 'night' for final 'gate'\n")
    expect(await broker.release(lease.id, l.system)).toBe(true)
    expect(f.calls.filter((call) => call[2] === 'set-property').at(-1)).toEqual(['systemctl', '--user', 'set-property', '--runtime', `saen-${nightId}.scope`, 'CPUQuota=800%', 'MemoryHigh=2G', 'MemoryMax=2.5G'])
    expect(broker.grantOf(nightId, l.system)).toEqual({ cpu: 8, mem: 2 })
    expect(l.err).toContain("broker: raised nightly 'night' back to 8 CPUs, 2 GB\n")
    l.spawned[0].child.end(0)
    expect(await night).toBe(0)
    expect(f.calls.some(isStop)).toBe(false)
  })
})

// ── DW-1: a real scope on this machine ──────────────────────────────────────

const real = (() => {
  const ran = spawnSync('systemctl', ['--user', 'show', '-p', 'SystemState'], { encoding: 'utf8', timeout: 10_000 })
  if (ran.error) return `systemctl cannot be run (${ran.error.code})`
  if (!/^SystemState=(running|degraded)$/m.test(ran.stdout ?? '')) return 'user systemd is not running here'
  return null
})()
const show = (unit) => {
  const ran = spawnSync('systemctl', ['--user', 'show', '-p', 'CPUQuotaPerSecUSec', '-p', 'MemoryHigh', '-p', 'MemoryMax', '-p', 'ActiveState', unit], { encoding: 'utf8', timeout: 10_000 })
  return Object.fromEntries(ran.stdout.trim().split('\n').map((line) => line.split('=')))
}

describe('DW-1: a real run in a scope is lowered and raised live (this machine)', () => {
  it('starts a real scope through broker.mjs, a waiting final run squeezes it, its end raises it back; read with systemctl --user show', async (context) => {
    if (real !== null) {
      process.stdout.write(`DW-1 skipped: ${real}\n`)
      return context.skip()
    }
    const l = brokerLab({ system: caps.SYSTEM })
    l.system = { ...l.system, env: () => process.env, memoryUse: broker.SYSTEM.memoryUse, spawn: broker.SYSTEM.spawn }
    expect(caps.capsAvailable({ caps: 'auto' }, l.system)).toMatchObject({ on: true })
    const night = broker.main(['run', '--class', 'nightly', '--cpu', '2-8', '--mem', '1-2G', '--what', 'real night', '--', 'sleep', '60'], l.system)
    await until(() => leaseFiles(l.state).length === 1, 'the nightly lease')
    const nightLease = leaseFiles(l.state)[0]
    const unit = `saen-${nightLease.id}.scope`
    units.push(unit)
    await until(() => show(unit).ActiveState === 'active', 'the scope')
    expect(show(unit)).toMatchObject({ CPUQuotaPerSecUSec: '8s', MemoryHigh: String(2 * GIB), MemoryMax: String(2.5 * GIB) })
    expect(existsSync(`/sys/fs/cgroup/${nightLease.scope}/memory.current`)).toBe(true)

    const gate = await broker.acquire({ class: 'final', cpu: { min: 6, max: 6 }, mem: { min: 1, max: 1 }, what: 'real gate' }, l.system)
    expect(show(unit)).toMatchObject({ CPUQuotaPerSecUSec: '2s', MemoryHigh: String(2 * GIB) })
    expect(broker.grantOf(nightLease.id, l.system)).toEqual({ cpu: 2, mem: 2 })
    await broker.release(gate.id, l.system)
    expect(show(unit)).toMatchObject({ CPUQuotaPerSecUSec: '8s', ActiveState: 'active' })
    expect(l.err).toContain("broker: gave back 6 CPUs from nightly 'real night' for final 'real gate'\n")
    expect(l.err).toContain("broker: raised nightly 'real night' back to 8 CPUs, 2 GB\n")
    process.stdout.write(`DW-1 read back: ${JSON.stringify(show(unit))}\n`)
    spawnSync('systemctl', ['--user', 'stop', unit], { stdio: 'ignore', timeout: 10_000 })
    expect(await night).not.toBe(0) // stopped by the test, not by the broker
    // a run without --mem: no memory limit on its scope (R18)
    const plain = broker.main(['run', '--class', 'nightly', '--cpu', '1-2', '--what', 'real plain', '--', 'sleep', '60'], l.system)
    await until(() => leaseFiles(l.state).length === 1, 'the plain lease')
    const plainUnit = `saen-${leaseFiles(l.state)[0].id}.scope`
    units.push(plainUnit)
    await until(() => show(plainUnit).ActiveState === 'active', 'the plain scope')
    expect(show(plainUnit)).toMatchObject({ CPUQuotaPerSecUSec: '2s', MemoryHigh: 'infinity', MemoryMax: 'infinity' })
    spawnSync('systemctl', ['--user', 'stop', plainUnit], { stdio: 'ignore', timeout: 10_000 })
    expect(await plain).not.toBe(0)
  }, LONG)
})

describe('111.2, R6: a command reaches its program as it was given (this machine)', () => {
  it('`$$`, `${X}`, a literal `%` and `\\` are unchanged under the real broker and systemd', async (context) => {
    const l = brokerLab({ system: caps.SYSTEM })
    l.system = { ...l.system, env: () => ({ ...process.env, SAEN_LEASE: undefined, X: 'outer' }), memoryUse: broker.SYSTEM.memoryUse, spawn: broker.SYSTEM.spawn }
    const on = real === null ? caps.capsAvailable({ caps: 'auto' }, l.system) : { on: false, reason: real }
    const version = Number(/(\d+)/.exec(spawnSync('systemctl', ['--user', 'show', '-p', 'Version'], { encoding: 'utf8' }).stdout ?? '')?.[1])
    if (!on.on || !(version >= 254)) {
      process.stdout.write(`R6 skipped: ${on.on ? `systemd ${version} has no --expand-environment` : on.reason}\n`)
      return context.skip()
    }
    const out = join(newState(), 'out')
    const given = ['$$', '${X}', '$X', '100%', '%n %% %i', 'a\\b\\n', '$${X}', '']
    const program = 'require("fs").writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))'
    const node = (...args) => broker.main(['run', '--cpu', '1', '--what', 'literal', '--', ...args], l.system)
    expect(await node(process.execPath, '-e', program, out, ...given), l.err).toBe(0)
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(given)
    expect(await node('/bin/bash', '-c', 'X=inner; echo "$$ ${X}" > "$0"', out), l.err).toBe(0)
    expect(readFileSync(out, 'utf8')).toMatch(/^\d+ inner\n$/)
  }, LONG)
})

// ── DW-5: sizes, imports, no shell ──────────────────────────────────────────

describe('DW-5: broker-caps.mjs and broker.mjs within the size limit; caps import only node: and run-ledger.mjs', () => {
  it.each([CAPS_SCRIPT, BROKER_SCRIPT])('%s: at most 500 lines and 40,960 bytes', (file) => {
    const text = readFileSync(file, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
  })
  it('broker-caps.mjs imports only node: modules and ./run-ledger.mjs, runs no shell, and exports the contract', () => {
    const text = readFileSync(CAPS_SCRIPT, 'utf8')
    const from = [...text.matchAll(/^import .* from '([^']+)'$/gm)].map((m) => m[1])
    for (const name of from) expect(name).toMatch(/^(?:node:[a-z_/]+|\.\/run-ledger\.mjs)$/)
    expect(text).not.toMatch(/shell: true|\/bin\/bash|execSync/)
    // 112.43 adds the lending exports: cpuUsed, dropUse, lendRoom, sampleCpu, takeBack; 114.1 adds activity and used;
    // 118.10 adds cgroupOf, a read helper for shard-demand.mjs
    expect(Object.keys(caps).sort()).toEqual(['SYSTEM', 'activity', 'apply', 'capsAvailable', 'cgroupOf', 'classRange', 'containers', 'cpuSecondsOf', 'cpuUsed', 'dropUse', 'inChain', 'leastCpus', 'lendRoom', 'machineCpus', 'parentOf', 'readMemory', 'rebalance', 'reserveOf', 'sampleCpu', 'scopeOf', 'settle', 'squeeze', 'squeezed', 'startArgs', 'takeBack', 'useOf', 'used'])
  })
})

describe('R12: the machine CPUs are the machine\'s, never a control group\'s quota', () => {
  it('machineCpus counts os.cpus(), not availableParallelism (a scope with CPUQuota=400% says 4 of 32)', () => {
    const os = { cpus: () => Array.from({ length: 32 }, () => ({})), availableParallelism: () => 4 }
    expect(caps.machineCpus(os)).toBe(32)
  })
  it('falls back to availableParallelism only when os.cpus() lists none', () => {
    expect(caps.machineCpus({ cpus: () => [], availableParallelism: () => 6 })).toBe(6)
  })
})

// ── story 110.13: one rule for a class's CPUs (classRange) ──────────────────

describe('story 110.13, DW-1 and 111.2, DW-4: classRange, the final and release CPUs without --cpu', () => {
  const commands = { unitAll: 'npm test' }
  const DEFAULT = { commands, broker: { reserveCpu: 4, classCpu: { final: 'half-3/4', release: 'half-3/4' } } }
  // CPUs, release, final: 116.5 (R4) gives both a least of 4, never more than 1.9.2's (111.2: final 6 shards x 2 CPUs,
  // release half the room); the most stays 1.9.2's
  const TABLE = [
    [1, [1, 1], [1, 1]], [2, [1, 1], [1, 1]], [4, [1, 3], [3, 3]], [8, [3, 4], [4, 6]], [16, [4, 9], [4, 12]],
    [32, [4, 21], [4, 21]], [64, [4, 45], [4, 45]],
  ]
  it.each(TABLE)('with the default settings, %i CPUs give release %j and final %j', (cpus, release, final) => {
    for (const [cls, [min, max]] of [['release', release], ['final', final]]) {
      expect(caps.classRange(cls, DEFAULT, cpus), `${cls}`).toEqual({ min, max })
      expect(caps.classRange(cls, { commands }, cpus), `${cls}, no broker group`).toEqual({ min, max })
    }
  })

  it('111.2 DW-4 and 116.5: fullCheck.minShards x cpuPerShard is the most of final when larger; its least is 4 (R4)', () => {
    const set = (fullCheck) => ({ ...DEFAULT, fullCheck })
    expect(caps.classRange('final', set({ minShards: 4, cpuPerShard: 3 }), 64)).toEqual({ min: 4, max: 45 })
    expect(caps.classRange('final', set({ minShards: 2 }), 32)).toEqual({ min: 4, max: 21 })
    expect(caps.classRange('final', set({ minShards: 12 }), 32)).toEqual({ min: 4, max: 24 })
    expect(caps.classRange('release', set({ minShards: 12 }), 32)).toEqual({ min: 4, max: 21 })
    expect(caps.classRange('builder', set({ minShards: 12 }), 32)).toEqual({ min: 1, max: 4 })
    // only the lease's least drops: the full check's own least is still leastCpus (full-check-results.mjs planOf)
    expect(caps.leastCpus(set({ minShards: 6, cpuPerShard: 2 }))).toBe(12)
  })

  it('116.5: final and release keep the most of kit 1.8.4 and 1.9.2, and their least is min(4, the old least), on 1 to 128 CPUs', async () => {
    const dir = newState() // 1.8.4's own file, beside the modules it imports
    cpSync(join(REPO, 'kit', 'core', '.saen'), dir, { recursive: true })
    cpSync(join(REPO, 'tests', 'fixtures', 'kit', 'kit-1.8.4', 'broker-caps.mjs'), join(dir, 'broker-caps.mjs'))
    const old = await import(pathToFileURL(join(dir, 'broker-caps.mjs')).href)
    for (let cpus = 1; cpus <= 128; cpus += 1) {
      for (const settings of [{}, { commands: { unitAll: null } }, { broker: DEFAULT.broker, fullCheck: { minShards: 12, cpuPerShard: 3 } }]) {
        for (const cls of ['final', 'release']) {
          const was = old.classRange(cls, settings, cpus)
          expect(caps.classRange(cls, settings, cpus), `${cls}, ${cpus}`).toEqual({ min: Math.min(4, was.min), max: was.max })
        }
      }
    }
    expect(caps.classRange('final', {}, 32)).toEqual({ min: 4, max: 21 })
    expect(caps.leastCpus({})).toBe(0)
  })

  it('broker.mjs run --class final and --class release without --cpu use it', async () => {
    for (const [cpus, release, final] of TABLE) {
      for (const [cls, want] of [['release', release], ['final', final]]) {
        const state = newState()
        const system = {
          ...broker.SYSTEM, stateDir: () => state, cpus: () => cpus, loadavg: () => [0, 0, 0], busyCores: () => null,
          memory: () => ({ total: 256 * GIB, available: 200 * GIB }), memoryUse: () => 0,
          settings: () => ({ ok: true, errors: [], settings: { commands, workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } } }),
          here: () => state, repo: () => ({}), err: () => {},
        }
        const lease = await broker.acquire({ class: cls, what: 'x' }, system)
        expect([lease.cpu.min, lease.cpu.max], `${cls} on ${cpus}`).toEqual(want)
        await broker.release(lease.id, system)
      }
    }
  })
})

describe('story 110.13, DW-2: the bounds of classRange', () => {
  it('1 <= min <= max <= the room, and max is never under the builder default, for 1 to 512 CPUs and reserveCpu 0 to 8', () => {
    let checked = 0
    for (let cpus = 1; cpus <= 512; cpus += 1) {
      for (let reserveCpu = 0; reserveCpu <= 8; reserveCpu += 1) {
        const settings = { broker: { reserveCpu } }
        const room = cpus - caps.reserveOf(settings, cpus, 0).reserveCpu
        const builder = caps.classRange('builder', settings, cpus)
        for (const cls of ['final', 'release']) {
          const { min, max } = caps.classRange(cls, settings, cpus)
          const at = `${cls}, ${cpus} CPUs, reserveCpu ${reserveCpu}`
          expect(Number.isInteger(min) && Number.isInteger(max), at).toBe(true)
          expect(1 <= min && min <= max && max <= room, `${at}: ${min}-${max} in room ${room}`).toBe(true)
          expect(max, at).toBeGreaterThanOrEqual(builder.max)
          checked += 1
        }
      }
    }
    expect(checked).toBe(512 * 9 * 2)
  })

  it('a <min>[-<max>] value of broker.classCpu, and the builder and nightly classes, give what they gave before', () => {
    expect(caps.classRange('final', { broker: { classCpu: { final: '2-3' } } }, 32)).toEqual({ min: 2, max: 3 })
    expect(caps.classRange('release', { broker: { classCpu: { release: '6' } } }, 32)).toEqual({ min: 6, max: undefined })
    for (const cls of ['builder', 'nightly']) {
      expect(caps.classRange(cls, {}, 32), cls).toEqual({ min: 1, max: 4 })
      expect(caps.classRange(cls, {}, 2), cls).toEqual({ min: 1, max: 1 }) // the room: 2 less a reserve of 1
    }
  })
})
