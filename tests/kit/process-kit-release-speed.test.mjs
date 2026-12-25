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
    expect(lines('check-gate.mjs')).toBeLessThanOrEqual(494) // 119.3: epic PR rules import (R20)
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

// ── story 113.8 (kit 1.9.2): the per-batch view and the replay of two batches under the new rules ──────────────────
// Imported here, not at the top, so that the tests above still run on a kit without the file (the fail-before base).
const B = await import(join(CORE, '.saen', 'release-batches.mjs')).catch(() => null)
const Z = (hhmm, date = '16') => Date.parse(`2026-12-${date}T${hhmm}:00.000Z`)

describe('story 113.8 DW-1: the per-batch view', () => {
  const line = (time, exit) => ({ commit: 'c', time: new Date(time).toISOString(), part: 'units', exit, clean: true, signal: null })
  /** Two made-up batches: 25 is built while 24 is red; their runs, stops and watchman lines. */
  const made = () => ({
    window: { since: Z('00:00'), until: Z('23:00') },
    batchMerges: [
      { name: 'batch 24', at: Z('02:00'), from: Z('01:00'), stories: [{ id: '7.1', at: Z('01:00') }], parts: ['units'],
        lines: [line(Z('02:10'), 1), line(Z('03:00'), 0)] },
      { name: 'batch 25', at: Z('05:00'), from: Z('02:30'), stories: [{ id: '7.3', at: Z('02:30') }, { id: '7.4', at: Z('03:30') }],
        parts: ['units'], lines: [line(Z('05:20'), 0)] },
    ],
    // only shapes the kit writes: the broker logs a run's FIRST wait (with asked and machine), its grant and its end
    // (booked; usedCpu when read); stack-wait ends; attention lines (id, reason); incident lines (id, level, rule, state)
    events: [
      { time: new Date(Z('02:40')).toISOString(), type: 'wait', lease: 'a', what: '7.3-tests', reason: '3 CPUs / 0.0 GB short', asked: { cpu: 4 }, machine: { idleCpu: 10 } },
      { time: new Date(Z('03:00')).toISOString(), type: 'grant', lease: 'a', what: '7.3-tests', waitedS: 1200 },
      { time: new Date(Z('03:30')).toISOString(), type: 'end', lease: 'a', what: '7.3-tests', ranS: 1800, booked: { cpu: 4 }, usedCpu: 1 },
      { time: new Date(Z('03:40')).toISOString(), type: 'wait', lease: 'd', what: '7.4-tests', reason: '0 CPUs / 1.0 GB short', asked: { cpu: 2 }, machine: { idleCpu: 1 } },
      { time: new Date(Z('03:50')).toISOString(), type: 'grant', lease: 'd', what: '7.4-tests', waitedS: 600 },
      { time: new Date(Z('04:00')).toISOString(), type: 'end', lease: 'd', what: '7.4-tests', ranS: 600, booked: { cpu: 2 } },
      { time: new Date(Z('02:30')).toISOString(), type: 'end', lease: 'b', what: 'batch 24 smoke', ranS: 120, booked: { cpu: 18 } },
      { time: new Date(Z('01:40')).toISOString(), type: 'stack-wait', lease: 'c', what: '7.1-tests', reason: 'stack: 1 of 1 busy', waitedMin: 2.5 },
      { time: new Date(Z('01:45')).toISOString(), type: 'stack-wait', lease: 'f', what: '7.1-other', reason: 'stack: 1 of 1 busy', waitedMin: 1.5 },
      { time: new Date(Z('01:50')).toISOString(), type: 'wait', lease: 'e', what: '7.1-cancelled', reason: '2 CPUs / 0.0 GB short', asked: { cpu: 2 }, machine: { idleCpu: 0 } },
      { time: new Date(Z('23:30')).toISOString(), type: 'end', lease: 'g', what: 'elsewhere', ranS: 60, booked: { cpu: 1 } },
    ],
    refusals: [{ time: new Date(Z('02:15')).toISOString(), guard: 'command-guard', key: 'checks' },
      { time: new Date(Z('02:20')).toISOString(), guard: 'command-guard', key: 'checks' }],
    timings: [{ time: new Date(Z('02:45')).toISOString(), guard: 'command-guard', verdict: 'pass' }],
    queueIdle: [{ time: new Date(Z('01:30')).toISOString(), id: 'q1', reason: 'queue-idle' }, { time: new Date(Z('01:35')).toISOString(), id: 'q1', reason: 'queue-idle' },
      { time: new Date(Z('01:36')).toISOString(), id: 'q2', reason: 'queue-idle' }],
    incidents: [{ time: new Date(Z('04:00')).toISOString(), id: 'i1', level: 'fixed', rule: 'stack-start', state: 'done' },
      { time: new Date(Z('04:10')).toISOString(), id: 'i2', level: 'lead', rule: 'wait-long', state: 'open' },
      { time: new Date(Z('04:20')).toISOString(), id: 'i3', level: 'fixed', rule: 'dead-lease', state: 'open' }],
  })

  it('clock, idle-CPU wait, booked and used, each wait and stop, the watchman and the stories built on a red tip', () => {
    const [b24, b25] = B.batchRows(made())
    expect(b24).toMatchObject({ name: 'batch 24', clock: 120, idle: { value: 0, unmeasured: 0 }, onRed: [], watchman: ['saw queue-idle x2'] })
    expect(b24.cpu).toEqual({ why: 'no ended run has its CPU use (1 runs booked 36)' }) // never "used 0"
    expect(b24.waits).toEqual(['stack-wait 4 min (2 runs): stack: 1 of 1 busy', '1 runs waited with no grant (cancelled or still waiting)', 'command-guard checks stop 30 min'])
    // the first wait of run a had the 4 CPUs it asked idle: its whole wait counts; run d's had 1 of 2: not measured
    expect(b25).toMatchObject({ name: 'batch 25', clock: 170, idle: { value: 20, unmeasured: 1 }, onRed: ['7.3'], watchman: ['did stack-start', 'fix failed dead-lease'] })
    expect(b25.cpu).toEqual({ booked: 120, used: 30, unmeasured: 1, unmeasuredBooked: 20 })
    expect(b25.waits).toEqual(['CPUs 20 min (1 runs)', 'memory 10 min (1 runs)'])
  })
  it('a wait with no idle figure, no event log, a batch not green yet and one with no Batch line are not measured, never 0', () => {
    const sources = made()
    sources.events = sources.events.map(({ machine, ...rest }) => rest)
    sources.batchMerges[1].lines = [line(Z('05:20'), 1)]
    sources.batchMerges.push({ name: '7.9', why: 'no **Batch** line in the story file' })
    const [, b25, none] = B.batchRows(sources)
    expect(b25).toMatchObject({ clock: null, why: expect.stringContaining('not green yet'), idle: { why: expect.stringContaining('no idle CPU figure') } })
    const unread = 'no **Batch** line in the story file'
    expect(none).toMatchObject({ clock: null, why: unread, idle: { why: unread }, cpu: { why: unread }, waits: [] })
    const text = B.batchText(sources)
    expect(text).toContain('| batch 25 | not measured (not green yet: no green batch check of every part after its last merge) | not measured (no idle CPU figure in its wait events) | 120 / 30 (1 runs not measured, booked 20) |')
    expect(B.batchText({ batchMerges: 'the merges could not be read from git' })).toBe('No batch to show: the merges could not be read from git.')
    const [b24] = B.batchRows({ ...made(), events: null })
    expect(b24).toMatchObject({ idle: { why: 'no broker event log' }, cpu: { why: 'no broker event log' } })
    expect(b24.waits[0]).toBe('broker waits not measured (no broker event log)')
  })
  it('a batch whose gate is not measured for another reason ends its red span at its first green line', () => {
    const sources = made()
    sources.batchMerges[0].changedAfter = () => true
    sources.batchMerges[1].stories.push({ id: '7.5', at: Z('04:30') })
    const [b24, b25] = B.batchRows(sources)
    expect(b24).toMatchObject({ clock: null, why: expect.stringContaining('code changed') })
    expect(b25.onRed).toEqual(['7.3'])
  })
  it('the table the report prints', () => {
    expect(B.batchText(made()).split('\n')).toEqual([
      '| Batch | Clock minutes | Idle-CPU wait minutes (target 0) | CPU-minutes booked / used (measured runs) | Waits and stops | Watchman | Built on a red tip |',
      '|---|---|---|---|---|---|---|',
      '| batch 24 | 120 | 0 | not measured (no ended run has its CPU use (1 runs booked 36)) | stack-wait 4 min (2 runs): stack: 1 of 1 busy; 1 runs waited with no grant (cancelled or still waiting); command-guard checks stop 30 min | saw queue-idle x2 | none |',
      '| batch 25 | 170 | 20 or more (1 runs not measured) | 120 / 30 (1 runs not measured, booked 20) | CPUs 20 min (1 runs); memory 10 min (1 runs) | did stack-start; fix failed dead-lease | 7.3 |',
      '',
      '1 broker events fall in no batch.',
    ])
  })
  it('release-speed keeps its table: the moved readers answer as before, and the report has the view', async () => {
    expect(S.waitsByName).toBe(B.waitsByName)
    const speed = part(await report(await repo()), '## Speed')
    expect(speed).toContain('### Per batch')
    const why = 'not measured (no **Batch** line in the story file)'
    expect(speed).toContain(`| 12.2, 12.1 | ${why} | ${why} | ${why} | none | no line | none |`)
    expect(speed.indexOf('### Per batch')).toBeLessThan(speed.indexOf('### Not tied to an epic'))
  })
})

/*
 * DW-2: the audit's events for two batches (25 and 26a), replayed under the 1.9.2 rules. Only timings and event kinds
 * are used; the names are made up. Times are UTC. What the records give, and what the replay assumes:
 * - measured: each batch's first build, last merge, first fix merge and green gate; the previous batch's last merge and
 *   green; the batch check parts at their longest typical run (units 6.6, units-shared 0.2, screens 8.0 min); the final
 *   pair of 26a (a list run of 25.7 min, a smoke run of 1.7 min that asked 18 CPUs and waited behind it, 8 CPUs short).
 * - assumed (the model: release-batches.mjs THE REPLAY, printed beside its figures): 113.1's overlap (not run: its merge
 *   gate is not in this build); the first check red after one complete check (14.8 min); the first fix as measured; the
 *   best case one 113.2 fix round, the conservative case the measured time from the first fix merge to green; the list
 *   run's minimum 4 CPUs and its use 2 (a product setting, not a kit rule). The finals' queue runs through the kit's own
 *   waitReason (113.3's broker-status.mjs) and 1.9.1's lendRoom.
 * After 113.1 merges: re-check the overlap and the merge wait against its merge gate.
 */
const TIMELINE = {
  previous: { label: '24', merged: '2026-12-16T05:18:00Z', green: '2026-12-16T08:33:00Z' },
  checkMin: 6.6 + 0.2 + 8.0, rerecordMin: 6.6,
  machine: { cpus: 32, reserveCpu: 4, reserveMemGb: 8, availableGb: 40 },
  batches: [
    { label: '25', built: '2026-12-16T09:01:00Z', merged: '2026-12-16T11:28:00Z', fixed: '2026-12-16T12:48:00Z', green: '2026-12-16T18:35:00Z', finals: null },
    { label: '26a', built: '2026-12-16T18:35:00Z', merged: '2026-12-16T20:57:00Z', fixed: '2026-12-16T22:21:00Z', green: '2026-12-17T01:54:00Z',
      finals: { list: { booked: 18, min: 4, usedCpu: 2, ranMin: 25.7 }, smoke: { min: 18, ranMin: 1.7 } } },
  ],
}
const MIN = 60_000
const CHECK = TIMELINE.checkMin
const AUDIT = { 24: { built: Z('01:46'), merged: Z('05:18'), green: Z('08:33') } }
/** The timeline as measured, as the lab below builds it. */
const measured = () => TIMELINE.batches.map((b) => {
  const [start, merge, fixed, green] = [b.built, b.merged, b.fixed, b.green].map(Date.parse)
  return { label: b.label, start, merge, red: merge + CHECK * MIN, fixed, green }
})

/** A repo of the made-up epic with batch 24 as measured and 25 and 26a as `timeline` says, its batch check records
 * and, when given, the broker events; read back through release-speed's readers. */
async function timelineLab(timeline, events = () => []) {
  const Bx = await import(join(CORE, '.saen', 'batch-records.mjs'))
  const root = join(temp(), 'repo')
  const state = temp()
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  const iso = (ms) => new Date(ms).toISOString()
  const ids = { 24: '7.1', 25: '7.2', '26a': '7.3' }
  commit(root, Object.fromEntries(Object.entries(ids).map(([batch, id]) => [`docs/epics/7-made-up/stories/STORY-${id}-x.md`, `# Story ${id}\n\n**Batch**: ${batch}\n`])), iso(Z('00:00')))
  const system = { ...Bx.SYSTEM, cwd: () => root, stateDir: () => state }
  const head = () => spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8', env: ENV }).stdout.trim()
  const check = (ms, exit) => Bx.appendPart({ v: 1, time: iso(ms), epic: '7-made-up', commit: head(), base: head(), part: 'units', clean: true,
    exit, signal: null, ranS: 1, command: '0'.repeat(64), checks: null, scope: 'full' }, system)
  const first = { label: '24', start: AUDIT[24].built, merge: AUDIT[24].merged, red: AUDIT[24].merged + CHECK * MIN, fixed: AUDIT[24].green - CHECK * MIN, green: AUDIT[24].green }
  for (const step of [first, ...timeline]) {
    const id = ids[step.label]
    git(root, ['switch', '-q', '-c', `story/${id}-x`])
    commit(root, { [`${id}.txt`]: id }, iso(step.start))
    git(root, ['switch', '-q', 'main'])
    git(root, ['merge', '-q', '--no-ff', '-m', `merge(${id}): x`, `story/${id}-x`], at(iso(step.merge)))
    check(step.red, 1)
    commit(root, { 'fix.txt': step.label }, iso(step.fixed))
    check(step.green, 0)
  }
  write(state, { 'leases/events.jsonl': jsonl(...events(repoOf(root).repo)) })
  return S.loadSources(root, ['7-made-up'], { since: Z('00:00'), until: Z('12:00', '17'), template: TEMPLATE, system: { home: () => HOME, stateDir: () => state } })
}

describe('story 113.8 DW-2: batches 25 and 26a replayed under the 1.9.2 rules, modelled, beside the measured times', () => {
  it('the finals\' queue through the kit\'s code: the measured wait reason, and lending only helps with a low list minimum', () => {
    const { finals } = TIMELINE.batches[1]
    expect(B.finalsQueue(finals, TIMELINE.machine)).toEqual({ was: '8 CPUs / 0 GB short', lentCpu: 24, beside: true, minutes: 25.7 })
    const high = B.finalsQueue({ ...finals, list: { ...finals.list, min: 18 } }, TIMELINE.machine) // the minimum at the time
    expect(high).toMatchObject({ was: '8 CPUs / 0 GB short', lentCpu: 10, beside: false })
    expect(high.minutes).toBeCloseTo(27.4)
  })
  it('two figures per batch, a range: the best case (one fix round) and the conservative one (the measured fix span kept)', () => {
    expect(B.replayRows(TIMELINE)).toEqual([
      { label: '25', measured: { clock: 574, mergeToGreen: 427 },
        best: { clock: 296.4, mergeToGreen: 94.8, sooner: 500.6 }, conservative: { clock: 628.6, mergeToGreen: 427, sooner: 168.4 } },
      { label: '26a', measured: { clock: 439, mergeToGreen: 297 },
        best: { clock: 266.5, mergeToGreen: 124.5, sooner: 767.9 }, conservative: { clock: 730.6, mergeToGreen: 297, sooner: 303.8 } },
    ])
    expect(B.replayText({ ...TIMELINE, checkMin: -1 })).toMatch(/^No replay: the timeline is not of the replay's shape \(not a number of minutes/)
  })
  it('the measured clock times the replay starts from are the ones the view reads from git and the batch records', async () => {
    const smoke = (repo) => [
      { time: new Date(Z('01:00', '17') + 37_000).toISOString(), type: 'wait', lease: 's', class: 'final', what: 'batch 26a smoke', reason: '8 CPUs / 0 GB short', repo },
      { time: new Date(Z('01:26', '17') + 13_000).toISOString(), type: 'grant', lease: 's', class: 'final', what: 'batch 26a smoke', waitedS: 1536, repo },
    ]
    const rows = B.batchRows(await timelineLab(measured(), smoke))
    expect(rows.map((r) => [r.name, r.clock])).toEqual([['batch 24', 407], ['batch 25', 574], ['batch 26a', 439]])
    expect(rows.slice(1).map((r) => r.clock)).toEqual(B.replayRows(TIMELINE).map((r) => r.measured.clock))
    expect(rows[2]).toMatchObject({ waits: ['CPUs 25.6 min (1 runs)'], idle: { why: expect.stringContaining('no idle CPU figure') } })
  })
  it('the release report sets the modelled figures beside the measured ones, with the assumptions; a missing file is unread', async () => {
    const made = await repo()
    const file = join(temp(), 'timeline.json')
    writeFileSync(file, JSON.stringify(TIMELINE))
    const replayed = part(await report(made, ['--replay', file]), '## Speed').split('### Replayed under the 1.9.2 rules (modelled)')[1]
    expect(replayed).toContain('MODELLED, NOT MEASURED')
    expect(replayed).toContain('| 25 | 574 / 427 | 296.4 / 94.8 / 500.6 | 628.6 / 427 / 168.4 |')
    expect(replayed).toContain('| 26a | 439 / 297 | 266.5 / 124.5 / 767.9 | 730.6 / 297 / 303.8 |')
    expect(replayed).toContain('Assumptions of the model:')
    expect(replayed).toContain('113.1\'s merge gate itself is not run')
    expect(replayed).toContain('the smoke waits "8 CPUs / 0 GB short"; 1.9.1\'s lending gives it 24 CPUs of the 18 it needs (list minimum 4, using 2: assumed, a setting and a use not measured), so it runs beside the list: 25.7 min.')
    expect(replayed).toContain('113.2\'s fix plan itself is not run')
    expect(replayed.indexOf('### Not tied to an epic')).toBeGreaterThan(0)
    console.log(`113.8 replay, as the release report prints it:\n${replayed.split('### Not tied')[0].trim()}`)
    const [out, err] = [[], []]
    const code = await RR.main(['--version', '1.9.0', '--epic', FOLDER, '--print', '--replay', join(temp(), 'none.json')], systemOf(made, out, err))
    expect(code).toBe(1)
    expect(err.join('')).toContain('could not read: the replay file')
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
