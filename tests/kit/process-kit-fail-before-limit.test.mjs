/**
 * process-kit-fail-before-limit.test.mjs: story 119.11, a fail-before probe has a time limit and a stopped probe is
 * never proof (`kit/core/.saen/fail-before-limit.mjs` runLimited).
 *
 * The probes are small node programs started for real, in a temporary folder, with childEnv's environment (no real
 * home). The limit is given in fractions of a minute so a case ends in about a second; one case (B-1) waits the real
 * 10 s grace before SIGKILL. The group rules (never PID 1 or this process's group) and the default limit use a fake
 * system with fake timers.
 *
 * KIT_FAIL_BEFORE_LIMIT can name another copy of the module (to show these tests failing on a broken one).
 */
import { describe, it, expect, afterAll, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { childEnv } from '../setup/no-real-home.mjs'

const REPO = join(__dirname, '..', '..')
const MODULE = process.env.KIT_FAIL_BEFORE_LIMIT ?? join(REPO, 'kit', 'core', '.saen', 'fail-before-limit.mjs')
const load = () => import(/* @vite-ignore */ pathToFileURL(MODULE).href)

const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
function temp() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-fb-limit-')))
  scratch.push(dir)
  return dir
}
const wait = (ms) => new Promise((done) => setTimeout(done, ms))
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function until(test, what, limit = 10_000) {
  const end = Date.now() + limit
  while (!test()) {
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await wait(20)
  }
}
/** Starts `code` as a node probe through runLimited: { result, ms, handle }. */
async function probe(code, minutes, { system, stdio, onStart } = {}) {
  const { runLimited, SYSTEM } = await load()
  const dir = temp()
  let handle = null
  const since = Date.now()
  const running = runLimited({ program: process.execPath, args: ['-e', code], cwd: dir, env: childEnv({ DIR: dir }),
    stdio: stdio ?? ['ignore', 'ignore', 'ignore'], onChild: (one) => (handle = one) }, minutes, { ...SYSTEM, ...system })
  if (onStart) await onStart(dir, () => handle)
  const result = await running
  return { result, ms: Date.now() - since, dir }
}
const READY = "require('node:fs').writeFileSync(process.env.DIR + '/ready', String(process.pid));"
const SLEEP = 'setInterval(() => {}, 1000);'

describe('DW-1: runLimited stops a probe at its limit; the limit hit is not proven', () => {
  it('a probe that sleeps for ever ends at the limit: SIGTERM to its group, limitHit, why limit', async () => {
    const { result, ms } = await probe(SLEEP, 0.01, { system: { graceMs: 2_000 } })
    expect(result).toMatchObject({ limitHit: true, why: 'limit', signal: 'SIGTERM', code: null })
    expect(ms).toBeGreaterThanOrEqual(550)
    expect(ms).toBeLessThan(2_500) // SIGTERM ended it: no SIGKILL needed
  }, 20_000)
  it('a probe that ends by itself is as it ended: exit 1 with no signal has why null', async () => {
    const { result } = await probe('process.exit(1)', 0.5)
    expect(result).toEqual({ code: 1, signal: null, error: null, limitHit: false, why: null })
    const { result: passed } = await probe('process.exit(0)', 0.5)
    expect(passed).toMatchObject({ code: 0, limitHit: false, why: null })
  }, 20_000)
  it('a probe ended by a signal of its own is stopped by that signal', async () => {
    const { result } = await probe("process.kill(process.pid, 'SIGTERM')", 0.5)
    expect(result).toMatchObject({ signal: 'SIGTERM', limitHit: false, why: 'stopped by SIGTERM' })
  }, 20_000)
  it('B-1: a child that left the group, ignores SIGTERM and keeps the pipe open is killed at the limit plus 10 s', async () => {
    const code = "const { spawn } = require('node:child_process');" +
      "const kid = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)\"]," +
      " { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });" +
      "require('node:fs').writeFileSync(process.env.DIR + '/kid', String(kid.pid));" +
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"
    const { result, ms, dir } = await probe(code, 0.01, { stdio: ['ignore', 'pipe', 'pipe'] })
    expect(result).toMatchObject({ limitHit: true, why: 'limit', signal: 'SIGKILL' })
    expect(ms).toBeGreaterThanOrEqual(600 + 10_000 - 100)
    expect(ms).toBeLessThan(600 + 10_000 + 4_000)
    const kid = Number(readFileSync(join(dir, 'kid'), 'utf8'))
    await until(() => !alive(kid), 'the child to be gone', 2_000)
  }, 30_000)
  it('B-2: a probe that exits 1 after its child was killed by SIGKILL, past its limit, is not proven', async () => {
    const code = "const { spawn } = require('node:child_process');" +
      "const kid = spawn(process.execPath, ['-e', \"process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)\"]," +
      " { detached: true, stdio: 'ignore' });" +
      "process.on('SIGTERM', () => { kid.kill('SIGKILL'); kid.on('exit', () => process.exit(1)) });" +
      'setInterval(() => {}, 1000)'
    const { result } = await probe(code, 0.01, { system: { graceMs: 3_000 } })
    expect(result).toMatchObject({ code: 1, signal: null, limitHit: true, why: 'limit' })
  }, 20_000)
})

describe('DW-3: a probe stopped from outside is not proven, even with exit 1', () => {
  for (const signal of ['SIGINT', 'SIGTERM']) {
    it(`${signal} passed on by the caller: stopped by ${signal}, though the probe exits 1`, async () => {
      const code = `process.on('${signal}', () => process.exit(1)); ${READY} ${SLEEP}`
      const { result } = await probe(code, 1, {
        onStart: async (dir, handle) => {
          await until(() => existsSync(join(dir, 'ready')) && handle() !== null, 'the probe to start')
          handle().kill(signal)
        },
      })
      expect(result).toEqual({ code: 1, signal: null, error: null, limitHit: false, why: `stopped by ${signal}` })
    }, 20_000)
  }
  it('a stop passed on reaches the groups under the probe too', async () => {
    const code = "const { spawn } = require('node:child_process');" +
      "const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });" +
      "require('node:fs').writeFileSync(process.env.DIR + '/kid', String(kid.pid));" +
      "process.on('SIGTERM', () => {}); " + READY + SLEEP
    let kid = null
    const { result } = await probe(code, 1, {
      system: { graceMs: 1_000 },
      onStart: async (dir, handle) => {
        await until(() => existsSync(join(dir, 'ready')) && existsSync(join(dir, 'kid')) && handle() !== null, 'the probe')
        kid = Number(readFileSync(join(dir, 'kid'), 'utf8'))
        handle().kill('SIGTERM')
      },
    })
    expect(result).toMatchObject({ limitHit: false, why: 'stopped by SIGTERM' })
    await until(() => !alive(kid), 'the child to be gone', 2_000)
  }, 20_000)
})

describe('the groups signalled and the default limit (a fake system)', () => {
  function fake(rows) {
    const child = new EventEmitter()
    child.pid = 5000
    const sent = []
    const system = {
      spawn: () => child, table: () => rows, pid: () => 4000, graceMs: 10_000,
      killGroup: (pgid, signal) => { if (signal !== 0) sent.push([pgid, signal]); else throw new Error('ESRCH') },
    }
    return { child, sent, system }
  }
  it('never PID 0 or 1 or this process\'s group; every group under the probe; SIGKILL 10 s after SIGTERM', async () => {
    vi.useFakeTimers()
    try {
      const { runLimited } = await load()
      const rows = [{ pid: 4000, ppid: 1, pgid: 3000 }, { pid: 5000, ppid: 4000, pgid: 5000 },
        { pid: 5001, ppid: 5000, pgid: 5001 }, { pid: 5002, ppid: 5001, pgid: 3000 }, { pid: 5003, ppid: 5000, pgid: 1 },
        { pid: 9000, ppid: 1, pgid: 9000 }]
      const { child, sent, system } = fake(rows)
      const running = runLimited({ program: 'x', args: [] }, 1, system)
      await vi.advanceTimersByTimeAsync(59_999)
      expect(sent).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(sent).toEqual([[5000, 'SIGTERM'], [5001, 'SIGTERM']])
      await vi.advanceTimersByTimeAsync(9_999)
      expect(sent.length).toBe(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(sent.slice(2)).toEqual([[5000, 'SIGKILL'], [5001, 'SIGKILL']])
      child.emit('exit', null, 'SIGKILL')
      await vi.advanceTimersByTimeAsync(200)
      expect(await running).toEqual({ code: null, signal: 'SIGKILL', error: null, limitHit: true, why: 'limit' })
    } finally {
      vi.useRealTimers()
    }
  })
  it('no minutes, or not a number above 0: the default limit of 10 minutes', async () => {
    vi.useFakeTimers()
    try {
      const { runLimited, DEFAULT_MINUTES, GRACE_MS } = await load()
      expect([DEFAULT_MINUTES, GRACE_MS]).toEqual([10, 10_000])
      for (const minutes of [undefined, 0, -1, Number.NaN]) {
        const { child, sent, system } = fake([])
        const running = runLimited({ program: 'x', args: [] }, minutes, system)
        await vi.advanceTimersByTimeAsync(10 * 60_000 - 1)
        expect(sent).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        expect(sent).toEqual([[5000, 'SIGTERM']])
        child.emit('exit', null, 'SIGTERM')
        await vi.advanceTimersByTimeAsync(200)
        expect(await running).toMatchObject({ limitHit: true, why: 'limit' })
      }
    } finally {
      vi.useRealTimers()
    }
  })
})
