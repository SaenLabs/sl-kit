/**
 * process-kit-broker-builder.test.mjs — story 112.26: a builder's broker runs stay its own size, and its lease has an
 * end time (broker-run.mjs, broker-builder.mjs).
 *
 * Every test has its own state folder under the system's temporary folder, a test system with its own CPUs, memory
 * and settings, and fake children: no command really runs.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { EventEmitter } from 'node:events'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
    ...broker.SYSTEM, cwd: () => cwd, stateDir: () => state, cpus: () => 32, loadavg: () => [0, 0, 0], busyCores: () => null,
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
    expect(lines('broker.mjs')).toBeLessThanOrEqual(500)
    expect(lines('broker-builder.mjs')).toBeLessThan(300)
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

/** A git repo on `main` with a source, a test that reads it and an older test; then a story branch that changes the
 * source and adds a new test, as a builder's work tree. */
function story(older = []) {
  const dir = temp('kit-builder-repo-')
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, stdio: 'pipe' })
  const put = (name, text) => { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), text) }
  git('init', '-q', '-b', 'main')
  put('src/a.mjs', 'export const a = 1\n')
  put('src/b.mjs', 'export const b = 1\n')
  put('tests/reads-a.test.mjs', "import { a } from '../src/a.mjs'\n")
  put('tests/old.test.mjs', "import { b } from '../src/b.mjs'\n")
  for (const name of older) put(name, '')
  git('add', '-A'); git('commit', '-qm', 'base')
  git('checkout', '-q', '-b', 'story/x')
  put('src/a.mjs', 'export const a = 2\n')
  put('tests/new.test.mjs', "import { a } from '../src/a.mjs'\n")
  git('add', '-A'); git('commit', '-qm', 'story')
  return { dir, put }
}
/** Runs `command` as a builder run in the story repo; returns { code, l }. Children end at once. */
async function ran(command, { dir = story().dir, before = [] } = {}) {
  const l = lab({ cwd: dir })
  const done = l.run('run', '--class', 'builder', ...before, '--', ...command)
  await Promise.race([done, until(() => l.spawned.length > 0, 'a start or a refusal')])
  for (const one of l.spawned) one.child.end(0)
  return { code: await done, l }
}
const refusedRun = (r) => { expect(r.code).toBe(2); expect(r.l.spawned).toEqual([]); expect(r.l.err).toContain('builder run refused') }

describe('DW-1 and DW-6: a builder runs its own files and the readers of its changes', () => {
  it('its own new test passes', async () => { expect((await ran(['vitest', 'run', 'tests/new.test.mjs'])).code).toBe(0) })
  it('an unchanged test that reads a changed source file passes', async () => { expect((await ran(['vitest', 'run', 'tests/reads-a.test.mjs'])).code).toBe(0) })
  it('an older check is refused, with the file and the count', async () => {
    const r = await ran(['vitest', 'run', 'tests/new.test.mjs', 'tests/old.test.mjs'])
    refusedRun(r)
    expect(r.l.err).toContain('1 check or test file outside')
    expect(r.l.err).toContain('tests/old.test.mjs')
  })
  it('names the first three files and the count', async () => {
    const names = ['o1', 'o2', 'o3', 'o4'].map((n) => `tests/${n}.test.mjs`)
    const dir = story(names).dir
    const r = await ran(['vitest', 'run', ...names], { dir })
    refusedRun(r)
    expect(r.l.err).toMatch(/\b4 check or test files outside/)
    expect(r.l.err).toContain('tests/o1.test.mjs, tests/o2.test.mjs, tests/o3.test.mjs')
    expect(r.l.err).not.toContain('tests/o4.test.mjs')
  })
  it('a whole-suite run is refused: no check file named', async () => {
    const r = await ran(['npm', 'test'])
    refusedRun(r)
    expect(r.l.err).toContain('no check file named')
  })
  it('--why with a ruling passes and is logged; one without a ruling is a usage error', async () => {
    const why = 'R65 the owner asked for the whole suite once'
    const r = await ran(['npm', 'test'], { before: ['--why', why] })
    expect(r.code).toBe(0)
    const events = readFileSync(join(r.l.state, 'leases', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
    expect(events.find((event) => event.type === 'why')).toMatchObject({ class: 'builder', why })
    for (const bad of ['short', 'x'.repeat(301), 'a long text with no ruling named at all', 'owner not asked, running all anyway']) {
      expect((await ran(['npm', 'test'], { before: ['--why', bad] })).code).toBe(2)
    }
  })
  it('a run with no --class (the old default) is not measured', async () => {
    const l = lab({ cwd: story().dir })
    const done = l.run('run', '--', 'npm', 'test')
    await until(() => l.spawned.length === 1, 'a start')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })
  it('a command in a shell text is read too', async () => {
    refusedRun(await ran(['bash', '-c', 'vitest run tests/old.test.mjs']))
  })
})

describe('DW-2: list files', () => {
  it('a list of own files passes; a list holding an older check is refused; the same list as @file', async () => {
    const dir = story().dir
    writeFileSync(join(dir, 'own.txt'), 'tests/new.test.mjs\n# note\n\ntests/reads-a.test.mjs\n')
    writeFileSync(join(dir, 'wide.txt'), 'tests/new.test.mjs\ntests/old.test.mjs\n')
    expect((await ran(['runner', 'own.txt'], { dir })).code).toBe(0)
    expect((await ran(['runner', '@own.txt'], { dir })).code).toBe(0)
    const r = await ran(['runner', 'wide.txt'], { dir })
    refusedRun(r)
    expect(r.l.err).toContain('tests/old.test.mjs')
  })
  it('a link, an unreadable file and a file that is not a list are refused, not passed', async () => {
    const dir = story().dir
    writeFileSync(join(dir, 'real.txt'), 'tests/new.test.mjs\n')
    symlinkSync(join(dir, 'real.txt'), join(dir, 'link.txt'))
    writeFileSync(join(dir, 'notes.txt'), 'tests/new.test.mjs\nhello\n')
    mkdirSync(join(dir, 'dir.txt'))
    for (const name of ['link.txt', 'notes.txt', 'dir.txt']) refusedRun(await ran(['runner', name], { dir }))
  })
})

describe('DW-3: --for and the lease end', () => {
  const lease = (l) => JSON.parse(readFileSync(join(l.state, 'leases', readdirSync(join(l.state, 'leases')).find((n) => n.endsWith('.json'))), 'utf8'))
  async function held(args) {
    const l = lab()
    const done = l.run('run', '--class', 'builder', ...args, '--', 'node', '-e', '1')
    await until(() => l.spawned.length === 1, `the start (${l.err})`)
    const value = lease(l)
    const status = lab({ })
    status.system.stateDir = () => l.state
    await status.run('status')
    l.spawned[0].child.end(0)
    await done
    return { value, status: status.out }
  }
  it('--for sets ends to the start plus the minutes; the default is 30; status prints it', async () => {
    const { value, status } = await held(['--for', '90'])
    expect(Date.parse(value.ends) - value.since).toBe(90 * 60_000)
    expect(status).toContain(`ends ${value.ends.slice(11, 16)} UTC`)
    const plain = await held([])
    expect(Date.parse(plain.value.ends) - plain.value.since).toBe(30 * 60_000)
  })
  it.each([['0'], ['241'], ['1.5'], ['x']])('--for %s is a usage error (exit 2)', async (bad) => {
    const l = lab()
    expect(await l.run('run', '--for', bad, '--', 'node', '-e', '1')).toBe(2)
    expect(l.spawned).toEqual([])
  })
  it('--for and --why need the builder class (DW-4: other classes are unchanged)', async () => {
    for (const option of [['--for', '5'], ['--why', 'R1 the owner said so']]) {
      const l = lab()
      expect(await l.run('run', '--class', 'final', ...option, '--', 'node', '-e', '1')).toBe(2)
    }
    const bare = lab()
    expect(await bare.run('run', '--for', '5', '--', 'node', '-e', '1')).toBe(2)
    const l = lab()
    const done = l.run('run', '--class', 'final', '--', 'node', '-e', '1')
    await until(() => l.spawned.length === 1, 'a final run')
    expect(lease(l).ends).toBeUndefined()
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
  })
  it('the broker does not end a lease that passes its end', async () => {
    const l = lab()
    const done = l.run('run', '--class', 'builder', '--for', '1', '--', 'node', '-e', '1')
    await until(() => l.spawned.length === 1, 'the start')
    const old = l.system.wall
    l.system.wall = () => old() + 3_600_000
    const first = readdirSync(join(l.state, 'leases')).find((n) => n.endsWith('.json'))
    const next = l.run('run', '--class', 'builder', '--', 'node', '-e', '1') // its grant sweeps the folder
    await until(() => l.spawned.length === 2, `a second start (${l.err})`)
    expect(readdirSync(join(l.state, 'leases'))).toContain(first)
    expect(l.spawned[0].child.exitCode).toBeNull()
    for (const one of l.spawned) one.child.end(0)
    expect(await done).toBe(0)
    expect(await next).toBe(0)
  })
})

describe('review findings', () => {
  const OWN = 'tests/new.test.mjs'
  it.each([
    ['a folder', ['vitest', 'run', OWN, 'tests/']],
    ['a playwright folder', ['playwright', 'test', OWN, 'tests']],
    ['a glob', ['vitest', 'run', OWN, 'tests/**']],
    ['a filter word', ['vitest', 'run', OWN, 'old']],
    ['a line suffix', ['playwright', 'test', 'tests/old.test.mjs:42']],
    ['a pytest suffix', ['pytest', 'tests/test_old.py::test_a']],
    ['shell punctuation', ['bash', '-c', `vitest run tests/old.test.mjs; true`]],
    ['a second command', ['bash', '-c', `vitest run ${OWN}; vitest run`]],
    ['node --test alone', ['node', '--test']],
    ['a check script', ['pnpm', 'run', 'check:e2e']],
  ])('%s is refused', async (_, command) => { refusedRun(await ran(command)) })
  it.each([
    ['a build', ['pnpm', 'build']],
    ['a build of a folder', ['tsc', '-b', 'src']],
    ['a server', ['node', 'src/a.mjs']],
    ['a browser install', ['npx', 'playwright', 'install', 'chromium']],
    ['a runner install', ['pnpm', 'add', '-D', 'vitest']],
    ['its own test with a reporter', ['bash', '-c', `vitest run ${OWN} --reporter dot 2>&1 | tee run.txt`]],
    ['its own test after cd', ['bash', '-c', 'cd tests && vitest run new.test.mjs']],
    ['M12: a type check script', ['pnpm', 'check-types']],
    ['M12: a type check run script', ['npm', 'run', 'check:types']],
    ['M12: a lint check script', ['pnpm', 'run', 'check:lint']],
  ])('%s passes', async (_, command) => { expect((await ran(command)).code).toBe(0) })
  it('a home-made runner with a list of older checks is refused', async () => {
    const dir = story().dir
    writeFileSync(join(dir, 'lanes.txt'), 'tests/old.test.mjs\n')
    refusedRun(await ran(['node', 'lanes.mjs', 'lanes.txt'], { dir }))
  })
  it('a text file with no test path is no list', async () => {
    const dir = story().dir
    writeFileSync(join(dir, 'run.txt'), ' ok tests/new.test.mjs (1)\n')
    writeFileSync(join(dir, 'requirements.txt'), 'pytest==8\n')
    expect((await ran(['bash', '-c', `pip install -r requirements.txt && vitest run ${OWN} | tee run.txt`], { dir })).code).toBe(0)
  })
  it('outside a git repo a test run is refused and a build passes', async () => {
    refusedRun(await ran(['npm', 'test'], { dir: temp('kit-builder-bare-') }))
    expect((await ran(['pnpm', 'build'], { dir: temp('kit-builder-bare-') })).code).toBe(0)
  })
  it('an untracked new test runs from a subfolder', async () => {
    const { dir, put } = story()
    put('packages/x/test/fresh.test.ts', '')
    expect((await ran(['vitest', 'run', 'test/fresh.test.ts'], { dir: join(dir, 'packages', 'x') })).code).toBe(0)
  })
  it('a base named develop is found; with no base the run is refused', async () => {
    const { dir } = story()
    const git = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' })
    git('branch', '-m', 'main', 'develop')
    expect((await ran(['vitest', 'run', OWN], { dir })).code).toBe(0)
    git('branch', '-m', 'develop', 'elsewhere')
    const r = await ran(['vitest', 'run', OWN], { dir })
    refusedRun(r)
    expect(r.l.err).toContain('no integration branch found')
  })
  it('readers are not marked read when affected-tests gave no list', async () => {
    const { allowedFiles, SYSTEM } = await load('broker-builder.mjs')
    const found = allowedFiles(story().dir, [], { ...SYSTEM, affected: () => ({ status: 1, stdout: '' }) })
    expect(found.readers).toBe(false)
  })
})

describe('the unit suites: a run that is exactly commands.unitAll or commands.unitShared of the settings at the base', () => {
  const UNIT_ALL = 'vitest run --project unit'
  /** The story repo with settings committed on main before the branch; `branch` commits other settings on the story. */
  function suites(commands, branch = null) {
    const dir = temp('kit-builder-suites-')
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, stdio: 'pipe' })
    const settings = (value) => { mkdirSync(join(dir, '.saen'), { recursive: true }); writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ commands: value })) }
    git('init', '-q', '-b', 'main')
    writeFileSync(join(dir, 'a.mjs'), 'export const a = 1\n')
    settings(commands)
    git('add', '-A'); git('commit', '-qm', 'base')
    git('checkout', '-q', '-b', 'story/x')
    mkdirSync(join(dir, 'tests'))
    writeFileSync(join(dir, 'tests', 'new.test.mjs'), "import { a } from '../a.mjs'\n")
    if (branch !== null) settings(branch)
    git('add', '-A'); git('commit', '-qm', 'story')
    return dir
  }
  const events = (l) => readFileSync(join(l.state, 'leases', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
  const lease = (l) => JSON.parse(readFileSync(join(l.state, 'leases', readdirSync(join(l.state, 'leases')).find((n) => n.endsWith('.json'))), 'utf8'))

  it('commands.unitAll passes, is logged with its name, and still gets its lease and end', async () => {
    const l = lab({ cwd: suites({ unitAll: UNIT_ALL }) })
    const done = l.run('run', '--class', 'builder', '--for', '45', '--what', 'units', '--', ...UNIT_ALL.split(' '))
    await until(() => l.spawned.length === 1, `the start (${l.err})`)
    const value = lease(l)
    expect(Date.parse(value.ends) - value.since).toBe(45 * 60_000)
    expect(value.class).toBe('builder')
    l.spawned[0].child.end(0)
    expect(await done).toBe(0)
    expect(events(l).find((event) => event.type === 'why')).toMatchObject({ class: 'builder', what: 'units', why: 'commands.unitAll', files: [] })
  })
  it('commands.unitShared passes, given as a shell text too', async () => {
    const dir = suites({ unitAll: UNIT_ALL, unitShared: 'pnpm run test:shared --workers 2' })
    const r = await ran(['bash', '-c', 'pnpm run test:shared --workers 2'], { dir })
    expect(r.code).toBe(0)
    expect(events(r.l).find((event) => event.type === 'why')).toMatchObject({ why: 'commands.unitShared' })
    expect((await ran(['pnpm', 'run', 'test:shared', '--workers', '2'], { dir })).code).toBe(0)
  })
  it('a near-copy of commands.unitAll is refused as a whole-suite run', async () => {
    const dir = suites({ unitAll: UNIT_ALL })
    for (const command of [[...UNIT_ALL.split(' '), '--reporter', 'dot'], ['vitest', 'run', '--project', 'units'], ['vitest', 'run'], ['bash', '-c', `${UNIT_ALL} `]]) {
      const r = await ran(command, { dir })
      refusedRun(r)
      expect(r.l.err).toContain('no check file named')
    }
  })
  it('a playwright whole-suite run is refused, also when commands.unitAll holds it', async () => {
    refusedRun(await ran(['npx', 'playwright', 'test'], { dir: suites({ unitAll: UNIT_ALL }) }))
    const dir = suites({ unitAll: 'npx playwright test', unitShared: 'pnpm run test:e2e' })
    refusedRun(await ran(['npx', 'playwright', 'test'], { dir }))
    refusedRun(await ran(['bash', '-c', 'npx playwright test'], { dir }))
    refusedRun(await ran(['pnpm', 'run', 'test:e2e'], { dir }))
  })
  it('a unit suite that leaves e2e out by an exclude option still passes', async () => {
    const unitAll = 'vitest run --exclude e2e'
    expect((await ran(unitAll.split(' '), { dir: suites({ unitAll }) })).code).toBe(0)
  })
  it('settings the branch changed do not count: only those committed at the base', async () => {
    const r = await ran(['vitest', 'run'], { dir: suites({ unitAll: UNIT_ALL }, { unitAll: 'vitest run' }) })
    refusedRun(r)
    expect(r.l.err).toContain('no check file named')
  })
})

describe('112.32: a code file under e2e, checks, journeys or browser is a check file to the builder limit', () => {
  const OTHER = 'tests/e2e/checks/a.mjs'
  const OWN = 'tests/e2e/checks/own.mjs'
  const HELPERS = ['tools/helper.mjs', 'e2e/playwright.config.ts', 'e2e/env.d.ts', 'node_modules/p/browser/cli.js', 'e2e/notes.md']
  function repo() {
    const made = story([OTHER, ...HELPERS])
    made.put(OWN, '')
    return made
  }
  it.each([['e2e/x.mjs'], ['pkg/checks/x.ts'], ['journeys/deep/x.tsx'], ['tests/browser/x.py']])('%s is refused when another story made it', async (name) => {
    const r = await ran(['node', name], { dir: story([name]).dir })
    refusedRun(r)
    expect(r.l.err).toContain(name)
  })
  describe('R124: the executed script is a runner only when the command also names the story\'s own check', () => {
    const [RUN, SHARDS, SMOKE] = ['tests/e2e/webkit/run.mjs', 'tests/e2e/run-shards.mjs', 'tests/e2e/smoke.mjs']
    const made = () => {
      const { dir, put } = story([OTHER, RUN, SHARDS, SMOKE, 'tests/e2e/run-changed.mjs', 'tests/e2e/checks/run.mjs'])
      put(OWN, '')
      put('lanes.txt', `${OWN}\n`)
      put('mixed.txt', `${OWN}\n${OTHER}\n`)
      return dir
    }
    it.each([
      ['an own check by path', ['node', RUN, OWN]],
      ['an own check by bare name', ['node', RUN, 'own']],
      ['a list of own checks', ['node', SHARDS, 'lanes.txt']],
      ['through a shell text', ['bash', '-c', `nice -n 10 node ${RUN} own`]],
    ])('a runner with %s passes', async (_, command) => { expect((await ran(command, { dir: made() })).code).toBe(0) })
    it.each([
      ['a list with a foreign entry', ['node', SHARDS, 'mixed.txt']],
      ['smoke alone', ['node', SMOKE]],
      ['run-changed alone', ['node', 'tests/e2e/run-changed.mjs']],
      ['run-shards alone', ['node', SHARDS]],
      ['smoke, an own check and an older check', ['node', SMOKE, OWN, OTHER]],
      ['a runner in a checks folder', ['node', 'tests/e2e/checks/run.mjs', 'own']],
      ['an own check run by another command', ['bash', '-c', `node ${SMOKE}; node ${OWN}`]],
      ['a test run', ['node', '--test', SMOKE, OWN]],
    ])('%s is refused', async (_, command) => { refusedRun(await ran(command, { dir: made() })) })
  })
  it('isTestFile itself does not change', async () => {
    const { isTestFile } = await load('check-records.mjs')
    expect(isTestFile(OTHER, [])).toBe(false)
  })
  it('another story\'s check is refused with no setting: directly, by a runner, by a filter word and through a list', async () => {
    const { dir, put } = repo()
    put('lanes.txt', `${OWN}\n${OTHER}\n`)
    put('one.txt', `${OTHER}\n`)
    for (const command of [['node', OTHER], ['playwright', 'test', OTHER], ['bash', '-c', `node ${OTHER}`], ['node', 'run.mjs', 'lanes.txt'], ['node', 'run.mjs', '@one.txt'], ['vitest', 'run', OWN, 'checks/a']]) {
      const r = await ran(command, { dir })
      refusedRun(r)
      expect(r.l.err).toContain(OTHER)
    }
  })
  it('its own check passes, directly and through a list', async () => {
    const { dir, put } = repo()
    put('lanes.txt', `${OWN}\n`)
    for (const command of [['node', OWN], ['node', 'run.mjs', 'lanes.txt'], ['playwright', 'test', '--config', 'e2e/playwright.config.ts', OWN]]) {
      expect((await ran(command, { dir })).code).toBe(0)
    }
  })
  it.each([
    ['a helper outside those folders', ['node', 'tools/helper.mjs']],
    ['a build', ['pnpm', 'build']],
    ['a server', ['node', 'src/a.mjs']],
    ['a config file', ['node', 'serve.mjs', '--config=e2e/playwright.config.ts']],
    ['a declaration file', ['node', 'gen.mjs', 'e2e/env.d.ts']],
    ['an installed package', ['node', 'node_modules/p/browser/cli.js']],
    ['a file that is not code', ['node', 'gen.mjs', 'e2e/notes.md']],
    ['a URL', ['curl', 'http://localhost:3000/browser/app.js']],
    ['git on a check', ['git', 'add', OTHER]],
    ['a linter on a check', ['npx', 'eslint', OTHER]],
  ])('%s passes', async (_, command) => { expect((await ran(command, { dir: repo().dir })).code).toBe(0) })
  it('commands.unitAll still passes', async () => {
    const unitAll = 'vitest run --project unit'
    const { dir } = story()
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, stdio: 'pipe' })
    git('checkout', '-q', 'main')
    mkdirSync(join(dir, '.saen'))
    writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ commands: { unitAll } }))
    git('add', '-A'); git('commit', '-qm', 'settings'); git('checkout', '-q', '-b', 'story/y')
    expect((await ran(unitAll.split(' '), { dir })).code).toBe(0)
  })
})

describe('112.32 review: no false block on readers and helpers; whole check folders', () => {
  const OTHER = 'tests/e2e/checks/a.mjs'
  const HELPERS = ['tests/e2e/fixtures/server.mjs', 'tests/e2e/global-setup.ts', 'tests/e2e/auth.setup.ts', 'dist/browser/server.mjs']
  const repo = () => story([OTHER, 'tests/e2e/run-all.sh', ...HELPERS])
  it('a check that imports the story\'s changed code passes, directly, through a helper and by a named path', async () => {
    const { dir, put } = story(['e2e/checks/direct.mjs', 'e2e/checks/via.mjs', 'e2e/checks/named.mjs', 'e2e/lib/h.mjs'])
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, stdio: 'pipe' })
    git('checkout', '-q', 'main')
    put('e2e/checks/direct.mjs', "import { a } from '../../src/a.mjs'\n")
    put('e2e/checks/via.mjs', "import '../lib/h.mjs'\n")
    put('e2e/lib/h.mjs', "export * from '../../src/a'\n")
    put('e2e/checks/named.mjs', "readFileSync('src/a.mjs')\n")
    git('add', '-A'); git('commit', '-qm', 'checks'); git('checkout', '-q', 'story/x'); git('merge', '-q', '--no-edit', 'main')
    for (const name of ['direct', 'via', 'named']) expect((await ran(['node', `e2e/checks/${name}.mjs`], { dir })).code).toBe(0)
  })
  it.each([
    ['a fixture server', ['node', 'tests/e2e/fixtures/server.mjs']],
    ['a global setup', ['npx', 'tsx', 'tests/e2e/global-setup.ts']],
    ['a setup file', ['node', 'tests/e2e/auth.setup.ts']],
    ['a loaded file', ['node', '--import', `./${OTHER}`, 'src/a.mjs']],
    ['a syntax check', ['node', '--check', OTHER]],
    ['a build output', ['node', 'dist/browser/server.mjs']],
    ['a syntax check loop', ['bash', '-c', 'for f in tests/e2e/checks/*.mjs; do node --check "$f"; done']],
    ['a linter on the folder', ['npx', 'eslint', 'tests/e2e/checks']],
    ['a script type check', ['pnpm', 'checks:types']],
  ])('%s passes', async (_, command) => { expect((await ran(command, { dir: repo().dir })).code).toBe(0) })
  it.each([
    ['a run-all script', ['bash', 'tests/e2e/run-all.sh']],
    ['a checks script', ['pnpm', 'checks']],
    ['a journeys script', ['npm', 'run', 'journeys']],
    ['a script given the check folder', ['node', 'src/a.mjs', 'tests/e2e/checks']],
    ['a loop over the folder', ['bash', '-c', 'for f in tests/e2e/checks/*.mjs; do node "$f"; done']],
  ])('%s is refused', async (_, command) => { refusedRun(await ran(command, { dir: repo().dir })) })
})
