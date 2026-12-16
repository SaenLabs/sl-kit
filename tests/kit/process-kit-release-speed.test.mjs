/**
 * process-kit-release-speed.test.mjs: story 112.24 (kit 1.9.0), the release report's speed table (`release-speed.mjs`),
 * its brief changes (R76), its lines tied to no epic (R100) and `check-gate.mjs pr`'s mockup call.
 *
 * DW-0 to DW-13. The measures run on made sources; the readers and the report run on a temporary git repo with a story
 * branch merged and deleted, and a state folder of its own. An empty home, so no real git config or session is read.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core')
const TEMPLATE = readFileSync(join(CORE, 'docs', 'epics', '_release-report-template.md'), 'utf8')
const FIXTURE = readFileSync(join(REPO, 'tests', 'fixtures', 'attention', 'queue-idle.jsonl'), 'utf8')
const S = await import(join(CORE, '.saen', 'release-speed.mjs'))
const RR = await import(join(CORE, '.saen', 'release-report.mjs'))
const { repoOf } = await import(join(CORE, '.saen', 'broker-log.mjs'))

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-speed-')))
  scratch.push(d)
  return d
}
const HOME = temp()
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' }
const at = (time) => ({ GIT_COMMITTER_DATE: time, GIT_AUTHOR_DATE: time })
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const r = spawnSync('git', [...who, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}
function write(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true, mode: 0o700 })
    writeFileSync(join(root, path), text, { mode: 0o600 })
  }
}
function commit(root, files, time) {
  write(root, files)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'change'], at(time))
}
const jsonl = (...lines) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n'

const row = (sources, measure) => S.speedTable({ template: TEMPLATE, ...sources }).find((r) => r.measure === measure)
const [HOURS, STARTS, WAIT, IDLE, FIX, GUARD, SHARE, CACHE] = S.MEASURES
const T = (hhmm) => `2026-12-10T${hhmm}:00.000Z`

describe('DW-1 and DW-9: one row per measure, baselines from the template', () => {
  it('eight rows; a missing source is null with why and not met', () => {
    const rows = S.speedTable({ template: TEMPLATE })
    expect(rows.map((r) => r.measure)).toEqual(S.MEASURES)
    for (const r of rows) {
      expect(r, r.measure).toMatchObject({ value: null, met: false })
      expect(r.why, r.measure).toBeTruthy()
      expect(r.source).toBeTruthy()
    }
    expect(rows[0]).toMatchObject({ baseline: 'about 3', target: '1.5 or less' })
  })
  it('a template without them says so and nothing is met', () => {
    const rows = S.speedTable({ template: '# x', watched: true })
    expect(rows.every((r) => r.baseline === 'not in template' && !r.met)).toBe(true)
  })
})

describe('the measures', () => {
  it('DW-2: hours of the window over the stories merged, one decimal', () => {
    const window = { since: Date.parse(T('00:00')), until: Date.parse(T('10:00')) }
    expect(row({ window, merged: ['1.1', '1.2', '1.3'] }, HOURS)).toMatchObject({ value: 3.3, met: false })
    expect(row({ window, merged: [] }, HOURS).value).toBeNull()
  })
  it('DW-3: full-run starts over green ones', () => {
    const run = (what) => ({ what, clean: true })
    expect(row({ fullRuns: [run('fail'), run('pass'), run('pass'), run('cut')] }, STARTS)).toMatchObject({ value: 2, met: true })
    expect(row({ fullRuns: [run('fail'), run('cut')] }, STARTS)).toMatchObject({ value: '2 starts, no green', met: false })
  })
  it('DW-4: the mean wait per run and the wait per resource name', () => {
    const g = (lease, waitedS) => ({ type: 'grant', lease, waitedS, what: 'x' })
    const w = (lease, reason) => ({ type: 'wait', lease, reason, what: 'x' })
    const events = [
      w('a', "test-db held by builder 'B'"), g('a', 100), w('b', 'stack: 1 of 1 busy; one more needs 2 GB, 1 GB free'), g('b', 60),
      w('c', '3 CPUs / 0.0 GB short'), g('c', 20), w('d', '0 CPUs / 1.5 GB short'), g('d', 10), w('e', "behind builder 'B'"), g('e', 5), g('f', 0),
    ]
    expect(row({ events }, WAIT)).toMatchObject({ value: 32.5, met: true })
    expect(S.waitsByName(events).map((r) => [r.name, r.waitedS])).toEqual(
      [['test-db', 100], ['stack', 60], ['CPUs', 20], ['memory', 10], ['other', 5]])
  })
  it('DW-5: the sum of the queue-idle deltas; 0 with a watchman pass, not measured without', () => {
    const lines = FIXTURE.trim().split('\n').map((l) => JSON.parse(l))
    expect(row({ queueIdle: lines, watched: true }, IDLE)).toMatchObject({ value: 40, met: false })
    expect(row({ queueIdle: [], watched: true }, IDLE)).toMatchObject({ value: 0, met: true })
    expect(row({ queueIdle: [], watched: false }, IDLE)).toMatchObject({ value: null, met: false })
  })
  it('DW-6: from the last merge to the first all-green commit; the mean; never 0 for no data', () => {
    const l = (commit, time, part, exit) => ({ commit, time: T(time), part, exit, clean: true, signal: null })
    const batch = (name, lines) => ({ name, at: Date.parse(T('10:00')), parts: ['units', 'screens'], lines })
    const red = batch('batch 2', [l('a', '10:05', 'units', 1)])
    const green = batch('batch 1', [l('a', '10:10', 'units', 0), l('a', '10:10', 'screens', 1), l('b', '10:20', 'screens', 0), l('b', '10:30', 'units', 0)])
    expect(row({ batchMerges: [green] }, FIX)).toMatchObject({ value: 30, met: true, detail: 'batch 1: 30' })
    expect(row({ batchMerges: [green, red] }, FIX)).toMatchObject({ value: 30, met: false })
    expect(row({ batchMerges: [red, batch('batch 3', [])] }, FIX)).toMatchObject({ value: null, met: false, why: expect.stringContaining('outside') })
    expect(row({ batchMerges: [batch('batch 4', [l('a', '09:00', 'units', 0), l('a', '09:00', 'screens', 0)])] }, FIX).why).toContain('clock')
    expect(row({ batchMerges: 'the merges could not be read from git' }, FIX)).toMatchObject({ value: null, why: 'the merges could not be read from git' })
  })
  it('DW-7: two refusals of one guard and key with no pass between, up to the next pass', () => {
    const refusal = (time, key, guard = 'command-guard') => ({ time: T(time), guard, key })
    const pass = (time, guard = 'command-guard', verdict = 'pass') => ({ time: T(time), guard, verdict })
    const refusals = [refusal('10:00', 'k'), refusal('10:05', 'k'), refusal('11:00', 'k'), refusal('11:10', 'other')]
    const timings = [pass('10:02', 'pair-guard'), pass('10:30'), pass('10:40', 'command-guard', 'refused'), pass('11:30')]
    expect(row({ refusals, timings }, GUARD)).toMatchObject({ value: 30, met: false })
    expect(row({ refusals: [refusal('10:00', 'k')], timings: [pass('10:30')] }, GUARD)).toMatchObject({ value: 0, met: true })
  })
  it('DW-8: build and fix share of agent minutes; cache read per build story by model', () => {
    const line = (stage, model, minutes, cacheRead, story, agentType = 'sl-builder') => ({ stage, model, minutes, cacheRead, story, agentType })
    const tokens = [
      line('build', 'claude-sonnet-5', 30, 20e6, '1.1'), line('build', 'claude-sonnet-5', 10, 10e6, '1.2'),
      line('fix', 'claude-opus-5', 10, 5e6, '1.1'), line('final-review', 'claude-fable', 50, 9e6, '1.1'),
      line('lead', 'claude-opus-5', 500, 1, null, 'main'),
    ]
    expect(row({ tokens }, SHARE)).toMatchObject({ value: 50, met: true })
    expect(row({ tokens }, CACHE)).toMatchObject({ value: '15M sonnet', met: true })
  })
})

const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const SESSION = 'ccccccc1-0000-4000-8000-000000000001'
const STORY = '# Story 12.1: a\n\n## Screens and flow\n\n- [x](../_evidence/mockups/a.png)\n\n## Done When\n'
const BRIEF = '# Brief\n\n## Notes\n\nfirst words\n\n### In scope\n\n- one\n\n### Out of scope\n\n- two\n'
const agent = (id, story, extra = {}) => ({
  time: T('10:00'), agentId: id, agentType: 'sl-builder', stage: 'build', story, model: 'claude-sonnet-5', inTokens: 1, outTokens: 1,
  cacheRead: 2e6, cacheWrite: 1, minutes: 10, ...extra,
})

/** A repo with the Plan answer, two story branches merged and deleted, and its state folder. */
async function repo() {
  const { briefHash } = await import(join(CORE, '.saen', 'approvals.mjs'))
  const root = join(temp(), 'repo')
  const state = temp()
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  const readme = `# Epic 12\n\n## Approvals\n\n- **Plan approved**: 2026-12-05, the owner: "plan approved" (brief ${briefHash(BRIEF)}) (session ${SESSION})\n- **UI approved**: 2026-12-05, the owner: "the screens are approved" (session ${SESSION})\n`
  commit(root, {
    'docs/epics/_release-report-template.md': TEMPLATE,
    '.saen/process.json': JSON.stringify({ schemaVersion: 1, approvals: { since: '2026-12-01' } }),
    [`${EPIC}/README.md`]: readme, [`${EPIC}/BRIEF.md`]: BRIEF, [`${EPIC}/stories/STORY-12.1-a.md`]: STORY,
    [`${EPIC}/_evidence/mockups/a.png`]: 'A',
  }, '2026-12-05T12:00:00Z')
  const log = join(HOME, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), `${SESSION}.jsonl`)
  const answer = (words) => ({ type: 'user', origin: { kind: 'human' }, timestamp: '2026-12-05T12:01:00.000Z', message: { role: 'user', content: words } })
  write('/', { [log.slice(1)]: jsonl(answer('plan approved'), answer('the screens are approved')) })
  for (const [id, start, end] of [['12.1', '09:00', '11:00'], ['12.2', '12:00', '13:00']]) {
    git(root, ['switch', '-q', '-c', `story/${id}-x`])
    commit(root, { [`${id}.txt`]: id }, T(start))
    git(root, ['switch', '-q', 'main'])
    git(root, ['merge', '-q', '--no-ff', '-m', `merge(${id}): x`, `story/${id}-x`], at(T(end)))
    git(root, ['branch', '-q', '-D', `story/${id}-x`])
  }
  commit(root, { [`${EPIC}/BRIEF.md`]: BRIEF.replace('first words', 'other words') }, T('13:30'))
  const id = repoOf(root).repo
  const grant = (lease, what, waitedS, who = id, time = T('10:00')) => ({ time, type: 'grant', lease, what, waitedS, repo: who })
  write(state, {
    'leases/events.jsonl': jsonl(grant('1', '12.1-tests', 100), grant('2', '12.2-tests', 20), grant('3', 'x', 9999, 'other-repo'), grant('4', 'x', 9999, id, '2026-12-01T00:00:00Z')),
    [`check-records/attention/${id}/${FOLDER}.jsonl`]: FIXTURE,
    'guard-refusals.jsonl': jsonl(
      { time: T('10:00'), repo: root, guard: 'command-guard', key: 'k' },
      { time: T('10:05'), repo: join(dirname(root), 'elsewhere', 'z'), guard: 'command-guard', key: 'k' },
      { time: T('10:10'), repo: root, guard: 'command-guard', key: 'k' }),
    'guard-timing.jsonl': jsonl({ time: T('10:20'), repo: root, guard: 'command-guard', verdict: 'pass' }),
  })
  write(root, {
    [`${EPIC}/_evidence/agent-runs.jsonl`]: jsonl(agent('a', '12.1'), agent('b', '12.2', { cacheRead: 4e6 }),
      agent('hook', '12.1', { branch: 'story/12.1-x', cacheRead: 900e6 })),
    '.git/saen/agent-runs.jsonl': jsonl(agent('f', undefined, { epic: null, branch: 'fix-a11y', minutes: 7 })),
  })
  return { root, state }
}
const systemOf = ({ root, state }, out = [], err = []) => ({
  ...RR.SYSTEM, cwd: () => root, home: () => HOME, stateDir: () => state, now: () => Date.parse(T('14:00')),
  out: (t) => out.push(t), err: (t) => err.push(t), runGh: () => ({ missing: true, code: null, stdout: '', stderr: '' }),
  approvals: { home: () => HOME, env: () => undefined }, collect: undefined,
})
async function report(made, more = []) {
  const [out, err] = [[], []]
  const code = await RR.main(['--version', '1.9.0', '--epic', FOLDER, '--print', ...more], systemOf(made, out, err))
  expect(code, err.join('')).toBe(0)
  return out.join('')
}
const part = (text, heading) => {
  const from = text.indexOf(`\n${heading}\n`)
  const next = text.indexOf('\n## ', from + 2)
  return text.slice(from, next === -1 ? undefined : next)
}

describe('the report', () => {
  it('DW-0, DW-10: the window, the table from the logs, the met count and the waits', async () => {
    const speed = part(await report(await repo()), '## Speed')
    expect(speed).toContain(`Window: ${T('09:00')} to ${T('14:00')}.`)
    expect(speed).toContain('| Calendar hours per story | about 3 | 1.5 or less | 2.5 | no |')
    expect(speed).toContain('| Mean broker wait per run | 200 s | 60 s or less | 60 | yes |')
    expect(speed).toContain('| Minutes queued with 8+ CPUs idle | not measured (7 h once) | 0 | 40 | no |')
    expect(speed).toContain('| Building stopped by a guard | 5 h 20 min | 0 | 20 | no |')
    expect(speed).toContain('| Cache read per build story | 23M Sonnet, 44M Opus | no worse | 3M sonnet | yes |')
    expect(speed).toContain('| Full-run starts per green | 6.3 | 2 or less | not measured (no full-run record) | no |')
    expect(speed).toContain('3 of 8 met')
  })
  it('DW-0: --since and --until bound every measure', async () => {
    const speed = part(await report(await repo(), ['--since', T('11:30'), '--until', T('13:45')]), '## Speed')
    expect(speed).toContain(`Window: ${T('11:30')} to ${T('13:45')}.`)
    expect(speed).toContain('| Mean broker wait per run | 200 s | 60 s or less | not measured (no broker grant in the window) | no |')
  })
  it('DW-12: --split prints the listed stories and the rest', async () => {
    const speed = part(await report(await repo(), ['--split', '12.1']), '## Speed')
    const [listed, rest] = speed.split('### The rest')
    expect(listed).toContain('### Listed stories (12.1)')
    expect(listed).toContain('| 60 s or less | 100 | no |')
    expect(listed).toContain('| no worse | 2M sonnet | yes |')
    expect(rest).toContain('| 60 s or less | 20 | yes |')
    expect(rest).toContain('| no worse | 4M sonnet | yes |')
  })
  it('R100: the lines tied to no epic, with their totals', async () => {
    const speed = part(await report(await repo()), '## Speed')
    expect(speed).toContain('### Not tied to an epic')
    expect(speed).toContain('| fix-a11y | sl-builder | claude-sonnet-5 | 3 | 2000000 | 7 |')
    expect(speed).toContain('| **Total** | 1 lines |  | 3 | 2000000 | 7 |')
  })
  it('DW-13: a brief change that needed no new yes is listed, before and after, after the mockups', async () => {
    const out = await report(await repo())
    expect(out.indexOf('## Brief changes after the plan')).toBeGreaterThan(out.indexOf('## Mockups changed after approval'))
    const brief = part(out, '## Brief changes after the plan')
    expect(brief).toContain('- before: first words')
    expect(brief).toContain('- after: other words')
    expect(brief).not.toContain('- one')
  })
  it('DW-10: a template without the headings still gets both sections', () => {
    const out = S.withSpeed('# R\n', { brief: 'B', speed: 'T' })
    expect(out).toContain('## Brief changes after the plan\n\nB\n')
    expect(out).toContain('## Speed\n\nT\n')
  })
  it('DW-10: the size limits', () => {
    const lines = (name) => readFileSync(join(CORE, '.saen', name), 'utf8').split('\n').length - 1
    expect(lines('release-speed.mjs')).toBeLessThan(500)
    expect(lines('release-report.mjs')).toBeLessThanOrEqual(1964 + 30)
    expect(lines('check-gate.mjs')).toBeLessThanOrEqual(489)
  })
})

describe('story 112.37: the fix time from git merges and batch records', () => {
  const day = (hhmm, date = '10') => `2026-12-${date}T${hhmm}:00.000Z`
  /** Batches 24 (two stories) and 25 of a made-up epic; batch 26's gate ran outside the batch check. */
  async function lab({ subject = (id) => `merge(${id}): x`, afterGreen, atEnd, owed, fullRun } = {}) {
    const R = await import(join(CORE, '.saen', 'check-records.mjs'))
    const B = await import(join(CORE, '.saen', 'batch-records.mjs'))
    const root = join(temp(), 'repo')
    const state = temp()
    mkdirSync(root)
    git(root, ['init', '-q', '-b', 'main'])
    const story = (id, batch) => [`docs/epics/7-made-up/stories/STORY-${id}-x.md`, `# Story ${id}\n\n**Batch**: ${batch}\n`]
    commit(root, Object.fromEntries([story('7.1', 24), story('7.2', 24), story('7.3', 25), story('7.4', 26), story('7.5', 27)]), day('01:00'))
    const system = { ...B.SYSTEM, cwd: () => root, stateDir: () => state }
    const head = () => spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', env: ENV }).stdout.trim()
    const merge = (id, time) => {
      git(root, ['switch', '-q', '-c', `story/${id}-x`])
      commit(root, { [`${id}.txt`]: id }, time)
      git(root, ['switch', '-q', 'main'])
      git(root, ['merge', '-q', '--no-ff', '-m', subject(id), `story/${id}-x`], at(time))
    }
    const check = (time, exit, base, part = 'units') => B.appendPart({
      v: 1, time, epic: '7-made-up', commit: head(), base, part, clean: true, exit, signal: null, ranS: 1,
      command: '0'.repeat(64), checks: null, scope: 'full',
    }, system)
    merge('7.1', day('02:00'))
    merge('7.2', day('03:00'))
    check(day('03:20'), 1, head())
    commit(root, { 'fix.txt': '1' }, day('05:00'))
    check(day('05:30'), 1, head())
    commit(root, { 'fix.txt': '2' }, day('06:00'))
    check(day('06:15'), 0, head())
    if (owed) {
      B.appendPart({
        v: 1, time: day('06:15'), epic: '7-made-up', commit: head(), base: head(), part: 'screens', clean: true, exit: 0,
        signal: null, ranS: 1, command: '0'.repeat(64), checks: null, scope: 'full', owed: 1,
      }, system)
    }
    if (afterGreen) commit(root, { [afterGreen]: 'x' }, day('06:30'))
    merge('7.3', day('07:00'))
    check(day('07:10'), 1, head())
    commit(root, { 'fix.txt': '3' }, day('13:00'))
    check(day('14:07'), 0, head())
    merge('7.4', day('15:00'))
    merge('7.5', day('16:00'))
    check(day('16:05'), 0, head())
    if (atEnd) commit(root, { [atEnd]: 'x' }, day('17:00'))
    if (fullRun) {
      R.append({
        v: 1, time: day('18:00'), kind: 'full-run', story: null, epic: '7-made-up', commit: head(), clean: true,
        files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'pass', argv: '0'.repeat(64),
      }, system)
    }
    return { root, state }
  }
  const load = async (made) => S.loadSources(made.root, ['7-made-up'], {
    since: Date.parse(day('00:00')), until: Date.parse(day('23:00')), template: TEMPLATE,
    system: { home: () => HOME, stateDir: () => made.state },
  })

  it('DW-1 to DW-4: 195 and 427 from the last merge, several bases one batch, a gate outside not measured', async () => {
    const found = row(await load(await lab()), FIX)
    expect(found.detail).toContain('batch 24: 195; batch 25: 427; batch 26: not measured, no batch check after its last merge')
    expect(found.detail).toContain('batch 27: 5')
    expect(found).toMatchObject({ value: 209, met: false })
  })
  it('a merge subject that names STORY-<id> is read', async () => {
    const found = row(await load(await lab({ subject: (id) => `merge: STORY-${id} into the epic` })), FIX)
    expect(found).toMatchObject({ value: 209 })
    expect(found.detail).toContain('batch 24: 195')
  })
  it('DW-2: code changed after the green check and before the next batch is not measured; docs alone are not code', async () => {
    const outside = row(await load(await lab({ afterGreen: 'app.mjs' })), FIX)
    expect(outside.detail).toContain('batch 24: not measured, code changed after its first green batch check')
    expect(outside.detail).toContain('batch 25: 427')
    const notes = row(await load(await lab({ afterGreen: 'docs/epics/7-made-up/STATUS.md' })), FIX)
    expect(notes.detail).toContain('batch 24: 195')
  })
  it('the last batch is not exempt: code changed after its green check is not measured', async () => {
    const found = row(await load(await lab({ atEnd: 'app.mjs' })), FIX)
    expect(found.detail).toContain('batch 27: not measured, code changed after its first green batch check')
  })
  it('open owed checks are not green yet, until a passing full run covers them', async () => {
    const open = row(await load(await lab({ owed: true })), FIX)
    expect(open.detail).toContain('batch 24: not measured, not green yet: owed checks')
    const covered = row(await load(await lab({ owed: true, fullRun: true })), FIX)
    expect(covered.detail).toContain('batch 24: 195')
  })
  it('DW-2: merges that cannot be read are not measured', async () => {
    const root = temp()
    git(root, ['init', '-q', '-b', 'main'])
    const found = row(await load({ root, state: temp() }), FIX)
    expect(found).toMatchObject({ value: null, why: 'the merges could not be read from git' })
  })
})

describe('DW-11: check-gate pr checks the report\'s mockup list', () => {
  // the gate reads session logs under os.userInfo()'s home, which HOME does not move: the child's is the test's
  const preload = join(HOME, 'home.mjs')
  writeFileSync(preload, `import os from 'node:os'\nimport { syncBuiltinESMExports } from 'node:module'\nconst real = os.userInfo\nos.userInfo = (...a) => ({ ...real(...a), homedir: ${JSON.stringify(HOME)} })\nsyncBuiltinESMExports()\n`)
  const run = (made) => spawnSync(process.execPath, ['--import', preload, join(CORE, '.saen', 'check-gate.mjs'), 'pr', '--epic', FOLDER],
    { cwd: made.root, encoding: 'utf8', env: { ...ENV, SAEN_STATE_DIR: made.state } })
  const refusal = /refused: the PR report's changed-mockup list differs at [0-9a-f]{12}: _evidence\/mockups\/a\.png \(missing\)/

  it('a mockup changed after the report was written is refused; a report that lists it is not', async () => {
    const made = await repo()
    commit(made.root, { 'docs/releases/1.9.0.md': await report(made) }, T('13:40'))
    commit(made.root, { [`${EPIC}/_evidence/mockups/a.png`]: 'A2' }, T('13:45'))
    const stale = run(made)
    expect(stale.stdout).toMatch(refusal)
    expect(stale.status).toBe(1)
    commit(made.root, { 'docs/releases/1.9.0.md': await report(made) }, T('13:50'))
    expect(run(made).stdout).not.toContain('changed-mockup list')
  })
  it('the call is in one place', () => {
    const gate = readFileSync(join(CORE, '.saen', 'check-gate.mjs'), 'utf8')
    expect(gate.split('.prMockups(')).toHaveLength(2)
    expect(readFileSync(join(CORE, '.saen', 'release-speed.mjs'), 'utf8').split('return prMockupCheck(')).toHaveLength(2)
  })
})
