/**
 * process-kit-prod-stops.test.mjs — story 118.12 (with 118.5's free port): no kit action stops, moves or takes prod's
 * processes, containers or ports. Each stop path refuses a protected item: stop-server.mjs, run-ledger.mjs's stop rule
 * (stopMembers), attention.mjs's stray servers, broker-stacks.mjs's stack commands, stack-doctor.mjs and broker-escape.mjs
 * (it never moves a protected process). Lease ports, port blocks and pool-stack ports never include a protected port
 * (broker-ports.mjs). `node .saen/broker.mjs port [--count <n>]` gives free ports outside broker.ports and the ephemeral
 * range, never protected, never listening, with a 60 s claim so concurrent calls get distinct ports.
 *
 * The machine file is injected through the system (machinePaths, statMachine, readMachine): no test reads or writes
 * /etc or ~/.config/saen-kit. State folders are new folders under the temporary folder. Only this test's own `sleep`
 * children are ever signalled.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const ETC = '/fake/etc/saen-kit/machine.json'
const NOW = Date.parse('2026-12-21T12:00:00Z')
const scratch = []
const children = []
afterAll(() => {
  for (const child of children) if (child.exitCode === null && child.signalCode === null) { try { child.kill('SIGKILL') } catch {} } // only our own
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-prod-stops-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const load = (name) => import(/* @vite-ignore */ pathToFileURL(join(CORE, name)).href)
let S, R, A, ST, D, E, P, B
beforeAll(async () => {
  ;[S, R, A, ST, D, E, P, B] = await Promise.all(['stop-server.mjs', 'run-ledger.mjs', 'attention.mjs', 'broker-stacks.mjs', 'stack-doctor.mjs', 'broker-escape.mjs', 'broker-ports.mjs', 'broker.mjs'].map(load))
})
/** The machine-file readers of a system: the root-owned place holds `prod` (a string: the file's text), or nothing. */
const machine = (prod) => ({
  machinePaths: () => [ETC, '/fake/home/.config/saen-kit/machine.json'],
  statMachine: (path) => (path === ETC && prod !== undefined ? { link: false, file: true, uid: 0, mode: 0o100644, size: 10 } : null),
  readMachine: () => Buffer.from(typeof prod === 'string' ? prod : JSON.stringify({ prod })),
})
const PROD = { reserveCpu: 2, reserveMemGb: 4, protected: { processes: ['/usr/bin/postgres'], containers: ['prod-db', '1'], ports: [5432, 443] } }

describe('118.12 stop-server.mjs refuses a protected item', () => {
  const node = (pid, exe = '/usr/bin/node') => ({ pid, parent: 1, group: pid, tty: 0, start: '1', name: 'node', exe })
  const fake = (prod, table = new Map([[321, node(321)], [322, node(322)]])) => {
    const f = { killed: [], out: [], err: [] }
    f.system = { ...S.SYSTEM, kill: (pid) => f.killed.push(pid), out: (t) => f.out.push(t), err: (t) => f.err.push(t), stateDir: () => temp(),
      run: () => ({ status: 0, stdout: '321\n322\n' }), uid: 1000, uidOf: () => 1000, pid: 900, parentOf: () => 1, nameOf: () => 'node',
      tree: () => '/w/repo', cwdOf: () => '/w/repo/app', standing: () => ({ ports: new Set(), unread: [] }), processes: () => table,
      identity: () => ({ is: 'running', bootId: 'b', start: '1' }), readLink: () => '/usr/bin/node', ...machine(prod) }
    return f
  }
  it('a protected port, a protected process, a missing or bad machine file: exit 1, one line, nothing signalled; others are stopped', () => {
    const f = fake(PROD) // the fake works: an unprotected listener is stopped
    expect(S.main(['5000'], f.system)).toBe(0)
    expect(f.killed).toEqual([321, 322])
    const port = fake(PROD)
    expect(S.main(['5432'], port.system)).toBe(1)
    expect(port.err.join('')).toContain('port 5432 is protected (the machine file): nothing stopped')
    const proc = fake(PROD, new Map([[321, node(321, '/usr/bin/postgres')], [322, node(322)]]))
    expect(S.main(['5000'], proc.system)).toBe(1)
    expect(proc.err.join('')).toContain('pid 321 is a protected process (the machine file): nothing stopped')
    const bad = fake('{')
    expect(S.main(['5000'], bad.system)).toBe(1)
    expect(bad.err.join('')).toContain('is not JSON')
    expect([...port.killed, ...proc.killed, ...bad.killed]).toEqual([])
  })
})

describe('118.12 run-ledger.mjs stop rule refuses a group that holds a protected process', () => {
  const group = async () => {
    const child = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
    children.push(child)
    for (let tries = 0; tries < 100; tries += 1) {
      const me = R.identity(child.pid)
      if (me.is === 'running' && me.group === child.pid) return { child, leader: me }
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error('the sleep did not start')
  }
  it.skipIf(process.platform !== 'linux')('protected by its pid: refused, and it still runs; an unprotected one is stopped', async () => {
    const kept = await group()
    const system = { ...R.SYSTEM, stateDir: () => temp(), ...machine({ protected: { processes: [String(kept.child.pid)] } }) }
    const got = await R.stopMembers(kept.leader, { standingServices: [] }, system)
    expect(got).toMatchObject({ is: 'refused', why: 'the group holds a protected process (the machine file)' })
    expect(R.identity(kept.child.pid).is).toBe('running')
    const other = await group()
    expect((await R.stopMembers(other.leader, { standingServices: [] }, system)).is).toBe('stopped')
  })
  it.skipIf(process.platform !== 'linux')('a prod-guard.mjs that is there but fails to load: refused, and it still runs; none beside it: stopped as 1.9.6 (final review #19)', async () => {
    const copy = (guard) => {
      const dir = temp('kit-prod-stops-layout-')
      for (const name of ['run-ledger.mjs', 'opt-in.mjs']) writeFileSync(join(dir, name), readFileSync(join(CORE, name)))
      if (guard !== undefined) writeFileSync(join(dir, 'prod-guard.mjs'), guard)
      return import(pathToFileURL(join(dir, 'run-ledger.mjs')).href)
    }
    for (const broken of ['export const machineOf = (\n', "throw new Error('half written')\n"]) {
      const kept = await group()
      const L = await copy(broken)
      const got = await L.stopMembers(kept.leader, { standingServices: [] }, { ...L.SYSTEM, stateDir: () => temp() })
      expect(got).toMatchObject({ is: 'refused', why: expect.stringContaining('prod-guard.mjs is there and cannot be loaded') })
      expect(R.identity(kept.child.pid).is).toBe('running')
    }
    const other = await group()
    const old = await copy()
    expect((await old.stopMembers(other.leader, { standingServices: [] }, { ...old.SYSTEM, stateDir: () => temp() })).is).toBe('stopped')
  })
  it('a missing or bad machine file once seen: refused', async () => {
    const leader = { pid: 2 ** 22 - 3, bootId: 'b', start: 's', group: 2 ** 22 - 3 }
    const got = await R.stopMembers(leader, { standingServices: [] }, { ...R.SYSTEM, stateDir: () => temp(), ...machine('[]') })
    expect(got).toMatchObject({ is: 'refused', why: expect.stringContaining('has no `prod` object') })
  })
})

describe('118.12 attention.mjs: a protected port or process is never a stray server', () => {
  it('only the unprotected old server is listed', async () => {
    const state = temp()
    mkdirSync(join(state, 'leases'), { mode: 0o700 })
    const server = (pid, port, exe) => ({ pid, port, cwd: '/nowhere/wt/x', ageS: 31 * 60, pgrp: pid, exe })
    const scanned = [server(77, 5000, '/usr/bin/node'), server(78, 5432, '/usr/bin/node'), server(79, 6000, '/usr/bin/postgres')]
    const system = {
      platform: 'linux', pid: 4242, uid: process.getuid(), home: () => state, stateDir: () => state, cpus: () => 32, tmpdir: () => '/nowhere-tmp',
      out: () => {}, err: () => {}, listeners: () => scanned,
      processTable: () => new Map(scanned.map((s) => [s.pid, { pid: s.pid, parent: 1, group: s.pgrp, tty: 0, start: 's1', name: 'x', exe: s.exe }])),
      git: (top, args) => (args[0] === 'worktree' ? { ok: true, text: 'worktree /nowhere/wt\n' } : { ok: false, text: '' }),
      settings: () => ({ ok: true, settings: { standingServices: [] } }), ...machine(PROD),
    }
    const snap = { leases: [], queue: [], free: { cpu: 0 } }
    const ctx = { system, snap, now: NOW, flags: {}, findings: [], mods: { broker: { snapshot: () => snap } }, repoSettings: () => ({ standingServices: [] }),
      io: { ownDir: () => { mkdirSync(join(state, 'watchman'), { recursive: true, mode: 0o700 }); return join(state, 'watchman') }, writeOwn: (dir, name, text) => { writeFileSync(join(dir, '.d'), text); renameSync(join(dir, '.d'), join(dir, name)) } } }
    await A.attention(ctx, new Map([['app', new Set(['/nowhere/app'])]]))
    const dir = join(state, 'check-records', 'attention', 'app')
    const lines = readdirSync(dir).filter((n) => n.endsWith('.jsonl')).flatMap((n) => readFileSync(join(dir, n), 'utf8').trim().split('\n').map((l) => JSON.parse(l)))
    expect(lines.filter((l) => l.reason === 'stray-server').map((l) => l.what)).toEqual([expect.stringContaining('port 5000 (pid 77)')])
  })
})

describe('118.12 broker-stacks.mjs: a stack named as a protected container is never started or stopped', () => {
  it('stackUp is not run for stack 1 when `1` is a protected container', async () => {
    const [state, worktree] = [temp(), temp()]
    const calls = []
    const system = { pid: process.pid, uid: process.getuid(), stateDir: () => state, home: () => state, identity: (p) => ({ is: 'running', pid: p, bootId: 'b', start: `s${p}` }),
      memory: () => ({ total: 64 * 1024 ** 3, available: 40 * 1024 ** 3 }), wall: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), env: () => ({ PATH: '/usr/bin' }),
      err: () => {}, log: () => {}, worktrees: () => [worktree], run: async (text) => (calls.push(text), 0), startLimitMs: 60_000, ...machine(PROD) }
    mkdirSync(join(state, 'leases'), { mode: 0o700 })
    const id = randomUUID()
    const lease = { id, pid: process.pid, bootId: 'b', start: `s${process.pid}`, class: 'builder', what: 'e2e', needs: ['stack'], repo: 'acme/site', worktree, arrival: 1 }
    writeFileSync(join(state, 'leases', `${id}.json`), JSON.stringify(lease), { mode: 0o600 })
    await expect(ST.take(lease, { commands: { stackUp: 'scripts/stack.sh up {stack}', stackDown: 'scripts/stack.sh down {stack}' }, broker: { reserveMemGb: 0, stacks: {} } }, system)).rejects.toThrow(/could not start/)
    expect(calls).toEqual([])
  })
})

describe('118.12 stack-doctor.mjs: never for a protected container, nor with the machine file unsure; the hook gets the lists', () => {
  const fake = (prod, stackName = 'prod-db') => {
    const s = { out: '', err: '', spawns: [] }
    s.system = { platform: 'linux', cwd: () => '/work/repo', env: () => ({ PATH: '/usr/bin', SAEN_PROTECTED_PORTS: '1' }), out: (t) => { s.out += t }, err: (t) => { s.err += t },
      repo: () => ({ ok: true, error: null, top: '/work/repo' }), settings: () => ({ ok: true, errors: [], settings: { commands: { stackDoctor: 'doctor {stack}' } } }),
      stackName: () => stackName, stateDir: () => temp(), home: () => temp(), uid: process.getuid(), timer: () => () => {}, onSignals: () => () => {}, kill: () => {},
      spawn: (program, args, options) => {
        s.spawns.push({ program, args, options })
        const child = Object.assign(new EventEmitter(), { pid: 4242, stdout: new EventEmitter(), stderr: new EventEmitter() })
        setTimeout(() => { child.emit('exit', 0, null); child.emit('close', 0, null) }, 5)
        return child
      }, ...machine(prod) }
    return s
  }
  it('a protected container\'s stack, and a bad machine file: exit 1, the hook not run', async () => {
    const own = fake(PROD)
    expect(await D.main(['--stack', '3'], own.system)).toBe(1)
    expect(own.err).toContain('stack prod-db is a protected container (the machine file); commands.stackDoctor was not run')
    const bad = fake('{', 'dev-db')
    expect(await D.main(['--stack', '3'], bad.system)).toBe(1)
    expect(bad.err).toContain('is not JSON')
    expect([...own.spawns, ...bad.spawns]).toEqual([])
  })
  it('another stack runs, with SAEN_PROTECTED_PORTS and SAEN_PROTECTED_CONTAINERS from the machine file only', async () => {
    const s = fake(PROD, 'dev-db')
    expect(await D.main(['--stack', '3'], s.system)).toBe(0)
    expect(s.spawns[0].options.env).toMatchObject({ SAEN_PROTECTED_PORTS: '5432,443', SAEN_PROTECTED_CONTAINERS: 'prod-db,1' })
    const none = fake(undefined, 'dev-db')
    expect(await D.main(['--stack', '3'], none.system)).toBe(0)
    expect(none.spawns[0].options.env.SAEN_PROTECTED_PORTS).toBeUndefined() // never inherited
  })
})

describe('118.12 broker-escape.mjs never moves a protected process', () => {
  const ROOT = 'user.slice/user-1000.slice/user@1000.service'
  const id = randomUUID()
  const SCOPE = `${ROOT}/app.slice/saen-${id}.scope`
  const LEASE = { id, pid: 4242, bootId: 'b', start: 's', class: 'builder', what: 'w', scope: `/${SCOPE}` }
  const lab = (prod) => {
    const l = { moves: [] }
    const procs = { 100: { parent: 1, group: SCOPE }, 102: { parent: 100, group: `${ROOT}/app.slice/db.scope`, exe: '/usr/bin/postgres' }, 103: { parent: 100, group: `${ROOT}/app.slice/b.scope` } }
    const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' })
    l.system = { platform: 'linux', uid: 1000, stateDir: () => temp(), home: () => temp(),
      readDir: (path) => (path === '/proc' ? Object.keys(procs) : []),
      readLink: (path) => { const pid = /^\/proc\/(\d+)\/exe$/.exec(path)?.[1]; if (!procs[pid]) throw missing(); return procs[pid].exe ?? '/usr/bin/node' },
      readFile: (path) => {
        if (path === `/sys/fs/cgroup/${SCOPE}/cgroup.procs`) return Buffer.from('')
        const match = /^\/proc\/(\d+)\/(stat|cgroup)$/.exec(path)
        const one = match === null ? undefined : procs[match[1]]
        if (one === undefined) throw missing()
        return Buffer.from(match[2] === 'stat' ? `${match[1]} (x) S ${one.parent} ${match[1]} 0 0 0` : `0::/${one.group}\n`)
      },
      identity: (pid) => (procs[pid] === undefined ? { is: 'gone', pid } : { is: 'running', pid, uid: 1000, start: `t${pid}` }),
      moveTo: (folder, pid) => l.moves.push(pid), err: () => {}, every: () => () => {}, ...machine(prod) }
    return l
  }
  it('the protected process is not found as an escape, and a move of it is refused', () => {
    const l = lab(PROD)
    expect(E.escapes(LEASE, 100, l.system).map((one) => one.pid)).toEqual([103])
    expect(E.moveBack(LEASE, [{ pid: 102, start: 't102', from: 'x' }, { pid: 103, start: 't103', from: 'x' }], l.system)).toEqual({ moved: 1, failed: 0 })
    expect(l.moves).toEqual([103])
    const bad = lab('{')
    expect(E.escapes(LEASE, 100, bad.system)).toEqual([])
  })
})

describe('118.12 lease ports and port blocks never include a protected port', () => {
  const system = (prod) => ({ platform: 'none', uid: process.getuid(), stateDir: () => temp(), home: () => temp(), ...machine(prod) })
  it('choose (a lease, a block) and forStack (a pool stack) leave the protected ports out; none while unsure', () => {
    const range = { from: 5430, to: 5434, size: 5 }
    const sys = system({ protected: { ports: [5432, 5434] } })
    expect(P.choose(3, range, [], sys).ports).toEqual([5430, 5431, 5433])
    expect(P.choose(4, range, [], sys).ports).toBeNull()
    expect(P.forStack(2, range, [], sys).ports).toEqual([5431, 5433])
    expect(P.choose(1, range, [], system('{')).ports).toBeNull()
  })
})

describe('118.5 (in 118.12) node .saen/broker.mjs port [--count <n>]', () => {
  const lab = (o = {}) => {
    const l = { out: '', err: '', now: NOW }
    const real = B.SYSTEM.readFile
    l.system = { ...B.SYSTEM, stateDir: () => o.state ?? temp(), wall: () => l.now, cwd: () => '/nowhere',
      settings: () => ({ ok: true, errors: [], settings: { broker: { ports: '10000-10049' } } }),
      readFile: (path) => (path === '/proc/sys/net/ipv4/ip_local_port_range' ? Buffer.from('10052\t10060\n') : /\/net\/(tcp|udp)6?$/.test(path) ? Buffer.from('  sl  local_address rem_address   st tx_queue\n') : real(path)),
      canBind: async (port) => port !== 10050, env: () => o.env ?? {}, out: (t) => (l.out += t), err: (t) => (l.err += t), ...machine(o.prod ?? { protected: { ports: [10051] } }) }
    return l
  }
  it('outside broker.ports, the ephemeral range, a port that will not bind and the protected ports', async () => {
    const l = lab()
    expect(await B.main(['port', '--count', '3'], l.system)).toBe(0)
    expect(l.out).toBe('10061,10062,10063\n')
  })
  it('50 concurrent calls get 50 distinct ports; a claim lasts 60 s', async () => {
    const state = temp()
    const l = lab({ state })
    const got = await Promise.all(Array.from({ length: 50 }, () => P.freePorts(1, l.system)))
    expect(new Set(got.flat()).size).toBe(50)
    expect(Math.min(...got.flat())).toBe(10061)
    l.now = NOW + 61_000
    expect(await P.freePorts(1, l.system)).toEqual([10061])
  })
  it('works with the broker off and inside a lease (it takes and reads no lease)', async () => {
    for (const env of [{ SAEN_BROKER: 'off' }, { SAEN_LEASE: randomUUID() }]) {
      const l = lab({ env })
      expect(await B.main(['port'], l.system)).toBe(0)
      expect(l.out).toBe('10061\n')
    }
  })
  it('bad arguments: exit 2; a missing or bad machine file: exit 3, no port', async () => {
    for (const args of [['port', '--count', '0'], ['port', '--count'], ['port', 'x'], ['port', '--count', '65']]) expect(await B.main(args, lab().system)).toBe(2)
    const bad = lab({ prod: '{' })
    expect(await B.main(['port'], bad.system)).toBe(3)
    expect(bad.out).toBe('')
  })
})
