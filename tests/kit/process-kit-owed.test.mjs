/**
 * process-kit-owed.test.mjs — story 112.3: owed.mjs on its own. The OWED record (contract C2: its shape, its chain, a
 * bad check name), what the screens part runs (screensPlan), its shards, the plan line, the Node check, and the new
 * setting keys of Epic 112 (ruling R9, opt-in.mjs).
 *
 * Each test that writes makes a git repo and a state folder of its own in a temporary folder.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const OWED = join(CORE, 'owed.mjs')
const { OWED_ALL, SYSTEM, appendOwed, batchPlan, fullPlan, isOwed, nodeCheck, nodeFits, nodeHint, readOwed, screensPlan,
  shardsOf } = await import(OWED)
const { readWorkTreeSettings } = await import(join(CORE, 'opt-in.mjs'))
const EPIC = '12-x'
const scratch = []
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})
const C1 = 'a'.repeat(40)
/** 119.15: the tools line nodeCheck's notes start with, in a folder that asks for no Python. */
const tools = (version) => `tools: node ${version} (${process.execPath}), python: not asked`

function lab() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-owed-')))
  scratch.push(dir)
  const repo = join(dir, 'repo')
  const state = join(dir, 'state')
  mkdirSync(repo)
  mkdirSync(state, { mode: 0o700 })
  const r = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
  expect(r.status).toBe(0)
  return { dir, repo, state, system: { ...SYSTEM, stateDir: () => state, cwd: () => repo } }
}
const storeOf = (one) => {
  const folder = join(one.state, 'check-records')
  return join(folder, readdirSync(folder).find((name) => name.endsWith(`.owed-${EPIC}.jsonl`)))
}

describe('DW-1: the owed line (contract C2)', () => {
  it('is { v, time, epic, commit, checks, reason } with prev, checks sorted and once each, and reads back', () => {
    const one = lab()
    appendOwed({ epic: EPIC, commit: C1, checks: ['b c', 'a', 'b c'], reason: 'commands.checksForChange says SHARED' },
      one.system)
    appendOwed({ epic: EPIC, commit: C1, checks: [OWED_ALL], reason: 'there is no map yet' }, one.system)
    const lines = readOwed({ epic: EPIC }, one.system)
    expect(lines).toHaveLength(2)
    expect(Object.keys(lines[0])).toEqual(['v', 'time', 'epic', 'commit', 'checks', 'reason'])
    expect(lines[0]).toMatchObject({ v: 1, epic: EPIC, commit: C1, checks: ['a', 'b c'] })
    expect(lines[1].checks).toEqual(['FULL'])
    const stored = readFileSync(storeOf(one), 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line))
    expect(stored.every((line) => /^[0-9a-f]{64}$/.test(line.prev))).toBe(true)
    expect(readOwed({ epic: '13-y' }, one.system)).toEqual([])
  })
  it('break-it: a name with white space at an end, a leading dash or a control character is refused, named', () => {
    const one = lab()
    for (const [bad, why] of [[' a', 'white space'], ['a ', 'white space'], ['-x', 'starts with a dash'],
      ['--list', 'starts with a dash'], ['a\u001bb', 'control character'], ['', '1 to 200']]) {
      expect(() => appendOwed({ epic: EPIC, commit: C1, checks: [bad], reason: 'r' }, one.system), JSON.stringify(bad))
        .toThrow(new RegExp(`the owed check ".*" .*${why}`))
    }
    expect(readOwed({ epic: EPIC }, one.system)).toEqual([])
    expect(isOwed({ v: 1, time: '2026-12-15T00:00:00.000Z', epic: EPIC, commit: C1, checks: ['a b'], reason: 'r' })).toBe(true)
    expect(isOwed({ v: 1, time: '2026-12-15T00:00:00.000Z', epic: EPIC, commit: C1, checks: [], reason: 'r' })).toBe(false)
  })
  it('break-it: a line edited by hand before the newest breaks the chain, so the record cannot be read', () => {
    const one = lab()
    appendOwed({ epic: EPIC, commit: C1, checks: ['a'], reason: 'r' }, one.system)
    appendOwed({ epic: EPIC, commit: C1, checks: ['c'], reason: 'r' }, one.system)
    const path = storeOf(one)
    writeFileSync(path, readFileSync(path, 'utf8').replace('"a"', '"b"'))
    expect(() => readOwed({ epic: EPIC }, one.system)).toThrow('chain is broken')
  })
  it('break-it: two writers at once leave whole lines, one each', async () => {
    const one = lab()
    const code = `const m = await import(${JSON.stringify(OWED)}); m.appendOwed({ epic: '${EPIC}', commit: '${C1}', ` +
      `checks: ['FULL'], reason: process.argv[1] }, { ...m.SYSTEM, stateDir: () => ${JSON.stringify(one.state)}, ` +
      `cwd: () => ${JSON.stringify(one.repo)} })`
    const runs = [1, 2].map((n) => new Promise((done) => spawn(process.execPath, ['--input-type=module', '-e', code, `w${n}`],
      { stdio: 'ignore' }).on('close', done)))
    expect(await Promise.all(runs)).toEqual([0, 0])
    expect(readOwed({ epic: EPIC }, one.system).map((line) => line.reason).sort()).toEqual(['w1', 'w2'])
  })
})

describe('DW-1, DW-2: what the screens part runs', () => {
  it('names only: nothing owed', () => {
    expect(screensPlan({ rest: null, names: ['a'], keyChecks: 'k' })).toEqual({ scope: 'names', names: ['a'], key: false,
      said: ['1 checks'], owed: null })
  })
  it('the rest unknown with commands.keyChecks: the named ones and the key checks, the rest owed', () => {
    const plan = screensPlan({ rest: 'commands.checksForChange says FULL', names: ['a'], keyChecks: 'k' })
    expect(plan).toMatchObject({ scope: 'shared', names: ['a'], key: true,
      owed: { checks: [OWED_ALL], reason: 'commands.checksForChange says FULL' } })
    expect(plan.said).toHaveLength(1)
  })
  it('without commands.keyChecks: the named ones only, the rest owed, one line on how to set it', () => {
    const plan = screensPlan({ rest: 'SHARED', names: ['a'], keyChecks: null })
    expect(plan).toMatchObject({ scope: 'names', key: false, owed: { checks: [OWED_ALL] } })
    expect(plan.said[1]).toMatch(/^set commands\.keyChecks in \.saen\/process\.json /)
    expect(screensPlan({ rest: 'no map', names: [], keyChecks: null })).toMatchObject({ scope: 'shared', key: false })
  })
})

describe('DW-3, DW-4: shards and the plan line', () => {
  const settings = (batchWorkers = 6, cpuPerShard = 2) => ({ checks: { batchWorkers }, fullCheck: { cpuPerShard } })
  it('6 shards when the share holds them, fewer with a line when it does not', () => {
    expect(shardsOf(settings(), 15)).toEqual({ shards: 6, fewer: null })
    expect(shardsOf(settings(), 12)).toEqual({ shards: 6, fewer: null })
    expect(shardsOf(settings(), 7)).toEqual({ shards: 3, fewer: 'fewer than batchWorkers 6: 7 CPUs at 2 a shard' })
    expect(shardsOf(settings(), 1).shards).toBe(1)
    expect(shardsOf(settings(4), 32)).toEqual({ shards: 4, fewer: null })
  })
  it('the batch plan: the slowest part\'s mean of its last 3 runs, or no earlier run', () => {
    const shards = { shards: 6, fewer: null }
    const line = (part, ranS, signal = null) => ({ part, ranS, signal })
    expect(batchPlan({ parts: ['units', 'screens'], share: 15, shards, lines: [line('units', 60)] }))
      .toBe('plan: no earlier run; units 15 CPUs; screens 15 CPUs and 6 shards')
    const lines = [line('units', 600), line('units', 60), line('units', 120), line('units', 180), line('screens', 300),
      line('screens', 999, 'SIGINT')]
    expect(batchPlan({ parts: ['units', 'screens'], share: 7, shards: shardsOf(settings(), 7), lines }))
      .toBe('plan: about 5.0 min (the mean of the last run); units 7 CPUs; screens 7 CPUs and 3 shards ' +
        '(fewer than batchWorkers 6: 7 CPUs at 2 a shard)')
    expect(batchPlan({ parts: ['units'], share: 7, shards, lines })).toBe('plan: about 2.0 min (the mean of the last 3 runs); units 7 CPUs')
  })
  it('the full plan: its CPUs and shards, or none without commands.unitAll', () => {
    const runs = [{ ranS: 600, signal: null }, { ranS: 1200, signal: null }]
    expect(fullPlan({ plan: { on: true, perShard: 2, cpu: { min: 12, max: 16 } }, runs }))
      .toBe('plan: about 15.0 min (the mean of the last 2 runs); the full run: 12 to 16 CPUs, 6 shards or more (2 CPUs a shard)')
    expect(fullPlan({ plan: { on: true, perShard: 2, cpu: { min: 12, max: undefined } }, runs: [] }))
      .toBe('plan: no earlier run; the full run: 12 or more CPUs, 6 shards or more (2 CPUs a shard)')
    expect(fullPlan({ plan: { on: false }, runs: [] }))
      .toBe('plan: no earlier run; the full run: the CPUs the broker grants, no SAEN_SHARDS (commands.unitAll is not set)')
  })
})

describe('DW-5: the Node version', () => {
  it.each([
    ['20.11.1', '>=18', true], ['16.0.0', '>=18', false], ['20.1.0', '^20.1', true], ['21.0.0', '^20.1', false],
    ['20.11.1', '~20.11.0', true], ['20.12.0', '~20.11.0', false], ['20.11.1', '20.x', true], ['22.0.0', '20 || 22', true],
    ['25.1.0', '>=18 <21', false], ['19.0.0', '>= 18 < 21', true], ['18.17.0', '18.0.0 - 20', true], ['21.0.0', '18 - 20', false],
    ['20.0.0', '*', true], ['20.0.0', '>20', false], ['21.0.0', '>20', true], ['20.0.0', '<=20.0.0', true],
    ['20.0.0', 'lts/*', null], ['20.0.0', 'node', null], ['20.0.0', '>=18 && <21', null],
  ])('Node %s and %s: %s', (found, range, fits) => {
    expect(nodeFits(found, range)).toBe(fits)
  })
  const folder = (files) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-owed-node-')))
    scratch.push(dir)
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
    return dir
  }
  it('.nvmrc or engines.node outside: one line naming the Node found and the range', () => {
    expect(nodeCheck(folder({ '.nvmrc': 'v20.11.1\n' }), '25.1.0')).toEqual({ refuse: 'this is Node 25.1.0, and .nvmrc ' +
      'asks for v20.11.1: switch to a Node in that range (nvm use), then run again. Nothing ran' })
    expect(nodeCheck(folder({ 'package.json': JSON.stringify({ engines: { node: '>=18 <21' } }) }), '25.1.0').refuse)
      .toContain('this is Node 25.1.0, and package.json engines.node asks for >=18 <21')
    expect(nodeCheck(folder({ '.nvmrc': '20\n' }), '20.18.0')).toEqual({ notes: [tools('20.18.0')] }) // 119.15: the tools line first
    expect(nodeCheck(folder({}), '25.1.0')).toEqual({ notes: [tools('25.1.0')] })
  })
  it('break-it: an alias it cannot judge gives one line, and the run goes on', () => {
    expect(nodeCheck(folder({ '.nvmrc': 'lts/*\n' }), '25.1.0'))
      .toEqual({ notes: [tools('25.1.0'), '.nvmrc holds lts/*, which cannot be judged here; the run goes on with Node 25.1.0'] })
  })
  it('the hint: exit 1 or 127 in under 10 s only', () => {
    expect([nodeHint(1, 500), nodeHint(127, 9_999), nodeHint(1, 10_000), nodeHint(2, 500), nodeHint(0, 1)])
      .toEqual(['check `node --version`', 'check `node --version`', null, null, null])
  })
})

describe('119.15 DW-6: nodeCheck calls toolCheck, and setupState only with checks.worktreeReady true', () => {
  const SETUP_LINE = 'this worktree was never set up (or its package files changed since): node .saen/worktree-setup.mjs run, then run again. Nothing ran'
  const SETUP = join(CORE, 'worktree-setup.mjs')
  const BATCH = join(CORE, 'batch-check.mjs')
  const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  /** A repo on main with `settings` (commands.worktreeSetup true, unitAll writing ../units-ran from a top folder) and a
   * linked worktree on the epic's integration branch with one commit; `env` runs the kit there with SAEN_BROKER=off. */
  function repoLab(settings) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-owed-setup-')))
    scratch.push(dir)
    const [repo, wt, state] = [join(dir, 'repo'), join(dir, 'wt'), join(dir, 'state')]
    mkdirSync(join(repo, '.saen'), { recursive: true })
    mkdirSync(join(repo, 'docs', 'epics', EPIC), { recursive: true })
    mkdirSync(state, { mode: 0o700 })
    const git = (cwd, ...args) => { const r = spawnSync('git', [...IDENTITY, ...args], { cwd, encoding: 'utf8' }); expect(r.status, r.stderr).toBe(0); return r.stdout.trim() }
    writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ ...settings, commands: { worktreeSetup: 'true', unitAll: 'echo units > ../units-ran' } }))
    writeFileSync(join(repo, 'docs', 'epics', EPIC, 'README.md'), '# epic\n')
    writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3}\n')
    git(repo, 'init', '-q', '-b', 'main')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'base')
    git(repo, 'worktree', 'add', '-q', '-b', `feature/epic-${EPIC}`, wt, 'main')
    writeFileSync(join(wt, 'app.js'), 'x\n')
    git(wt, 'add', '-A')
    git(wt, 'commit', '-q', '-m', 'the batch')
    const env = { PATH: process.env.PATH, HOME: join(dir, 'home'), TMPDIR: tmpdir(), LC_ALL: 'C', SAEN_STATE_DIR: state, SAEN_BROKER: 'off' }
    const node = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: wt, encoding: 'utf8', env, timeout: 60_000 })
    return { dir, repo, wt, git, node, ran: join(dir, 'units-ran') }
  }
  it('with the key on: a worktree never set up is refused; once set up, the notes start with the tools line', () => {
    const l = repoLab({ checks: { worktreeReady: true } })
    expect(nodeCheck(l.wt, '22.0.0')).toEqual({ refuse: SETUP_LINE })
    expect(nodeCheck(l.repo, '22.0.0')).toEqual({ notes: [tools('22.0.0')] }) // B-5: the main worktree is off
    expect(l.node(SETUP, ['run']).status).toBe(0)
    expect(nodeCheck(l.wt, '22.0.0')).toEqual({ notes: [tools('22.0.0')] })
  })
  it('a tools refusal is nodeCheck\'s refusal, and it comes before the setup one', () => {
    const l = repoLab({ checks: { worktreeReady: true }, tools: { python: '/nonexistent/python3' } })
    writeFileSync(join(l.wt, '.python-version'), '3.12\n')
    expect(nodeCheck(l.wt, '22.0.0').refuse).toContain('/nonexistent/python3 did not answer --version, and .python-version asks for 3.12')
  })
  it('a Node refusal still comes first', () => {
    const l = repoLab({ checks: { worktreeReady: true } })
    writeFileSync(join(l.wt, '.nvmrc'), '18\n')
    expect(nodeCheck(l.wt, '22.0.0').refuse).toContain('this is Node 22.0.0, and .nvmrc asks for 18')
  })
  it('B-3: package-lock.json changed after a good setup, key on: stale, batch-check refused before any part; key false: the tools line only, it runs', () => {
    const on = repoLab({ checks: { worktreeReady: true } })
    expect(on.node(SETUP, ['run']).status).toBe(0)
    writeFileSync(join(on.wt, 'package-lock.json'), '{"lockfileVersion":3,"changed":true}\n')
    on.git(on.wt, 'commit', '-qam', 'lock')
    const refused = on.node(BATCH, ['--epic', EPIC, '--parts', 'units'])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain(SETUP_LINE)
    expect(existsSync(on.ran)).toBe(false)
    const off = repoLab({})
    const ran = off.node(BATCH, ['--epic', EPIC, '--parts', 'units'])
    expect(`${ran.stdout}${ran.stderr}`).toContain(`tools: node ${process.versions.node} (${process.execPath}), python: not asked`)
    expect(`${ran.stdout}${ran.stderr}`).not.toContain(SETUP_LINE)
    expect(existsSync(off.ran), `${ran.stdout}${ran.stderr}`).toBe(true)
  }, 120_000)
})

describe('R9: the new setting keys of Epic 112, with their defaults (opt-in.mjs)', () => {
  const reading = (keys) => {
    const one = lab()
    mkdirSync(join(one.repo, '.saen'))
    writeFileSync(join(one.repo, '.saen', 'process.json'), JSON.stringify(keys))
    return readWorkTreeSettings(one.repo)
  }
  it('missing: batchWorkers 6, guard.warnAt 0.5, context.remindAt 500000, alerts.ownerPush on', () => {
    const { ok, settings } = reading({})
    expect(ok).toBe(true)
    expect([settings.checks.batchWorkers, settings.guard, settings.context, settings.alerts])
      .toEqual([6, { warnAt: 0.5 }, { remindAt: 500000 }, { ownerPush: true }])
  })
  it('set: each value is read', () => {
    const { ok, settings } = reading({ batchWorkers: 3, guard: { warnAt: 0.25 }, context: { remindAt: 300000 },
      alerts: { ownerPush: false } })
    expect(ok).toBe(true)
    expect([settings.checks.batchWorkers, settings.guard.warnAt, settings.context.remindAt, settings.alerts.ownerPush])
      .toEqual([3, 0.25, 300000, false])
  })
  it.each([
    [{ batchWorkers: 0 }, 'batchWorkers: must be a whole number from 1 to 64'], // top-level since M9
    [{ checks: { batchWorkers: 3 } }, 'checks.batchWorkers: unknown key'],
    [{ guard: { warnAt: 1.5 } }, 'guard.warnAt: must be a number above 0 and at most 1'],
    [{ context: { remindAt: 10 } }, 'context.remindAt: must be a whole number from 1000 to 10000000'],
    [{ alerts: { ownerPush: 'on' } }, 'alerts.ownerPush: must be true or false'],
    [{ alerts: { push: true } }, 'alerts.push: unknown key; alerts can hold ownerPush'],
  ])('%j is an error', (keys, error) => {
    const { ok, errors } = reading(keys)
    expect(ok).toBe(false)
    expect(errors.join('\n')).toContain(error)
  })
})
