/**
 * process-kit-broker-final-least.test.mjs — story 116.5 (ruling R4): a final or release run with no --cpu asks a least
 * of 4 CPUs (classRange), and while another run waits behind it is granted that least from the booked room, never the
 * lent room, so it starts on the free room and does not hold a builder behind it.
 *
 * The proof runs the real broker (`kit/core/.saen/broker.mjs` acquire and release, real lease files of this process in
 * a state folder under the temporary folder, real waits and wakes). The computer is given as 32 CPUs, load 0 and 200 GB
 * available, so that "7 CPUs free" is exact on a loaded machine; the free room is shaped with real leases. The same
 * scene runs on 1.9.2's broker, extracted from git (`7a6e337`, tag v1.9.2), where the final waits (its least is 12 with
 * commands.unitAll set). One scene gives the broker a fake user systemd so that lending is on (the lent room).
 *
 * KIT_BROKER_SCRIPT can name another copy.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const BROKER_SCRIPT = process.env.KIT_BROKER_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'broker.mjs')
const BASE = '7a6e337' // kit 1.9.2
const GIB = 1024 ** 3
const LONG = 60_000
const ROOT = 'user.slice/user-1000.slice/user@1000.service'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function newState() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-broker-least-')))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, what, limit = 20_000) {
  const end = Date.now() + limit
  for (;;) {
    if (await test()) return
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await sleep(10)
  }
}
const names = (state, end) => (existsSync(join(state, 'leases')) ? readdirSync(join(state, 'leases')).filter((n) => n.endsWith(end)) : [])
const leaseFiles = (state) => names(state, '.json').map((n) => JSON.parse(readFileSync(join(state, 'leases', n), 'utf8')))

let head
let caps
let old = null
let oldWhy = ''
beforeAll(async () => {
  head = await import(pathToFileURL(BROKER_SCRIPT).href)
  caps = await import(pathToFileURL(join(dirname(BROKER_SCRIPT), 'broker-caps.mjs')).href)
  const archive = spawnSync('git', ['-C', REPO, 'archive', '--format=tar', BASE, 'kit/core/.saen'], { maxBuffer: 256 * 1024 * 1024 })
  if (archive.status !== 0) return void (oldWhy = `git archive ${BASE} failed: ${String(archive.stderr).trim()}`)
  const dir = newState()
  const tar = spawnSync('tar', ['-x', '-C', dir], { input: archive.stdout })
  if (tar.status !== 0) return void (oldWhy = `tar failed: ${String(tar.stderr).trim()}`)
  old = await import(pathToFileURL(join(dir, 'kit', 'core', '.saen', 'broker.mjs')).href)
}, LONG)

const UNIT_ALL = { commands: { unitAll: 'npm test' }, fullCheck: { minShards: 6, cpuPerShard: 2 }, workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } }

/** A broker system of `mod` on a computer of 32 CPUs (room 28 beside the reserve of 4), load 0, 200 GB free. */
function systemOf(mod, state, settings, more = {}) {
  return {
    ...mod.SYSTEM, cwd: () => REPO, stateDir: () => state, here: () => state, repo: () => ({}), cpus: () => 32, loadavg: () => [0, 0, 0], busyCores: () => null,
    memory: () => ({ total: 256 * GIB, available: 200 * GIB }), memoryUse: () => 0, settings: () => ({ ok: true, errors: [], settings }), err: () => {}, ...more,
  }
}

/**
 * The scene: real leases take 21 + 7 of the 28 CPUs; a builder (no --cpu: 1-4) queues; a final queues (`final`: its
 * spec beside the class); the 7-CPU lease ends, so 7 CPUs are free with both queued. Returns the final's and the
 * builder's leases as they stand 3 s later (null: still waiting), and how long the final took to start.
 */
async function scene(mod, { settings = UNIT_ALL, final = {} } = {}) {
  const state = newState()
  const system = systemOf(mod, state, settings)
  const big = await mod.acquire({ class: 'builder', what: 'big', cpu: { min: 21, max: 21 } }, system)
  const gate = await mod.acquire({ class: 'builder', what: 'gate', cpu: { min: 7, max: 7 } }, system)
  const stop = new AbortController()
  const builder = mod.acquire({ class: 'builder', what: 'queued', abort: stop.signal }, system).catch((error) => error)
  await until(() => names(state, '.wait').length === 1, 'the builder queues')
  const fin = mod.acquire({ class: 'final', what: 'final', abort: stop.signal, ...final }, system).catch((error) => error)
  await until(() => names(state, '.wait').length === 2, 'the final queues')
  const leaseOf = (what) => leaseFiles(state).find((one) => one.what === what) ?? null
  const seen = async (what, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (leaseOf(what) !== null) return true; return false }
  const freed = Date.now()
  await mod.release(gate.id, system) // 7 CPUs free now, with the builder and the final queued
  const started = await seen('final', 3_000)
  const ms = Date.now() - freed
  await seen('queued', 3_000)
  const found = { final: leaseOf('final'), builder: leaseOf('queued'), ms: started ? ms : null }
  stop.abort()
  for (const one of await Promise.all([fin, builder])) if (typeof one?.id === 'string') await mod.release(one.id, system)
  await mod.release(big.id, system)
  expect(names(state, '.json').concat(names(state, '.wait'))).toEqual([])
  return found
}

describe('116.5 DW-1: classRange gives final and release a least of 4 CPUs; explicit ranges and set classCpu as before', () => {
  it('32 CPUs with commands.unitAll: final 4-21, release 4-21; the full check\'s own least stays 12 (leastCpus)', () => {
    expect(caps.classRange('final', UNIT_ALL, 32)).toEqual({ min: 4, max: 21 })
    expect(caps.classRange('release', UNIT_ALL, 32)).toEqual({ min: 4, max: 21 })
    expect(caps.leastCpus(UNIT_ALL)).toBe(12)
  })
  it('a broker.classCpu other than half-3/4 gives its own range, as before', () => {
    expect(caps.classRange('final', { ...UNIT_ALL, broker: { classCpu: { final: '6-10' } } }, 32)).toEqual({ min: 6, max: 10 })
    expect(caps.classRange('release', { broker: { classCpu: { release: '9' } } }, 32)).toEqual({ min: 9, max: undefined })
  })
})

describe('116.5 DW-2, DW-3, DW-4: 7 CPUs free and a builder queued, on the real broker', () => {
  it('a final with no --cpu starts at once on its least of 4 CPUs (4 to 7) and the builder behind it starts too', async () => {
    const { final, builder, ms } = await scene(head)
    expect(final, 'the final started').not.toBeNull()
    expect(ms).toBeLessThan(3_000)
    expect(final.cpu).toEqual({ min: 4, max: 21, grant: 4 }) // its least, as a run waits behind it
    expect(final.cpu.grant).toBeGreaterThanOrEqual(4)
    expect(final.cpu.grant).toBeLessThanOrEqual(7)
    expect(final.scope).toBeUndefined() // a lease of acquire() alone (the full check's): no scope, never raised later
    expect(builder, 'the builder is not held').not.toBeNull()
    expect(builder.cpu.grant).toBe(3) // 7 free less the final's 4
  }, LONG)

  it('on 1.9.2 the same final waits (least 12 with commands.unitAll) and holds the builder behind it', async (context) => {
    if (old === null) return void (process.stdout.write(`1.9.2 side skipped: ${oldWhy}\n`), context.skip())
    const { final, builder } = await scene(old)
    expect(final).toBeNull()
    expect(builder).toBeNull()
  }, LONG)

  it('the full check\'s own spec (leastCpus x as full-check-results.mjs planOf asks: 12-21) still waits with 7 free', async () => {
    const range = caps.classRange('final', UNIT_ALL, 32)
    const least = caps.leastCpus(UNIT_ALL)
    const { final, builder } = await scene(head, { final: { cpu: { min: Math.max(range.min, least), max: Math.max(least, range.max) } } })
    expect(final).toBeNull() // no shards start below the check's own minimum of 12
    expect(builder).toBeNull() // and, as in 1.9.2, a final at the head holds the builder
  }, LONG)

  it('an explicit --cpu, and a set broker.classCpu.final, are granted the free room as before (the builder stays queued)', async () => {
    const explicit = await scene(head, { final: { cpu: { min: 4, max: 7 } } })
    expect([explicit.final?.cpu.grant, explicit.builder]).toEqual([7, null])
    const set = await scene(head, { settings: { ...UNIT_ALL, broker: { ...UNIT_ALL.broker, classCpu: { final: '4-7' } } } })
    expect([set.final?.cpu.grant, set.builder]).toEqual([7, null])
  }, LONG)

  it('with nothing queued behind it the final is granted the free room up to its most, as before', async () => {
    const state = newState()
    const system = systemOf(head, state, UNIT_ALL)
    const big = await head.acquire({ class: 'builder', what: 'big', cpu: { min: 21, max: 21 } }, system)
    const final = await head.acquire({ class: 'final', what: 'final' }, system)
    expect(final.cpu).toEqual({ min: 4, max: 21, grant: 7 })
    await head.release(final.id, system)
    await head.release(big.id, system)
  }, LONG)
})

/** A user systemd that answers (caps on, so lending is on); set-property succeeds; nothing else runs. */
function systemd() {
  const missing = () => Object.assign(new Error('missing'), { code: 'ENOENT' })
  return {
    platform: 'linux',
    env: () => ({ PATH: '/usr/bin:/bin', XDG_RUNTIME_DIR: '/run/user/1000' }),
    readFile: (path) => {
      if (path === '/sys/fs/cgroup/cgroup.controllers') return Buffer.from('cpuset cpu io memory pids\n')
      if (path === `/sys/fs/cgroup/${ROOT}/cgroup.controllers`) return Buffer.from('cpu memory pids\n')
      throw missing()
    },
    exec: (program, args) => {
      if (program === 'systemctl' && args[1] === 'show') return { status: 0, text: `SystemState=running\nControlGroup=/${ROOT}\n` }
      if (program === 'systemctl' && args[1] === 'set-property') return { status: 0, text: '' }
      return { why: 'missing' }
    },
  }
}
/** Writes a lease's use samples: two readings 14 s apart with no CPU used (lendRoom counts it at its minimum). */
function idle(state, id) {
  const folder = join(state, 'use')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const now = Date.now()
  writeFileSync(join(folder, `${id}.json`), JSON.stringify({ samples: [{ at: now - 15_000, cpuS: 5 }, { at: now - 1_000, cpuS: 5 }] }), { mode: 0o600 })
}

describe('116.5 DW-2: the least comes from the booked room, never the lent room', () => {
  // 10 CPUs, reserve 2: room 8. A lender holds 7 (minimum 1) and uses none, so 1 CPU is free by booking and 7 are lent.
  // The final (classRange: 4-6) needs 4: it fits only the lent room.
  const SETTINGS = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 2, reserveMemGb: 8, caps: 'auto' } }
  async function lent(queued, scopedLender = false, more = {}) {
    const state = newState()
    const system = { ...systemOf(head, state, SETTINGS), ...systemd(), cpus: () => 10, memory: () => ({ total: 64 * GIB, available: 32 * GIB }), ...more }
    const lender = await head.acquire({ class: 'builder', what: 'lender', cpu: { min: 1, max: 7 }, ...(scopedLender ? { scoped: true } : {}) }, system)
    expect(lender.cpu.grant).toBe(7)
    more.started?.() // the scene's load rises once the lender holds its 7
    idle(state, lender.id)
    const stop = new AbortController()
    // a builder that cannot fit the booked room and cannot borrow (no scope): it waits behind the final
    const builder = queued ? head.acquire({ class: 'builder', what: 'queued', cpu: { min: 2, max: 2 }, abort: stop.signal }, system).catch((error) => error) : null
    if (queued) await until(() => names(state, '.wait').length === 1, 'the builder queues')
    const fin = head.acquire({ class: 'final', what: 'final', scoped: true, abort: stop.signal }, system).catch((error) => error)
    await until(() => names(state, '.wait').length >= (queued ? 2 : 0) || leaseFiles(state).some((one) => one.what === 'final'), 'the final queues')
    await sleep(1_500)
    const found = leaseFiles(state).find((one) => one.what === 'final') ?? null
    stop.abort()
    for (const one of await Promise.all([fin, builder])) if (typeof one?.id === 'string') await head.release(one.id, system)
    await head.release(lender.id, system)
    return found
  }
  it('alone, the final borrows the lent room, as 1.9.x does', async () => {
    const final = await lent(false)
    expect(final).toMatchObject({ lent: true, cpu: { min: 4, max: 6 } })
  }, LONG)
  // final review L2: the lent room is capped by the measured busy cores, the load only where they cannot be read; a
  // load of 45 on 10 CPUs (waiters, not work) with 1 CPU busy no longer lends nothing
  const loaded = (busy) => {
    let load = 0
    return { loadavg: () => [load, load, load], busyCores: () => busy, started: () => (load = 45) }
  }
  it('a load of 45 with 1 CPU busy: the lent room is counted by the busy cores, so the final still borrows', async () => {
    const final = await lent(false, false, loaded(1))
    expect(final).toMatchObject({ lent: true, cpu: { min: 4, max: 6 } })
  }, LONG)
  it('the same load with the busy cores unread lends nothing: the final waits (the load fallback)', async () => {
    expect(await lent(false, false, loaded(null))).toBeNull()
  }, LONG)
  it('with a run queued behind it, it does not borrow: it waits for the booked room', async () => {
    expect(await lent(true)).toBeNull()
  }, LONG)
  // final review M1: the lender started by `run` (in a scope) gives its unused CPUs back for the final, which then
  // starts on the booked room at its least; before the fix the head was counted as lent to, so nothing was given back
  it('with a run queued behind it and a lender in a scope, the lender gives back and the final starts at its least', async () => {
    const final = await lent(true, true)
    expect(final, 'the final started on the room given back').not.toBeNull()
    expect(final.cpu.grant).toBe(4)
    expect(final.lent).toBeUndefined()
    expect(final.small).toBeUndefined() // the mark stays on the wait entry
  }, LONG)
})

describe('final review M1: lendsTo never counts a small head with a run behind it as lent to', () => {
  const run = (id, more = {}) => ({ id, class: 'final', scoped: true, cpu: { min: 4, max: 6 }, mem: { min: 1, max: 4 }, ...more })
  const [free, lentRoom] = [{ cpu: 1, mem: 20 }, { cpu: 7, mem: 20 }]
  it('a small head last in the queue, or a head without the mark, is lent to; a small head with one behind is not', async () => {
    const status = await import(pathToFileURL(join(dirname(BROKER_SCRIPT), 'broker-status.mjs')).href)
    const small = run('a', { small: true })
    const behind = { ...run('b'), class: 'builder', cpu: { min: 2, max: 2 } }
    expect(status.lendsTo(small, free, lentRoom, [small])).toBe(true)
    expect(status.lendsTo(small, free, lentRoom, [small, behind])).toBe(false)
    expect(status.lendsTo(run('a'), free, lentRoom, [run('a'), behind])).toBe(true)
    expect(status.lendsTo(small, free, lentRoom)).toBe(true) // no queue given: as before
  })
})
