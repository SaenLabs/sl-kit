/**
 * process-kit-no-machine-file.test.mjs — 118 fix pass: no test reads the owner's real machine file (prod-guard.mjs).
 *
 * tests/setup/no-machine-file.mjs (vitest.config.mjs setupFiles) hides the real machine paths from every test process.
 * This test proves it works: through the same file it puts a stand-in "real" machine file (a bad one, which refuses
 * every lease) underneath the hiding, shows that with the hiding lifted prod-guard.mjs's own readers find it and an
 * ordinary broker lease (a test system that injects no machine readers) is refused, and that with the hiding on, as in
 * every other test, the same lease is granted with no prod reserve. No real file under /etc or the home folder is made.
 */
import { describe, it, expect, afterEach, afterAll } from 'vitest'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Read before this file loads the setup file itself: set only when vitest.config.mjs's setupFiles ran it.
const SETUP_RAN = globalThis[Symbol.for('saen-kit.tests.no-machine-file')] !== undefined
const { HIDDEN, hiding, hidingNow, reset, standIn } = await import('../setup/no-machine-file.mjs')

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const load = (name) => import(/* @vite-ignore */ pathToFileURL(join(CORE, name)).href)
const GIB = 1024 ** 3
const scratch = []
const temp = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}
afterEach(() => reset())
afterAll(() => { for (const dir of scratch) rmSync(dir, { recursive: true, force: true }) })

const ETC = '/etc/saen-kit/machine.json'
const USER = join(userInfo().homedir, '.config', 'saen-kit', 'machine.json')

/** A bad "real" user machine file underneath the hiding, and no root one (whatever this computer has). */
function badStandIn() {
  const dir = temp('kit-no-machine-')
  writeFileSync(join(dir, 'user.json'), 'not json\n', { mode: 0o600 })
  standIn({ [ETC]: join(dir, 'no-etc.json'), [USER]: join(dir, 'user.json') })
}
/** An ordinary broker test system: its own state folder, CPUs, memory and settings; no machine readers. */
function brokerSystem(broker) {
  const state = temp('kit-no-machine-state-')
  return {
    ...broker.SYSTEM, stateDir: () => state, cpus: () => 16, loadavg: () => [0, 0, 0], busyCores: () => null,
    memory: () => ({ total: 64 * GIB, available: 48 * GIB }), memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings: { workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } } }),
    env: () => ({ PATH: '/usr/bin:/bin' }), out: () => {}, err: () => {}, onSignals: () => () => {}, loadWatch: () => null,
  }
}

describe('118 fix: every test process sees no machine file unless it injects one', () => {
  it('the setup file is loaded and hides the two machine paths and the remembered file', () => {
    expect(SETUP_RAN).toBe(true)
    expect(hidingNow()).toBe(true)
    expect(HIDDEN).toEqual(expect.arrayContaining([ETC, USER, join(userInfo().homedir, '.saen-kit', 'check-records', 'prod-machine.json')]))
    expect(process.env.NODE_OPTIONS).toContain('no-machine-file.mjs')
  })
  it('with the hiding lifted, a stand-in real file is read by prod-guard.mjs and an ordinary broker lease is refused', async () => {
    const [guard, broker] = [await load('prod-guard.mjs'), await load('broker.mjs')]
    badStandIn()
    hiding(false)
    expect(guard.machineOf({ stateDir: () => temp('kit-no-machine-state-') })).toMatchObject({ state: 'bad', path: USER })
    await expect(broker.acquire({ class: 'builder', what: 'x' }, brokerSystem(broker))).rejects.toMatchObject({ exit: 3 })
  })
  it('with the hiding on (every test), the same stand-in is not seen: state none, and the broker lease is granted', async () => {
    const [guard, broker] = [await load('prod-guard.mjs'), await load('broker.mjs')]
    badStandIn()
    expect(guard.machineOf({ stateDir: () => temp('kit-no-machine-state-') })).toMatchObject({ state: 'none', path: null })
    const lease = await broker.acquire({ class: 'builder', what: 'x' }, brokerSystem(broker))
    expect(lease.cpu.grant).toBeGreaterThan(0)
  })
  it('a test that injects its own machine file still gets it', async () => {
    const guard = await load('prod-guard.mjs')
    const text = JSON.stringify({ prod: { reserveCpu: 2 } })
    const machine = guard.machineOf({
      stateDir: () => temp('kit-no-machine-state-'), machinePaths: () => [ETC], readMachine: () => Buffer.from(text),
      statMachine: () => ({ link: false, file: true, uid: 0, mode: 0o100644, size: text.length }),
    })
    expect(machine).toMatchObject({ state: 'ok', reserveCpu: 2 })
  })
})
