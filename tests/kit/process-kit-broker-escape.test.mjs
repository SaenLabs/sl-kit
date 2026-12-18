/**
 * process-kit-broker-escape.test.mjs — story 116.9: nothing a lease's command starts leaves its systemd scope
 * (`kit/core/.saen/broker-escape.mjs`, called from `kit/core/.saen/broker-run.mjs`).
 *
 * A headless Chromium asks the user's systemd over the session bus for a scope of its own at each start, so it left the
 * lease's scope, caps and reap. The prevention: the scoped command runs without DBUS_SESSION_BUS_ADDRESS when that is
 * the default `unix:path=$XDG_RUNTIME_DIR/bus`. The backstop: a watch that finds the command's descendants outside the
 * scope (by /proc, injected here) and writes them back into its cgroup.procs (injected). The last tests go through
 * broker.mjs with a fake system: the command's environment, with and without a scope.
 *
 * KIT_BROKER_ESCAPE_SCRIPT and KIT_BROKER_SCRIPT can name other copies (to show these tests failing on missing ones).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const ESCAPE_SCRIPT = process.env.KIT_BROKER_ESCAPE_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-escape.mjs')
const BROKER_SCRIPT = process.env.KIT_BROKER_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker.mjs')
const GIB = 1024 ** 3
const ROOT = 'user.slice/user-1000.slice/user@1000.service'
const BUS = 'unix:path=/run/user/1000/bus'

let escape
let broker
beforeAll(async () => {
  escape = await import(pathToFileURL(ESCAPE_SCRIPT).href)
  broker = await import(pathToFileURL(BROKER_SCRIPT).href)
})
const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function newState() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-broker-escape-')))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

const id = randomUUID()
const SCOPE = `${ROOT}/app.slice/saen-${id}.scope`
const LEASE = { id, pid: 4242, bootId: 'b', start: 's', class: 'builder', what: 'w', scope: `/${SCOPE}` }
const BROWSER = `${ROOT}/app.slice/app-org.chromium.Chromium-102.scope`

/**
 * A fake Linux system: procs maps pid -> { parent, group (control group, no leading slash), uid?, start? }; scopeUp:
 * whether the lease's scope folder can be read. moves: every moveTo(folder, pid) call; refuse: pids whose move fails.
 */
function lab({ procs, scopeUp = true, refuse = [], platform = 'linux' }) {
  const l = { moves: [], err: '', timers: [] }
  const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' })
  l.procs = procs
  l.system = {
    platform,
    uid: 1000,
    readDir: (path) => (path === '/proc' ? [...Object.keys(l.procs), 'self', 'stat'] : []),
    readFile: (path) => {
      if (path === `/sys/fs/cgroup/${SCOPE}/cgroup.procs` && scopeUp) return Buffer.from('')
      const match = /^\/proc\/(\d+)\/(stat|cgroup)$/.exec(path)
      const one = match === null ? undefined : l.procs[match[1]]
      if (one === undefined) throw missing()
      if (match[2] === 'stat') return Buffer.from(`${match[1]} (a (b) c) S ${one.parent} ${match[1]} 0 0 0`)
      return Buffer.from(`0::/${one.group}\n`)
    },
    identity: (pid) => (l.procs[pid] === undefined ? { is: 'gone', pid } : { is: 'running', pid, uid: l.procs[pid].uid ?? 1000, start: l.procs[pid].start ?? `t${pid}` }),
    moveTo: (folder, pid) => {
      if (refuse.includes(pid)) throw Object.assign(new Error('denied'), { code: 'EACCES' })
      l.moves.push([folder, pid])
      l.procs[pid] = { ...l.procs[pid], group: SCOPE }
    },
    err: (text) => (l.err += text),
    every: (ms, fn) => (l.timers.push({ ms, fn }), () => (l.timers = l.timers.filter((one) => one.fn !== fn))),
  }
  return l
}
/** The command (100) in the scope; a browser (102) and its child (103) in a scope of their own; 101 in the scope. */
const TREE = () => ({
  1: { parent: 0, group: 'init.scope' },
  100: { parent: 1, group: SCOPE },
  101: { parent: 100, group: SCOPE },
  102: { parent: 101, group: BROWSER },
  103: { parent: 102, group: BROWSER },
  200: { parent: 1, group: `${ROOT}/app.slice/app-org.chromium.Chromium-200.scope` }, // not the command's
})

describe('withoutBus: the scoped command gets no default session bus address', () => {
  it('leaves out DBUS_SESSION_BUS_ADDRESS when it is unix:path=$XDG_RUNTIME_DIR/bus, keeps the rest, changes no input', () => {
    const env = { PATH: '/usr/bin', XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: BUS, SAEN_LEASE: 'x' }
    expect(escape.withoutBus(env)).toEqual({ PATH: '/usr/bin', XDG_RUNTIME_DIR: '/run/user/1000', SAEN_LEASE: 'x' })
    expect(env.DBUS_SESSION_BUS_ADDRESS).toBe(BUS)
    expect(escape.withoutBus({ ...env, XDG_RUNTIME_DIR: '/run/user/1000/' })).not.toHaveProperty('DBUS_SESSION_BUS_ADDRESS')
  })

  it('keeps any other address, and the address when XDG_RUNTIME_DIR is missing or not absolute', () => {
    for (const env of [
      { XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:abstract=/tmp/dbus-x,guid=1' },
      { XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1001/bus' },
      { DBUS_SESSION_BUS_ADDRESS: BUS },
      { XDG_RUNTIME_DIR: 'run/user/1000', DBUS_SESSION_BUS_ADDRESS: 'unix:path=run/user/1000/bus' },
    ]) expect(escape.withoutBus(env)).toBe(env)
    expect(escape.withoutBus({ PATH: '/x' })).toEqual({ PATH: '/x' })
  })
})

describe('escapes: the command tree outside the lease scope', () => {
  it('lists the descendants in another scope, never the ones inside, below it, in another lease or not of the tree', () => {
    const procs = { ...TREE(), 104: { parent: 101, group: `${SCOPE}/sub` }, 105: { parent: 101, group: `${ROOT}/app.slice/saen-${randomUUID()}.scope` }, 106: { parent: 101, group: BROWSER, uid: 0 } }
    const l = lab({ procs })
    expect(escape.escapes(LEASE, 100, l.system).sort((a, b) => a.pid - b.pid)).toEqual([{ pid: 102, start: 't102', from: BROWSER }, { pid: 103, start: 't103', from: BROWSER }])
  })

  // security review L6: the root is the command's leader only while its start is the one the run recorded
  it('a root given with its start: walked when the start matches; nothing when the PID now names another process', () => {
    const l = lab({ procs: TREE() })
    expect(escape.escapes(LEASE, { pid: 100, start: 't100' }, l.system).map((one) => one.pid).sort()).toEqual([102, 103])
    expect(escape.escapes(LEASE, { pid: 100, start: 'another start' }, l.system)).toEqual([])
    expect(escape.escapes(LEASE, { pid: 100 }, l.system)).toEqual([])
    expect(escape.escapes(LEASE, { pid: 100, start: 't100' }, lab({ procs: { ...TREE(), 100: { parent: 1, group: SCOPE, uid: 0 } } }).system)).toEqual([])
    expect(readFileSync(join(__dirname, '..', '..', 'kit', 'core', '.saen', 'broker-run.mjs'), 'utf8')).toContain('watchEscapes(lease, () => ({ pid: facts.pgid, start: facts.pgidStart }), system)')
  })

  it('nothing without a root, off Linux, for a lease with no scope or a bad one, or when the scope has ended', () => {
    expect(escape.escapes(LEASE, undefined, lab({ procs: TREE() }).system)).toEqual([])
    expect(escape.escapes(LEASE, 100, lab({ procs: TREE(), platform: 'darwin' }).system)).toEqual([])
    expect(escape.escapes({ ...LEASE, scope: undefined }, 100, lab({ procs: TREE() }).system)).toEqual([])
    expect(escape.escapes({ ...LEASE, scope: `${ROOT}/../x.scope` }, 100, lab({ procs: TREE() }).system)).toEqual([])
    expect(escape.escapes(LEASE, 100, lab({ procs: TREE(), scopeUp: false }).system)).toEqual([])
  })
})

describe('moveBack: into the scope cgroup.procs, each one identified again', () => {
  it('moves the ones still the same; skips one gone or with another start; counts a refused move', () => {
    const l = lab({ procs: TREE(), refuse: [103] })
    const found = escape.escapes(LEASE, 100, l.system)
    const got = escape.moveBack(LEASE, [...found, { pid: 200, start: 'other', from: 'x' }, { pid: 999, start: 't999', from: 'x' }], l.system)
    expect(got).toEqual({ moved: 1, failed: 1 })
    expect(l.moves).toEqual([[`/sys/fs/cgroup/${SCOPE}`, 102]])
  })
})

describe('watchEscapes: the backstop pass on a timer', () => {
  it('a pass at once and every 5 s; one line at the first move, a count after; stop() says the total and ends the timer', () => {
    const l = lab({ procs: TREE() })
    let root
    const watch = escape.watchEscapes(LEASE, () => root, l.system)
    expect(l.timers.map((one) => one.ms)).toEqual([5000])
    expect(l.moves).toEqual([]) // the first pass ran before the command: no root yet
    root = 100
    l.timers[0].fn()
    expect(l.moves.map(([, pid]) => pid).sort()).toEqual([102, 103])
    expect(l.err).toBe(`broker: moved 2 processes that left the lease's scope back into it (app-org.chromium.Chromium-102.scope)\n`)
    l.procs[107] = { parent: 101, group: `${ROOT}/app.slice/app-org.chromium.Chromium-107.scope` }
    l.timers[0].fn()
    l.timers[0].fn()
    expect(l.moves.map(([, pid]) => pid)).toContain(107)
    expect(l.err.split('\n').filter(Boolean).length).toBe(1)
    watch.stop()
    watch.stop()
    expect(l.timers).toEqual([])
    expect(l.err.split('\n').filter(Boolean).at(-1)).toBe("broker: moved 3 processes back into the lease's scope in all")
  })

  it('a refused move is said once; a lease without a scope, or off Linux, gets no timer', () => {
    const l = lab({ procs: TREE(), refuse: [102, 103] })
    const watch = escape.watchEscapes(LEASE, () => 100, l.system)
    l.timers[0].fn()
    expect(l.err).toBe('broker: 2 processes left the lease\'s scope and could not be moved back (app-org.chromium.Chromium-102.scope); its caps do not cover them\n')
    watch.stop()
    for (const [lease, platform] of [[{ ...LEASE, scope: undefined }, 'linux'], [LEASE, 'darwin']]) {
      const other = lab({ procs: TREE(), platform })
      escape.watchEscapes(lease, () => 100, other.system).stop()
      expect([other.timers, other.moves, other.err]).toEqual([[], [], ''])
    }
  })
})

// ── through broker.mjs, with a fake system ──────────────────────────────────
const SETTINGS = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 2, reserveMemGb: 8, caps: 'auto' } }
/** broker.mjs's test system with user systemd (or none: scopes false); commands do not really run. */
function brokerLab(env, scopes = true) {
  const l = { state: newState(), err: '', spawned: [] }
  const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' })
  l.system = {
    ...broker.SYSTEM,
    platform: 'linux',
    env: () => env,
    readFile: (path) => {
      if (path === '/sys/fs/cgroup/cgroup.controllers' && scopes) return Buffer.from('cpuset cpu io memory pids\n')
      if (path === `/sys/fs/cgroup/${ROOT}/cgroup.controllers` && scopes) return Buffer.from('cpu memory pids\n')
      throw missing()
    },
    memoryUse: () => 0,
    exec: (program, args) => (program === 'systemctl' && args[1] === 'show' ? { status: 0, text: `SystemState=running\nControlGroup=/${ROOT}\n` } : { why: 'missing' }),
    cwd: () => REPO,
    stateDir: () => l.state,
    cpus: () => 10,
    loadavg: () => [0, 0, 0],
    busyCores: () => null, // the machine as given: not this machine's busy cores
    memory: () => ({ total: 64 * GIB, available: 32 * GIB }),
    settings: () => ({ ok: true, errors: [], settings: scopes ? SETTINGS : { ...SETTINGS, broker: { ...SETTINGS.broker, caps: 'off' } } }),
    out: () => {},
    err: (text) => (l.err += text),
    onSignals: () => () => {},
    spawn: (program, args, given) => {
      const child = new EventEmitter()
      Object.assign(child, { pid: 900_100 + l.spawned.length, exitCode: null, signalCode: null, kill: () => {} })
      child.end = (code) => (Object.assign(child, { exitCode: code }), child.emit('exit', code, null))
      l.spawned.push({ program, args, env: given, child })
      return child
    },
  }
  return l
}
async function runOnce(env, scopes) {
  const l = brokerLab(env, scopes)
  const done = broker.main(['run', '--class', 'builder', '--cpu', '1-2', '--what', 'browsers', '--', 'node', 'x'], l.system)
  for (const end = Date.now() + 30_000; l.spawned.length === 0; ) {
    if (Date.now() > end) throw new Error(`no start: ${l.err}`)
    await new Promise((ok) => setTimeout(ok, 10))
  }
  const leases = existsSync(join(l.state, 'leases')) ? readdirSync(join(l.state, 'leases')).filter((n) => n.endsWith('.json')).map((n) => JSON.parse(readFileSync(join(l.state, 'leases', n), 'utf8'))) : []
  l.spawned[0].child.end(0)
  expect(await done).toBe(0)
  return { spawned: l.spawned[0], lease: leases[0] }
}

describe('broker.mjs run: the command environment', () => {
  const ENV = { PATH: '/usr/bin:/bin', XDG_RUNTIME_DIR: '/run/user/1000', DBUS_SESSION_BUS_ADDRESS: BUS }

  it('a run in a scope: systemd-run starts the command with no DBUS_SESSION_BUS_ADDRESS; XDG_RUNTIME_DIR stays', async () => {
    const { spawned, lease } = await runOnce(ENV, true)
    expect(spawned.program).toBe('systemd-run')
    expect(lease.scope).toBe(`${ROOT}/app.slice/saen-${lease.id}.scope`)
    expect(spawned.env).not.toHaveProperty('DBUS_SESSION_BUS_ADDRESS')
    expect(spawned.env.XDG_RUNTIME_DIR).toBe('/run/user/1000')
    expect(spawned.env.SAEN_LEASE).toBe(lease.id)
  })

  it('a run in a scope with another bus address keeps it; a run with no scope (caps off) keeps the default one', async () => {
    const other = await runOnce({ ...ENV, DBUS_SESSION_BUS_ADDRESS: 'unix:abstract=/tmp/dbus-x' }, true)
    expect(other.spawned.env.DBUS_SESSION_BUS_ADDRESS).toBe('unix:abstract=/tmp/dbus-x')
    const off = await runOnce(ENV, false)
    expect(off.spawned.program).toBe('node')
    expect(off.spawned.env.DBUS_SESSION_BUS_ADDRESS).toBe(BUS)
  })
})
