/**
 * process-kit-broker-full-only.test.mjs — story 111.2: the commands that run only in a full check
 * (`fullCheck.only`), the line for a computer too small for a full run, and kit 1.8.4 beside this version.
 *
 * Every test has its own state folder under the system's temporary folder, a test system with its own CPUs, memory
 * and settings, and fake children: no command really runs.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core', '.saen')
const OLD = join(REPO, 'tests', 'fixtures', 'kit', 'kit-1.8.4')
const GIB = 1024 ** 3
const RUN = 'w0123456789ab-20261214T120000000-0123abcd'
const START = 'node .saen/full-check.mjs start'

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix = 'kit-full-only-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  return d
}
const HOME = temp('kit-full-only-home-')
const load = (dir, name) => import(/* @vite-ignore */ pathToFileURL(join(dir, name)).href)
let broker
beforeAll(async () => { broker = await load(CORE, 'broker.mjs') })

async function until(test, what, limit = 30_000) {
  const end = Date.now() + limit
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`waited ${limit} ms for ${what}`)
    await new Promise((done) => setTimeout(done, 10))
  }
}

let nextPid = 2_146_000_000 // above any real PID: a signal to its group reaches no process
function fakeChild() {
  const child = new EventEmitter()
  Object.assign(child, { pid: nextPid++, exitCode: null, signalCode: null, kill: () => {} })
  child.end = (code) => (Object.assign(child, { exitCode: code }), child.emit('exit', code, null))
  return child
}
/** A test system: 32 CPUs, reserve 4, 64 GB with 48 available, no load. Its children wait for end(code). */
function lab({ state = temp('kit-full-only-state-'), only = ['npm run e2e'], cwd = HOME, env = {}, script = broker, cpus = 32, fullCheck = {}, bkr = {}, ok = true, unitAll = 'npm test' } = {}) {
  const l = { state, out: '', err: '', spawned: [] }
  const settings = { commands: { unitAll }, workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off', ...bkr }, fullCheck: { only, ...fullCheck } }
  const here = temp('kit-full-only-here-')
  l.system = {
    ...script.SYSTEM, cwd: () => cwd, stateDir: () => state, cpus: () => cpus, loadavg: () => [0, 0, 0], busyCores: () => null,
    memory: () => ({ total: 64 * GIB, available: 48 * GIB }), memoryUse: () => 0,
    settings: () => (ok ? { ok: true, errors: [], settings } : { ok: false, errors: ['a bad key'] }),
    env: () => ({ PATH: '/usr/bin:/bin', HOME, ...env }), here: () => here, repo: () => ({}), loadWatch: () => null,
    out: (text) => (l.out += text), err: (text) => (l.err += text), onSignals: () => () => {},
    spawn: (program, args, given) => {
      const child = fakeChild()
      l.spawned.push({ program, args, env: given, child })
      return child
    },
  }
  l.run = (...args) => script.main(args, l.system)
  return l
}
/** Runs a command that must start; returns its exit code (0). */
async function starts(l, ...args) {
  const done = l.run('run', ...args)
  await Promise.race([done, until(() => l.spawned.length === 1, `the start (${l.err})`)])
  expect(l.spawned, `${args.join(' ')}: ${l.err}`).toHaveLength(1)
  l.spawned[0].child.end(0)
  return done
}
async function refused(l, ...args) {
  const done = l.run('run', ...args)
  await Promise.race([done, until(() => l.spawned.length > 0, 'an end')])
  for (const one of l.spawned) one.child.end(0)
  expect(await done, args.join(' ')).toBe(2)
  expect(l.spawned).toEqual([])
  expect(l.err).toContain(START)
  expect(readdirSync(l.state)).not.toContain('leases')
}
const me = () => {
  const { bootId, start } = broker.SYSTEM.identity(process.pid)
  return { pid: process.pid, bootId, start }
}
function writeLease(state, more = {}) {
  mkdirSync(join(state, 'leases'), { recursive: true, mode: 0o700 })
  const lease = { id: randomUUID(), ...me(), class: 'final', what: RUN, cpu: { min: 1, max: 2, grant: 2 }, mem: { min: 1, max: 2, grant: 2 }, since: Date.now(), ...more }
  writeFileSync(join(state, 'leases', `${lease.id}.json`), JSON.stringify(lease), { mode: 0o600 })
  return lease.id
}
/** A full check's folder, as full-check.mjs writes it. */
function writeCheck(state, { result = false, run = RUN } = {}) {
  const dir = join(state, 'checks', 'a'.repeat(64), run)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  writeFileSync(join(dir, 'started'), '{}\n', { mode: 0o600 })
  if (result) writeFileSync(join(dir, 'result'), '{}\n', { mode: 0o600 })
  return dir
}

describe('DW-3: a command of fullCheck.only runs only in a full check', () => {
  it('outside one: exit 2 before any lease, with the pattern and the full-check.mjs start command', async () => {
    const l = lab()
    await refused(l, '--', 'npm', 'run', 'e2e')
    expect(l.err).toBe(`broker: 'npm run e2e' runs only in a full check (fullCheck.only): ${START} --epic <epic folder>\n`)
    for (const args of [['--class', 'final', '--'], ['--class', 'nightly', '--cpu', '12', '--']]) await refused(lab(), ...args, 'npm', 'run', 'e2e')
  })
  it.each([
    [['npm', 'run', 'e2e', '--', '--shard', '1/2']],
    [['npm', '--silent', 'run', 'e2e']],
    [['/usr/bin/env', 'CI=1', 'timeout', '60', '/opt/bin/npm', 'run-script', 'e2e']],
    [['bash', '-lc', 'cd app && CI=1 npm run "e2e"']],
    [['/bin/sh', '-o', 'errexit', '-c', 'true; (npm run e2e)']],
    [['bash', '-c', 'echo start\nbash -c "npm run e2e"']],
  ])('it is seen in %j', async (command) => {
    await refused(lab(), '--', ...command)
  })
  it.each([
    [['git', 'commit', '-m', 'fix npm run e2e']],
    [['bash', '-c', 'echo "npm run e2e"']],
    [['npm', 'run', 'e2e-unit']],
    [['npm', 'test']],
  ])('it is not seen in %j, which runs', async (command) => {
    expect(await starts(lab(), '--', ...command)).toBe(0)
  })
  it('after `npm run`: the script, its pre script and the scripts it starts are read', async () => {
    const cwd = temp()
    const scripts = { all: 'npm run lint && npm run browser', browser: 'node ./scripts/run-shards.mjs --all', lint: 'true', pretest: 'npm run browser', test: 'true', loop: 'npm run loop' }
    writeFileSync(join(cwd, 'package.json'), JSON.stringify({ scripts }))
    const only = ['run-shards.mjs']
    for (const command of [['npm', 'run', 'all'], ['npm', 'test'], ['pnpm', 'browser'], ['yarn', 'run', 'all'], ['bash', '-c', 'npm run all']]) {
      await refused(lab({ cwd, only }), '--', ...command)
    }
    for (const name of ['lint', 'loop', 'missing']) expect(await starts(lab({ cwd, only }), '--', 'npm', 'run', name)).toBe(0)
    const top = temp()
    mkdirSync(join(top, 'app'))
    writeFileSync(join(top, 'app', 'package.json'), JSON.stringify({ scripts }))
    await refused(lab({ cwd: top, only }), '--', 'npm', '--prefix', 'app', 'run', 'all')
    await refused(lab({ cwd: top, only }), '--', 'bash', '-c', 'cd app && npm run all')
  })
  it('a `*` stands for the rest of a word', async () => {
    await refused(lab({ only: ['npx playwright*'] }), '--', 'npx', 'playwright-all')
    expect(await starts(lab({ only: ['npx playwright*'] }), '--', 'npx', 'vitest')).toBe(0)
  })
  it('no fullCheck.only, or none set: every command runs as before', async () => {
    expect(await starts(lab({ only: [] }), '--', 'npm', 'run', 'e2e')).toBe(0)
    expect(await starts(lab({ only: null }), '--', 'npm', 'run', 'e2e')).toBe(0)
  })

  it("inside a going full check's lease it runs", async () => {
    const state = temp('kit-full-only-state-')
    writeCheck(state)
    const l = lab({ state, env: { SAEN_LEASE: writeLease(state) } })
    expect(await starts(l, '--', 'npm', 'run', 'e2e')).toBe(0)
    expect(l.err).toContain('running within its grant')
  })
  it("inside any other lease it is refused: a builder's, a final run's, one that only has a run's name, one that ended", async () => {
    const cases = [
      [{ class: 'builder', what: 'suite' }, {}], [{ what: 'gate' }, {}], [{}, null], [{}, { result: true }],
      [{ class: 'builder' }, {}],
    ]
    for (const [lease, check] of cases) {
      const state = temp('kit-full-only-state-')
      if (check !== null) writeCheck(state, check)
      const l = lab({ state, env: { SAEN_LEASE: writeLease(state, lease) } })
      expect(await l.run('run', '--', 'npm', 'run', 'e2e'), JSON.stringify(lease)).toBe(2)
      expect(l.spawned).toEqual([])
      expect(l.err).toContain(START)
    }
  })
  it('a full check with no lease of its own is known by its SAEN_CUT_FILE; one that ended, or elsewhere, is not', async () => {
    const state = temp('kit-full-only-state-')
    const cut = join(writeCheck(state), 'cut.txt')
    expect(await starts(lab({ state, env: { SAEN_CUT_FILE: cut } }), '--', 'npm', 'run', 'e2e')).toBe(0)
    for (const at of [join(temp(), RUN, 'cut.txt'), join(state, 'checks', 'cut.txt')]) {
      await refused(lab({ env: { SAEN_CUT_FILE: at } }), '--', 'npm', 'run', 'e2e')
    }
    const ended = temp('kit-full-only-state-')
    await refused(lab({ state: ended, env: { SAEN_CUT_FILE: join(writeCheck(ended, { result: true }), 'cut.txt') } }), '--', 'npm', 'run', 'e2e')
  })
  it('settings in error: exit 3, as before', async () => {
    expect(await lab({ ok: false }).run('run', '--', 'npm', 'run', 'e2e')).toBe(3)
  })
})

describe('DW-5: a computer too small for 6 shards gives the most it has, and one line says so', () => {
  const line = (n) => `broker: a full run asks for at least 12 CPUs (fullCheck.minShards x cpuPerShard); this computer has ${n} beside the reserve, so it gets ${n}\n`
  it('8 CPUs: 6 of 6, with one line; 32 CPUs: no line', async () => {
    for (const [cpus, grant, said] of [[8, 6, line(6)], [4, 3, line(3)], [1, 1, line(1)], [16, 12, ''], [32, 21, '']]) {
      const l = lab({ cpus })
      const lease = await broker.acquire({ class: 'final', what: 'x' }, l.system)
      expect(lease.cpu.grant, `${cpus} CPUs`).toBe(grant)
      expect(l.err).toBe(said)
    }
  })
  it('kit 1.8.5 A5: a repo without commands.unitAll gets no line, and the room of kit 1.8.4 with a least of 4 at most (116.5)', async () => {
    for (const [cpus, min] of [[8, 3], [32, 4]]) {
      const l = lab({ cpus, unitAll: null })
      const lease = await broker.acquire({ class: 'final', what: 'x' }, l.system)
      expect([lease.cpu.min, l.err]).toEqual([min, ''])
    }
  })
  it('no line with --cpu, a set broker.classCpu, another class, or a least room the computer has', async () => {
    const cases = [
      [{ class: 'final', cpu: { min: 1, max: 2 } }, {}], [{ class: 'builder' }, {}], [{ class: 'release' }, {}],
      [{ class: 'final' }, { bkr: { classCpu: { final: '2-3' } } }], [{ class: 'final' }, { fullCheck: { minShards: 3 } }],
    ]
    for (const [spec, more] of cases) {
      const l = lab({ cpus: 8, ...more })
      await broker.acquire(spec, l.system)
      expect(l.err).toBe('')
    }
  })
})

describe('118 fix: the review labels of a full run, and the prod reserve in the room line', () => {
  const REVIEW = 'r0123456789ab'
  it("a going full check's lease labelled `<run> review <id>` or `<run> no-review` (118.2) is a full check", async () => {
    for (const what of [`${RUN} review ${REVIEW}`, `${RUN} no-review`, RUN]) {
      const state = temp('kit-full-only-state-')
      writeCheck(state)
      const l = lab({ state, env: { SAEN_LEASE: writeLease(state, { what }) } })
      expect(await starts(l, '--', 'npm', 'run', 'e2e'), what).toBe(0)
    }
  })
  it('a label whose rest is anything else, or whose run has ended, is not', async () => {
    const labels = [`${RUN} review`, `${RUN} review ${REVIEW} x`, `${RUN} review R0123456789AB`, `${RUN} no-review x`, `${RUN}  no-review`,
      `${RUN} gate`, `x${RUN} no-review`, `review ${REVIEW}`]
    for (const what of labels) {
      const state = temp('kit-full-only-state-')
      writeCheck(state)
      const l = lab({ state, env: { SAEN_LEASE: writeLease(state, { what }) } })
      expect(await l.run('run', '--', 'npm', 'run', 'e2e'), what).toBe(2)
      expect(l.spawned).toEqual([])
    }
    const ended = temp('kit-full-only-state-')
    writeCheck(ended, { result: true })
    expect(await lab({ state: ended, env: { SAEN_LEASE: writeLease(ended, { what: `${RUN} review ${REVIEW}` }) } }).run('run', '--', 'npm', 'run', 'e2e')).toBe(2)
  })
  it('roomNote counts the prod reserve (118.12): 16 CPUs, reserve 4 and prod 4 leave 8 of the 12 asked', async () => {
    const full = await load(CORE, 'broker-full-only.mjs')
    const settings = { commands: { unitAll: 'npm test' }, broker: { reserveCpu: 4 } }
    expect(full.roomNote({ class: 'final' }, { settings, cpus: 16 })).toBeNull()
    expect(full.roomNote({ class: 'final' }, { settings, cpus: 16, prod: { cpu: 0 } })).toBeNull()
    expect(full.roomNote({ class: 'final' }, { settings, cpus: 16, prod: { cpu: 4 } })).toContain('this computer has 8 beside the reserve, so it gets 8')
  })
  it('through the broker: a machine file with a prod reserve of 4 CPUs gives the line on 16 CPUs', async () => {
    const l = lab({ cpus: 16 })
    const text = JSON.stringify({ prod: { reserveCpu: 4 } })
    Object.assign(l.system, {
      machinePaths: () => ['/machine.json'], readMachine: () => Buffer.from(text),
      statMachine: () => ({ link: false, file: true, uid: 0, mode: 0o100644, size: Buffer.byteLength(text) }),
    })
    const lease = await broker.acquire({ class: 'final', what: 'x' }, l.system)
    expect(lease.cpu.grant).toBe(8)
    expect(l.err).toBe('broker: a full run asks for at least 12 CPUs (fullCheck.minShards x cpuPerShard); this computer has 8 beside the reserve, so it gets 8\n')
  })
})

describe('119 batch 2 fix (R24): the 1.9.8 release and ruled labels, and class release', () => {
  const REVIEW = 'r0123456789ab'
  const HEX = 'deadbeef'
  /** The labels full-run-rule.mjs labelOf gives this run: release with and without a review, ruled three ways. */
  async function labels(run = RUN) {
    const { labelOf } = await load(CORE, 'full-run-rule.mjs')
    const ruled = { kind: 'ruled', ruling: { hex: HEX } }
    return [
      ['release', labelOf({ kind: 'release', version: '1.9.8' }, { review: REVIEW }, run)],
      ['release', labelOf({ kind: 'release', version: '1.9.8' }, { review: null }, run)],
      ['release', labelOf({ kind: 'release', version: '10.12.3-rc.1' }, { review: REVIEW }, run)],
      ['final', labelOf(ruled, { review: REVIEW }, run)],
      ['final', labelOf(ruled, { review: 'no-review' }, run)],
      ['final', labelOf(ruled, { review: null }, run)],
    ]
  }
  it('labelOf gives each shape, the run id cut from its end only where 64 asks for it', async () => {
    expect((await labels()).map(([, what]) => what)).toEqual([
      `${RUN} rel 1.9.8 rv 01234567`, `${RUN} rel 1.9.8`, `${RUN.slice(0, 35)} rel 10.12.3-rc.1 rv 01234567`,
      `${RUN.slice(0, 36)} rv 01234567 ruling ${HEX}`, `${RUN.slice(0, 38)} no-review ruling ${HEX}`, `${RUN} ruling ${HEX}`,
    ])
  })
  it('a going run\'s release or final lease with each label is a full check, through runOfLabel and the broker', async () => {
    const full = await load(CORE, 'broker-full-only.mjs')
    for (const [cls, what] of await labels()) {
      expect(full.runOfLabel(what), what).toBe(what.split(' ')[0])
      const state = temp('kit-full-only-state-')
      writeCheck(state)
      const l = lab({ state, env: { SAEN_LEASE: writeLease(state, { class: cls, what }) } })
      expect(await starts(l, '--', 'npm', 'run', 'e2e'), `${cls} ${what}`).toBe(0)
    }
  })
  it('the old labels still work under class release too', async () => {
    for (const what of [RUN, `${RUN} review ${REVIEW}`, `${RUN} no-review`]) {
      const state = temp('kit-full-only-state-')
      writeCheck(state)
      const l = lab({ state, env: { SAEN_LEASE: writeLease(state, { class: 'release', what }) } })
      expect(await starts(l, '--', 'npm', 'run', 'e2e'), what).toBe(0)
    }
  })
  it('a builder lease with such a label is not a full check', async () => {
    for (const [, what] of await labels()) {
      const state = temp('kit-full-only-state-')
      writeCheck(state)
      const l = lab({ state, env: { SAEN_LEASE: writeLease(state, { class: 'builder', what }) } })
      expect(await l.run('run', '--', 'npm', 'run', 'e2e'), what).toBe(2)
      expect(l.spawned).toEqual([])
    }
  })
  it('a cut run id that starts no going run, cut before its time, or a run that ended, is not; nor a bent rest', async () => {
    const full = await load(CORE, 'broker-full-only.mjs')
    const other = 'w0123456789ab-20261214T120000001-0123abcd' // one millisecond on: a cut label of RUN does not start it
    for (const what of [`${RUN.slice(0, 36)} rv 01234567 ruling ${HEX}`, `${RUN.slice(0, 38)} no-review ruling ${HEX}`]) {
      const state = temp('kit-full-only-state-')
      writeCheck(state, { run: other })
      expect(await lab({ state, env: { SAEN_LEASE: writeLease(state, { what }) } }).run('run', '--', 'npm', 'run', 'e2e'), what).toBe(2)
      const ended = temp('kit-full-only-state-')
      writeCheck(ended, { result: true })
      expect(await lab({ state: ended, env: { SAEN_LEASE: writeLease(ended, { what }) } }).run('run', '--', 'npm', 'run', 'e2e'), what).toBe(2)
    }
    for (const what of [`${RUN.slice(0, 31)} ruling ${HEX}`, `${RUN.slice(0, 14)} ruling ${HEX}`, `w ruling ${HEX}`, `${RUN} ruling ${HEX.slice(0, 7)}`,
      `${RUN} rel 1.9 rv 01234567`, `${RUN} rel 1.9.8 rv 0123456`, `${RUN} rv 01234567`, `${RUN} ruling ${HEX} x`, `${RUN} no-review rv 01234567 ruling ${HEX}`,
      `${RUN.slice(0, 36)} review ${REVIEW}`, `${RUN.slice(0, 36)} no-review`, `${RUN.slice(0, 36)}`]) {
      expect(full.runOfLabel(what), what).toBeNull()
    }
    const state = temp('kit-full-only-state-') // SAEN_CUT_FILE takes a whole run id only: a cut one's folder is no run
    writeCheck(state)
    const near = writeCheck(state, { run: RUN.slice(0, 36) })
    expect(await lab({ state, env: { SAEN_CUT_FILE: join(near, 'cut.json') } }).run('run', '--', 'npm', 'run', 'e2e')).toBe(2)
  })
})

describe('DW-6: a worktree on 1.8.4 beside this version', () => {
  it('reads the leases and the queue of this version, waits for its names in the same line, and the other way round', async () => {
    const dir = temp('kit-full-only-1-8-4-')
    cpSync(CORE, dir, { recursive: true })
    // 1.8.4's own files, kept as fixtures: CI clones one commit, so git has no older one to show
    for (const name of readdirSync(OLD)) writeFileSync(join(dir, name), readFileSync(join(OLD, name)))
    const old = await load(dir, 'broker.mjs')
    const state = temp('kit-full-only-state-')
    const [now, before] = [lab({ state }), lab({ state, script: old })]
    const ids = (view) => [view.leases.map((one) => one.what), view.queue.map((one) => one.what)]
    const waits = () => readdirSync(join(state, 'leases')).filter((name) => name.endsWith('.wait')).length

    const holder = writeLease(state, { class: 'builder', what: 'A', needs: ['stack'], quiet: [], changes: [], since: Date.now() - 45 * 60_000 })
    const b = now.run('run', '--needs', 'stack', '--what', 'B', '--', 'node', 'x')
    await until(() => waits() === 1, 'B waits')
    const c = before.run('run', '--needs', 'stack', '--what', 'C', '--', 'node', 'x')
    await until(() => waits() === 2, 'C waits')
    expect(ids(old.snapshot(before.system))).toEqual([['A'], ['B', 'C']])
    expect(old.snapshot(before.system)).toEqual(broker.snapshot(now.system))
    expect(await before.run('status')).toBe(0)
    expect(before.out).toContain("stack held by builder 'A'")
    expect(before.out).not.toContain('long hold')
    expect(await now.run('status')).toBe(0)
    expect(now.out).toContain("long hold: stack held by builder 'A' for 45 min (over 30, broker.stackHoldMinutes); waiting: builder 'B', builder 'C'")

    expect(await old.release(holder, before.system)).toBe(true)
    await until(() => now.spawned.length === 1, 'B starts first')
    expect(before.spawned).toEqual([])
    now.spawned[0].child.end(0)
    expect(await b).toBe(0)
    await until(() => before.spawned.length === 1, 'C starts')
    before.spawned[0].child.end(0)
    expect(await c).toBe(0)

    const final = await broker.acquire({ class: 'final', what: 'F' }, now.system) // the new least room, read by 1.8.4
    expect(old.grantOf(final.id, before.system)).toEqual({ cpu: 21, mem: 4 })
    expect(old.snapshot(before.system).leases[0].cpu).toEqual({ min: 4, max: 21, grant: 21 }) // 116.5 (R4): a least of 4
  })
})

describe('the shape of broker-full-only.mjs', () => {
  it('at most 500 lines and 40,960 bytes; node: modules and the kit only; no shell', () => {
    const file = join(CORE, 'broker-full-only.mjs')
    expect(existsSync(file)).toBe(true)
    const text = readFileSync(file, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
    const from = [...text.matchAll(/^import .* from '([^']+)'$/gm)].map((m) => m[1])
    for (const name of from) expect(name).toMatch(/^(?:node:[a-z_/]+|\.\/(?:broker-caps|run-ledger)\.mjs)$/)
    expect(text).not.toMatch(/shell: true|execSync|child_process/)
  })
})
