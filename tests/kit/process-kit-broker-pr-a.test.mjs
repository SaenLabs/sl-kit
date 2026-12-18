/**
 * process-kit-broker-pr-a.test.mjs — kit 1.8.0 PR review A: the broker's run as real processes (M2: its own process
 * group, and the reap of that group only; H2: rule 6 while another process reads the lease).
 *
 * `broker.mjs run` runs as its own node process through a runner file that passes a test system (12 CPUs, no load,
 * fixed memory and settings) with broker-idle.mjs beside it. Every state folder is a new folder under the temporary
 * folder; only processes this file starts are signalled, each checked by its identity first.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'broker.mjs')
const LONG = 60_000
const scratch = []
const pids = []
let ledger
beforeAll(async () => { ledger = await import(pathToFileURL(join(CORE, 'run-ledger.mjs')).href) })
afterAll(() => {
  for (const one of pids) {
    const now = ledger.identity(one.pid)
    if (now.is === 'running' && now.start === one.start) try { process.kill(one.pid, 'SIGKILL') } catch { /* gone */ }
  }
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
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
    await sleep(20)
  }
}
const running = (pid) => ledger.identity(pid).is === 'running'
const keep = (pid) => { const id = ledger.identity(pid); if (id.is === 'running') pids.push(id); return id }

/** A runner folder: the runner file and broker-idle.mjs beside it (real, or with a fast test clock). */
function runnerFolder(settings, { fast = false } = {}) {
  const here = temp('kit-broker-pr-a-')
  const real = JSON.stringify(pathToFileURL(join(CORE, 'broker-idle.mjs')).href)
  writeFileSync(join(here, 'broker-idle.mjs'), fast
    ? [`import * as real from ${real}`, 'const T0 = Date.now()',
        'export const SYSTEM = Object.freeze({ ...real.SYSTEM, wall: () => T0 + (Date.now() - T0) * 60,',
        '  every: (ms, fn) => real.SYSTEM.every(100, fn), sleep: (ms) => new Promise((done) => setTimeout(done, ms / 60)) })',
        'export const { idleOf, review, stop, reap, watchOwn } = real', ''].join('\n')
    : `export * from ${real}\n`)
  writeFileSync(join(here, 'runner.mjs'),
    `import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}\n` +
    `process.exitCode = await main(process.argv.slice(2), { ...SYSTEM, here: () => ${JSON.stringify(here)}, cpus: () => 12, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 64 * 2 ** 30, available: 32 * 2 ** 30 }), settings: () => ({ ok: true, errors: [], settings: ${JSON.stringify(settings)} }) })\n`)
  return here
}
const SETTINGS = { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } }

describe('PR review A M2: the run gets a process group of its own; the reap ends only that group', () => {
  it('a process that shares the group the broker was started in (and leads) is never signalled; the command\'s leftover is', async () => {
    const here = runnerFolder(SETTINGS)
    const state = temp('kit-broker-pr-a-state-')
    const [before, left] = [join(here, 'before.pid'), join(here, 'left.pid')]
    // sh leads a new group, starts `sleep 301` in it, then becomes the broker (exec): the broker leads that group
    const text = `sleep 301 & echo $! > '${before}'; exec '${process.execPath}' '${join(here, 'runner.mjs')}' run --cpu 1 --what m2 -- /bin/sh -c "sleep 302 & echo \\$! > '${left}'"`
    const child = spawn('/bin/sh', ['-c', text], { cwd: here, env: { PATH: process.env.PATH, HOME: here, SAEN_STATE_DIR: state }, stdio: ['ignore', 'ignore', 'pipe'], detached: true })
    let err = ''
    child.stderr.on('data', (data) => (err += data))
    const ended = new Promise((done) => child.on('exit', (code) => done(code)))
    await until(() => existsSync(before) && readFileSync(before, 'utf8').trim() !== '', 'the sleep before the broker')
    const sibling = keep(Number(readFileSync(before, 'utf8')))
    expect(await ended, err).toBe(0)
    const leftover = Number(readFileSync(left, 'utf8'))
    await until(() => !running(leftover), 'the leftover of the command reaped')
    expect(running(sibling.pid), 'the sleep started before the broker, in its group').toBe(true)
    expect(sibling.group).toBe(child.pid)
    const events = readFileSync(join(state, 'leases', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    expect(events.find((one) => one.type === 'reap')).toMatchObject({ count: 1 })
    process.kill(sibling.pid, 'SIGKILL')
  }, LONG)
})

describe('the command\'s group is recorded even when its leader has ended before the broker looks (CI, 7d65f92)', () => {
  it('a leader that is already a zombie when runCommand reads it still gives started({ pgid, pgidStart })', async () => {
    const log = await import(pathToFileURL(join(CORE, 'broker-log.mjs')).href)
    const { SYSTEM } = await import(pathToFileURL(SCRIPT).href)
    const here = temp('kit-broker-pr-a-zombie-')
    const left = join(here, 'left.pid')
    const state = (pid) => { try { return /\) ([A-Za-z]) /.exec(readFileSync(`/proc/${pid}/stat`, 'latin1'))?.[1] } catch { return null } }
    // the broker taken off the CPU between the spawn and its look: the command has run and ended (a zombie node has not reaped)
    const slow = { ...SYSTEM, spawn: (...args) => {
      const child = SYSTEM.spawn(...args)
      const end = Date.now() + 10_000
      while (state(child.pid) !== 'Z' && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
      return child
    } }
    const seen = []
    const code = await log.runCommand(['/bin/sh', '-c', `sleep 303 & echo $! > '${left}'`], 1, { PATH: process.env.PATH }, (group) => seen.push(group), slow)
    const leftover = keep(Number(readFileSync(left, 'utf8')))
    expect(code).toBe(0)
    expect(seen).toEqual([{ pgid: leftover.group, pgidStart: expect.stringMatching(/^\d+$/) }])
    process.kill(leftover.pid, 'SIGKILL')
  }, LONG)
})
