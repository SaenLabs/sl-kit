/**
 * process-kit-watchman-prod.test.mjs — story 118.7: the watchman's rule `prod-touched` (`kit/core/.saen/watchman-prod.mjs`).
 *
 * prod-guard.mjs (story 118.12) is a fake module here, injected through watchman-prod.mjs's SYSTEM with the process,
 * port and container readers, so every case is a pass context of the test's own. One case runs a whole
 * `watchman.mjs pass` from a copy of the watchman's files with a fake prod-guard.mjs beside them and a real child
 * process as the protected item (Linux only: it reads /proc).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import { copyFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const P = await import(join(CORE, 'watchman-prod.mjs'))
const NOW = Date.parse('2026-12-21T12:00:00Z')
const MIN = 60_000
const L1 = '11111111-1111-4111-8111-111111111111'
const L2 = '22222222-2222-4222-8222-222222222222'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  chmodSync(dir, 0o700)
  scratch.push(dir)
  return dir
}
const iso = (ms) => new Date(ms).toISOString()

/** The fake prod guard: machineOf gives `machine` (a function of the call count, or a value). */
const guardOf = (machine) => {
  const g = { calls: [] }
  g.machineOf = (system) => (g.calls.push(system), typeof machine === 'function' ? machine(g.calls.length) : machine)
  g.isProtectedProcess = ({ exe, unit }, m) => m.protected.processes.includes(unit ?? exe)
  g.isProtectedContainer = (name, m) => m.protected.containers.includes(name)
  g.isProtectedPort = (port, m) => m.protected.ports.includes(port)
  return g
}
const OK = (more = {}) => ({ state: 'ok', path: '/etc/saen-kit/machine.json', fromAgentsProtected: true, reserveCpu: 4, reserveMemGb: 8,
  protected: { processes: ['web.service'], containers: [], ports: [], ...more }, reason: null })
const proc = (pid, extra = {}) => ({ pid, ppid: 1, uid: 0, exe: '/usr/bin/web', unit: 'web.service', start: String(1000 + pid), lease: null, ...extra })
const lease = (extra = {}) => ({ id: L1, pid: 700, class: 'builder', what: '7.1-units', since: NOW - 30 * MIN, repo: 'app', worktree: '/work/app', ...extra })

/** A pass context over one state folder; next(o) makes the context of the next pass at o.now. */
function lab(o = {}) {
  const state = temp('kit-wm-prod-')
  const home = temp('kit-wm-prod-home-')
  const l = { state, home, guard: o.guard ?? guardOf(OK()), procs: o.procs ?? [proc(10)], ports: o.ports ?? {}, docker: o.docker ?? [] }
  l.system = {
    guard: () => Promise.resolve(l.guard),
    processes: () => (typeof l.procs === 'function' ? l.procs() : l.procs),
    listening: (pid) => l.ports[pid] ?? [],
    containers: (names) => (l.docker === null ? null : l.docker.filter((one) => names.includes(one.name))),
  }
  const io = {
    readJson: (path, otherwise) => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return otherwise } },
    ownDir: (name, make) => { const dir = join(state, name); if (make) mkdirSync(dir, { recursive: true, mode: 0o700 }); return existsSync(dir) ? dir : null },
    writeOwn: (dir, name, text) => { writeFileSync(join(dir, `.${name}`), text, { mode: 0o600 }); renameSync(join(dir, `.${name}`), join(dir, name)) },
  }
  l.pass = async ({ now = NOW, leases = [], events = [], boot = 'boot-1', dryRun = false } = {}) => {
    const found = []
    const ctx = { now, snap: { leases }, notes: [], checked: new Set(), flags: { dryRun }, me: { bootId: boot }, io,
      system: { stateDir: () => state, home: () => home },
      mods: { log: { SYSTEM: {}, history: () => events } },
      sys: (mod) => ({ ...(mod?.SYSTEM ?? {}), stateDir: () => state }),
      find: (rule, list) => { ctx.checked.add(rule); found.push(...list) } }
    await P.prod(ctx, l.system)
    return { found, notes: ctx.notes, checked: ctx.checked }
  }
  l.file = () => JSON.parse(readFileSync(join(state, 'watchman', 'prod.json'), 'utf8'))
  return l
}

describe('the guard', () => {
  it('no prod-guard.mjs: the note `prod guard not installed`, nothing checked, nothing written', async () => {
    const l = lab()
    l.system.guard = () => Promise.resolve(null)
    const got = await l.pass()
    expect(got.notes).toEqual(['prod-touched: prod guard not installed (no prod-guard.mjs beside watchman.mjs): not checked'])
    expect(got.checked.has('prod-touched')).toBe(false) // an old item stays open: nothing said it is gone
    expect(existsSync(join(l.state, 'watchman', 'prod.json'))).toBe(false)
  })
  it('the real SYSTEM loads prod-guard.mjs by name only when it is beside the file', async () => {
    const loaded = await P.SYSTEM.guard()
    expect(loaded === null || typeof loaded.machineOf === 'function').toBe(true)
    expect(loaded === null).toBe(!existsSync(join(CORE, 'prod-guard.mjs')))
  })
  it('118 fix: an installed copy (watchman-install.mjs COPIES) loads the real prod-guard.mjs beside it', async () => {
    const here = temp('kit-wm-prod-installed-')
    const { COPIES } = await import(join(CORE, 'watchman-install.mjs'))
    expect(COPIES).toContain('prod-guard.mjs')
    for (const file of COPIES) copyFileSync(join(CORE, file), join(here, file))
    const copy = await import(pathToFileURL(join(here, 'watchman-prod.mjs')).href)
    const guard = await copy.SYSTEM.guard()
    expect(guard).not.toBeNull()
    expect(Object.keys(guard).sort()).toEqual(Object.keys(await import(join(CORE, 'prod-guard.mjs'))).sort())
    const machine = guard.machineOf({ machinePaths: () => [join(here, 'no-etc.json')], stateDir: () => temp('kit-wm-prod-installed-state-') })
    expect(machine.state).toBe('none')
  })
  it('machineOf gets its own SYSTEM with the pass\'s state folder and home', async () => {
    const l = lab({ guard: guardOf({ state: 'none', protected: { processes: [], containers: [], ports: [] } }) })
    l.guard.SYSTEM = { own: true }
    const got = await l.pass()
    expect(got.found).toEqual([])
    expect(got.checked.has('prod-touched')).toBe(true)
    expect(l.guard.calls[0].own).toBe(true)
    expect(l.guard.calls[0].stateDir()).toBe(l.state)
    expect(l.guard.calls[0].home()).toBe(l.home)
  })
})

describe('the machine file once seen', () => {
  for (const state of ['missing', 'bad']) {
    it(`${state}: an alarm at every pass until it is cleared`, async () => {
      const l = lab({ guard: guardOf((n) => (n <= 2 ? { state, path: '/etc/saen-kit/machine.json', reason: state === 'bad' ? 'not JSON' : null } : OK())) })
      for (const now of [NOW, NOW + 60 * MIN]) {
        const got = await l.pass({ now })
        expect(got.found).toEqual([{ rule: 'prod-touched', subject: 'machine file',
          action: `the machine file /etc/saen-kit/machine.json was seen and is now ${state}${state === 'bad' ? ' (not JSON)' : ''}: every lease is refused until the owner restores it or clears it` }])
      }
      expect((await l.pass({ now: NOW + 120 * MIN })).found).toEqual([]) // restored: cleared
    })
  }
})

describe('a protected item gone or restarted while leases ran', () => {
  it('restarted (its start changed) while a live lease ran: one finding naming the lease, kept 24 h', async () => {
    const l = lab()
    expect((await l.pass({ leases: [lease()] })).found).toEqual([]) // the first pass only records
    expect(l.file().items).toEqual({ 'process web.service': '10@1010' })
    l.procs = [proc(11)]
    const got = await l.pass({ now: NOW + 5 * MIN, leases: [lease()] })
    expect(got.found).toEqual([{ rule: 'prod-touched', subject: 'process web.service',
      action: `protected process web.service restarted (its start changed) since ${iso(NOW)} while 1 leases ran: builder '7.1-units'` }])
    expect((await l.pass({ now: NOW + 10 * MIN })).found).toHaveLength(1) // reported until 24 h old, with no lease now
    expect((await l.pass({ now: NOW + 5 * MIN + 24 * 60 * MIN })).found).toEqual([])
  })
  it('gone, with a lease that ended in that time (the broker\'s grant and end events): names it', async () => {
    const l = lab()
    await l.pass()
    l.procs = []
    const events = [{ type: 'grant', lease: L2, class: 'final', what: 'full check', time: iso(NOW - 60 * MIN) }, { type: 'end', lease: L2, time: iso(NOW + 2 * MIN) },
      { type: 'grant', lease: 'old', class: 'builder', what: 'old run', time: iso(NOW - 90 * MIN) }, { type: 'end', lease: 'old', time: iso(NOW - 80 * MIN) }]
    const got = await l.pass({ now: NOW + 5 * MIN, events })
    expect(got.found.map((one) => one.action)).toEqual([`protected process web.service is gone since ${iso(NOW)} while 1 leases ran: final 'full check'`])
  })
  it('the oldest process of a unit stands for it: a worker that restarts is no finding', async () => {
    const l = lab({ procs: [proc(10), proc(20, { start: '5000' })] })
    await l.pass({ leases: [lease()] })
    l.procs = [proc(10), proc(21, { start: '6000' })]
    expect((await l.pass({ now: NOW + MIN, leases: [lease()] })).found).toEqual([])
  })
  it('no lease in that time, or a new boot: recorded, not reported', async () => {
    const l = lab()
    await l.pass()
    l.procs = [proc(11)]
    expect((await l.pass({ now: NOW + MIN })).found).toEqual([])
    l.procs = [proc(12)]
    expect((await l.pass({ now: NOW + 2 * MIN, leases: [lease()], boot: 'boot-2' })).found).toEqual([])
    expect(l.file().items).toEqual({ 'process web.service': '12@1012' })
  })
  it('a protected container restarted (its start changed): named; docker that cannot be asked is a note, its items kept', async () => {
    const l = lab({ guard: guardOf(OK({ processes: [], containers: ['db'] })), docker: [{ name: 'db', id: 'c1', started: '2026-12-21T10:00:00Z' }, { name: 'dev-db', id: 'c2', started: 'x' }] })
    await l.pass({ leases: [lease()] })
    expect(l.file().items).toEqual({ 'container db': 'c1@2026-12-21T10:00:00Z' })
    l.docker = null
    const blind = await l.pass({ now: NOW + MIN, leases: [lease()] })
    expect(blind.notes).toEqual(['prod-touched: docker cannot be asked: protected containers are not checked'])
    expect(blind.found).toEqual([])
    expect(l.file().items).toEqual({ 'container db': 'c1@2026-12-21T10:00:00Z' })
    l.docker = [{ name: 'db', id: 'c1', started: '2026-12-21T12:01:30Z' }]
    const got = await l.pass({ now: NOW + 2 * MIN, leases: [lease()] })
    expect(got.found.map((one) => one.subject)).toEqual(['container db'])
  })
  it('processes that cannot be read: a note, and nothing called gone', async () => {
    const l = lab()
    await l.pass()
    l.procs = null
    const got = await l.pass({ now: NOW + MIN, leases: [lease()] })
    expect(got.notes).toEqual(['prod-touched: the processes cannot be read here: protected processes are not checked'])
    expect(got.found).toEqual([])
    expect(l.file().items).toEqual({ 'process web.service': '10@1010' })
  })
  it('--dry-run writes no prod.json', async () => {
    const l = lab()
    await l.pass({ dryRun: true })
    expect(existsSync(join(l.state, 'watchman', 'prod.json'))).toBe(false)
  })
})

describe('a protected port held by a lease\'s process', () => {
  it('a child of the lease, or a process whose SAEN_LEASE names it, listening on a protected port: one finding naming the lease', async () => {
    const procs = [proc(10), { pid: 701, ppid: 700, uid: 1000, exe: '/usr/bin/node', unit: null, start: '1', lease: null },
      { pid: 702, ppid: 701, uid: 1000, exe: '/usr/bin/node', unit: null, start: '2', lease: null },
      { pid: 800, ppid: 1, uid: 1000, exe: '/usr/bin/redis', unit: null, start: '3', lease: L1 }, { pid: 900, ppid: 1, uid: 1000, exe: '/x', unit: null, start: '4', lease: null }]
    const l = lab({ guard: guardOf(OK({ ports: [5432, 6379, 8080] })), procs, ports: { 702: [5432, 3000], 800: [6379], 900: [8080] } })
    const got = await l.pass({ leases: [lease()] })
    expect(got.found).toEqual([
      { rule: 'prod-touched', subject: 'port 5432', action: `protected port 5432 is held by pid 702 of builder '7.1-units' (lease ${L1})` },
      { rule: 'prod-touched', subject: 'port 6379', action: `protected port 6379 is held by pid 800 of builder '7.1-units' (lease ${L1})` },
    ]) // 3000 is not protected; pid 900 belongs to no lease
    l.ports = {}
    expect((await l.pass({ now: NOW + MIN, leases: [lease()] })).found).toEqual([])
  })
  it('no protected port: no process asked', async () => {
    const l = lab()
    let asked = 0
    l.system.listening = () => (asked += 1, [])
    await l.pass({ leases: [lease()] })
    expect(asked).toBe(0)
  })
})

describe('the readers', () => {
  it('unitOf: the last part of the cgroup path when it is a .service', () => {
    expect(P.unitOf('0::/system.slice/nginx.service\n')).toBe('nginx.service')
    expect(P.unitOf('0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-term.scope\n')).toBe(null)
    expect(P.unitOf('12:cpu:/x\n1:name=systemd:/system.slice/db.service\n')).toBe('db.service')
    expect(P.unitOf('')).toBe(null)
  })
  it.runIf(process.platform === 'linux')('processes() on Linux reads this process with its parent, program and start', () => {
    const me = P.SYSTEM.processes().find((one) => one.pid === process.pid)
    expect(me).toMatchObject({ pid: process.pid, ppid: process.ppid, uid: process.getuid(), exe: process.execPath })
    expect(me.start).toMatch(/^\d+$/)
  })
})

describe.runIf(process.platform === 'linux')('a whole watchman.mjs pass (a copy of the files, a fake prod-guard.mjs, a real process)', () => {
  it('the protected process ends while a lease runs: a prod-touched incident of the machine naming the lease', async () => {
    const here = temp('kit-wm-prod-copy-')
    const { COPIES } = await import(join(CORE, 'watchman-install.mjs'))
    for (const file of COPIES) copyFileSync(join(CORE, file), join(here, file))
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' })
    await new Promise((resolve) => setTimeout(resolve, 200))
    writeFileSync(join(here, 'prod-guard.mjs'), [
      'export const SYSTEM = {}',
      `export const machineOf = () => ({ state: 'ok', path: '/x', protected: { processes: ['the child'], containers: [], ports: [] }, reason: null })`,
      `export const isProtectedProcess = ({ pid }) => pid === ${child.pid}`,
      'export const isProtectedContainer = () => false',
      'export const isProtectedPort = () => false', ''].join('\n'))
    const W = await import(pathToFileURL(join(here, 'watchman.mjs')).href)
    const state = temp('kit-wm-prod-state-')
    const home = temp('kit-wm-prod-home-')
    const leased = { id: L1, pid: 900, bootId: 'boot', start: 's900', class: 'builder', what: '7.2-units', since: Date.now() - MIN, repo: 'app', worktree: '/nowhere/app',
      cpu: { min: 1, max: 2, grant: 2 }, mem: { min: 1, max: 2, grant: 2 } }
    const mods = { 'broker.mjs': { snapshot: () => ({ leases: [leased], queue: [], free: { cpu: 4, mem: 4 }, caps: { on: false } }) }, 'broker-log.mjs': { log: () => {}, history: () => [] } }
    const out = []
    const system = { ...W.SYSTEM, platform: 'linux', pid: 4242, cwd: () => '/nowhere/app', home: () => home, stateDir: () => state, out: (t) => out.push(t), err: () => {},
      identity: (pid) => ([4242, 900].includes(pid) ? { is: 'running', pid, bootId: 'boot', start: `s${pid}` } : { is: 'gone' }),
      settings: () => ({ ok: true, settings: { watchman: { enabled: true } } }), module: (name) => Promise.resolve(mods[name] ?? null),
      git: () => ({ ok: false, text: '' }), memory: () => ({ total: 64 * 1024 ** 3, available: 32 * 1024 ** 3 }),
      disk: () => ({ free: 500 * 1024 ** 3, total: 1000 * 1024 ** 3 }), processes: () => [], node: () => ({ status: 0 }) }
    try {
      expect(await W.main(['pass', '--quick'], system)).toBe(0)
      const items = JSON.parse(readFileSync(join(state, 'watchman', 'prod.json'), 'utf8')).items
      expect(Object.values(items)).toEqual([expect.stringMatching(new RegExp(`^${child.pid}@\\d+$`))])
      expect(Object.keys(items)).toEqual([expect.stringMatching(/^process \S/)])
    } finally {
      child.kill('SIGTERM')
    }
    await new Promise((resolve) => child.once('exit', resolve))
    expect(await W.main(['pass', '--quick'], system)).toBe(0)
    const lines = readFileSync(join(state, 'incidents', 'machine.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x))
    expect(lines).toEqual([expect.objectContaining({ rule: 'prod-touched', level: 'owner', state: 'open', subject: expect.stringMatching(/^process \S/),
      action: expect.stringMatching(/is gone since .* while 1 leases ran: builder '7\.2-units'$/) })])
    expect(lstatSync(join(state, 'watchman', 'prod.json')).mode & 0o777).toBe(0o600)
  })
})
