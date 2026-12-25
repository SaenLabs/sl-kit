/**
 * process-kit-broker-status.test.mjs — story 106.1: the `status` output and the wait reasons of the broker,
 * `kit/core/.saen/broker-status.mjs` (ruling R17).
 *
 * Each test has its own state folder under the system's temporary folder and a test system with its own clock.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_BROKER_STATUS_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-status.mjs')
const A = '0e4b8a4c-1111-4222-8333-444455556666'
const B = '1e4b8a4c-1111-4222-8333-444455556666'
const W = '2e4b8a4c-1111-4222-8333-444455556666'
const NOW = Date.UTC(2026, 11, 8, 10, 0, 0)

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix = 'kit-broker-status-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let S, LEDGER
beforeAll(async () => {
  S = await import(pathToFileURL(SCRIPT).href)
  LEDGER = await import(pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'run-ledger.mjs')).href)
})
function lab({ state = temp(), wall = () => NOW } = {}) {
  return { state, system: { ...LEDGER.SYSTEM, stateDir: () => state, wall, loadavg: () => [0, 0, 0] } }
}
const entry = (id, cls, what, cpu, mem, more = {}) => ({ id, pid: 4242, bootId: 'b', start: 's', class: cls, what, cpu: { min: cpu, max: cpu }, mem: { min: mem, max: mem }, ...more })
const leaseOf = (id, cls, what, more = {}) => ({ ...entry(id, cls, what, 2, 1), cpu: { min: 1, max: 2, grant: 2 }, mem: { min: 1, max: 1, grant: 1 }, since: NOW - 5 * 60_000, ...more })

describe('DW-3: the wait reasons and the wait line', () => {
  const me = entry(W, 'builder', 'suite', 4, 2)
  const free = { cpu: 1, mem: 0.5 }
  it('<n> CPUs / <m> GB short: what it lacks of its minimum', () => {
    expect(S.waitReason({ me, free, blocked: { ok: true }, head: me, hold: null }, lab().system)).toBe('3 CPUs / 1.5 GB short')
    expect(S.waitReason({ me, free: { cpu: 9, mem: 0 }, blocked: { ok: true }, head: me, hold: null }, lab().system)).toBe('0 CPUs / 2 GB short')
  })
  it('memory pressure <p>% when it fits but holdNew holds it', () => {
    expect(S.waitReason({ me, free: { cpu: 8, mem: 8 }, blocked: { ok: true }, head: me, hold: 'memory pressure 12.5%' }, lab().system)).toBe('memory pressure 12.5%')
  })
  it("<name> held by <class> '<what>' (canTake's text) for a run a name blocks", () => {
    const blocked = { ok: false, text: "stack held by final 'F'" }
    expect(S.waitReason({ me, free: { cpu: 8, mem: 8 }, blocked, head: null, hold: 'memory pressure 50%' }, lab().system)).toBe("stack held by final 'F'")
  })
  it("stack: ... (take's wait) for a run that waits for a pool stack", () => {
    const stack = 'stack: 2 of 2 busy; one more needs 1.5 GB, 0.4 GB free'
    expect(S.waitReason({ me, free, blocked: { ok: true }, head: me, hold: null, stack }, lab().system)).toBe(stack)
  })
  it("behind <class> '<what>' for a run that fits but waits behind the head (R31)", () => {
    const head = entry(B, 'final', 'gate', 8, 1)
    expect(S.waitReason({ me, free: { cpu: 6, mem: 8 }, blocked: { ok: true }, head, hold: null }, lab().system)).toBe("behind final 'gate'")
    expect(S.waitReason({ me, free, blocked: { ok: true }, head, hold: null }, lab().system)).toBe('3 CPUs / 1.5 GB short')
  })
  it('the wait line keeps its (queue <k>) tail (R8) and counts whole minutes', () => {
    const wait = { class: 'builder', what: 'suite', since: NOW - 125_000, reason: '3 CPUs / 1.5 GB short', place: 3 }
    expect(S.waitLine(wait, lab().system)).toBe("broker: builder 'suite' waits 2 min: 3 CPUs / 1.5 GB short (queue 3)")
    expect(S.waitLine({ ...wait, since: NOW + 5000, reason: 'a\u001bb' }, lab().system)).toBe("broker: builder 'suite' waits 0 min: a\\x1bb (queue 3)")
  })
})

describe('DW-6: statusLines', () => {
  const base = (state, more = {}) => ({
    leases: [leaseOf(A, 'final', 'gate', { repo: 'kit', expectedS: 3600 }), leaseOf(B, 'builder', 'old one')],
    queue: [{ ...entry(W, 'builder', 'next', 4, 1), arrival: NOW - 3 * 60_000 }],
    free: { cpu: 1, mem: 4 },
    caps: { on: false, reason: 'set off' },
    head: null,
    limits: { cpus: 12, totalGb: 64, reserveCpu: 3, reserveMemGb: 8 },
    hold: null,
    names: ['names: 0'],
    pool: null,
    actions: null,
    watchman: null,
    ...more,
  })
  it('per lease class, what, repo, grant, age, the progress line and its age, ends; a 1.7.0 lease shows repo ? and ends ?', () => {
    const l = lab()
    mkdirSync(join(l.state, 'progress'), { mode: 0o700 })
    writeFileSync(join(l.state, 'progress', `${A}.txt`), 'step 3 of 9: e2e shard 2\nsecond line\n', { mode: 0o600 })
    utimesSync(join(l.state, 'progress', `${A}.txt`), (NOW - 120_000) / 1000, (NOW - 120_000) / 1000)
    const lines = S.statusLines(base(l.state), {}, l.system)
    expect(lines).toContain('caps: off (set off)')
    expect(lines).toContain('free: 1 CPUs and 4 GB (of 12 CPUs and 64 GB; reserve 3 CPUs and 8 GB; load 0.00 per CPU)')
    expect(lines).toContain(`  ${A}  final  'gate'  2 CPUs (1-2)  1 GB (1-1)  pid 4242  for 5 min  repo kit  ends ~10:55 UTC`)
    expect(lines).toContain('    progress: step 3 of 9: e2e shard 2 (2 min ago)')
    expect(lines).toContain(`  ${B}  builder  'old one'  2 CPUs (1-2)  1 GB (1-1)  pid 4242  for 5 min  repo ?  ends ?`)
    expect(lines).toContain(`  1. ${W}  builder  'next'  needs 4 CPUs and 1 GB  for 3 min: 3 CPUs / 0 GB short`)
    expect(lines).toContain('names: 0')
    expect(lines.join('\n')).not.toMatch(/stacks:|watchman:/)
  })
  it('the pool stacks, the report and wall actions of review (never a stop), and watchman: <n> open', () => {
    const l = lab()
    const lines = S.statusLines(base(l.state, {
      pool: [{ stack: 1, repo: 'kit', state: 'busy', lease: A, idleMin: 0 }, { stack: 2, repo: 'kit', state: 'free', idleMin: 7 }],
      actions: [{ lease: B, act: 'report', why: 'idle 16 min: no CPU, progress or output' }, { lease: A, act: 'wall', why: 'over 60 min' }, { lease: B, act: 'stop', why: 'idle 31 min' }],
      watchman: 2,
    }), {}, l.system)
    expect(lines).toEqual(expect.arrayContaining([
      'stacks: 2',
      `  stack 1  kit  busy  lease ${A}  idle 0 min`,
      '  stack 2  kit  free  idle 7 min',
      "report: builder 'old one' idle 16 min: no CPU, progress or output",
      "wall: final 'gate' over 60 min",
      'watchman: 2 open',
    ]))
    expect(lines.join('\n')).not.toContain('stop:')
  })
  it('119.17 DW-6: a stack\'s line ends with its last freshness answer and, while it rests, `resting until <HH:MM>: <first log line>`', () => {
    const l = lab()
    const until = NOW + 25 * 60_000
    const hhmm = `${String(new Date(until).getHours()).padStart(2, '0')}:${String(new Date(until).getMinutes()).padStart(2, '0')}`
    const lines = S.statusLines(base(l.state, {
      pool: [
        { stack: 1, repo: 'kit', state: 'busy', lease: A, idleMin: 0, fresh: { state: 'fresh', why: 'exit 0', time: new Date(NOW - 2 * 60_000).toISOString() } },
        { stack: 2, repo: 'kit', state: 'start failed', idleMin: 0, rest: { startFailed: new Date(NOW - 5 * 60_000).toISOString(), until: new Date(until).toISOString(), log: 'Error: address already in use\nmore' } },
        { stack: 3, repo: 'kit', state: 'free', idleMin: 4, fresh: { state: 'stale', why: 'stale: seeded for main', time: new Date(NOW - 3 * 60_000).toISOString() } },
        { stack: 4, repo: 'kit', state: 'free', idleMin: 1, rest: { until: new Date(NOW - 1).toISOString(), log: 'gone' } },
      ],
    }), {}, l.system)
    expect(lines).toEqual(expect.arrayContaining([
      'stacks: 3',
      `  stack 1  kit  busy  lease ${A}  idle 0 min  fresh fresh 2 min ago: exit 0`,
      `  stack 2  kit  start failed  idle 0 min  resting until ${hhmm}: Error: address already in use`,
      '  stack 3  kit  free  idle 4 min  fresh stale 3 min ago: stale: seeded for main',
      '  stack 4  kit  free  idle 1 min',
    ]))
  })
  it('only: that lease alone', () => {
    const l = lab()
    expect(S.statusLines(base(l.state, { only: B }), {}, l.system)).toEqual([`  ${B}  builder  'old one'  2 CPUs (1-2)  1 GB (1-1)  pid 4242  for 5 min  repo ?  ends ?`])
    expect(S.statusLines(base(l.state, { only: W }), {}, l.system)).toEqual([])
  })
})

describe('break-it: the progress file', () => {
  it('reads at most 4 KB of the first line of a 50 MB file, escaped, cut to 200 characters; never follows a link', () => {
    const l = lab()
    const dir = join(l.state, 'progress')
    mkdirSync(dir, { mode: 0o700 })
    writeFileSync(join(dir, `${A}.txt`), Buffer.alloc(50 * 1024 * 1024, 'x'), { mode: 0o600 })
    const big = S.progressOf(A, l.system)
    expect(big.line).toBe('x'.repeat(200))
    writeFileSync(join(dir, `${A}.txt`), 'red \u001b[31m‮ text\n', { mode: 0o600 })
    expect(S.progressOf(A, l.system).line).toBe('red \\x1b[31m\\u202e text')
    const target = join(temp(), 'secret')
    writeFileSync(target, 'secret text\n')
    symlinkSync(target, join(dir, `${B}.txt`))
    expect(S.progressOf(B, l.system)).toBeNull()
    expect(S.progressOf(W, l.system)).toBeNull()
  })
  it('a progress folder that is a link or looser than 0700 is not read', () => {
    const l = lab()
    const real = temp()
    writeFileSync(join(real, `${A}.txt`), 'hello\n', { mode: 0o600 })
    symlinkSync(real, join(l.state, 'progress'))
    expect(S.progressOf(A, l.system)).toBeNull()
    const loose = lab()
    mkdirSync(join(loose.state, 'progress'), { mode: 0o755 })
    writeFileSync(join(loose.state, 'progress', `${A}.txt`), 'hello\n', { mode: 0o600 })
    expect(S.progressOf(A, loose.system)).toBeNull()
  })
})

describe('DW-9: open incidents', () => {
  it('counts the ids whose last line is open', () => {
    const l = lab()
    mkdirSync(join(l.state, 'incidents'), { mode: 0o700 })
    const lines = [{ id: 'i1', state: 'open' }, { id: 'i2', state: 'open' }, { id: 'i1', state: 'acked' }, { id: 'i3', state: 'open' }, { id: 'i3', state: 'done' }, { id: 'i4', state: 'open' }]
    writeFileSync(join(l.state, 'incidents', 'kit.jsonl'), `${lines.map((x) => JSON.stringify(x)).join('\n')}\nbad\n`, { mode: 0o600 })
    expect(S.openIncidents('kit', l.system)).toBe(2)
    expect(S.openIncidents('none', l.system)).toBe(0)
  })
})

describe('DW-10: the shape of broker-status.mjs', () => {
  const text = () => readFileSync(SCRIPT, 'utf8')
  it('at most 500 lines and 40,960 bytes; starts nothing; imports only node:, ./broker-names.mjs, ./run-ledger.mjs and ./prod-guard.mjs (118.12)', () => {
    expect(text().split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text())).toBeLessThanOrEqual(40_960)
    expect(text()).not.toMatch(/child_process|shell: true|\/bin\/bash/)
    for (const [, from] of text().matchAll(/^(?:import|export) .* from '([^']+)'(?: \/\/.*)?$/gm)) expect(from).toMatch(/^(?:node:[a-z_/]+|\.\/broker-names\.mjs|\.\/run-ledger\.mjs|\.\/prod-guard\.mjs)$/)
  })
  it('importing it runs nothing; it exports waitReason, waitLine and statusLines', () => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pathToFileURL(SCRIPT).href)}).then((m) => console.log(Object.keys(m).sort().join(',')))`], {
      env: { PATH: process.env.PATH, HOME: temp(), SAEN_STATE_DIR: temp() },
      encoding: 'utf8',
    })
    expect(r.stdout.trim().split(',')).toEqual(expect.arrayContaining(['statusLines', 'waitLine', 'waitReason']))
    expect(r.stderr).toBe('')
  })
})

describe('PR review A H2: status asks rule 6 to read only', () => {
  it('statusOf passes readOnly: true in the snapshot it gives review', async () => {
    const calls = []
    const on = async (name, fn, ...args) => (calls.push([name, fn, args]), null)
    const system = { repo: () => ({}), here: () => '/nowhere', exists: () => false, wall: () => 0, cwd: () => '/' }
    await S.statusOf({ leases: [], queue: [], free: null, caps: { on: false } }, null, on, undefined, system).catch(() => null)
    const review = calls.find(([name, fn]) => name === 'idle' && fn === 'review')
    expect(review?.[2][0]).toMatchObject({ readOnly: true })
  })
})

describe('story 110.13: the ports of a lease, and a run that waits for ports', () => {
  const me = { ...entry(W, 'builder', 'suite', 1, 1), wantPorts: 3 }
  it('ports: <n> wanted, <m> free when too few ports are free (after a name that blocks it)', () => {
    const ports = 'ports: 3 wanted, 1 free'
    expect(S.waitReason({ me, free: { cpu: 8, mem: 8 }, blocked: { ok: true }, head: me, hold: null, ports }, lab().system)).toBe(ports)
    const blocked = { ok: false, text: "db held by final 'F'" }
    expect(S.waitReason({ me, free: { cpu: 8, mem: 8 }, blocked, head: me, hold: null, ports }, lab().system)).toBe("db held by final 'F'")
    expect(S.waitReason({ me, free: { cpu: 8, mem: 8 }, blocked: { ok: true }, head: me, hold: null }, lab().system)).toBe('0 CPUs / 0 GB short')
  })
  it('statusLines lists the ports of each lease that holds some; a lease of 1.8.3 has no ports part', () => {
    const l = lab()
    const snapshot = {
      leases: [leaseOf(A, 'final', 'gate', { repo: 'kit', ports: [20000, 20001] }), leaseOf(B, 'builder', 'old one')],
      queue: [], free: { cpu: 1, mem: 4 }, caps: { on: false, reason: 'set off' }, head: null,
      limits: { cpus: 12, totalGb: 64, reserveCpu: 3, reserveMemGb: 8 }, hold: null, names: [], pool: null, actions: null, watchman: null,
    }
    const lines = S.statusLines(snapshot, {}, l.system)
    expect(lines).toContain(`  ${A}  final  'gate'  2 CPUs (1-2)  1 GB (1-1)  pid 4242  for 5 min  repo kit  ports 20000,20001  ends ?`)
    expect(lines).toContain(`  ${B}  builder  'old one'  2 CPUs (1-2)  1 GB (1-1)  pid 4242  for 5 min  repo ?  ends ?`)
    const odd = S.statusLines({ ...snapshot, leases: [leaseOf(A, 'final', 'gate', { ports: ['x\u0007'] })] }, {}, l.system)
    expect(odd.join('\n')).not.toContain('ports')
  })
})

describe('story 111.2, DW-2: status names who holds a shared name too long', () => {
  it('a line after the names, over broker.stackHoldMinutes only', () => {
    const l = lab()
    const queue = [{ ...entry(W, 'final', 'next', 4, 1), arrival: NOW - 3 * 60_000, needs: ['stack'] }]
    const snapshot = {
      leases: [leaseOf(A, 'builder', 'suite', { needs: ['stack'], since: NOW - 45 * 60_000 })], queue, free: { cpu: 8, mem: 4 },
      caps: { on: false, reason: 'set off' }, head: null, limits: { cpus: 12, totalGb: 64, reserveCpu: 3, reserveMemGb: 8 },
      hold: null, names: ['names: 1'], pool: null, actions: null, watchman: null,
    }
    const line = "long hold: stack held by builder 'suite' for 45 min (over 30, broker.stackHoldMinutes); waiting: final 'next'"
    const lines = S.statusLines(snapshot, {}, l.system)
    expect(lines[lines.indexOf('names: 1') + 1]).toBe(line)
    expect(S.statusLines(snapshot, { broker: { stackHoldMinutes: 46 } }, l.system).join('\n')).not.toContain('long hold')
  })
})
