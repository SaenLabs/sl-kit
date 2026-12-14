/**
 * process-kit-reports-1-8-5.test.mjs: story 111.11, the reports read the new records (DW-1 to DW-5, DW-7, DW-8).
 * DW-6 (the retro template) waits for a ruling: its master is not in the story's Files.
 *
 * Each case makes scratch folders and calls the scripts in this process with systems of its own, so no real state
 * folder, session log or network is read.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core')
const SAEN = join(CORE, '.saen')
const EPIC = '9-sample'
const dirs = []
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-reports-185-')))
  dirs.push(d)
  return d
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })
process.env.SAEN_STATE_DIR = temp()
process.env.CLAUDE_CONFIG_DIR = temp() // token-collect reads no real session log
const load = (name) => import(join(SAEN, name))
const put = (root, files) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
}
const ENV = { PATH: process.env.PATH, HOME: temp(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
const git = (dir, ...args) => {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  const r = spawnSync('git', [...who, ...args], { cwd: dir, encoding: 'utf8', env: ENV })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const repo = (files = {}) => {
  const root = join(temp(), 'repo')
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  put(root, { 'README.md': 'x\n', ...files })
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'first')
  return root
}
const hook = (over = {}) => ({ time: '2026-12-09T10:00:00.000Z', agentId: 'a1', agentType: 'sl-builder', stage: 'build', story: '9.1',
  model: 'model-a', inTokens: 10, outTokens: 20, cacheRead: 30, cacheWrite: 40, minutes: 5, ...over })
const jsonl = (lines) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n'

// ── epic-data ────────────────────────────────────────────────────────────────

const batch = (over = {}) => ({ v: 1, time: '2026-12-09T12:10:00.000Z', epic: EPIC, commit: 'a'.repeat(40), base: 'b'.repeat(40),
  part: 'units', clean: true, exit: 0, signal: null, ranS: 600, command: 'c'.repeat(64), checks: null, scope: 'full', ...over })
const grant = (over = {}) => JSON.stringify({ time: '2026-12-09T12:00:30.000Z', type: 'grant', lease: 'l1', what: 'batch units', waitedS: 45, ...over })
const FAILS = (explained) => `r-aaaaaaaa 2026-12-09T10:00:00Z run 9.1 ${explained ? 'explained' : 'open'} a check run exited 1\n` +
  'h-bbbbbbbb 2026-12-09T11:00:00Z by-hand - explained kit an unclear rule\nfailure-log: 2 failures, 1 without a cause\n'

function epicRoot(extra = {}) {
  const root = temp()
  put(root, { [`docs/epics/${EPIC}/README.md`]: '# Epic\n', '.saen/process-kit.lock.json': { kitVersion: '1.8.5' }, ...extra })
  return root
}
function dataSystem(root, given = {}) {
  const out = []
  return { out, system: { root, now: () => '2026-12-10T00:00:00.000Z', user: () => 'zed', out: (t) => out.push(t), err: (t) => out.push(`ERR ${t}`),
    checks: async () => [], reruns: async () => [], events: async () => given.events ?? null, ...given.more } }
}
async function writeData(root, given) {
  const { main } = await load('epic-data.mjs')
  const { out, system } = dataSystem(root, given)
  const code = await main([EPIC], system)
  const path = join(root, 'docs', 'epics', EPIC, '_evidence', 'epic-data.json')
  return { code, out: out.join(''), data: JSON.parse(readFileSync(path, 'utf8')), root }
}

describe('DW-1: the epic data file collects tokens first', () => {
  it('runs the collector before it reads the token log, and uses what it wrote', async () => {
    const root = epicRoot()
    const calls = []
    const collect = (r, folder) => {
      calls.push([r, folder])
      put(r, { [`docs/epics/${EPIC}/_evidence/agent-runs.jsonl`]: jsonl([hook()]) })
      return { ok: true }
    }
    const r = await writeData(root, { more: { collect } })
    expect(calls).toEqual([[root, EPIC]])
    expect(r.data.tokens).toEqual([expect.objectContaining({ stage: 'build', model: 'model-a', agents: 1 })])
  })
  it('says so when it fails and goes on', async () => {
    const r = await writeData(epicRoot(), { more: { collect: () => ({ ok: false, why: 'exit 1: no folder' }) } })
    expect(r.code).toBe(0)
    expect(r.out).toContain('ERR epic-data: tokens not collected (exit 1: no folder)')
    expect(r.data.tokens).toEqual({ missing: expect.stringContaining('not there') })
  })
  it('the real collector: ok on a repo with the epic folder, a reason when the folder is not there', async () => {
    const { collectTokens } = await load('usage.mjs')
    expect(collectTokens(repo({ [`docs/epics/${EPIC}/README.md`]: '#\n' }), EPIC)).toEqual({ ok: true })
    const bad = collectTokens(repo(), EPIC)
    expect(bad.ok).toBe(false)
    expect(bad.why).toContain('nothing was written')
  })
})

describe('DW-2: batches by part and failures by cause; a missing source is missing, never 0', () => {
  const more = (over = {}) => ({ batches: async () => [batch(), batch({ part: 'units', exit: 1, ranS: 100, time: '2026-12-09T13:00:00.000Z' }),
    batch({ part: 'screens', checks: 3, scope: 'names', ranS: 50 }), batch({ epic: '8-other' })], ...over })
  it('sums runs, failures, seconds run and the wait of the grant that began each run', async () => {
    const events = [grant(), grant({ lease: 'l2', time: '2026-12-09T12:58:00.000Z', waitedS: 5 }), grant({ lease: 'l3', what: 'batch screens', waitedS: 9, time: '2026-12-09T12:09:30.000Z' })].join('\n')
    const { data } = await writeData(epicRoot(), { events, more: more() })
    expect(data.batches).toEqual([
      { part: 'units', runs: 2, failed: 1, ranS: 700, waitedS: 50 },
      { part: 'screens', runs: 1, failed: 0, ranS: 50, waitedS: 9 },
    ])
  })
  it('a wait that no grant gives, or no event log, is missing', async () => {
    const some = await writeData(epicRoot(), { events: grant(), more: more() })
    expect(some.data.batches[0].waitedS).toEqual({ missing: 'no broker grant for 1 of 2 runs' })
    const none = await writeData(epicRoot(), { events: null, more: more() })
    expect(none.data.batches.map((b) => b.waitedS)).toEqual([{ missing: 'no broker event log' }, { missing: 'no broker event log' }])
  })
  it('no batch records for the epic: the part is missing', async () => {
    const { data } = await writeData(epicRoot(), { more: { batches: async () => [batch({ epic: '8-other' })] } })
    expect(data.batches).toEqual({ missing: 'no batch records for this epic' })
  })
  it('failures: counts, and the causes from failures.md when its groups add up', async () => {
    const root = epicRoot({ [`docs/epics/${EPIC}/_evidence/failures.md`]: '# F\n\n## No cause yet (1)\n\n## Cause (1): a test ran too late\n' })
    const { data } = await writeData(root, { more: { failures: async () => ({ code: 0, text: FAILS(false).replace('h-bbbbbbbb 2026-12-09T11:00:00Z by-hand - explained kit', 'h-bbbbbbbb 2026-12-09T11:00:00Z by-hand - explained kit') }) } })
    expect(data.failures).toEqual({ total: 2, open: 1, kit: 1, byCause: [{ cause: 'a test ran too late', count: 1 }] })
  })
  it('failures: none is 0 with no causes; explained ones with no failures.md are missing; a failed reader is missing', async () => {
    const none = await writeData(epicRoot(), { more: { failures: async () => ({ code: 0, text: 'failure-log: 0 failures, 0 without a cause\n' }) } })
    expect(none.data.failures).toEqual({ total: 0, open: 0, kit: 0, byCause: [] })
    const old = await writeData(epicRoot(), { more: { failures: async () => ({ code: 0, text: FAILS(true) }) } })
    expect(old.data.failures.byCause).toEqual({ missing: expect.stringContaining('failures.md') })
    const bad = await writeData(epicRoot(), { more: { failures: async () => { throw new Error('x') } } })
    expect(bad.data.failures).toEqual({ missing: expect.stringContaining('failure-log.mjs list') })
  })
})

describe('DW-7: epic-compare still reads the new file', () => {
  it('reads an epic data file with the new parts', async () => {
    const root = epicRoot()
    await writeData(root, { more: { batches: async () => [batch()], failures: async () => ({ code: 0, text: 'x\n' }) } })
    const { readFolder } = await load('epic-compare.mjs')
    const got = readFolder(root, '/')
    expect(got.skipped).toEqual([])
    expect(got.epics.map((e) => e.epic)).toEqual([EPIC])
  })
})

// ── usage ────────────────────────────────────────────────────────────────────

describe('DW-3: planning, research, merges, checks, reviews and the walk each have a token row', () => {
  it('one row of its own for each, with its agents counted there', async () => {
    const stages = ['stories', 'research', 'merge', 'checks', 'security-review', 'walk']
    const root = epicRoot({ [`docs/epics/${EPIC}/_evidence/agent-runs.jsonl`]: jsonl(stages.map((stage, i) => hook({ agentId: `a${i}`, stage }))) })
    const { usageOf } = await load('usage.mjs')
    const usage = await usageOf(root, EPIC)
    const row = (name) => usage.stages.find((s) => s.stage === name)
    for (const [name] of [['plan'], ['research'], ['merge'], ['checks'], ['review'], ['walk']]) expect(row(name).agents, name).toBe(1)
    expect(usage.total.agents).toBe(6)
  })
})

// ── READY ────────────────────────────────────────────────────────────────────

describe('DW-1: READY collects tokens first', () => {
  const STORY = `docs/epics/${EPIC}/stories/STORY-9.1-a.md`
  function lab() {
    const root = repo({ '.saen/process.json': { schemaVersion: 1, layers: ['core', 'guard'] },
      '.saen/process-kit.lock.json': { schemaVersion: 1, kitVersion: '1.8.4', layers: ['core', 'guard'], files: { '.saen/agent-runs.mjs': 'x' } },
      '.saen/agent-runs.mjs': '// hook\n', [STORY]: '# Story 9.1\n\n## Done When\n\n- [ ] **DW-1** a\n',
      '.claude/settings.json': { hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'node .saen/agent-runs.mjs' }] }] } } })
    git(root, 'switch', '-q', '-c', 'story/9.1')
    put(root, { [STORY]: '# Story 9.1\n\n## Done When\n\n- [ ] **DW-1** a\n' })
    git(root, 'commit', '-q', '--allow-empty', '-m', 'story')
    return root
  }
  const ready = async (collect) => {
    const RR = await load('story-ready-records.mjs')
    const root = lab()
    return RR.readyFindings({ top: root, storyPath: join(root, STORY), base: 'main', testFiles: [] },
      { ...RR.SYSTEM, stateDir: () => temp(), hooks: { home: () => temp() }, collect })
  }
  it('runs the collector with the top folder and the epic, before the log is read', async () => {
    const calls = []
    const found = await ready((top, folder) => (calls.push(folder), { ok: true }))
    expect(calls).toEqual([EPIC])
    expect(found.lines.some((l) => l.includes('no token line'))).toBe(true)
  })
  it('says so when it fails and goes on to the token line', async () => {
    const found = await ready(() => ({ ok: false, why: 'exit 1: boom' }))
    expect(found.notes).toContain('story-ready: tokens not collected: exit 1: boom; the log is read as it is')
    expect(found.lines.some((l) => l.includes('no token line'))).toBe(true)
  })
})

// ── release-report ───────────────────────────────────────────────────────────

const LIST_STUB = (rows, code) => `process.stdout.write(${JSON.stringify(rows)})\nprocess.exitCode = ${code}\n`
const FINDINGS = 'h-11111111 2026-12-09T10:00:00Z by-hand 9.1 explained High: the check ignored a signal\n' +
  'h-22222222 2026-12-09T10:01:00Z by-hand - open Medium: a rule is unclear\nh-33333333 2026-12-09T10:02:00Z by-hand 9.2 explained Low: a typo\n' +
  'r-44444444 2026-12-09T10:03:00Z run 9.1 explained a run failed\nfailure-log: 4 failures, 1 without a cause\n'
function reportLab(stub, settings = {}) {
  const files = { '.saen/process.json': { schemaVersion: 1, ...settings }, [`docs/epics/${EPIC}/README.md`]: '# Epic\n',
    'docs/epics/_release-report-template.md': readFileSync(join(CORE, 'docs', 'epics', '_release-report-template.md'), 'utf8'),
    [`docs/epics/${EPIC}/_evidence/agent-runs.jsonl`]: jsonl([hook({ model: 'sonnet-x' }), hook({ agentId: 'm', agentType: 'main', stage: null, story: undefined, model: 'opus-x' })]),
    [`docs/epics/${EPIC}/stories/STORY-9.3-fix-a.md`]: '# Story 9.3\n\n**Fixes batch check**: abcdef0123456789\n',
    [`docs/epics/${EPIC}/stories/STORY-9.4-fix-b.md`]: '# Story 9.4\n\n**Fixes full run**: 1234567890abcdef\n' }
  const root = repo(files)
  if (stub !== undefined) put(root, { '.saen/failure-log.mjs': stub })
  return root
}
async function report(root, over = {}, args = ['--version', '1.9.0', '--epic', EPIC, '--print']) {
  const RP = await load('release-report.mjs')
  const out = []
  const err = []
  const code = await RP.main(args, { ...RP.SYSTEM, cwd: () => root, now: () => Date.parse('2026-12-10T12:00:00Z'), out: (t) => out.push(t), err: (t) => err.push(t),
    collect: () => ({ ok: true }), ...over })
  return { code, out: out.join(''), err: err.join('') }
}
const TESTS = { ok: true, tests: [{ path: 'tests/a.test.mjs', story: '9.1', reason: 'made stricter' }] }

describe('DW-1: the release report collects tokens first', () => {
  it('runs the collector for each epic, not with --print, and says so when it fails', async () => {
    const calls = []
    const root = reportLab(LIST_STUB('failure-log: 0 failures, 0 without a cause\n', 0))
    await report(root, { collect: (top, epic) => (calls.push(epic), { ok: true }) }, ['--version', '1.9.0', '--epic', EPIC])
    expect(calls).toEqual([EPIC])
    const bad = await report(repo(), {}, ['--version', '1.9.1', '--epic', EPIC, '--print'])
    expect(bad.err).not.toContain('not collected')
    const failed = await report(reportLab(LIST_STUB('x', 0)), { collect: () => ({ ok: false, why: 'exit 1' }) }, ['--version', '1.9.2', '--epic', EPIC])
    expect(failed.err).toContain(`tokens of ${EPIC} not collected (exit 1); its log is read as it is`)
  })
})

describe('DW-5: findings with their story and build model, the stricter tests as rows to answer, the fix stories', () => {
  it('lists each High and Medium finding with story and model, and no other failure', async () => {
    const r = await report(reportLab(LIST_STUB(FINDINGS, 0)), { readStricter: async () => TESTS })
    expect(r.out).toContain('| h-11111111 | 9.1 | sonnet-x | High: the check ignored a signal |')
    expect(r.out).toContain('| h-22222222 | no story | not recorded | Medium: a rule is unclear |')
    expect(r.out).not.toContain('h-33333333')
    expect(r.out).not.toContain('r-44444444')
  })
  it('lists the stricter tests, each with an empty Answer, and the fix stories', async () => {
    const r = await report(reportLab(LIST_STUB(FINDINGS, 0)), { readStricter: async () => TESTS })
    expect(r.out).toContain('| tests/a.test.mjs | 9.1 | made stricter |  |')
    expect(r.out).toContain('- 9.3: fixes batch check abcdef012345')
    expect(r.out).toContain('- 9.4: fixes full run 1234567890ab')
  })
  it('says when nothing can be read, and when there is nothing', async () => {
    const a = await report(reportLab(LIST_STUB('', 1)), { readStricter: async () => ({ ok: false, why: 'bad file' }) })
    expect(a.out).toContain('Findings: not read')
    expect(a.out).toContain('Tests made stricter: not read (bad file).')
    const b = await report(reportLab(LIST_STUB('failure-log: 0 failures, 0 without a cause\n', 0)), { readStricter: async () => ({ ok: true, tests: [] }) })
    expect(b.out).toContain('Findings: none recorded.')
    expect(b.out).toContain('Tests made stricter: none.')
  })
  it('check refuses a report with a stricter row nobody answered', async () => {
    const root = reportLab(LIST_STUB(FINDINGS, 0))
    const write = await report(root, { readStricter: async () => TESTS }, ['--version', '1.9.0', '--epic', EPIC])
    expect(write.code).toBe(0)
    const c = await report(root, {}, ['check', '--version', '1.9.0', '--epic', EPIC])
    expect(c.out).toMatch(/row \d+ has no owner answer/)
  })
})

describe('DW-4: check refuses while an open failure is found', () => {
  it('names each open failure with its id and the explain command', async () => {
    const open = 'r-aaaaaaaa 2026-12-09T10:00:00Z run 9.1 open a check run exited 1\nfailure-log: 1 failures, 1 without a cause\n'
    const root = reportLab(LIST_STUB(open, 1), { commands: { unitAll: 'npm test' } })
    const c = await report(root, {}, ['check', '--epic', EPIC])
    expect(c.code).toBe(1)
    expect(c.out).toContain(`release-report: failure r-aaaaaaaa has no cause: node .saen/failure-log.mjs explain r-aaaaaaaa --epic ${EPIC} --cause TEXT --fix TEXT --prevent TEXT`)
  })
  it('an epic that began before commands.unitAll was set: the number, and no refusal (R22 d)', async () => {
    const open = 'r-aaaaaaaa 2026-12-09T10:00:00Z run 9.1 open a check run exited 1\nfailure-log: 1 failures, 1 without a cause\n'
    const c = await report(reportLab(LIST_STUB(open, 1)), {}, ['check', '--epic', EPIC])
    expect(c.out).not.toContain('r-aaaaaaaa')
    expect(c.err).toContain(`release-report: ${EPIC}: 1 failures have no cause`)
  })
  it('settings that cannot be read: refused, as for a new epic', async () => {
    const open = 'r-aaaaaaaa 2026-12-09T10:00:00Z run 9.1 open a check run exited 1\nfailure-log: 1 failures, 1 without a cause\n'
    const root = reportLab(LIST_STUB(open, 1))
    put(root, { '.saen/process.json': '{ not json' })
    git(root, 'commit', '-qam', 'broken')
    expect((await report(root, {}, ['check', '--epic', EPIC])).out).toContain('failure r-aaaaaaaa has no cause')
  })
  it('says nothing about failures when none is open, or when failure-log.mjs is not there', async () => {
    const none = await report(reportLab(LIST_STUB('failure-log: 0 failures, 0 without a cause\n', 0)), {}, ['check', '--epic', EPIC])
    expect(none.out).not.toContain('has no cause')
    const gone = await report(reportLab(), {}, ['check', '--epic', EPIC])
    expect(gone.out).not.toContain('failure-log')
  })
})

describe('DW-8: prGate passes its base to check-gate.mjs pr --base', () => {
  async function gate(options) {
    const RP = await load('release-report.mjs')
    const root = repo({ '.saen/process.json': { schemaVersion: 1, checks: { pr: true } }, [`docs/epics/${EPIC}/README.md`]: '# E\n' })
    git(root, 'branch', `feature/epic-${EPIC}`)
    const calls = []
    RP.prGate({ ...RP.SYSTEM, cwd: () => root, runNode: (args) => (calls.push(args), { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }) },
      { cwd: root, branch: `feature/epic-${EPIC}`, ...options })
    return calls.find((args) => args.includes('pr'))
  }
  it('hands the base on as list arguments', async () => {
    const call = await gate({ base: 'epic-1/integration' })
    expect(call.slice(call.indexOf('--base'))).toEqual(['--base', 'epic-1/integration'])
  })
  it('without a base, or with one that is no branch name, the call is what it is today', async () => {
    expect((await gate({})).includes('--base')).toBe(false)
    expect((await gate({ base: '--evil' })).includes('--base')).toBe(false)
  })
})

// ── the retro template and its lessons (DW-6) ────────────────────────────────

const RETRO_ROW = '| Lesson | Source | Action | Where / why | Answer |'
describe('DW-6: the retro template takes its lessons from the failure log', () => {
  const template = readFileSync(join(CORE, 'docs', 'epics', '_retro-template.md'), 'utf8')
  it('says to run failure-log.mjs report first and take one row a cause from failures.md', () => {
    const text = template.replace(/\n> /g, ' ').replace(/\s+/g, ' ')
    expect(text).toContain('run `node .saen/failure-log.mjs report --epic <epic folder>`')
    expect(text).toContain('`_evidence/failures.md`: one row for each cause, not for each failure')
  })
  it('has a project part and a kit part, with the same columns, and the kit row names its draft', () => {
    const at = (h) => template.indexOf(`\n### ${h}\n`)
    expect(at('For this project')).toBeGreaterThan(0)
    expect(at('For the kit')).toBeGreaterThan(at('For this project'))
    expect(template.split(RETRO_ROW)).toHaveLength(3)
    const kit = template.slice(at('For the kit'), template.indexOf('\n## Stop'))
    expect(kit).toContain('| kit-feedback | [the draft\'s path] |')
  })
  it('keeps the note that the rows do not block the PR, once', () => {
    expect(template.split('The rows do not block the PR').length).toBe(2)
  })
})

describe('DW-6: epic-data reads both lesson tables, and an old RETRO.md with one table as before', () => {
  const table = (rows) => `${RETRO_ROW}\n|---|---|---|---|---|\n${rows.map((r) => `| ${r} | s | check | w | approve |`).join('\n')}\n`
  const lessons = async (retro) => {
    const root = epicRoot({ [`docs/epics/${EPIC}/RETRO.md`]: retro })
    return (await writeData(root, {})).data.lessons
  }
  it('both tables: every row, each with its part', async () => {
    const got = await lessons(`# R\n\n### For this project\n\n${table(['a'])}\n### For the kit\n\n${table(['b', 'c'])}`)
    expect(got.map((r) => [r.lesson, r.part])).toEqual([['a', 'project'], ['b', 'kit'], ['c', 'kit']])
  })
  it('an old file with one table: the rows have no part', async () => {
    const got = await lessons(`# R\n\n${table(['a'])}`)
    expect(got).toEqual([{ lesson: 'a', source: 's', action: 'check', answer: 'approve' }])
  })
  it('the template\'s own rows are not lessons', async () => {
    const template = readFileSync(join(CORE, 'docs', 'epics', '_retro-template.md'), 'utf8')
    expect(await lessons(template)).toEqual([])
  })
})
