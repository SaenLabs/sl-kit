/**
 * process-kit-broker-log.test.mjs — story 106.1: the broker's event log, the files of a run and the optional modules,
 * `kit/core/.saen/broker-log.mjs`.
 *
 * Each test has its own state folder under the system's temporary folder (never ~/.saen-kit) and a test system.
 * Optional modules are small files written to a temporary folder that the test system names as `here`.
 */
import { describe, it, expect, afterAll, beforeAll, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_BROKER_LOG_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-log.mjs')
const LEASE = '0e4b8a4c-1111-4222-8333-444455556666'

const scratch = []
afterAll(() => { for (const d of scratch) { try { chmodSync(d, 0o700) } catch {} rmSync(d, { recursive: true, force: true }) } })
function temp(prefix = 'kit-broker-log-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let LOG
beforeAll(async () => { LOG = await import(pathToFileURL(SCRIPT).href) })

/** A test system: its own state folder, clock and stderr. */
function lab({ state = temp('kit-broker-log-state-'), wall = () => Date.now(), here = temp('kit-broker-log-here-'), system = {} } = {}) {
  const l = { state, here, err: '', detached: [] }
  l.system = {
    ...LOG.SYSTEM,
    stateDir: () => state,
    wall,
    here: () => here,
    cwd: () => here,
    err: (text) => (l.err += text),
    detach: (program, args, cwd) => l.detached.push({ program, args, cwd }),
    ...system,
  }
  return l
}
const eventsOf = (state, name = 'events.jsonl') => readFileSync(join(state, 'leases', name), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))

describe('DW-1: log appends one line to leases/events.jsonl', () => {
  it('writes { time, type, ...fields } as one line, mode 0600', () => {
    const l = lab({ wall: () => Date.UTC(2026, 11, 8, 10, 0, 0) })
    LOG.log({ type: 'wait', lease: LEASE, class: 'builder', what: 'suite', repo: 'r', reason: '2 CPUs / 0 GB short' }, l.system)
    LOG.log({ type: 'end', lease: LEASE, class: 'builder', what: 'suite', ranS: 12 }, l.system)
    expect(eventsOf(l.state)).toEqual([
      { time: '2026-12-08T10:00:00.000Z', type: 'wait', lease: LEASE, class: 'builder', what: 'suite', repo: 'r', reason: '2 CPUs / 0 GB short' },
      { time: '2026-12-08T10:00:00.000Z', type: 'end', lease: LEASE, class: 'builder', what: 'suite', ranS: 12 },
    ])
    expect(statSync(join(l.state, 'leases', 'events.jsonl')).mode & 0o777).toBe(0o600)
    expect(l.err).toBe('')
  })

  it('takes each contract type and throws for any other', () => {
    const l = lab()
    for (const type of ['wait', 'grant', 'giveback', 'end', 'stop', 'reap', 'stack-start', 'stack-stop', 'psi-hold', 'disturbed']) LOG.log({ type }, l.system)
    expect(eventsOf(l.state).map((one) => one.type)).toHaveLength(10)
    for (const type of ['start', 'WAIT', undefined, '']) expect(() => LOG.log({ type }, l.system)).toThrow(/not an event type/)
  })

  it('at 10 MB the file moves to events.jsonl.1 (one kept) before the next line', () => {
    const l = lab()
    const dir = join(l.state, 'leases')
    mkdirSync(dir, { mode: 0o700 })
    const big = `${JSON.stringify({ time: 't', type: 'grant', what: 'old' })}\n`.repeat(Math.ceil((10 * 1024 * 1024) / 40))
    writeFileSync(join(dir, 'events.jsonl'), big, { mode: 0o600 })
    LOG.log({ type: 'end', what: 'new' }, l.system)
    expect(eventsOf(l.state).map((one) => one.what)).toEqual(['new'])
    expect(readFileSync(join(dir, 'events.jsonl.1'), 'utf8')).toBe(big)
    // a second rotation keeps only the newest full file
    writeFileSync(join(dir, 'events.jsonl'), big.replaceAll('old', 'two'), { mode: 0o600 })
    LOG.log({ type: 'end', what: 'third' }, l.system)
    expect(readFileSync(join(dir, 'events.jsonl.1'), 'utf8')).toContain('"two"')
    expect(readFileSync(join(dir, 'events.jsonl.1'), 'utf8')).not.toContain('"old"')
    expect(existsSync(join(dir, 'events.jsonl.2'))).toBe(false)
  })

  it('a failed write (a read-only folder, a link, a looser mode) prints one line and never throws', () => {
    const l = lab()
    const dir = join(l.state, 'leases')
    mkdirSync(dir, { mode: 0o700 })
    chmodSync(dir, 0o500) // a write that fails, as a full disk would
    expect(() => LOG.log({ type: 'grant' }, l.system)).not.toThrow()
    chmodSync(dir, 0o700)
    expect(l.err.split('\n').filter(Boolean)).toHaveLength(1)
    expect(l.err).toMatch(/^broker: an event could not be logged \(.+\); the run goes on\n$/)
    const target = join(temp(), 'target')
    writeFileSync(target, '')
    symlinkSync(target, join(dir, 'events.jsonl'))
    LOG.log({ type: 'grant' }, l.system)
    expect(readFileSync(target, 'utf8')).toBe('')
    rmSync(join(dir, 'events.jsonl'))
    writeFileSync(join(dir, 'events.jsonl'), '', { mode: 0o644 })
    chmodSync(join(dir, 'events.jsonl'), 0o644)
    LOG.log({ type: 'grant' }, l.system)
    expect(readFileSync(join(dir, 'events.jsonl'), 'utf8')).toBe('')
    expect(l.err.split('\n').filter(Boolean)).toHaveLength(3)
  })
})

describe('DW-2: history and expected', () => {
  it('history returns the events oldest first across both files, bad lines skipped, by filter', () => {
    const l = lab()
    const dir = join(l.state, 'leases')
    mkdirSync(dir, { mode: 0o700 })
    writeFileSync(join(dir, 'events.jsonl.1'), '{"type":"wait","what":"a"}\nnot json\n{"type":"nope"}\n{"type":"end","what":"a","ranS":5}\n', { mode: 0o600 })
    writeFileSync(join(dir, 'events.jsonl'), '{"type":"grant","what":"b"}\n[1]\n{"type":"end","what":"b","ranS":7}\n', { mode: 0o600 })
    expect(LOG.history({}, l.system).map((one) => `${one.type} ${one.what}`)).toEqual(['wait a', 'end a', 'grant b', 'end b'])
    expect(LOG.history({ type: 'end' }, l.system).map((one) => one.ranS)).toEqual([5, 7])
    expect(LOG.history({ what: 'b' }, lab().system)).toEqual([])
  })

  it('expected is the median ranS of the last 5 end events of that what and repo; fewer: of those; none: null', () => {
    const l = lab()
    const end = (what, repo, ranS) => LOG.log({ type: 'end', what, repo, ranS }, l.system)
    expect(LOG.expected('suite', 'r', l.system)).toBeNull()
    end('suite', 'r', 100)
    expect(LOG.expected('suite', 'r', l.system)).toBe(100)
    end('suite', 'r', 10)
    expect(LOG.expected('suite', 'r', l.system)).toBe(55)
    for (const s of [20, 30, 40, 50]) end('suite', 'r', s) // the last 5: 10 20 30 40 50
    end('suite', 'other', 999)
    end('other', 'r', 999)
    LOG.log({ type: 'grant', what: 'suite', repo: 'r', waitedS: 999 }, l.system)
    expect(LOG.expected('suite', 'r', l.system)).toBe(30)
    expect(LOG.expected('suite', undefined, l.system)).toBeNull()
  })

  it('givebacks logs a giveback for each change that gave room back to the head', () => {
    const l = lab()
    const lease = { id: LEASE, class: 'builder', what: 'w', repo: 'r' }
    const head = { class: 'final', what: 'f' }
    LOG.givebacks([{ lease, cpu: -2, mem: -1.5, for: head }, { lease, cpu: 1, mem: 0, for: null }, { lease, cpu: 0, mem: -1, for: head }], l.system)
    expect(eventsOf(l.state)).toMatchObject([
      { type: 'giveback', lease: LEASE, class: 'builder', what: 'w', repo: 'r', reason: "2 CPUs, 1.5 GB for final 'f'" },
      { type: 'giveback', reason: "0 CPUs, 1 GB for final 'f'" },
    ])
  })
})

describe('the files of a run', () => {
  it('progressFile makes progress/ 0700 and gives the path; a link or a looser folder gives null with one line', () => {
    const l = lab()
    expect(LOG.progressFile(LEASE, l.system)).toBe(join(l.state, 'progress', `${LEASE}.txt`))
    expect(statSync(join(l.state, 'progress')).mode & 0o777).toBe(0o700)
    expect(existsSync(join(l.state, 'progress', `${LEASE}.txt`))).toBe(false) // the command's to write
    const linked = lab()
    symlinkSync(temp(), join(linked.state, 'progress'))
    expect(LOG.progressFile(LEASE, linked.system)).toBeNull()
    const loose = lab()
    mkdirSync(join(loose.state, 'progress'), { mode: 0o700 })
    chmodSync(join(loose.state, 'progress'), 0o755)
    expect(LOG.progressFile(LEASE, loose.system)).toBeNull()
    expect([linked.err, loose.err].map((e) => e.split('\n').filter(Boolean).length)).toEqual([1, 1])
  })

  it('stoppedAfter reads the rule 6 marker; dropRun removes it and the progress file', () => {
    const l = lab()
    expect(LOG.stoppedAfter(LEASE, 30, l.system)).toBeNull()
    mkdirSync(join(l.state, 'idle'), { mode: 0o700 })
    writeFileSync(join(l.state, 'idle', `${LEASE}.stopped`), JSON.stringify({ idleS: 1830 }), { mode: 0o600 })
    expect(LOG.stoppedAfter(LEASE, 30, l.system)).toBe(30)
    writeFileSync(join(l.state, 'idle', `${LEASE}.stopped`), '', { mode: 0o600 })
    expect(LOG.stoppedAfter(LEASE, 2, l.system)).toBe(2)
    writeFileSync(LOG.progressFile(LEASE, l.system), 'step 3 of 9\n', { mode: 0o600 })
    LOG.dropRun(LEASE, l.system)
    expect(existsSync(join(l.state, 'idle', `${LEASE}.stopped`))).toBe(false)
    expect(existsSync(join(l.state, 'progress', `${LEASE}.txt`))).toBe(false)
  })

  it('gate 1 D2: dropRun removes idle/<lease>.json (what rule 6 kept of the lease) too, and no other lease\'s', () => {
    const l = lab()
    const other = '0b9d2c4e-1f3a-4b5c-8d6e-7f8091a2b3c4'
    mkdirSync(join(l.state, 'idle'), { mode: 0o700 })
    for (const name of [`${LEASE}.json`, `${LEASE}.stopped`, `${other}.json`]) writeFileSync(join(l.state, 'idle', name), '{}', { mode: 0o600 })
    LOG.dropRun(LEASE, l.system)
    expect(existsSync(join(l.state, 'idle', `${LEASE}.json`))).toBe(false)
    expect(existsSync(join(l.state, 'idle', `${LEASE}.stopped`))).toBe(false)
    expect(existsSync(join(l.state, 'idle', `${other}.json`))).toBe(true)
  })
})

describe('DW-8: optional modules', () => {
  it('a missing module is null; one that fails to load is said once; a call that throws is said once and gives null', async () => {
    const l = lab()
    expect(await LOG.optional('broker-psi.mjs', l.system)).toBeNull()
    writeFileSync(join(l.here, 'broker-idle.mjs'), 'export const x = ;\n')
    expect(await LOG.optional('broker-idle.mjs', l.system)).toBeNull()
    expect(await LOG.optional('broker-idle.mjs', l.system)).toBeNull()
    expect(l.err.match(/broker-idle\.mjs could not be loaded/g)).toHaveLength(1)
    writeFileSync(join(l.here, 'broker-stacks.mjs'), 'export function list() { throw new Error("broken") }\nexport const SYSTEM = { own: 1 }\n')
    const { found, on } = await LOG.modules(l.system)
    expect(found.psi).toBeNull()
    expect(await on('stacks', 'list')).toBeNull()
    expect(await on('stacks', 'list')).toBeNull()
    expect(await on('psi', 'holdNew', {})).toBeNull()
    expect(l.err.match(/list failed \(broken\); going on without it/g)).toHaveLength(1)
  })

  it('moduleSystem gives a module its own SYSTEM, the caller state folder and log', async () => {
    const l = lab()
    const got = LOG.moduleSystem({ SYSTEM: { own: 1, stateDir: () => '/elsewhere' } }, l.system)
    expect(got.own).toBe(1)
    expect(got.stateDir()).toBe(l.state)
    got.log({ type: 'stack-start', what: 'x' })
    got.log({ type: 'not-a-type' }) // a module's bad event never throws into it
    expect(eventsOf(l.state).map((one) => one.type)).toEqual(['stack-start'])
  })
})

describe('DW-9: the watchman call point', () => {
  it('starts `node <here>/watchman.mjs pass --quick` detached only when watchman.enabled and the file is there', () => {
    const l = lab()
    LOG.kickWatchman({ watchman: { enabled: true } }, l.system)
    expect(l.detached).toEqual([]) // no file
    writeFileSync(join(l.here, 'watchman.mjs'), '')
    LOG.kickWatchman({ watchman: { enabled: false } }, l.system)
    LOG.kickWatchman({}, l.system)
    expect(l.detached).toEqual([])
    LOG.kickWatchman({ watchman: { enabled: true } }, l.system)
    expect(l.detached).toEqual([{ program: process.execPath, args: [join(l.here, 'watchman.mjs'), 'pass', '--quick'], cwd: l.here }])
    const failing = lab({ here: l.here, system: { detach: () => { throw new Error('no') } } })
    expect(() => LOG.kickWatchman({ watchman: { enabled: true } }, failing.system)).not.toThrow()
    expect(failing.err).toBe('')
  })

  it('the real detach never waits for a hanging watchman and drops its output', () => {
    const here = temp()
    writeFileSync(join(here, 'watchman.mjs'), "console.log('noise'); setTimeout(() => {}, 60_000)\n")
    const script = `import(${JSON.stringify(pathToFileURL(SCRIPT).href)}).then((L) => { const t = Date.now(); L.kickWatchman({ watchman: { enabled: true } }, { ...L.SYSTEM, here: () => ${JSON.stringify(here)} }); console.log('back in', Date.now() - t < 2000) })`
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000 })
    expect(r.stdout).toBe('back in true\n')
    expect(r.status).toBe(0)
  })
})

describe('DW-10: the shape of broker-log.mjs', () => {
  const text = () => readFileSync(SCRIPT, 'utf8')
  it('at most 500 lines and 40,960 bytes; no shell; imports only node:, ./broker-status.mjs, ./opt-in.mjs, ./run-ledger.mjs', () => {
    expect(text().split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text())).toBeLessThanOrEqual(40_960)
    expect(text()).not.toMatch(/shell: true|\/bin\/bash|execSync/)
    for (const [, from] of text().matchAll(/^import .* from '([^']+)'$/gm)) expect(from).toMatch(/^(?:node:[a-z_/]+|\.\/broker-status\.mjs|\.\/opt-in\.mjs|\.\/run-ledger\.mjs)$/)
  })
  it('importing it runs nothing', () => {
    const state = temp()
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pathToFileURL(SCRIPT).href)}).then((m) => console.log(Object.keys(m).sort().join(',')))`], {
      env: { PATH: process.env.PATH, HOME: temp(), SAEN_STATE_DIR: state },
      encoding: 'utf8',
    })
    expect(r.stdout.trim().split(',')).toEqual(expect.arrayContaining(['SYSTEM', 'expected', 'history', 'log']))
    expect(r.stderr).toBe('')
    expect(lstatSync(state).isDirectory() && !existsSync(join(state, 'leases'))).toBe(true)
  })
})

describe('PR review A M1: a lease records `pool` when its repo sets commands.stackUp and broker-stacks.mjs is there', () => {
  it('pool: true only with both', () => {
    const l = lab({ system: { repo: () => ({ repo: 'r', worktree: '/w' }) } })
    const pooled = { commands: { stackUp: 'scripts/up.sh {stack}' } }
    expect(LOG.factsOf('x', { pid: 1, group: 2 }, l.system, pooled).pool).toBeUndefined() // no broker-stacks.mjs beside
    writeFileSync(join(l.here, 'broker-stacks.mjs'), '')
    expect(LOG.factsOf('x', { pid: 1, group: 2 }, l.system, pooled)).toMatchObject({ repo: 'r', pool: true })
    expect(LOG.factsOf('x', { pid: 1, group: 2 }, l.system, { commands: {} }).pool).toBeUndefined()
    expect(LOG.factsOf('x', { pid: 1, group: 2 }, l.system).pool).toBeUndefined()
  })
})

describe('113.3 DW-3: booked and used in the events; a stack wait is its own kind', () => {
  const lease = (id, cpu, mem, extra = {}) => ({ id, pid: 4242, class: 'final', what: `run ${id.slice(0, 4)}`, cpu: { min: 1, max: cpu, grant: cpu }, mem: { min: 1, max: mem, grant: mem }, since: 0, ...extra })
  const [A, B] = ['aaaaaaaa-1111-4222-8333-444455556666', 'bbbbbbbb-1111-4222-8333-444455556666']

  it('the new kinds are event types', () => {
    expect(LOG.TYPES).toEqual(expect.arrayContaining(['cancel', 'stack-wait']))
  })

  it('machineOf: the live leases booked (summed), the use of those measured, how many are not, and the CPUs idle by load', () => {
    const system = { cpus: () => 32, loadavg: () => [10.46, 0, 0], cpuUsed: (one) => (one.id === A ? 2.25 : null) }
    expect(LOG.machineOf([lease(A, 18, 4), lease(B, 4, 2.5)], system)).toEqual({ booked: { cpu: 22, memGb: 6.5 }, usedCpu: 2.3, unmeasured: 1, idleCpu: 21.5 })
    expect(LOG.machineOf([], system)).toEqual({ booked: { cpu: 0, memGb: 0 }, usedCpu: null, unmeasured: 0, idleCpu: 21.5 })
    expect(LOG.machineOf([lease(A, 2, 1)], { cpus: () => 4, loadavg: () => [NaN], cpuUsed: () => { throw new Error('x') } })).toEqual({ booked: { cpu: 2, memGb: 1 }, usedCpu: null, unmeasured: 1, idleCpu: null })
    expect(LOG.bookedOf(lease(A, 18, 4))).toEqual({ cpu: 18, memGb: 4 })
  })

  it('a grant logs its booking and the machine; the first wait logs what it asks, the machine and the idle CPUs', () => {
    const l = lab({ system: { cpus: () => 32, loadavg: () => [4, 0, 0], cpuUsed: () => 1.5, cpuSecondsOf: () => null } })
    const other = lease(B, 18, 4)
    LOG.granted(lease(A, 4, 2, { lent: true }), [other], 7, l.system)
    expect(LOG.untrack(A)).toEqual({}) // nothing could be read
    const me = { ...lease(A, 8, 1), cpu: { min: 8, max: 8 }, mem: { min: 1, max: 1 }, arrival: Date.now() }
    LOG.tellWait(null, me, { leases: [other], place: 1, free: { cpu: 2, mem: 10 }, blocked: { ok: true }, head: null }, null, {}, l.system)
    const [grant, wait] = eventsOf(l.state)
    expect(grant).toMatchObject({ type: 'grant', lease: A, waitedS: 7, lent: true, booked: { cpu: 4, memGb: 2 }, machine: { booked: { cpu: 18, memGb: 4 }, usedCpu: 1.5, unmeasured: 0, idleCpu: 28 } })
    expect(wait).toMatchObject({ type: 'wait', lease: A, reason: '6 CPUs / 0 GB short', asked: { cpu: 8, memGb: 1 }, machine: { booked: { cpu: 18 }, idleCpu: 28 } })
  })

  it('USE PER MINUTE: the CPU-seconds read every 5 s give the average and each minute (the last partial)', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      const start = Date.now()
      // 2 CPUs in the first minute, 0.5 in the second, then 1 for 30 s
      const cpuAt = (s) => (s <= 60 ? 2 * s : s <= 120 ? 120 + 0.5 * (s - 60) : 150 + (s - 120))
      const system = { wall: () => Date.now(), cpuSecondsOf: () => cpuAt((Date.now() - start) / 1000) }
      LOG.track(lease(A, 4, 1, { since: start, scope: 'x/app.slice/saen-a.scope' }), system)
      vi.advanceTimersByTime(150_000)
      expect(LOG.untrack(A)).toEqual({ usedCpu: 1.2, usedPerMin: [2, 0.5, 1] })
      expect(LOG.untrack(A)).toEqual({}) // once
    } finally {
      vi.useRealTimers()
    }
  })

  it('a run that waits for a stack logs stack-wait when the wait starts and, with the minutes, when it ends; no wait, no event', async () => {
    let now = Date.UTC(2026, 11, 17, 10, 0, 0)
    const l = lab({ wall: () => now, system: { timer: (ms, done) => ((now += ms), done(), () => {}) } })
    const answers = [{ wait: 'stack: 2 of 2 busy' }, { wait: 'stack: 2 of 2 busy' }, { stack: 3 }]
    const stacks = { take: async () => answers.shift() }
    const run = { ...lease(A, 4, 1), since: now }
    let noted = null
    expect(await LOG.takeStack(run, {}, stacks, (n) => (noted = n), l.system)).toBe(3)
    expect(noted).toBe(3)
    const got = eventsOf(l.state).filter((one) => one.type === 'stack-wait')
    expect(got).toEqual([
      expect.objectContaining({ lease: A, reason: 'stack: 2 of 2 busy' }),
      expect.objectContaining({ lease: A, reason: 'stack: 2 of 2 busy', stack: 3, waitedS: 10, waitedMin: 0.2 }),
    ])
    expect(got[0].waitedS).toBeUndefined()
    const quick = lab()
    expect(await LOG.takeStack(run, {}, { take: async () => ({ stack: 1 }) }, () => {}, quick.system)).toBe(1)
    expect(existsSync(join(quick.state, 'leases', 'events.jsonl'))).toBe(false)
  })

  it('review L5: a stack that cannot start after a wait began still closes the wait (stack null, with the minutes)', async () => {
    let now = Date.UTC(2026, 11, 17, 10, 0, 0)
    const l = lab({ wall: () => now, system: { timer: (ms, done) => ((now += ms), done(), () => {}) } })
    const answers = [{ wait: 'stack: 1 of 1 busy' }]
    const stacks = { take: async () => { if (answers.length === 0) throw new Error('the stack could not start'); return answers.shift() } }
    await expect(LOG.takeStack({ ...lease(B, 4, 1), since: now }, {}, stacks, () => {}, l.system)).rejects.toThrow('the stack could not start')
    expect(eventsOf(l.state).filter((one) => one.type === 'stack-wait')).toEqual([
      expect.objectContaining({ lease: B, reason: 'stack: 1 of 1 busy' }),
      expect.objectContaining({ lease: B, reason: 'stack: 1 of 1 busy', stack: null, waitedS: 5, waitedMin: 0.1 }),
    ])
  })
})

describe('PR review A M3: the repo id is the base name plus a hash of the git common folder\'s real path', () => {
  const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' } })
  it('two repos both named api get two ids; a linked worktree of one gets that repo\'s id', () => {
    const [x, y] = [join(temp(), 'api'), join(temp(), 'api')]
    for (const dir of [x, y]) { mkdirSync(dir); git(dir, 'init', '-q'); git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x') }
    const [a, b] = [LOG.repoOf(x), LOG.repoOf(y)]
    expect(a.repo).toMatch(/^api-[0-9a-f]{12}$/)
    expect(b.repo).toMatch(/^api-[0-9a-f]{12}$/)
    expect(a.repo).not.toBe(b.repo)
    const linked = join(temp(), 'api-wt')
    git(x, 'worktree', 'add', '-q', linked)
    expect(LOG.repoOf(linked)).toEqual({ repo: a.repo, worktree: linked })
    expect(LOG.repoOf(temp())).toEqual({})
  })
})
