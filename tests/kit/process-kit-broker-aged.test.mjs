/**
 * process-kit-broker-aged.test.mjs — story 116.16: the AGED GRANT of the queue's head. `kit/core/.saen/broker.mjs`
 * (step), `broker-status.mjs` (agedOf, the status mark), `broker-log.mjs` (the `aged` event) and `opt-in.mjs`
 * (broker.starveMinutes).
 *
 * Outside load (busy cores no lease explains) can leave a waiting run 0 free CPUs for as long as it lasts. The head that
 * waited broker.starveMinutes (2 when not set) is granted its CPU minimum when the broker's own booking holds it
 * (CPUs - reserve - live grants), measured room or not; one at a time: the next head starts its own clock then.
 *
 * The machine of every broker test: 32 CPUs, reserve 4, 64 GB available, live caps off (no scope, no command starts).
 * A live `final` lease of this test process (the holder) is written first; its use reads 0, so the busy cores are all
 * unexplained. The broker's clock (system.wall) is the test's own: it is moved forward by hand; the broker's looks run
 * on real timers (one a second). Each state folder is a new folder under the temporary folder.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const GIB = 1024 ** 3
const MIN = 60_000
const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
let broker
let optIn
beforeAll(async () => {
  ;[broker, optIn] = await Promise.all(['broker.mjs', 'opt-in.mjs'].map((name) => import(/* @vite-ignore */ pathToFileURL(join(CORE, name)).href)))
})
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(what, test, ms = 10_000) {
  const end = Date.now() + ms
  for (;;) {
    const value = test()
    if (value) return value
    if (Date.now() > end) throw new Error(`waited ${ms} ms for ${what}`)
    await sleep(25)
  }
}

/** A broker system on the test's clock (l.now), `busy` cores busy, and the holder lease of `holderCpu` CPUs. */
function lab({ busy = 27, holderCpu = 2, broker: extra = {} } = {}) {
  const [state, here, home] = [temp('kit-aged-state-'), temp('kit-aged-here-'), temp('kit-aged-home-')]
  const settings = { commands: {}, workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off', ...extra } }
  const l = { state, now: Date.now(), busy, out: '', err: '', runs: [] }
  l.system = {
    ...broker.SYSTEM, cwd: () => home, stateDir: () => state, cpus: () => 32, loadavg: () => [l.busy, l.busy, l.busy], busyCores: () => l.busy,
    cpuUse: () => 0, wall: () => l.now, memory: () => ({ total: 128 * GIB, available: 64 * GIB }), memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings }), env: () => ({ PATH: '/usr/bin:/bin', HOME: home }),
    here: () => here, repo: () => ({}), loadWatch: () => null, out: (text) => (l.out += text), err: (text) => (l.err += text),
    onSignals: () => () => {}, every: () => () => {},
  }
  const me = broker.SYSTEM.identity(process.pid)
  mkdirSync(join(state, 'leases'), { mode: 0o700 })
  const holder = { id: randomUUID(), pid: process.pid, bootId: me.bootId, start: me.start, class: 'final', what: 'holder', cpu: { min: holderCpu, max: holderCpu, grant: holderCpu }, mem: { min: 1, max: 1, grant: 1 }, since: l.now }
  writeFileSync(join(state, 'leases', `${holder.id}.json`), JSON.stringify(holder), { mode: 0o600 })
  /** Starts a 1-CPU (or `cpu`), 1 GB builder; its entry: { what, got (the lease or the error, once settled), stop }. */
  l.builder = (what, cpu = 1) => {
    const abort = new AbortController()
    const run = { what, got: undefined, stop: () => abort.abort() }
    broker.acquire({ class: 'builder', what, cpu: { min: cpu, max: 4 }, mem: { min: 1, max: 1 }, abort: abort.signal }, l.system)
      .then((lease) => (run.got = lease), (error) => (run.got = error))
    l.runs.push(run)
    return run
  }
  l.waiting = () => readdirSync(join(state, 'leases')).filter((name) => name.endsWith('.wait')).length
  l.events = () => (existsSync(join(state, 'leases', 'events.jsonl')) ? readFileSync(join(state, 'leases', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [])
  l.end = async () => {
    for (const run of l.runs) run.stop()
    await until('every run settled', () => l.runs.every((run) => run.got !== undefined))
    for (const run of l.runs) if (run.got && !(run.got instanceof Error)) await broker.release(run.got.id, l.system)
  }
  return l
}

describe('116.16 (1): the head waits broker.starveMinutes, then gets its CPU minimum; the next head waits its own', () => {
  it('27 busy of 32, reserve 4, a 2-CPU holder live: free 0, booking 26; A then B, 1 CPU each', async () => {
    const l = lab()
    try {
      const start = l.now
      const a = l.builder('head a')
      await until('a waits', () => l.waiting() === 1)
      l.now += 1_000
      const b = l.builder('next b')
      await until('b waits', () => l.waiting() === 2)
      await sleep(1_500)
      expect([a.got, b.got]).toEqual([undefined, undefined]) // 0 free: neither starts on measured room
      l.now = start + 2 * MIN - 1_000 // A has waited 1 min 59 s as head: not yet
      await sleep(1_500)
      expect(a.got).toBe(undefined)
      l.now = start + 2 * MIN // 2 min
      await until('a is granted', () => a.got !== undefined)
      expect(a.got).toMatchObject({ what: 'head a', aged: true, cpu: { min: 1, grant: 1 } }) // its minimum, never its max of 4
      const events = l.events()
      expect(events.filter((one) => one.type === 'aged').map((one) => one.what)).toEqual(['head a'])
      expect(events.find((one) => one.type === 'grant' && one.what === 'head a')).toMatchObject({ aged: true, booked: { cpu: 1 } })
      expect(events.find((one) => one.type === 'aged')).toMatchObject({ lease: a.got.id, cpu: 1 })
      // B is the head now; the booking still holds its minimum (32 - 4 - 2 - 1 = 25), but its own clock starts here
      await sleep(2_000)
      expect(b.got).toBe(undefined)
      l.now += 2 * MIN - 2_000
      await sleep(2_000)
      expect(b.got, 'the next head is not granted at once').toBe(undefined)
      l.now += 3_000 // past its own 2 min as head
      await until('b is granted', () => b.got !== undefined)
      expect(b.got).toMatchObject({ what: 'next b', aged: true, cpu: { grant: 1 } })
      expect(l.events().filter((one) => one.type === 'aged').map((one) => one.what)).toEqual(['head a', 'next b'])
    } finally {
      await l.end()
    }
  }, 30_000)
})

describe('116.16 (2): with the booking full there is no aged grant', () => {
  it('a 28-CPU holder fills 32 - 4: a 1-CPU head still waits after 30 min on the clock', async () => {
    const l = lab({ holderCpu: 28 })
    try {
      const a = l.builder('no room')
      await until('it waits', () => l.waiting() === 1)
      for (const step of [3, 10, 30]) {
        l.now += step * MIN
        await sleep(1_500)
        expect(a.got, `${step} min more`).toBe(undefined)
      }
      expect(l.events().some((one) => one.type === 'aged')).toBe(false)
    } finally {
      await l.end()
    }
    expect(l.runs[0].got).toBeInstanceOf(Error)
  }, 30_000)
  it('the booking leaves 1 CPU (a 27-CPU holder): a head that asks 2 never ages; one that asks 1 does, at the edge', async () => {
    const two = lab({ holderCpu: 27 })
    try {
      const a = two.builder('two cpus', 2)
      await until('it waits', () => two.waiting() === 1)
      two.now += 10 * MIN
      await sleep(2_000)
      expect(a.got).toBe(undefined)
    } finally {
      await two.end()
    }
    const one = lab({ holderCpu: 27 })
    try {
      const a = one.builder('one cpu')
      await until('it waits', () => one.waiting() === 1)
      one.now += 2 * MIN
      await until('it is granted', () => a.got !== undefined)
      expect(a.got).toMatchObject({ aged: true, cpu: { grant: 1 } }) // 32 - 4 - 27 = 1: the booking holds its minimum
    } finally {
      await one.end()
    }
  }, 30_000)
})

describe('116.16 (3): broker.starveMinutes sets the minutes; a bad value is settings in error', () => {
  it('starveMinutes 5: not granted at 2 or 4 min 59 s, granted at 5 min', async () => {
    const l = lab({ broker: { starveMinutes: 5 } })
    try {
      const start = l.now
      const a = l.builder('five')
      await until('it waits', () => l.waiting() === 1)
      for (const at of [2 * MIN, 5 * MIN - 1_000]) {
        l.now = start + at
        await sleep(1_500)
        expect(a.got, `at ${at} ms`).toBe(undefined)
      }
      l.now = start + 5 * MIN
      await until('it is granted', () => a.got !== undefined)
      expect(a.got).toMatchObject({ aged: true, cpu: { grant: 1 } })
    } finally {
      await l.end()
    }
  }, 30_000)

  /** A git repo in a temporary folder whose work tree holds .saen/process.json with `broker`. */
  const repo = (brokerGroup) => {
    const dir = temp('kit-aged-repo-')
    expect(spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir }).status).toBe(0)
    mkdirSync(join(dir, '.saen'))
    writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ broker: brokerGroup }))
    return dir
  }
  it('1 to 60 whole minutes are read; 0, 61, 1.5, "2" and null are errors that name the key', () => {
    for (const good of [1, 2, 60]) {
      const read = optIn.readWorkTreeSettings(repo({ starveMinutes: good }))
      expect(read.errors).toEqual([])
      expect(read.settings.broker.starveMinutes).toBe(good)
    }
    for (const bad of [0, 61, 1.5, '2', null]) {
      const read = optIn.readWorkTreeSettings(repo({ starveMinutes: bad }))
      expect(read.ok, JSON.stringify(bad)).toBe(false)
      expect(read.errors.join('\n')).toContain('broker.starveMinutes: must be a whole number from 1 to 60')
    }
  })
  it('absent from the read settings when not set; `show` prints it only when set', () => {
    const unset = repo({})
    expect('starveMinutes' in optIn.readWorkTreeSettings(unset).settings.broker).toBe(false)
    const show = (dir) => spawnSync(process.execPath, [join(CORE, 'opt-in.mjs'), 'show'], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir } })
    expect(show(unset).stdout).not.toContain('starveMinutes')
    const set = show(repo({ starveMinutes: 7 }))
    expect(set.status, set.stderr).toBe(0)
    expect(set.stdout).toContain('broker.starveMinutes: 7\n')
  })
})

describe('116.16 (4): with measured room a head is granted at once, by the normal grant', () => {
  it('10 busy of 32 beside a 2-CPU holder: granted on the first look, no `aged` event, no mark; then, the room gone, the next head ages', async () => {
    const l = lab({ busy: 10 })
    try {
      const a = l.builder('room')
      await until('it is granted', () => a.got !== undefined, 5_000)
      expect(a.got).toMatchObject({ what: 'room' })
      expect(a.got.aged).toBe(undefined)
      expect(a.got.cpu.grant).toBe(4) // its max: the normal grant, not the minimum
      expect(l.events().filter((one) => one.type === 'grant').map((one) => one.aged)).toEqual([undefined])
      expect(l.events().some((one) => one.type === 'aged')).toBe(false)
      // the contrast: outside load takes the measured room (31 busy), so the next head starts only by age
      l.busy = 31
      const b = l.builder('starved')
      await until('it waits', () => l.waiting() === 1)
      l.now += 2 * MIN
      await until('it is granted', () => b.got !== undefined)
      expect(b.got).toMatchObject({ aged: true, cpu: { grant: 1 } })
      expect(l.events().filter((one) => one.type === 'aged').map((one) => one.what)).toEqual(['starved'])
    } finally {
      await l.end()
    }
  }, 15_000)
})

describe('116.16 (5): `status` marks an aged lease', () => {
  it('the aged lease\'s line ends with `aged grant`; the holder\'s does not', async () => {
    const l = lab()
    try {
      const start = l.now
      const a = l.builder('marked')
      await until('it waits', () => l.waiting() === 1)
      l.now = start + 2 * MIN
      await until('it is granted', () => a.got !== undefined)
      expect(await broker.main(['status'], l.system)).toBe(0)
      const lines = l.out.split('\n')
      expect(lines.find((line) => line.includes("'marked'"))).toMatch(/ {2}aged grant$/)
      expect(lines.find((line) => line.includes("'holder'"))).not.toContain('aged')
    } finally {
      await l.end()
    }
  }, 15_000)
})
