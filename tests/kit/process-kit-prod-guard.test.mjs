/**
 * process-kit-prod-guard.test.mjs — story 118.12: prod is kept safe from dev on a shared box. `kit/core/.saen/prod-guard.mjs`
 * (the machine file, its states, the prod reserve as a term of its own) and the booking paths that count it: broker.mjs
 * (the minimum check, the class range, the empty-machine grant, missing-after-seen refusals, `status`), broker-caps.mjs
 * (classRange, lendRoom and its lent-memory cap), broker-status.mjs (freeOf with prod's own use not busy, agedOf's
 * booking, the status line), broker-stacks.mjs (the stack pool) and full-check.mjs's memory limit (lessProd).
 *
 * The machine file is injected through the system (machinePaths, statMachine, readMachine): no test reads or writes
 * /etc or ~/.config/saen-kit. Each state folder is a new folder under the temporary folder. The machine of the broker
 * tests: 32 CPUs, 128 GB with 64 GB available, the broker's reserve 4 CPUs and 8 GB, live caps off.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const WRAPPER = join(__dirname, '..', 'fixtures', 'kit', 'full-check', 'wrapper.mjs')
const GIB = 1024 ** 3
const ETC = '/fake/etc/saen-kit/machine.json'
const USER = '/fake/home/.config/saen-kit/machine.json'
const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const load = (name) => import(/* @vite-ignore */ pathToFileURL(join(CORE, name)).href)
let PROD, broker, caps, status, stacks
beforeAll(async () => {
  PROD = await load('prod-guard.mjs').catch(() => ({})) // missing on 1.9.6: each test then fails on what it checks
  ;[broker, caps, status, stacks] = await Promise.all(['broker.mjs', 'broker-caps.mjs', 'broker-status.mjs', 'broker-stacks.mjs'].map(load))
})

/** The machine-file readers of a system: files maps a path to { text, uid (0), mode (0o644), link }; null: not there. */
function machineFiles(files) {
  return {
    machinePaths: () => [ETC, USER],
    statMachine: (path) => (files[path] ? { link: files[path].link === true, file: files[path].link !== true, uid: files[path].uid ?? 0, mode: files[path].mode ?? 0o100644, size: Buffer.byteLength(files[path].text) } : null),
    readMachine: (path) => Buffer.from(files[path].text),
  }
}
const machineText = (prod) => JSON.stringify({ prod })
/** The remembered machine file of a test home: always under <home>/.saen-kit (final review #18). */
const memoryIn = (home) => join(home, '.saen-kit', 'check-records', 'prod-machine.json')
const PROD_8 = { reserveCpu: 8, reserveMemGb: 16, protected: { processes: ['/usr/bin/postgres', 'nginx.service'], containers: ['prod-db'], ports: [5432, 443] } }
/** A system with a state folder and the machine file `prod` at `where` (ETC root-owned, USER this user's), or none. */
function guardSystem({ prod, where = ETC, files } = {}) {
  const state = temp('kit-prod-state-')
  const map = files ?? (prod === undefined ? {} : { [where]: { text: typeof prod === 'string' ? prod : machineText(prod), uid: where === ETC ? 0 : process.getuid() } })
  return { state, files: map, system: { uid: process.getuid(), stateDir: () => state, home: () => state, wall: () => Date.parse('2026-12-21T12:00:00Z'), ...machineFiles(map) } }
}

describe('118.12 the machine file: where, whose, what', () => {
  it('none anywhere and never seen: state none, numbers 0, lists empty, nothing remembered (as 1.9.6)', () => {
    const g = guardSystem()
    expect(PROD.machineOf(g.system)).toEqual({ state: 'none', path: null, fromAgentsProtected: false, reserveCpu: 0, reserveMemGb: 0, protected: { processes: [], containers: [], ports: [] }, reason: null })
    expect([existsSync(join(g.state, 'check-records')), existsSync(join(g.state, '.saen-kit'))]).toEqual([false, false])
  })
  it('/etc/saen-kit/machine.json (root-owned) first: ok, protected from agents, its keys read, and remembered', () => {
    const g = guardSystem({ prod: PROD_8, files: { [ETC]: { text: machineText(PROD_8) }, [USER]: { text: machineText({ reserveCpu: 1 }), uid: process.getuid() } } })
    const m = PROD.machineOf(g.system)
    expect(m).toMatchObject({ state: 'ok', path: ETC, fromAgentsProtected: true, reserveCpu: 8, reserveMemGb: 16, reason: null })
    expect(m.protected).toEqual({ processes: ['/usr/bin/postgres', 'nginx.service'], containers: ['prod-db'], ports: [5432, 443] })
    expect(JSON.parse(readFileSync(memoryIn(g.state), 'utf8')).path).toBe(ETC)
  })
  it('else ~/.config/saen-kit/machine.json: ok, said not protected from agents', () => {
    const g = guardSystem({ prod: { reserveCpu: 2 }, where: USER })
    expect(PROD.machineOf(g.system)).toMatchObject({ state: 'ok', path: USER, fromAgentsProtected: false, reserveCpu: 2, reserveMemGb: 0 })
  })
  it('a /etc file not owned by root, a link, a group-writable file, bad JSON, an unknown key: bad, and the other place is not read', () => {
    const user = { text: machineText({ reserveCpu: 1 }), uid: process.getuid() }
    for (const [etc, why] of [[{ uid: process.getuid() }, 'not owned by root'], [{ link: true }, 'link'], [{ mode: 0o100664 }, 'group or others'],
      [{ text: '{' }, 'not JSON'], [{ text: machineText({ reserveCPU: 4 }) }, 'unknown key prod.reserveCPU'], [{ text: machineText({ protected: { port: [1] } }) }, 'unknown key prod.protected.port'],
      [{ text: machineText({ reserveCpu: -1 }) }, 'reserveCpu'], [{ text: machineText({ protected: { ports: [70000] } }) }, 'ports'], [{ text: '{"other":1}' }, 'no `prod`']]) {
      const g = guardSystem({ files: { [ETC]: { text: machineText(PROD_8), ...etc }, [USER]: user } })
      const m = PROD.machineOf(g.system)
      expect(m).toMatchObject({ state: 'bad', path: ETC, reserveCpu: 0, reserveMemGb: 0 })
      expect(m.reason).toContain(why)
      expect(m.reason).toContain('every lease is refused')
    }
  })
  it('a place that cannot be looked at (its folder unreadable) is bad, never "not there"', () => {
    const g = guardSystem()
    const system = { ...g.system, statMachine: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) } }
    expect(PROD.machineOf(system)).toMatchObject({ state: 'bad', path: ETC, reason: expect.stringContaining('cannot be read') })
  })
  it('real files through the default readers: a link is refused; a file others may write is bad', () => {
    const dir = temp('kit-prod-files-')
    const [target, link, loose] = [join(dir, 'target.json'), join(dir, 'link.json'), join(dir, 'loose.json')]
    writeFileSync(target, machineText({ reserveCpu: 1 }), { mode: 0o600 })
    symlinkSync(target, link)
    writeFileSync(loose, machineText({ reserveCpu: 1 }))
    chmodSync(loose, 0o666)
    const sys = (second) => ({ uid: process.getuid(), stateDir: () => temp('kit-prod-state-'), home: () => dir, machinePaths: () => [join(dir, 'no-etc.json'), second] })
    expect(PROD.machineOf(sys(link))).toMatchObject({ state: 'bad', reason: expect.stringContaining('is a link') })
    expect(PROD.machineOf(sys(loose))).toMatchObject({ state: 'bad', reason: expect.stringContaining('group or others') })
    expect(PROD.machineOf(sys(target))).toMatchObject({ state: 'ok', reserveCpu: 1, fromAgentsProtected: false })
  })
  it('no environment override: the module reads no variable but the state folder\'s; the default places are fixed', () => {
    const text = readFileSync(join(CORE, 'prod-guard.mjs'), 'utf8')
    expect([...text.matchAll(/process\.env\.(\w+)/g)].map((m) => m[1])).toEqual(['SAEN_STATE_DIR'])
    expect(PROD.SYSTEM.machinePaths('/h')).toEqual(['/etc/saen-kit/machine.json', '/h/.config/saen-kit/machine.json'])
  })
  it('once seen, missing: every lease refused with the reason until the owner clears it', () => {
    const g = guardSystem({ prod: PROD_8 })
    expect(PROD.machineOf(g.system).state).toBe('ok')
    delete g.files[ETC]
    const m = PROD.machineOf(g.system)
    expect(m).toMatchObject({ state: 'missing', path: ETC, reserveCpu: 0 })
    expect(m.reason).toContain('is missing now: every lease is refused until the owner puts it back')
    expect(PROD.unsure(m)).toBe(true)
    rmSync(memoryIn(g.state)) // the owner clears it
    expect(PROD.machineOf(g.system).state).toBe('none')
  })
  it('the remembered file stays under ~/.saen-kit: a run with another SAEN_STATE_DIR still finds a seen file missing (final review #18)', () => {
    const g = guardSystem({ prod: PROD_8 })
    const other = temp('kit-prod-other-state-')
    expect(PROD.machineOf(g.system).state).toBe('ok')
    delete g.files[ETC]
    const m = PROD.machineOf({ ...g.system, stateDir: () => other })
    expect(m).toMatchObject({ state: 'missing', path: ETC })
    expect(m.reason).toContain(memoryIn(g.state))
    expect([existsSync(join(g.state, 'check-records')), existsSync(join(other, 'check-records'))]).toEqual([false, false])
  })
  it('the interface: protected port, process (path, file name, unit, pid), container; never when not ok', () => {
    const m = PROD.machineOf(guardSystem({ prod: { protected: { processes: ['/usr/bin/postgres', 'redis-server', 'nginx.service', '4242'], containers: ['/prod-db'], ports: [5432] } } }).system)
    expect([PROD.isProtectedPort(5432, m), PROD.isProtectedPort(5433, m)]).toEqual([true, false])
    expect(PROD.isProtectedProcess({ exe: '/usr/bin/postgres' }, m)).toBe(true)
    expect(PROD.isProtectedProcess({ exe: '/usr/local/bin/redis-server (deleted)' }, m)).toBe(true)
    expect(PROD.isProtectedProcess({ exe: '/usr/bin/node', unit: 'nginx.service' }, m)).toBe(true)
    expect(PROD.isProtectedProcess({ exe: '/usr/bin/node', pid: 4242 }, m)).toBe(true)
    expect(PROD.isProtectedProcess({ exe: '/usr/bin/node', unit: 'app.service', pid: 1 }, m)).toBe(false)
    expect([PROD.isProtectedContainer('prod-db', m), PROD.isProtectedContainer('/prod-db', m), PROD.isProtectedContainer('dev-db', m)]).toEqual([true, true, false])
    const none = PROD.machineOf(guardSystem().system)
    expect([PROD.isProtectedPort(5432, none), PROD.isProtectedProcess({ pid: 4242 }, none), PROD.isProtectedContainer('prod-db', none)]).toEqual([false, false, false])
  })
})

describe('118.12 the prod reserve is a term of its own on every booking path', () => {
  const limitsWith = (prod) => ({ cpus: 32, totalGb: 128, maxLoad: 0.9, settings: { broker: { reserveCpu: 4, reserveMemGb: 8 } }, ...PROD.withProd({ reserveCpu: 4, reserveMemGb: 8 }, guardSystem({ prod }).system) })
  it('withProd: the broker reserve and prod\'s beside it (never capped by the quarter rule); the lent cap stays the broker\'s', () => {
    expect(limitsWith({ reserveCpu: 12, reserveMemGb: 40 })).toMatchObject({ reserveCpu: 16, reserveMemGb: 48, lentCapGb: 8, prod: { cpu: 12, memGb: 40 } })
    expect(limitsWith(undefined)).toMatchObject({ reserveCpu: 4, reserveMemGb: 8, lentCapGb: 8, prod: { cpu: 0, memGb: 0 } })
  })
  it('the class range leaves the prod CPUs out', () => {
    const settings = { broker: { reserveCpu: 4 } }
    for (const cls of ['final', 'release', 'builder']) expect(caps.classRange(cls, settings, 32, 20).max).toBeLessThanOrEqual(32 - 4 - 20)
    expect(caps.classRange('final', settings, 32, 8)).toEqual({ min: 4, max: 15 })
  })
  it('the lent room: a borrower never enters the reserve, and the borrowed memory never passes the broker\'s own reserve', () => {
    const limits = limitsWith({ reserveCpu: 8, reserveMemGb: 16 })
    const lender = { id: randomUUID(), class: 'builder', cpu: { min: 1, max: 20, grant: 20 }, mem: { min: 1, max: 40, grant: 40 }, since: 0 }
    const room = caps.lendRoom({ leases: [lender], held: 0, limits, load: 1, memory: { available: 64 * GIB } }, () => ({ cpu: 1, mem: 2 * GIB }))
    expect(room.mem).toBeLessThanOrEqual(limits.lentCapGb) // what lenders may grow back into is the broker's 8 GB, never prod's 16
    expect(room.mem).toBeLessThanOrEqual(64 - limits.reserveMemGb - 6)
    expect(room.cpu).toBeLessThanOrEqual(32 - limits.reserveCpu - 1.25) // the lender counted at 1.25 x its use
  })
  it('the free room counts prod; protected processes\' own use of their reserve is not busy', () => {
    const limits = limitsWith({ reserveCpu: 8, reserveMemGb: 16, protected: { processes: ['/usr/bin/postgres'] } })
    const g = guardSystem()
    let [now, ticks] = [1_000_000, 10_000]
    const stat = () => `500 (postgres) S 1 500 500 0 -1 0 0 0 0 0 ${ticks} 0 0 0 20 0 1 0 777 0 0`
    const system = { ...g.system, platform: 'linux', wall: () => now, loadavg: () => [10, 10, 10], busyCores: () => 10, cpuUse: () => 0, memory: () => ({ total: 128 * GIB, available: 64 * GIB }), memoryUse: () => 0,
      readDir: () => ['500', '600'], readLink: (path) => (path === '/proc/500/exe' ? '/usr/bin/postgres' : '/usr/bin/node'),
      readFile: (path) => Buffer.from(path === '/proc/500/stat' ? stat() : path.endsWith('/stat') ? '600 (node) S 1 600 600 0 -1 0 0 0 0 0 5 0 0 0 20 0 1 0 9 0 0' : '0::/system.slice/x.service\n') }
    expect(status.freeOf([], 0, limits, system)).toMatchObject({ cpu: 32 - 12 - 10, mem: 64 - 24 }) // no pair yet: prod counted busy
    ;[now, ticks] = [now + 10_000, ticks + 3_000] // 3 CPUs over 10 s
    expect(status.freeOf([], 0, limits, system).cpu).toBe(32 - 12 - (10 - 3))
    ;[now, ticks] = [now + 10_000, ticks + 20_000] // 20 CPUs: only its reserve (8) is not busy
    expect(status.freeOf([], 0, limits, system).cpu).toBe(32 - 12 - (10 - 8))
  })
  it('the aged grant\'s booking counts prod', () => {
    const lease = { id: 'l', class: 'builder', cpu: { min: 1, max: 18, grant: 18 }, mem: { grant: 1 }, since: 0 }
    const me = () => ({ id: 'me', class: 'builder', cpu: { min: 4 }, mem: { min: 1 }, headSince: 0 })
    const head = { id: 'me' }
    expect(status.agedOf(me(), head, [lease], { cpu: 0, mem: 30 }, limitsWith(undefined), 10 * 60_000)).toBe(true)
    expect(status.agedOf(me(), head, [lease], { cpu: 0, mem: 30 }, limitsWith({ reserveCpu: 8 }), 10 * 60_000)).toBe(false)
  })
  it('the full check\'s memory limit leaves the prod memory out; a missing or bad machine file stops it', () => {
    expect(PROD.lessProd(128 * GIB, guardSystem({ prod: { reserveMemGb: 16 } }).system)).toBe(112 * GIB)
    expect(PROD.lessProd(128 * GIB, guardSystem().system)).toBe(128 * GIB)
    expect(() => PROD.lessProd(128 * GIB, guardSystem({ prod: '{' }).system)).toThrow(/every lease is refused/)
  })
  it('a full run\'s memory limit is half of what the computer has less prod\'s memory', () => {
    const limit = (machine) => {
      const dir = temp('kit-prod-full-')
      const [repo, state, config] = [join(dir, 'repo'), join(dir, 'state'), join(dir, 'config.json')]
      mkdirSync(join(repo, '.saen'), { recursive: true })
      writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ optIn: { agentLimits: true }, commands: { verifyPr: 'true' } }))
      const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: tmpdir(), SAEN_STATE_DIR: state, SAEN_BROKER: 'off', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
      for (const args of [['init', '-q', '-b', 'main'], ['add', '-A'], ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'one']]) {
        expect(spawnSync('git', args, { cwd: repo, env }).status).toBe(0)
      }
      // a computer of 8 GiB with no cgroup limit, on Linux and macOS alike
      writeFileSync(config, JSON.stringify({ script: join(CORE, 'full-check.mjs'), token: 'kit-prod-full', machine,
        files: { '/proc/meminfo': `MemTotal:       ${8 * 1024 * 1024} kB\n`, '/proc/self/cgroup': '0::/kit-test\n', '/sys/fs/cgroup/kit-test/memory.max': 'max\n' },
        tools: { '/usr/sbin/sysctl -n hw.memsize': `${8 * GIB}\n` } }))
      const run = (command) => spawnSync(process.execPath, [WRAPPER, config, 'kit-prod-full', command], { cwd: repo, env, encoding: 'utf8', timeout: 90_000 })
      const started = run('start')
      expect(run('wait').status, started.stdout + started.stderr).toBe(0)
      // the remembered machine file is the test's own (its home is the test folder), never the real ~/.saen-kit's
      if (machine) expect(existsSync(join(dir, '.saen-kit', 'check-records', 'prod-machine.json'))).toBe(true)
      return /memory limit: .*/.exec(started.stdout)?.[0]
    }
    expect(limit(undefined)).toBe('memory limit: 4.00 GB')
    expect(limit(machineText({ reserveMemGb: 2 }))).toBe('memory limit: 3.00 GB')
  }, 120_000)
  it('the stack pool: free memory less the prod memory reserve', async () => {
    const state = temp('kit-prod-stacks-')
    const worktree = temp('kit-prod-wt-')
    const calls = []
    const pid = process.pid
    const system = { pid, uid: process.getuid(), stateDir: () => state, home: () => state, identity: (p) => ({ is: 'running', pid: p, bootId: 'b', start: `s${p}` }),
      memory: () => ({ total: 64 * GIB, available: 20 * GIB }), wall: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), env: () => ({ PATH: '/usr/bin' }),
      err: () => {}, log: () => {}, worktrees: () => [worktree], run: async (text) => (calls.push(text), 0), ...machineFiles({ [ETC]: { text: machineText({ reserveMemGb: 19 }) } }) }
    mkdirSync(join(state, 'leases'), { mode: 0o700 })
    const id = randomUUID()
    const lease = { id, pid, bootId: 'b', start: `s${pid}`, class: 'builder', what: 'e2e', needs: ['stack'], repo: 'acme/site', worktree, arrival: 1 }
    writeFileSync(join(state, 'leases', `${id}.json`), JSON.stringify(lease), { mode: 0o600 })
    const got = await stacks.take(lease, { commands: { stackUp: 'scripts/stack.sh up {stack}', stackDown: 'scripts/stack.sh down {stack}' }, broker: { reserveMemGb: 0, stacks: {} } }, system)
    expect(got.wait).toMatch(/one more needs 1\.5 GB, 1 GB free$/) // 20 available - 0 - 19 prod
    expect(calls).toEqual([])
  })
})

/** A broker system on the test's clock, `busy` cores busy, live caps off, and the machine file `prod` (or none). */
function brokerLab({ busy = 0, prod, files } = {}) {
  const [here, home] = [temp('kit-prod-here-'), temp('kit-prod-home-')]
  const g = guardSystem({ prod, files })
  const settings = { commands: {}, workers: { max: 4, maxLoad: 0.9 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off', lend: 'off' } }
  const l = { state: g.state, files: g.files, out: '', err: '', busy }
  l.system = {
    ...broker.SYSTEM, cwd: () => home, stateDir: () => g.state, home: () => g.state, cpus: () => 32, loadavg: () => [l.busy, l.busy, l.busy], busyCores: () => l.busy,
    cpuUse: () => 0, memory: () => ({ total: 128 * GIB, available: 64 * GIB }), memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings }), env: () => ({ PATH: '/usr/bin:/bin', HOME: home }),
    here: () => here, repo: () => ({}), loadWatch: () => null, out: (text) => (l.out += text), err: (text) => (l.err += text),
    onSignals: () => () => {}, every: () => () => {}, ...machineFiles(g.files),
  }
  l.acquire = (spec, abort) => broker.acquire({ class: 'builder', what: 'dev run', ...spec, abort }, l.system)
  return l
}

describe('118.12 the broker: leases beside prod', () => {
  it('the first lease on an idle box leaves the prod reserve (CPUs and memory)', async () => {
    const l = brokerLab({ prod: { reserveCpu: 8, reserveMemGb: 16 } })
    const lease = await l.acquire({ cpu: { min: 2, max: 32 }, mem: { min: 2, max: 100 } })
    try {
      expect(lease.cpu.grant).toBe(32 - 4 - 8)
      expect(lease.mem.grant).toBeLessThanOrEqual(64 - 8 - 16)
    } finally { await broker.release(lease.id, l.system) }
  })
  it('the empty-machine grant never takes prod\'s part: busy outside work leaves a big minimum waiting, a small one starts', async () => {
    const l = brokerLab({ busy: 22, prod: { reserveCpu: 8 } })
    const abort = new AbortController()
    let got
    l.acquire({ cpu: { min: 10, max: 10 }, mem: { min: 1, max: 1 } }, abort.signal).then((v) => (got = v), (e) => (got = e))
    await new Promise((r) => setTimeout(r, 1500))
    expect(got).toBeUndefined() // 1.9.6 starts it at its minimum, into prod's 8 CPUs (22 busy + 10 > 32 - 8)
    abort.abort()
    await new Promise((r) => setTimeout(r, 1200))
    expect(got).toBeInstanceOf(Error)
    const small = await l.acquire({ cpu: { min: 2, max: 2 }, mem: { min: 1, max: 1 } })
    expect(small.cpu.grant).toBe(2) // 22 busy + 2 <= 32 - 8
    await broker.release(small.id, l.system)
  })
  it('the minimum check counts prod: a minimum above CPUs - reserve - prod is refused', async () => {
    const l = brokerLab({ prod: { reserveCpu: 8 } })
    await expect(l.acquire({ cpu: { min: 21, max: 21 } })).rejects.toMatchObject({ exit: 2, message: expect.stringContaining('beside the reserve (20 CPUs') })
  })
  it('missing after seen: every lease refused with the reason (exit 3); status says it; the owner clears it', async () => {
    const l = brokerLab({ prod: { reserveCpu: 2 } })
    const first = await l.acquire({ cpu: { min: 1, max: 1 } })
    await broker.release(first.id, l.system)
    delete l.files[ETC]
    await expect(l.acquire({ cpu: { min: 1, max: 1 } })).rejects.toMatchObject({ exit: 3, message: expect.stringContaining('is missing now: every lease is refused') })
    expect(await broker.main(['status'], l.system)).toBe(3)
    expect(l.err).toContain('is missing now')
    rmSync(memoryIn(l.state))
    const again = await l.acquire({ cpu: { min: 1, max: 1 } })
    await broker.release(again.id, l.system)
  })
  it('status: "no prod reserve" when none was seen; with a machine file and caps off, "prod reserve not enforced (caps off)"', async () => {
    const none = brokerLab()
    expect(await broker.main(['status'], none.system)).toBe(0)
    expect(none.out).toContain('prod: no prod reserve\n')
    const off = brokerLab({ prod: PROD_8 })
    expect(await broker.main(['status'], off.system)).toBe(0)
    expect(off.out).toMatch(/^prod: reserve 8 CPUs and 16 GB beside the broker's; 2 processes, 1 containers and 2 ports protected \(\/fake\/etc\/saen-kit\/machine\.json\); prod reserve not enforced \(caps off\)$/m)
    expect(PROD.statusLine({ prod: { machine: PROD.machineOf(guardSystem({ prod: PROD_8, where: USER }).system) } }, { on: true })).toBe(
      "prod: reserve 8 CPUs and 16 GB beside the broker's; 2 processes, 1 containers and 2 ports protected (/fake/home/.config/saen-kit/machine.json; not protected from agents)")
  })
})
