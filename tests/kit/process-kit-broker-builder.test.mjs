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
/** quotes: full-run-rule.mjs (the kit's, re-exported) beside broker.mjs, so an owner-named --why is looked up. */
function lab({ cwd = HOME, env = {}, quotes = false } = {}) {
  const state = temp('kit-builder-state-')
  const home = temp('kit-builder-user-') // the home whose ~/.claude the owner-quote lookup reads (119.11 B-4, R24): never the real one
  const l = { state, home, homes: [], out: '', err: '', spawned: [] }
  const settings = { commands: {}, workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } }
  const here = temp('kit-builder-here-')
  if (quotes) writeFileSync(join(here, 'full-run-rule.mjs'), `export * from ${JSON.stringify(pathToFileURL(join(CORE, 'full-run-rule.mjs')).href)}\n`)
  l.system = {
    ...broker.SYSTEM, cwd: () => cwd, stateDir: () => state, cpus: () => 32, loadavg: () => [0, 0, 0], busyCores: () => null,
    memory: () => ({ total: 64 * GIB, available: 48 * GIB }), memoryUse: () => 0,
    settings: () => ({ ok: true, errors: [], settings }),
    env: () => ({ PATH: '/usr/bin:/bin', HOME: home, ...env }), here: () => here, repo: () => ({}), loadWatch: () => null,
    home: () => (l.homes.push(home), home),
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
async function ran(command, { dir = story().dir, before = [], quotes = false } = {}) {
  const l = lab({ cwd: dir, quotes })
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
  it('119.11 DW-4: any --why reason of 10 to 300 characters passes and is logged (a speed bump); a shorter or longer one is a usage error', async () => {
    for (const why of ['a long text with no ruling named at all', 'x'.repeat(10), 'y'.repeat(300)]) {
      const r = await ran(['npm', 'test'], { before: ['--why', why] })
      expect(r.code).toBe(0)
      const events = readFileSync(join(r.l.state, 'leases', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
      const line = events.find((event) => event.type === 'why')
      expect(line).toMatchObject({ class: 'builder', why })
      expect(typeof line.repo).toBe('string')
      expect(line.ruling).toBeUndefined()
    }
    for (const bad of ['short', 'x'.repeat(301), ' '.repeat(12)]) {
      const r = await ran(['npm', 'test'], { before: ['--why', bad] })
      expect(r.code).toBe(2)
      expect(r.l.err).toContain('--why "<reason>" must be 10 to 300 characters')
      expect(r.l.err).not.toMatch(/owner ruling \(R<n>|name an owner ruling/)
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

describe('119.11: the --why reason is a logged speed bump, never an owner ruling; the release report counts it', () => {
  const whyLines = (l) => readFileSync(join(l.state, 'leases', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter((e) => e.type === 'why')
  /** main; the integration branch feature/epic-12-demo with a Ready README and BATCHES.md holding R3 at the Ready
   * commit; R5 added to BATCHES.md after Ready; then a story branch off it that changes a source file. */
  function epicRepo() {
    const dir = temp('kit-builder-epic-')
    const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, stdio: 'pipe' })
    const put = (name, text) => { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), text) }
    git('init', '-q', '-b', 'main')
    put('src/a.mjs', 'export const a = 1\n')
    put('tests/old.test.mjs', "import { a } from '../src/a.mjs'\n")
    git('add', '-A'); git('commit', '-qm', 'base')
    git('checkout', '-q', '-b', 'feature/epic-12-demo')
    put('docs/epics/12-demo/BATCHES.md', '# Batches\n\n- R3: the lead ruled the whole suite once (2026-12-24).\n')
    put('docs/epics/12-demo/README.md', '# Epic 12\n\n- **Ready to implement**: 2026-12-24, the owner: "yes"\n')
    git('add', '-A'); git('commit', '-qm', 'ready')
    put('docs/epics/12-demo/BATCHES.md', '# Batches\n\n- R3: the lead ruled the whole suite once (2026-12-24).\n- R5: written after Ready.\n')
    git('add', '-A'); git('commit', '-qm', 'after ready')
    git('checkout', '-q', '-b', 'story/12.1')
    put('src/a.mjs', 'export const a = 2\n')
    put('tests/new.test.mjs', "import { a } from '../src/a.mjs'\n")
    git('add', '-A'); git('commit', '-qm', 'story')
    return dir
  }
  it('DW-4: the refusal asks for a reason, never for an owner ruling', async () => {
    const r = await ran(['npm', 'test'])
    refusedRun(r)
    expect(r.l.err).toContain('or add --why "<reason>" (10 to 300 characters, logged and counted in the release report)')
    expect(r.l.err).not.toContain('owner ruling')
    const header = readFileSync(join(CORE, 'broker-builder.mjs'), 'utf8').split('\n').slice(0, 32).join('\n')
    expect(header).toContain('any reason passes')
    expect(header).toContain('a logged\n// speed bump, not a proof')
  })
  it('B-4: a --why that names the owner with no matching owner message is refused, with no line logged', async () => {
    for (const why of ['owner said so', 'per the owner 2026-12-20', 'the owner said "run the whole suite now"', "R3 as the owner's ruling"]) {
      const r = await ran(['npm', 'test'], { before: ['--why', why], quotes: true })
      refusedRun(r)
      expect(r.l.err).toContain('a --why that names the owner passes only when the text between its double quotes is an owner message')
      expect(r.l.err).not.toContain('cannot be loaded') // the lookup ran
      expect(() => whyLines(r.l)).toThrow() // no events file: nothing was logged
      if (why.includes('"')) { // the quote was looked up in the lab's temp home, through system.home, never userInfo's (R24)
        expect(r.l.err).toContain("no owner message of this repo's sessions")
        expect(r.l.homes.length).toBeGreaterThan(0)
      } else expect(r.l.err).toContain('this one quotes none')
      expect(r.l.homes.every((one) => one === r.l.home && one.startsWith(realpathSync(tmpdir())))).toBe(true)
    }
    const unloaded = await ran(['npm', 'test'], { before: ['--why', 'the owner said "run the whole suite now"'] }) // no full-run-rule.mjs beside
    refusedRun(unloaded)
    expect(unloaded.l.err).toContain('full-run-rule.mjs cannot be loaded to find one')
    expect(unloaded.l.homes).toEqual([])
  })
  it('F-L9: the word owner alone is a plain reason; the owner as the speaker is not; the release report counts with the same pattern', async () => {
    for (const why of ['the owner dashboard test', 'tests of the owners table only']) {
      const r = await ran(['npm', 'test'], { before: ['--why', why], quotes: true })
      expect(r.code, r.l.err).toBe(0)
      expect(whyLines(r.l)).toEqual([expect.objectContaining({ class: 'builder', why })])
    }
    const B = await load('broker-builder.mjs')
    const E = await load('release-end-list.mjs')
    expect(E.OWNER.source).toBe(B.OWNER.source)
    expect(['owner said so', 'per the owner 2026-12-20', "R3 as the owner's ruling", 'the owner asked for it', 'approved by the owner'].every((one) => B.OWNER.test(one))).toBe(true)
    expect(['the owner dashboard test', 'owner field of the form', 'an owners table'].some((one) => B.OWNER.test(one))).toBe(false)
  })
  it('M6: an R<n> on the integration branch\'s BATCHES.md at the Ready commit is logged as a ruling', async () => {
    const r = await ran(['npm', 'test'], { dir: epicRepo(), before: ['--why', 'R3 the whole suite, once'] })
    expect(r.code).toBe(0)
    expect(whyLines(r.l)).toEqual([expect.objectContaining({ class: 'builder', why: 'R3 the whole suite, once', ruling: ['R3'] })])
  })
  it('B-5: an R<n> written into BATCHES.md after Ready passes as a reason, logged with no ruling', async () => {
    const r = await ran(['npm', 'test'], { dir: epicRepo(), before: ['--why', 'R5 the whole suite, once'] })
    expect(r.code).toBe(0)
    const [line] = whyLines(r.l)
    expect(line).toMatchObject({ class: 'builder', why: 'R5 the whole suite, once' })
    expect(line.ruling).toBeUndefined()
    const none = await ran(['npm', 'test'], { before: ['--why', 'R3 with no epic folder at all'] }) // no integration branch's epic
    expect(none.code).toBe(0)
    expect(whyLines(none.l)[0].ruling).toBeUndefined()
  })
  it('DW-5: build.md says the same, and no kit file says "names an owner ruling"', () => {
    const page = readFileSync(join(REPO, 'kit', 'core', 'docs', 'workflow', 'build.md'), 'utf8').replace(/\n\s*/g, ' ')
    expect(page).toContain('`--why "<text>"` (10 to 300 characters: a speed bump, logged and counted, not an owner ruling) lets one through')
    expect(page).not.toContain('(an owner ruling) lets one')
    const files = readdirSync(join(REPO, 'kit'), { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name))
    expect(files.length).toBeGreaterThan(100)
    expect(files.filter((path) => /\bnames? an owner ruling\b/i.test(readFileSync(path, 'utf8')))).toEqual([])
  })
  it('DW-6: the release report\'s guard section counts the builder --why lines, those naming the owner and those with a ruling', async () => {
    const dir = epicRepo()
    const ruled = await ran(['npm', 'test'], { dir, before: ['--why', 'R3 the whole suite, once'] })
    const state = ruled.l.state
    const E = await load('release-end-list.mjs')
    const now = Date.now() + 60_000
    const events = join(state, 'leases', 'events.jsonl')
    const [first] = whyLines(ruled.l)
    const more = [
      { ...first, ruling: undefined, why: 'a plain reason for the run' },
      { ...first, ruling: undefined, why: 'the owner said "go" (an older line)' },
      { ...first, why: 'commands.unitAll', suite: 'unitAll', ruling: undefined },
      { ...first, repo: 'another-repo', why: 'a line of another repo' },
      { ...first, class: 'final', why: 'not a builder line' },
    ]
    writeFileSync(events, `${readFileSync(events, 'utf8')}${more.map((one) => JSON.stringify(one)).join('\n')}\n`)
    const parts = E.endListParts(dir, [], { now: () => now, stateDir: () => state, runNode: () => ({ code: 0, stdout: '', stderr: '' }) }, [])
    expect(parts.guard).toContain('Builder `--why` lines (`leases/events.jsonl`, type `why`): 3; naming the owner: 1; naming a committed ruling: 1. Each is a logged speed bump, not a proof.')
    const empty = E.endListParts(dir, [], { now: () => now, stateDir: () => temp('kit-builder-none-'), runNode: () => ({ code: 0, stdout: '', stderr: '' }) }, [])
    expect(empty.guard).toContain('Builder `--why` lines (`leases/events.jsonl`, type `why`): 0; naming the owner: 0; naming a committed ruling: 0.')
  })
})

describe('119.15 DW-7: with checks.worktreeReady true, a test run in a worktree never set up, or stale, is refused', () => {
  const SETUP_LINE = 'this worktree was never set up (or its package files changed since): node .saen/worktree-setup.mjs run, then run again. Nothing ran'
  /** story()'s repo with `settings` committed on main, and the story branch in a linked worktree (returned). */
  function linked(settings) {
    const main = temp('kit-builder-wt-')
    const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, stdio: 'pipe' }).toString()
    const put = (dir, name, text) => { mkdirSync(join(dir, name, '..'), { recursive: true }); writeFileSync(join(dir, name), text) }
    git(main, 'init', '-q', '-b', 'main')
    put(main, '.saen/process.json', JSON.stringify({ schemaVersion: 1, ...settings }))
    put(main, 'package-lock.json', '{}\n')
    put(main, 'src/a.mjs', 'export const a = 1\n')
    put(main, 'tests/old.test.mjs', "import { a } from '../src/a.mjs'\n")
    git(main, 'add', '-A'); git(main, 'commit', '-qm', 'base')
    const wt = join(temp('kit-builder-wt-'), 'story')
    git(main, 'worktree', 'add', '-q', '-b', 'story/x', wt, 'main')
    put(wt, 'src/a.mjs', 'export const a = 2\n')
    put(wt, 'tests/new.test.mjs', "import { a } from '../src/a.mjs'\n")
    git(wt, 'add', '-A'); git(wt, 'commit', '-qm', 'story')
    const setup = () => execFileSync(process.execPath, [join(CORE, 'worktree-setup.mjs'), 'run'], { cwd: wt, stdio: 'pipe' })
    return { wt, setup, git }
  }
  const ON = { checks: { worktreeReady: true }, commands: { worktreeSetup: 'true' } }
  it('its own test, in a worktree never set up: refused (exit 2) with the setup line; --why does not pass it', async () => {
    const { wt } = linked(ON)
    for (const before of [[], ['--why', 'a reason of ten characters or more']]) {
      const r = await ran(['vitest', 'run', 'tests/new.test.mjs'], { dir: wt, before })
      refusedRun(r)
      expect(r.l.err).toContain(`builder run refused: ${SETUP_LINE}`)
    }
  })
  it('B-6: npm ci (not a test run) in a worktree never set up passes', async () => {
    const r = await ran(['npm', 'ci'], { dir: linked(ON).wt })
    expect(r.code).toBe(0)
    expect(r.l.spawned).toHaveLength(1)
  })
  it('set up: its own test runs; package-lock.json changed and committed since: stale, refused again', async () => {
    const { wt, setup, git } = linked(ON)
    setup()
    expect((await ran(['vitest', 'run', 'tests/new.test.mjs'], { dir: wt })).code).toBe(0)
    writeFileSync(join(wt, 'package-lock.json'), '{"changed":1}\n')
    git(wt, 'commit', '-qam', 'lock')
    expect((await ran(['vitest', 'run', 'tests/new.test.mjs'], { dir: wt })).l.err).toContain(SETUP_LINE)
  })
  it('with the key off (or missing), the same worktree runs its own test', async () => {
    for (const settings of [{ commands: { worktreeSetup: 'true' } }, { checks: { worktreeReady: false }, commands: { worktreeSetup: 'true' } }]) {
      expect((await ran(['vitest', 'run', 'tests/new.test.mjs'], { dir: linked(settings).wt })).code, JSON.stringify(settings)).toBe(0)
    }
  })
})
