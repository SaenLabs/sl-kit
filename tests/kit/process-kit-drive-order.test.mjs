/**
 * process-kit-drive-order.test.mjs: story 118.13 (kit 1.9.7), the driver runs the new order. After the batches: the
 * units, the fail-before run, the security and the final review side by side, their fix, the units again, then one full
 * run; a red full run gets its own fix round and is never reviewed again. The keeper records each review with
 * review-record.mjs (`start` before the session, `done` with the finding ids after it, `fixed` for each fix round's merge
 * tip), and starts full-check only when those records are there (`kit/core/.saen/drive.mjs`, `drive-steps.mjs`,
 * `drive-final.mjs`, `docs/workflow/drive.md`).
 *
 * Every lab is a real git repo in a temporary folder with the kit's core scripts. The REAL review-record.mjs writes the
 * records, and the fake full-check start asks the REAL review rule (review-gate.mjs reviewRule) and refuses as
 * full-check.mjs would. The Claude sessions and the other slow steps are faked; no claude runs, no unit is installed.
 * The kit modules new in 1.9.7 are imported inside the tests, so on 1.9.6 each test fails on its own.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as M from '../../kit/core/.saen/drive.mjs'
import * as STEPS from '../../kit/core/.saen/drive-steps.mjs'
import { repoOf } from '../../kit/core/.saen/broker-log.mjs'

const D = { ...STEPS, ...M }
const KIT = join(__dirname, '..', '..', 'kit')
const SAEN = join(KIT, 'core', '.saen')
const EPIC = '1-trial'
const BRANCH = 'feature/epic-1-trial'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = (prefix) => { const dir = mkdtempSync(join(tmpdir(), prefix)); scratch.push(dir); return dir }
const GIT_ENV = { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', GIT_AUTHOR_NAME: 'kit', GIT_COMMITTER_NAME: 'kit',
  GIT_AUTHOR_EMAIL: 'kit@example.invalid', GIT_COMMITTER_EMAIL: 'kit@example.invalid' }
const git = (cwd, ...args) => spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', env: GIT_ENV })
const out = (cwd, ...args) => git(cwd, ...args).stdout.trim()
const jsonLines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [])
const kitModule = (name) => import(join(SAEN, name))

/** A repo with epic 1-trial, one story (batch 1, sonnet, no screens), the kit's core scripts and the command guard;
 * guard: the token hook too (.saen/agent-runs.mjs), so review-record.mjs done reads the token log. */
function lab({ guard = false, adopt = false } = {}) {
  const base = temp('kit-drive-order-')
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const n of readdirSync(SAEN)) if (n.endsWith('.mjs')) copyFileSync(join(SAEN, n), join(root, '.saen', n))
  for (const n of ['command-guard.mjs', ...(guard ? ['agent-runs.mjs'] : [])]) copyFileSync(join(KIT, 'guard', '.saen', n), join(root, '.saen', n))
  git(base, 'init', '-q', '-b', 'main', root)
  const put = (path, text) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text) }
  put('.saen/process.json', JSON.stringify({ schemaVersion: 1, layers: ['core'], integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt',
    commands: { unitAll: 'npx vitest run' } }))
  put('.gitignore', 'docs/epics/SESSION-ACTIVE.md\n')
  put(`docs/epics/${EPIC}/README.md`, adopt ? `# Epic 1\n\n## Approvals\n\n- **Ready to implement**: ${new Date().toISOString().slice(0, 10)}, the owner: "yes, ready to implement epic 1"\n` : '# Epic 1\n')
  if (adopt) put('.saen/process-kit.lock.json', JSON.stringify({ kitVersion: '1.9.8' })) // 119.4: the repo took 1.9.8
  put(`docs/epics/${EPIC}/stories/STORY-1.1-a.md`, '# 1.1\n**Batch**: 1\n**Model**: sonnet\n**Screens**: none\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'kit')
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  return { base, root, state, dir: () => join(state, 'drive', repoOf(root).repo, EPIC), int: join(base, 'wt', '1-int') }
}
const stateOf = (l) => JSON.parse(readFileSync(join(l.dir(), 'state.json'), 'utf8'))
const started = (l) => jsonLines(join(l.dir(), 'log.jsonl')).filter((e) => e.type === 'step-start').map((e) => e.step)
/** The review records of the lab's repo, oldest first (review-record.mjs reviewsOf). */
async function reviews(l) {
  const REC = await kitModule('review-record.mjs')
  return REC.reviewsOf(REC.readLines({ ...REC.SYSTEM, stateDir: () => l.state, cwd: () => l.root }), Date.now())
}

/**
 * The fake system: git and the real review-record.mjs run; any other kit script exits 0 (or what `run` says); a Claude
 * session commits a file and returns done, a review answers `said[id]` or no finding. full-check start asks the real
 * review rule first (`seen.gate`) and is refused as full-check.mjs refuses; `full` may make a full run red. At each
 * review session's launch, `seen.atLaunch` keeps the records as they are then.
 */
async function fake(l, { said = {}, full = () => 0, run = () => undefined, crash = () => false } = {}) {
  // loaded first, as the keeper's loop never waits on I/O; a kit without them (1.9.6) runs on, and the tests fail on what it does
  const [GATE, REC] = [await kitModule('review-gate.mjs').catch(() => null), await kitModule('review-record.mjs').catch(() => null)]
  const CR = await kitModule('check-records.mjs')
  const records = () => (REC ? REC.reviewsOf(REC.readLines({ ...REC.SYSTEM, stateDir: () => l.state, cwd: () => l.root }), Date.now()) : [])
  const calls = { run: [], launch: [], out: [], err: [] }
  const seen = { gate: [], atLaunch: {} }
  let [clock, pid, fulls] = [Date.now(), 4000, 0]
  const system = {
    ...D.SYSTEM, platform: 'linux', now: () => clock, cwd: () => l.root, home: () => l.base,
    env: () => ({ ...GIT_ENV, HOME: l.base, TMPDIR: tmpdir(), SAEN_STATE_DIR: l.state, SAEN_BROKER: 'off' }),
    out: (line) => calls.out.push(line), err: (line) => calls.err.push(line),
    run: (file, args, cwd, env, timeout) => {
      calls.run.push([file, ...args])
      if (file === 'git') return D.SYSTEM.run(file, args, cwd, GIT_ENV)
      const custom = run(args)
      if (custom) return custom
      if (String(args[0]).endsWith('review-record.mjs')) return D.SYSTEM.run(file, args, cwd, env, timeout)
      return { code: 0, text: '' }
    },
    launch: (o) => {
      const id = /^Step: (\S+)\.$/m.exec(o.input ?? '')?.[1] ?? o.args.map((a) => a.replace(/^.*\//, '')).slice(0, 2).join(' ')
      calls.launch.push({ ...o, id })
      const p = pid++
      let [code, text] = [0, 'ok']
      if (['security', 'final'].includes(id)) seen.atLaunch[id] = records()
      if (id === 'full-check.mjs start') {
        const rule = GATE?.reviewRule({ top: o.cwd, commit: out(o.cwd, 'rev-parse', 'HEAD') }, { ...GATE.SYSTEM, stateDir: () => l.state }) ?? { off: 'no review rule in this kit' }
        seen.gate.push(rule)
        code = rule.refused ? 1 : full(++fulls)
        text = rule.refused ? `full-check: refused: ${rule.refused}` : code ? 'full-check: failed: 1 test' : 'ok'
        // the full-run record the real runner writes for a red run (final review #5: what `fixed` reads)
        if (!rule.refused && code) CR.append({ v: 1, time: new Date(clock).toISOString(), kind: 'full-run', story: null, epic: EPIC, commit: out(o.cwd, 'rev-parse', 'HEAD'),
          clean: true, files: [], exit: code, signal: null, ranS: 60, lease: null, what: 'fail', argv: 'c'.repeat(64) }, { ...CR.SYSTEM, stateDir: () => l.state, cwd: () => o.cwd })
      }
      if (id === 'merge-story.mjs --epic') {
        const s = o.args[o.args.indexOf('--story') + 1]
        git(o.cwd, 'merge', '--no-ff', '--no-edit', out(o.cwd, 'for-each-ref', '--format=%(refname:short)', `refs/heads/story/${s}-*`))
      }
      if (/^(build|fix|finalfix)\b/.test(id)) { writeFileSync(join(o.cwd, `${id.replace(/\W/g, '_')}.txt`), id); git(o.cwd, 'add', '-A'); git(o.cwd, 'commit', '-q', '-m', id) }
      if (id === 'retro') writeFileSync(join(o.cwd, 'docs', 'epics', EPIC, 'RETRO.md'), '# Retro\n')
      const answer = said[id] ?? (/^(review|security|final)\b/.test(id) ? 'FINDINGS: 0 0 0' : 'STATUS: done')
      writeFileSync(o.out, o.input === undefined ? `${text}\n` : `${JSON.stringify({ type: 'result', is_error: false, result: answer, total_cost_usd: 0.25, usage: {} })}\n`)
      return { pid: p, done: Promise.resolve(code) }
    },
    alive: (p) => p === process.pid, ident: (p) => `id-${p}`, cmdline: () => '', which: () => '/opt/fake/claude', stop: () => {},
    sleep: async () => { clock += 60_000; if (crash(calls)) throw new Error('the keeper died') },
    later: () => new Promise(() => {}),
  }
  return { system, calls, seen }
}
const start = (f) => D.main(['start', '--epic', EPIC, '--foreground', '--no-push'], f.system)
const sessions = (f, id) => f.calls.launch.filter((o) => o.id === id && o.input !== undefined).length
const before = (list, a, b) => expect(list.indexOf(a), `${a} before ${b}: ${list.join(' ')}`).toBeLessThan(list.indexOf(b))

describe('the order: units, fail-before, the two reviews and their fix, then one full run', () => {
  it('a clean epic: each review recorded open at its launch and done after it; the review rule lets the one full run start', async () => {
    const l = lab()
    const f = await fake(l)
    expect(await start(f), f.calls.err.join('\n')).toBe(0)
    const order = started(l)
    for (const [a, b] of [['units:1', 'failbefore'], ['failbefore', 'security'], ['failbefore', 'final'], ['security', 'full:1'], ['final', 'full:1'], ['full:1', 'tier']]) before(order, a, b)
    expect(order.filter((id) => id.startsWith('full:'))).toEqual(['full:1'])
    const st = stateOf(l)
    const got = await reviews(l)
    expect(got.map((r) => [r.kind, r.epic, r.state, r.done.findings, r.done.attested])).toEqual([['security', EPIC, 'done', [], 'self'], ['final', EPIC, 'done', [], 'self']])
    for (const kind of ['security', 'final']) {
      const r = got.find((x) => x.kind === kind)
      expect([st.steps[kind].review.id, st.steps[kind].review.commit]).toEqual([r.id, r.commit])
      expect(f.seen.atLaunch[kind].find((x) => x.id === r.id)?.state, `${kind}: started, not done, when its session launched`).toBe('open')
    }
    expect(got[1].commit).toBe(st.steps['full:1'].at) // nothing changed between the reviews and the full run
    expect(f.seen.gate.map((g) => [g.epic, g.review, g.refused])).toEqual([[EPIC, got[1].id, undefined]])
  }, 60_000)

  it('a finding: done with the reply\'s finding ids, the fix merged and bound to both reviews, the units again, then the full run', async () => {
    const l = lab()
    const f = await fake(l, { said: { final: 'M1: the c file has no end line\nL1: a long line\nFINDINGS: 0 1 1' } })
    expect(await start(f), f.calls.err.join('\n')).toBe(0)
    const order = started(l)
    for (const [a, b] of [['final', 'finalfix'], ['finalfix', 'mergefix:final'], ['mergefix:final', 'units:2'], ['units:2', 'full:1']]) before(order, a, b)
    expect([sessions(f, 'security'), sessions(f, 'final'), order.filter((id) => id.startsWith('full:')).length]).toEqual([1, 1, 1])
    const st = stateOf(l)
    const tip = st.steps['mergefix:final'].head
    expect(out(l.int, 'log', '-1', '--format=%s', tip)).toBe(`Merge branch 'story/${st.steps.finalfix.fixId}-final' into ${BRANCH}`)
    const got = await reviews(l)
    expect(got.map((r) => [r.kind, r.done.findings, r.fixes])).toEqual([['security', [], [tip]], ['final', ['L1', 'M1'], [tip]]])
    expect(f.seen.gate.map((g) => [g.review, g.refused])).toEqual([[got[1].id, undefined]])
  }, 60_000)

  it('a red full run: its own fix round, bound to the reviews, the units and the full run again; never a second review', async () => {
    const l = lab()
    const f = await fake(l, { full: (n) => (n === 1 ? 1 : 0) })
    expect(await start(f), f.calls.err.join('\n')).toBe(0)
    const order = started(l)
    for (const [a, b] of [['full:1', 'finalfix:full'], ['finalfix:full', 'mergefix:full'], ['mergefix:full', 'units:3'], ['units:3', 'full:2'], ['full:2', 'tier']]) before(order, a, b)
    expect([sessions(f, 'security'), sessions(f, 'final'), order.includes('finalfix')]).toEqual([1, 1, false])
    const st = stateOf(l)
    expect([st.steps['full:1'].state, st.steps['full:2'].state, st.steps['finalfix:full'].branch]).toEqual(['red', 'ok', `story/${st.steps['finalfix:full'].fixId}-final`])
    const prompt = f.calls.launch.find((o) => o.id === 'finalfix:full').input
    expect(prompt).toMatch(/Fix the failures of the full run in \S+full_1\.out/)
    const tip = st.steps['mergefix:full'].head
    expect((await reviews(l)).map((r) => r.fixes)).toEqual([[tip], [tip]])
    expect(f.seen.gate.map((g) => g.refused)).toEqual([undefined, undefined])
  }, 60_000)
})

describe('the records come first', () => {
  it('with the guard layer on, the keeper adds each review session\'s line to the token log, and done is attested by it', async () => {
    const l = lab({ guard: true })
    const f = await fake(l)
    expect(await start(f), f.calls.err.join('\n')).toBe(0)
    const st = stateOf(l)
    const lines = jsonLines(join(l.root, '.git', 'saen', 'agent-runs.jsonl'))
    expect(lines.map((x) => [x.agentId, x.stage, x.epic])).toEqual(expect.arrayContaining([[st.steps.security.session, 'security-review', EPIC],
      [st.steps.final.session, 'final-review', EPIC]]))
    expect((await reviews(l)).map((r) => r.done.attested)).toEqual(['token-log', 'token-log'])
  }, 60_000)
  it('a start that cannot be recorded: no review session starts and no full run; the drive stops', async () => {
    const l = lab()
    const f = await fake(l, { run: (args) => (String(args[0]).endsWith('review-record.mjs') && args[1] === 'start' ? { code: 1, text: 'review-record: refused: no' } : undefined) })
    expect(await start(f)).toBe(1)
    expect(stateOf(l).end).toMatch(/^stopped: step (security|final) failed 2 times$/)
    expect([sessions(f, 'security'), sessions(f, 'final'), f.calls.launch.some((o) => o.id === 'full-check.mjs start')]).toEqual([0, 0, false])
  }, 60_000)
  it('a done that cannot be recorded fails the review step; the full run never starts', async () => {
    const l = lab({ guard: true })
    mkdirSync(join(l.root, '.git', 'saen', 'agent-runs.jsonl'), { recursive: true }) // not a plain file: the keeper's line cannot be added
    const f = await fake(l)
    expect(await start(f)).toBe(1)
    expect(stateOf(l).end).toMatch(/^stopped: step (security|final) failed 2 times$/)
    expect(jsonLines(join(l.dir(), 'log.jsonl')).filter((e) => e.type === 'review-record').map((e) => e.why)).toContainEqual(expect.stringMatching(/is not a plain file$/))
    expect(f.calls.launch.some((o) => o.id === 'full-check.mjs start')).toBe(false)
    expect((await reviews(l)).every((r) => r.state === 'open')).toBe(true)
  }, 60_000)
  it('a drive resumed from 1.9.6 state at the final gate (reviews ran with no records, the full run before them): records on the reviewed commit, the fix bound, one full run after it, no review again (final review #6)', async () => {
    const l = lab({ guard: true })
    const said = { final: 'M1: the c file has no end line\nFINDINGS: 0 1 0' }
    expect(await start(await fake(l, { said })), 'the first drive').toBe(0)
    // 1.9.6's state: the same steps, the reviews with no records, its full:1 before them, nothing after the fix's units
    const st = stateOf(l)
    const order = started(l)
    const merged = st.steps['mergefix:final'].head // the fix's merge
    for (const id of order.slice(order.indexOf('full:1'))) delete st.steps[id]
    for (const kind of ['security', 'final']) delete st.steps[kind].review
    delete st.steps['mergefix:final'].head
    delete st.steps['mergefix:final'].bound
    st.steps['full:1'] = { id: 'full:1', state: 'ok', started: st.steps.failbefore.started, at: st.steps['units:1'].at }
    Object.assign(st, { end: null, keeper: null })
    writeFileSync(join(l.dir(), 'state.json'), `${JSON.stringify(st)}\n`)
    rmSync(join(l.state, 'check-records'), { recursive: true, force: true }) // 1.9.6 kept no review records
    const f = await fake(l, { said })
    expect(await start(f), f.calls.err.join('\n')).toBe(0)
    const after = stateOf(l)
    const got = await reviews(l)
    // the round's tip: the integration tip when the resumed driver first sees it (1.9.6 kept none), which the full run checks
    const tip = after.steps['full:1'].at
    expect([after.steps['mergefix:final'].head, git(l.int, 'merge-base', '--is-ancestor', merged, tip).status === 0]).toEqual([tip, true])
    expect(got.map((r) => [r.kind, r.state, r.commit, r.done.findings, r.done.attested, r.fixes])).toEqual([
      ['security', 'done', st.steps['units:1'].at, [], 'token-log', [tip]], ['final', 'done', st.steps['units:1'].at, ['M1'], 'token-log', [tip]]])
    expect([sessions(f, 'security'), sessions(f, 'final'), sessions(f, 'finalfix')]).toEqual([0, 0, 0])
    expect(f.seen.gate.map((g) => [g.review, g.refused])).toEqual([[got[1].id, undefined]])
    expect([after.steps['full:1'].state, f.calls.launch.filter((o) => o.id === 'full-check.mjs start').length]).toEqual(['ok', 1]) // run again, after the fix
  }, 60_000)
  it('fullWhy and bindFixes: no full run before both reviews are done and each merged fix round is bound to both', async () => {
    const F = await kitModule('drive-final.mjs')
    const done = (id) => ({ state: 'ok', review: { id, commit: 'a'.repeat(40), done: true } })
    expect(F.fullWhy({ steps: { security: done('r000000000001'), final: { state: 'ok', review: { id: 'r000000000002' } } } })).toBe('the final review has no done record')
    const steps = { security: done('r000000000001'), final: done('r000000000002'), 'mergefix:final': { id: 'mergefix:final', state: 'ok' } }
    expect(F.fullWhy({ steps })).toMatch(/^the fix round mergefix:final is not bound to both reviews/)
    const asked = []
    const x = { epic: EPIC, tree: '/x', git: () => ({ code: 0, text: `${'b'.repeat(40)}\n` }), record: (...a) => (asked.push(a.join(' ')), { code: 0, text: '' }) }
    expect(F.bindFixes(x, { steps })).toBe(null)
    expect(asked).toEqual([`fixed --id r000000000001 --commit ${'b'.repeat(40)}`, `fixed --id r000000000002 --commit ${'b'.repeat(40)}`])
    expect([F.fullWhy({ steps }), F.bindFixes(x, { steps }), asked.length]).toEqual([null, null, 2]) // bound once
  })
  it('findingIds: the ids the finding lines start with, else made from the FINDINGS counts', async () => {
    const F = await kitModule('drive-final.mjs')
    expect(F.findingIds('H1: a\n- **M2** b\nnot one: H3\nFINDINGS: 1 1 0')).toEqual(['H1', 'M2'])
    expect(F.findingIds('a High\ntwo Lows\nFINDINGS: 1 0 2')).toEqual(['H1', 'L1', 'L2'])
    expect(F.findingIds('FINDINGS: 0 0 0')).toEqual([])
  })
})

describe('the driver finds its own full run by its worktree, never by the lease label', () => {
  it('a stop while the full run waits releases its final lease labelled `<run> review <id>` and tells full-check.mjs stop', async () => {
    const l = lab()
    const f = await fake(l, { crash: (calls) => calls.launch.some((o) => o.id === 'full-check.mjs start') })
    const full = f.system.launch
    f.system.launch = (o) => (o.args.some((a) => String(a).endsWith('full-check.mjs')) && o.args.includes('start') ? (f.calls.launch.push({ ...o, id: 'full-check.mjs start' }), { pid: 1, done: new Promise(() => {}) }) : full(o))
    expect(await start(f)).toBe(1)
    expect(stateOf(l).steps['full:1'].state).toBe('run')
    const lease = '0e6a3f0c-1b2d-4c5e-8f90-a1b2c3d4e5f6'
    mkdirSync(join(l.state, 'leases'), { recursive: true, mode: 0o700 })
    writeFileSync(join(l.state, 'leases', `${lease}.json`), JSON.stringify({ id: lease, class: 'final', what: 'w0123456789ab-20261221T000000000-0123abcd review r0123456789ab', worktree: l.int }))
    const g = await fake(l)
    expect(await D.main(['stop', '--epic', EPIC], g.system)).toBe(0)
    const scripts = g.calls.run.map(([, script, ...rest]) => `${String(script).replace(/^.*\//, '')} ${rest.join(' ')}`)
    expect(scripts).toContain(`broker.mjs release ${lease}`)
    expect(scripts).toContain('full-check.mjs stop')
  }, 60_000)
})

describe('kit 1.9.8 (story 119.4, DW-10): an epic under the 1.9.8 rules has no full phase; the touched check and register before the PR', () => {
  const STORIES = [{ id: '1.1', batch: 1, model: 'sonnet' }]
  const done = () => Object.fromEntries(['build:1.1', 'review:1.1', 'ready:1.1', 'merge:1.1', 'check:1.1'].map((id) => [id, { state: 'ok' }]))
  /** The step ids next() starts, one call after another, each ending ok unless `red` names it; up to its stop or done. */
  const walk = (rules198, red = []) => {
    const steps = done()
    const seen = []
    for (let i = 0; i < 40; i += 1) {
      const n = STEPS.next({ stories: STORIES, merged: ['1.1'], steps, slots: 8, rules198 })
      if (n.done || n.stop) return { seen, end: n.done ? 'done' : n.stop }
      for (const id of n.start) {
        seen.push(id)
        steps[id] = { state: red.includes(id) ? 'red' : 'ok' }
      }
    }
    return { seen, end: 'no end' }
  }

  it('a clean 1.9.8 epic: touched:1 in place of full:1, register after push, before pr; no full step at all', () => {
    const { seen, end } = walk(true)
    expect(end).toBe('done')
    expect(seen).toEqual(['units:1', 'failbefore', 'security', 'final', 'touched:1', 'tier', 'retro', 'gate', 'push', 'register', 'pr'])
    expect(seen.filter((id) => id.startsWith('full'))).toEqual([])
  })

  it('a red touched:1: its own fix round (finalfix:touched, mergefix:touched, units:3, touched:2), never a second review; a red touched:2 stops', () => {
    const { seen } = walk(true, ['touched:1'])
    expect(seen.slice(seen.indexOf('touched:1'))).toEqual(['touched:1', 'finalfix:touched', 'mergefix:touched', 'units:3', 'touched:2', 'tier', 'retro', 'gate', 'push', 'register', 'pr'])
    expect(seen.filter((id) => id === 'security' || id === 'final')).toHaveLength(2)
    expect(walk(true, ['touched:1', 'touched:2']).end).toBe("still red after the final gate's one fix round")
  })

  it('an epic under 1.9.7\'s rules keeps 1.9.7\'s order: full:1, no register', () => {
    const { seen } = walk(false)
    expect(seen).toEqual(['units:1', 'failbefore', 'security', 'final', 'full:1', 'tier', 'retro', 'gate', 'push', 'pr'])
  })

  it('R22: a fixture drive of a 1.9.8 epic runs the new order: the touched check, push, register, pr; no full-check start', async () => {
    const l = lab({ adopt: true })
    const f = await fake(l)
    expect(await D.main(['start', '--epic', EPIC, '--foreground'], f.system), f.calls.err.join('\n')).toBe(0)
    const order = started(l)
    expect(order.filter((id) => id.startsWith('full'))).toEqual([])
    for (const [a, b] of [['security', 'touched:1'], ['final', 'touched:1'], ['touched:1', 'tier'], ['gate', 'push'], ['push', 'register'], ['register', 'pr']]) before(order, a, b)
    expect(f.seen.gate).toEqual([]) // full-check.mjs never started
    const st = stateOf(l)
    expect(st.steps['touched:1'].head).toMatch(/^[0-9a-f]{40}$/) // the push is judged from the touched check's commit
    const scripts = f.calls.launch.filter((o) => o.input === undefined).map((o) => o.args.map((a) => String(a).replace(/^.*\//, '')).join(' '))
    expect(scripts).toContain(`drive-register.mjs register --epic ${EPIC} --base ${st.base}`)
    expect(scripts.filter((s) => s === `batch-check.mjs --epic ${EPIC}`).length).toBeGreaterThanOrEqual(1)
    expect(scripts.some((s) => s.startsWith('full-check.mjs'))).toBe(false)
  }, 60_000)

  it('the register step refuses while prRules198 prints a line; the touched fix names the touched check', async () => {
    const REG = await kitModule('drive-register.mjs')
    const FINAL = await kitModule('drive-final.mjs')
    const asked = { top: '/repo', epic: EPIC, base: 'a'.repeat(40), head: 'b'.repeat(40) }
    const given = []
    expect(REG.registerLines(asked, { prRules198: (...args) => (given.push(args), ['checks: 12-1 is not ticked']) })).toEqual(['register: checks: 12-1 is not ticked'])
    expect(given).toEqual([['/repo', EPIC, 'a'.repeat(40), 'b'.repeat(40)]])
    expect(REG.registerLines(asked, { prRules198: () => [] })).toEqual([])
    expect(REG.registerLines(asked, { prRules198: () => { throw new Error('no chain') } })).toEqual(['register: the PR rule cannot be judged: no chain'])
    expect(await REG.main(['register', '--epic', EPIC], () => {}, () => {})).toBe(2) // no --base: usage
    expect(FINAL.fixStep('touched')).toBe('finalfix:touched')
    const s = { epic: EPIC, base: 'a', runners: [], stories: [], out: () => '' }
    expect(STEPS.promptOf(s, 'finalfix:touched', { cwd: '/w', why: '/w/out.log', fixId: '1.9', storyFile: 'x.md' }))
      .toContain('Fix the failures of the touched check in /w/out.log')
  })
})
