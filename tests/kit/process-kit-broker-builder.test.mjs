/**
 * process-kit-broker-builder.test.mjs — story 112.26: a builder's broker runs stay its own size, and its lease has an
 * end time (broker-run.mjs, broker-builder.mjs).
 *
 * Every test has its own state folder under the system's temporary folder, a test system with its own CPUs, memory
 * and settings, and fake children: no command really runs.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core', '.saen')
const GIB = 1024 ** 3
const lines = (name) => readFileSync(join(CORE, name), 'utf8').split('\n').length - 1

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}
const HOME = temp('kit-builder-home-')
const load = (name) => import(/* @vite-ignore */ pathToFileURL(join(CORE, name)).href)
let broker
let brokerRun
beforeAll(async () => { [broker, brokerRun] = await Promise.all([load('broker.mjs'), load('broker-run.mjs')]) })

let nextPid = 2_146_100_000 // above any real PID
function fakeChild() {
  const child = new EventEmitter()
  Object.assign(child, { pid: nextPid++, exitCode: null, signalCode: null, kill: () => {} })
  child.end = (code) => (Object.assign(child, { exitCode: code }), child.emit('exit', code, null))
  return child
}
/** A test system: 32 CPUs, reserve 4, 64 GB with 48 available, no load. Its children wait for end(code). */
function lab({ cwd = HOME, env = {} } = {}) {
  const state = temp('kit-builder-state-')
  const l = { state, out: '', err: '', spawned: [] }
  const settings = { commands: {}, workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } }
  const here = temp('kit-builder-here-')
  l.system = {
    ...broker.SYSTEM, cwd: () => cwd, stateDir: () => state, cpus: () => 32, loadavg: () => [0, 0, 0],
    memory: () => ({ total: 64 * GIB, available: 48 * GIB }), memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings }),
    env: () => ({ PATH: '/usr/bin:/bin', HOME, ...env }), here: () => here, repo: () => ({}), loadWatch: () => null,
    out: (text) => (l.out += text), err: (text) => (l.err += text), onSignals: () => () => {},
    spawn: (program, args, given) => {
      const child = fakeChild()
      l.spawned.push({ program, args, env: given, child })
      return child
    },
  }
  l.run = (...args) => broker.main(args, l.system)
  return l
}
async function until(test, what, limit = 30_000) {
  const end = Date.now() + limit
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await new Promise((done) => setTimeout(done, 10))
  }
}

describe('DW-0: the run code lives in broker-run.mjs, behaviour unchanged', () => {
  it('broker.mjs is 470 lines or fewer and broker-run.mjs exports run and command', () => {
    expect(lines('broker.mjs')).toBeLessThanOrEqual(470)
    expect(typeof brokerRun.run).toBe('function')
    expect(typeof brokerRun.command).toBe('function')
  })
  it('a builder run starts its command with the lease in its environment and returns its exit code', async () => {
    const l = lab()
    const done = l.run('run', '--', 'node', '-e', '1')
    await until(() => l.spawned.length === 1, `the start (${l.err})`)
    expect(l.spawned[0].env.SAEN_LEASE).toMatch(/^[0-9a-f-]{36}$/)
    l.spawned[0].child.end(7)
    expect(await done).toBe(7)
  })
})
