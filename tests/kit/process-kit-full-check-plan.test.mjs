/**
 * process-kit-full-check-plan.test.mjs — story 112.22: the dry run, the preflight, the smoke part, the shards, the
 * planned time and re-run first (DW-3 to DW-10).
 *
 * Each test makes a repo in a temporary folder with a state folder of its own. `start` and `plan` run full-check.mjs's
 * main in this process with a runner that starts nothing; the smoke and red-run tests run a real runner through a
 * driver with a made-up computer.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync,
  writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'full-check.mjs')
const fullCheck = await import(SCRIPT)
const { append } = await import(join(CORE, 'check-records.mjs'))
const { appendRerun, commandHashes } = await import(join(CORE, 'rerun-records.mjs'))
const { appendPart } = await import(join(CORE, 'batch-records.mjs'))
const { saveMap, SYSTEM } = await import(join(CORE, 'change-map.mjs'))
const { createHash } = await import('node:crypto')

const EPIC = '12-x'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
const GIB = 1024 ** 3
const DRIVER = `
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const { main, SYSTEM } = await import(${JSON.stringify(SCRIPT)})
const system = { ...SYSTEM, cpus: () => 32, loadavg: () => [0, 0, 0], busyCores: () => null,
  memory: () => ({ total: 64 * 1024 ** 3, available: 64 * 1024 ** 3 }),
  startRunner: (args, cwd) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '_runner', ...args],
      { cwd, detached: true, stdio: 'ignore' })
    child.unref()
    return child.pid
  } }
const code = await main(process.argv.slice(2), system)
if (process.argv[2] === '_runner') process.exit(code)
process.exitCode = code
`

class Lab {
  constructor({ verifyPr = 'true', commands = {}, settings = {} } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-full-plan-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.top)
    mkdirSync(join(this.dir, 'home'))
    writeFileSync(join(this.dir, 'driver.mjs'), DRIVER)
    this.commands = { verifyPr, ...commands }
    this.settings = { optIn: { agentLimits: true }, fullCheck: { memoryMaxGb: 1 }, ...settings }
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.top }
    this.git('init', '-q', '-b', 'main')
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.write('.saen/process.json', JSON.stringify({ ...this.settings, commands: this.commands }))
    this.commit('settings')
    this.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    this.head = this.commit('start')
  }
  write(path, text) {
    mkdirSync(dirname(join(this.top, path)), { recursive: true })
    writeFileSync(join(this.top, path), text)
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.top, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  commit(message) {
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return (this.head = this.git('rev-parse', 'HEAD'))
  }
  /** 118.2: a done final review of HEAD, so that the review rule (review-gate.mjs) lets start and plan on the epic's
   * integration branch go on to the rules these tests are about. */
  review(args) {
    if (!['start', 'plan'].includes(args[0])) return
    const env = { PATH: process.env.PATH, HOME: join(this.dir, 'home'), SAEN_STATE_DIR: this.state }
    const record = (...words) => spawnSync(process.execPath, [join(CORE, 'review-record.mjs'), ...words], { cwd: this.top, encoding: 'utf8', env })
    const id = record('start', '--epic', EPIC, '--commit', this.git('rev-parse', 'HEAD'), '--kind', 'final').stdout.trim().split('\n').at(-1)
    expect(record('done', '--id', id, '--findings', 'none').status).toBe(0)
  }
  /** `args` in this process; the runner never starts. */
  async call(args, { cpus = 32, extra = {} } = {}) {
    this.review(args)
    let [out, err, started] = ['', '', 0]
    const system = { ...fullCheck.SYSTEM, cwd: () => this.top, stateDir: () => this.state, env: () => ({ PATH: process.env.PATH }),
      cpus: () => cpus, loadavg: () => [0, 0, 0], busyCores: () => null, memory: () => ({ total: 64 * GIB, available: 64 * GIB }),
      out: (text) => (out += text), err: (text) => (err += text), startRunner: () => void (started += 1), ...extra }
    const status = await fullCheck.main(args, system)
    return { status, out, err, started }
  }
  real(args) {
    this.review(args)
    const r = spawnSync(process.execPath, [join(this.dir, 'driver.mjs'), ...args], { cwd: this.top, encoding: 'utf8',
      timeout: 90_000, env: { PATH: process.env.PATH, HOME: join(this.dir, 'home'), TMPDIR: tmpdir(),
        SAEN_STATE_DIR: this.state, OUT: this.dir } })
    expect(r.error).toBeUndefined()
    return r
  }
  full() {
    const started = this.real(['start'])
    expect(started.status, started.stderr).toBe(0)
    this.real(['wait'])
    const runs = join(this.state, 'checks', readdirSync(join(this.state, 'checks'))[0])
    const folder = join(runs, readdirSync(runs).sort().at(-1))
    return { started, folder, result: JSON.parse(readFileSync(join(folder, 'result'), 'utf8')) }
  }
  record(over = {}) {
    return append({ v: 1, time: new Date().toISOString(), kind: 'full-run', story: null, epic: EPIC, commit: this.head,
      clean: true, files: [], exit: 0, signal: null, ranS: 120, lease: null, what: 'pass', argv: '0'.repeat(64), ...over },
    this.system)
  }
  units() {
    appendPart({ v: 1, time: new Date().toISOString(), epic: EPIC, commit: this.head, base: this.head, part: 'units',
      clean: true, exit: 0, signal: null, ranS: 1, command: createHash('sha256').update(this.commands.unitAll).digest('hex'),
      checks: null, scope: 'full' }, this.system)
    return this
  }
  list(checks, name = 'gate.json', more = {}) {
    const path = join(this.dir, name)
    writeFileSync(path, JSON.stringify({ readers: { units: [], checks }, screenGroups: [{ checks: [] }], ...more }))
    return path
  }
  map(name) {
    const source = join(this.dir, 'map')
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, name), 'x\n')
    expect(saveMap(source, this.head, this.system)).toHaveProperty('dir')
  }
  wrote(name) {
    return existsSync(join(this.state, name))
  }
}

const AGAIN = ['--again', 'a new screen for every product']

describe('DW-3: plan', () => {
  it('prints the preflight lines and one plan line, starts nothing and writes nothing, exit 0', async () => {
    const lab = new Lab({ verifyPr: 'npm run verify' })
    const run = await lab.call(['plan'])
    expect(run.status, run.err).toBe(0)
    expect(run.out).toMatch(/^state folder: .*\nreview rule: final review r[0-9a-f]{12} on [0-9a-f]{12} covers [0-9a-f]{12}\nnode: ok\ntree: ok\nintegration tip: ok\nstack doctor: ok\nplan: runs npm run verify; order: units \(not required here\), smoke skipped \(commands\.keyChecks is not set\), the long chain; no shards; .*planned time: not measured\n$/)
    expect(run.started).toBe(0)
    for (const name of ['checks', 'leases', 'guard-overrides.jsonl']) expect(lab.wrote(name), name).toBe(false)
  })
})

describe('DW-4 and DW-5: the preflight', () => {
  it('refuses an integration branch HEAD does not hold, for plan and start', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '-b', 'story/12.1-a')
    lab.git('checkout', '-q', `feature/epic-${EPIC}`)
    lab.commit('ahead')
    lab.git('checkout', '-q', 'story/12.1-a')
    const plan = await lab.call(['plan', '--epic', EPIC])
    expect(plan.status).toBe(3)
    expect(plan.out).toContain(`integration tip: refused: HEAD does not hold the tip of feature/epic-${EPIC}`)
    const start = await lab.call(['start', '--epic', EPIC])
    expect([start.status, start.started]).toEqual([3, 0])
    expect(start.err).toContain('HEAD does not hold the tip')
    expect(lab.wrote('checks')).toBe(false)
  })

  it('runs the stack doctor: a failure and a doctor over its time are named', async () => {
    const bad = new Lab({ commands: { stackDoctor: 'exit 7' } })
    expect((await bad.call(['plan'])).out).toContain('stack doctor: refused: stack doctor failed (exit 7)')
    const slow = new Lab({ commands: { stackDoctor: 'sleep 30' } })
    const run = await slow.call(['start'], { extra: { doctorMs: 200 } })
    expect([run.status, run.started]).toEqual([3, 0])
    expect(run.err).toContain('stack doctor timed out')
    expect(slow.wrote('checks')).toBe(false)
  })

  it('M14: the stack doctor runs only on the free pool stacks, the ones the run can use', async () => {
    const lab = new Lab({ commands: { stackDoctor: 'test {stack} = 1' } })
    const repo = fullCheck.SYSTEM.repo(lab.top).repo
    const poolStacks = () => [{ stack: 1, repo, state: 'free' }, { stack: 2, repo, state: 'starting' },
      { stack: 3, repo, state: 'stop failed' }, { stack: 4, repo, state: 'busy' }, { stack: 5, repo: 'other', state: 'free' }]
    const plan = await lab.call(['plan'], { extra: { poolStacks } })
    expect(plan.out).toContain('stack 1 doctor: ok')
    expect(plan.out).not.toMatch(/stack [2-5] doctor/)
    expect(plan.status, plan.out).toBe(0)
  })

  it('story 113.7 review M4: {stack} is the pool stack\'s own name, SAEN_STACK_ID its number', async () => {
    const lab = new Lab({ commands: { stackDoctor: 'test {stack} = t1 && test "$SAEN_STACK_ID" = 1' } })
    const repo = fullCheck.SYSTEM.repo(lab.top).repo
    const plan = await lab.call(['plan'], { extra: { poolStacks: () => [{ stack: 1, name: 't1', repo, state: 'free' }] } })
    expect(plan.out).toContain('stack 1 doctor: ok')
    expect(plan.status, plan.out).toBe(0)
  })

  it('knows a check name by the files tracked at HEAD, never by the map\'s content', async () => {
    const lab = new Lab()
    lab.write('e2e/held.spec.js', 'x\n')
    lab.commit('a check')
    const list = lab.list(['e2e/held.spec.js', 'nope‮'])
    expect((await lab.call(['plan', '--list', list])).out).toContain('check names: refused: no change map: names not checked')
    lab.map('checks-map.json')
    const plan = await lab.call(['plan', '--list', list])
    expect(plan.status).toBe(3)
    expect(plan.out).toContain('unknown check: nope\\u202e')
    expect(plan.out).not.toContain('‮')
    const start = await lab.call(['start', '--list', list])
    expect([start.status, start.started]).toEqual([3, 0])
    expect(start.err).toContain('unknown check')
    expect((await lab.call(['plan', '--list', lab.list(['e2e/held.spec.js'], 'good.json')])).status).toBe(0)
    expect((await lab.call(['plan', '--list', lab.list(['checks-map.json'], 'map.json')])).out).toContain('unknown check')
  })

  it('refuses a gate list that is not checked', async () => {
    const lab = new Lab()
    lab.map('checks-map.json')
    for (const more of [{ notChecked: true, rest: 'no change map' }, { unread: [{ file: 'a.js', checks: [] }] }]) {
      const run = await lab.call(['start', '--list', lab.list([], 'open.json', more)])
      expect([run.status, run.started]).toEqual([3, 0])
      expect(run.err).toContain('gate list: refused: it ')
    }
  })

  it('a list that is a link, not JSON or over 4 MiB is exit 2', async () => {
    const lab = new Lab()
    const good = lab.list([])
    symlinkSync(good, join(lab.dir, 'link.json'))
    writeFileSync(join(lab.dir, 'bad.json'), '{')
    writeFileSync(join(lab.dir, 'big.json'), ' '.repeat(4 * 1024 * 1024 + 1))
    for (const name of ['link.json', 'bad.json', 'big.json']) {
      const run = await lab.call(['start', '--list', join(lab.dir, name)])
      expect([run.status, run.started], name).toEqual([2, 0])
    }
  })
})

describe('DW-6: smoke first', () => {
  const WRITE = (word) => `echo "${word} $SAEN_SHARDS" >> "$OUT/order"`
  const lab = (keyChecks) => new Lab({ verifyPr: WRITE('long'), commands: { unitAll: 'npm test', keyChecks,
    failureList: 'printf "a\\tred\\n"' } }).units()

  it('runs commands.keyChecks first with the same shards, then the long chain', () => {
    const one = lab(WRITE('smoke'))
    const { result } = one.full()
    expect(result.state).toBe('passed')
    const [smoke, long] = readFileSync(join(one.dir, 'order'), 'utf8').trim().split('\n')
    expect(smoke).toMatch(/^smoke \d+$/)
    expect(long).toBe(smoke.replace('smoke', 'long'))
    expect(result.smoke.code).toBe(0)
  }, 90_000)

  it('leaves the long chain none of the smoke\'s outputs', () => {
    const one = new Lab({ verifyPr: 'ls -A "$SAEN_RUN_DIR" "$SAEN_MAP_DIR" > "$OUT/left"; test ! -e "$SAEN_COMPLETE_FILE"',
      commands: { unitAll: 'npm test', failureList: 'printf "a\\tred\\n"',
        keyChecks: 'echo complete > "$SAEN_COMPLETE_FILE"; touch "$SAEN_RUN_DIR/a" "$SAEN_MAP_DIR/b"' } }).units()
    expect(one.full().result.state).toBe('passed')
    expect(readFileSync(join(one.dir, 'left'), 'utf8')).not.toMatch(/^[ab]$/m)
  }, 90_000)

  it('a red smoke that wrote `complete` leaves a list that is not complete', () => {
    const one = lab('echo complete > "$SAEN_COMPLETE_FILE"; exit 1')
    const { result } = one.full()
    expect([result.state, result.failed, result.complete]).toEqual(['failed', ['a'], false])
    expect(result.notComplete).toBe('the command did not say that every part ran')
  }, 90_000)

  it('a red smoke ends the run as failed with the line, and the long chain does not start', () => {
    const one = lab(`${WRITE('smoke')}; exit 1`)
    const { result } = one.full()
    expect(result.state).toBe('failed')
    expect(result.why).toMatch(/^smoke failed after \d+\.\d min: the long chain did not start$/)
    expect(result.failed).toEqual(['a'])
    expect(readFileSync(join(one.dir, 'order'), 'utf8')).not.toContain('long')
  }, 90_000)
})

describe('DW-7: shards', () => {
  const settings = (extra = {}) => ({ commands: { unitAll: 'npm test' }, ...extra })

  it('plans inside the class range and never raises the lease', async () => {
    const lab = new Lab(settings()).units()
    const run = await lab.call(['plan'], { cpus: 32 })
    expect(run.status, run.out + run.err).toBe(0)
    expect(run.out).toContain('; up to 10 shards; 12 to 21 CPUs;')
    expect(run.out).toContain('; 12 to 21 CPUs; SAEN_SHARDS 10; planned time') // 118.6: the plan line names SAEN_SHARDS
  })

  const oneShard = (final) => new Lab(settings({ settings: { fullCheck: { memoryMaxGb: 1, minShards: 1 },
    broker: { classCpu: { final, release: 'half-3/4' } } } })).units()

  it('warns and passes when the repo\'s own classCpu.final makes the one shard', async () => {
    const lab = oneShard('2-3')
    const plan = await lab.call(['plan'], { cpus: 32 })
    expect(plan.status, plan.out + plan.err).toBe(0)
    expect(plan.out).toMatch(/shards: warning: 1 shard, broker\.classCpu\.final \(2-3\) limits the run to 3 CPUs while 28 are free .*planned time: not measured/)
    const start = await lab.call(['start'], { cpus: 32 })
    expect([start.started, start.err.includes('shards: warning: 1 shard')]).toEqual([1, true])
  })

  it('refuses one shard the default class made while the free CPUs fit more', async () => {
    const lab = new Lab(settings({ settings: { fullCheck: { memoryMaxGb: 1, minShards: 1, cpuPerShard: 12 } } })).units()
    const run = await lab.call(['plan'], { cpus: 32 })
    expect(run.status, run.out + run.err).toBe(3)
    expect(run.out).toContain('the plan is 1 shard while')
  })
})

describe('DW-8: planned time', () => {
  it('is not measured with no record, and the last green full run with one', async () => {
    const lab = new Lab()
    expect((await lab.call(['plan'])).out).toContain('planned time: not measured')
    lab.record()
    expect((await lab.call(['plan'])).out).toContain('planned time: smoke not measured, long chain 2.0 min')
  })
})

describe('DW-9: re-run first after a red run', () => {
  const RERUN = { failureList: 'printf "a\\tred\\n"', checksForChange: 'true', runChecks: 'true' }
  const red = () => {
    const lab = new Lab({ verifyPr: 'exit 1', commands: RERUN })
    expect(lab.full().result.state).toBe('failed')
    lab.write('notes.md', 'fix\n')
    lab.commit('markdown only')
    return lab
  }

  it('refuses start and plan on a later commit, unless --again', async () => {
    const lab = red()
    const run = await lab.call(['start'])
    expect([run.status, run.started]).toEqual([3, 0])
    expect(run.err).toMatch(/the last full run is red: run node \.saen\/rerun\.mjs --run \S+ --since [0-9a-f]{12} first/)
    expect((await lab.call(['plan'])).out).toContain('re-run first: refused: the last full run is red')
    expect((await lab.call(['start', ...AGAIN])).started).toBe(1)
  }, 90_000)

  it('a re-run that exited 3 on a later commit lets it start', async () => {
    const lab = red()
    const since = lab.git('rev-parse', `${lab.head}^`)
    appendRerun({ v: 1, time: new Date().toISOString(), kind: 'rerun', epic: EPIC, since, commit: lab.head, clean: true,
      verdict: 'full', failed: 1, touched: 0, commands: commandHashes({ failureList: 'a', checksForChange: 'b', runChecks: 'c' }),
      exit: 3, signal: null, ranS: 1 }, lab.system)
    expect((await lab.call(['start'])).started).toBe(1)
  }, 90_000)

  it('a later cancelled, incomplete or changed run does not lift the red one', async () => {
    const lab = red()
    lab.record({ what: 'fail', exit: 1, signal: 'SIGTERM' })
    lab.record({ what: 'incomplete', exit: 1 })
    lab.record({ what: 'changed', exit: 1 })
    lab.commit('later')
    const run = await lab.call(['start'])
    expect([run.status, run.started], run.err).toEqual([3, 0])
    expect(run.err).toContain('the last full run is red')
  }, 90_000)

  it('with the red run\'s folder gone, refuses nothing the 1.8.5 rule allows', async () => {
    const lab = red()
    rmSync(join(lab.state, 'checks'), { recursive: true, force: true })
    expect((await lab.call(['start'])).started).toBe(1)
  }, 90_000)

  it('does not demand a re-run of an incomplete list, and says why', async () => {
    const lab = new Lab({ verifyPr: 'exit 1', commands: { ...RERUN, unitAll: 'npm test' } }).units()
    expect(lab.full().result.complete).toBe(false)
    lab.write('notes.md', 'fix\n')
    lab.commit('fix')
    const run = await lab.units().call(['start'])
    expect(run.started, run.err).toBe(1)
    expect(run.out).toContain('re-run first: not required: its list of failed checks is not complete')
  }, 90_000)

  it('a repo with no full-run record does not refuse, nor do runs that are not red', async () => {
    const lab = new Lab()
    expect((await lab.call(['start'])).started).toBe(1)
    lab.record({ what: 'fail', exit: 1, signal: 'SIGTERM' })
    lab.record({ what: 'incomplete', exit: 1 })
    lab.commit('later')
    expect((await lab.call(['start'])).started).toBe(1)
  })
})

describe('DW-10: plan refuses as start does', () => {
  it('a dirty tree, a detached HEAD and no commands.verifyPr, with exit 3', async () => {
    const dirty = new Lab()
    dirty.write('new.txt', 'x')
    const detached = new Lab()
    detached.git('checkout', '-q', '--detach')
    const none = new Lab({ verifyPr: ' ' })
    for (const [lab, why] of [[dirty, /work tree is not clean/], [detached, /HEAD is detached/], [none, /commands\.verifyPr is missing/]]) {
      const plan = await lab.call(['plan'])
      expect(plan.status).toBe(3)
      expect(plan.err).toMatch(why)
      expect((await lab.call(['start'])).err).toBe(plan.err)
    }
  })

  it('plan given to wait, status, stop or cut is exit 2', async () => {
    const lab = new Lab()
    for (const command of ['wait', 'status', 'stop', 'cut']) expect((await lab.call([command, 'plan'])).status, command).toBe(2)
  })
})
