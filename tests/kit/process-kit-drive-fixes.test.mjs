/**
 * process-kit-drive-fixes.test.mjs: the fix round after the two release reviews of kit 1.9.2, the driver's part
 * (`kit/core/.saen/drive.mjs`, `drive-steps.mjs`, `opt-in.mjs`): final review H1, H2, M5, Lows 1, 3, 4, 9; security
 * review M1, M2, M3, L1 to L5, L9.
 *
 * The first test runs the REAL merge-story.mjs (and so check-gate.mjs mergeGate), batch-check.mjs and broker.mjs
 * records (SAEN_BROKER=off) on a fixture epic: two batches, a red batch check, a merge refusal and a final review
 * finding. Only the Claude sessions (a runner that commits and prints the return block) and the slow PR steps
 * (story-ready, full-check, fail-before, review-tier, the PR gates) are faked. No unit is installed, no claude runs.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as M from '../../kit/core/.saen/drive.mjs'
import * as STEPS from '../../kit/core/.saen/drive-steps.mjs'
import { repoOf } from '../../kit/core/.saen/broker-log.mjs'
import { readCommitSettings, readWorkTreeSettings } from '../../kit/core/.saen/opt-in.mjs'

const D = { ...STEPS, ...M }
const KIT = join(__dirname, '..', '..', 'kit')
const EPIC = '1-trial'
const BRANCH = 'feature/epic-1-trial'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = (prefix) => { const dir = mkdtempSync(join(tmpdir(), prefix)); scratch.push(dir); return dir }
const ID = { GIT_AUTHOR_NAME: 'kit', GIT_COMMITTER_NAME: 'kit', GIT_AUTHOR_EMAIL: 'kit@example.invalid', GIT_COMMITTER_EMAIL: 'kit@example.invalid' }
const GIT_ENV = { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', ...ID }
const git = (cwd, ...args) => spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', env: GIT_ENV })
const out = (cwd, ...args) => git(cwd, ...args).stdout.trim()
/** drive-steps.mjs ceilingsOf on a repo, with its git and opt-in.mjs's reader, as drive.mjs calls it. */
const readDefaultDrive = (top) => D.ceilingsOf((...args) => { const r = git(top, ...args); return { code: r.status, text: r.stdout } }, (commit) => readCommitSettings(commit, top))
const readJsonLines = (path) => readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))

/** A repo with epic 1-trial (stories: [id, slug, batch, extra story text]), the kit's core scripts and the command guard. */
function lab({ settings = {}, stories = [['1.1', 'a', 1]], files = {} } = {}) {
  const base = temp('kit-drive-fx-')
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const n of readdirSync(join(KIT, 'core', '.saen'))) if (n.endsWith('.mjs')) copyFileSync(join(KIT, 'core', '.saen', n), join(root, '.saen', n))
  copyFileSync(join(KIT, 'guard', '.saen', 'command-guard.mjs'), join(root, '.saen', 'command-guard.mjs'))
  git(base, 'init', '-q', '-b', 'main', root)
  const put = (path, text) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text) }
  put('.saen/process.json', JSON.stringify({ schemaVersion: 1, layers: ['core'], integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt',
    commands: { unitAll: 'npx vitest run' }, ...settings }))
  put('.gitignore', 'docs/epics/SESSION-ACTIVE.md\n')
  put(`docs/epics/${EPIC}/README.md`, '# Epic 1\n')
  for (const [id, slug, batch, more = ''] of stories) put(`docs/epics/${EPIC}/stories/STORY-${id}-${slug}.md`, `# ${id}\n**Batch**: ${batch}\n**Model**: sonnet\n**Screens**: none\n${more}`)
  for (const [path, text] of Object.entries(files)) put(path, text)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'kit')
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  return { base, root, state, dir: () => join(state, 'drive', repoOf(root).repo, EPIC), int: join(base, 'wt', '1-int') }
}
const stateOf = (l) => JSON.parse(readFileSync(join(l.dir(), 'state.json'), 'utf8'))
const events = (l) => readJsonLines(join(l.dir(), 'log.jsonl'))
const started = (l) => events(l).filter((e) => e.type === 'step-start').map((e) => e.step)

/** What a fake session does in its worktree: commits a file (a fix of a merge refusal merges the integration branch in),
 * and ends with the builder return block; a review answers FINDINGS. files: the file a step id writes. */
function session(o, id, { said = {}, files = {} } = {}) {
  const kind = id.split(':')[0]
  if (said[id] !== undefined) return said[id]
  if (['review', 'security', 'final'].includes(kind)) return 'FINDINGS: 0 0 0'
  const why = /what to fix is in (\S+) \(/.exec(o.input)?.[1]
  if (kind === 'fix' && /merge \S+ into the story/.test(readFileSync(why, 'utf8'))) git(o.cwd, 'merge', '-q', '--no-ff', '-m', 'take the green tip', BRANCH)
  else {
    if (kind !== 'retro') writeFileSync(join(o.cwd, files[id] ?? `${id.replace(/\W/g, '_')}.txt`), `${id}\n`)
    else writeFileSync(join(o.cwd, 'docs', 'epics', EPIC, 'RETRO.md'), '# Retro\n') // 1.9.5: the retro's file, which the driver checks
    git(o.cwd, 'add', '-A')
    git(o.cwd, 'commit', '-q', '-m', id)
  }
  const changed = out(o.cwd, 'diff', '--name-only', `${BRANCH}...HEAD`).split('\n').filter(Boolean)
  return `done\nSTATUS: done\nCOMMIT: ${out(o.cwd, 'rev-parse', 'HEAD')}\nFILES: ${changed.join(', ')}\nCHECKS: none\nOPEN: none`
}

/** The fake system: git, bash and the scripts `real` names run for real; every other script exits 0 (or what `step`
 * says); a Claude session is `session`. step(o, id) may return { code, text, said, never }. kit: kit scripts that
 * `run` (the keeper's own calls) starts for real. */
function fake(l, { step = () => undefined, real = null, kit = [], env = {}, crash = () => false, ...more } = {}) {
  const calls = { run: [], launch: [], out: [], err: [], stop: [] }
  const waiting = new Map()
  let [clock, pid] = [Date.now(), 4000]
  const system = {
    ...D.SYSTEM, platform: 'linux', now: () => clock, cwd: () => l.root, home: () => l.base,
    env: () => ({ ...GIT_ENV, HOME: l.base, TMPDIR: tmpdir(), SAEN_STATE_DIR: l.state, SAEN_BROKER: 'off', GH_TOKEN: 'secret', ...env }),
    out: (line) => calls.out.push(line), err: (line) => calls.err.push(line),
    run: (file, args, cwd, e, timeout) => {
      calls.run.push([file, ...args])
      if (file === 'git') return D.SYSTEM.run(file, args, cwd, GIT_ENV)
      if (file === '/bin/bash') return D.SYSTEM.run(file, args, cwd, e, timeout)
      if ([...kit, 'review-record.mjs'].some((name) => String(args[0]).endsWith(name))) return D.SYSTEM.run(file, args, cwd, { ...GIT_ENV, HOME: l.base, SAEN_STATE_DIR: l.state }) // 1.9.7: the real review records
      return step({ file, args, cwd }, `run ${String(args[0]).replace(/^.*\//, '')} ${args[1] ?? ''}`) ?? { code: 0, text: '' }
    },
    launch: (o) => {
      const id = /^Step: (\S+)\.$/m.exec(o.input ?? '')?.[1] ?? (o.args.includes('json') ? 'judge' : o.args.map((a) => a.replace(/^.*\//, '')).slice(0, 2).join(' '))
      calls.launch.push({ ...o, id })
      const p = pid++
      const custom = step(o, id) ?? {}
      if (custom.never) return { pid: p, done: new Promise((done) => waiting.set(p, done)) }
      if (o.input === undefined && real?.test(o.args[0] ?? '') && custom.code === undefined) return D.SYSTEM.launch(o)
      if (id === 'merge-story.mjs --epic' && custom.code === undefined) { // a fake merge-story.mjs merges the branch, as the real one
        const [s, branch] = ['--story', '--branch'].map((k) => (o.args.includes(k) ? o.args[o.args.indexOf(k) + 1] : null))
        git(o.cwd, 'merge', '--no-ff', '--no-edit', branch ?? out(o.cwd, 'for-each-ref', '--format=%(refname:short)', `refs/heads/story/${s}-*`))
      }
      const said = o.input === undefined ? null : custom.said ?? session(o, id, more)
      writeFileSync(o.out, said === null ? `${custom.text ?? 'ok'}\n` : `${JSON.stringify({ type: 'result', is_error: false, result: said, total_cost_usd: custom.cost ?? 0.25, usage: {} })}\n`)
      return { pid: p, done: Promise.resolve(custom.code ?? 0) }
    },
    alive: (p) => p === process.pid, ident: (p) => `id-${p}`, cmdline: () => '', which: () => '/opt/fake/claude',
    stop: (p) => { calls.stop.push(p); waiting.get(p)?.(143) },
    sleep: async () => { await new Promise((done) => setTimeout(done, real ? 10 : 0)); clock += real ? 1000 : 60_000; if (crash(calls)) throw new Error('the keeper died') },
    later: () => new Promise(() => {}),
  }
  return { system, calls }
}
const start = (f, ...more) => D.main(['start', '--epic', EPIC, '--foreground', ...more], f.system)

// ── H1, H2: the real scripts ─────────────────────────────────────────────────
describe('H1, H2: a red batch check, a merge refusal and a final review finding go through the real merge-story.mjs', () => {
  it('two batches: the fixer\'s fix/ branch and the final fix\'s story branch merge, READY runs again after a refusal\'s fix', async () => {
    const units = ['if [ -e a.txt ] && [ -e b.txt ] && [ ! -e fixed.txt ]; then echo "FAIL tests/ab.test.mjs > a and b"; exit 1; fi', 'echo "Tests  3 passed (3)"', ''].join('\n')
    const l = lab({ settings: { layers: ['core', 'guard'], commands: { unitAll: 'bash units.sh' } }, files: { 'units.sh': units },
      stories: [['1.1', 'a', 1], ['1.2', 'b', 1], ['1.3', 'c', 2]] })
    const f = fake(l, { real: /(^|\/)(broker|merge-story|batch-check)\.mjs$/, said: { final: 'a Medium: the c file has no end line\nFINDINGS: 0 1 0' },
      files: { 'build:1.1': 'a.txt', 'build:1.2': 'b.txt', 'build:1.3': 'c.txt', 'fixer:1.1.fix-1': 'fixed.txt', finalfix: 'final.txt' } })
    const code = await start(f, '--no-push')
    const st = stateOf(l)
    const order = started(l)
    expect([code, st.end], `${f.calls.err.join('\n')}\n${order.join(' ')}`).toEqual([0, 'PR ready (not pushed: --no-push)'])
    // the red batch check: its fixer on a fix/ branch, merged by the real merge-story.mjs --branch, the same check green
    expect(st.steps['check:1.1'].state).toBe('red')
    expect([st.steps['mergefix:1.1.fix-1'].state, st.steps['check:1.2'].state]).toEqual(['ok', 'ok'])
    const fixer = st.steps['fixer:1.1.fix-1']
    expect([fixer.fixId, fixer.branch, fixer.commit]).toEqual(['1.4', 'fix/1-1-1-fix-1', st.steps['check:1.1'].at.slice(0, 12)])
    const fixStory = readFileSync(join(l.int, 'docs', 'epics', EPIC, 'stories', 'STORY-1.4-fix.md'), 'utf8')
    expect(fixStory).toContain(`**Fixes batch check**: ${fixer.commit}`)
    expect(fixStory).toContain('**Batch**: 1')
    // H2: story 1.3, built before batch 1 was green, is refused once; its fix merges the green tip in; READY runs again
    expect(order.filter((id) => id === 'merge:1.3')).toHaveLength(2)
    expect(order.filter((id) => id === 'ready:1.3')).toHaveLength(2)
    expect(order.indexOf('fix:1.3.1')).toBeLessThan(order.lastIndexOf('ready:1.3'))
    expect(readFileSync(join(l.dir(), 'steps', 'fix_1.3.1.reply'), 'utf8')).toMatch(/^STATUS: done$/m)
    // the final review's finding: the final fix is a story branch, merged as a story; then the checks again
    const final = st.steps.finalfix
    expect([final.fixId, final.branch, st.steps['mergefix:final'].state, st.steps['units:2'].state]).toEqual(['1.5', 'story/1.5-final', 'ok', 'ok'])
    expect(readFileSync(join(l.int, 'docs', 'epics', EPIC, 'stories', 'STORY-1.5-final.md'), 'utf8')).not.toContain('Fixes batch check')
    const merges = out(l.int, 'log', '--first-parent', '--merges', '--format=%s', BRANCH).split('\n').reverse()
    expect(merges).toEqual([`Merge branch 'story/1.1-a' into ${BRANCH}`, `Merge branch 'story/1.2-b' into ${BRANCH}`, "Merge STORY-1.4: branch 'fix/1-1-1-fix-1'",
      `Merge branch 'story/1.3-c' into ${BRANCH}`, `Merge branch 'story/1.5-final' into ${BRANCH}`])
    for (const name of ['fixed.txt', 'c.txt', 'final.txt']) expect(existsSync(join(l.int, name)), name).toBe(true)
    expect(order.filter((id) => /^(build|review):1\.[45]/.test(id))).toEqual([]) // a fix story is never built as a story
  }, 240_000)
})

// ── M5, L1 (final review): the checks ────────────────────────────────────────
describe('final review M5, Low 1: what a red check is, and the check after a red units:1', () => {
  it('M5: after a red units:1 the second is the complete check (no --parts), so sameCheck never refuses it', async () => {
    const l = lab()
    let first = true
    // the red units line the real batch-check.mjs writes (final review #5: what `fixed` reads)
    const BR = await import(join(KIT, 'core', '.saen', 'batch-records.mjs'))
    const red = (o) => { const head = out(o.cwd, 'rev-parse', 'HEAD'); BR.appendPart({ v: 1, time: new Date().toISOString(), epic: EPIC, commit: head, base: head, part: 'units', clean: true, exit: 1, signal: null, ranS: 60, command: 'c'.repeat(64), checks: null, scope: 'full' }, { ...BR.SYSTEM, stateDir: () => l.state, cwd: () => o.cwd }) }
    const f = fake(l, { step: (o, id) => (id === 'batch-check.mjs --epic' && o.args.includes('--parts') && first ? ((first = false), red(o), { code: 1, text: 'batch-check: red: units' }) : undefined) })
    expect(await start(f, '--no-push')).toBe(0)
    const checks = f.calls.launch.filter((o) => o.id === 'batch-check.mjs --epic').map((o) => o.args.includes('--parts'))
    expect(checks).toEqual([false, true, false]) // check:1.1, units:1 (red), units:2 complete
    expect(stateOf(l).steps['units:1'].state).toBe('red')
    expect(started(l)).toContain('finalfix')
  }, 60_000)
  it('Low 1: a refused batch check (or exit 2 or 3) is a failed try, never red: no fixer starts', async () => {
    for (const [code, text] of [[1, 'batch-check: refused: the last batch check of this epic is red'], [2, 'usage'], [3, 'settings in error']]) {
      const l = lab()
      const f = fake(l, { step: (o, id) => (id === 'batch-check.mjs --epic' ? { code, text } : undefined) })
      expect(await start(f, '--no-push'), text).toBe(1)
      expect(stateOf(l).end).toBe('stopped: step check:1.1 failed 2 times')
      expect(started(l).some((id) => id.startsWith('fixer:')), text).toBe(false)
    }
    expect([D.redOf(1, 'batch-check: red: units'), D.redOf(1, 'batch-check: an error: x'), D.redOf(1, 'full-check: refused: x'), D.redOf(3, '')]).toEqual([true, false, false, false])
  }, 60_000)
})

// ── security M1, M2, M3 ──────────────────────────────────────────────────────
describe('security M1: no interpreter or package manager alone is a runner', () => {
  it('runnersOf drops each form; start prints the runners and refuses when none is left', async () => {
    for (const unitAll of ['pnpm -r test', 'node --test', 'python -m pytest', 'python3 -m pytest', 'npx', 'pnpm exec vitest', 'yarn dlx x', 'npm run-script t', 'npm publish',
      'npm run', 'bun x y', 'uv', 'make']) expect(STEPS.runnersOf({ unitAll }), unitAll).toEqual([])
    expect(STEPS.runnersOf({ unitAll: 'npm test', verifyChanged: 'npx vitest run --x', typecheck: 'pnpm run typecheck', verifyCommit: 'go test ./...' }))
      .toEqual(['npx vitest run', 'npm test', 'go test ./...', 'pnpm run typecheck'])
    const l = lab({ settings: { commands: { unitAll: 'pnpm -r test' } } })
    const f = fake(l)
    expect(await start(f)).toBe(1)
    expect(f.calls.err).toEqual(['drive: no test runner a session may use: commands.unitAll, verifyChanged, verifyCommit and typecheck name none (docs/workflow/drive.md)'])
    const g = fake(lab({ settings: { commands: { unitAll: 'npx vitest run', verifyChanged: 'bash scripts/verify-changed.sh' } } }))
    expect(await start(g, '--no-push')).toBe(0)
    expect(g.calls.out[0]).toBe('drive: test runners: bash scripts/verify-changed.sh | npx vitest run') // the file's open commands count too
  }, 60_000)
})

describe('security M2: the cost and time caps are the owner\'s', () => {
  it('the ceilings come from the default branch\'s settings, never a branch\'s; a flag over one, or Infinity, is refused', async () => {
    const l = lab({ settings: { drive: { maxUsd: 40, maxHours: 6 } } })
    git(l.root, 'checkout', '-q', '-b', 'other')
    writeFileSync(join(l.root, '.saen', 'process.json'), JSON.stringify({ ...JSON.parse(readFileSync(join(l.root, '.saen', 'process.json'), 'utf8')), drive: { maxUsd: 900 } }))
    git(l.root, 'commit', '-q', '-am', 'a branch raises its own')
    expect(readDefaultDrive(l.root)).toEqual({ drive: { maxUsd: 40, maxHours: 6 } })
    for (const flags of [['--max-usd', '41'], ['--max-usd', 'Infinity'], ['--max-hours', '7']]) {
      const f = fake(l)
      expect(await start(f, ...flags), flags.join(' ')).toBe(1)
      expect(f.calls.err[0]).toMatch(/^drive: --max-(usd|hours) \S+ is over the owner's ceiling drive\.max(Usd|Hours) (40|6) \(the default branch's settings\)$/)
    }
    git(l.root, 'checkout', '-q', 'main')
    const f = fake(l)
    expect(await start(f, '--no-push')).toBe(0)
    expect([stateOf(l).maxUsd, stateOf(l).maxHours]).toEqual([40, 6])
    writeFileSync(join(l.dir(), 'state.json'), JSON.stringify({ ...stateOf(l), maxUsd: 10_000, maxHours: 1000, end: null }))
    expect(await D.main(['keep', '--epic', EPIC], fake(l).system)).toBe(0)
    expect([stateOf(l).maxUsd, stateOf(l).maxHours]).toEqual([40, 6]) // the keeper holds a state over a ceiling to it
    expect(readDefaultDrive(lab({ settings: {} }).root)).toEqual({ drive: { maxUsd: 300, maxHours: 24 } })
  }, 60_000)
  it('after a cap stop no resume until the owner answers the escalation; another resume keeps its hours', async () => {
    const answer = (l, ...words) => spawnSync(process.execPath, ['.saen/escalate.mjs', 'answer', '--epic', EPIC, '--id', 'E1', ...words],
      { cwd: l.root, encoding: 'utf8', env: { ...GIT_ENV, HOME: l.base } })
    const capped = async () => {
      const l = lab()
      expect(await start(fake(l, { kit: ['escalate.mjs'], step: (o, id) => (id === 'build:1.1' ? { cost: 50 } : undefined) }), '--max-usd', '20')).toBe(1)
      return l
    }
    const l = await capped()
    const stopped = stateOf(l)
    expect([stopped.end, stopped.capStop, stopped.escalation]).toEqual(['stopped: the budget of $20 is spent; resume with a higher --max-usd', true, 'E1'])
    const again = fake(l)
    expect(await start(again)).toBe(1)
    const command = `node .saen/escalate.mjs answer --epic ${EPIC} --id E1 --owner "<words>"`
    expect(again.calls.err[0]).toBe(`drive: the driver stopped at a cap (stopped: the budget of $20 is spent; resume with a higher --max-usd); it resumes after the owner answers: ${command} (drive state: ${join(l.dir(), 'state.json')})`)
    const refused = answer(l, '--lead', 'go on') // R28: the lead cannot close the cap entry
    expect([refused.status, refused.stderr]).toEqual([1, `escalate: E1 is a driver cap: only the owner answers it: ${command}\n`])
    const open = spawnSync(process.execPath, ['.saen/escalate.mjs', 'list', '--epic', EPIC, '--open'], { cwd: l.root, encoding: 'utf8', env: { ...GIT_ENV, HOME: l.base } })
    expect(open.stdout).toMatch(/^E1 open drive /)
    expect(await start(fake(l))).toBe(1)
    // the owner's later answer of the same entry lets it resume
    expect(answer(l, '--owner', 'go on').status).toBe(0)
    expect(await start(fake(l, { crash: () => true }), '--max-usd', '300')).toBe(1)
    expect(stateOf(l).capStop).toBeUndefined() // the resumed drive holds no cap stop
    expect([D.answeredBy('## E1: answered\n- Answer: 2026-12-17, the owner: "go on"\n', 'E1'), D.answeredBy('## E1: answered\n- Answer: 2026-12-17, the lead: go on\n', 'E1'),
      D.answeredBy('## E2: answered\n- Answer: 2026-12-17, the owner: "go on"\n', 'E1'), D.answeredBy('x', null)]).toEqual([true, false, false, false])
    // the owner's answer lets the resume go, with new hours
    const m = await capped()
    const answered = answer(m, '--owner', 'raise it')
    expect(answered.status, answered.stderr).toBe(0)
    const before = stateOf(m).startedAt
    await new Promise((done) => setTimeout(done, 5))
    const h = fake(m, { crash: () => true })
    expect(await start(h, '--max-usd', '300')).toBe(1) // it starts, then the fake keeper dies
    expect(h.calls.err).toEqual(['drive: the keeper died'])
    expect(stateOf(m).startedAt).not.toBe(before)
    // a resume after no cap keeps its hours
    writeFileSync(join(m.dir(), 'state.json'), JSON.stringify({ ...stateOf(m), keeper: { pid: 999_999 } }))
    const kept = stateOf(m).startedAt
    expect(await start(fake(m, { crash: () => true }))).toBe(1)
    expect(stateOf(m).startedAt).toBe(kept)
  }, 60_000)
})

describe('security M3: workflow, kit and judge files are the owner\'s push', () => {
  const build = (path) => (o, id) => (id === 'build:1.1' ? { said: (() => { mkdirSync(join(o.cwd, path, '..'), { recursive: true }); writeFileSync(join(o.cwd, path), 'x\n'); git(o.cwd, 'add', '-A'); git(o.cwd, 'commit', '-q', '-m', 'b'); return 'STATUS: done' })() } : undefined)
  it('a workflow file or a judgeFiles path in the epic ends `report ready`; nothing is pushed', async () => {
    for (const [path, settings] of [['.github/workflows/ci.yml', {}], ['scripts/gate.sh', { judgeFiles: ['scripts/*.sh'] }]]) {
      const l = lab({ settings })
      const f = fake(l, { step: build(path) })
      expect(await start(f), path).toBe(1)
      expect(stateOf(l).end).toBe(`report ready: judge files changed (${path}); the owner pushes`)
      expect(f.calls.launch.some((o) => o.file === 'git' || o.file === 'gh')).toBe(false)
    }
  }, 60_000)
  it('the gate runs judge-check.mjs changed --base <base>; its finding ends `report ready: judge files changed`', async () => {
    const l = lab()
    const f = fake(l, { step: (o, id) => (id === 'judge-check.mjs changed' ? { code: 1, text: 'M .saen/x.mjs\njudge-check: 1 judge file changed since abc: this change edits what judges it' } : undefined) })
    expect(await start(f)).toBe(1)
    expect(f.calls.launch.find((o) => o.id === 'judge-check.mjs changed').args.slice(1)).toEqual(['changed', '--base', stateOf(l).base])
    expect(stateOf(l).end).toMatch(/^report ready: judge files changed; the owner pushes \(/)
  }, 60_000)
  it('story 115.7: a story builder may edit .saen/process.json only; the rest of .saen/, the lock, .claude and .github stay denied', () => {
    const denied = (args) => args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--output-format'))
    // a gitignore-style rule as a pattern: `*` within one folder, `**` across folders
    const fits = (rule, path) => new RegExp(`^${rule.replace(/^(Edit|Write)\(|\)$/g, '').split('**').map((x) => x.split('*').map((y) => y.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*')}$`).test(path)
    const blocks = (rules, tool, path) => rules.some((r) => r.startsWith(`${tool}(`) && fits(r, path))
    for (const kind of ['build', 'fix']) {
      for (const github of [false, true]) {
        const rules = denied(D.sessionArgs(kind, 'sonnet', 'x', [], { github }))
        for (const tool of ['Edit', 'Write']) {
          expect(blocks(rules, tool, '.saen/process.json'), `${kind} ${tool}`).toBe(false)
          for (const path of ['.saen/drive.mjs', '.saen/agent-lock.mjs', '.saen/process-kit.lock.json', '.saen/hooks/x.json', '.saen/.hidden', '.claude/settings.json', '.git/config']) {
            expect(blocks(rules, tool, path), `${kind} ${tool} ${path}`).toBe(true)
          }
          expect(blocks(rules, tool, '.github/workflows/ci.yml'), `${kind} ${tool} .github`).toBe(!github)
        }
        expect(rules).toEqual(expect.arrayContaining(['Edit(~/.claude/**)', 'Write(~/.saen-kit/**)', 'Bash(git push:*)', 'Bash(git commit --no-verify:*)']))
      }
    }
    for (const kind of ['review', 'fixer', 'finalfix', 'security', 'final', 'retro', 'judge']) {
      const rules = denied(D.sessionArgs(kind, 'opus', 'x', []))
      expect(rules, kind).toEqual([...D.DENY])
      expect(blocks(rules, 'Edit', '.saen/process.json'), kind).toBe(true)
    }
    expect(D.DENY).toEqual(expect.arrayContaining(['Edit(.saen/**)', 'Write(.saen/**)']))
  })
  it('Edit and Write of .github/ are denied, unless the story\'s Files names a path there', async () => {
    expect(D.DENY).toEqual(expect.arrayContaining(['Edit(.github/**)', 'Write(.github/**)', 'Bash(git commit --no-verify:*)']))
    const denied = (args) => args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--output-format'))
    expect(denied(D.sessionArgs('build', 'sonnet', 'x', [], { github: true }))).not.toContain('Edit(.github/**)')
    const l = lab({ stories: [['1.1', 'a', 1, '\n## Files\n- `.github/workflows/ci.yml`\n'], ['1.2', 'b', 1, '\n## Files\n- `src/x.js`\n']] })
    const f = fake(l)
    await start(f, '--no-push')
    const of = (id) => denied(f.calls.launch.find((o) => o.id === id).args)
    expect([of('build:1.1').includes('Write(.github/**)'), of('build:1.2').includes('Write(.github/**)'), of('review:1.1').includes('Write(.github/**)')]).toEqual([false, true, true])
  }, 60_000)
})

// ── security L2, L4; final review Lows 3, 4, 9 ───────────────────────────────
describe('security L2, L4 and final review Lows 3, 4, 9', () => {
  it('L2: no node --check; start refuses without the command guard or with a hook entry missing', async () => {
    expect(STEPS.allowOf('build', { story: '1.1', runners: ['npx vitest run'] }).some((r) => r.startsWith('Bash(node --check'))).toBe(false)
    const l = lab()
    unlinkSync(join(l.root, '.saen', 'command-guard.mjs'))
    const f = fake(l)
    expect(await start(f)).toBe(1)
    expect(f.calls.err[0]).toMatch(/^drive: the driver needs the guard layer/)
    const m = lab()
    const g = fake(m, { step: (o, id) => (id === 'run hooks.mjs check' ? { code: 1, text: 'hooks: missing: PreToolUse Bash .saen/command-guard.mjs\n' } : undefined) })
    expect(await start(g)).toBe(1)
    expect(g.calls.err[0]).toBe('drive: the kit\'s hooks are not all on (hooks: missing: PreToolUse Bash .saen/command-guard.mjs); the owner runs node .saen/hooks.mjs add')
    expect(existsSync(m.dir())).toBe(false)
  }, 60_000)
  it('L4: a story merged into another story is not merged until the integration branch has its own merge (first parent)', async () => {
    const l = lab({ stories: [['1.1', 'a', 1], ['1.2', 'b', 1]] })
    for (const [branch, file] of [['story/1.1-a', 'a.txt'], ['story/1.2-b', 'b.txt']]) {
      git(l.root, 'checkout', '-q', '-b', branch, 'main'); writeFileSync(join(l.root, file), 'x\n'); git(l.root, 'add', '-A'); git(l.root, 'commit', '-q', '-m', file)
    }
    git(l.root, 'merge', '-q', '--no-ff', '--no-edit', 'story/1.1-a') // into story/1.2-b: "Merge branch 'story/1.1-a' into story/1.2-b"
    git(l.root, 'checkout', '-q', '-b', BRANCH, 'main')
    git(l.root, 'merge', '-q', '--no-ff', '--no-edit', 'story/1.2-b')
    const f = fake(l)
    expect(await D.main(['next', '--epic', EPIC], f.system)).toBe(0)
    expect(f.calls.out).toEqual(['next: build:1.1']) // 1.2 is merged; 1.1 only rode along inside it
  }, 60_000)
  it('Low 3: the judgement\'s cancel runs broker.mjs cancel, not release', async () => {
    const l = lab()
    const lease = '0b0b0b0b-0000-4000-8000-000000000001'
    mkdirSync(join(l.state, 'leases'), { recursive: true, mode: 0o700 })
    writeFileSync(join(l.state, 'leases', `${lease}.wait`), JSON.stringify({ id: lease, worktree: l.int, arrival: new Date().toISOString() }))
    const f = fake(l, { step: (o, id) => (id === 'build:1.1' ? { never: true } : id === 'judge' ? { said: `cancel ${lease}` } : undefined),
      crash: (calls) => calls.run.some(([, script, verb]) => String(script).endsWith('broker.mjs') && verb === 'cancel') })
    expect(await start(f)).toBe(1)
    expect(f.calls.run.filter(([, script]) => String(script).endsWith('broker.mjs')).map(([, , verb, id]) => `${verb} ${id}`)).toContain(`cancel ${lease}`)
    expect(f.calls.run.some(([, script, verb]) => String(script).endsWith('broker.mjs') && verb === 'release')).toBe(false)
  }, 60_000)
  it('Low 4: commands.worktreeSetup gets a port of its own per story; a failed setup fails the step and its worktree goes', async () => {
    const l = lab({ settings: { commands: { unitAll: 'npx vitest run', worktreeSetup: 'echo {story} {port} >> ../../ports.txt' } }, stories: [['1.1', 'a', 1], ['1.2', 'b', 1]] })
    expect(await start(fake(l), '--no-push')).toBe(0)
    const rows = readFileSync(join(l.base, 'ports.txt'), 'utf8').trim().split('\n') // F-M12: the integration worktree first, as story 1.0
    expect(rows.map((line) => line.split(' ')[0])).toEqual(['1.0', '1.1', '1.2'])
    const ports = rows.map((line) => Number(line.split(' ')[1]))
    expect(new Set(ports).size).toBe(3)
    for (const port of ports) expect(port >= 4100 && port <= 4999, String(port)).toBe(true)
    expect(stateOf(l).ports).toEqual(ports)
    const m = lab({ settings: { commands: { unitAll: 'npx vitest run', worktreeSetup: '[ {story} != 1.1 ] || exit 3' } } })
    expect(await start(fake(m), '--no-push')).toBe(1)
    expect(stateOf(m).end).toBe('stopped: step build:1.1 failed 2 times')
    expect(events(m).filter((e) => /commands\.worktreeSetup failed in .* \(exit 3\)/.test(e.why ?? ''))).toHaveLength(2)
    expect(existsSync(join(m.base, 'wt', '1.1'))).toBe(false)
    const used = [4500]
    expect([D.portOf('0'.repeat(8), used), D.portOf('0'.repeat(8), used)]).toEqual([4100, 4101])
  }, 60_000)
  it('F-M12: a setup that fails in the driver\'s integration worktree stops start, and that worktree goes', async () => {
    const m = lab({ settings: { commands: { unitAll: 'npx vitest run', worktreeSetup: 'exit 3' } } })
    const f = fake(m)
    expect(await start(f, '--no-push')).toBe(1)
    expect(f.calls.err.join('\n')).toContain(`commands.worktreeSetup failed in ${m.int} (exit 3)`)
    expect(existsSync(m.int)).toBe(false)
    expect(existsSync(join(m.dir(), 'state.json'))).toBe(false)
  }, 60_000)
  it('F-H5: an epic under the 1.9.8 rules: the push step runs no local-gate.mjs verify (refused there), post-status still', async () => {
    const commands = { unitAll: 'npx vitest run', verifyCommit: 'true', verifyPr: 'true' }
    const today = new Date().toISOString().slice(0, 10)
    const l = lab({ settings: { optIn: { localGate: true }, localGate: { lightBranches: ['story/*'] }, commands },
      files: { '.saen/process-kit.lock.json': JSON.stringify({ kitVersion: '1.9.8' }),
        [`docs/epics/${EPIC}/README.md`]: `# Epic 1\n\n## Approvals\n\n- **Ready to implement**: ${today}, the owner: "yes, ready to implement epic 1"\n` } })
    const f = fake(l)
    expect(await start(f), f.calls.err.join('\n')).toBe(0)
    expect(f.calls.launch.filter((o) => /^(local-gate|push)/.test(o.id)).map((o) => o.id)).toEqual(['push -u', 'local-gate.mjs post-status'])
  }, 60_000)
  it('Low 9: on a branch the local gate does not make light, the push runs local-gate.mjs verify first and post-status after', async () => {
    const commands = { unitAll: 'npx vitest run', verifyCommit: 'true', verifyPr: 'true' }
    for (const [light, want] of [[['story/*'], ['local-gate.mjs verify', 'push -u', 'local-gate.mjs post-status']], [['feature/epic-*'], ['push -u']]]) {
      const l = lab({ settings: { optIn: { localGate: true }, localGate: { lightBranches: light }, commands } })
      const f = fake(l)
      expect(await start(f), JSON.stringify(light)).toBe(0)
      expect(f.calls.launch.filter((o) => /^(local-gate|push)/.test(o.id)).map((o) => o.id)).toEqual(want)
    }
    expect([D.isLight('feature/epic-1-x', ['feature/epic-*']), D.isLight('feature/epic-1/x', ['feature/epic-*']), D.isLight('main', [])]).toEqual([true, false, false])
  }, 60_000)
})

// ── security L9, and the drive settings ──────────────────────────────────────
describe('opt-in.mjs: broker.stacks.oldLeases holds no `..` (security L9); drive.maxUsd and drive.maxHours', () => {
  const read = (settings) => {
    const dir = temp('kit-drive-settings-')
    git(dir, 'init', '-q')
    mkdirSync(join(dir, '.saen'))
    writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ schemaVersion: 1, ...settings }))
    return readWorkTreeSettings(dir)
  }
  it('refuses a .. part, keeps a plain path', () => {
    for (const path of ['~/x/../{stack}/lease', '/a/{stack}/../../etc/lease', '~/../{stack}']) {
      expect(read({ broker: { stacks: { oldLeases: path } } }).errors[0], path).toMatch(/^broker\.stacks\.oldLeases: must be .* no \.\. part/)
    }
    expect(read({ broker: { stacks: { oldLeases: '~/.cache/stacks/{stack}/lease' } } }).settings.broker.stacks.oldLeases).toBe('~/.cache/stacks/{stack}/lease')
  })
  it('reads the drive ceilings when set, refuses a bad one, and leaves them out when not set', () => {
    expect(read({ drive: { maxUsd: 50, maxHours: 10 } }).settings.drive).toEqual({ maxUsd: 50, maxHours: 10 })
    expect(read({}).settings.drive).toBeUndefined()
    for (const drive of [{ maxUsd: 0 }, { maxHours: 721 }, { maxUsd: 1.5 }, { budget: 1 }]) expect(read({ drive }).ok, JSON.stringify(drive)).toBe(false)
  })
})
