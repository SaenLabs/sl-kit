/**
 * process-kit-broker-idle.test.mjs — story 106.3: `kit/core/.saen/broker-idle.mjs`, rule 6 of the broker: how long a
 * lease has been idle (idleOf), what to report or stop (review), the stop of an idle `builder` or `nightly` run (stop)
 * and the lease-end reap of what a lease leaves in its own scope or process group (reap).
 *
 * Each test uses its own state folder under the temporary folder and a system whose wall clock the test moves (the
 * test clock); its `sleep` moves that clock too, so the 30 s before a SIGKILL pass at once. The processes are real:
 * only children this file starts (`sleep`, node, sh) are ever signalled, and each is checked by its identity (pid,
 * boot, start) before the clean-up at the end. Docker and cgroup files are fakes where a test says so.
 *
 * KIT_BROKER_IDLE_SCRIPT can name another copy (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_BROKER_IDLE_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-idle.mjs')
const LEDGER = join(REPO, 'kit', 'core', '.saen', 'run-ledger.mjs')
const MIN = 60_000

const scratch = []
const started = [] // identities of every process this file started, for the clean-up
let idle
let ledger
beforeAll(async () => {
  ledger = await import(pathToFileURL(LEDGER).href)
  idle = await import(pathToFileURL(SCRIPT).href)
})
afterAll(() => {
  for (const one of started) {
    const now = ledger.identity(one.pid)
    if (now.is === 'running' && now.start === one.start && now.bootId === one.bootId) {
      try { process.kill(one.pid, 'SIGKILL') } catch { /* gone */ }
    }
  }
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, what, limit = 10_000) {
  const end = Date.now() + limit
  for (;;) {
    if (await test()) return
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await sleep(20)
  }
}
function newState() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-broker-idle-')))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  const state = join(d, 'state')
  for (const f of [state, join(state, 'leases'), join(state, 'progress')]) mkdirSync(f, { mode: 0o700 })
  return { dir: d, state }
}
const running = (pid) => ledger.identity(pid).is === 'running'
const identityOf = (pid) => {
  const id = ledger.identity(pid)
  if (id.is !== 'running') throw new Error(`process ${pid} is not running`)
  return id
}

/** Starts a real child and records its identity. detached: it leads its own process group. */
async function child(program, args, { detached = true, stdio = 'ignore', ready = false } = {}) {
  const c = spawn(program, args, { detached, stdio, shell: false })
  c.on('error', () => {})
  if (ready) await new Promise((done) => c.stdout.once('data', done))
  await until(() => running(c.pid), `process ${c.pid}`)
  const id = identityOf(c.pid)
  started.push(id)
  c.ended = new Promise((done) => c.on('exit', (code, signal) => done({ code, signal })))
  return { c, id }
}
const sleeper = (opts) => child('sleep', ['600'], opts)

/** A test system: its own state folder, a test clock, events, stderr lines and signals kept; docker missing unless given. */
function testSystem(s, { start = Date.UTC(2026, 11, 8, 10), exec, readFile, identity, platform } = {}) {
  const t = { now: start, events: [], err: [], signals: [] }
  t.system = {
    ...idle.SYSTEM,
    ...(platform && { platform }),
    stateDir: () => s.state,
    wall: () => t.now,
    sleep: async (ms) => { t.now += ms; await sleep(5) },
    log: (event) => t.events.push(event),
    err: (text) => t.err.push(...text.trimEnd().split('\n')),
    exec: exec ?? (() => ({ why: 'missing' })),
    signal: (pid, name) => { t.signals.push([pid, name, t.now]); return idle.SYSTEM.signal(pid, name) },
    ...(readFile && { readFile }),
    ...(identity && { identity }),
  }
  t.tick = (ms) => { t.now += ms }
  return t
}
/** A lease for a process, written to the state folder (mode 0600) as broker.mjs writes it. */
function leaseFor(s, t, id, cls = 'builder', extra = {}) {
  const lease = {
    id: randomUUID(), pid: id.pid, bootId: id.bootId, start: id.start, class: cls, what: `idle test ${cls}`,
    cpu: { min: 1, max: 1, grant: 1 }, mem: { min: 1, max: 1, grant: 1 }, since: t.now, repo: 'test-repo',
    ...extra, // pgid and pgidStart: the command's own group, as broker.mjs run records it (M2)
  }
  writeFileSync(join(s.state, 'leases', `${lease.id}.json`), JSON.stringify(lease), { mode: 0o600 })
  return lease
}
const leaseFile = (s, lease) => join(s.state, 'leases', `${lease.id}.json`)
/** readFile that answers the given fake paths and reads every other path for real. */
const fakeFiles = (files) => (path) => {
  if (files.has(path)) return Buffer.from(typeof files.get(path) === 'function' ? files.get(path)() : files.get(path))
  return readFileSync(path)
}
const FAKE_PID = 999_999_001
const fakeLease = (cls, extra = {}) => ({
  id: randomUUID(), pid: FAKE_PID, bootId: 'b', start: '1', class: cls, what: `table ${cls}`, since: Date.UTC(2026, 11, 8, 9),
  cpu: { min: 1, max: 1, grant: 1 }, mem: { min: 1, max: 1, grant: 1 }, repo: 'r', scope: 'user.slice/table-test.scope', ...extra,
})
const fakeIdentity = (pid) => (pid === FAKE_PID ? { is: 'running', pid, bootId: 'b', start: '1', group: 1, uid: process.getuid() } : { is: 'gone' })
const SCOPE_STAT = '/sys/fs/cgroup/user.slice/table-test.scope/cpu.stat'
const cpuStat = (seconds) => `usage_usec ${Math.round(seconds * 1e6)}\nuser_usec 0\nsystem_usec 0\n`

// ── DW-1: idleOf ─────────────────────────────────────────────────────────────

describe('story 106.3, DW-1: idleOf counts CPU, progress and output', () => {
  it('returns {idleS, cpuS, progressAgeS}; a sleeping process grows idle by the test clock; state kept 0600', async () => {
    const s = newState()
    const t = testSystem(s)
    const { id } = await sleeper()
    const lease = leaseFor(s, t, id)
    const first = idle.idleOf(lease, t.system)
    expect(Object.keys(first).sort()).toEqual(['cpuS', 'idleS', 'progressAgeS'])
    expect(first.idleS).toBe(0)
    expect(first.progressAgeS).toBeNull()
    expect(first.cpuS).toBeGreaterThanOrEqual(0)
    t.tick(5 * MIN)
    expect(idle.idleOf(lease, t.system).idleS).toBe(300)
    const kept = join(s.state, 'idle', `${lease.id}.json`)
    expect(statSync(kept).mode & 0o777).toBe(0o600)
    expect(statSync(join(s.state, 'idle')).mode & 0o777).toBe(0o700)
  })

  it('a change of the progress file resets idle; progressAgeS is its age', async () => {
    const s = newState()
    const t = testSystem(s, { start: Date.now() })
    const { id } = await sleeper()
    const lease = leaseFor(s, t, id)
    idle.idleOf(lease, t.system)
    t.tick(3 * MIN)
    const progress = join(s.state, 'progress', `${lease.id}.txt`)
    writeFileSync(progress, 'step 1\n', { mode: 0o600 })
    const got = idle.idleOf(lease, t.system)
    expect(got.idleS).toBe(0)
    expect(got.progressAgeS).toBeGreaterThanOrEqual(3 * 60 - 1)
    t.tick(2 * MIN)
    expect(idle.idleOf(lease, t.system).idleS).toBe(120)
  })

  it('the size of a regular stdout file changing (written by another process) resets idle', async () => {
    const s = newState()
    const t = testSystem(s)
    const out = join(s.dir, 'out.log')
    const fd = openSync(out, 'a', 0o600)
    const { id } = await sleeper({ stdio: ['ignore', fd, fd] })
    const lease = leaseFor(s, t, id)
    idle.idleOf(lease, t.system)
    for (let i = 0; i < 3; i += 1) {
      t.tick(MIN)
      appendFileSync(out, 'a line\n')
      expect(idle.idleOf(lease, t.system).idleS).toBe(0)
    }
    t.tick(2 * MIN)
    expect(idle.idleOf(lease, t.system).idleS).toBe(120)
  })

  it('break-it: output only to a pipe counts through wchar; never idle while it writes', async () => {
    const s = newState()
    const t = testSystem(s)
    const { c, id } = await child(process.execPath, ['-e', "process.stdout.write('r');setInterval(()=>process.stdout.write('x'.repeat(64)),50)"], { stdio: ['ignore', 'pipe', 'ignore'], ready: true })
    c.stdout.on('data', () => {})
    const lease = leaseFor(s, t, id)
    idle.idleOf(lease, t.system)
    for (let i = 0; i < 4; i += 1) {
      t.tick(MIN)
      await sleep(250)
      expect(idle.idleOf(lease, t.system).idleS).toBe(0)
    }
    expect(idle.review({ leases: [lease] }, { broker: { idle: { reportMin: 1, stopMin: 2 } } }, t.system)).toEqual([])
  })

  it('CPU from the scope cpu.stat; growth below 1 CPU-second between readings is not activity, 1 or more is', () => {
    const s = newState()
    let cpu = 10
    const t = testSystem(s, { readFile: fakeFiles(new Map([[SCOPE_STAT, () => cpuStat(cpu)]])), identity: fakeIdentity })
    const lease = fakeLease('builder')
    expect(idle.idleOf(lease, t.system).cpuS).toBe(10)
    for (let i = 1; i <= 3; i += 1) {
      t.tick(MIN)
      cpu += 0.5
      expect(idle.idleOf(lease, t.system).idleS).toBe(i * 60)
    }
    t.tick(MIN)
    cpu += 1 // 1 CPU-second between two readings
    expect(idle.idleOf(lease, t.system).idleS).toBe(0)
  })

  it('break-it: a slow run using CPU for 45 minutes is never idle and never stopped', () => {
    const s = newState()
    let cpu = 0
    const t = testSystem(s, { readFile: fakeFiles(new Map([[SCOPE_STAT, () => cpuStat(cpu)]])), identity: fakeIdentity })
    const lease = fakeLease('builder', { since: t.now })
    for (let m = 0; m <= 45; m += 5) {
      expect(idle.review({ leases: [lease] }, {}, t.system)).toEqual([])
      t.tick(5 * MIN)
      cpu += 30
    }
  })

  it('break-it: CPU of containers labelled saen.lease or saen.stack of the held stack counts (daemon-side work)', () => {
    const s = newState()
    const ids = { a: 'a'.repeat(64), b: 'b'.repeat(64) }
    const calls = []
    let work = 5
    const exec = (program, args) => {
      calls.push([program, ...args])
      const label = args[args.indexOf('--filter') + 1]
      return { status: 0, text: label.startsWith('label=saen.lease=') ? `${ids.a}\n` : label === 'label=saen.stack=3' ? `${ids.b}\n${ids.a}\n` : '' }
    }
    const files = new Map([
      [SCOPE_STAT, cpuStat(2)],
      [`/sys/fs/cgroup/system.slice/docker-${ids.a}.scope/cpu.stat`, () => cpuStat(work)],
      [`/sys/fs/cgroup/system.slice/docker-${ids.b}.scope/cpu.stat`, cpuStat(1)],
    ])
    const t = testSystem(s, { exec, readFile: fakeFiles(files), identity: fakeIdentity })
    const lease = fakeLease('builder', { stack: 3 })
    expect(idle.idleOf(lease, t.system).cpuS).toBe(8) // scope 2 + a 5 + b 1, a counted once
    expect(calls).toContainEqual(['docker', 'ps', '--no-trunc', '--filter', `label=saen.lease=${lease.id}`, '--format', '{{.ID}}'])
    expect(calls).toContainEqual(['docker', 'ps', '--no-trunc', '--filter', 'label=saen.stack=3', '--format', '{{.ID}}'])
    for (let i = 0; i < 3; i += 1) {
      t.tick(10 * MIN)
      work += 2 // a database reset in the held stack
      expect(idle.idleOf(lease, t.system).idleS).toBe(0)
    }
    expect(t.err).toEqual([])
  })

  it('no docker, or no cgroup file for a container: the tree only, one stderr line once', async () => {
    for (const exec of [() => ({ why: 'missing' }), () => ({ status: 0, text: `${'c'.repeat(64)}\n` })]) {
      const s = newState()
      const t = testSystem(s, { exec })
      const { id } = await sleeper()
      const lease = leaseFor(s, t, id)
      expect(idle.idleOf(lease, t.system).cpuS).toBeGreaterThanOrEqual(0)
      t.tick(MIN)
      idle.idleOf(lease, t.system)
      expect(t.err).toHaveLength(1)
      expect(t.err[0]).toMatch(/^broker: .*rule 6 counts the lease's processes only/)
    }
  })

  it('break-it: idle/<lease>.json that is a link, too open, in the future or 1970 is ignored and counted from now', async () => {
    const s = newState()
    const { id } = await sleeper()
    for (const kind of ['link', 'mode', 'future', '1970']) {
      const t = testSystem(s)
      const lease = leaseFor(s, t, id)
      const folder = join(s.state, 'idle')
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      const path = join(folder, `${lease.id}.json`)
      const old = { activeAt: t.now - 120 * MIN, cpuS: 0, at: t.now - MIN }
      if (kind === 'link') {
        writeFileSync(join(s.dir, `elsewhere-${lease.id}`), JSON.stringify(old), { mode: 0o600 })
        symlinkSync(join(s.dir, `elsewhere-${lease.id}`), path)
      } else if (kind === 'mode') {
        writeFileSync(path, JSON.stringify(old), { mode: 0o644 })
        chmodSync(path, 0o644)
      } else {
        writeFileSync(path, JSON.stringify({ ...old, activeAt: kind === 'future' ? t.now + 60 * MIN : 0 }), { mode: 0o600 })
      }
      expect(idle.idleOf(lease, t.system).idleS, kind).toBe(0)
    }
  })
})

// ── DW-2: review ─────────────────────────────────────────────────────────────

describe('story 106.3, DW-2: review decides report, stop and wall', () => {
  /** A system where the lease has been idle `m` minutes: idle/<lease>.json seeded, the scope CPU never grows. */
  function idleFor(m, cls, platform, extra = {}) {
    const s = newState()
    const t = testSystem(s, { readFile: fakeFiles(new Map([[SCOPE_STAT, cpuStat(1)]])), identity: fakeIdentity, platform })
    const lease = fakeLease(cls, extra)
    idle.idleOf(lease, t.system)
    t.tick(m * MIN)
    return { t, lease }
  }
  const why = (m) => `idle ${m} min: no CPU, progress or output`
  const TABLE = [
    ['builder', 14, []], ['builder', 16, ['report']], ['builder', 31, ['stop']],
    ['nightly', 14, []], ['nightly', 16, ['report']], ['nightly', 31, ['stop']],
    ['final', 14, []], ['final', 16, ['report']], ['final', 31, ['report']],
    ['release', 14, []], ['release', 16, ['report']], ['release', 31, ['report']],
  ]
  it.each(TABLE)('%s idle %i min with no broker.idle settings (15 and 30): %j', (cls, m, acts) => {
    const { t, lease } = idleFor(m, cls)
    const got = idle.review({ leases: [lease] }, { broker: {} }, t.system)
    expect(got).toEqual(acts.map((act) => ({ lease: lease.id, act, why: why(m) })))
  })

  it('macOS: the builder row at 31 min is a report, not a stop (R29)', () => {
    const { t, lease } = idleFor(31, 'builder', 'darwin')
    expect(idle.review({ leases: [lease] }, {}, t.system)).toEqual([{ lease: lease.id, act: 'report', why: why(31) }])
  })

  it('broker.idle settings are used when given', () => {
    const { t, lease } = idleFor(3, 'builder')
    expect(idle.review({ leases: [lease] }, { broker: { idle: { reportMin: 1, stopMin: 2 } } }, t.system).map((a) => a.act)).toEqual(['stop'])
  })

  it('past broker.maxWall[class]: wall (a report), never a stop, also for a busy run', () => {
    let cpu = 0
    const s = newState()
    const t = testSystem(s, { readFile: fakeFiles(new Map([[SCOPE_STAT, () => cpuStat(cpu)]])), identity: fakeIdentity })
    const lease = fakeLease('builder', { since: t.now - 50 * MIN })
    const settings = { broker: { maxWall: { builder: 45 } } }
    const got = idle.review({ leases: [lease] }, settings, t.system)
    expect(got).toEqual([{ lease: lease.id, act: 'wall', why: expect.stringMatching(/^running 50 min: past broker\.maxWall\.builder \(45 min\)$/) }])
    cpu += 100
    t.tick(MIN)
    expect(idle.review({ leases: [lease] }, settings, t.system).map((a) => a.act)).toEqual(['wall'])
    expect(idle.review({ leases: [lease] }, { broker: { maxWall: { builder: 60 } } }, t.system)).toEqual([])
  })

  it('a lease whose process is gone or another now is left out', () => {
    const { t, lease } = idleFor(31, 'builder')
    expect(idle.review({ leases: [{ ...lease, start: '2' }] }, {}, t.system)).toEqual([])
  })
})

// ── DW-3: stop ───────────────────────────────────────────────────────────────

describe('story 106.3, DW-3: stop', () => {
  it('stops an idle builder: SIGTERM to the group it leads, idle/<lease>.stopped 0600, lease removed, event stop', async () => {
    const s = newState()
    const t = testSystem(s)
    const { c, id } = await sleeper()
    const lease = leaseFor(s, t, id)
    idle.idleOf(lease, t.system)
    t.tick(31 * MIN)
    const got = await idle.stop(lease, t.system)
    expect(got.stopped).toBe(true)
    expect(await c.ended).toEqual({ code: null, signal: 'SIGTERM' })
    expect(t.signals.map(([pid, name]) => [pid, name])).toEqual([[id.pid, 'SIGTERM']])
    const marker = join(s.state, 'idle', `${lease.id}.stopped`)
    expect(statSync(marker).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(marker, 'utf8'))).toMatchObject({ what: lease.what, idleMin: 31 })
    expect(existsSync(leaseFile(s, lease))).toBe(false)
    expect(t.events).toEqual([expect.objectContaining({ type: 'stop', lease: lease.id, class: 'builder', what: lease.what, repo: 'test-repo', reason: expect.stringContaining('idle 31 min') })])
  })

  it('break-it: a final or release run idle for 2 hours is never stopped, even when stop() is called directly', async () => {
    for (const cls of ['final', 'release']) {
      const s = newState()
      const t = testSystem(s)
      const { id } = await sleeper()
      const lease = leaseFor(s, t, id, cls)
      idle.idleOf(lease, t.system)
      t.tick(120 * MIN)
      expect(idle.review({ leases: [lease] }, {}, t.system)).toEqual([{ lease: lease.id, act: 'report', why: 'idle 120 min: no CPU, progress or output' }])
      expect(await idle.stop(lease, t.system)).toEqual({ stopped: false, why: expect.any(String) })
      // the lease file says final, whatever the caller passes
      expect((await idle.stop({ ...lease, class: 'builder' }, t.system)).stopped).toBe(false)
      expect(t.signals).toEqual([])
      expect(running(id.pid)).toBe(true)
      expect(existsSync(leaseFile(s, lease))).toBe(true)
    }
  })

  it('break-it: the pid now belongs to another process (start differs): nothing is signalled', async () => {
    const s = newState()
    const t = testSystem(s)
    const { id } = await sleeper()
    const lease = leaseFor(s, t, { ...id, start: String(Number(id.start) - 7) })
    expect((await idle.stop(lease, t.system)).stopped).toBe(false)
    expect(t.signals).toEqual([])
    expect(running(id.pid)).toBe(true)
  })

  it("break-it: a lease pid in the caller's group, not its leader: only the pid is signalled, never the group", async () => {
    const s = newState()
    const t = testSystem(s)
    const { c, id } = await sleeper({ detached: false })
    const sibling = await sleeper({ detached: false })
    expect(id.group).not.toBe(id.pid)
    const lease = leaseFor(s, t, id)
    expect((await idle.stop(lease, t.system)).stopped).toBe(true)
    expect(await c.ended).toEqual({ code: null, signal: 'SIGTERM' })
    expect(t.signals.map(([pid, name]) => [pid, name])).toEqual([[id.pid, 'SIGTERM']])
    expect(running(sibling.id.pid)).toBe(true)
  })

  it('break-it: a command that ignores SIGTERM gets SIGKILL after 30 s; then the lease is gone', async () => {
    const s = newState()
    const t = testSystem(s)
    const { c, id } = await child(process.execPath, ['-e', "process.on('SIGTERM',()=>{});process.stdout.write('r');setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'ignore'], ready: true })
    const lease = leaseFor(s, t, id)
    const from = t.now
    expect((await idle.stop(lease, t.system)).stopped).toBe(true)
    expect(await c.ended).toEqual({ code: null, signal: 'SIGKILL' })
    const [term, kill] = t.signals
    expect([term[1], kill[1]]).toEqual(['SIGTERM', 'SIGKILL'])
    expect(term[2]).toBe(from)
    expect(kill[2] - term[2]).toBeGreaterThanOrEqual(30_000)
    expect(existsSync(leaseFile(s, lease))).toBe(false)
  })

  it("a lease with a scope: SIGTERM to the processes in the scope's cgroup.procs", async () => {
    const s = newState()
    const inScope = await sleeper()
    const files = new Map([['/sys/fs/cgroup/user.slice/stop-test.scope/cgroup.procs', `${inScope.id.pid}\n`]])
    const t = testSystem(s, { readFile: fakeFiles(files) })
    const owner = await sleeper()
    const lease = leaseFor(s, t, owner.id, 'nightly', { scope: 'user.slice/stop-test.scope' })
    expect((await idle.stop(lease, t.system)).stopped).toBe(true)
    expect(await inScope.c.ended).toEqual({ code: null, signal: 'SIGTERM' })
    expect(t.signals.map(([pid, name]) => [pid, name])).toEqual([[inScope.id.pid, 'SIGTERM']])
  })

  it('macOS: stop refuses (R29)', async () => {
    const s = newState()
    const t = testSystem(s, { platform: 'darwin' })
    const { id } = await sleeper()
    const lease = leaseFor(s, t, id)
    expect((await idle.stop(lease, t.system)).stopped).toBe(false)
    expect(t.signals).toEqual([])
    expect(running(id.pid)).toBe(true)
  })
})

// ── DW-4: real processes, a test clock ───────────────────────────────────────

describe('story 106.3, DW-4: real processes under a test clock (reportMin 1, stopMin 2)', () => {
  it('a sleeping builder is reported then stopped; busy and progress runs never; a sleeping final only reported', async () => {
    const s = newState()
    const t = testSystem(s, { start: Date.now() })
    const settings = { broker: { idle: { reportMin: 1, stopMin: 2 } } }
    const sleepy = await sleeper()
    // two busy threads in one process, so it gains more than 1 CPU-second per tick on a loaded machine too
    const busy = await child(process.execPath, ['-e', "new (require('node:worker_threads').Worker)('for(;;){}',{eval:true});for(;;){}"])
    const writer = await sleeper() // its lease's progress file is written every 30 s of the test clock
    const final = await sleeper()
    const leases = {
      sleepy: leaseFor(s, t, sleepy.id), busy: leaseFor(s, t, busy.id), writer: leaseFor(s, t, writer.id), final: leaseFor(s, t, final.id, 'final'),
    }
    const name = new Map(Object.entries(leases).map(([k, l]) => [l.id, k]))
    const seen = []
    for (let tick = 0; tick <= 5; tick += 1) {
      const actions = idle.review({ leases: Object.values(leases).filter((l) => existsSync(leaseFile(s, l))) }, settings, t.system)
      seen.push([tick * 30, actions.map((a) => `${name.get(a.lease)}:${a.act}`)])
      for (const a of actions.filter((one) => one.act === 'stop')) {
        expect((await idle.stop(Object.values(leases).find((l) => l.id === a.lease), t.system)).stopped).toBe(true)
      }
      t.tick(30_000)
      writeFileSync(join(s.state, 'progress', `${leases.writer.id}.txt`), `tick ${tick}\n`, { mode: 0o600 })
      await sleep(1_300) // real time for the busy run to gain more than 1 CPU-second
    }
    expect(seen).toEqual([
      [0, []], [30, []], [60, ['sleepy:report', 'final:report']], [90, ['sleepy:report', 'final:report']],
      [120, ['sleepy:stop', 'final:report']], [150, ['final:report']],
    ])
    expect(await sleepy.c.ended).toEqual({ code: null, signal: 'SIGTERM' })
    expect(existsSync(leaseFile(s, leases.sleepy))).toBe(false)
    expect(t.events.filter((e) => e.type === 'stop').map((e) => e.lease)).toEqual([leases.sleepy.id])
    for (const k of ['busy', 'writer', 'final']) expect(running(leases[k].pid), k).toBe(true)
    expect(existsSync(leaseFile(s, leases.final))).toBe(true)
  }, 30_000)
})

// ── gate 1, R47: watchOwn ───────────────────────────────────────────────────

describe('gate 1 R47: watchOwn, rule 6 on the caller\'s own lease', () => {
  const settings = { broker: { idle: { reportMin: 1, stopMin: 2 } } }
  /** A stand-in for `broker.mjs run`: a shell that waits for its `sleep` child; the test system's pid is the shell's. */
  async function ownRun(s, cls) {
    const t = testSystem(s, { start: Date.now() })
    const own = await child('sh', ['-c', 'sleep 600; echo done'], { detached: false })
    await until(() => spawnSync('pgrep', ['-P', String(own.id.pid)]).status === 0, 'its sleep')
    const sleepPid = Number(spawnSync('pgrep', ['-P', String(own.id.pid)], { encoding: 'utf8' }).stdout.trim())
    started.push(identityOf(sleepPid))
    t.system.pid = own.id.pid
    t.timers = []
    t.system.every = (ms, fn) => (t.timers.push({ ms, fn }), () => t.timers.push('ended'))
    const lease = leaseFor(s, t, own.id, cls)
    return { t, own, sleepPid, lease }
  }
  /** Moves the test clock 30 s and runs one pass of the timer. */
  const step = async (t) => { t.tick(30_000); t.timers[0].fn(); await sleep(100) }
  const said = (t) => t.err.filter((one) => one.startsWith('broker: rule 6: ')) // beside the one docker line
  const line = (cls, m) => `broker: rule 6: ${cls} 'idle test ${cls}' idle ${m} min: no CPU, progress or output`

  it('a sleeping builder: one report at reportMin, then at stopMin its command gets SIGTERM, never the caller', async () => {
    const s = newState()
    const { t, own, sleepPid, lease } = await ownRun(s, 'builder')
    const w = idle.watchOwn(lease, settings, t.system)
    expect(t.timers[0].ms).toBe(60_000) // a pass at once, then one a minute
    for (let at = 0; at < 3; at += 1) await step(t) // 30, 60, 90 s
    expect(said(t)).toEqual([line('builder', 1)]) // once, though two passes saw it (R38)
    expect(running(sleepPid)).toBe(true)
    await step(t) // 120 s: stopMin
    expect(await own.c.ended).toEqual({ code: 0, signal: null }) // its shell went on after the sleep ended
    expect(t.signals.map(([pid, name]) => [pid, name])).toEqual([[sleepPid, 'SIGTERM']])
    await until(() => t.events.some((e) => e.type === 'stop'), 'the stop event')
    expect(existsSync(join(s.state, 'idle', `${lease.id}.stopped`))).toBe(true)
    expect(existsSync(leaseFile(s, lease))).toBe(false)
    expect(said(t)).toEqual([line('builder', 1)])
    w.stop()
    expect(t.timers.at(-1)).toBe('ended')
  }, 30_000)

  it('a sleeping final: reported at both marks, once each, never stopped; stop() ends the timer and the passes', async () => {
    const s = newState()
    const { t, sleepPid, lease } = await ownRun(s, 'final')
    const w = idle.watchOwn(lease, settings, t.system)
    for (let at = 0; at < 6; at += 1) await step(t) // to 180 s
    expect(said(t)).toEqual([line('final', 1), line('final', 2)])
    expect(t.signals).toEqual([])
    expect(running(sleepPid)).toBe(true)
    expect(existsSync(leaseFile(s, lease))).toBe(true)
    w.stop()
    t.tick(60 * 60_000)
    t.timers[0].fn()
    await sleep(100)
    expect(said(t)).toHaveLength(2)
  }, 30_000)

  it('another process\'s lease, or not a lease: nothing is watched', () => {
    const s = newState()
    const t = testSystem(s)
    t.system.every = () => { throw new Error('no timer may start') }
    expect(typeof idle.watchOwn(fakeLease('builder'), settings, t.system).stop).toBe('function')
    expect(typeof idle.watchOwn({ id: 'x' }, settings, t.system).stop).toBe('function')
  })
})

// ── DW-5: reap ───────────────────────────────────────────────────────────────

describe('story 106.3, DW-5: reap at lease end', () => {
  /** A detached sh that starts two sleeps in its group and ends: its leftovers, and its identity as the lease had it. */
  async function leftovers() {
    const c = spawn('/bin/sh', ['-c', 'sleep 600 & echo $!; sleep 600 & echo $!; read x'], { detached: true, stdio: ['pipe', 'pipe', 'ignore'] })
    let text = ''
    c.stdout.on('data', (d) => { text += d })
    await until(() => text.split('\n').length >= 3, 'the two sleeps')
    const shell = identityOf(c.pid)
    started.push(shell)
    const kids = text.trim().split('\n').map(Number).map(identityOf)
    started.push(...kids)
    c.stdin.end() // the shell ends; its two sleeps stay in its group
    await until(() => !running(c.pid), 'the shell to end')
    return { shell, kids }
  }

  it('SIGTERM to what is left in the recorded pgid group; event reap with the count', async () => {
    const s = newState()
    const t = testSystem(s)
    const { shell, kids } = await leftovers()
    const lease = leaseFor(s, t, identityOf(process.pid), 'builder', { pgid: shell.pid, pgidStart: shell.start })
    expect((await idle.reap(lease, t.system)).reaped).toBe(2)
    await until(() => kids.every((k) => !running(k.pid)), 'the leftovers to end')
    expect(t.signals.map(([pid, name]) => [pid, name]).sort()).toEqual(kids.map((k) => [k.pid, 'SIGTERM']).sort())
    expect(t.events).toEqual([expect.objectContaining({ type: 'reap', lease: lease.id, class: 'builder', count: 2 })])
  })

  it('any class: a final lease is reaped at its end too', async () => {
    const s = newState()
    const t = testSystem(s)
    const { shell, kids } = await leftovers()
    expect((await idle.reap(leaseFor(s, t, identityOf(process.pid), 'final', { pgid: shell.pid, pgidStart: shell.start }), t.system)).reaped).toBe(2)
    await until(() => kids.every((k) => !running(k.pid)), 'the leftovers to end')
  })

  it('what ignores SIGTERM gets SIGKILL after 30 s', async () => {
    const s = newState()
    const t = testSystem(s)
    const { c, id } = await child(process.execPath, ['-e', "process.on('SIGTERM',()=>{});process.stdout.write('r');setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'ignore'], ready: true })
    const lease = leaseFor(s, t, identityOf(process.pid), 'release', { pgid: id.pid, pgidStart: id.start })
    await idle.reap(lease, t.system)
    expect(await c.ended).toEqual({ code: null, signal: 'SIGKILL' })
    const [term, kill] = t.signals
    expect(kill[2] - term[2]).toBeGreaterThanOrEqual(30_000)
  })

  it('a lease with a scope: what is left in it', async () => {
    const s = newState()
    const left = await sleeper()
    const t = testSystem(s, { readFile: fakeFiles(new Map([['/sys/fs/cgroup/user.slice/reap-test.scope/cgroup.procs', `${left.id.pid}\n`]])) })
    const owner = await sleeper({ detached: false })
    const lease = leaseFor(s, t, owner.id, 'builder', { scope: 'user.slice/reap-test.scope' })
    expect((await idle.reap(lease, t.system)).reaped).toBe(1)
    expect(await left.c.ended).toEqual({ code: null, signal: 'SIGTERM' })
    expect(running(owner.id.pid)).toBe(true)
  })

  it('break-it: the recorded pgid now leads another process (identity differs): nothing is reaped', async () => {
    const s = newState()
    const t = testSystem(s)
    const { id } = await sleeper()
    const lease = leaseFor(s, t, identityOf(process.pid), 'builder', { pgid: id.pid, pgidStart: String(Number(id.start) - 3) })
    expect((await idle.reap(lease, t.system)).reaped).toBe(0)
    expect(t.signals).toEqual([])
    expect(running(id.pid)).toBe(true)
  })

  it('PR review A M2 break-it: a pgid that is the lease\'s own process (the group the broker was started in) reaps nothing', async () => {
    const s = newState()
    const t = testSystem(s)
    const { id } = await sleeper()
    const lease = leaseFor(s, t, id, 'builder', { pgid: id.pid, pgidStart: id.start })
    expect(await idle.reap(lease, t.system)).toEqual({ reaped: 0, why: 'the lease names no group of its command' })
    expect(t.signals).toEqual([])
    expect(running(id.pid)).toBe(true)
  })

  it('a lease with neither a scope nor a pgid reaps nothing', async () => {
    const s = newState()
    const t = testSystem(s)
    const { id } = await sleeper({ detached: false })
    const lease = leaseFor(s, t, id)
    expect(lease.pgid).toBeUndefined()
    expect((await idle.reap(lease, t.system)).reaped).toBe(0)
    expect(t.signals).toEqual([])
    expect(running(id.pid)).toBe(true)
  })

  it('no process is chosen by its name: the file names no browser and no pkill or killall', () => {
    const text = readFileSync(SCRIPT, 'utf8').toLowerCase()
    for (const word of ['chrome', 'firefox', 'pkill', 'killall']) expect(text, word).not.toContain(word)
    expect(text).not.toMatch(/process\.kill\(/) // every signal goes through system.signal, one PID at a time
  })
})

// ── DW-6: conventions ────────────────────────────────────────────────────────

describe('story 106.3, DW-6: script conventions', () => {
  it('importing runs nothing: no output, no file in the state folder', () => {
    const s = newState()
    const ran = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`], {
      env: { ...process.env, SAEN_STATE_DIR: s.state }, encoding: 'utf8', timeout: 20_000,
    })
    expect([ran.status, ran.stdout, ran.stderr]).toEqual([0, '', ''])
    expect(readdirSync(s.state).sort()).toEqual(['leases', 'progress'])
  })

  it('a frozen SYSTEM and the four exports', () => {
    expect(Object.isFrozen(idle.SYSTEM)).toBe(true)
    for (const fn of ['idleOf', 'review', 'stop', 'reap']) expect(typeof idle[fn], fn).toBe('function')
  })

  it('no actions on a system other than Linux or macOS; stop and reap do nothing there', async () => {
    const s = newState()
    const t = testSystem(s, { readFile: fakeFiles(new Map([[SCOPE_STAT, cpuStat(1)]])), identity: fakeIdentity, platform: 'win32' })
    const lease = fakeLease('builder', { since: t.now - 600 * MIN })
    idle.idleOf(lease, t.system)
    t.tick(120 * MIN)
    expect(idle.review({ leases: [lease] }, { broker: { maxWall: { builder: 1 } } }, t.system)).toEqual([])
    expect((await idle.stop(lease, t.system)).stopped).toBe(false)
    expect((await idle.reap(lease, t.system)).reaped).toBe(0)
    expect(t.signals).toEqual([])
  })

  it('at most 500 lines and 40,960 bytes', () => {
    const buf = readFileSync(SCRIPT)
    expect(buf.length).toBeLessThanOrEqual(40_960)
    expect(buf.toString().split('\n').length - 1).toBeLessThanOrEqual(500)
  })
})

describe('PR review A H2: a reading by status or the watchman is never the run\'s activity', () => {
  const [BROKER, CMD] = [999_999_101, 999_999_102]
  /** A fake /proc: the broker (the lease's process, writing its lease and idle files) and its quiet command, which
   * leads its own group (M2). Each reading of the broker's io shows more bytes written. */
  function world() {
    const s = newState()
    let brokerWrote = 1_000
    const stat = (pid, ppid, pgrp) => `${pid} (x) S ${ppid} ${pgrp} 0 0 0 0 0 0 0 0 50 50 0 0 20 0 1 0 100 0 0`
    const files = new Map([
      [`/proc/${BROKER}/stat`, stat(BROKER, 1, BROKER)], [`/proc/${CMD}/stat`, stat(CMD, BROKER, CMD)],
      [`/proc/${BROKER}/io`, () => `wchar: ${(brokerWrote += 4_096)}\n`], [`/proc/${CMD}/io`, 'wchar: 10\n'],
    ])
    const ids = { [BROKER]: { start: '1', group: BROKER }, [CMD]: { start: '2', group: CMD }, 4242: { start: '3', group: 4242 } }
    const identity = (pid) => (ids[pid] ? { is: 'running', pid, bootId: 'b', ...ids[pid], uid: process.getuid() } : { is: 'gone' })
    const own = testSystem(s, { readFile: fakeFiles(files), identity, platform: 'linux' })
    Object.assign(own.system, { pid: BROKER, readDir: (path) => (path === '/proc' ? [String(BROKER), String(CMD)] : []), readLink: () => { throw new Error('none') } })
    const other = { ...own.system, pid: 4242, wall: () => own.now }
    const lease = { id: randomUUID(), pid: BROKER, bootId: 'b', start: '1', class: 'builder', what: 'h2', since: own.now, cpu: { min: 1, max: 1, grant: 1 }, mem: { min: 1, max: 1, grant: 1 }, pgid: CMD, pgidStart: '2' }
    writeFileSync(join(s.state, 'leases', `${lease.id}.json`), JSON.stringify(lease), { mode: 0o600 })
    return { s, own, other, lease }
  }
  const settings = { broker: { idle: { reportMin: 15, stopMin: 30 } } }

  it('the own watch and the watchman read in turn every minute: the quiet run is stopped at stopMin all the same', () => {
    const { own, other, lease } = world()
    idle.idleOf(lease, own.system)
    let actions = []
    for (let minute = 1; minute <= 31; minute += 1) {
      own.tick(30_000)
      idle.review({ leases: [lease] }, settings, other) // the watchman: a pass between two own readings
      own.tick(30_000)
      actions = idle.review({ leases: [lease] }, settings, own.system)
    }
    expect(actions).toEqual([{ lease: lease.id, act: 'stop', why: 'idle 31 min: no CPU, progress or output' }])
  })

  it('status reads without writing idle/<lease>.json', () => {
    const { s, own, other, lease } = world()
    idle.idleOf(lease, own.system)
    const kept = join(s.state, 'idle', `${lease.id}.json`)
    const before = readFileSync(kept, 'utf8')
    own.tick(16 * MIN)
    expect(idle.review({ leases: [lease], readOnly: true }, settings, other)).toEqual([{ lease: lease.id, act: 'report', why: 'idle 16 min: no CPU, progress or output' }])
    expect(readFileSync(kept, 'utf8')).toBe(before)
  })
})

describe('PR review A M4: the own watch counts the held stack\'s containers (R21)', () => {
  it('a lease taken without a stack, whose file now records stack 3: docker is asked for saen.stack=3 too', () => {
    const s = newState()
    const asked = []
    const exec = (program, args) => (asked.push(args.find((one) => one.startsWith('label='))), { status: 0, text: '' })
    const t = testSystem(s, { readFile: fakeFiles(new Map([[SCOPE_STAT, cpuStat(1)]])), identity: fakeIdentity, exec })
    const lease = fakeLease('builder')
    writeFileSync(leaseFile(s, lease), JSON.stringify({ ...lease, stack: 3 }), { mode: 0o600 })
    idle.idleOf(lease, t.system)
    expect(asked).toEqual([`label=saen.lease=${lease.id}`, 'label=saen.stack=3'])
  })
})
