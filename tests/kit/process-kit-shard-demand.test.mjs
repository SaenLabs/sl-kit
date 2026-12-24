/**
 * process-kit-shard-demand.test.mjs — story 118.10: the full run says when its shards are starved for CPU.
 *
 * Fake cgroup files (cpu.pressure and cpu.stat) behind a test system: the watch reads them every 5 s while the run
 * lives and follows the grant; the end report gives the starved share, the throttled periods, "oversubscribed" over
 * 20%, the containers that are not counted, and a suggested shard count: the P7 numbers (8 shards of 1 CPU on a grant of
 * 4 CPUs suggest 4; on 8, suggest 8). Caps off, macOS and no lease: "not measured". The suggestion is stored per repo,
 * machine and commands.verifyPr, and the next run gets SAEN_SHARDS_SUGGESTED and the plan line names it. Each test has
 * its own repo and state folder; nothing reads the real cgroup tree.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const DEMAND = await import(join(CORE, 'shard-demand.mjs'))
const caps = await import(join(CORE, 'broker-caps.mjs'))
const plan = await import(join(CORE, 'full-check-plan.mjs'))
const results = await import(join(CORE, 'full-check-results.mjs'))
const TIMES = await import(join(CORE, 'file-times.mjs'))
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const ID = '0f0e0d0c-0b0a-4908-8706-050403020100'
const SCOPE = `user.slice/user-1000.slice/user@1000.service/app.slice/saen-${ID}.scope`
const DIR = `/sys/fs/cgroup/${SCOPE}`
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']

/** A run on a fake cgroup: its counters move as `step` says each 5 s. */
class Run {
  constructor({ platform = 'linux', capsOn = true, lease = { id: ID, cpu: { grant: 4 } }, entry = { id: ID, scope: SCOPE, pid: 4242 } } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-shard-demand-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.run = join(this.dir, 'run')
    mkdirSync(this.top)
    mkdirSync(this.run)
    this.git('init', '-q', '-b', 'main')
    writeFileSync(join(this.top, 'x'), 'x\n')
    mkdirSync(join(this.top, '.saen'))
    writeFileSync(join(this.top, '.saen', 'process.json'), JSON.stringify({ commands: { verifyPr: 'npm run verify' } }))
    this.git('add', '-A')
    this.git('commit', '-q', '-m', 'one')
    this.commit = this.git('rev-parse', 'HEAD')
    Object.assign(this, { now: Date.parse('2026-12-21T12:00:00Z'), someUs: 1_000_000, throttled: 10, periods: 100, usageUs: 5_000_000, throttledUs: 0, grant: lease?.cpu?.grant ?? 4, ticks: [], lease })
    const files = () => ({
      [`${DIR}/cpu.pressure`]: `some avg10=0.00 avg60=0.00 avg300=0.00 total=${this.someUs}\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`,
      [`${DIR}/cpu.stat`]: `usage_usec ${this.usageUs}\nuser_usec 0\nsystem_usec 0\nnr_periods ${this.periods}\nnr_throttled ${this.throttled}\nthrottled_usec ${this.throttledUs}\n`,
    })
    this.system = { ...TIMES.SYSTEM, platform, stateDir: () => join(this.dir, 'state'), cpuModel: () => 'Test CPU', cpuCount: () => 8,
      wall: () => this.now, readFile: (path) => { const text = files()[path]; if (text === undefined) throw new Error(`ENOENT ${path}`); return Buffer.from(text) },
      leaseView: () => ({ leases: entry === null ? [] : [entry], caps: capsOn ? { on: true } : { on: false, reason: 'broker.caps is off' } }),
      leaseGrant: () => ({ cpu: this.grant }), every: (ms, fn) => (this.ticks.push([ms, fn]), () => (this.stopped = true)) }
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.top, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  start() {
    return DEMAND.watch(this.lease, this.run, this.top, this.commit, this.system)
  }
  /** 5 s of a run with `cpus` used and the pressure "some" time going up by `starved` of each second (and throttled_usec
   * by `held` CPU-seconds a second: the throttled time of each CPU, summed). */
  step(seconds, { cpus, starved, throttledShare = starved, held = 0 }) {
    for (let done = 0; done < seconds; done += 5) {
      this.now += 5000
      this.usageUs += cpus * 5 * 1e6
      this.someUs += starved * 5 * 1e6
      this.throttledUs += held * 5 * 1e6
      this.periods += 50
      this.throttled += Math.round(50 * throttledShare)
      for (const [, fn] of this.ticks) fn()
    }
  }
  /** The runner's times file: `shards` shards of `seconds` real, each with `cpu` CPU-seconds (undefined: none given). */
  times(shards, seconds, cpu) {
    const lines = Array.from({ length: shards }, (_, i) => JSON.stringify({ file: `t/${i}.test.mjs`, seconds, result: 'passed', shard: i + 1, plannedSeconds: seconds, ...(cpu === undefined ? {} : { cpuSeconds: cpu }) }))
    writeFileSync(join(this.run, 'times.jsonl'), `${lines.join('\n')}\n`)
  }
  end() {
    return DEMAND.afterRun({ top: this.top, commit: this.commit, runId: 'w000000000000-20261221T000000000-00000000', dir: this.run }, this.system)
  }
}

describe('the read helper (broker-caps.mjs cgroupOf)', () => {
  it('is the lease\'s scope folder, else its process\'s own cgroup; a path with .. or no cgroup line is null', () => {
    expect(caps.cgroupOf({ scope: SCOPE })).toBe(DIR)
    const system = { readFile: (path) => Buffer.from(path === '/proc/77/cgroup' ? '0::/user.slice/tmux-spawn-1.scope\n' : '') }
    expect(caps.cgroupOf({ pid: 77 }, system)).toBe('/sys/fs/cgroup/user.slice/tmux-spawn-1.scope')
    expect(caps.cgroupOf({ pid: 78 }, system)).toBe(null)
    expect(caps.cgroupOf({ scope: 'a/../b' })).toBe(null)
    expect(caps.cgroupOf({ pid: 1 }, system)).toBe(null)
  })
})

describe('the watch and the end report', () => {
  it('P7: 8 busy shards of 1 CPU on a 4-CPU grant: starved, oversubscribed, suggests 4', () => {
    const run = new Run()
    expect(run.start()).toEqual({})
    expect(run.ticks.map(([ms]) => ms)).toEqual([DEMAND.EVERY_MS])
    run.step(100, { cpus: 4, starved: 0.5 }) // the quota lets the 8 run half of each period
    run.times(8, 100, 50)
    const { cpu } = run.end()
    expect(run.stopped).toBe(true)
    expect(cpu).toEqual([
      `cpu: starved 50% of 1.7 min (pressure "some" of saen-${ID}.scope, one figure for all shards), throttled 500 of 1000 periods; grant 4 CPUs`,
      'cpu: oversubscribed: the shards waited for CPU over 20% of the run',
      'cpu: containers labelled saen.lease are not counted',
      'shards: suggested 4 (grant 4 CPUs / 1 CPUs a shard); the next full run gets SAEN_SHARDS_SUGGESTED',
    ])
  })

  it('P7 under a CPU quota: "some" counts only part of the throttled time, so the larger cpu.stat share is used: 4', () => {
    // the readings of the live row on a 4-CPU quota (8 busy loops over 8 s, measured through the broker on 2026-12-23):
    // usage_usec +32.10 s, throttled_usec +32.00 s, nr_throttled 80 of 81 periods, "some" +2.40 s (30% of the wall
    // time); another live run read 38%. With "some" alone the shards look 30% starved and 5 are suggested.
    for (const starved of [0.3, 0.38]) {
      const run = new Run()
      run.start()
      run.step(100, { cpus: 4, starved, throttledShare: 0.99, held: 4 })
      run.times(8, 100, 50)
      const { cpu } = run.end()
      expect(cpu[0], String(starved)).toBe(`cpu: starved 50% of 1.7 min (throttled time of saen-${ID}.scope, beside pressure "some" ${starved * 100}%, one figure for all shards), throttled 1000 of 1000 periods; grant 4 CPUs`)
      expect(cpu.at(-1), String(starved)).toBe('shards: suggested 4 (grant 4 CPUs / 1 CPUs a shard); the next full run gets SAEN_SHARDS_SUGGESTED')
    }
    // the throttled share is the throttled time over the CPU time wanted; when "some" is the larger it stays the figure
    const measure = (some, usage, held) => DEMAND.measureOf({ readings: [{ at: 0, cgroup: 'x', someUs: 0, usageUs: 0, throttledUs: 0 }, { at: 10_000, cgroup: 'x', someUs: some, usageUs: usage, throttledUs: held }], grantS: 0 })
    expect(measure(3e6, 40e6, 40e6)).toMatchObject({ share: 0.5, pressure: 0.3, held: 0.5 })
    expect(measure(6e6, 40e6, 10e6)).toMatchObject({ share: 0.6, pressure: 0.6, held: 0.2 })
    expect(measure(1e6, 0, 0)).toMatchObject({ share: 0.1, held: 0 })
    // a cpu.stat with no throttled_usec (no quota on the cgroup): "some" alone, as before
    expect(measure(2e6, Number.NaN, Number.NaN)).toMatchObject({ share: 0.2, held: 0 })
  })

  it('P7: the same run on an 8-CPU grant is not starved and suggests 8', () => {
    const run = new Run({ lease: { id: ID, cpu: { grant: 8 } } })
    run.start()
    run.step(100, { cpus: 8, starved: 0 })
    run.times(8, 100, 100)
    expect(run.end().cpu).toEqual([
      `cpu: starved 0% of 1.7 min (pressure "some" of saen-${ID}.scope, one figure for all shards), throttled 0 of 1000 periods; grant 8 CPUs`,
      'cpu: containers labelled saen.lease are not counted',
      'shards: suggested 8 (grant 8 CPUs / 1 CPUs a shard); the next full run gets SAEN_SHARDS_SUGGESTED',
    ])
  })

  it('without per-file cpuSeconds, a shard\'s CPU time is the run\'s over the shard count: still 4', () => {
    const run = new Run()
    run.start()
    run.step(100, { cpus: 4, starved: 0.5 })
    run.times(8, 100)
    expect(run.end().cpu.at(-1)).toBe('shards: suggested 4 (grant 4 CPUs / 1 CPUs a shard); the next full run gets SAEN_SHARDS_SUGGESTED')
  })

  it('a share of 20% is not oversubscribed; over it is', () => {
    for (const [starved, over] of [[0.2, false], [0.25, true]]) {
      const run = new Run()
      run.start()
      run.step(100, { cpus: 4, starved })
      run.times(4, 100, 80)
      expect(run.end().cpu.some((line) => line.startsWith('cpu: oversubscribed')), String(starved)).toBe(over)
    }
  })

  it('follows the grant as it changes (give-back, take-back): its mean over the run counts', () => {
    const run = new Run()
    run.start()
    run.step(50, { cpus: 4, starved: 0 })
    run.grant = 8
    run.step(50, { cpus: 8, starved: 0 })
    run.times(6, 100, 100)
    const lines = run.end().cpu
    // each 5 s counts the grant read at its start: 11 x 5 s at 4 CPUs, then 9 x 5 s at 8, over 100 s
    expect(lines[0]).toMatch(/; grant 5\.8 CPUs$/)
    expect(lines.at(-1)).toMatch(/^shards: suggested 5 \(grant 5\.8 CPUs \/ 1 CPUs a shard\)/)
  })

  it('a grant that cannot be read keeps the last one read, else the lease\'s own', () => {
    const unread = () => { throw new Error('the lease file is gone') }
    const never = new Run()
    never.system.leaseGrant = unread
    never.start()
    never.step(100, { cpus: 4, starved: 0.5 })
    never.times(8, 100, 50)
    expect(never.end().cpu.at(-1)).toMatch(/^shards: suggested 4 \(grant 4 CPUs /)
    const lost = new Run()
    lost.grant = 8
    lost.start()
    lost.step(50, { cpus: 8, starved: 0 })
    lost.system.leaseGrant = unread
    lost.step(50, { cpus: 8, starved: 0 })
    lost.times(8, 100, 100)
    expect(lost.end().cpu.at(-1)).toMatch(/^shards: suggested 8 \(grant 8 CPUs /)
  })

  it('caps off, macOS, no lease, an unread lease or cgroup: not measured, nothing guessed, no suggestion stored', () => {
    const cases = [
      [{ capsOn: false }, 'cpu: starvation not measured (live caps are off (broker.caps is off))'],
      [{ platform: 'darwin' }, 'cpu: starvation not measured (not Linux)'],
      [{ lease: null }, 'cpu: starvation not measured (no lease (SAEN_BROKER=off, or the broker refused))'],
      [{ lease: { id: ID, within: true, cpu: { grant: 4 } }, entry: null }, `cpu: starvation not measured (the lease ${ID} cannot be read)`],
      [{ entry: { id: ID, scope: 'other.slice/none.scope' } }, "cpu: starvation not measured (the run's cgroup cannot be read)"],
    ]
    for (const [given, line] of cases) {
      const run = new Run(given)
      run.start()
      run.step(30, { cpus: 4, starved: 0.5 })
      run.times(8, 30, 15)
      expect(run.end().cpu).toEqual([line])
      expect(DEMAND.suggestedFor(run.top, run.commit, run.system)).toBe(null)
    }
    const short = new Run()
    short.start()
    short.times(8, 1, 1)
    expect(short.end().cpu).toEqual(['cpu: starvation not measured (fewer than two readings a second apart)'])
  })

  it('a run starved nearly all the time gives no suggestion and says why; one with no times file gets no report', () => {
    const run = new Run()
    run.start()
    run.step(100, { cpus: 4, starved: 0.99 })
    run.times(8, 100, 50)
    expect(run.end().cpu.at(-1)).toBe('shards: no suggestion (the shards were starved over 95% of the run: their demand is not measured)')
    const none = new Run()
    none.start()
    none.step(100, { cpus: 4, starved: 0.5 })
    expect(none.end()).toEqual({})
  })

  it('a run with no watch adds nothing', () => {
    expect(DEMAND.afterRun({ top: '/x', commit: 'a', runId: 'r', dir: '/no/such/run' }, {})).toEqual({})
  })
})

describe('the suggestion', () => {
  it('is 1 to MAX_SHARDS of full-check-plan.mjs', () => {
    expect(DEMAND.MAX_SHARDS).toBe(plan.MAX_SHARDS)
    const measure = { cgroup: 'x', wallS: 100, share: 0, throttled: 0, periods: 0, cpuS: 0 }
    const lines = (n, cpu) => Array.from({ length: n }, (_, i) => ({ file: `t/${i}`, seconds: 100, result: 'passed', shard: String(i), plannedSeconds: null, cpuSeconds: cpu }))
    expect(DEMAND.demandOf({ ...measure, grant: 64 }, lines(8, 100)).suggested).toBe(16)
    expect(DEMAND.demandOf({ ...measure, grant: 1 }, lines(8, 400)).suggested).toBe(1)
  })

  it('a fit within 2% counts: a demand read up to 1.6% over 1 CPU a shard on a 4-CPU grant still suggests 4 (a live run gave 3)', () => {
    const measure = { cgroup: 'x', wallS: 100, share: 0.5, throttled: 0, periods: 0, cpuS: 0, grant: 4 }
    const lines = (cpu) => Array.from({ length: 8 }, (_, i) => ({ file: `t/${i}`, seconds: 100, result: 'passed', shard: String(i), plannedSeconds: null, cpuSeconds: cpu }))
    for (const [cpu, suggested] of [[50, 4], [50.5, 4], [50.8, 4], [47.5, 4], [40, 5], [55, 3]]) {
      expect(DEMAND.demandOf(measure, lines(cpu)).suggested, String(cpu)).toBe(suggested)
    }
    // on an 8-CPU grant, 8 unstarved shards of 0.97 to 1.02 CPUs a shard: 8
    for (const cpu of [97, 100, 102]) expect(DEMAND.demandOf({ ...measure, share: 0, grant: 8 }, lines(cpu)).suggested, String(cpu)).toBe(8)
  })

  it('is stored per repo, machine and commands.verifyPr; the next run gets SAEN_SHARDS_SUGGESTED and the plan line names it', () => {
    const run = new Run()
    run.start()
    run.step(100, { cpus: 4, starved: 0.5 })
    run.times(8, 100, 50)
    run.end()
    expect(DEMAND.suggestedFor(run.top, run.commit, run.system)).toEqual({ suggested: 4, commit: run.commit })
    const next = { ...run.system, cpuCount: () => 8 }
    mkdirSync(join(run.dir, 'run2'))
    const env = results.envOf({ on: true, perShard: 1 }, join(run.dir, 'run2'), { id: ID, cpu: { grant: 8 } }, run.top, run.commit, next)
    expect(env).toMatchObject({ SAEN_SHARDS: '8', SAEN_SHARDS_SUGGESTED: '4' })
    expect(DEMAND.planNote(run.top, run.commit, next)).toBe(`, suggested 4 (shard-demand.mjs, measured on ${run.commit.slice(0, 12)})`)
    DEMAND.afterRun({ top: run.top, commit: run.commit, runId: 'r', dir: join(run.dir, 'run2') }, next) // ends that watch
    // another machine, or another commands.verifyPr: none
    expect(DEMAND.suggestedFor(run.top, run.commit, { ...run.system, cpuCount: () => 16 })).toBe(null)
    writeFileSync(join(run.top, '.saen', 'process.json'), JSON.stringify({ commands: { verifyPr: 'npm run other' } }))
    run.git('commit', '-q', '-am', 'two')
    expect(DEMAND.suggestedFor(run.top, run.git('rev-parse', 'HEAD'), run.system)).toBe(null)
    expect(DEMAND.planNote(run.top, run.git('rev-parse', 'HEAD'), run.system)).toBe('')
  })

  it('the plan line puts the suggestion beside SAEN_SHARDS', async () => {
    const run = new Run()
    const system = { ...(await import(join(CORE, 'full-check.mjs'))).SYSTEM, ...run.system } // its git reader
    const line = async () => (await plan.check({ top: run.top, head: run.commit, settings: {}, plan: { on: false, shards: 8 }, command: 'npm run verify', runs: [] }, system)).line
    expect(await line()).toContain('; SAEN_SHARDS 8; planned time: ') // nothing measured yet
    run.start()
    run.step(100, { cpus: 4, starved: 0.5 })
    run.times(8, 100, 50)
    run.end()
    expect(await line()).toContain(`; SAEN_SHARDS 8, suggested 4 (shard-demand.mjs, measured on ${run.commit.slice(0, 12)}); planned time: `)
  })
})
