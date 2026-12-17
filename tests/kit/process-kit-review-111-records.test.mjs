/**
 * process-kit-review-111-records.test.mjs: the fixes of kit 1.8.5's final review, group C (records, reports, documents),
 * and of its security review S1 and S5.
 *
 * Every repo, Claude projects folder and state folder is a throwaway one; each script gets its own system or environment.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BASE_PROCESS, KIT, cleanScratch, commitAll, fullCheck, makeRepo, run, skillText, tempDir } from '../fixtures/kit/skills-harness.mjs'

afterAll(cleanScratch)

const REPO = join(KIT, '..')
const SAEN = join(KIT, 'core', '.saen')
process.env.SAEN_STATE_DIR = tempDir('kit-111c-state-')
process.env.CLAUDE_CONFIG_DIR = tempDir('kit-111c-claude-')
const load = (name, layer = 'core') => import(pathToFileURL(join(KIT, layer, '.saen', name)).href)
const COLLECT = await load('token-collect.mjs')
const HOOK = await load('agent-runs.mjs', 'guard')
const FAILURES = await load('failure-log.mjs')
const RECORDS = await load('check-records.mjs')
const LEDGER = await load('run-ledger.mjs')
const REPORT = await load('release-report.mjs')
const READY = await load('story-ready-records.mjs')

const git = (cwd, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const put = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}
const jsonl = (lines) => lines.map((l) => `${JSON.stringify(l)}\n`).join('')

// ── token-collect.mjs ────────────────────────────────────────────────────────

const EPIC = '7-demo'
const SESSION = '11111111-1111-4111-8111-111111111111'
const SECOND = '22222222-2222-4222-8222-222222222222'
const stamp = (n) => new Date(Date.UTC(2026, 11, 8, 9, 0, 0) + n * 60_000).toISOString()
const user = (n, text, at) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: stamp(n), ...at })
const reply = (n, id, at, tokens = 1) => ({ type: 'assistant', timestamp: stamp(n), ...at,
  message: { id, model: 'model-a', role: 'assistant', content: [], usage: { input_tokens: tokens, output_tokens: 0 } } })
const answer = (n, at) => ({ ...user(n, [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }], at),
  toolUseResult: { answers: { 'Ready to implement?': 'Yes' } } })

/** A repo `repo` with the epics 7-demo and 8-other, a worktree beside it, and an empty projects folder. */
function world() {
  const base = tempDir('kit-111c-')
  const root = join(base, 'repo')
  put(root, { [`docs/epics/${EPIC}/_evidence/x`]: '', 'docs/epics/8-other/_evidence/x': '' })
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'commit', '-q', '--allow-empty', '-m', 'start')
  git(root, 'worktree', 'add', '-q', '-b', 'side', join(base, 'hotfix'))
  const w = { base, root, projects: join(base, 'projects'), wt: join(base, 'hotfix'), said: '' }
  mkdirSync(w.projects)
  w.log = (folder = EPIC) => join(root, 'docs', 'epics', folder, '_evidence', 'agent-runs.jsonl')
  w.system = { ...COLLECT.SYSTEM, root, projects: w.projects, out: (t) => { w.said += t }, err: (t) => { w.said += t } }
  w.collect = (folder = EPIC) => {
    expect(COLLECT.main(['--epic', folder], w.system), w.said).toBe(0)
    return readFileSync(w.log(folder), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  }
  w.session = (id, lines, agents = []) => {
    put(w.projects, { [`f/${id}.jsonl`]: jsonl(lines) })
    for (const a of agents) {
      const at = { cwd: a.cwd ?? w.wt, gitBranch: a.branch ?? 'HEAD', isSidechain: true, agentId: a.id }
      put(w.projects, { [`f/${id}/subagents/agent-${a.id}.jsonl`]: jsonl([user(0, a.brief, at), reply(1, `m-${a.id}`, at)]),
        [`f/${id}/subagents/agent-${a.id}.meta.json`]: JSON.stringify({ agentType: a.type ?? 'general-purpose' }) })
    }
  }
  return w
}
const hookLine = (over) => ({ time: stamp(9), agentId: 'x', agentType: 'general-purpose', stage: null, model: 'old', inTokens: 99,
  outTokens: 0, cacheRead: 0, cacheWrite: 0, minutes: 0, ...over })

describe('C1: which story and epic an agent belongs to', () => {
  const placed = (agents) => {
    const w = world()
    w.session(SESSION, [user(0, 'x', { cwd: w.wt })], agents)
    const of = (folder) => Object.fromEntries(w.collect(folder).map((l) => [l.agentId, l.story ?? null]))
    return { seven: of(EPIC), eight: of('8-other') }
  }
  it('the Story line, then a story file, then the branch, then a loose id', () => {
    const { seven } = placed([
      { id: 'a1', brief: 'Story 7.1 is merged. Build docs/epics/7-demo/stories/STORY-7.2-b.md' },
      { id: 'a2', brief: 'Read STORY-7.1-a.md\nStory: 7.3' },
      { id: 'a3', brief: 'story 7.1 is merged, go on', branch: 'story/7.4-x' },
      { id: 'a4', brief: 'build story 7.5' },
      { id: 'a5', brief: 'STORY-7.1-a.md is the example, STORY-7.6-b.md is yours', branch: 'story/7.6-b' },
    ])
    expect(seven).toEqual({ a1: '7.2', a2: '7.3', a3: '7.4', a4: '7.5', a5: '7.6' })
  })
  it('a named epic folder beats a loose id of another epic; each agent is in one epic only', () => {
    const { seven, eight } = placed([
      { id: 'b1', brief: 'Plan docs/epics/7-demo. Follows story 8.3' },
      { id: 'b2', brief: 'Plan docs/epics/7-demo, as docs/epics/8-other did' },
      { id: 'b3', brief: 'story 8.3' },
    ])
    expect(seven).toEqual({ b1: null, b2: null })
    expect(eight).toEqual({ b3: '8.3' })
  })
})

describe('C2: the stage is the token hook\'s own rule', () => {
  const TYPES = ['sl-builder', 'sl-reviewer', 'sl-walker', 'sl-merger', 'general-purpose']
  const SAID = ['', 'security-review', 'design-attack', 'final-review', 'fix', 'nonsense\nStage: Walk']
  it('for every type and Stage line the collector says what the hook says, `other` for none', async () => {
    const w = world()
    const cases = TYPES.flatMap((type, i) => SAID.map((word, n) => ({ id: `s${i}${n}`, type, brief: `Story: 7.1\nStage: ${word}` })))
    w.session(SESSION, [user(0, 'x', { cwd: w.wt })], cases)
    const got = Object.fromEntries(w.collect().map((l) => [l.agentId, l.stage]))
    for (const one of cases) {
      let written = ''
      await HOOK.main([], { ...HOOK.SYSTEM, root: w.base, err: () => {}, appendFile: (_p, t) => { written = t },
        readInput: async () => JSON.stringify({ hook_event_name: 'SubagentStop', agent_id: one.id, agent_type: one.type,
          agent_transcript_path: join(w.projects, 'f', SESSION, 'subagents', `agent-${one.id}.jsonl`) }) })
      expect(got[one.id], `${one.type} ${one.brief}`).toBe(JSON.parse(written).stage ?? 'other')
    }
    expect(got.s11).toBe('security-review')
  })
})

describe('C3: a run of another epic leaves no line here', () => {
  it('drops the hook\'s line of an agent and of a session that the collector gives to another epic', () => {
    const w = world()
    const at = { cwd: w.wt, gitBranch: 'main' }
    w.session(SESSION, [{ ...user(0, 'docs/epics/8-other', at), origin: { kind: 'human' } }, reply(1, 'm', at)], [
      { id: 'c1', brief: 'Story: 8.1' }, { id: 'c2', brief: 'Story: 9.1' }, { id: 'c3', brief: 'nothing' }])
    const note = { date: '2026-12-08', story: '8.1', stage: 'build', model: 'm', tokens: 1, note: 'by hand' }
    writeFileSync(w.log(), jsonl([note, ...['c1', 'c2', 'c3'].map((agentId) => hookLine({ agentId })),
      hookLine({ agentId: SESSION, agentType: 'main' })]))
    // c2: epic 9 has no folder here, so no collection would have it; c3 belongs to no epic
    expect(w.collect().map((l) => l.agentId)).toEqual([undefined, 'c2', 'c3'])
    expect(w.collect('8-other').map((l) => l.agentId).sort()).toEqual([SESSION, 'c1'])
  })
})

describe('C11: /clear, and a session end after a collection', () => {
  it('a session with no Ready answer of its own is lead after the answer another session got', () => {
    const w = world()
    const at = { cwd: w.wt, gitBranch: 'epic/7-demo' }
    w.session(SESSION, [user(0, 'x', at), reply(1, 'a', at, 1), answer(2, at), reply(3, 'b', at, 2)])
    w.session(SECOND, [user(4, 'x', at), reply(5, 'c', at, 4)])
    expect(w.collect().map((l) => [l.agentId, l.stage, l.inTokens])).toEqual([
      [SESSION, 'plan', 1], [SESSION, 'lead', 2], [SECOND, 'lead', 4]])
  })
  it('the session end adds only what came after the collected line, also with an older mark', async () => {
    const w = world()
    const { commonDir, writeMark } = await load('usage-lines.mjs')
    const at = { cwd: w.wt, gitBranch: 'feature/epic-7-demo' }
    const lines = [user(0, 'x', at), reply(1, 'a', at, 1), user(2, 'y', at), reply(3, 'b', at, 2)]
    w.session(SESSION, lines)
    writeMark(commonDir(w.root), SESSION, stamp(1), EPIC)
    w.collect()
    w.session(SESSION, [...lines, user(4, 'z', at), reply(5, 'c', at, 4)])
    await HOOK.main([], { ...HOOK.SYSTEM, root: w.root, load, err: () => {}, readInput: async () => JSON.stringify({
      hook_event_name: 'SessionEnd', session_id: SESSION, transcript_path: join(w.projects, 'f', `${SESSION}.jsonl`) }) })
    const own = readFileSync(w.log(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.agentId === SESSION)
    expect(own.map((l) => l.inTokens)).toEqual([3, 4])
    expect(own[1].after).toBe(stamp(3))
  })
})

describe('S5: only this repo\'s worktrees count', () => {
  it('a folder beside the repo and its worktree is not this repo\'s; a removed worktree is, where the repo knows it', () => {
    const w = world()
    const beside = join(w.base, 'notes')
    mkdirSync(beside)
    const gone = join(w.base, 'gone')
    const main = (cwd) => [user(0, 'x', { cwd, gitBranch: 'epic/7-demo' }), reply(1, 'm', { cwd, gitBranch: 'epic/7-demo' })]
    const OTHER = '33333333-3333-4333-8333-333333333333'
    const GONE = '55555555-5555-4555-8555-555555555555'
    const KNOWN = '44444444-4444-4444-8444-444444444444'
    w.session(OTHER, main(beside), [{ id: 'd1', brief: 'Story: 7.1', cwd: beside }])
    w.session(GONE, main(gone)) // a removed folder beside the repo that nothing here names
    w.session(SESSION, main(join(w.wt, 'src')), [{ id: 'd2', brief: 'Story: 7.2', cwd: gone }])
    w.session(KNOWN, main(gone))
    writeFileSync(w.log('8-other'), jsonl([hookLine({ agentId: KNOWN, agentType: 'main' })]))
    expect(w.collect().map((l) => l.agentId).sort()).toEqual([SESSION, KNOWN, 'd2'])
    expect(w.said).toContain('3 logs of other repos not read')
  })
})

// ── failure-log.mjs and check-records.mjs ────────────────────────────────────

const COMMIT = 'a'.repeat(40)
function storeLab() {
  const dir = makeRepo(BASE_PROCESS)
  put(dir, { 'docs/epics/12-x/README.md': '#\n' })
  const lab = { dir, state: tempDir('kit-111c-store-'), out: '' }
  lab.system = { ...FAILURES.SYSTEM, stateDir: () => lab.state, cwd: () => dir, out: (t) => { lab.out += t }, err: (t) => { lab.out += t } }
  lab.full = (what, over = {}) => RECORDS.append({ v: 1, time: stamp(0), kind: 'full-run', story: null, epic: '12-x', commit: COMMIT,
    clean: what !== 'changed', files: [], exit: 0, signal: null, ranS: 1, lease: null, what, argv: 'b'.repeat(64), ...over }, lab.system)
  return lab
}

describe('C4: a run that proved nothing is a failure', () => {
  it('full runs that ended changed or incomplete are listed; a cut and a green one are not', async () => {
    const lab = storeLab()
    for (const what of ['pass', 'cut', 'changed', 'incomplete']) lab.full(what)
    expect(await FAILURES.main(['list', '--epic', '12-x', '--open'], lab.system)).toBe(1)
    expect(lab.out).toContain('full-run run (changed)')
    expect(lab.out).toContain('full-run run (incomplete)')
    expect(lab.out).toContain('failure-log: 2 failures, 2 without a cause')
  })
  it('a batch part that passed on a tree that was not clean is listed, with why', async () => {
    const lab = storeLab()
    const id = RECORDS.SYSTEM.repo(lab.dir).repo
    for (const clean of [true, false]) {
      LEDGER.appendLine(LEDGER.openState(lab.system), `check-records/${id}.batches.jsonl`, { v: 1, time: stamp(0), epic: '12-x', commit: COMMIT,
        base: COMMIT, part: 'units', clean, exit: 0, signal: null, ranS: 1, command: 'd'.repeat(64), checks: null, scope: 'full', prev: '0'.repeat(64) })
    }
    await FAILURES.main(['list', '--epic', '12-x'], lab.system)
    expect(lab.out).toContain('batch check, part units exited 0, tree not clean or HEAD moved')
    expect(lab.out).toContain('failure-log: 1 failures')
  })
})

// ── the examples of sl-fast-checks ───────────────────────────────────────────

describe('C5, C6: the examples in sl-fast-checks, run as they stand', () => {
  const FAST = readFileSync(join(KIT, 'skills', '.claude', 'skills', 'sl-fast-checks', 'SKILL.md'), 'utf8')
  const example = (name) => [...FAST.matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1]).find((text) => text.startsWith(`// scripts/${name}\n`))
  const passing = "require('node:test')('ok', () => {})\n"
  function app() {
    const dir = tempDir('kit-111c-app-')
    const map = tempDir('kit-111c-map-')
    put(map, { 'checks-map.json': JSON.stringify({ shared: ['package.json'], checks: { 'src/cart/': ['tests/cart.test.js'] } }) })
    put(dir, { 'package.json': '{}', 'src/cart/a.js': '1\n', 'src/new/b.js': '1\n', 'tests/cart.test.js': passing, 'tests/old.test.js': passing,
      'tests/deep/pay.test.js': passing, 'scripts/checks-for-change.mjs': example('checks-for-change.mjs'), 'scripts/run-checks.mjs': example('run-checks.mjs') })
    git(dir, 'init', '-q')
    git(dir, 'add', '-A')
    git(dir, 'commit', '-qm', 'base')
    const node = (script, env) => spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, ...env } })
    return { dir, node, ask: (files) => {
      git(dir, 'checkout', '-q', '.')
      git(dir, 'clean', '-qfd')
      put(dir, files)
      const r = node('scripts/checks-for-change.mjs', { SAEN_BASE: 'HEAD', SAEN_MAP_DIR: map })
      expect(r.status, r.stderr).toBe(0)
      return r.stdout.split('\n').filter(Boolean)
    } }
  }
  it('checksForChange: shared, documents, a test file, a known folder, an unknown file', () => {
    const { ask } = app()
    expect(ask({ 'package.json': '{ }' })).toEqual(['SHARED'])
    expect(ask({ 'package.json': '{ }', 'src/cart/a.js': '2\n' })).toEqual(['SHARED', 'tests/cart.test.js'])
    const fix = { 'src/cart/a.js': '2\n', 'tests/fix.test.js': passing, 'docs/epics/1-x/stories/STORY-1.2-y.md': '# S\n' }
    expect(ask(fix)).toEqual(['tests/cart.test.js', 'tests/fix.test.js'])
    expect(ask({ 'README.md': '#\n' })).toEqual([])
    expect(ask({ 'src/new/b.js': '2\n', 'README.md': '#\n' })).toEqual(['FULL'])
    expect(ask({ 'src/new/b.js': '2\n', 'package.json': '{ }' })).toEqual(['FULL'])
  })
  it('runChecks: FULL runs every test file, a name only that one, and a red test is red', () => {
    const { dir, node } = app()
    const go = (text) => {
      put(dir, { 'list.txt': text })
      const r = node('scripts/run-checks.mjs', { SAEN_FILES: join(dir, 'list.txt') })
      return { status: r.status, ran: Number(/(?:#|ℹ) pass (\d+)/.exec(r.stdout)?.[1]) }
    }
    expect(go('FULL\n')).toEqual({ status: 0, ran: 3 })
    expect(go('tests/cart.test.js\n')).toEqual({ status: 0, ran: 1 })
    put(dir, { 'tests/deep/pay.test.js': "require('node:test')('no', () => { throw new Error('x') })\n" })
    expect(go('FULL\n').status).toBe(1)
  })
})

// ── the review skills ────────────────────────────────────────────────────────

describe('C8: the review skills read the full run\'s record before they run anything', () => {
  /** sl-final-PR-check's full-check block in a repo with commands.unitAll, check-gate.mjs and full-check.mjs as stubs. */
  function final(lines, code, env = { EPIC: '12-x' }) {
    const settings = { ...BASE_PROCESS, layers: ['core', 'skills'], commands: { ...BASE_PROCESS.commands, unitAll: 'echo UNITS' } }
    const repo = makeRepo(settings)
    put(repo, { '.saen/check-gate.mjs': `console.log(${JSON.stringify(lines)})\nprocess.exitCode = ${code}\n`,
      '.saen/full-check.mjs': "console.log('FULL-CHECK ' + process.argv.slice(2).join(' '))\n" })
    commitAll(repo)
    const r = run(repo, fullCheck('sl-final-PR-check'), env)
    expect(r.stdout).not.toContain('VERIFY_PR_RAN')
    return r
  }
  const OTHERS = ['checks: no fail-before run of tests/a.test.js: run node .saen/fail-before.mjs run --epic 12-x -- <command>',
    'checks: tests/b.test.js passed on the base', 'checks: the unit tests are not green on aaaaaaaaaaaa (units: no record)']
  it('a covered commit starts nothing, whatever other checks are open', () => {
    for (const [lines, code] of [['', 0], [OTHERS.join('\n'), 1]]) {
      const r = final(lines, code)
      expect(r.status, r.stderr).toBe(0)
      expect(r.stdout).toContain('its record covers')
      expect(r.stdout).not.toContain('FULL-CHECK')
    }
  })
  it('no full run: the PR rule\'s start and wait, never commands.verifyPr by hand', () => {
    const r = final([...OTHERS, 'checks: no full run covering aaaaaaaaaaaa (node .saen/full-check.mjs start)'].join('\n'), 1, { EPIC: '12-x', PORT: '3001' })
    expect(r.stdout).toContain('FULL-CHECK start --epic 12-x --port 3001\nFULL-CHECK wait\nfull check exit: 0')
    expect(r.status).toBe(0)
  })
  it('a red run, a cut file, a gap or a record that cannot be read: printed, exit 1, nothing started', () => {
    for (const line of ['checks: the full run on aaaaaaaaaaaa is fail', 'checks: cut file not cleared: tests/a.test.js',
      'checks: no passing re-run continues the chain from aaaaaaaaaaaa to bbbbbbbbbbbb: run the full check', 'checks: check records cannot be read: x']) {
      const r = final(line, 1)
      expect(r.status, line).toBe(1)
      expect(r.stdout).toContain(line)
      expect(r.stdout).not.toContain('FULL-CHECK')
    }
  })
  it('settings in error, and no epic folder, stop it', () => {
    expect(final('', 3).status).toBe(3)
    const none = final('', 0, {})
    expect(none.status).toBe(1)
    expect(none.stderr).toContain('STOP: set EPIC')
  })
  it.each([['sl-pr-review', '1. **Baseline on the base branch.**'], ['sl-epic-review', '**`PR#<n>` mode.** Start from a clean tree']])('%s reads the record before the checkout, and never for changed settings', (name, after) => {
    const text = skillText(name)
    const at = text.indexOf('**The record first.**')
    expect(at).toBeGreaterThan(0)
    expect(at).toBeLessThan(text.indexOf(after))
    const said = text.slice(at, text.indexOf(after)).replace(/\s+/g, ' ')
    for (const s of ['node .saen/check-records.mjs list --kind full-run', '`headRefOid`', '`result pass`', 'changes `.saen/process.json`, it does not count']) expect(said).toContain(s)
  })
  it('check-records.mjs list says a full run\'s result', () => {
    const lab = storeLab()
    for (const what of ['pass', 'cut', 'incomplete']) lab.full(what)
    const r = spawnSync(process.execPath, [join(SAEN, 'check-records.mjs'), 'list', '--kind', 'full-run'], { cwd: lab.dir, encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: lab.state, SAEN_STATE_DIR: lab.state } })
    expect(r.stdout.match(/clean result \w+ skips/g), r.stderr).toEqual(['clean result pass skips', 'clean result cut skips', 'clean result incomplete skips'])
  })
})

// ── the reports ──────────────────────────────────────────────────────────────

describe('C9: a fix line with its commit in backticks is in the report', () => {
  it('reads both forms', () => {
    const root = tempDir('kit-111c-fix-')
    put(root, { 'docs/epics/12-x/stories/STORY-12.1-a.md': '**Fixes batch check**: `abcdef012345`\n', 'docs/epics/12-x/stories/STORY-12.2-b.md': '**Fixes full run**: abcdef012345\n' })
    expect(READY.fixStories(root, '12-x')).toEqual([{ story: '12.1', kind: 'batch check', commit: 'abcdef012345' }, { story: '12.2', kind: 'full run', commit: 'abcdef012345' }])
  })
})

describe('S1: each test listed as made stricter needs an answered row', () => {
  const LONG = `tests/${'long-'.repeat(25)}`
  const listOf = (...paths) => JSON.stringify({ v: 1, tests: paths.map((path) => ({ path, story: '12.1', reason: 'one more case' })) })
  const FILE = 'docs/epics/12-x/stricter-tests.json'
  async function lab(...paths) {
    const root = makeRepo({ ...BASE_PROCESS, checks: { pr: false } })
    put(root, { 'docs/epics/12-x/README.md': '#\n', [FILE]: listOf(...paths),
      'docs/epics/_release-report-template.md': readFileSync(join(KIT, 'core', 'docs', 'epics', '_release-report-template.md'), 'utf8') })
    commitAll(root)
    const text = []
    const system = { ...REPORT.SYSTEM, cwd: () => root, home: () => root, collect: () => ({ ok: true }), out: (t) => text.push(t), err: () => {} }
    await REPORT.main(['--version', '1.9.0', '--epic', '12-x'], system)
    const path = join(root, 'docs', 'releases', '1.9.0.md')
    // the owner answers every row that is there
    writeFileSync(path, readFileSync(path, 'utf8').replace(/\|  \|$/gm, '| approve |'))
    const commit = (files = {}) => (put(root, files), commitAll(root))
    commit()
    const open = async () => {
      text.length = 0
      await REPORT.main(['check', '--version', '1.9.0', '--epic', '12-x'], system)
      return text.join('').split('\n').filter((l) => /stricter/.test(l))
    }
    return { root, system, commit, open }
  }
  it('answered rows pass, also for two long paths; an entry added after the report is refused', async () => {
    const l = await lab(`${LONG}a.test.mjs`, 'tests/a|b.test.mjs')
    expect(await l.open()).toEqual([])
    l.commit({ [FILE]: listOf(`${LONG}a.test.mjs`, `${LONG}b.test.mjs`, 'tests/c.test.mjs') })
    const lines = await l.open()
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain(`no owner answer for the test made stricter ${LONG}b.test.mjs`)
    expect(lines[1]).toContain('tests/c.test.mjs')
  })
  it('a list that cannot be read refuses', async () => {
    const l = await lab('tests/a.test.mjs')
    l.commit({ [FILE]: '{ not json' })
    expect(await l.open()).toEqual(['release-report: 12-x: stricter-tests.json: it is not JSON'])
  })
  it('with --head: the report and the list of the branch\'s own commit', async () => {
    const l = await lab('tests/a.test.mjs')
    git(l.root, 'branch', '-M', 'main')
    git(l.root, 'switch', '-qc', 'feature/epic-12-x')
    const gate = () => REPORT.prGate(l.system, { cwd: l.root, branch: 'feature/epic-12-x' }).lines.filter((line) => /stricter/.test(line))
    expect(gate()).toEqual([])
    l.commit({ [FILE]: listOf('tests/a.test.mjs', 'tests/c.test.mjs') })
    git(l.root, 'switch', '-q', 'main') // the work tree and HEAD hold the old list
    expect(gate()).toHaveLength(1)
    expect(gate()[0]).toContain('tests/c.test.mjs')
  })
})

// ── the documents ────────────────────────────────────────────────────────────

describe('C7, C10: the documents say what the scripts do', () => {
  const doc = (...path) => readFileSync(join(REPO, ...path), 'utf8').replace(/\s+/g, ' ')
  const SETTINGS = doc('kit', 'core', 'docs', 'workflow', 'settings.md')
  const FINISH = doc('kit', 'core', 'docs', 'workflow', 'finish-and-release.md')
  const BUILD = doc('kit', 'core', 'docs', 'workflow', 'build.md')
  const REFERENCE = doc('docs', 'reference.md')
  const PAGE = doc('docs', 'how-sl-kit-works.html')
  it('no text but the PR rule says what a red full run needs', () => {
    expect(SETTINGS).not.toContain('Only a green full run starts a chain')
    expect(REFERENCE).not.toContain('a red one starts no chain')
    expect(PAGE).not.toContain('the full run was red: run it again')
    expect(PAGE).not.toContain('or a green one plus an unbroken chain')
    expect(SETTINGS.split('| `checks.pr` |')[1].split('| `checks.testFiles` |')[0]).toContain('"The PR\'s checks"')
    expect(REFERENCE.split('**Fixes after a full run.**')[1].slice(0, 300)).toContain('"The PR\'s checks"')
  })
  it('add has --epic; only sync names unset settings; the full run waits; the collector is a step of its own', () => {
    expect(FINISH).toContain('`node .saen/failure-log.mjs add --epic <folder> --what "High: ..."`')
    expect(REFERENCE).not.toContain('`add --what')
    expect(SETTINGS).not.toContain('sync and each check name the settings')
    expect(REFERENCE).not.toContain('at sync and at each check')
    expect(FINISH).not.toContain('refused with room for fewer')
    expect(FINISH).toContain('It waits until there is room for 6 shards')
    expect(REFERENCE).not.toContain('or with room for fewer than')
    expect(REFERENCE).toContain('no check runs it')
  })
  it('a fix story has a new file, and fix stories build side by side during a red batch', () => {
    // kit 1.9.2 (story 113.1, DW-3 and DW-4): the one-at-a-time hold is gone; fix stories build side by side
    expect(BUILD).toContain('Fix stories (new since the red commit, with `**Fixes batch check**: <first 12 of that>`) are built side by side and merged first')
    expect(FINISH).toContain('in a story file that is new since that commit')
  })
})
