/**
 * process-kit-epic-data.test.mjs: story 110.8, `node .saen/epic-data.mjs <epic folder>` writes
 * docs/epics/<folder>/_evidence/epic-data.json from the records that exist (DW-1 to DW-9).
 *
 * Each case makes a scratch top folder with fixture sources and calls main() with a system of its own: the root, the
 * clock, the user name, and the readers of the three stores that live outside the repo (check records, re-run
 * records, broker events). The file is read back and compared.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'

const SOURCE = fileURLToPath(new URL('../../kit/core/.saen/epic-data.mjs', import.meta.url))
const USAGE_SOURCE = fileURLToPath(new URL('../../kit/core/.saen/usage.mjs', import.meta.url))
const TEMPLATE = fileURLToPath(new URL('../../kit/core/docs/epics/_retro-template.md', import.meta.url))
const EPIC = '9-sample'
const WORDS = 'yes, build it as planned'

afterAll(cleanup)

const load = () => import(pathToFileURL(SOURCE).href)
const loadUsage = () => import(pathToFileURL(USAGE_SOURCE).href)

let agents = 0
/** A token log hook line of its own agent run. */
const hook = (over = {}) => {
  const line = {
    time: '2026-12-09T10:00:00.000Z', agentId: `a${(agents += 1)}`, agentType: 'general-purpose', stage: 'build',
    story: '9.1', model: 'model-a', inTokens: 10, outTokens: 20, cacheRead: 30, cacheWrite: 40, minutes: 5,
    start: '2026-12-09T09:55:00.000Z', end: '2026-12-09T10:00:00.000Z', ...over,
  }
  for (const key of Object.keys(line)) if (line[key] === undefined) delete line[key]
  return line
}
const check = (over = {}) => ({ v: 1, time: '2026-12-09T12:00:00.000Z', kind: 'own-tests', story: '9.1', epic: EPIC,
  commit: 'a'.repeat(40), clean: true, files: [], exit: 0, signal: null, ranS: 90, lease: null, what: '9.1',
  argv: 'c'.repeat(64), ...over })
const rerun = (over = {}) => ({ v: 1, time: '2026-12-09T13:00:00.000Z', kind: 'rerun', epic: EPIC, since: 'a'.repeat(40),
  commit: 'b'.repeat(40), clean: true, verdict: 'pass', failed: 0, touched: 1, commands: {}, exit: 0, signal: null,
  ranS: 30, ...over })
const event = (over = {}) => ({ time: '2026-12-09T11:00:00.000Z', type: 'grant', lease: `l${(agents += 1)}`,
  class: 'builder', what: '9.1 own-tests', waitedS: 20, ...over })

const README = `# Epic\n\n## Approvals\n\n- **Plan approved**: 2026-12-01, the owner: "${WORDS}" (brief abcdef12)\n` +
  `- **UI approved**: not needed: no screens\n- **Ready to implement**: 2026-12-02, the owner: "${WORDS}"\n`
const entry = (n, status, answer, question = 'a secret question text?') =>
  `## E${n}: ${status}\n- Time: 2026-12-03T10:00:00Z\n- From: worker abc\n- Stage: build\n- Blocks: none\n` +
  `- Question: ${question}\n- Option 1: yes\n- Answer: ${answer}\n\n`
const ESC = `# Escalations\n\n${entry(1, 'answered', '2026-12-04, the owner: "go ahead"')}` +
  `${entry(2, 'answered', '2026-12-04, the lead: use B')}${entry(3, 'open', '')}` +
  `${entry(4, 'answered', '2026-12-05, the owner: "fine"')}`
const STATUS = '# Status\n\n## Worker stages\n\n- 2026-12-09T10:00:00Z build-9.1 started go\n' +
  '- 2026-12-09T10:05:00Z build-9.1 failed tests red\n- 2026-12-09T10:10:00Z build-9.1 started again\n' +
  '- 2026-12-09T10:20:00Z build-9.1 done ok\n- 2026-12-09T10:30:00Z merge-9.1 done merged\n'
const RETRO = '# Epic 9 retro\n\n| Lesson | Source | Action | Where / why | Answer |\n|---|---|---|---|---|\n' +
  '| Tests ran too late | STORY-9.1 | check | tests/x.test.mjs | approve |\n' +
  '| The wait was long | review | accepted | one-off | |\n\n## Stop, revert or simplify?\n\n| Rule | K | Why | Answer |\n' +
  '|---|---|---|---|\n| a rule | keep | y | |\n'

const LOG = [
  hook({ stage: 'build', model: 'model-a' }),
  hook({ stage: 'tests', model: 'model-a', inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4, minutes: 2 }),
  hook({ stage: 'security-review', model: 'model-b', minutes: null }),
  hook({ agentType: 'main', agentId: 'sess', stage: null, model: 'model-c', inTokens: 100 }),
]

/** A top folder holding the epic's sources (each name in `skip` left out). */
function top({ skip = [], log = LOG, readme = README, status = STATUS, esc = ESC, retro = RETRO } = {}) {
  const root = scratch('epic-data-')
  const dir = join(root, 'docs', 'epics', EPIC)
  mkdirSync(join(dir, '_evidence'), { recursive: true })
  mkdirSync(join(root, '.saen'), { recursive: true })
  writeFileSync(join(root, '.saen', 'process-kit.lock.json'), JSON.stringify({ kitVersion: '1.8.4' }))
  const lines = log.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')
  const files = { 'README.md': readme, 'STATUS.md': status, 'ESCALATIONS.md': esc, 'RETRO.md': retro }
  for (const [name, body] of Object.entries(files)) if (!skip.includes(name)) writeFileSync(join(dir, name), body)
  if (!skip.includes('agent-runs.jsonl')) writeFileSync(join(dir, '_evidence', 'agent-runs.jsonl'), `${lines}\n`)
  return root
}

const DEFAULT_EVENTS = [event(), event({ waitedS: 5 }), event({ what: '10.1 own-tests', waitedS: 99 }),
  event({ type: 'stop', waitedS: undefined }), event({ what: `${EPIC} final`, waitedS: 7 }), event({ type: 'end' })]
  .map((e) => JSON.stringify(e)).join('\n')

/** The system: the stores outside the repo come from `given` (a list, null for none, or a function that throws). */
function system(root, given = {}, out = []) {
  const reader = (value, none) => async () => {
    const v = value === undefined ? none : value
    return typeof v === 'function' ? v() : v
  }
  return {
    root, now: () => given.now ?? '2026-12-10T00:00:00.000Z', user: () => given.user ?? 'zed',
    out: (t) => out.push(t), err: (t) => out.push(`ERR ${t}`),
    checks: reader(given.checks, [check(), check({ kind: 'light-check', exit: 1 }), check({ exit: 1, ranS: 10 }),
      check({ ranS: 20, time: '2026-12-09T12:05:00.000Z' }), check({ epic: '8-other', ranS: 999 })]),
    reruns: reader(given.reruns, [rerun({ verdict: 'fail', exit: 1 }), rerun(), rerun({ verdict: 'full', ranS: 0 })]),
    events: reader(given.events, DEFAULT_EVENTS),
  }
}

const run = async (root, given, args = [EPIC]) => {
  const out = []
  const { main } = await load()
  const code = await main(args, system(root, given, out))
  const path = join(root, 'docs', 'epics', EPIC, '_evidence', 'epic-data.json')
  let data = null
  try {
    data = JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    // not written
  }
  return { code, out: out.join(''), data, path }
}

const KEYS = ['v', 'kit', 'repo', 'epic', 'made', 'tokens', 'runs', 'stages', 'questions', 'lessons', 'batches', 'failures']

describe('DW-1: every source, the exact shape', () => {
  it('gives each key in order and the figures of the fixture', async () => {
    const r = await run(top())
    expect(r.code).toBe(0)
    expect(Object.keys(r.data)).toEqual(KEYS)
    expect(r.data).toMatchObject({ v: 1, kit: '1.8.4', epic: EPIC, made: '2026-12-10T00:00:00.000Z' })
    const tokens = Object.fromEntries(r.data.tokens.map((t) => [`${t.stage}/${t.model}`, t]))
    expect(tokens['build/model-a']).toEqual({ stage: 'build', model: 'model-a', agents: 2, in: 11, out: 22,
      cacheWrite: 44, cacheRead: 33, minutes: 7 })
    expect(tokens['review/model-b']).toMatchObject({ agents: 1, minutes: { missing: 'no minutes reported' } })
    expect(tokens['lead/model-c']).toMatchObject({ agents: 1, in: 100 })
    expect(Object.keys(tokens['lead/model-c'])).toEqual(['stage', 'model', 'agents', 'in', 'out', 'cacheWrite',
      'cacheRead', 'minutes'])
    const kinds = Object.fromEntries(r.data.runs.map((x) => [x.kind, x]))
    expect(kinds['own-tests']).toMatchObject({ runs: 3, failed: 1, ranS: 120 })
    expect(kinds['light-check']).toMatchObject({ runs: 1, failed: 1 })
    expect(kinds.rerun).toMatchObject({ runs: 2, failed: 1, ranS: 60 })
    expect(Object.keys(kinds.rerun)).toEqual(['kind', 'runs', 'failed', 'ranS', 'waitedS'])
    expect(kinds.broker).toMatchObject({ runs: 3, failed: 1, waitedS: 32 })
    const stages = Object.fromEntries(r.data.stages.map((x) => [x.stage, x]))
    expect(stages.build).toEqual({ stage: 'build', failures: 1, loops: 1 })
    expect(stages.merge).toEqual({ stage: 'merge', failures: 0, loops: 0 })
    expect(stages['check-own-tests']).toEqual({ stage: 'check-own-tests', failures: 1, loops: 1 })
    expect(stages['check-rerun']).toEqual({ stage: 'check-rerun', failures: 1, loops: 1 })
    expect(r.data.questions).toEqual({ approvals: 2, escalationsOwner: 2, escalationsLead: 1, open: 1 })
    expect(r.data.lessons).toEqual([
      { lesson: 'Tests ran too late', source: 'STORY-9.1', action: 'check', answer: 'approve' },
      { lesson: 'The wait was long', source: 'review', action: 'accepted', answer: '' },
    ])
  })
})

describe('DW-2: a source removed, its part missing and the rest unchanged', () => {
  for (const [name, key] of [['agent-runs.jsonl', 'tokens'], ['RETRO.md', 'lessons']]) {
    it(`without ${name}: ${key} is missing`, async () => {
      const whole = await run(top())
      const less = await run(top({ skip: [name] }))
      expect(less.data[key]).toEqual({ missing: expect.stringContaining('not there') })
      for (const other of KEYS.filter((k) => k !== key && k !== 'made' && k !== 'repo')) expect(less.data[other]).toEqual(whole.data[other])
    })
  }
  it('without the README the approvals figure is missing and the escalation figures stay', async () => {
    const whole = await run(top())
    const less = await run(top({ skip: ['README.md'] }))
    expect(less.data.questions).toEqual({ ...whole.data.questions, approvals: { missing: 'README.md is not there' } })
    for (const other of ['tokens', 'runs', 'stages', 'lessons']) expect(less.data[other]).toEqual(whole.data[other])
  })
  it('without ESCALATIONS.md the three escalation figures are missing, approvals stay', async () => {
    const r = await run(top({ skip: ['ESCALATIONS.md'] }))
    expect(r.data.questions.approvals).toBe(2)
    for (const key of ['escalationsOwner', 'escalationsLead', 'open']) expect(r.data.questions[key]).toHaveProperty('missing')
  })
  it('both question sources gone: the part is missing', async () => {
    expect((await run(top({ skip: ['README.md', 'ESCALATIONS.md'] }))).data.questions).toHaveProperty('missing')
  })
  it('each store of runs and stages removed: its rows say missing, the others stay', async () => {
    const whole = await run(top())
    const noChecks = await run(top(), { checks: [] })
    expect(noChecks.data.runs.find((x) => x.kind === 'check-records').runs).toHaveProperty('missing')
    expect(noChecks.data.runs.filter((x) => x.kind !== 'check-records')).toEqual(whole.data.runs.filter(
      (x) => !['own-tests', 'light-check'].includes(x.kind)))
    const noEvents = await run(top(), { events: null })
    expect(noEvents.data.runs.find((x) => x.kind === 'broker').runs).toHaveProperty('missing')
    const noStatus = await run(top({ skip: ['STATUS.md'] }))
    expect(noStatus.data.stages.find((x) => x.stage === 'worker-stages').failures).toHaveProperty('missing')
    expect(noStatus.data.runs).toEqual(whole.data.runs)
  })
  it('every runs and stages source gone: both parts are missing', async () => {
    const r = await run(top({ skip: ['STATUS.md'] }), { checks: [], reruns: [], events: null })
    expect(r.data.runs).toHaveProperty('missing')
    expect(r.data.stages).toHaveProperty('missing')
  })
  it('sources that are there and hold none of the epic give 0, not missing', async () => {
    const r = await run(top({ log: [], esc: '# Escalations\n\n', status: '# S\n\n## Worker stages\n\n',
      retro: '# R\n\nNo repeat problems found.\n' }),
    { checks: [check({ epic: '8-other' })], reruns: [rerun({ epic: '8-other' })], events: JSON.stringify(event({ what: '10.1 x' })) })
    expect(r.data.tokens).toEqual([])
    expect(r.data.questions).toMatchObject({ escalationsOwner: 0, escalationsLead: 0, open: 0 })
    expect(r.data.runs.find((x) => x.kind === 'rerun')).toMatchObject({ runs: 0, failed: 0, ranS: 0 })
    expect(r.data.runs.find((x) => x.kind === 'broker')).toMatchObject({ runs: 0, failed: 0, waitedS: 0 })
    expect(r.data.stages).toEqual([{ stage: 'check-rerun', failures: 0, loops: 0 }])
    expect(r.data.lessons).toEqual([])
  })
  it('with every source gone, no figure is 0', async () => {
    const r = await run(top({ skip: ['agent-runs.jsonl', 'README.md', 'ESCALATIONS.md', 'STATUS.md', 'RETRO.md'] }),
      { checks: [], reruns: [], events: null })
    expect(JSON.stringify(r.data)).not.toMatch(/:\s*0[,}\s]/)
  })
})

describe('DW-3: a source that is there and cannot be read', () => {
  it('a broken record chain is missing for its rows, never smaller', async () => {
    const chain = () => { throw new Error("the check records' chain is broken at x.jsonl line 3") }
    const r = await run(top(), { checks: chain })
    expect(r.data.runs.find((x) => x.kind === 'check-records').runs).toEqual({ missing: expect.stringContaining('chain') })
    expect(r.data.stages.find((x) => x.stage === 'check-records').failures).toHaveProperty('missing')
  })
  it('a token log with bad lines gives rows and the number skipped', async () => {
    const r = await run(top({ log: [hook(), 'not json', '{"a":1}', hook({ inTokens: -1 })] }))
    expect(r.data.tokens).toMatchObject({ rows: [{ stage: 'build', in: 10 }], skipped: 3 })
  })
  it('broker events with bad lines and stage lines out of shape count as skipped', async () => {
    const events = `${JSON.stringify(event())}\n{oops\n`
    const r = await run(top({ status: `${STATUS}- not a stage line\n` }), { events })
    expect(r.data.runs).toMatchObject({ skipped: 1 })
    expect(r.data.stages).toMatchObject({ skipped: 1 })
  })
  it('a token log that is a link is missing', async () => {
    const root = top({ skip: ['agent-runs.jsonl'] })
    const real = join(root, 'real.jsonl')
    writeFileSync(real, `${JSON.stringify(hook())}\n`)
    symlinkSync(real, join(root, 'docs', 'epics', EPIC, '_evidence', 'agent-runs.jsonl'))
    expect((await run(root)).data.tokens).toEqual({ missing: 'the token log is a link' })
  })
})

describe('DW-4: tokens equal usage.mjs --json', () => {
  it('matches the totals and each stage, with so-far lines present', async () => {
    const T = '2026-12-09T10:00:00.000Z'
    const lines = [
      hook({ agentType: 'main', agentId: 'sess2', stage: null, model: 'model-c', inTokens: 100, outTokens: 50, end: T }),
      hook({ agentType: 'main', agentId: 'sess2', stage: null, model: 'model-c', inTokens: 7, outTokens: 3, cacheRead: 2,
        cacheWrite: 1, after: T, end: '2026-12-09T11:00:00.000Z' }),
      hook({ stage: 'build', agentId: 'w', inTokens: 5, outTokens: 5 }),
      hook({ stage: 'build', agentId: 'w', inTokens: 9, outTokens: 9 }),
      ...LOG,
    ]
    const root = top({ log: lines })
    const r = await run(root)
    const { usageOf } = await loadUsage()
    const usage = await usageOf(root, EPIC, { loadRecords: async () => ({ missing: true }) })
    const sumOf = (rows, key) => rows.reduce((s, t) => s + t[key], 0)
    const all = r.data.tokens
    expect(sumOf(all, 'out')).toBe(usage.total.output)
    expect(sumOf(all, 'in') + sumOf(all, 'cacheWrite')).toBe(usage.total.newInput)
    expect(sumOf(all, 'cacheRead')).toBe(usage.total.cacheRead)
    for (const stage of usage.stages) {
      const mine = all.filter((t) => t.stage === stage.stage)
      expect(sumOf(mine, 'out')).toBe(stage.output)
      expect(sumOf(mine, 'in') + sumOf(mine, 'cacheWrite')).toBe(stage.newInput)
      expect(sumOf(mine, 'cacheRead')).toBe(stage.cacheRead)
    }
    expect(all.find((t) => t.stage === 'lead' && t.model === 'model-c')).toMatchObject({ in: 107 + 100, out: 53 + 20 })
  })
})

describe('DW-5: questions to the owner', () => {
  it('counts dated approval records and owner answers, the lead apart', async () => {
    expect((await run(top())).data.questions).toEqual({ approvals: 2, escalationsOwner: 2, escalationsLead: 1, open: 1 })
  })
  it('counts three dated records, and ignores a bad record or a withdrawn entry', async () => {
    const readme = README.replace('not needed: no screens', `2026-12-01, the owner: "${WORDS}"`)
    const esc = `# Escalations\n\n${entry(1, 'withdrawn', '')}${entry(2, 'answered', '2026-12-04, the owner: "ok"')}`
    expect((await run(top({ readme, esc }))).data.questions).toEqual({ approvals: 3, escalationsOwner: 1,
      escalationsLead: 0, open: 0 })
    expect((await run(top({ readme: '## Approvals\n\n- **Plan approved**: soon\n' }))).data.questions.approvals).toBe(0)
  })
})

describe('DW-6: lessons', () => {
  it('"No repeat problems found." gives an empty list', async () => {
    expect((await run(top({ retro: '# Retro\n\nNo repeat problems found.\n' }))).data.lessons).toEqual([])
  })
  it('no RETRO.md gives missing', async () => {
    expect((await run(top({ skip: ['RETRO.md'] }))).data.lessons).toEqual({ missing: 'RETRO.md is not there' })
  })
  it('a retro with neither a table nor the line is missing; the template row is not a lesson', async () => {
    expect((await run(top({ retro: '# Retro\n\nnothing here\n' }))).data.lessons).toHaveProperty('missing')
    expect((await run(top({ retro: readFileSync(TEMPLATE, 'utf8') }))).data.lessons).toEqual([])
  })
})

describe('DW-7: nothing private in the file', () => {
  it('holds no escalation question, path outside the repo, user name or transcript text', async () => {
    const retro = '# R\n\n| Lesson | Source | Action | Where / why | Answer |\n|---|---|---|---|---|\n' +
      '| Zed saw /var/zed/secret/notes.txt fail | /etc/other/x | check | y | |\n'
    const root = top({ retro, esc: ESC.replace(/a secret question text\?/g, 'SECRET-QUESTION-TEXT') })
    const log = [hook({ transcript: 'TRANSCRIPT-TEXT', command: 'rm -rf CMD-TEXT' }), 'TRANSCRIPT-LINE']
    const text = log.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')
    writeFileSync(join(root, 'docs', 'epics', EPIC, '_evidence', 'agent-runs.jsonl'), text)
    const r = await run(root, { user: 'zed' })
    const body = readFileSync(r.path, 'utf8')
    for (const word of ['SECRET-QUESTION-TEXT', 'TRANSCRIPT', 'CMD-TEXT', '/var/zed', '/etc/other', 'zed', 'Zed']) {
      expect(body).not.toContain(word)
    }
    expect(r.data.lessons[0].lesson).toBe('[user] saw [path] fail')
    expect(body).not.toContain(root)
  })
})

describe('DW-8: same sources, same file; by rename; bad folder is usage', () => {
  it('two runs differ only in made', async () => {
    const root = top()
    const a = await run(root, { now: '2026-12-10T00:00:00.000Z' })
    const first = readFileSync(a.path, 'utf8')
    const b = await run(root, { now: '2026-12-11T00:00:00.000Z' })
    expect(readFileSync(b.path, 'utf8').replace('2026-12-11', '2026-12-10')).toBe(first)
    expect(readdirSync(join(root, 'docs', 'epics', EPIC, '_evidence')).sort()).toEqual(['agent-runs.jsonl', 'epic-data.json'])
  })
  it('never writes through a link at the target', async () => {
    const root = top()
    const elsewhere = join(root, 'elsewhere.json')
    writeFileSync(elsewhere, 'keep')
    symlinkSync(elsewhere, join(root, 'docs', 'epics', EPIC, '_evidence', 'epic-data.json'))
    const r = await run(root)
    expect(r.code).toBe(1)
    expect(readFileSync(elsewhere, 'utf8')).toBe('keep')
    rmSync(r.path)
    expect((await run(root)).code).toBe(0)
    expect(lstatSync(r.path).isFile()).toBe(true)
  })
  it('a bad folder, none, two, or a folder that is not there is exit 2 and writes nothing', async () => {
    const root = top()
    const { main } = await load()
    for (const args of [[], ['../x'], ['9-sample', 'x'], ['8-nothing'], ['Bad Name']]) {
      expect(await main(args, system(root, {}, []))).toBe(2)
    }
    expect(readdirSync(join(root, 'docs', 'epics', EPIC, '_evidence'))).toEqual(['agent-runs.jsonl'])
  })
  it('a file over 1 MiB is refused (exit 1)', async () => {
    const big = Array.from({ length: 6000 }, (_, i) => hook({ model: `model-${i}-${'x'.repeat(100)}` }))
    const r = await run(top({ log: big }))
    expect(r.code).toBe(1)
    expect(r.data).toBeNull()
  })
  it('started as a file it checks its argument; importing runs nothing', () => {
    const r = spawnSync(process.execPath, [SOURCE, 'nonsense folder'], { cwd: top(), encoding: 'utf8' })
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('usage: node .saen/epic-data.mjs <epic folder>')
  })
})

describe('DW-9: the retro template', () => {
  const text = readFileSync(TEMPLATE, 'utf8')
  it('has the four sections, where the figures come from, and not recorded', () => {
    for (const heading of ['## Failures by stage', '## Loops', '## Waits', '## Questions to the owner']) {
      expect(text).toContain(heading)
    }
    expect(text).toContain('epic-data.mjs')
    expect(text.match(/not recorded/g).length).toBeGreaterThanOrEqual(4)
    for (const part of ['`stages`', '`runs`', '`questions`']) expect(text).toContain(part)
  })
  it('a retro filled from the 1.8.3 template (the same lesson table) is still read', async () => {
    expect((await run(top({ retro: RETRO }))).data.lessons).toHaveLength(2)
  })
})
