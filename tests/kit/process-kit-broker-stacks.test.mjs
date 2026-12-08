/**
 * process-kit-broker-stacks.test.mjs — story 106.4: the broker's stack pool, `kit/core/.saen/broker-stacks.mjs`.
 *
 * Every test runs take, give, sweep and list in this process with a test system: its own state folder (a new folder
 * under the temporary folder), memory figures, process identities, git worktree list, event log and a fake command
 * runner that records each command text and answers with the exit code the test sets. No test starts a container:
 * the only real commands are two small bash scripts (sleep and echo) that show the 10-minute limit stops a process
 * group. KIT_BROKER_STACKS_SCRIPT can name another copy of the script.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_BROKER_STACKS_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker-stacks.mjs')
const GIB = 1024 ** 3
const UP = 'scripts/stack.sh up {stack}'
const DOWN = 'scripts/stack.sh down {stack}'
const RESET = 'scripts/stack.sh reset {stack}'
const COMMANDS = { stackUp: UP, stackDown: DOWN, stackReset: RESET }
const ME = 4242 // the test system's own pid

const scratch = []
const allCalls = [] // every command any fake runner was asked to start (DW-5)
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

let stacks
beforeAll(async () => { stacks = await import(pathToFileURL(SCRIPT).href) })

/**
 * A test world: state folder, worktrees, memory (GB available; the reserve is broker.reserveMemGb, 0 here unless a
 * test sets it), live pids, and a runner. codes: the exit code per verb (up, down, reset); drop: GB that one up takes.
 */
function world({ available = 20, codes = {}, drop = 1.5, upMs = 0 } = {}) {
  const state = temp('kit-stacks-state-')
  const w = {
    state, calls: [], events: [], errs: [], available, codes: { up: 0, down: 0, reset: 0, ...codes }, drop, upMs,
    now: Date.parse('2026-12-08T10:00:00Z'), live: new Set([ME]),
    main: temp('kit-stacks-main-'), other: temp('kit-stacks-wt-'), listed: null,
  }
  w.listed = [w.main, w.other]
  w.system = {
    pid: ME, uid: process.getuid(), stateDir: () => state, home: () => state,
    identity: (pid) => (w.live.has(pid) ? { is: 'running', pid, bootId: 'boot', start: `s${pid}` } : { is: 'gone' }),
    memory: () => ({ total: 64 * GIB, available: w.available * GIB }),
    wall: () => w.now, sleep, env: () => ({ PATH: '/usr/bin', SAEN_STACK_LEAN: '1', SAEN_STACK_ID: '99' }),
    err: (text) => w.errs.push(text), log: (event) => w.events.push(event),
    worktrees: () => w.listed,
    run: async (text, options) => {
      const call = { text, ...options }
      w.calls.push(call)
      allCalls.push(call)
      const verb = / (up|down|reset) /.exec(`${text} `)?.[1]
      if (verb === 'up' && w.upMs > 0) await sleep(w.upMs)
      const code = w.codes[verb] ?? 0
      if (verb === 'up' && code === 0) w.available -= w.drop
      if (verb === 'down' && code === 0) w.available += w.drop
      return code
    },
  }
  w.settings = (stacksPart = {}, commands = COMMANDS) => ({ commands, broker: { reserveMemGb: 0, stacks: stacksPart } })
  return w
}
/** A lease of the world: its file under leases/ (alive while its pid is in w.live). */
function lease(w, { repo = 'acme/site', worktree = w.main, kind = 'json', needs = ['stack'], pid, arrival = 1 } = {}) {
  const id = randomUUID()
  const own = pid ?? 10_000 + Math.floor(Math.random() * 50_000)
  w.live.add(own)
  mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
  const value = { id, pid: own, bootId: 'boot', start: `s${own}`, class: 'builder', what: 'e2e', needs, repo, worktree, arrival }
  writeFileSync(join(w.state, 'leases', `${id}.${kind}`), JSON.stringify(value), { mode: 0o600 })
  return value
}
const end = (w, one) => { w.live.delete(one.pid); rmSync(join(w.state, 'leases', `${one.id}.json`), { force: true }) }
const poolFiles = (w) => readdirSync(join(w.state, 'stacks')).filter((name) => name.endsWith('.json'))
const pool = (w) => JSON.parse(readFileSync(join(w.state, 'stacks', poolFiles(w)[0]), 'utf8'))
const texts = (w) => w.calls.map((call) => call.text)
const WAIT = /^stack: (\d+) of \1 busy; one more needs (\d+(?:\.\d)?) GB, (\d+(?:\.\d)?) GB free$/

describe('DW-1 take', () => {
  it('without commands.stackUp: {stack: null}, nothing started, nothing written', async () => {
    const w = world()
    const got = await stacks.take(lease(w), w.settings({}, {}), w.system)
    expect(got).toEqual({ stack: null })
    expect(w.calls).toEqual([])
    expect(existsSync(join(w.state, 'stacks'))).toBe(false)
  })
  it('starts one through commands.stackUp in the worktree, with SAEN_STACK_ID and SAEN_STACK_LEAN, and logs it', async () => {
    const w = world()
    const one = lease(w, { worktree: w.other })
    expect(await stacks.take(one, w.settings(), w.system)).toEqual({ stack: 1 })
    expect(w.calls).toHaveLength(1)
    expect(w.calls[0].text).toBe('scripts/stack.sh up 1')
    expect(w.calls[0].cwd).toBe(w.other)
    expect(w.calls[0].env).toMatchObject({ SAEN_STACK_ID: '1', SAEN_STACK_LEAN: '1', SAEN_LEASE: one.id, PATH: '/usr/bin' })
    expect(w.events).toEqual([expect.objectContaining({ type: 'stack-start', repo: 'acme/site', lease: one.id })])
    expect(pool(w).stacks).toEqual([expect.objectContaining({ n: 1, state: 'busy', lease: one.id })])
  })
  it('lean false: no SAEN_STACK_LEAN, even when the environment had one', async () => {
    const w = world()
    await stacks.take(lease(w), w.settings({ lean: false }), w.system)
    expect(w.calls[0].env.SAEN_STACK_LEAN).toBeUndefined()
  })
  it('gives a free stack of the repo before starting one, marked busy', async () => {
    const w = world()
    const a = lease(w)
    await stacks.take(a, w.settings(), w.system)
    await stacks.give(a, w.system)
    const b = lease(w)
    expect(await stacks.take(b, w.settings(), w.system)).toEqual({ stack: 1 })
    expect(texts(w)).toEqual(['scripts/stack.sh up 1', 'scripts/stack.sh reset 1'])
    expect(pool(w).stacks[0]).toMatchObject({ state: 'busy', lease: b.id })
  })
  it('another repo never gets this repo\'s free stack', async () => {
    const w = world()
    const a = lease(w)
    await stacks.take(a, w.settings(), w.system)
    await stacks.give(a, w.system)
    expect(await stacks.take(lease(w, { repo: 'other/app' }), w.settings(), w.system)).toEqual({ stack: 1 })
    expect(texts(w).filter((text) => text.includes(' up '))).toHaveLength(2)
    expect(poolFiles(w)).toHaveLength(2)
  })
  it('no room: waits with the reason line', async () => {
    const w = world({ available: 2 })
    await stacks.take(lease(w), w.settings(), w.system)
    const got = await stacks.take(lease(w), w.settings(), w.system)
    expect(got).toEqual({ wait: 'stack: 1 of 1 busy; one more needs 1.5 GB, 0.5 GB free' })
    expect(texts(w)).toEqual(['scripts/stack.sh up 1'])
  })
  it('free memory is MemAvailable less broker.reserveMemGb', async () => {
    const w = world({ available: 10 })
    const settings = { commands: COMMANDS, broker: { reserveMemGb: 9, stacks: {} } }
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ wait: 'stack: 0 of 0 busy; one more needs 1.5 GB, 1 GB free' })
  })
})

describe('DW-2 size and max', () => {
  it('1.5 GB before the first; then the median of the last 3 drops, at least 0.1 GB', async () => {
    const w = world({ available: 100 })
    w.drop = 1
    await stacks.take(lease(w), w.settings(), w.system)
    expect(pool(w).sizes).toEqual([1])
    w.drop = 3
    await stacks.take(lease(w), w.settings(), w.system)
    w.drop = 2.2
    await stacks.take(lease(w), w.settings(), w.system)
    w.drop = 5
    await stacks.take(lease(w), w.settings(), w.system)
    expect(pool(w).sizes).toEqual([3, 2.2, 5]) // the last 3
    // the next needs the median, 3 GB: with 2.9 GB free it waits
    w.available = 2.9
    const got = await stacks.take(lease(w), w.settings(), w.system)
    expect(got.wait).toMatch(WAIT)
    expect(got.wait).toContain('one more needs 3 GB, 2.9 GB free')
  })
  it('a stackUp that frees memory counts as 0.1 GB', async () => {
    const w = world()
    w.drop = -2
    await stacks.take(lease(w), w.settings(), w.system)
    expect(pool(w).sizes).toEqual([0.1])
  })
  it('max: a whole number caps the stacks however much memory is free; "auto" lets memory decide', async () => {
    const w = world({ available: 100 })
    const settings = w.settings({ max: 2 })
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 1 })
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 2 })
    expect((await stacks.take(lease(w), settings, w.system)).wait).toMatch(/^stack: 2 of 2 busy; /)
    expect(await stacks.take(lease(w), w.settings({ max: 'auto' }), w.system)).toEqual({ stack: 3 })
  })
})

describe('DW-3 give', () => {
  it('runs commands.stackReset for the lease\'s stack in its worktree and marks it free', async () => {
    const w = world()
    const a = lease(w, { worktree: w.other })
    await stacks.take(a, w.settings(), w.system)
    await stacks.give(a, w.system)
    expect(w.calls[1]).toMatchObject({ text: 'scripts/stack.sh reset 1', cwd: w.other })
    expect(w.calls[1].env.SAEN_STACK_ID).toBe('1')
    expect(pool(w).stacks[0]).toMatchObject({ n: 1, state: 'free' })
    expect(pool(w).stacks[0].lease).toBeUndefined()
  })
  it('without commands.stackReset: marked free, no command', async () => {
    const w = world()
    const a = lease(w)
    await stacks.take(a, w.settings({}, { stackUp: UP, stackDown: DOWN }), w.system)
    await stacks.give(a, w.system)
    expect(texts(w)).toEqual(['scripts/stack.sh up 1'])
    expect(pool(w).stacks[0].state).toBe('free')
  })
  it('a reset that fails runs stackDown for that stack instead of reusing it', async () => {
    const w = world({ codes: { reset: 1 } })
    const a = lease(w)
    await stacks.take(a, w.settings(), w.system)
    await stacks.give(a, w.system)
    expect(texts(w)).toEqual(['scripts/stack.sh up 1', 'scripts/stack.sh reset 1', 'scripts/stack.sh down 1'])
    expect(pool(w).stacks).toEqual([])
    expect(w.events.map((e) => e.type)).toEqual(['stack-start', 'stack-stop'])
    // the next run starts a new one
    expect(await stacks.take(lease(w), w.settings(), w.system)).toEqual({ stack: 1 })
    expect(texts(w).at(-1)).toBe('scripts/stack.sh up 1')
  })
  it('a lease that holds no stack: nothing runs', async () => {
    const w = world()
    await stacks.take(lease(w), w.settings(), w.system)
    expect(await stacks.give(lease(w), w.system)).toBeNull()
    expect(texts(w)).toHaveLength(1)
  })
})

describe('DW-4 sweep', () => {
  it('frees, as give, a stack whose lease is no longer live', async () => {
    const w = world()
    const a = lease(w)
    await stacks.take(a, w.settings(), w.system)
    end(w, a)
    const acts = await stacks.sweep(w.settings(), w.system)
    expect(acts).toEqual([{ stack: 1, repo: 'acme/site', act: 'free', why: expect.stringContaining('ended') }])
    expect(texts(w).at(-1)).toBe('scripts/stack.sh reset 1')
    expect(pool(w).stacks[0].state).toBe('free')
  })
  it('stops a free stack idle for idleStopMin (20) minutes, keeping min', async () => {
    const w = world({ available: 100 })
    const [a, b, c] = [lease(w), lease(w), lease(w)]
    const settings = w.settings({ min: 1 })
    for (const one of [a, b, c]) await stacks.take(one, settings, w.system)
    await stacks.give(a, w.system)
    w.now += 60_000
    await stacks.give(b, w.system)
    w.now += 18 * 60_000
    expect(await stacks.sweep(settings, w.system)).toEqual([]) // a: 19 minutes, b: 18
    w.now += 2 * 60_000
    await stacks.give(c, w.system)
    const acts = await stacks.sweep(settings, w.system)
    // a and b are idle 21 and 20 minutes, c not; min 1 keeps one: two may go
    expect(acts).toEqual([
      { stack: 1, repo: 'acme/site', act: 'stop', why: 'idle 21 min' },
      { stack: 2, repo: 'acme/site', act: 'stop', why: 'idle 20 min' },
    ])
    expect(texts(w).slice(-2)).toEqual(['scripts/stack.sh down 1', 'scripts/stack.sh down 2'])
    expect(w.events.filter((e) => e.type === 'stack-stop')).toHaveLength(2)
    expect(pool(w).stacks.map((s) => s.n)).toEqual([3])
  })
  it('min keeps idle stacks', async () => {
    const w = world({ available: 100 })
    const a = lease(w)
    await stacks.take(a, w.settings({ min: 1 }), w.system)
    await stacks.give(a, w.system)
    w.now += 60 * 60_000
    expect(await stacks.sweep(w.settings({ min: 1 }), w.system)).toEqual([])
  })
  it('stops a free stack whose worktree git no longer lists, from a listed worktree', async () => {
    const w = world()
    const a = lease(w, { worktree: w.other })
    await stacks.take(a, w.settings(), w.system)
    await stacks.give(a, w.system)
    w.listed = [w.main]
    const acts = await stacks.sweep(w.settings(), w.system)
    expect(acts).toEqual([{ stack: 1, repo: 'acme/site', act: 'stop', why: 'worktree removed' }])
    expect(w.calls.at(-1)).toMatchObject({ text: 'scripts/stack.sh down 1', cwd: w.main })
    expect(w.events.at(-1)).toMatchObject({ type: 'stack-stop', repo: 'acme/site' })
  })
  it('break-it: a busy stack whose worktree was removed stays until its lease ends', async () => {
    const w = world()
    const a = lease(w, { worktree: w.other })
    await stacks.take(a, w.settings(), w.system)
    w.listed = [w.main]
    expect(await stacks.sweep(w.settings(), w.system)).toEqual([])
    expect(texts(w)).toHaveLength(1)
    end(w, a)
    const acts = await stacks.sweep(w.settings(), w.system)
    expect(acts).toEqual([{ stack: 1, repo: 'acme/site', act: 'stop', why: 'worktree removed' }])
    expect(w.calls.at(-1)).toMatchObject({ text: 'scripts/stack.sh down 1', cwd: w.main })
  })
  it('break-it: stackDown fails: listed as `stop failed`, tried once at the next sweep, never in a loop', async () => {
    const w = world({ codes: { down: 2 } })
    const a = lease(w)
    await stacks.take(a, w.settings(), w.system)
    await stacks.give(a, w.system)
    w.now += 30 * 60_000
    const acts = await stacks.sweep(w.settings(), w.system)
    expect(acts).toEqual([{ stack: 1, repo: 'acme/site', act: 'stop', why: expect.stringContaining('stop failed') }])
    expect(texts(w).filter((t) => t.includes(' down '))).toHaveLength(1)
    expect(stacks.list(w.system)).toEqual([expect.objectContaining({ stack: 1, state: 'stop failed' })])
    await stacks.sweep(w.settings(), w.system)
    expect(texts(w).filter((t) => t.includes(' down '))).toHaveLength(2)
    w.codes.down = 0
    await stacks.sweep(w.settings(), w.system)
    expect(texts(w).filter((t) => t.includes(' down '))).toHaveLength(3)
    expect(stacks.list(w.system)).toEqual([])
    await stacks.sweep(w.settings(), w.system)
    expect(texts(w).filter((t) => t.includes(' down '))).toHaveLength(3)
  })
  it('starts one stack for a waiting run when there is room (R7), at most one a sweep', async () => {
    const w = world({ available: 2 })
    const a = lease(w)
    await stacks.take(a, w.settings(), w.system)
    const b = lease(w, { kind: 'wait', worktree: w.other })
    lease(w, { kind: 'wait', arrival: 2 })
    expect((await stacks.take(b, w.settings(), w.system)).wait).toMatch(WAIT)
    expect(await stacks.sweep(w.settings(), w.system)).toEqual([]) // no room yet
    w.available = 10
    const acts = await stacks.sweep(w.settings(), w.system)
    expect(acts).toEqual([{ stack: 2, repo: 'acme/site', act: 'start', why: expect.stringContaining('waits') }])
    expect(w.calls.at(-1)).toMatchObject({ text: 'scripts/stack.sh up 2', cwd: w.other })
    expect(w.events.at(-1)).toMatchObject({ type: 'stack-start', repo: 'acme/site' })
    expect(pool(w).stacks[1]).toMatchObject({ n: 2, state: 'free' })
    expect(await stacks.take(b, w.settings(), w.system)).toEqual({ stack: 2 })
  })
  it('R49: the sweep\'s stackUp for a waiting run gets SAEN_LEASE=<that waiter\'s id> beside SAEN_STACK_ID; the stack stays free for it', async () => {
    const w = world({ available: 100 })
    const holder = lease(w)
    await stacks.take(holder, w.settings(), w.system) // the repo's pool, stack 1 busy
    const waiter = lease(w, { kind: 'wait', worktree: w.other })
    const acts = await stacks.sweep(w.settings(), w.system)
    expect(acts).toEqual([{ stack: 2, repo: 'acme/site', act: 'start', why: expect.stringContaining('waits') }])
    expect(w.calls).toHaveLength(2)
    expect(w.calls[1]).toMatchObject({ text: 'scripts/stack.sh up 2', cwd: w.other })
    expect(w.calls[1].env).toMatchObject({ SAEN_LEASE: waiter.id, SAEN_STACK_ID: '2', SAEN_STACK_LEAN: '1', PATH: '/usr/bin' })
    expect(pool(w).stacks[1]).toMatchObject({ n: 2, state: 'free' })
  })
  it('no waiter, or a free stack already: no start', async () => {
    const w = world({ available: 100 })
    const a = lease(w)
    await stacks.take(a, w.settings(), w.system)
    expect(await stacks.sweep(w.settings(), w.system)).toEqual([])
    await stacks.give(a, w.system)
    lease(w, { kind: 'wait' })
    expect(await stacks.sweep(w.settings(), w.system)).toEqual([])
    expect(texts(w).filter((t) => t.includes(' up '))).toHaveLength(1)
  })
})

describe('DW-6 races and failed starts', () => {
  it('two runs race for room for one more: one stackUp runs, the pool file is 0600, under stacks/.lock', async () => {
    const w = world({ available: 2, upMs: 50 })
    const got = await Promise.all([stacks.take(lease(w), w.settings(), w.system), stacks.take(lease(w), w.settings(), w.system)])
    expect(got.filter((one) => one.stack === 1)).toHaveLength(1)
    expect(got.filter((one) => WAIT.test(one.wait ?? ''))).toHaveLength(1)
    expect(texts(w)).toEqual(['scripts/stack.sh up 1'])
    const file = join(w.state, 'stacks', poolFiles(w)[0])
    expect(lstatSync(file).mode & 0o777).toBe(0o600)
    expect(lstatSync(join(w.state, 'stacks')).mode & 0o777).toBe(0o700)
  })
  it('a held stacks/.lock holds the start back until it is gone', async () => {
    const w = world()
    mkdirSync(join(w.state, 'stacks'), { recursive: true, mode: 0o700 })
    w.live.add(777)
    const lock = join(w.state, 'stacks', '.lock')
    writeFileSync(lock, JSON.stringify({ pid: 777, bootId: 'boot', start: 's777', at: w.now }), { mode: 0o600 })
    const taking = stacks.take(lease(w), w.settings(), w.system)
    await sleep(200)
    expect(w.calls).toEqual([])
    rmSync(lock)
    expect(await taking).toEqual({ stack: 1 })
  })
  it('break-it: 20 runs ask at once with room for 2: 2 start, 18 wait with the reason', async () => {
    const w = world({ available: 3.2, upMs: 30 })
    const got = await Promise.all(Array.from({ length: 20 }, () => stacks.take(lease(w), w.settings(), w.system)))
    expect(got.filter((one) => Number.isInteger(one.stack))).toHaveLength(2)
    expect(got.filter((one) => WAIT.test(one.wait ?? ''))).toHaveLength(18)
    expect(texts(w).sort()).toEqual(['scripts/stack.sh up 1', 'scripts/stack.sh up 2'])
  })
  it('a stackUp that exits non-zero rejects with the line and frees the slot, no retry', async () => {
    const w = world({ codes: { up: 3 } })
    await expect(stacks.take(lease(w), w.settings(), w.system)).rejects.toThrow('stack 1 could not start: commands.stackUp exit 3')
    expect(texts(w)).toEqual(['scripts/stack.sh up 1'])
    expect(pool(w).stacks).toEqual([])
    expect(w.events).toEqual([])
  })
  it('a stackUp over the limit: its process group is stopped, take rejects, the slot is free', async () => {
    const w = world()
    const marks = temp('kit-stacks-marks-')
    const up = `sleep 30 & echo $! > ${marks}/child; sleep 30 # {stack}`
    const system = { ...w.system, run: stacks.SYSTEM.run, startLimitMs: 400, env: () => ({ PATH: process.env.PATH }) }
    const begun = Date.now()
    await expect(stacks.take(lease(w), w.settings({}, { stackUp: up }), system)).rejects.toThrow(/^stack 1 could not start: commands\.stackUp exit 143$/)
    expect(Date.now() - begun).toBeLessThan(10_000)
    const child = Number(readFileSync(join(marks, 'child'), 'utf8'))
    await sleep(100)
    expect(() => process.kill(child, 0)).toThrow()
    expect(pool(w).stacks).toEqual([])
  })
  it('the real runner: bash -c with the text, in the cwd, with the env given', async () => {
    const dir = temp('kit-stacks-run-')
    const code = await stacks.SYSTEM.run('printf "%s %s" "$SAEN_STACK_ID" "$PWD" > out; exit 4', { cwd: dir, env: { SAEN_STACK_ID: '7' }, limitMs: 10_000 })
    expect(code).toBe(4)
    expect(readFileSync(join(dir, 'out'), 'utf8')).toBe(`7 ${dir}`)
  })
})

describe('break-it: names and state files', () => {
  it('a repo id and worktree with spaces and quotes: a safe file name, only <n> reaches the command', async () => {
    const w = world()
    const odd = join(temp('kit-stacks-odd-'), `my "work" tree's $(x)`)
    mkdirSync(odd)
    const repo = `team/my "repo"; echo 'x' $(id)`
    expect(await stacks.take(lease(w, { repo, worktree: odd }), w.settings(), w.system)).toEqual({ stack: 1 })
    expect(poolFiles(w)).toHaveLength(1)
    expect(poolFiles(w)[0]).toMatch(/^[A-Za-z0-9][A-Za-z0-9_.-]*\.json$/)
    expect(w.calls[0]).toMatchObject({ text: 'scripts/stack.sh up 1', cwd: odd })
    expect(stacks.list(w.system)).toEqual([{ stack: 1, repo, state: 'busy', lease: expect.any(String), idleMin: 0 }])
  })
  const bad = {
    'a link': (path, w) => { const real = join(w.state, 'elsewhere.json'); writeFileSync(real, '{}', { mode: 0o600 }); symlinkSync(real, path) },
    'broken JSON': (path) => writeFileSync(path, '{"repo": ', { mode: 0o600 }),
    'a looser mode than 0600 (as another user\'s file is refused by the same owner check)': (path) => writeFileSync(path, '{}', { mode: 0o644 }),
  }
  for (const [what, make] of Object.entries(bad)) {
    it(`a pool file that is ${what}: not used, one line, the run holds stack as a 1.7.0 name`, async () => {
      const w = world()
      await stacks.take(lease(w), w.settings(), w.system) // makes the file; its name
      const path = join(w.state, 'stacks', poolFiles(w)[0])
      rmSync(path)
      make(path, w)
      const before = lstatSync(path)
      expect(await stacks.take(lease(w), w.settings(), w.system)).toEqual({ stack: null })
      expect(w.errs).toHaveLength(1)
      expect(w.errs[0]).toMatch(/^broker: the stack pool .* cannot be used \(.+\); the run holds stack alone\n$/)
      expect(lstatSync(path).mtimeMs).toBe(before.mtimeMs)
      expect(texts(w)).toEqual(['scripts/stack.sh up 1'])
    })
  }
})

describe('gate 1 D1: the leases folder holds more than leases', () => {
  /** What 106.1 and 106.3 leave beside the leases: the event log, its older copy, an idle/ folder and a lock. */
  const clutter = (w) => {
    const dir = join(w.state, 'leases')
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, 'events.jsonl'), '{"time":"2026-12-08T10:00:00.000Z","type":"grant"}\n', { mode: 0o600 })
    writeFileSync(join(dir, 'events.jsonl.1'), 'null\n', { mode: 0o600 })
    writeFileSync(join(dir, 'notes.json'), 'null', { mode: 0o600 })
    mkdirSync(join(dir, 'idle'), { mode: 0o700 })
    writeFileSync(join(dir, 'idle', 'x.json'), '{}', { mode: 0o600 })
  }
  it('sweep frees the stack of an ended lease, stops an idle one and starts for a waiter, with events.jsonl and idle/ there', async () => {
    const w = world({ available: 100 })
    clutter(w)
    const [a, b] = [lease(w), lease(w)]
    const settings = w.settings({ idleStopMin: 1 })
    await stacks.take(a, settings, w.system)
    await stacks.take(b, settings, w.system)
    end(w, a)
    expect(await stacks.sweep(settings, w.system)).toEqual([{ stack: 1, repo: 'acme/site', act: 'free', why: expect.stringContaining('ended') }])
    w.now += 2 * 60_000
    expect(await stacks.sweep(settings, w.system)).toEqual([{ stack: 1, repo: 'acme/site', act: 'stop', why: 'idle 2 min' }])
    expect(stacks.list(w.system)).toEqual([{ stack: 2, repo: 'acme/site', state: 'busy', lease: b.id, idleMin: 0 }])
    lease(w, { kind: 'wait' })
    expect(await stacks.sweep(settings, w.system)).toEqual([expect.objectContaining({ act: 'start' })])
    expect(w.errs).toEqual([])
  })
})

describe('list', () => {
  it('lists every pool stack with its state, lease and idle minutes', async () => {
    const w = world({ available: 100 })
    const [a, b] = [lease(w), lease(w)]
    await stacks.take(a, w.settings(), w.system)
    await stacks.take(b, w.settings(), w.system)
    await stacks.give(a, w.system)
    w.now += 5 * 60_000
    expect(stacks.list(w.system)).toEqual([
      { stack: 1, repo: 'acme/site', state: 'free', idleMin: 5 },
      { stack: 2, repo: 'acme/site', state: 'busy', lease: b.id, idleMin: 0 },
    ])
  })
})

describe('PR review A H1: a sweep never resets or frees a stack a live lease holds', () => {
  it('a run of repo bbb takes its free stack while the sweep works on pool aaa: the sweep leaves that stack busy', async () => {
    const w = world()
    const b0 = lease(w, { repo: 'bbb' })
    await stacks.take(b0, w.settings(), w.system)
    await stacks.give(b0, w.system) // bbb: stack 1 free
    const a0 = lease(w, { repo: 'aaa', worktree: w.other })
    await stacks.take(a0, w.settings(), w.system)
    end(w, a0) // aaa: stack 1 busy for a lease that ended, so the sweep resets it first
    let x = null
    const run = w.system.run
    w.system.run = async (text, options) => {
      if (x === null && / reset /.test(`${text} `) && options.cwd === w.other) {
        x = lease(w, { repo: 'bbb' }) // granted at once: it never waited, so the sweep's first look did not see it
        expect(await stacks.take(x, w.settings(), w.system)).toEqual({ stack: 1 })
      }
      return run(text, options)
    }
    const done = await stacks.sweep(w.settings(), w.system)
    expect(x).not.toBeNull()
    expect(done.filter((one) => one.repo === 'bbb')).toEqual([])
    const bbb = JSON.parse(readFileSync(join(w.state, 'stacks', poolFiles(w).find((name) => name.startsWith('bbb'))), 'utf8'))
    expect(bbb.stacks).toEqual([expect.objectContaining({ n: 1, state: 'busy', lease: x.id })])
    expect(await stacks.take(lease(w, { repo: 'bbb' }), w.settings({ max: 1 }), w.system)).not.toEqual({ stack: 1 })
  })
})

describe('PR review A M5: the pool uses the broker\'s capped reserve (at most a quarter of the memory)', () => {
  it('16 GB machine, 9 GB available, reserveMemGb 8 (and unset): the reserve is 4, so a stack starts', async () => {
    for (const broker of [{ reserveMemGb: 8 }, {}]) {
      const w = world({ available: 9 })
      w.system.memory = () => ({ total: 16 * GIB, available: w.available * GIB })
      expect(await stacks.take(lease(w), { commands: COMMANDS, broker }, w.system)).toEqual({ stack: 1 })
    }
  })
  it('a reserve below the quarter stays as set', async () => {
    const w = world({ available: 3 })
    w.system.memory = () => ({ total: 16 * GIB, available: w.available * GIB })
    expect(await stacks.take(lease(w), { commands: COMMANDS, broker: { reserveMemGb: 2 } }, w.system)).toEqual({ wait: 'stack: 0 of 0 busy; one more needs 1.5 GB, 1 GB free' })
  })
})

describe('DW-5 and DW-7: only the repo\'s commands; the conventions', () => {
  it('every command any test started is a stack command text with {stack} replaced by digits only', () => {
    expect(allCalls.length).toBeGreaterThan(20)
    const shape = /^scripts\/stack\.sh (up|down|reset) \d+$|^sleep 30 & echo \$! > \S+\/child; sleep 30 # \d+$|^printf /
    for (const call of allCalls) expect(call.text).toMatch(shape)
  })
  it('the file names no container tool, nothing that deletes, and keeps the size limits', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text).not.toMatch(/docker|volume|compose|prune|\brm\b/i)
    expect(text.split('\n').length).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
    expect(text).toMatch(/export const SYSTEM = Object\.freeze\(/)
    expect(text).toMatch(/spawn\('\/bin\/bash', \['-c', text\]/)
    expect(text).not.toMatch(/shell: true/)
  })
  it('importing runs nothing', async () => {
    const copy = await import(`${pathToFileURL(SCRIPT).href}?again`)
    expect(Object.isFrozen(copy.SYSTEM)).toBe(true)
    expect(typeof copy.take).toBe('function')
  })
})
