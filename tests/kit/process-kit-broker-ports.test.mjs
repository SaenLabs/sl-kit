/**
 * process-kit-broker-ports.test.mjs — story 110.13: the test ports of the broker, `kit/core/.saen/broker-ports.mjs`,
 * and `broker.mjs run --ports <n>`.
 *
 * Most tests run main in this process with a test system, as process-kit-broker.test.mjs does: its own CPUs, load,
 * memory, settings and state folder, and fake children. Where a test must say what listens, the system answers the
 * reads of the listening ports (Linux /proc/<pid>/net, macOS netstat) itself. Two tests use the real computer: one
 * listens on a real port, and one starts two broker processes on one state folder. Every state folder is a new folder
 * under the system's temporary folder, never the real broker state.
 *
 * KIT_BROKER_SCRIPT and KIT_BROKER_PORTS_SCRIPT can name other copies (to show these tests failing on missing ones).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_BROKER_SCRIPT ?? join(SAEN, 'broker.mjs')
const PORTS_SCRIPT = process.env.KIT_BROKER_PORTS_SCRIPT ?? join(SAEN, 'broker-ports.mjs')
const LONG = 120_000
const GIB = 1024 ** 3
const BLIND_TEXT = 'the listening ports cannot be read, so only the ports of other leases are left out'

const scratch = []
const started = []
afterAll(() => {
  for (const child of started) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-broker-ports-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const HOME = temp('kit-broker-ports-home-')
const BASE_ENV = { PATH: process.env.PATH ?? '', HOME, TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

let broker
let LEDGER
beforeAll(async () => {
  broker = await import(pathToFileURL(SCRIPT).href)
  LEDGER = await import(pathToFileURL(join(SAEN, 'run-ledger.mjs')).href)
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

const settingsWith = (ports, more = {}) => ({ workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off', ...(ports ? { ports } : {}), ...more } })

// What the listening ports read as: `listening` the ports that listen, or 'blind' when they cannot be read.
const NET_HEAD = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode\n'
const NETSTAT_HEAD = 'Active Internet connections (including servers)\nProto Recv-Q Send-Q  Local Address          Foreign Address        (state)\n'
const hex = (port) => port.toString(16).toUpperCase().padStart(4, '0')
function netSystem(real, listening) {
  const gone = () => Object.assign(new Error('no such file'), { code: 'ENOENT' })
  return {
    readFile: (path) => {
      if (!/\/net\/(?:tcp|udp)6?$/.test(path)) return real.readFile(path)
      if (listening === 'blind') throw gone()
      const rows = path.endsWith('/tcp') ? listening.map((port, i) => `   ${i}: 0100007F:${hex(port)} 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 ${i + 1} 1\n`) : []
      return Buffer.from(NET_HEAD + rows.join(''))
    },
    tool: (program, args) => {
      if (program !== '/usr/sbin/netstat') return real.tool(program, args)
      if (listening === 'blind') return null
      const rows = args.includes('tcp') ? listening.map((port) => `tcp4       0      0  127.0.0.1.${port}        *.*                    LISTEN     \n`) : []
      return { status: 0, text: NETSTAT_HEAD + rows.join('') }
    },
  }
}

let nextPid = 2_147_100_000 // above any real PID: a signal to its group reaches no process
function fakeChild() {
  const child = new EventEmitter()
  Object.assign(child, { pid: nextPid++, exitCode: null, signalCode: null })
  child.kill = () => {}
  child.end = (code) => (Object.assign(child, { exitCode: code }), child.emit('exit', code, null))
  return child
}

/** A test system: 10 CPUs (room 8), no load, 64 GB, settings with broker.ports `ports`, fake children. */
function lab({ state = temp('kit-broker-ports-state-'), ports = '40000-40099', settings = settingsWith(ports), listening = [], env = {}, system = {} } = {}) {
  const l = { state, out: '', err: '', spawned: [] }
  l.system = {
    ...broker.SYSTEM,
    ...netSystem(broker.SYSTEM, listening),
    cwd: () => HOME,
    stateDir: () => state,
    cpus: () => 10,
    loadavg: () => [0, 0, 0],
    busyCores: () => null, // the machine as given: not this machine's busy cores
    memory: () => ({ total: 64 * GIB, available: 32 * GIB }),
    memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings }),
    env: () => ({ ...BASE_ENV, ...env }),
    here: () => state, // no optional modules
    repo: () => ({}),
    out: (text) => (l.out += text),
    err: (text) => (l.err += text),
    onSignals: () => () => {},
    spawn: (program, args, envOf) => {
      const child = fakeChild()
      l.spawned.push({ program, args, env: envOf, child })
      return child
    },
    ...system,
  }
  l.run = (args) => broker.main(args, l.system)
  return l
}
const runFake = (l, ...args) => l.run(['run', ...args, '--', 'node', 'x'])
const leasesDir = (state) => join(state, 'leases')
const entries = (state, ext) => (existsSync(leasesDir(state)) ? readdirSync(leasesDir(state)).filter((n) => n.endsWith(ext)) : [])
const leaseFiles = (state) => entries(state, '.json').map((n) => JSON.parse(readFileSync(join(leasesDir(state), n), 'utf8')))
function idOf(pid) {
  const found = broker.SYSTEM.identity(pid)
  if (found.is !== 'running') throw new Error(`process ${pid} cannot be read`)
  return { pid, bootId: found.bootId, start: found.start }
}
/** A live lease of this test process; `ports` only when given (a lease of the base commit's broker has none). */
function writeLease(state, { ports, cpu = 2, mem = 1, more = {} } = {}) {
  mkdirSync(leasesDir(state), { recursive: true, mode: 0o700 })
  const id = randomUUID()
  const lease = { id, ...idOf(process.pid), class: 'builder', what: 'other', cpu: { min: 1, max: cpu, grant: cpu }, mem: { min: 1, max: mem, grant: mem }, ...(ports ? { ports } : {}), since: Date.now(), ...more }
  writeFileSync(join(leasesDir(state), `${id}.json`), JSON.stringify(lease), { mode: 0o600 })
  return id
}
const count = (text, needle) => text.split(needle).length - 1

// ── DW-4 ─────────────────────────────────────────────────────────────────────

describe('DW-4: run --ports <n>', () => {
  it('the lease records two ports of the range, sorted; the command gets SAEN_PORTS and SAEN_PORT', async () => {
    const l = lab({ env: { SAEN_PORTS: '1,2', SAEN_PORT: '1' } })
    const done = runFake(l, '--ports', '2')
    await until(() => l.spawned.length === 1, 'the start')
    const [lease] = leaseFiles(l.state)
    expect(lease.ports).toEqual([40000, 40001])
    expect(l.spawned[0].env).toMatchObject({ SAEN_PORTS: '40000,40001', SAEN_PORT: '40000' })
    expect(l.spawned[0].env.SAEN_LEASE).toBe(lease.id)
    expect(l.err).toContain("broker: builder 'node' starts with 4 CPUs, 4 GB, ports 40000,40001\n")
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    expect(entries(l.state, '.json')).toEqual([]) // the ports are free with the lease
  })

  it('with the default range, 20000-20999: the ports are of it, distinct and ascending', async () => {
    const l = lab({ settings: settingsWith(undefined) })
    const done = runFake(l, '--ports', '16')
    await until(() => l.spawned.length === 1, 'the start')
    const ports = leaseFiles(l.state)[0].ports
    expect(ports).toHaveLength(16)
    expect(ports.every((port) => port >= 20000 && port <= 20999)).toBe(true)
    expect([...ports].sort((a, b) => a - b)).toEqual(ports)
    expect(new Set(ports).size).toBe(16)
    expect(l.spawned[0].env.SAEN_PORTS).toBe(ports.join(','))
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('a run with no --ports holds none and its command gets neither variable, even when they were set', async () => {
    const l = lab({ env: { SAEN_PORTS: '5,6', SAEN_PORT: '5' } })
    const done = runFake(l)
    await until(() => l.spawned.length === 1, 'the start')
    expect(leaseFiles(l.state)[0]).not.toHaveProperty('ports')
    expect(l.spawned[0].env).not.toHaveProperty('SAEN_PORTS')
    expect(l.spawned[0].env).not.toHaveProperty('SAEN_PORT')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it.each([
    ['0', ['--ports', '0']],
    ['65', ['--ports', '65']], // story 113.7, the coordinator's ruling: a port block of up to 64 (was 16)
    ['a word', ['--ports', 'two']],
    ['a negative number', ['--ports', '-1']],
    ['a decimal', ['--ports', '1.5']],
    ['a second --ports', ['--ports', '2', '--ports', '2']],
    ['no value', ['--ports']],
  ])('--ports with %s is usage, exit 2, before anything', async (_what, args) => {
    const l = lab()
    expect(await l.run(['run', ...args, '--', 'node', 'x'])).toBe(2)
    expect(l.spawned).toEqual([])
    expect(l.err).toMatch(/^broker: .*\nusage: node \.saen\/broker\.mjs run /)
    expect(l.err).toContain('[--ports <n>]')
    expect(existsSync(leasesDir(l.state))).toBe(false)
  })

  it('acquire refuses a ports count outside 1 to 64 with exit 2', async () => {
    const l = lab()
    for (const ports of [0, 65, 1.5, '2']) {
      await expect(broker.acquire({ class: 'builder', what: 'x', ports }, l.system)).rejects.toHaveProperty('exit', 2)
    }
  })
})

// ── DW-5 ─────────────────────────────────────────────────────────────────────

describe('DW-5: never shared, never one that listens', () => {
  it('two broker processes with --ports 3 live at once on one state folder never share a port', async () => {
    const state = temp('kit-broker-ports-state-')
    const dir = temp()
    const runner = join(dir, 'runner.mjs')
    writeFileSync(
      runner,
      `import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}\n` +
        `process.exitCode = await main(process.argv.slice(2), { ...SYSTEM, cpus: () => 12, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 64 * 2 ** 30, available: 32 * 2 ** 30 }), settings: () => ({ ok: true, errors: [], settings: ${JSON.stringify(settingsWith('41000-41063', { psi: { holdAvg10: 100, disturbAvg10: 100 } }))} }) })\n`,
    )
    const go = join(dir, 'go')
    // each command writes its ports, then waits for the go file, so both leases are live at once
    const probe = 'const fs = require("fs"); fs.writeFileSync(process.argv[1], `${process.env.SAEN_PORTS}|${process.env.SAEN_PORT}`); const t = setInterval(() => { if (fs.existsSync(process.argv[2])) { clearInterval(t) } }, 20)'
    const one = (name) => {
      const child = spawn(process.execPath, [runner, 'run', '--ports', '3', '--what', name, '--', process.execPath, '-e', probe, join(dir, `${name}.txt`), go], {
        cwd: HOME, env: { ...BASE_ENV, SAEN_STATE_DIR: state }, stdio: ['ignore', 'ignore', 'pipe'],
      })
      child.stderrText = ''
      child.stderr.on('data', (chunk) => (child.stderrText += chunk))
      started.push(child)
      return child
    }
    const runs = [one('a'), one('b')]
    await until(() => ['a', 'b'].every((name) => existsSync(join(dir, `${name}.txt`))), 'both commands', LONG / 2)
    const held = leaseFiles(state)
    expect(held).toHaveLength(2) // both live at once
    const seen = ['a', 'b'].map((name) => readFileSync(join(dir, `${name}.txt`), 'utf8').split('|'))
    const lists = seen.map(([list]) => list.split(',').map(Number))
    for (const [at, [list, first]] of seen.entries()) {
      expect(lists[at]).toHaveLength(3)
      expect(first).toBe(list.split(',')[0])
      expect(lists[at].every((port) => port >= 41000 && port <= 41063)).toBe(true)
    }
    expect(lists[0].filter((port) => lists[1].includes(port))).toEqual([])
    expect(held.map((lease) => lease.ports).sort()).toEqual([...lists].sort())
    writeFileSync(go, '')
    await until(() => runs.every((child) => child.exitCode !== null), 'both ends', LONG / 2)
    for (const child of runs) expect(child.exitCode, child.stderrText).toBe(0)
    expect(entries(state, '.json')).toEqual([])
  }, LONG)

  it('a port something on this computer listens on is never given (a real listener)', async () => {
    const server = createServer()
    await new Promise((done) => server.listen(0, '127.0.0.1', done))
    const { port } = server.address()
    try {
      expect(port).toBeGreaterThanOrEqual(1024)
      const top = Math.min(port + 63, 65535)
      const l = lab({ ports: `${port}-${top}`, system: { readFile: broker.SYSTEM.readFile, tool: broker.SYSTEM.tool } }) // the real reads
      const done = runFake(l, '--ports', '1')
      await until(() => l.spawned.length === 1, 'the start')
      const [given] = leaseFiles(l.state)[0].ports
      expect(given).not.toBe(port)
      expect(given).toBeGreaterThan(port)
      expect(given).toBeLessThanOrEqual(top)
      expect(l.err).not.toContain(BLIND_TEXT)
      l.spawned[0].child.end(0)
      expect(await done).toBe(0)
    } finally {
      await new Promise((done) => server.close(done))
    }
  })

  it('ports that listen and ports of other live leases are passed over; the lowest free ones are given', async () => {
    const l = lab({ listening: [40000, 40003] })
    writeLease(l.state, { ports: [40001, 40004] })
    const done = runFake(l, '--ports', '3')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env).toMatchObject({ SAEN_PORTS: '40002,40005,40006', SAEN_PORT: '40002' })
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('when the listeners cannot be read, only the lease rule holds, and the start line says so once', async () => {
    const l = lab({ listening: 'blind' })
    writeLease(l.state, { ports: [40000] })
    const done = runFake(l, '--ports', '2')
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env.SAEN_PORTS).toBe('40001,40002')
    expect(l.err).toContain(`starts with 4 CPUs, 4 GB, ports 40001,40002 (${BLIND_TEXT})\n`)
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    expect(count(l.err, BLIND_TEXT)).toBe(1)
    const plain = lab({ listening: [] }) // read: nothing said
    const again = runFake(plain, '--ports', '1')
    await until(() => plain.spawned.length === 1, 'the start')
    plain.spawned[0].child.end(0)
    expect(await again).toBe(0)
    expect(plain.err).not.toContain(BLIND_TEXT)
  })
})

// ── DW-6 ─────────────────────────────────────────────────────────────────────

describe('DW-6: too few free ports, too many asked, one lease file', () => {
  it('too few free: the run waits with `ports: <n> wanted, <m> free`; it starts when a lease that holds ports ends', async () => {
    const l = lab({ ports: '40000-40002' })
    const other = writeLease(l.state, { ports: [40000, 40001] })
    const done = runFake(l, '--ports', '2', '--what', 'suite')
    // fix pass A (review L8): the wait line says the runs behind it wait too
    await until(() => /waits \d+ min: ports: 2 wanted, 1 free; the runs queued behind it wait too \(queue 1\)/
      .test(l.err), 'the wait line')
    expect(l.spawned).toEqual([])
    expect(entries(l.state, '.wait')).toHaveLength(1)
    expect(await broker.release(other, l.system)).toBe(true)
    await until(() => l.spawned.length === 1, 'the start after the lease ends', 10_000)
    expect(l.spawned[0].env).toMatchObject({ SAEN_PORTS: '40000,40001', SAEN_PORT: '40000' })
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('ports that listen count as taken: the run waits even with no lease live', async () => {
    const listening = [40000, 40001]
    const l = lab({ ports: '40000-40002', system: netSystem(broker.SYSTEM, listening) })
    const done = runFake(l, '--ports', '2')
    await until(() => l.err.includes('ports: 2 wanted, 1 free'), 'the wait line')
    expect(l.spawned).toEqual([])
    listening.pop() // the listener on 40001 ends
    await until(() => l.spawned.length === 1, 'the start', 10_000)
    expect(l.spawned[0].env.SAEN_PORTS).toBe('40001,40002')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('more ports than the range holds: exit 2 at once, before any wait', async () => {
    const l = lab({ ports: '40000-40009' })
    const begun = Date.now()
    expect(await runFake(l, '--ports', '16')).toBe(2)
    expect(Date.now() - begun).toBeLessThan(1_000)
    expect(l.err).toBe('broker: --ports 16 is more than broker.ports holds (10)\n')
    expect(entries(l.state, '.wait')).toEqual([])
    expect(l.spawned).toEqual([])
  })

  it('the ports are taken under the lease lock with the CPUs and the names, in one lease file', async () => {
    const l = lab({ ports: '40000-40009' })
    mkdirSync(leasesDir(l.state), { recursive: true, mode: 0o700 })
    const lock = join(leasesDir(l.state), '.lock')
    writeFileSync(lock, JSON.stringify({ ...idOf(process.pid), at: Date.now(), token: 'x' }), { mode: 0o600 }) // a live holder
    const done = runFake(l, '--ports', '2', '--needs', 'db', '--cpu', '2-3')
    await sleep(400)
    expect(entries(l.state, '.json')).toEqual([]) // nothing is chosen outside the lock
    writeLease(l.state, { ports: [40000, 40001] }) // granted by the holder of the lock meanwhile
    rmSync(lock)
    await until(() => l.spawned.length === 1, 'the start', 10_000)
    const mine = leaseFiles(l.state).find((lease) => lease.what === 'node')
    expect(mine).toMatchObject({ ports: [40002, 40003], needs: ['db'], cpu: { min: 2, max: 3, grant: 3 } })
    expect(readdirSync(leasesDir(l.state)).filter((name) => name.startsWith(mine.id))).toEqual([`${mine.id}.json`])
    expect(mine).not.toHaveProperty('wantPorts')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })
})

// ── DW-7 ─────────────────────────────────────────────────────────────────────

describe('DW-7: inside a lease, and the off switch', () => {
  it('inside a live lease that holds ports, --ports n gets the first n of them, never new ones', async () => {
    const state = temp('kit-broker-ports-state-')
    const outer = writeLease(state, { ports: [40010, 40011, 40012], cpu: 3, mem: 2 })
    for (const [n, want] of [['1', '40010'], ['3', '40010,40011,40012']]) {
      const l = lab({ state, env: { SAEN_LEASE: outer } })
      const done = runFake(l, '--ports', n)
      await until(() => l.spawned.length === 1, 'the start')
      expect(l.spawned[0].env).toMatchObject({ SAEN_LEASE: outer, SAEN_PORTS: want, SAEN_PORT: '40010' })
      expect(l.err).toBe(`broker: inside lease ${outer}, running within its grant (3 CPUs, 2 GB)\n`)
      l.spawned[0].child.end(0)
      expect(await done).toBe(0)
      expect(entries(state, '.json')).toEqual([`${outer}.json`])
    }
    const inherit = lab({ state, env: { SAEN_LEASE: outer, SAEN_PORTS: '40010,40011,40012', SAEN_PORT: '40010' } })
    const done = runFake(inherit) // no --ports: inherited as the rest
    await until(() => inherit.spawned.length === 1, 'the start')
    expect(inherit.spawned[0].env).toMatchObject({ SAEN_PORTS: '40010,40011,40012', SAEN_PORT: '40010' })
    inherit.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('inside a lease, more ports than it holds is exit 2 with the fixed line', async () => {
    const state = temp('kit-broker-ports-state-')
    const outer = writeLease(state, { ports: [40010, 40011, 40012] })
    const bare = writeLease(state)
    for (const [id, n, m] of [[outer, '4', 3], [bare, '1', 0]]) {
      const l = lab({ state, env: { SAEN_LEASE: id } })
      expect(await runFake(l, '--ports', n)).toBe(2)
      expect(l.err).toBe(`broker: inside lease ${id}, which holds ${m} ports: pass --ports to the outer run\n`)
      expect(l.spawned).toEqual([])
    }
    expect(entries(state, '.json').sort()).toEqual([`${outer}.json`, `${bare}.json`].sort())
  })

  it('SAEN_BROKER=off: SAEN_PORTS and SAEN_PORT are unset, and the off line names --ports <n>', async () => {
    const l = lab({ env: { SAEN_BROKER: 'off', SAEN_PORTS: '40000,40001', SAEN_PORT: '40000' } })
    const done = l.run(['run', '--ports', '2', '--needs', 'db', '--', 'node', 'x'])
    await until(() => l.spawned.length === 1, 'the start')
    expect(l.spawned[0].env).not.toHaveProperty('SAEN_PORTS')
    expect(l.spawned[0].env).not.toHaveProperty('SAEN_PORT')
    expect(l.err).toBe('broker: off (SAEN_BROKER=off), running directly; not held: --needs db, --ports 2\n')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    expect(existsSync(leasesDir(l.state))).toBe(false)
  })
})

// ── DW-8 ─────────────────────────────────────────────────────────────────────

describe('DW-8: status, and leases of the base commit', () => {
  it('status lists the ports of each lease that holds some', async () => {
    const l = lab()
    const id = writeLease(l.state, { ports: [40010, 40011] })
    const old = writeLease(l.state)
    expect(await l.run(['status'])).toBe(0)
    const line = (of) => l.out.split('\n').find((text) => text.startsWith(`  ${of}  `))
    expect(line(id)).toContain('  ports 40010,40011  ')
    expect(line(old)).toBeDefined()
    expect(line(old)).not.toContain('ports')
  })

  it("a lease written by the base commit's broker (no ports) is a live lease: it counts and holds no ports", async () => {
    const l = lab({ ports: '40000-40001' })
    const old = writeLease(l.state, { cpu: 7 }) // 7 of the room of 8
    const done = runFake(l, '--ports', '2', '--cpu', '2')
    await until(() => /waits \d+ min: 1 CPUs \/ 0 GB short/.test(l.err), 'the wait for CPUs')
    expect(l.spawned).toEqual([])
    expect(await broker.release(old, l.system)).toBe(true)
    await until(() => l.spawned.length === 1, 'the start', 10_000)
    expect(l.spawned[0].env.SAEN_PORTS).toBe('40000,40001')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })

  it('a lease with ports and a key a later broker adds is read as a live lease (it counts, status shows it)', async () => {
    const l = lab()
    const id = writeLease(l.state, { ports: [40000], cpu: 8, more: { later: { any: 1 } } })
    expect(broker.grantOf(id, l.system)).toEqual({ cpu: 8, mem: 1, ports: [40000] })
    expect(broker.snapshot(l.system).leases.map((lease) => lease.id)).toEqual([id])
    expect(broker.snapshot(l.system).free.cpu).toBe(0)
    expect(await l.run(['status'])).toBe(0)
    expect(l.out).toContain(`  ${id}  builder  'other'  8 CPUs`)
  })

  it("the base commit's broker reads a lease with ports as a lease: the rule that reads a lease file is the base's, unchanged", () => {
    // alive, isRange, isEntry and readEntries of broker.mjs as they are on the base commit (c8355bf); they keep every
    // key they do not know, so a 1.8.3 broker counts a lease that holds ports and takes none itself
    const text = readFileSync(SCRIPT, 'utf8')
    const [from, to] = [text.indexOf('/** True unless the entry'), text.indexOf('/** The CPUs the live holds')]
    expect(from).toBeGreaterThan(0)
    expect(to).toBeGreaterThan(from)
    expect(createHash('sha256').update(text.slice(from, to)).digest('hex')).toBe('3f9816915927725200f2b0ab0f35df365ca0073a3028d2aab4336f680333046a')
    expect(text.slice(from, to)).not.toMatch(/ports/)
  })
})

// ── DW-9, DW-10 ──────────────────────────────────────────────────────────────

describe('DW-9: run-ledger.mjs exports portsInUse', () => {
  it('portsInUse is exported and answers a Set, or null when the ports cannot be read', () => {
    expect(typeof LEDGER.portsInUse).toBe('function')
    const answer = LEDGER.portsInUse(LEDGER.SYSTEM)
    expect(answer === null || answer instanceof Set).toBe(true)
    const read = { ...LEDGER.SYSTEM, ...netSystem(LEDGER.SYSTEM, [40000, 40007]) }
    expect([...LEDGER.portsInUse(read)].sort()).toEqual([40000, 40007])
    expect(LEDGER.portsInUse({ ...LEDGER.SYSTEM, ...netSystem(LEDGER.SYSTEM, 'blind') })).toBeNull()
  })
})

describe('DW-10: the size and shape of the scripts', () => {
  it.each([SCRIPT, PORTS_SCRIPT])('%s: at most 500 lines and 40,960 bytes', (file) => {
    const text = readFileSync(file, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
  })

  it('broker-ports.mjs imports only node: modules, ./run-ledger.mjs, ./prod-guard.mjs and ./broker-names.mjs (118.12), starts nothing, and importing it runs nothing', () => {
    const text = readFileSync(PORTS_SCRIPT, 'utf8')
    for (const [, from] of text.matchAll(/^import .* from '([^']+)'$/gm)) expect(from).toMatch(/^(?:node:[a-z_/]+|\.\/run-ledger\.mjs|\.\/prod-guard\.mjs|\.\/broker-names\.mjs)$/)
    expect(text).not.toMatch(/child_process|shell: true|\/bin\/bash/)
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pathToFileURL(PORTS_SCRIPT).href)}).then((m) => console.log(Object.keys(m).sort().join(',')))`], {
      cwd: HOME, env: { ...BASE_ENV, SAEN_STATE_DIR: temp('kit-broker-ports-state-') }, encoding: 'utf8',
    })
    // story 113.7 adds the pool stacks' ports, names and old lease files; 118.12 the free-port command (118.5)
    expect(r.stdout.trim()).toBe('BLIND,DEFAULT_RANGE,FREE_FROM,MOST,NAME,canBind,choose,clearOld,countOf,ephemeralOf,forStack,freePorts,insideOf,liveOldLeases,markOld,nameIn,nameOf,oldPath,poolKeys,portMain,portsOf,rangeIn,rangeOf,shortOf,stackPorts,stackPortsFor,withPorts')
    expect(r.stderr).toBe('')
  })

  it('the contract of the range and the count', async () => {
    const P = await import(pathToFileURL(PORTS_SCRIPT).href)
    expect(P.DEFAULT_RANGE).toBe('20000-20999')
    expect(P.rangeIn({})).toEqual({ from: 20000, to: 20999, size: 1000 })
    expect(P.rangeOf('1024-5119')).toEqual({ from: 1024, to: 5119, size: 4096 })
    for (const bad of ['1024-5120', '1023-2000', '65000-65536', '3000-2000', 3000, null, '']) expect(P.rangeOf(bad), String(bad)).toBeNull()
    expect(['1', '64', '0', '65', 'x', '01'].map(P.countOf)).toEqual([1, 64, null, null, null, 1]) // 113.7: up to 64
    expect(P.withPorts({ A: '1', SAEN_PORTS: '9', SAEN_PORT: '9' }, [])).toEqual({ A: '1' })
    expect(P.withPorts({ A: '1' }, [20003, 20004])).toEqual({ A: '1', SAEN_PORTS: '20003,20004', SAEN_PORT: '20003' })
  })
})

describe('fix pass A (security review L11): a lease file\'s ports are read only from 1024 to 65535', () => {
  it('portsOf leaves out numbers outside the range and keeps the rest', async () => {
    const { portsOf } = await import(pathToFileURL(PORTS_SCRIPT).href)
    expect(portsOf({ ports: [20000, 80, 0, -1, 70000, 1024, 65535, 1.5] })).toEqual([20000, 1024, 65535])
    expect(portsOf({ ports: 'x' })).toEqual([])
    expect(portsOf({})).toEqual([])
  })
})

// ── story 113.7 ───────────────────────────────────────────────────────────────────────────────────────────────────
const T = (k) => Array.from({ length: k }, (_, i) => `t${i + 1}`)
describe('113.7 DW-2: the names and own lease files of pool stacks', () => {
  it('nameOf: the list, then its prefix and the next numbers, else the number', async () => {
    const { nameOf } = await import(pathToFileURL(PORTS_SCRIPT).href)
    expect([nameOf(2, T(8)), nameOf(9, T(8)), nameOf(11, T(10)), nameOf(3, ['t3', 't5']), nameOf(3, ['db-a', 'db-b']), nameOf(5, [])]).toEqual(['t2', 't9', 't11', 't6', '3', '5'])
  })
  it('liveOldLeases: a file naming a running pid, or none that can be read, is live; a gone pid or no file is not', async () => {
    const { liveOldLeases } = await import(pathToFileURL(PORTS_SCRIPT).href)
    const dir = temp('kit-broker-ports-old-')
    for (const name of T(4)) mkdirSync(join(dir, name))
    writeFileSync(join(dir, 't1', 'lease'), JSON.stringify({ owner: 'x', pid: process.pid, at: 'now' }))
    writeFileSync(join(dir, 't2', 'lease'), JSON.stringify({ pid: spawnSync('true').pid }))
    writeFileSync(join(dir, 't3', 'lease'), 'garbled')
    expect(liveOldLeases(join(dir, '{stack}', 'lease'), T(4), { home: () => dir })).toEqual([join(dir, 't1', 'lease'), join(dir, 't3', 'lease')])
    expect(liveOldLeases('~/{stack}/lease', T(4), { home: () => dir })).toEqual([join(dir, 't1', 'lease'), join(dir, 't3', 'lease')])
  })
  it('review H2: a lease path that cannot be read for any reason but a missing file is live; the broker\'s own file is not', async () => {
    const { liveOldLeases, markOld, clearOld } = await import(pathToFileURL(PORTS_SCRIPT).href)
    const dir = temp('kit-broker-ports-old-')
    for (const name of T(4)) mkdirSync(join(dir, name))
    mkdirSync(join(dir, 't1', 'lease')) // a folder at the path
    mkdirSync(join(dir, 't2', 'locked'), { mode: 0o000 }) // no access to the folder
    const pattern = join(dir, '{stack}', 'lease')
    const looks = liveOldLeases(join(dir, '{stack}', 'locked', 'lease'), ['t2'], {})
    chmodSync(join(dir, 't2', 'locked'), 0o700) // so the scratch folder can be removed
    expect(liveOldLeases(pattern, ['t1'], {})).toEqual([join(dir, 't1', 'lease')])
    if (process.getuid() !== 0) expect(looks).toEqual([join(dir, 't2', 'locked', 'lease')])
    const lease = { id: 'L1', pid: process.pid }
    markOld(pattern, 't3', lease, {})
    expect(JSON.parse(readFileSync(join(dir, 't3', 'lease'), 'utf8'))).toMatchObject({ owner: 'saen-broker', lease: 'L1', pid: process.pid })
    expect(liveOldLeases(pattern, ['t3'], {})).toEqual([])
    markOld(pattern, 't9', lease, {}) // no folder: nothing written
    expect(existsSync(join(dir, 't9'))).toBe(false)
    clearOld(pattern, 't3', { id: 'other' }, {})
    expect(existsSync(join(dir, 't3', 'lease'))).toBe(true)
    clearOld(pattern, 't3', lease, {})
    expect(existsSync(join(dir, 't3', 'lease'))).toBe(false)
    writeFileSync(join(dir, 't4', 'lease'), JSON.stringify({ owner: 'a script', pid: process.pid }))
    clearOld(pattern, 't4', lease, {})
    expect(existsSync(join(dir, 't4', 'lease'))).toBe(true)
  })
  it('stackPorts: the ports every pool file of the state folder holds; choose leaves them out', async () => {
    const P = await import(pathToFileURL(PORTS_SCRIPT).href)
    const state = temp('kit-broker-ports-pool-')
    mkdirSync(join(state, 'stacks'), { mode: 0o700 })
    writeFileSync(join(state, 'stacks', 'acme-site-0123456789abcdef.json'), JSON.stringify({ stacks: [{ n: 1, ports: [20998, 20999] }, { n: 2 }] }), { mode: 0o600 })
    const system = { ...LEDGER.SYSTEM, stateDir: () => state }
    expect([...P.stackPorts(system)]).toEqual([20998, 20999])
    expect(P.forStack(2, P.rangeOf('20990-20999'), [...P.stackPorts(system)], system).ports).toEqual([20996, 20997])
    expect(P.choose(9, P.rangeOf('20990-20999'), [], system)).toMatchObject({ ports: null })
  })
})

describe('113.7 DW-3: no fixed port, container name or shared database in turn.mjs and test-db.mjs', () => {
  const FIXED = [/localhost:\d/, /127\.0\.0\.1:\d/, /--name\s/, /container_name/, /\bport\w*\s*[=:]\s*\d{3,5}\b/i]
  const NUMBERS = /\b(?:5432|543\d\d|3000|8080|4321)\b/ // a well-known service port, also as a bare number
  for (const name of ['turn.mjs', 'test-db.mjs', 'broker-stacks.mjs', 'broker-ports.mjs']) {
    it(`${name} names no fixed port or container name`, () => {
      const text = readFileSync(join(SAEN, name), 'utf8')
      for (const pattern of [...FIXED, NUMBERS]) expect(text, `${name}: ${pattern}`).not.toMatch(pattern)
    })
  }
  it('review L3: no script of any kit layer and no epic template holds a fixed address, port setting or container name', () => {
    const kit = join(REPO, 'kit')
    const files = readdirSync(kit).flatMap((layer) => {
      const saen = join(kit, layer, '.saen')
      return existsSync(saen) ? readdirSync(saen).filter((name) => name.endsWith('.mjs')).map((name) => join(saen, name)) : []
    })
    const templates = readdirSync(join(kit, 'core', 'docs', 'epics')).map((name) => join(kit, 'core', 'docs', 'epics', name))
    expect(files.length).toBeGreaterThan(50)
    for (const file of [...files, ...templates]) for (const pattern of FIXED) expect(readFileSync(file, 'utf8'), `${file}: ${pattern}`).not.toMatch(pattern)
  })
  it('turn.mjs no longer offers a turn on a shared test database as the way', () => {
    const head = readFileSync(join(SAEN, 'turn.mjs'), 'utf8').split('\n').slice(0, 30).join('\n')
    expect(head).toMatch(/A test database is not such a\s+\/\/ thing: each run takes its own/)
    expect(head).not.toContain('for example `test-db`')
  })
  it('test-db.mjs under a pool stack says the run is on its own stack, not the shared database', async () => {
    const db = await import(pathToFileURL(join(SAEN, 'test-db.mjs')).href)
    const top = temp('kit-broker-ports-testdb-')
    const lines = []
    const system = { cwd: () => top, env: () => ({ SAEN_STACK_ID: '4' }), top: () => top, branch: () => 'story/1.1-x', spawn: () => ({ status: 0 }), out: (l) => lines.push(l), err: () => {} }
    expect(db.main(['run', '--', 'true'], system)).toBe(0)
    expect(lines).toEqual(["test-db: commands.storyDbUp is not set, so this runs on pool stack 4 (SAEN_STACK_ID), the run's own"])
  })
})

describe('113.7: broker.stacks.names, ports and oldLeases in the settings', () => {
  const settingsOf = async (stacksPart) => {
    const dir = temp('kit-broker-ports-optin-')
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env: { ...BASE_ENV, HOME: dir } })
    mkdirSync(join(dir, '.saen'))
    const file = { ...JSON.parse(readFileSync(join(REPO, 'tests', 'fixtures', 'kit', 'opt-in', 'repo-d.json'), 'utf8')), broker: { stacks: stacksPart } }
    writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify(file))
    return (await import(pathToFileURL(join(SAEN, 'opt-in.mjs')).href)).readWorkTreeSettings(dir)
  }
  it('reads good values, and leaves them out when not set', async () => {
    const good = await settingsOf({ names: T(10), ports: 6, oldLeases: '~/.cache/stacks/{stack}/lease' })
    expect(good.errors).toEqual([])
    expect(good.settings.broker.stacks).toEqual({ min: 0, max: 'auto', idleStopMin: 20, lean: true, names: T(10), ports: 6, oldLeases: '~/.cache/stacks/{stack}/lease' })
    expect((await settingsOf({})).settings.broker.stacks).toEqual({ min: 0, max: 'auto', idleStopMin: 20, lean: true })
  })
  it('names each bad value', async () => {
    const text = JSON.stringify((await settingsOf({ names: ['t1', 't1'], ports: 65, oldLeases: 'relative/{stack}' })).errors)
    for (const key of ['broker.stacks.names', 'broker.stacks.ports', 'broker.stacks.oldLeases']) expect(text).toContain(key)
    expect(JSON.stringify((await settingsOf({ names: ['9a'], max: 4 })).errors)).toContain('broker.stacks.names[0]')
    // review H3 and M2: one prefix and its numbers from 1, so SAEN_STACK_ID n is the n-th name in every worktree
    for (const names of [['t2', 't1'], ['t8', 't9', 't10'], ['db-a', 'db-b']]) {
      expect(JSON.stringify((await settingsOf({ names })).errors), names.join(',')).toContain('must be one prefix and its numbers from 1 in order')
    }
    expect((await settingsOf({ names: ['db1', 'db2'] })).errors).toEqual([])
    expect(JSON.stringify((await settingsOf({ names: T(5), max: 4 })).errors)).toContain('must not name more stacks than max (4)')
  })
})
