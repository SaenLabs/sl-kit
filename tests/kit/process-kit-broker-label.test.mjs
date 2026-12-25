/**
 * process-kit-broker-label.test.mjs — story 119.17 DW-7: a lease label (`--what`) may hold parentheses, in all three
 * places that read it: broker.mjs (WHAT and its refusal text), check-records.mjs (a record's `what`) and workers.mjs
 * (`hold --what`). Shell signs stay refused.
 *
 * broker.mjs runs in this process with a test system (its own state folder under the temporary folder, CPUs, memory,
 * settings and fake children), as process-kit-broker.test.mjs does; workers.mjs runs as a node child with a temporary
 * HOME (childEnv). KIT_BROKER_SCRIPT can name another copy of broker.mjs.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { childEnv } from '../setup/no-real-home.mjs'

const REPO = join(__dirname, '..', '..')
const SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_BROKER_SCRIPT ?? join(SAEN, 'broker.mjs')
const GIB = 1024 ** 3
const LABEL = 'hand test (t6)'

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, what, limit = 30_000) {
  const end = Date.now() + limit
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await sleep(10)
  }
}

let broker, RECORDS
beforeAll(async () => {
  broker = await import(pathToFileURL(SCRIPT).href)
  RECORDS = await import(pathToFileURL(join(SAEN, 'check-records.mjs')).href)
})

const HOME = temp('kit-label-home-')
const BASE_ENV = { PATH: process.env.PATH ?? '', HOME, TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const SETTINGS = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'auto' } }
let nextPid = 2_146_000_000 // above any real PID: a signal to its group reaches no process
function fakeChild() {
  const child = new EventEmitter()
  Object.assign(child, { pid: nextPid++, exitCode: null, signalCode: null })
  child.kill = () => {}
  child.end = (code) => (Object.assign(child, { exitCode: code }), child.emit('exit', code, null))
  return child
}
/** broker.mjs main with a test system: 10 CPUs, 64 GB with 32 free, no load, fake children (l.spawned). */
function lab({ cwd = HOME, repo = {} } = {}) {
  const state = temp('kit-label-state-')
  const l = { state, err: '', spawned: [] }
  l.system = {
    ...broker.SYSTEM, cwd: () => cwd, stateDir: () => state, cpus: () => 10, loadavg: () => [0, 0, 0], busyCores: () => null,
    memory: () => ({ total: 64 * GIB, available: 32 * GIB }), memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings: SETTINGS }), env: () => BASE_ENV, here: () => temp('kit-label-here-'),
    repo: () => repo, out: () => {}, err: (text) => (l.err += text), onSignals: () => () => {},
    spawn: (program, args, env) => { const child = fakeChild(); l.spawned.push({ program, args, env, child }); return child },
  }
  l.run = (args) => broker.main(args, l.system)
  return l
}
/** Runs `<args> -- node x` and ends its fake child with 0; the exit code. */
async function ran(l, args, command = ['node', 'x']) {
  const done = l.run(['run', ...args, '--', ...command])
  await until(() => l.spawned.length === 1, 'the start')
  l.spawned[0].child.end(0)
  return done
}

describe('119.17 DW-7 and B-4: the label pattern ^[A-Za-z0-9 ._()-]{1,64}$', () => {
  it('broker.mjs run --what \'hand test (t6)\': accepted, the lease carries it', async () => {
    const l = lab()
    expect(await ran(l, ['--cpu', '1-2', '--what', LABEL])).toBe(0)
    expect(l.err).toContain(`broker: builder '${LABEL}' starts with`)
  })
  it('B-4: `hand test $(id)` and `a;b` are refused (exit 2, nothing started), the refusal names ( and )', async () => {
    for (const bad of ['hand test $(id)', 'a;b', 'x'.repeat(65), '']) {
      const l = lab()
      expect(await l.run(['run', '--what', bad, '--', 'node', 'x']), bad).toBe(2)
      expect(l.spawned, bad).toEqual([])
    }
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text).toContain('const WHAT = /^[A-Za-z0-9 ._()-]{1,64}$/')
    expect(text).toContain("'the label must be 1 to 64 letters, digits, spaces, . _ - ( or )'")
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
  })
  it('the same pattern in check-records.mjs and workers.mjs (WHAT; workers\' stored HELD_WHAT too)', () => {
    expect(readFileSync(join(SAEN, 'check-records.mjs'), 'utf8')).toContain('const WHAT = /^[A-Za-z0-9 ._()-]{1,64}$/')
    const workers = readFileSync(join(SAEN, 'workers.mjs'), 'utf8')
    expect(workers).toContain('const WHAT = /^[A-Za-z0-9 ._()-]{1,64}$/')
    expect(workers).toContain('const HELD_WHAT = /^[A-Za-z0-9 ._()-]{1,128}$/')
  })
  it('workers.mjs hold --what \'hand test (t6)\' runs its command and writes the hold; `a;b` is refused', () => {
    const [home, state] = [temp('kit-label-workers-'), temp('kit-label-workers-state-')] // a state folder of its own, as process-kit-workers.test.mjs gives
    const env = childEnv({ HOME: home, XDG_CONFIG_HOME: join(home, '.config'), SAEN_STATE_DIR: state })
    const ok = spawnSync(process.execPath, [join(SAEN, 'workers.mjs'), 'hold', '--what', LABEL, '--', process.execPath, '-e', 'process.exit(0)'], { env, encoding: 'utf8', timeout: 30_000 })
    expect([ok.status, ok.stderr]).toEqual([0, expect.stringMatching(/^workers: hold [0-9a-f-]{36}\n/)])
    expect(readFileSync(join(state, 'holds.jsonl'), 'utf8')).toContain(`"what":"${LABEL}"`)
    const bad = spawnSync(process.execPath, [join(SAEN, 'workers.mjs'), 'hold', '--what', 'a;b', '--', process.execPath, '-e', 'process.exit(0)'], { env, encoding: 'utf8', timeout: 30_000 })
    expect(bad.status).toBe(2)
    expect(bad.stderr).toMatch(/^workers: the arguments are missing, unknown or badly shaped\n/)
  })
})

describe('119.17 B-9: broker.mjs run --record own-tests --what \'x (t6)\'', () => {
  it('the record is written and read back (check-records.mjs read)', async () => {
    const dir = temp('kit-label-record-')
    const git = (...args) => {
      const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, env: BASE_ENV, encoding: 'utf8' })
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
      return r.stdout.trim()
    }
    git('init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'a.test.mjs'), 'export {}\n')
    git('add', '-A'), git('commit', '-q', '-m', 'one')
    const repo = { repo: 'fixture-0123456789ab', worktree: dir }
    const l = lab({ cwd: dir, repo })
    expect(await ran(l, ['--record', 'own-tests', '--story', '12.1', '--what', 'x (t6)'], ['node', '--test', 'a.test.mjs'])).toBe(0)
    const read = RECORDS.read({ kind: 'own-tests' }, { ...RECORDS.SYSTEM, stateDir: () => l.state, cwd: () => dir, repo: () => repo })
    expect(read).toEqual([expect.objectContaining({ kind: 'own-tests', story: '12.1', what: 'x (t6)', exit: 0, commit: git('rev-parse', 'HEAD') })])
  })
})
