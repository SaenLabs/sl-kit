/**
 * process-kit-file-times.test.mjs — story 118.6: shard plans from real full-run times (file-times.mjs).
 *
 * The runner's times file, the times store (per repo and per machine), the plan helper (median of the last 3 results,
 * each normalised by its run's time scale; a longest-first balanced split), export and import, the end report (plan
 * against real per shard, files over 1.5x, "plan stale", "split this"), the warnings of batch-check and check-gate pr,
 * fullCheck.splitMinutes, the plan line's SAEN_SHARDS, and one real full run through full-check.mjs and its runner
 * under load (SAEN_LOADED=1) that saves its times and keeps a cut file out. Each test has its own repo and state folder.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const TIMES = await import(join(CORE, 'file-times.mjs'))
const gate = await import(join(CORE, 'check-gate.mjs'))
const optIn = await import(join(CORE, 'opt-in.mjs'))
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
const line = (file, seconds, more = {}) => JSON.stringify({ file, seconds, result: 'passed', shard: 1, plannedSeconds: null, ...more })

class Repo {
  constructor({ model = 'Test CPU', cpus = 8 } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-file-times-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.run = join(this.dir, 'run')
    mkdirSync(this.top)
    mkdirSync(this.run)
    this.git('init', '-q', '-b', 'main')
    this.output = ''
    this.errors = ''
    this.machine(model, cpus)
  }
  machine(model, cpus) {
    this.system = { ...TIMES.SYSTEM, stateDir: () => this.state, cwd: () => this.top, cpuModel: () => model, cpuCount: () => cpus,
      wall: () => Date.parse('2026-12-21T12:00:00Z'), out: (text) => (this.output += text), err: (text) => (this.errors += text) }
    return this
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
  /** One full run's times file and its save: saveRun's answer. */
  save(lines, { scale = 1, load = 1, cut = [], splitMinutes, run = 'w000000000000-20261221T000000000-00000000' } = {}) {
    rmSync(this.run, { recursive: true, force: true })
    mkdirSync(this.run)
    const env = TIMES.timesEnv(this.run)
    writeFileSync(env.SAEN_TIMES_FILE, `${lines.join('\n')}\n`)
    return TIMES.saveRun({ top: this.top, commit: 'a'.repeat(40), runId: run, dir: this.run, cut, started: { scale, load }, splitMinutes }, this.system)
  }
  store() {
    const folder = join(this.state, 'file-times')
    const repo = join(folder, readdirSync(folder)[0])
    return readdirSync(repo).map((name) => join(repo, name))
  }
  async main(...args) {
    this.output = ''
    this.errors = ''
    return TIMES.main(args, this.system)
  }
}

describe('the runner\'s file and the store', () => {
  it('timesEnv makes an empty 0600 file in the run folder', () => {
    const repo = new Repo()
    const env = TIMES.timesEnv(repo.run)
    expect(env.SAEN_TIMES_FILE).toBe(join(repo.run, 'times.jsonl'))
    expect(statSync(env.SAEN_TIMES_FILE).mode & 0o777).toBe(0o600)
    expect(readFileSync(env.SAEN_TIMES_FILE, 'utf8')).toBe('')
    expect(TIMES.timesEnv(repo.run)).toEqual({}) // never over a file that is there
  })

  it('a loaded run saves its passed and failed files with the load noted; a cut or killed file saves nothing', () => {
    const repo = new Repo()
    const said = repo.save([
      line('tests/a.test.mjs', 30, { cpuSeconds: 20 }),
      line('tests/b.test.mjs', 12, { result: 'failed' }),
      line('tests/c.test.mjs', 50), // cut by the time limit
      line('tests/d.test.mjs', 9, { result: 'killed' }),
      '{"file":"/etc/passwd","seconds":1,"result":"passed","shard":1}',
      'not json',
    ], { scale: 1.5, load: 40, cut: ['tests/c.test.mjs'] })
    expect(said.saved).toBe(2)
    expect(said.lines[0]).toBe('times: saved 2 files (scale 1.5, loaded: noted; 1 cut, nothing saved for them), 2 lines skipped (not of the runner\'s shape)')
    const [file] = repo.store()
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    expect(saved).toMatchObject({ v: 1, scale: 1.5, load: 40, loaded: true, from: 'own', machine: { model: 'Test CPU', cpus: 8 },
      files: { 'tests/a.test.mjs': [30, 20], 'tests/b.test.mjs': [12, null] } })
    expect(Object.keys(saved.files)).toEqual(['tests/a.test.mjs', 'tests/b.test.mjs'])
  })

  it('an unloaded run is saved as not loaded; a run with no line saves nothing and says nothing', () => {
    const repo = new Repo()
    expect(repo.save([line('tests/a.test.mjs', 3)], { scale: 1 }).lines[0]).toMatch(/^times: saved 1 files \(scale 1; 0 cut/)
    expect(JSON.parse(readFileSync(repo.store()[0], 'utf8')).loaded).toBe(false)
    expect(repo.save([])).toEqual({})
    expect(readFileSync(repo.store()[0], 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('keeps each machine apart (CPU model and count)', () => {
    const repo = new Repo()
    repo.save([line('tests/a.test.mjs', 3)])
    repo.machine('Test CPU', 16).save([line('tests/a.test.mjs', 3)])
    repo.machine('Other CPU', 8).save([line('tests/a.test.mjs', 3)])
    expect(repo.store()).toHaveLength(3)
  })
})

describe('the plan helper', () => {
  it('a file\'s time is the median of its last 3 saved results, each over its run\'s scale; fewer and none are said', () => {
    const repo = new Repo()
    repo.save([line('tests/a.test.mjs', 1000), line('tests/b.test.mjs', 40)]) // the oldest: not among a's last 3
    repo.save([line('tests/a.test.mjs', 100)], { scale: 2 }) // 50
    repo.save([line('tests/a.test.mjs', 60)]) // 60
    repo.save([line('tests/a.test.mjs', 210)], { scale: 3 }) // 70
    const { times, from, note } = TIMES.timesOf(repo.top, ['tests/a.test.mjs', 'tests/b.test.mjs', 'tests/new.test.mjs'], repo.system)
    expect(from).toBe('own')
    expect(note).toBe('this machine (Test CPU, 8 CPUs), 4 full runs')
    expect(times.get('tests/a.test.mjs')).toEqual({ seconds: 60, how: 'median of 3' })
    expect(times.get('tests/b.test.mjs')).toEqual({ seconds: 40, how: '1 run' })
    expect(times.get('tests/new.test.mjs')).toEqual({ seconds: 50, how: 'default' }) // the median of the known ones
    expect(TIMES.timesOf(new Repo().top, ['x.test.mjs'], new Repo().system).times.get('x.test.mjs')).toEqual({ seconds: 60, how: 'default' })
  })

  it('splits longest first, each file to the shard with the least time so far', () => {
    const times = new Map([['a', 50], ['b', 40], ['c', 30], ['d', 20], ['e', 10]].map(([f, s]) => [f, { seconds: s, how: '1 run' }]))
    const plan = TIMES.planOf(times, 2)
    expect(plan.map((one) => [one.seconds, one.files.map((f) => f.file)])).toEqual([[80, ['a', 'd', 'e']], [70, ['b', 'c']]])
    expect(TIMES.planOf(times, 3).map((one) => one.seconds)).toEqual([50, 50, 50])
  })

  it('plan prints each file\'s time, how it was found, and its shard; --files and --json', async () => {
    const repo = new Repo()
    repo.save([line('tests/a.test.mjs', 90), line('tests/b.test.mjs', 30), line('tests/c.test.mjs', 30)])
    writeFileSync(join(repo.top, 'list.txt'), 'tests/a.test.mjs\ntests/b.test.mjs\ntests/z.test.mjs\n')
    expect(await repo.main('plan', '--shards', '2', '--files', 'list.txt')).toBe(0)
    expect(repo.output.split('\n')).toEqual([
      'file-times: 3 files, 2 shards; times: this machine (Test CPU, 8 CPUs), 1 full runs',
      'file-times: shard 1: 90.0 s, 1 files',
      'file-times: shard 2: 90.0 s, 2 files',
      '1 90.0 s (1 run) tests/a.test.mjs',
      '2 60.0 s (default) tests/z.test.mjs',
      '2 30.0 s (1 run) tests/b.test.mjs',
      '',
    ])
    expect(await repo.main('plan', '--shards', '1', '--json')).toBe(0)
    expect(JSON.parse(repo.output).shards[0].files.map((f) => f.file)).toEqual(['tests/a.test.mjs', 'tests/b.test.mjs', 'tests/c.test.mjs'])
    for (const bad of [['plan'], ['plan', '--shards', '0'], ['plan', '--shards', '65'], ['plan', '--shards', '2', '--what'], ['export', 'x'], ['import']]) {
      expect(await repo.main(...bad), bad.join(' ')).toBe(2)
    }
    writeFileSync(join(repo.top, 'bad.txt'), '../outside.test.mjs\n')
    expect(await repo.main('plan', '--shards', '2', '--files', 'bad.txt')).toBe(1)
    expect(repo.errors).toContain('not a safe relative path in --files')
  })

  it('export and import move the times to a new machine, marked as from another machine until 3 own runs exist', async () => {
    const old = new Repo({ model: 'Old CPU', cpus: 32 })
    old.save([line('tests/a.test.mjs', 100)])
    old.save([line('tests/a.test.mjs', 120)])
    expect(await old.main('export')).toBe(0)
    const exported = old.output
    expect(JSON.parse(exported)).toMatchObject({ v: 1, kind: 'file-times', machine: { model: 'Old CPU', cpus: 32 } })
    writeFileSync(join(old.top, 'times.json'), exported)
    expect(await old.main('import', 'times.json')).toBe(1) // the same machine
    expect(old.errors).toContain('these times are from this machine')
    old.machine('New CPU', 64)
    expect(await old.main('import', 'times.json')).toBe(0)
    expect(old.output).toBe('file-times: imported 2 runs from Old CPU, 32 CPUs; they count until 3 own runs exist\n')
    const one = () => TIMES.timesOf(old.top, ['tests/a.test.mjs'], old.system)
    expect(one().note).toBe('from another machine (Old CPU, 32 CPUs) until 3 own runs exist (0 so far)')
    expect(one().times.get('tests/a.test.mjs')).toEqual({ seconds: 110, how: '2 runs' })
    for (const seconds of [10, 20]) old.save([line('tests/a.test.mjs', seconds)])
    expect(one().note).toBe('from another machine (Old CPU, 32 CPUs) until 3 own runs exist (2 so far)')
    old.save([line('tests/a.test.mjs', 30)])
    expect(one()).toMatchObject({ from: 'own', note: 'this machine (New CPU, 64 CPUs), 3 full runs' })
    expect(one().times.get('tests/a.test.mjs')).toEqual({ seconds: 20, how: 'median of 3' })
    writeFileSync(join(old.top, 'junk.json'), '{"v":1}')
    expect(await old.main('import', 'junk.json')).toBe(1)
  })
})

describe('the end report', () => {
  const shardLines = (seconds) => seconds.map(([shard, real, planned], i) => ({ file: `t/${i}.test.mjs`, seconds: real, result: 'passed', shard: String(shard), plannedSeconds: planned, cpuSeconds: null }))

  it('each shard\'s planned and real time, files over 1.5x their plan, plan stale over a 20% spread', () => {
    const { lines } = TIMES.reportOf(shardLines([[1, 600, 300], [1, 60, 60], [2, 400, 380], [2, 100, 100]]))
    expect(lines).toEqual([
      'times: shard 1: planned 6.0 min, real 11.0 min',
      'times: shard 2: planned 8.0 min, real 8.3 min',
      'times: over 1.5x the plan: t/0.test.mjs 10.0 min (plan 5.0 min)',
      "times: plan stale: the shards' spread is 2.7 min, over 20% of the longest shard (11.0 min)",
      'times: split this: t/0.test.mjs 10.0 min (limit 3.0 min: half the planned shard or fullCheck.splitMinutes, the lower)',
      'times: split this: t/2.test.mjs 6.7 min (limit 4.0 min: half the planned shard or fullCheck.splitMinutes, the lower)',
    ])
  })

  it('a spread of 20% is not stale; 1.5x is not over; the limit is 10 min, or fullCheck.splitMinutes, when that is lower', () => {
    const even = TIMES.reportOf(shardLines([[1, 500, 1200], [2, 400, 1200]]))
    expect(even.lines.some((l) => l.includes('plan stale'))).toBe(false)
    expect(even.lines.some((l) => l.includes('split this'))).toBe(false) // 500 s < 600 s (10 min) < half the shard
    const over = TIMES.reportOf(shardLines([[1, 601, 1300]]))
    expect(over.split).toEqual([{ file: 't/0.test.mjs', seconds: 601, limit: 600 }])
    expect(TIMES.reportOf(shardLines([[1, 601, 1300]]), { splitMinutes: 20 }).split).toEqual([])
    expect(TIMES.reportOf(shardLines([[1, 90, 60]])).lines.some((l) => l.includes('over 1.5x'))).toBe(false)
    expect(TIMES.reportOf(shardLines([[1, 91, 60]])).lines.some((l) => l.includes('over 1.5x'))).toBe(true)
    // the limit compares the time over the run's scale: a loaded run does not make every file "split this"
    expect(TIMES.reportOf(shardLines([[1, 900, 3000]]), { scale: 2 }).split).toEqual([])
  })

  it('never says "split this" for a file of 1 min or less, however small its shard\'s plan', () => {
    expect(TIMES.reportOf(shardLines([[1, 45, 60]])).split).toEqual([])
    expect(TIMES.reportOf(shardLines([[1, 60, 10]])).split).toEqual([])
    expect(TIMES.reportOf(shardLines([[1, 61, 60]])).split).toEqual([{ file: 't/0.test.mjs', seconds: 61, limit: 60 }])
  })

  it('saves the split files with the run; batch-check and check-gate pr warn while one is a file in the work tree', async () => {
    const repo = new Repo()
    repo.write('tests/long.test.mjs', 'x\n')
    repo.write('docs/epics/1-x/README.md', '# x\n')
    repo.git('add', '-A')
    repo.git('commit', '-q', '-m', 'one')
    const said = repo.save([line('tests/long.test.mjs', 700), line('tests/gone.test.mjs', 900)])
    expect(said.lines).toContain('times: split this: tests/long.test.mjs 11.7 min (limit 10.0 min: half the planned shard or fullCheck.splitMinutes, the lower)')
    const warned = TIMES.splitWarnings(repo.top, repo.system)
    expect(warned).toEqual([`warning: split this: tests/long.test.mjs ran over the split limit in the full run on ${'a'.repeat(12)} (file-times.mjs; fullCheck.splitMinutes)`])
    let err = ''
    const system = { ...gate.SYSTEM, cwd: () => repo.top, stateDir: () => repo.state, out: () => {}, err: (text) => (err += text), cpuModel: () => 'Test CPU', cpuCount: () => 8 }
    await gate.main(['pr', '--epic', '1-x'], system)
    expect(err).toContain(`check-gate: ${warned[0]}\n`)
    err = ''
    await gate.main(['batch', '--epic', '1-x'], system)
    expect(err).not.toContain('split this')
    rmSync(join(repo.top, 'tests', 'long.test.mjs'))
    expect(TIMES.splitWarnings(repo.top, repo.system)).toEqual([])
  })

  it('batch-check prints the warning before its parts run, and stays green', () => {
    const repo = new Repo()
    repo.system = { ...TIMES.SYSTEM, stateDir: () => repo.state } // this machine's own store, as the script reads it
    repo.write('tests/long.test.mjs', 'x\n')
    repo.write('docs/epics/1-x/README.md', '# x\n')
    repo.write('.saen/process.json', JSON.stringify({ commands: { unitAll: 'echo units ran' } }))
    repo.git('add', '-A')
    repo.git('commit', '-q', '-m', 'one')
    repo.git('checkout', '-q', '-b', 'feature/epic-1-x')
    repo.write('app.js', 'x\n')
    repo.git('add', '-A')
    repo.git('commit', '-q', '-m', 'the batch')
    repo.save([line('tests/long.test.mjs', 700)])
    const env = { PATH: process.env.PATH, HOME: repo.dir, TMPDIR: repo.dir, LC_ALL: 'C', SAEN_STATE_DIR: repo.state, SAEN_BROKER: 'off' }
    const r = spawnSync(process.execPath, [join(CORE, 'batch-check.mjs'), '--epic', '1-x'], { cwd: repo.top, env, encoding: 'utf8', timeout: 60_000 })
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain(`warning: split this: tests/long.test.mjs ran over the split limit in the full run on ${'a'.repeat(12)}`)
  })
})

describe('fullCheck.splitMinutes and the plan line', () => {
  const settings = (fullCheck) => {
    const repo = new Repo()
    repo.write('.saen/process.json', JSON.stringify({ fullCheck }))
    return optIn.readWorkTreeSettings(repo.top)
  }
  it('is a whole number from 1 to 720, absent when not set; another value is settings in error', () => {
    expect(settings({ splitMinutes: 5 }).settings.fullCheck.splitMinutes).toBe(5)
    expect('splitMinutes' in settings({}).settings.fullCheck).toBe(false)
    for (const bad of [0, 721, 2.5, '5']) {
      const read = settings({ splitMinutes: bad })
      expect(read.ok, String(bad)).toBe(false)
      expect(read.errors.join('\n')).toContain('fullCheck.splitMinutes: must be a whole number from 1 to 720')
    }
  })

  it('the settings page names it and the times rule', () => {
    const page = readFileSync(join(CORE, '..', 'docs', 'workflow', 'settings.md'), 'utf8')
    expect(page).toContain('| `fullCheck.splitMinutes` | optional: 1 to 720; 10 when missing: a file over it or half its planned shard is `split this` (`file-times.mjs`)')
  })
})

// ── one real full run ────────────────────────────────────────────────────────
const DRIVER = (script) => `
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const { main, SYSTEM } = await import(${JSON.stringify(script)})
const { cpus, load } = JSON.parse(process.env.KIT_COMPUTER)
const system = { ...SYSTEM, cpus: () => cpus, loadavg: () => [load, load, load], busyCores: () => null,
  memory: () => ({ total: 64 * 1024 ** 3, available: 64 * 1024 ** 3 }),
  startRunner: (args, cwd) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '_runner', ...args], { cwd, detached: true, stdio: 'ignore' })
    child.unref()
    return child.pid
  } }
const code = await main(process.argv.slice(2), system)
if (process.argv[2] === '_runner') process.exit(code)
process.exitCode = code
`

describe('a full run through full-check.mjs', () => {
  it('gives the command SAEN_TIMES_FILE; a loaded run saves its times, a cut file nothing, and wait prints the report', () => {
    const repo = new Repo()
    const check = join(repo.dir, 'check.sh')
    writeFileSync(check, [
      '[ "$SAEN_LOADED" = 1 ] || exit 7',
      `printf '%s\\n' '${line('tests/a.test.mjs', 200, { plannedSeconds: 100 })}' '${line('tests/c.test.mjs', 5, { shard: 2 })}' >> "$SAEN_TIMES_FILE"`,
      'echo tests/c.test.mjs >> "$SAEN_CUT_FILE"',
    ].join('\n'))
    writeFileSync(join(repo.dir, 'driver.mjs'), DRIVER(join(CORE, 'full-check.mjs')))
    repo.write('.saen/process.json', JSON.stringify({ optIn: { agentLimits: true }, fullCheck: { memoryMaxGb: 1 }, workers: { maxLoad: 1 }, commands: { verifyPr: `/bin/bash '${check}'` } }))
    repo.git('add', '-A')
    repo.git('commit', '-q', '-m', 'settings')
    repo.git('checkout', '-q', '-b', 'work')
    const env = { PATH: process.env.PATH, HOME: join(repo.dir, 'home'), TMPDIR: tmpdir(), SAEN_STATE_DIR: repo.state, KIT_COMPUTER: JSON.stringify({ cpus: 32, load: 64 }) }
    mkdirSync(env.HOME)
    const run = (...args) => spawnSync(process.execPath, [join(repo.dir, 'driver.mjs'), ...args], { cwd: repo.top, encoding: 'utf8', env, timeout: 90_000 })
    const started = run('start')
    expect(started.status, started.stderr).toBe(0)
    const waited = run('wait')
    expect(waited.stdout).toMatch(/^cut\b/m) // exit 0 with a cut line
    const scale = Number(/^times: saved 1 files \(scale ([\d.]+), loaded: noted; 1 cut, nothing saved for them\)$/m.exec(waited.stdout)?.[1])
    expect(scale, waited.stdout).toBeGreaterThan(1.2)
    expect(waited.stdout).toContain('times: shard 1: planned 1.7 min, real 3.3 min')
    expect(waited.stdout).toContain('times: over 1.5x the plan: tests/a.test.mjs 3.3 min (plan 1.7 min)')
    const own = { ...repo.system, cpuModel: TIMES.SYSTEM.cpuModel, cpuCount: TIMES.SYSTEM.cpuCount }
    const { times } = TIMES.timesOf(repo.top, undefined, own)
    expect([...times.keys()]).toEqual(['tests/a.test.mjs'])
    expect(times.get('tests/a.test.mjs')).toEqual({ seconds: 200 / scale, how: '1 run' }) // its seconds over the run's scale
    expect(existsSync(join(repo.state, 'file-times'))).toBe(true)
  }, 120_000)
})
