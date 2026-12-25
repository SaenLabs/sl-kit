/**
 * process-kit-full-check-results.test.mjs — story 111.8: the full run of a repo that sets commands.unitAll, and what it
 * leaves for the steps after it (full-check-results.mjs). Each test has a git repo and a state folder of its own.
 *
 * `gate` calls full-check.mjs in this process with a runner that is only written down. The other runs are real: the
 * runner, the broker and the command, through a small driver that sets the computer the broker sees (32 idle CPUs), so
 * that this computer's load cannot hold them. The last test uses full-check.mjs itself and the broker with this
 * computer's own CPUs and memory.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync,
  writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const results = await import(join(CORE, 'full-check-results.mjs'))
const { SYSTEM, MAX_NAMES, MAX_NAME, isFailList, saveList, readList } = results
const { appendPart } = await import(join(CORE, 'batch-records.mjs'))
const { append } = await import(join(CORE, 'check-records.mjs'))
const { appendRerun, commandHashes } = await import(join(CORE, 'rerun-records.mjs'))
const broker = await import(join(CORE, 'broker.mjs'))
const caps = await import(join(CORE, 'broker-caps.mjs'))
const { findMap } = await import(join(CORE, 'change-map.mjs'))
const { read: readRecords } = await import(join(CORE, 'check-records.mjs'))
const { main: failureLog } = await import(join(CORE, 'failure-log.mjs'))
const fullCheck = await import(join(CORE, 'full-check.mjs'))
const EPIC = '12-x'
const COMMIT = 'a'.repeat(40)
const RUN = 'w000000000000-20261214T000000000-00000000'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

class Store {
  constructor() {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-full-results-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.top)
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: this.top })
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.top, wall: () => Date.parse('2026-12-14') }
    this.file = join(this.state, 'check-records', `${SYSTEM.repo(this.top).repo}.fullfails.jsonl`)
  }
  save(more = {}) {
    const entry = { epic: EPIC, commit: COMMIT, run: RUN, record: sha256('one'), complete: true,
      checks: ['b', 'a', 'b'], failureList: sha256('cat list') }
    return saveList({ ...entry, ...more }, this.system)
  }
  read(record = sha256('one'), epic = EPIC) {
    return readList({ epic, record }, this.system)
  }
}

describe('R11: the saved list', () => {
  it('keeps every name once, sorted, in a chained store of the check records\' modes', () => {
    const store = new Store()
    expect(store.read()).toBe(null)
    const line = store.save()
    expect(line).toEqual({ v: 1, time: '2026-12-14T00:00:00.000Z', epic: EPIC, commit: COMMIT, run: RUN,
      record: sha256('one'), complete: true, checks: ['a', 'b'], failureList: sha256('cat list') })
    expect(store.read()).toEqual(line)
    store.save({ record: sha256('two'), checks: ['c'] })
    const [first, second] = readFileSync(store.file, 'utf8').trim().split('\n')
    expect(JSON.parse(first)).toEqual({ ...line, prev: '0'.repeat(64) })
    expect(JSON.parse(second).prev).toBe(sha256(first))
    expect(statSync(store.file).mode & 0o777).toBe(0o600)
  })

  it('gives the newest line of that epic and that full run, and null for another', () => {
    const store = new Store()
    store.save({ complete: false })
    store.save({ checks: ['z'] })
    expect(store.read()).toMatchObject({ complete: true, checks: ['z'] })
    expect(store.read(sha256('two'))).toBe(null)
    expect(store.read(sha256('one'), '13-y')).toBe(null)
  })

  it('a list that does not fit is saved with complete false and no names, never cut', () => {
    const store = new Store()
    const names = (n, length) => Array.from({ length: n }, (_, at) => String(at).padStart(length, '0'))
    const full = names(MAX_NAMES, 10)
    expect(store.save({ checks: full })).toMatchObject({ complete: true, checks: full })
    expect(store.save({ checks: names(1, MAX_NAME) }).complete).toBe(true)
    for (const checks of [names(MAX_NAMES + 1, 10), names(1, MAX_NAME + 1), names(MAX_NAMES, 300)]) {
      expect(store.save({ checks })).toMatchObject({ complete: false, checks: [] })
      expect(store.read()).toMatchObject({ complete: false, checks: [] })
    }
  })

  it('an empty list is never complete, and a wrong entry is not saved', () => {
    const store = new Store()
    expect(store.save({ checks: [] })).toMatchObject({ complete: false, checks: [] })
    const wrong = [{ epic: '../x' }, { commit: 'HEAD' }, { run: 'x' }, { record: null }, { checks: [' '] },
      { checks: [7] }, { failureList: 'cat list' }]
    for (const more of wrong) expect(() => store.save(more), JSON.stringify(more)).toThrow('not of the saved shape')
    expect(isFailList({ ...store.read(), complete: true })).toBe(false)
    expect(isFailList({ ...store.read(), more: 1 })).toBe(false)
  })

  it('a store that was changed by hand, or has a looser mode, throws', () => {
    const store = new Store()
    store.save({ complete: false })
    store.save()
    const text = readFileSync(store.file, 'utf8')
    writeFileSync(store.file, text.replace('"complete":false', '"complete":true'))
    expect(() => store.read()).toThrow('chain is broken')
    writeFileSync(store.file, text)
    expect(store.read().complete).toBe(true)
    chmodSync(store.file, 0o644)
    expect(() => store.read()).toThrow()
  })
})

// ── the full run ─────────────────────────────────────────────────────────────
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
const SCRIPT = join(CORE, 'full-check.mjs')
const GIB = 1024 ** 3
const COMPUTER = { cpus: 32, load: 0 }
/** Runs full-check.mjs's main, and its runner, with the computer in KIT_COMPUTER. */
const DRIVER = `
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const { main, SYSTEM } = await import(${JSON.stringify(SCRIPT)})
const { cpus, load } = JSON.parse(process.env.KIT_COMPUTER)
const system = { ...SYSTEM, cpus: () => cpus, loadavg: () => [load, load, load], busyCores: () => null,
  memory: () => ({ total: 64 * 1024 ** 3, available: 64 * 1024 ** 3 }),
  startRunner: (args, cwd) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '_runner', ...args],
      { cwd, detached: true, stdio: 'ignore' })
    child.unref()
    return child.pid
  } }
const code = await main(process.argv.slice(2), system)
if (process.argv[2] === '_runner') process.exit(code)
process.exitCode = code // as full-check.mjs does: process.exit can cut the output off
`
const RED = `printf 'b\tone\na\ttwo\nb\tthree\n' > "$SAEN_RUN_DIR/failures.txt"`
const MAP = 'echo map > "$SAEN_MAP_DIR/map.json"'
const COMPLETE = 'echo complete > "$SAEN_COMPLETE_FILE"'

class Lab {
  /** `script`: what commands.verifyPr runs; `commands` (null: left out) and `settings` add to the settings. */
  constructor({ script = 'true', commands = {}, settings = {} } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-full-run-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.top)
    mkdirSync(join(this.dir, 'home'))
    writeFileSync(join(this.dir, 'driver.mjs'), DRIVER)
    this.script(script)
    this.settings = { optIn: { agentLimits: true }, fullCheck: { memoryMaxGb: 1 }, ...settings }
    this.commands = { verifyPr: `/bin/bash '${this.dir}/check.sh'`, unitAll: 'npm test',
      failureList: 'cat "$SAEN_RUN_DIR/failures.txt"', ...commands }
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.top }
    this.git('init', '-q', '-b', 'main')
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.set()
    this.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    this.head = this.commit('app.js')
  }
  script(text) {
    writeFileSync(join(this.dir, 'check.sh'), `${text}\n`)
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.top, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.top, path)), { recursive: true })
    writeFileSync(join(this.top, path), text)
  }
  commit(path, text = String(Math.random())) {
    this.write(path, text)
    this.git('add', '-A')
    this.git('commit', '-q', '-m', path)
    return (this.head = this.git('rev-parse', 'HEAD'))
  }
  /** Commits the settings with these commands added. */
  set(commands = {}) {
    Object.assign(this.commands, commands)
    const set = Object.fromEntries(Object.entries(this.commands).filter(([, value]) => value !== null))
    return this.commit('.saen/process.json', JSON.stringify({ ...this.settings, commands: set }))
  }
  /** A batch line of a unit part on HEAD. */
  units({ part = 'units', exit = 0, commit = this.head, command = 'npm test' } = {}) {
    appendPart({ v: 1, time: new Date().toISOString(), epic: EPIC, commit, base: commit, part, clean: true, exit,
      signal: null, ranS: 1, command: sha256(part === 'units' ? command : this.commands.unitShared), checks: null, scope: 'full' }, this.system)
    return this
  }
  /** 118.2: a done final review of HEAD, so that the review rule (review-gate.mjs) lets a start on the epic's
   * integration branch go on to the rules these tests are about. */
  review() {
    const env = { PATH: process.env.PATH, HOME: join(this.dir, 'home'), SAEN_STATE_DIR: this.state }
    const record = (...words) => spawnSync(process.execPath, [join(CORE, 'review-record.mjs'), ...words], { cwd: this.top, encoding: 'utf8', env })
    const id = record('start', '--epic', EPIC, '--commit', this.git('rev-parse', 'HEAD'), '--kind', 'final').stdout.trim().split('\n').at(-1)
    expect(record('done', '--id', id, '--findings', 'none').status).toBe(0)
  }
  /** `start` with a runner that never starts: the refusal, or null when it would have started. */
  async gate(env = {}, computer = COMPUTER, args = []) {
    this.review()
    let [text, started] = ['', false]
    const system = { ...fullCheck.SYSTEM, cwd: () => this.top, stateDir: () => this.state, out: () => {},
      err: (line) => (text += line), env: () => env, cpus: () => computer.cpus,
      startRunner: () => void (started = true) }
    const code = await fullCheck.main(['start', ...args], system)
    if (started) return null
    expect(code).toBe(text.includes('usage:') ? 2 : 3)
    return text
  }
  env(more = {}, computer = COMPUTER) {
    return { PATH: process.env.PATH, HOME: join(this.dir, 'home'), TMPDIR: tmpdir(), SAEN_STATE_DIR: this.state,
      OUT: this.dir, KIT_COMPUTER: JSON.stringify(computer), ...more }
  }
  run(args, env, computer, script = join(this.dir, 'driver.mjs')) {
    if (args[0] === 'start') this.review()
    const r = spawnSync(process.execPath, [script, ...args], { cwd: this.top, encoding: 'utf8', timeout: 90_000,
      env: this.env(env, computer) })
    expect(r.error).toBeUndefined()
    return r
  }
  /** start, then wait: { started, out, code, result, folder }. */
  full(env, computer, script) {
    const started = this.run(['start'], env, computer, script)
    expect(started.status, started.stderr).toBe(0)
    return { started, ...this.wait(script) }
  }
  wait(script) {
    const waited = this.run(['wait'], {}, COMPUTER, script)
    const folder = this.folder()
    const result = JSON.parse(readFileSync(join(folder, 'result'), 'utf8'))
    return { out: waited.stdout.split('\n'), code: waited.status, result, folder }
  }
  /** The newest run's folder. */
  folder() {
    const runs = join(this.state, 'checks', readdirSync(join(this.state, 'checks'))[0])
    return join(runs, readdirSync(runs).sort().at(-1))
  }
  seen(name = 'seen') {
    return readFileSync(join(this.dir, name), 'utf8').split('\n')
  }
  list() {
    const file = join(this.state, 'check-records', `${SYSTEM.repo(this.top).repo}.fullfails.jsonl`)
    if (!existsSync(file)) return null
    const { epic, record } = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1))
    return readList({ epic, record }, this.system)
  }
  map(chain) {
    return findMap({ top: this.top, base: this.head, head: this.head, maxCommits: 60, chain }, this.system)
  }
  async failures() {
    let text = ''
    await failureLog(['list', '--epic', EPIC], { ...this.system, out: (line) => (text += line), err: () => {} })
    return text
  }
  /** broker.mjs's system for this lab's state folder, on the computer the driver shows. */
  view() {
    return { ...broker.SYSTEM, cwd: () => this.top, stateDir: () => this.state, env: () => ({}),
      cpus: () => COMPUTER.cpus, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 64 * GIB, available: 64 * GIB }), err: () => {} }
  }
  leases() {
    const dir = join(this.state, 'leases')
    return readdirSync(dir).filter((name) => name.endsWith('.json'))
      .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')))
  }
}

/** 119.15 (R33): the tools line start prints first (owed.mjs nodeCheck), in a repo that asks for no Python. */
const TOOLS = `full-check: tools: node ${process.versions.node} (${process.execPath}), python: not asked\n`
const refusal = (lab, said, parts = 'units') => `${TOOLS}full-check: refused: the unit tests are not green on ` +
  `${lab.head.slice(0, 12)} (${said}); run first: node .saen/batch-check.mjs --epic ${EPIC} --parts ${parts}\n`

describe('DW-1: a full run is refused until the unit parts are green on this commit', () => {
  it('no record, a red one, and a green one of an older commit with code since', async () => {
    const lab = new Lab()
    expect(await lab.gate()).toBe(refusal(lab, 'units: no record'))
    lab.units()
    expect(await lab.gate()).toBe(null)
    lab.units({ exit: 1 })
    expect(await lab.gate()).toBe(refusal(lab, `units: exit 1 on ${lab.head.slice(0, 12)}`))
    lab.units()
    lab.commit('app.js')
    expect(await lab.gate()).toBe(refusal(lab, 'units: no record'))
  })

  it('only documents of this epic or docs/releases since: it starts; another epic\'s documents: refused', async () => {
    const lab = new Lab()
    lab.units()
    lab.commit(`docs/epics/${EPIC}/report.md`)
    lab.commit('docs/releases/1.md')
    expect(await lab.gate()).toBe(null)
    lab.units({ exit: 1, commit: lab.git('rev-parse', 'HEAD~1') }) // the newest line that counts
    expect(await lab.gate()).toContain('units: exit 1 on')
    lab.units()
    lab.commit('docs/epics/13-y/README.md')
    expect(await lab.gate()).toBe(refusal(lab, 'units: no record'))
  })

  it('with commands.unitShared both parts must be green', async () => {
    const lab = new Lab({ commands: { unitShared: 'npm run shared' } })
    lab.units()
    expect(await lab.gate()).toBe(refusal(lab, 'units-shared: no record', 'units,units-shared'))
    lab.units({ part: 'units-shared' })
    expect(await lab.gate()).toBe(null)
  })

  it('R13: an epic that began before unitAll was set keeps the older rule; one that dropped it must merge', async () => {
    const old = new Lab({ commands: { unitAll: null } })
    old.set({ unitAll: 'npm test' })
    expect(await old.gate()).toBe(null)
    const dropped = new Lab()
    dropped.set({ unitAll: null })
    expect(await dropped.gate()).toContain('not in HEAD: merge the default branch')
  })

  it('batch records that cannot be read refuse it', async () => {
    const lab = new Lab()
    lab.units()
    const file = join(lab.state, 'check-records', `${SYSTEM.repo(lab.top).repo}.batches.jsonl`)
    writeFileSync(file, readFileSync(file, 'utf8').replace('"exit":0', '"exit":2') + '{}\n')
    expect(await lab.gate()).toContain('refused: the batch records cannot be read: ')
  })
})

describe('kit 1.8.5 S6: unit lines made with another command than the default branch sets', () => {
  it('they do not count, also beside a green one of an older run', async () => {
    const lab = new Lab()
    lab.units({ command: 'true' })
    expect(await lab.gate()).toBe(refusal(lab, 'units: ran other commands than the default branch sets'))
    lab.units()
    expect(await lab.gate()).toBe(null)
    const own = new Lab()
    own.set({ unitAll: 'true' }) // the branch sets another one
    own.units({ command: 'true' })
    expect(await own.gate()).toContain('units: ran other commands than the default branch sets')
  })
})

describe('story 115.2 DW-1 and DW-4: a unit line whose commit only widens the stack list (one matcher)', () => {
  const BASE = 'npm test -- --stacks=t1,t2'
  const pool = (names) => ({ broker: { stacks: { names } } })
  const five = ['t1', 't2', 't3', 't4', 't5']
  const other = 'units: ran other commands than the default branch sets'
  /** The default branch sets BASE (with `names`, or no pool); the epic sets `text` and five stacks, then a line. */
  const widened = (text, { names = ['t1', 't2', 't3'], own = five, ran = text, unitShared } = {}) => {
    const shared = unitShared === undefined ? {} : { unitShared: unitShared[0] }
    const lab = new Lab({ settings: names === null ? {} : pool(names), commands: { unitAll: BASE, ...shared } })
    lab.settings = { ...lab.settings, ...pool(own) }
    lab.set({ unitAll: text, ...(unitShared === undefined ? {} : { unitShared: unitShared[1] }) })
    return lab.units({ command: ran })
  }

  it('counts every default stack plus stacks of the checked commit, in units and units-shared', async () => {
    expect(await widened('npm test -- --stacks=t1,t2,t4').gate()).toBe(null)
    expect(await widened('npm test -- --stacks=t1,t2,t3,t4,t5').gate()).toBe(null)
    const both = widened('npm test -- --stacks=t1,t2,t4', { unitShared: ['npm run shared t1', 'npm run shared t1,t5'] })
    expect(await both.gate()).toBe(refusal(both, 'units-shared: no record', 'units,units-shared'))
    both.units({ part: 'units-shared' })
    expect(await both.gate()).toBe(null)
  })

  it('refuses a dropped stack, an added non-stack word, a stack the commit does not hold and a changed flag', async () => {
    const said = async (text, more) => {
      const lab = widened(text, more)
      return [await lab.gate(), lab]
    }
    let [text, lab] = await said('npm test -- --stacks=t1,t4')
    expect(text).toBe(refusal(lab, `${other}: its stack list drops t2`))
    ;[text, lab] = await said('npm test -- --stacks=t1,t2,a.test.mjs')
    expect(text).toBe(refusal(lab, `${other}: its stack list adds "a.test.mjs", not a stack name in ` +
      'broker.stacks.names on its commit'))
    ;[text, lab] = await said('npm test -- --stacks=t1,t2,t4', { own: ['t1', 't2', 't3'] })
    expect(text).toContain('its stack list adds "t4"')
    ;[text, lab] = await said('npm test -- --only=t1,t2,t4')
    expect(text).toBe(refusal(lab, `${other}: its stack list word is "--only=t1,t2,t4", not --stacks=<stacks>`))
    ;[text, lab] = await said('npm test -- --stacks=t1,t2,t4 a.test.mjs')
    expect(text).toBe(refusal(lab, `${other}: it differs beyond the stack list (word count)`))
  })

  it('a default branch with no pool takes the exact command only; a line not of its commit\'s text is refused', async () => {
    const none = widened('npm test -- --stacks=t1,t2,t4', { names: null })
    expect(await none.gate()).toBe(refusal(none, other)) // as before 1.9.4
    const nolist = widened('npm test -- --stacks=t1,t2,t4', { names: ['t1'] }) // a pool, but BASE's list has t2
    expect(await nolist.gate()).toBe(refusal(nolist, `${other}: the default branch names no list of pool stacks in ` +
      'it, so only its exact command counts'))
    const ran = widened('npm test -- --stacks=t1,t2,t4', { ran: 'npm test -- --stacks=t1,t2,t5' })
    expect(await ran.gate()).toBe(refusal(ran, other))
  })
})

describe('kit 1.8.5 L2: no new full run while re-runs can carry the newest one', () => {
  const COMMANDS = { checksForChange: 'node t.mjs', runChecks: 'node r.mjs' }
  const at = (second) => new Date(Date.UTC(2026, 11, 10, 0, 0, second)).toISOString()
  /** A lab with a full run on HEAD and, with `list`, its saved list. */
  const after = (run = {}, list = null, options = {}) => {
    const lab = new Lab({ ...options, commands: { ...COMMANDS, ...options.commands } })
    lab.units()
    lab.record = (over) => append({ v: 1, time: at(1), kind: 'full-run', story: null, epic: EPIC, commit: lab.head,
      clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'pass', argv: '0'.repeat(64), ...over },
    lab.system)
    const record = lab.record(run)
    lab.ran = lab.head
    if (list !== null) saveList({ epic: EPIC, commit: lab.head, run: RUN, record, complete: true, checks: ['a'],
      failureList: sha256(lab.commands.failureList), ...list }, lab.system)
    return lab
  }
  const FAIL = { what: 'fail', exit: 1 }
  const line = (lab, was) => `${TOOLS}full-check: refused: the full run on ${lab.ran.slice(0, 12)} was ${was}: fix, then node ` +
    `.saen/rerun.mjs --since ${lab.ran.slice(0, 12)}; for a change that needs a new full run: --again "<reason>"\n`
  const fixed = (lab, path = 'app.js') => (lab.commit(path), lab.units())

  it('a green one, and a red one with its complete list: refused, on its commit and after a fix', async () => {
    const green = after()
    expect(await green.gate()).toBe(line(green, 'green'))
    expect(await fixed(green).gate()).toBe(line(green, 'green'))
    const red = after(FAIL, {})
    expect(await red.gate()).toBe(line(red, 'red with its complete list'))
    expect(await fixed(red).gate()).toBe(line(red, 'red with its complete list'))
  })
  it('--again with a reason starts it and leaves one line in the override log; a short or unprintable one does not', async () => {
    const lab = after()
    const again = (reason) => lab.gate({}, COMPUTER, ['--again', reason])
    for (const bad of ['short', '          ', 'a reason with a \u0007 in it', 'x'.repeat(301)]) expect(await again(bad), bad).toContain('usage:')
    const log = join(lab.state, 'guard-overrides.jsonl')
    expect(existsSync(log)).toBe(false)
    expect(await again('a new screen for every product')).toBe(null)
    const lines = readFileSync(log, 'utf8').trim().split('\n').map((row) => JSON.parse(row))
    expect(lines).toMatchObject([{ pattern: 'full-check start --again', reason: 'a new screen for every product' }])
  })
  it('a reason that cannot be logged does not start it', async () => {
    const lab = after()
    mkdirSync(join(lab.state, 'guard-overrides.jsonl'))
    expect(await lab.gate({}, COMPUTER, ['--again', 'a new screen for every product'])).toContain('cannot be written')
  })
  it.each([
    ['cut short by a signal', { ...FAIL, exit: 143, signal: 'SIGTERM' }, {}],
    ['a list that is not complete', FAIL, { complete: false }],
    ['no list', FAIL, null],
    ['a dirty tree', { ...FAIL, clean: false }, {}],
    ['a green one on a dirty tree', { clean: false }, null],
    ['another failureList', FAIL, { failureList: sha256('other') }],
    ['incomplete', { what: 'incomplete', exit: 1 }, null],
    ['cut files', { what: 'cut', files: [{ path: 'a.js', sha256: sha256('a') }] }, null],
    ['another epic', { epic: '13-y' }, null],
  ])('one that cannot be continued does not hold a new one back: %s', async (_name, run, list) => {
    expect(await fixed(after(run, list)).gate()).toBe(null)
  })
  it('nor does one from before the epic, an epic of the 1.8.4 rules, or commands that are not the default branch\'s', async () => {
    const old = after()
    old.git('branch', '-f', 'main')
    expect(await fixed(old).gate()).toBe(null)
    expect(await after({}, null, { commands: { unitAll: null } }).gate()).toBe(null)
    expect(await after({}, null, { commands: { runChecks: null, checksForChange: null } }).gate()).toBe(null)
    const own = after()
    own.set({ runChecks: 'true' })
    expect(await own.units().gate()).toBe(null)
  })
  const rerun = (lab, over = {}) => appendRerun({ v: 1, time: at(9), kind: 'rerun', epic: EPIC, since: lab.ran,
    commit: lab.head, clean: true, verdict: 'full', failed: 0, touched: 0, commands: commandHashes(lab.commands), exit: 3,
    signal: null, ranS: 1, ...over }, lab.system)
  it('a re-run that said FULL since, a story a green one did not hold, and stores that cannot be read: it starts', async () => {
    const full = after()
    fixed(full)
    rerun(full)
    expect(await full.gate()).toBe(null)
    const story = after()
    fixed(story)
    story.record({ kind: 'own-tests', story: '12.7', what: 'own', time: at(5) })
    expect(await story.gate()).toBe(null)
    const broken = after(FAIL, {})
    fixed(broken)
    rerun(broken, { verdict: 'fail', exit: 1 })
    expect(await broken.gate()).toBe(line(broken, 'red with its complete list')) // a red re-run: fix, and run it again
    writeFileSync(join(broken.state, 'check-records', `${SYSTEM.repo(broken.top).repo}.reruns.jsonl`), '{}\n')
    expect(await broken.gate()).toBe(null)
  })
  it('[real] the runner asks too, and takes the reason', () => {
    const lab = new Lab({ commands: COMMANDS, script: MAP }).units()
    expect(lab.full().result.state).toBe('passed')
    const again = lab.run(['start'])
    expect([again.status, again.stderr]).toEqual([3, line({ ran: lab.head }, 'green')])
    lab.commit('app.js') // R8 (116.2): new code, so the first run's map does not stand for the run with --again
    lab.units()
    const started = lab.run(['start', '--again', 'a new screen for every product'])
    expect(started.status, started.stderr).toBe(0)
    expect(lab.wait().result.state).toBe('passed')
  }, 60_000)
})

const SEEN = 'printf "%s\\n" "$SAEN_SHARDS" "$SAEN_CPUS" > "$OUT/seen"'

describe('DW-2: the room of a full run', () => {
  it('waits until minShards x cpuPerShard CPUs are free, and gives SAEN_SHARDS from its grant', async () => {
    const lab = new Lab({ script: SEEN }).units()
    const other = await broker.acquire({ class: 'builder', what: 'other', cpu: { min: 18, max: 18 },
      mem: { min: 1, max: 1 } }, lab.view())
    const started = lab.run(['start'])
    expect(started.stdout).toMatch(/^queued: .* waits for the broker \(2 CPUs/m) // 10 of the 28 are free
    expect(existsSync(join(lab.dir, 'seen'))).toBe(false)
    await broker.release(other.id, lab.view())
    expect(lab.wait().result.state).toBe('passed')
    const [shards, cpus] = lab.seen().map(Number)
    expect(cpus).toBeGreaterThanOrEqual(12)
    expect(shards).toBe(Math.floor(cpus / 2))
  }, 60_000)

  it('its lease never goes below that while it runs, also with a smaller broker.classCpu.final', () => {
    const settings = { broker: { classCpu: { final: '4-8', release: 'half-3/4' } } }
    const lab = new Lab({ script: `${SEEN}; sleep 3`, settings }).units()
    expect(lab.run(['start']).stdout).toMatch(/^started: /m)
    expect(lab.leases()).toMatchObject([{ class: 'final', cpu: { min: 12, max: 12, grant: 12 } }])
    expect(lab.wait().result.state).toBe('passed')
    expect(lab.seen().slice(0, 2)).toEqual(['6', '12'])
  }, 60_000)

  it('minShards and cpuPerShard of the settings count', () => {
    const lab = new Lab({ script: SEEN, settings: { fullCheck: { memoryMaxGb: 1, minShards: 8, cpuPerShard: 3 } } })
    expect(lab.units().full().result.state).toBe('passed')
    expect(lab.seen().slice(0, 2)).toEqual(['8', '24'])
  }, 60_000)

  it('a computer too small for it: one line says so, and it gets all beside the reserve', () => {
    const lab = new Lab({ script: SEEN }).units()
    const { started, result } = lab.full({}, { cpus: 8, load: 0 })
    expect(started.stderr).toBe(`${TOOLS}full-check: a full run asks for at least 12 CPUs` + ' (fullCheck.minShards x ' +
      'cpuPerShard); this computer has 6 beside the reserve, so it gets 6\n')
    expect(result.state).toBe('passed')
    expect(lab.seen().slice(0, 2)).toEqual(['3', '6'])
  }, 60_000)

  it('inside a live lease with too few CPUs it is refused; with enough it runs in that grant', async () => {
    const lab = new Lab({ script: SEEN }).units()
    const take = (cpu) => broker.acquire({ class: 'builder', what: 'outer', cpu: { min: cpu, max: cpu },
      mem: { min: 1, max: 1 } }, lab.view())
    const few = await take(11)
    const refused = lab.run(['start'], { SAEN_LEASE: few.id })
    expect([refused.status, refused.stderr]).toEqual([3, `${TOOLS}full-check: refused: inside lease ${few.id}, which has 11 ` +
      'CPUs; a full run needs 12 (fullCheck.minShards x cpuPerShard): start it outside broker.mjs run\n'])
    expect(existsSync(join(lab.state, 'checks'))).toBe(false)
    await broker.release(few.id, lab.view())
    const enough = await take(13)
    expect(lab.full({ SAEN_LEASE: enough.id }).result.state).toBe('passed')
    expect(lab.seen().slice(0, 2)).toEqual(['6', '13'])
    await broker.release(enough.id, lab.view())
  }, 60_000)

  it('SAEN_BROKER=off: there is no grant, so no SAEN_SHARDS, not the caller\'s either', () => {
    const lab = new Lab({ script: 'echo "${SAEN_SHARDS-none}" > "$OUT/seen"' }).units()
    expect(lab.full({ SAEN_BROKER: 'off', SAEN_SHARDS: '99' }).result.state).toBe('passed')
    expect(lab.seen()[0]).toBe('none')
  }, 60_000)
})

describe('DW-3: what the command gets', () => {
  it('SAEN_KEEP_GOING=1, an empty SAEN_MAP_DIR and SAEN_RUN_DIR, and a SAEN_COMPLETE_FILE that is not there', () => {
    const script = 'ls -A "$SAEN_MAP_DIR" "$SAEN_RUN_DIR" | grep -v : | tr -d "\\n" > "$OUT/seen"; ' +
      '[ -e "$SAEN_COMPLETE_FILE" ] || echo "|$SAEN_KEEP_GOING|$SAEN_MAP_DIR|$SAEN_COMPLETE_FILE" >> "$OUT/seen"'
    const lab = new Lab({ script }).units()
    const { folder } = lab.full({ SAEN_KEEP_GOING: '0', SAEN_MAP_DIR: '/elsewhere' })
    expect(lab.seen()[0]).toBe(`|1|${folder}/map|${folder}/complete.txt`)
  }, 60_000)

  it('DW-7: without commands.unitAll it gets none of them, and nothing is saved', () => {
    const script = 'echo "${SAEN_SHARDS-}${SAEN_KEEP_GOING-}${SAEN_MAP_DIR-}${SAEN_RUN_DIR-}${SAEN_COMPLETE_FILE-}" ' +
      '> "$OUT/seen"; exit 1'
    const lab = new Lab({ script, commands: { unitAll: null } })
    const { out, result } = lab.full()
    expect(lab.seen()[0]).toBe('')
    expect(out.some((line) => /^(?:failed checks|failed|map): /.test(line))).toBe(false)
    expect(Object.keys(result)).not.toContain('failed')
    expect(lab.list()).toBe(null)
  }, 60_000)
})

describe('DW-4 and DW-6: a red run that ended by itself', () => {
  it('with SAEN_COMPLETE_FILE its list is complete: saved, in the failure log, every failed check shown', async () => {
    const lab = new Lab({ script: `${RED}; ${MAP}; ${COMPLETE}; exit 1` }).units()
    const { out, code, result, folder } = lab.full()
    expect([code, result.state]).toEqual([1, 'failed'])
    const line = lab.list()
    expect(line).toMatchObject({ epic: EPIC, commit: lab.head, run: result.id, complete: true, checks: ['a', 'b'],
      failureList: sha256(lab.commands.failureList) })
    const stored = readFileSync(join(lab.state, 'check-records', `${SYSTEM.repo(lab.top).repo}.jsonl`), 'utf8').trim()
    expect(line.record).toBe(sha256(stored)) // the one full-run line
    expect(readRecords({ kind: 'full-run' }, lab.system)).toMatchObject([{ what: 'fail', commit: lab.head }])
    const shown = [`failed checks: 2; the list is complete; after the fix: node .saen/rerun.mjs --run ${folder}/out ` +
      `--since ${lab.head.slice(0, 12)}`, 'failed: a', 'failed: b']
    expect(out.slice(-4, -1)).toEqual(shown)
    expect(lab.run(['status']).stdout.split('\n').slice(-4, -1)).toEqual(shown)
    expect(await lab.failures()).toContain('full run: 2 failed checks')
  }, 60_000)

  const incomplete = [
    ['no SAEN_COMPLETE_FILE', `${RED}; exit 1`, 'the command did not say that every part ran', ['a', 'b']],
    ['other text in it', `${RED}; echo 'complete, almost' > "$SAEN_COMPLETE_FILE"; exit 1`,
      'the command did not say that every part ran', ['a', 'b']],
    // kit 1.9.5 (story 116.1): cut paths make a red and cut run (process-kit-red-cut-chain.test.mjs); a cut group
    // cannot be named to commands.runChecks, so it still needs a new full run
    ['a cut group', `${RED}; ${COMPLETE}; echo group:slow >> "$SAEN_CUT_FILE"; exit 1`,
      'files were cut by a time limit', ['a', 'b']],
    ['a tree that changed', `${RED}; ${COMPLETE}; echo x > new.txt; exit 1`, 'the tree was not clean or HEAD moved',
      ['a', 'b']],
    ['an empty list', `: > "$SAEN_RUN_DIR/failures.txt"; ${COMPLETE}; exit 1`,
      'commands.failureList named no check', []],
    ['a list that fails', `${COMPLETE}; exit 1`, 'commands.failureList failed (exit 1)', []],
    ['a bad line', `echo 'no tab' > "$SAEN_RUN_DIR/failures.txt"; ${COMPLETE}; exit 1`,
      'commands.failureList line 1 has no tab', []],
  ]
  it.each(incomplete)('%s: complete is false, and a new full run is needed', (_, script, why, checks) => {
    const lab = new Lab({ script: `${MAP}; ${script}` }).units()
    const { out, result } = lab.full()
    expect(result).toMatchObject({ state: 'failed', complete: false, failed: checks })
    expect(lab.list()).toMatchObject({ complete: false, checks })
    const said = `failed checks: ${checks.length}; the list is not complete (${why}): ` +
      'a new full run is needed after the fix'
    expect(out).toContain(said)
    expect(lab.map(lab.head)).toHaveProperty('why') // no map, not for its own chain either
  }, 60_000)

  it('a list that does not fit is saved without names, and every name is still shown', () => {
    const script = `awk 'BEGIN { for (i = 1; i <= 5001; i++) print i "\\tred" }' > "$SAEN_RUN_DIR/failures.txt"; ${COMPLETE}; exit 1`
    const lab = new Lab({ script }).units()
    const { out } = lab.full()
    expect(lab.list()).toMatchObject({ complete: false, checks: [] })
    expect(out.filter((line) => line.startsWith('failed: '))).toHaveLength(5001)
    expect(out.join('\n')).toContain('(the list is too long to be saved): a new full run is needed after the fix')
  }, 60_000)

  it('commands.failureList not set: not complete', () => {
    const lab = new Lab({ script: `${COMPLETE}; exit 1`, commands: { failureList: null } }).units()
    expect(lab.full().result).toMatchObject({ complete: false, notComplete: 'commands.failureList is not set' })
  }, 60_000)

  it('stopped while it ran: no failure list and no map', async () => {
    const lab = new Lab({ script: `${RED}; ${MAP}; ${COMPLETE}; touch "$OUT/going"; sleep 30` }).units()
    expect(lab.run(['start']).status).toBe(0)
    while (!existsSync(join(lab.dir, 'going'))) await new Promise((done) => setTimeout(done, 25))
    expect(lab.run(['stop']).status).toBe(0)
    const { result, folder } = lab.wait()
    expect(result.state).toBe('cancelled')
    expect(result).not.toHaveProperty('failed')
    expect(lab.list()).toBe(null)
    expect(lab.map(lab.head)).toHaveProperty('why')
    expect(existsSync(join(folder, 'map'))).toBe(false)
  }, 60_000)
})

describe('DW-5: which run keeps its map', () => {
  it('a green run: for every reader', () => {
    const lab = new Lab({ script: MAP }).units()
    const { out } = lab.full()
    expect(out).toContain('map: kept')
    const { dir, commit } = lab.map()
    expect([commit, readFileSync(join(dir, 'map.json'), 'utf8')]).toEqual([lab.head, 'map\n'])
  }, 60_000)

  it('a red run with a complete list: for its own chain only', () => {
    const lab = new Lab({ script: `${RED}; ${MAP}; ${COMPLETE}; exit 1` }).units()
    expect(lab.full().out).toContain('map: kept for the re-runs of this run only')
    expect(lab.map().why).toContain('there is no map yet')
    expect(lab.map(lab.head)).toMatchObject({ commit: lab.head })
  }, 60_000)

  it('a green run on a loaded computer, and a run with cut files: none', () => {
    const lab = new Lab({ script: `${MAP}; echo "$SAEN_LOADED" > "$OUT/seen"` }).units()
    const { out, result } = lab.full({}, { cpus: 32, load: 24 })
    expect([lab.seen()[0], result.state]).toEqual(['1', 'passed'])
    expect(out).toContain('map: not kept: the computer was loaded')
    lab.script(`${MAP}; echo tests/a.js >> "$SAEN_CUT_FILE"`)
    expect(lab.full().result.state).toBe('cut')
    expect(lab.map(lab.head)).toHaveProperty('why')
  }, 60_000)

  it('a map with a link in it, or over 64 MiB: not kept, and the run still passes', () => {
    const lab = new Lab({ script: `${MAP}; ln -s /etc/hosts "$SAEN_MAP_DIR/link"` }).units()
    const linked = lab.full()
    expect(linked.result).toMatchObject({ state: 'passed', map: 'not kept: the map holds a link or a special file' })
    lab.script('dd if=/dev/zero of="$SAEN_MAP_DIR/big" bs=1048576 count=65 2>/dev/null')
    const big = lab.full()
    expect(big.result).toMatchObject({ state: 'passed', map: 'not kept: the map is over 64 MiB or 10,000 entries' })
    expect(lab.map()).toHaveProperty('why')
    expect(existsSync(join(big.folder, 'map'))).toBe(false)
  }, 60_000)
})

describe('116.2: a map that stands for the run\'s own code is not built again', () => {
  const SAW = 'echo "${SAEN_MAP_DIR-none}" > "$OUT/seen"'

  it('a second full run on the same commit: no SAEN_MAP_DIR, not the caller\'s either; map: kept from <commit>', () => {
    const lab = new Lab({ script: `${MAP}; ${SAW}` }).units()
    const first = lab.full()
    expect(lab.seen()[0]).toBe(`${first.folder}/map`)
    expect(first.out).toContain('map: kept')
    const second = lab.full({ SAEN_MAP_DIR: '/elsewhere' })
    expect(second.result.state).toBe('passed')
    expect(lab.seen()[0]).toBe('none')
    expect(second.result.map).toBe(`kept from ${lab.head.slice(0, 12)}`)
    expect(second.out).toContain(`map: kept from ${lab.head.slice(0, 12)}`)
    expect(second.out.some((line) => line.startsWith('map: not kept'))).toBe(false)
    expect(existsSync(join(second.folder, 'map'))).toBe(false)
    expect(lab.map()).toMatchObject({ commit: lab.head, age: 0 }) // the first run's map still stands
  }, 90_000)

  it('after a commit of documents only, the map still stands for the code: kept from the older commit', () => {
    const lab = new Lab({ script: `${MAP}; ${SAW}` }).units()
    lab.full()
    const mapped = lab.head
    lab.commit(`docs/epics/${EPIC}/notes.md`)
    lab.units()
    const { result } = lab.full()
    expect(lab.seen()[0]).toBe('none')
    expect(result.map).toBe(`kept from ${mapped.slice(0, 12)}`)
  }, 90_000)

  it('a run on a newer commit of code still gets one, and keeps its own map', () => {
    const lab = new Lab({ script: `${MAP}; ${SAW}` }).units()
    lab.full()
    lab.commit('app.js')
    lab.units()
    const { folder, out } = lab.full({ SAEN_MAP_DIR: '/elsewhere' })
    expect(lab.seen()[0]).toBe(`${folder}/map`)
    expect(out).toContain('map: kept')
    expect(lab.map()).toMatchObject({ commit: lab.head, age: 0 })
  }, 90_000)

  it('a map kept for a red run\'s own chain is not reused by the next run', () => {
    const lab = new Lab({ script: `${RED}; ${MAP}; ${COMPLETE}; ${SAW}; exit 1` }).units()
    const first = lab.full()
    expect(first.out).toContain('map: kept for the re-runs of this run only')
    lab.script(`${MAP}; ${SAW}`)
    const second = lab.full()
    expect(lab.seen()[0]).toBe(`${second.folder}/map`)
    expect(second.out).toContain('map: kept')
  }, 90_000)

  it('envOf: without the run\'s repo and commit, as before; without commands.unitAll, nothing', () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-full-env-')))
    scratch.push(dir)
    const plan = { on: true, perShard: 2 }
    const env = results.envOf(plan, dir, { cpu: { grant: 8 } })
    expect(env).toMatchObject({ SAEN_SHARDS: '4', SAEN_MAP_DIR: join(dir, 'map'), SAEN_RUN_DIR: join(dir, 'out') })
    expect(plan.reused).toBeUndefined()
    expect(existsSync(join(dir, 'map'))).toBe(true)
    expect(results.envOf({ on: false }, dir, null)).toEqual({})
  })
})

describe('with the real broker and this computer', () => {
  it('a red run gets its shards from a real grant, and its list is saved', () => {
    const lab = new Lab({ script: `${SEEN}; ${RED}; ${COMPLETE}; exit 1` }).units()
    const { result } = lab.full({}, COMPUTER, SCRIPT)
    expect(result).toMatchObject({ state: 'failed', complete: true, failed: ['a', 'b'] })
    const [shards, cpus] = lab.seen().map(Number)
    const cpuCount = caps.machineCpus()
    const { min, max } = caps.classRange('final', { commands: { unitAll: 'x' }, fullCheck: { minShards: 6, cpuPerShard: 2 } }, cpuCount)
    expect(cpus).toBeGreaterThanOrEqual(min)
    expect(cpus).toBeLessThanOrEqual(max)
    expect(shards).toBe(Math.max(1, Math.floor(cpus / 2)))
    expect(lab.list()).toMatchObject({ complete: true, checks: ['a', 'b'] })
  }, 90_000)
})
