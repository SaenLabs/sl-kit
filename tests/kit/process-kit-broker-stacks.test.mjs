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
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
    // 119.17 DW-4: the runner resolves { code, tail, first, late }; command() still answers the code
    const ran = await stacks.SYSTEM.run('printf "%s %s" "$SAEN_STACK_ID" "$PWD" > out; exit 4', { cwd: dir, env: { SAEN_STACK_ID: '7' }, limitMs: 10_000 })
    expect(ran).toEqual({ code: 4, tail: '', first: '', late: false })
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

// ── story 113.7: one allocator of every stack (after the digits-only check above: named() keeps its own calls) ────
const SAEN = join(REPO, 'kit', 'core', '.saen')
const T = (k) => Array.from({ length: k }, (_, i) => `t${i + 1}`)
/** world() whose runner keeps its calls to itself; `fail` names an up that exits 1. */
function named(options = {}, fail = null) {
  const w = world(options)
  w.system.run = async (text, call) => {
    w.calls.push({ text, ...call })
    const [, verb, name] = / (up|down|reset) (\S+)$/.exec(text) ?? []
    if (verb === 'up' && w.upMs > 0) await sleep(w.upMs)
    const code = verb === 'up' && name === fail ? 1 : w.codes[verb] ?? 0
    if (verb === 'up' && code === 0) w.available -= w.drop
    if (verb === 'down' && code === 0) w.available += w.drop
    return code
  }
  return w
}
const busyOf = (w, one) => pool(w).stacks.filter((stack) => stack.lease === one.id && stack.state === 'busy').map((stack) => stack.n).sort((a, b) => a - b)

describe('113.7 DW-2: named stacks join the one pool', () => {
  it('eight named stacks start while memory allows (review M5); {stack} and SAEN_STACK_NAME the name, SAEN_STACK_ID the number; not measured', async () => {
    const w = named({ available: 12.5, drop: 0 })
    const settings = w.settings({ names: T(8) })
    for (let k = 1; k <= 8; k += 1) expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: k })
    expect(texts(w)).toEqual(T(8).map((name) => `scripts/stack.sh up ${name}`))
    expect(w.calls.map((call) => call.env.SAEN_STACK_ID)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8'])
    expect(w.calls.map((call) => call.env.SAEN_STACK_NAME)).toEqual(T(8))
    expect(pool(w).stacks.map((stack) => stack.name)).toEqual(T(8))
    expect(pool(w).sizes).toEqual([])
    w.available = 1
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ wait: 'stack: 8 of 8 busy; one more needs 1.5 GB, 1 GB free' })
  })
  it('a named stack that has to start needs room too, and every starting stack is counted (review M5)', async () => {
    const w = named({ available: 2, drop: 0 })
    expect(await stacks.take({ ...lease(w), stackCount: 2 }, w.settings({ names: T(2) }), w.system)).toEqual({ wait: expect.stringMatching(WAIT) })
    expect(w.calls).toEqual([])
  })
  it('a stack keeps its own name: a run whose settings name it otherwise never gets it, and its commands use the stored name (review H3)', async () => {
    const w = named({ available: 100 })
    const old = lease(w)
    await stacks.take(old, w.settings(), w.system) // a branch without names: stack 1 is `1`
    await stacks.give(old, w.system)
    const a = lease(w)
    expect(await stacks.take(a, w.settings({ names: T(3) }), w.system)).toEqual({ stack: 2 }) // not the free `1`
    expect(pool(w).stacks.map((stack) => [stack.n, stack.name, stack.state])).toEqual([[1, '1', 'free'], [2, 't2', 'busy']])
    const b = lease(w)
    expect(await stacks.take(b, w.settings(), w.system)).toEqual({ stack: 1 }) // the unnamed branch takes its own `1`
    await stacks.give(a, w.system) // after a take with other settings, the reset still names t2
    await stacks.give(b, w.system)
    expect(texts(w)).toEqual(['scripts/stack.sh up 1', 'scripts/stack.sh reset 1', 'scripts/stack.sh up t2', 'scripts/stack.sh reset t2', 'scripts/stack.sh reset 1'])
  })
  it('past the names it starts t9, t10, ... while memory allows, each measured, then waits', async () => {
    const w = named({ available: 3.2, drop: 0 })
    const settings = w.settings({ names: T(8) })
    for (let k = 1; k <= 8; k += 1) await stacks.take(lease(w), settings, w.system)
    w.drop = 1.5
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 9 })
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 10 })
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ wait: 'stack: 10 of 10 busy; one more needs 1.5 GB, 0.2 GB free' })
    expect(texts(w).slice(8)).toEqual(['scripts/stack.sh up t9', 'scripts/stack.sh up t10'])
    expect(pool(w).sizes).toEqual([1.5, 1.5])
    expect(stacks.list(w.system).map((one) => one.name)).toEqual([...T(10)])
  })
  it('a lease that wants 8 gets all 8 together; a second one gets none until they come back', async () => {
    const w = named({ available: 12.5, drop: 0 })
    const settings = w.settings({ names: T(8) })
    const [a, b] = [{ ...lease(w), stackCount: 8 }, { ...lease(w), stackCount: 8 }]
    expect(await stacks.take(a, settings, w.system)).toEqual({ stack: 1, stacks: [1, 2, 3, 4, 5, 6, 7, 8] })
    w.available = 0
    expect(await stacks.take(b, settings, w.system)).toEqual({ wait: expect.stringMatching(WAIT) })
    expect(busyOf(w, b)).toEqual([])
    expect(pool(w).stacks).toHaveLength(8)
    expect(await stacks.give(a, w.system)).toMatchObject({ stack: 1, act: 'free', stacks: expect.arrayContaining([{ stack: 8, act: 'free' }]) })
    expect(await stacks.take(b, settings, w.system)).toEqual({ stack: 1, stacks: [1, 2, 3, 4, 5, 6, 7, 8] })
  })
  it('none, never part: 3 free and room for 1 more, a lease that wants 5 takes nothing', async () => {
    const w = named({ available: 6.5, drop: 0 })
    const settings = w.settings({ names: T(3) })
    const first = { ...lease(w), stackCount: 3 }
    await stacks.take(first, settings, w.system)
    await stacks.give(first, w.system)
    w.available = 2
    const five = { ...lease(w), stackCount: 5 }
    expect(await stacks.take(five, settings, w.system)).toEqual({ wait: expect.stringMatching(WAIT) })
    expect(pool(w).stacks.map((stack) => stack.state)).toEqual(['free', 'free', 'free'])
    expect(busyOf(w, five)).toEqual([])
  })
  it('one of N that cannot start: the take fails and the lease keeps none of them', async () => {
    const w = named({ available: 100, drop: 0 }, 't2')
    const three = { ...lease(w), stackCount: 3 }
    await expect(stacks.take(three, w.settings({ names: T(3) }), w.system)).rejects.toThrow('stack t2 could not start: commands.stackUp exit 1')
    expect(busyOf(w, three)).toEqual([])
    expect(pool(w).stacks.every((stack) => stack.n !== 2 && stack.state === 'free')).toBe(true)
  })
  it('the changeover: a live own lease file of a named stack refuses the take; gone or missing, it adopts', async () => {
    const w = named({ available: 100, drop: 0 })
    const dir = temp('kit-stacks-old-')
    const settings = w.settings({ names: T(3), oldLeases: join(dir, '{stack}', 'lease') })
    mkdirSync(join(dir, 't2'))
    writeFileSync(join(dir, 't2', 'lease'), JSON.stringify({ owner: 'a builder', pid: process.pid, at: 'now' }))
    await expect(stacks.take(lease(w), settings, w.system)).rejects.toThrow(/own stack leases are live .*t2\/lease.*not adopted/)
    expect(w.calls).toEqual([])
    writeFileSync(join(dir, 't2', 'lease'), 'not a pid')
    await expect(stacks.take(lease(w), settings, w.system)).rejects.toThrow(/own stack leases are live/)
    rmSync(join(dir, 't2', 'lease'))
    mkdirSync(join(dir, 't2', 'lease')) // a folder where the file goes cannot be read: live (review H2)
    await expect(stacks.take(lease(w), settings, w.system)).rejects.toThrow(/own stack leases are live/)
    rmSync(join(dir, 't2', 'lease'), { recursive: true })
    writeFileSync(join(dir, 't2', 'lease'), JSON.stringify({ pid: spawnSync('true').pid })) // its process ended
    mkdirSync(join(dir, 't1'))
    const a = lease(w)
    expect(await stacks.take(a, settings, w.system)).toEqual({ stack: 1 })
    // review M1: while it holds t1 the broker's own lease file is there, and it is not live to the broker itself
    expect(JSON.parse(readFileSync(join(dir, 't1', 'lease'), 'utf8'))).toMatchObject({ owner: 'saen-broker', lease: a.id, pid: a.pid })
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 2 })
    await stacks.give(a, w.system)
    expect(existsSync(join(dir, 't1', 'lease'))).toBe(false)
    // a stack past the names whose own file is live is not started
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 1 })
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 3 })
    mkdirSync(join(dir, 't4'))
    writeFileSync(join(dir, 't4', 'lease'), String(process.pid))
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ wait: "stack: t4 is held by the repo's own lease file" })
    w.now += 60 * 60_000
    lease(w, { kind: 'wait' })
    expect(await stacks.sweep(w.settings({ names: T(3), oldLeases: join(dir, '{stack}', 'lease'), idleStopMin: 1 }), w.system)).toEqual([])
  })
  it('broker.stacks.ports: each stack holds the highest free ports, its commands get them, a lease never does', async () => {
    const w = named()
    const settings = { commands: COMMANDS, broker: { reserveMemGb: 0, ports: '20000-20009', stacks: { ports: 3 } } }
    await stacks.take(lease(w), settings, w.system)
    await stacks.take(lease(w), settings, w.system)
    expect(pool(w).stacks.map((stack) => stack.ports)).toEqual([[20007, 20008, 20009], [20004, 20005, 20006]])
    expect(w.calls[0].env).toMatchObject({ SAEN_PORTS: '20007,20008,20009', SAEN_PORT: '20007', SAEN_STACK_ID: '1' })
    expect(stacks.list(w.system)[1]).toMatchObject({ stack: 2, ports: [20004, 20005, 20006] })
    const ports = await import(pathToFileURL(join(SAEN, 'broker-ports.mjs')).href)
    const range = ports.rangeOf('20000-20009')
    expect(ports.choose(2, range, [], w.system).ports).toEqual([20000, 20001])
    expect(ports.choose(5, range, [], w.system)).toMatchObject({ ports: null, free: 4 })
    expect(await stacks.take(lease(w), { ...settings, broker: { ...settings.broker, ports: '20003-20009' } }, w.system))
      .toEqual({ wait: 'ports: 3 wanted, 1 free; the runs queued behind it wait too' })
  })
})

describe('113.7 DW-4: a run take() told to wait is one the sweep starts a stack for', () => {
  it('kept in the pool while it waits, a stack started for it once memory allows, dropped when it is gone', async () => {
    const w = named({ available: 1.5 })
    const settings = w.settings({ names: T(1) })
    await stacks.take(lease(w), settings, w.system) // t1 starts, and its 1.5 GB is gone
    const waiter = lease(w)
    expect(await stacks.take(waiter, settings, w.system)).toEqual({ wait: expect.stringMatching(WAIT) })
    expect(pool(w).waits).toEqual({ [waiter.id]: w.now })
    expect(await stacks.sweep(settings, w.system)).toEqual([])
    w.available = 10
    expect(await stacks.sweep(settings, w.system)).toEqual([expect.objectContaining({ stack: 2, act: 'start', why: "builder 'e2e' waits for a stack" })])
    expect(await stacks.take(waiter, settings, w.system)).toEqual({ stack: 2 })
    expect(pool(w).waits).toEqual({})
    const gone = lease(w)
    w.available = 0
    await stacks.take(gone, settings, w.system)
    end(w, gone)
    await stacks.sweep(settings, w.system)
    expect(pool(w).waits).toEqual({})
  })
})

describe('113.7 DW-5b: no stack starts or stops while a run is quiet on docker', () => {
  /** A lease quiet on docker; `running`: its command has started (it has a pgid). */
  const quietLease = (w, running = true, needs = []) => {
    const one = lease(w, { needs })
    writeFileSync(join(w.state, 'leases', `${one.id}.json`), JSON.stringify({ ...one, quiet: ['docker'], what: 'browser run', ...(running ? { pgid: one.pid } : {}) }), { mode: 0o600 })
    return one
  }
  it('two quiet runs that each still take their stack do not hold each other off (review H1)', async () => {
    const w = named({ available: 100 })
    const [a, b] = [quietLease(w, false, ['stack']), quietLease(w, false, ['stack'])]
    expect(await stacks.take(a, w.settings(), w.system)).toEqual({ stack: 1 })
    expect(await stacks.take(b, w.settings(), w.system)).toEqual({ stack: 2 })
  })
  it('a reset that fails while a run is quiet leaves the stack `stop failed`, not stopped (review M3)', async () => {
    const w = named({ available: 100, codes: { reset: 3 } })
    const one = lease(w)
    await stacks.take(one, w.settings(), w.system)
    const quiet = quietLease(w)
    expect(await stacks.give(one, w.system)).toEqual({ stack: 1, act: 'stop failed' })
    expect(texts(w).filter((text) => text.includes(' down '))).toEqual([])
    end(w, quiet)
    expect(await stacks.sweep(w.settings(), w.system)).toEqual([expect.objectContaining({ stack: 1, act: 'stop', why: 'stop failed before' })])
  })
  it('take waits instead of starting one, but still gives a free stack that is up', async () => {
    const w = named({ available: 100 })
    const settings = w.settings({ idleStopMin: 1 })
    const first = lease(w)
    await stacks.take(first, settings, w.system)
    await stacks.give(first, w.system)
    const quiet = quietLease(w)
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 1 })
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ wait: "stack: a start waits for builder 'browser run' (--quiet docker)" })
    expect(texts(w).filter((text) => text.includes(' up '))).toHaveLength(1)
    end(w, quiet)
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 2 })
  })
  it('sweep neither stops an idle stack nor starts one for a waiter while the quiet run lives', async () => {
    const w = named({ available: 100 })
    const settings = w.settings({ idleStopMin: 1 })
    const first = lease(w)
    await stacks.take(first, settings, w.system)
    await stacks.give(first, w.system)
    w.now += 5 * 60_000
    const quiet = quietLease(w)
    lease(w, { kind: 'wait' })
    expect(await stacks.sweep(settings, w.system)).toEqual([])
    expect(texts(w).filter((text) => / (up|down) /.test(`${text} `))).toHaveLength(1)
    end(w, quiet)
    expect(await stacks.sweep(settings, w.system)).toEqual(expect.arrayContaining([expect.objectContaining({ stack: 1, act: 'stop', why: 'idle 5 min' })]))
  })
})

// DW-5: real processes. Twelve node processes each take a stack from one pool with the real lock, real bash stack
// commands (a fake that sleeps and leaves a marker file; no container is started) and a memory figure that falls by
// 1.5 GB for each stack that is up (named ones too, review M5). Each holds its stack, prints when it got and gave it.
const DRIVER = `
import { appendFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { randomUUID } from 'node:crypto'
const [script, worktree, markers, baseGb, holdMs, settingsJson] = process.argv.slice(2)
const stacks = await import(pathToFileURL(script).href)
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
const GIB = 1024 ** 3
const up = () => readdirSync(markers).filter((name) => name.startsWith('extra-')).length
const system = { memory: () => ({ total: 64 * GIB, available: (Number(baseGb) - 1.5 * up()) * GIB }), err: () => {}, worktrees: () => [worktree], startLimitMs: 60000,
  log: (event) => appendFileSync(join(markers, 'events.jsonl'), JSON.stringify(event) + '\\n') }
const lease = { id: randomUUID(), repo: 'acme/site', worktree }
console.log(JSON.stringify({ ready: lease.id }))
while (!existsSync(join(markers, 'go'))) await sleep(5)
let [got, waited] = [null, false]
for (;;) { got = await stacks.take(lease, JSON.parse(settingsJson), system); if (got.wait === undefined) break; waited = true; await sleep(100) }
console.log(JSON.stringify({ id: lease.id, stack: got.stack, from: Date.now(), waited }))
await sleep(Number(holdMs))
console.log(JSON.stringify({ id: lease.id, to: Date.now() }))
await stacks.give(lease, system)
`
const FAKE = `#!/bin/bash
# a fake stack command: up takes a moment and leaves a marker (1.5 GB of memory) for the stack; reset does nothing
sleep 0.4; case "$1" in up) : > "$MARKERS/extra-$2" ;; esac; exit 0
`
async function twelveRuns(baseGb) {
  const [state, worktree, markers, bin] = [temp('kit-stacks-real-state-'), temp('kit-stacks-real-wt-'), temp('kit-stacks-real-marks-'), temp('kit-stacks-real-bin-')]
  writeFileSync(join(bin, 'driver.mjs'), DRIVER)
  writeFileSync(join(bin, 'stack.sh'), FAKE, { mode: 0o700 })
  const fake = join(bin, 'stack.sh')
  const settings = { commands: { stackUp: `bash ${fake} up {stack}`, stackDown: `bash ${fake} down {stack}`, stackReset: `bash ${fake} reset {stack}` }, broker: { reserveMemGb: 0, stacks: { names: T(8) } } }
  const env = { PATH: process.env.PATH, HOME: state, SAEN_STATE_DIR: state, MARKERS: markers, TMPDIR: tmpdir() }
  const runs = Array.from({ length: 12 }, () => {
    const child = spawn('nice', ['-n', '10', process.execPath, join(bin, 'driver.mjs'), SCRIPT, worktree, markers, String(baseGb), '2500', JSON.stringify(settings)], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    const run = { child, lines: [], err: '', done: null }
    let rest = ''
    child.stdout.on('data', (chunk) => { rest += chunk; const parts = rest.split('\n'); rest = parts.pop(); run.lines.push(...parts.map((line) => JSON.parse(line))) })
    child.stderr.on('data', (chunk) => { run.err += chunk })
    run.done = new Promise((done) => child.on('exit', (code) => done(code)))
    return run
  })
  const end = Date.now() + 30_000
  while (runs.some((run) => !run.lines.some((line) => line.ready))) { if (Date.now() > end) throw new Error('the runs did not start'); await sleep(20) }
  writeFileSync(join(markers, 'go'), '')
  const codes = await Promise.all(runs.map((run) => run.done))
  expect(codes, runs.map((run) => run.err).join('\n')).toEqual(Array(12).fill(0))
  const held = runs.map((run) => ({ ...run.lines.find((line) => line.stack !== undefined), ...run.lines.find((line) => line.to !== undefined) }))
  const events = readFileSync(join(markers, 'events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  return { held, events }
}
/** The most runs that held a stack at one moment, and whether two ever held one stack at once. */
function overlapOf(held) {
  const most = Math.max(...held.map((one) => held.filter((other) => other.from <= one.from && one.from < other.to).length))
  const shared = held.some((one, i) => held.some((other, k) => k !== i && other.stack === one.stack && other.from < one.to && one.from < other.to))
  return { most, shared }
}

describe('113.7 DW-5: 8 named stacks and 12 runs, real processes', () => {
  it('memory for 4 more: 8 named start at once, t9 to t12 start, all 12 hold a stack together, none shared', async () => {
    const { held, events } = await twelveRuns(18.5) // 12 x 1.5 GB fit, a 13th would not
    expect(new Set(held.map((one) => one.stack))).toEqual(new Set(Array.from({ length: 12 }, (_, i) => i + 1)))
    expect(overlapOf(held)).toEqual({ most: 12, shared: false })
    expect(held.filter((one) => one.waited)).toEqual([])
    expect(events.filter((event) => event.type === 'stack-start').map((event) => event.reason).sort()).toEqual(T(12).map((name) => `stack ${name}`).sort())
  }, 60_000)
  it('memory for 2 more: 10 hold at once, 2 wait for memory and then take a stack that comes back; none shared', async () => {
    const { held, events } = await twelveRuns(15.5) // 10 x 1.5 GB fit
    expect(new Set(held.map((one) => one.stack)).size).toBe(10)
    expect(overlapOf(held)).toEqual({ most: 10, shared: false })
    expect(held.filter((one) => one.waited)).toHaveLength(2)
    expect(events.filter((event) => event.type === 'stack-start')).toHaveLength(10)
  }, 60_000)
})

// ── story 119.17: a stack is asked whether it is fresh before it is handed out; a failed start rests ─────────────
const FRESH_TEXT = 'scripts/stack.sh fresh {stack}'
/** git as stack-fresh.mjs asks it: local main and HEAD each hold `text` as commands.stackFresh (null: not set). */
const gitWith = (text, head = text) => (cwd, args) => {
  if (args[0] === 'rev-parse') return args[3] === 'refs/heads/main^{commit}' ? { status: 0, stdout: `${'a'.repeat(40)}\n` } : { status: 1, stdout: '' }
  if (args[0] !== 'cat-file') return { status: 1, stdout: '' }
  const value = args[2].startsWith('HEAD:') ? head : text
  return { status: 0, stdout: JSON.stringify(value === null ? { layers: ['core'] } : { commands: { stackFresh: value } }) }
}
/** named() with commands.stackFresh set: `fresh(n, w)` answers the check of stack n (a code or { code, first }). */
function freshWorld(options = {}, fresh = () => 0) {
  const w = named(options)
  const run = w.system.run
  w.asked = []
  w.system.git = gitWith(FRESH_TEXT)
  w.system.run = async (text, call) => {
    const n = / fresh (\d+)$/.exec(text)?.[1]
    if (n === undefined) return run(text, call)
    w.calls.push({ text, ...call }), w.asked.push(Number(n))
    return fresh(Number(n), w)
  }
  return w
}
/** Two stacks up and free again (stack 1 and 2), the pool full (no room for a third). */
async function twoFree(w, settings = w.settings({ max: 2 })) {
  const [a, b] = [lease(w), lease(w)]
  const off = w.system.git
  w.system.git = gitWith(null) // the first takes start them: not asked
  await stacks.take(a, settings, w.system), await stacks.take(b, settings, w.system)
  await stacks.give(a, w.system), await stacks.give(b, w.system)
  w.system.git = off
  w.calls.length = 0
  return settings
}

describe('119.17 DW-3: take asks a free stack first; stale is reset and asked again; not fresh goes back to free', () => {
  it('R13: stack 1 is stale (seeded for main) until its reset ran; the run gets it only after the reset', async () => {
    let reset = false
    const w = freshWorld({ available: 100 }, () => (reset ? 0 : { code: 1, first: 'stale: seeded for main' }))
    const settings = await twoFree(w)
    const run = w.system.run
    w.system.run = async (text, call) => { if (/ reset 1$/.test(text)) reset = true; return run(text, call) }
    const one = lease(w)
    expect(await stacks.take(one, settings, w.system)).toEqual({ stack: 1 })
    expect(texts(w)).toEqual(['scripts/stack.sh fresh 1', 'scripts/stack.sh reset 1', 'scripts/stack.sh fresh 1'])
    expect(w.calls[0]).toMatchObject({ cwd: one.worktree, limitMs: 60_000, env: expect.objectContaining({ SAEN_STACK_ID: '1', SAEN_STACK_NAME: '1' }) })
    expect(pool(w).stacks.find((stack) => stack.n === 1)).toEqual(expect.objectContaining({ state: 'busy', lease: one.id }))
    expect(pool(w).stacks.find((stack) => stack.n === 1).by).toBeUndefined()
    expect(pool(w).fresh['1']).toEqual({ state: 'fresh', why: 'exit 0', time: new Date(w.now).toISOString() })
    expect(stacks.list(w.system).find((row) => row.stack === 1).fresh).toEqual(pool(w).fresh['1'])
  })
  it('still stale after its reset: free again, `fresh` holds the answer, `stack-stale` logged, the next free stack is asked', async () => {
    const w = freshWorld({ available: 100 }, (n) => (n === 1 ? { code: 1, first: 'stale: seeded for main' } : 0))
    const settings = await twoFree(w)
    const one = lease(w)
    expect(await stacks.take(one, settings, w.system)).toEqual({ stack: 2 })
    expect(texts(w)).toEqual(['scripts/stack.sh fresh 1', 'scripts/stack.sh reset 1', 'scripts/stack.sh fresh 1', 'scripts/stack.sh fresh 2'])
    expect(pool(w).stacks.map((stack) => [stack.n, stack.state])).toEqual([[1, 'free'], [2, 'busy']])
    expect(pool(w).fresh['1']).toMatchObject({ state: 'stale', why: 'stale: seeded for main' })
    expect(w.events).toContainEqual(expect.objectContaining({ type: 'stack-stale', lease: one.id, reason: 'stack 1 stale: stale: seeded for main' }))
  })
  it('no free stack is fresh and there is room: a new stack starts (it is not asked)', async () => {
    const w = freshWorld({ available: 100 }, () => ({ code: 1, first: 'old' }))
    const settings = await twoFree(w, w.settings({ max: 3 }))
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 3 })
    expect(w.asked).toEqual([1, 1, 2, 2])
    expect(texts(w).at(-1)).toBe('scripts/stack.sh up 3')
  })
  it('B-8: every stack answers exit 2 and there is no room: one rejection, not a wait; each asked once, no reset', async () => {
    const w = freshWorld({ available: 100 }, () => ({ code: 2 }))
    const settings = await twoFree(w)
    await expect(stacks.take(lease(w), settings, w.system)).rejects.toThrow(/^no fresh stack: 2 stale or unknown; first: exit 2$/)
    expect(texts(w)).toEqual(['scripts/stack.sh fresh 1', 'scripts/stack.sh fresh 2'])
    expect(pool(w).stacks.map((stack) => [stack.n, stack.state, stack.by])).toEqual([[1, 'free', undefined], [2, 'free', undefined]])
  })
  it('B-1: the branch\'s own commands.stackFresh differs: refused, nothing runs, not handed out', async () => {
    const w = freshWorld({ available: 100 })
    const settings = await twoFree(w)
    w.system.git = gitWith(FRESH_TEXT, 'true')
    await expect(stacks.take(lease(w), settings, w.system)).rejects.toThrow("no fresh stack: 2 stale or unknown; first: commands.stackFresh differs from the default branch's")
    expect(w.calls).toEqual([])
    expect(pool(w).fresh['1'].state).toBe('refused')
  })
  it('B-6: two takes at once with one free stack and no room: one gets it, the other sees it `resetting` and waits', async () => {
    const seen = []
    const w = freshWorld({ available: 100 }, async (n, world) => { seen.push(pool(world).stacks.find((s) => s.n === n).state); await sleep(150); return 0 })
    const settings = w.settings({ max: 1 })
    const first = lease(w)
    w.system.git = gitWith(null)
    await stacks.take(first, settings, w.system), await stacks.give(first, w.system)
    w.system.git = gitWith(FRESH_TEXT)
    const [a, b] = [lease(w), lease(w)]
    const got = await Promise.all([stacks.take(a, settings, w.system), sleep(30).then(() => stacks.take(b, settings, w.system))])
    expect(got).toEqual([{ stack: 1 }, { wait: 'stack: 1 of 1 busy; one more needs 1.5 GB, 98.5 GB free' }])
    expect(seen).toEqual(['resetting'])
    expect(w.asked).toEqual([1])
  })
  it('without commands.stackFresh on the default refs nothing is asked and nothing changes (the 1.9.7 take)', async () => {
    const w = freshWorld({ available: 100 })
    const settings = await twoFree(w)
    w.system.git = gitWith(null)
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 1 })
    expect(w.calls).toEqual([])
    expect(pool(w).fresh).toBeUndefined()
  })
})

describe('119.17 DW-4: a stackUp that fails is reported once with its last lines and rests 30 minutes', () => {
  it('stack 2 prints `address already in use`: one rejection holding it, `rests`, the next take starts stack 3 (B-5 at 5 min); at 31 min 2 may start', async () => {
    const w = named({ available: 100 })
    const run = w.system.run
    w.system.run = async (text, call) => (/ up 2$/.test(text) ? (w.calls.push({ text, ...call }), { code: 1, tail: 'Error: address already in use', first: 'Error: address already in use' }) : run(text, call))
    const settings = w.settings()
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 1 })
    await expect(stacks.take(lease(w), settings, w.system)).rejects.toThrow(/^stack 2 could not start: commands\.stackUp exit 1; its last lines: Error: address already in use$/)
    expect(pool(w).rests).toEqual({ 2: { startFailed: new Date(w.now).toISOString(), log: 'Error: address already in use' } })
    expect(pool(w).stacks.map((stack) => stack.n)).toEqual([1])
    w.now += 5 * 60_000
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 3 })
    expect(stacks.list(w.system).find((row) => row.stack === 2)).toMatchObject({ state: 'start failed', rest: { log: 'Error: address already in use' } })
    lease(w, { kind: 'wait' }) // a waiting run: the sweep starts none on number 2 either
    w.system.run = run
    expect(await stacks.sweep(settings, w.system)).toEqual([expect.objectContaining({ stack: 4, act: 'start' })])
    w.now += 26 * 60_000
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 4 }) // the free one the sweep started
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ stack: 2 })
    expect(pool(w).rests).toEqual({})
  })
  it('the real runner: the last 20 lines of the output, escaped, are kept and named in the rejection', async () => {
    const w = world()
    const up = 'for i in $(seq 1 25); do echo "line $i"; done; echo "port 5432: address already in use" >&2; exit 1 # {stack}'
    const system = { ...w.system, run: stacks.SYSTEM.run, env: () => ({ PATH: process.env.PATH }) }
    const failed = stacks.take(lease(w), w.settings({}, { stackUp: up }), system)
    await expect(failed).rejects.toThrow(/^stack 1 could not start: commands\.stackUp exit 1; its last lines: line 7\n[^]*\nport 5432: address already in use$/)
    expect(pool(w).rests['1'].log.split('\n')).toHaveLength(20)
  })
})

describe('119.17 DW-5: no check and no reset while a run is quiet; a stack a live lease holds is never reset', () => {
  it('a quiet run lives: the free stack is not asked, not reset and not handed out; the take waits', async () => {
    const w = freshWorld({ available: 100 }, () => ({ code: 1, first: 'old' }))
    const settings = await twoFree(w)
    const quiet = lease(w, { needs: [] })
    writeFileSync(join(w.state, 'leases', `${quiet.id}.json`), JSON.stringify({ ...quiet, quiet: ['docker'], what: 'browser run', pgid: quiet.pid }), { mode: 0o600 })
    expect(await stacks.take(lease(w), settings, w.system)).toEqual({ wait: "stack: a start waits for builder 'browser run' (--quiet docker)" })
    expect(w.calls).toEqual([])
    expect(pool(w).stacks.map((stack) => stack.state)).toEqual(['free', 'free'])
  })
  it('B-3: a stale stack busy under a live lease is never asked or reset; the take starts another', async () => {
    const w = freshWorld({ available: 100 }, () => ({ code: 1, first: 'old' }))
    w.system.git = gitWith(null)
    const holder = lease(w)
    await stacks.take(holder, w.settings(), w.system)
    w.system.git = gitWith(FRESH_TEXT)
    expect(await stacks.take(lease(w), w.settings(), w.system)).toEqual({ stack: 2 })
    expect(texts(w)).toEqual(['scripts/stack.sh up 1', 'scripts/stack.sh up 2'])
    expect(pool(w).stacks.find((stack) => stack.n === 1)).toMatchObject({ state: 'busy', lease: holder.id })
  })
})

describe('119.17 B-7: a 1.9.7 broker and a 1.9.8 broker on one state folder', () => {
  /** The 1.9.7 broker-stacks.mjs (tests/fixtures/kit/kit-1.9.7, as the v1.9.7 tag has it) beside this kit's modules. */
  async function old() {
    const here = temp('kit-stacks-197-')
    for (const name of readdirSync(SAEN).filter((file) => file.endsWith('.mjs'))) copyFileSync(join(SAEN, name), join(here, name))
    copyFileSync(join(REPO, 'tests', 'fixtures', 'kit', 'kit-1.9.7', 'broker-stacks.mjs'), join(here, 'broker-stacks.mjs'))
    return import(pathToFileURL(join(here, 'broker-stacks.mjs')).href)
  }
  it('the 1.9.7 take reads the pool with `fresh` and `rests`, passes over the stack a 1.9.8 take holds `resetting`, and answers a stack', async () => {
    const v197 = await old()
    expect(readFileSync(join(REPO, 'tests', 'fixtures', 'kit', 'kit-1.9.7', 'broker-stacks.mjs'), 'utf8')).not.toMatch(/stack-fresh/)
    let open
    const asked = new Promise((done) => { open = done })
    let finish
    const held = new Promise((done) => { finish = done })
    const w = freshWorld({ available: 100 }, async () => (open(), await held, 0))
    const settings = await twoFree(w, w.settings({ max: 'auto' }))
    const newer = stacks.take(lease(w), settings, w.system)
    await asked
    const mid = pool(w)
    expect(mid.stacks.find((stack) => stack.n === 1)).toMatchObject({ state: 'resetting', by: { pid: ME } })
    writeFileSync(join(w.state, 'stacks', poolFiles(w)[0]), JSON.stringify({ ...mid, rests: { 9: { startFailed: new Date(w.now).toISOString(), log: 'x' } }, fresh: { 2: { state: 'stale', why: 'old', time: new Date(w.now).toISOString() } } }), { mode: 0o600 })
    const older = { ...w.system, run: async (text, call) => (w.calls.push({ text, ...call }), 0) }
    expect(await v197.take(lease(w), settings, older)).toEqual({ stack: 2 }) // 1.9.7 knows no freshness: the free stack 2
    expect(pool(w)).toMatchObject({ rests: { 9: expect.any(Object) }, fresh: { 2: expect.any(Object) } }) // kept by its write
    finish()
    expect(await newer).toEqual({ stack: 1 })
    expect(pool(w).stacks.map((stack) => [stack.n, stack.state])).toEqual([[1, 'busy'], [2, 'busy']])
    expect(v197.list(w.system).map((row) => row.state)).toEqual(['busy', 'busy'])
  })
})
