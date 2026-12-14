/**
 * process-kit-usage.test.mjs — story 108.3: `node .saen/usage.mjs <epic folder> [--json]`, the usage of one epic per
 * stage and per story from the token log, and its check runs from check-records.mjs (a stub reader here, through the
 * system: 108.1 writes the real one in the same batch).
 *
 * Each case makes a throwaway top folder with a fixture log, and calls main() with a system of its own: the root, the
 * output and the record reader. Two cases start the script as a file, as a repo runs it.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'

const SOURCE = fileURLToPath(new URL('../../kit/core/.saen/usage.mjs', import.meta.url))
const LINES = fileURLToPath(new URL('../../kit/core/.saen/usage-lines.mjs', import.meta.url))
const EPIC = '9-sample'
const NO_LOG = `usage: no token log for ${EPIC} (turn the hook on: node .saen/watchman.mjs hooks --print)\n`

afterAll(cleanup)

const load = () => import(pathToFileURL(SOURCE).href)

let agents = 0
/** A hook line as agent-runs.mjs writes it, of its own agent run; `over` replaces keys (undefined removes one). */
function hookLine(over = {}) {
  const line = {
    time: '2026-12-09T10:00:00.000Z',
    agentId: `a${(agents += 1)}`,
    agentType: 'general-purpose',
    stage: 'build',
    story: '9.1',
    branch: 'story/9.1',
    model: 'model-a',
    inTokens: 10,
    outTokens: 20,
    cacheRead: 30,
    cacheWrite: 40,
    minutes: 5,
    start: '2026-12-09T09:55:00.000Z',
    end: '2026-12-09T10:00:00.000Z',
    ...over,
  }
  for (const key of Object.keys(line)) if (line[key] === undefined) delete line[key]
  return line
}
const oldLine = (over = {}) => ({ date: '2026-12-01', story: '9.1', stage: 'build', model: 'model-a', tokens: 500, minutes: 3, kind: 'agent', note: null, ...over })

/** A top folder with the epic's log of these lines (objects as JSON, texts as they are). */
function top(lines, { epic = EPIC } = {}) {
  const root = scratch('usage-')
  mkdirSync(join(root, 'docs', 'epics', epic, '_evidence'), { recursive: true })
  if (lines !== undefined) {
    const text = lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')
    writeFileSync(join(root, 'docs', 'epics', epic, '_evidence', 'agent-runs.jsonl'), `${text}\n`)
  }
  return root
}

/** Contract-shaped check records (108.1's Record line). */
const record = (over = {}) => ({
  v: 1,
  time: '2026-12-09T12:34:56.000Z',
  kind: 'own-tests',
  story: '9.1',
  epic: EPIC,
  commit: 'a'.repeat(40),
  clean: true,
  files: [{ path: 'tests/a.test.mjs', sha256: 'b'.repeat(64) }],
  exit: 0,
  signal: null,
  ranS: 90,
  lease: null,
  what: '9.1',
  argv: 'c'.repeat(64),
  ...over,
})

/** main() with a system of its own; `records` is what the stub reader gives, or a loadRecords of the test's own. */
async function run(root, args, { records = [], loadRecords } = {}) {
  const { main, SYSTEM } = await load()
  const out = []
  const err = []
  const asked = []
  const system = {
    ...SYSTEM,
    root,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    loadRecords: loadRecords ?? (async () => ({ read: (filter) => (asked.push(filter), records) })),
  }
  const code = await main(args, system)
  return { code, out: out.join(''), err: err.join(''), asked }
}

/** The text under a `## <heading>` up to the next `## `. */
function section(text, heading) {
  const lines = text.split('\n')
  const from = lines.indexOf(`## ${heading}`)
  if (from === -1) return ''
  const rest = lines.slice(from + 1)
  const to = rest.findIndex((l) => l.startsWith('## '))
  return (to === -1 ? rest : rest.slice(0, to)).join('\n')
}
/** The table rows of a text, cells trimmed (an escaped `\|` stays in its cell). */
const rows = (text) =>
  text
    .split('\n')
    .filter((l) => l.startsWith('| '))
    .map((l) => l.slice(2, -2).split(/ (?<!\\)\| /).map((c) => c.trim()))

const EVERY_STAGE = [
  ['research', 'research'], ['stories', 'plan'], ['plan', 'plan'], ['design-attack', 'plan'],
  ['build', 'build'], ['tests', 'build'],
  ['merge', 'merge'], ['checks', 'checks'], ['batch-check', 'checks'],
  ['final', 'final'], ['walk', 'walk'],
  ['security-review', 'review'], ['final-review', 'review'], ['fix-review', 'review'],
  ['fix', 'fix'], ['release', 'release'], ['banana', 'other'], [null, 'other'],
]

describe('108.3 DW-3: the By stage and By story tables', () => {
  /** One agent of each stage (output 1 each), a main-session line, a 1.7.0 line and a bad line. */
  const fixture = () => [
    ...EVERY_STAGE.map(([stage], i) => hookLine({ agentId: `a${i}`, stage, inTokens: 1, outTokens: 1, cacheRead: 1, cacheWrite: 1, minutes: 1 })),
    hookLine({ agentId: 'sess', agentType: 'main', stage: 'build', story: undefined, model: 'model-b', inTokens: 100, outTokens: 200, cacheRead: 300, cacheWrite: 400, minutes: 60, start: '2026-12-09T08:00:00.000Z', end: '2026-12-09T11:30:00.000Z' }),
    oldLine(),
    '{not json',
  ]

  it("prints the contract's rows in order, its columns, the groups and a total row", async () => {
    const r = await run(top(fixture()), [EPIC])
    expect(r.code, r.err).toBe(0)
    const stage = section(r.out, 'By stage')
    const table = rows(stage)
    expect(table[0]).toEqual(['Stage', 'Agents', 'Minutes', 'First start', 'Last end', 'Output', 'New input', 'Cache read', 'Models'])
    const body = table.slice(1).filter((cells) => cells[0] !== '---')
    expect(body.map((cells) => cells[0])).toEqual(['plan', 'research', 'build', 'merge', 'checks', 'final', 'walk', 'review', 'fix', 'release', 'other', 'lead', 'total'])
    const agents = Object.fromEntries(body.map((cells) => [cells[0], Number(cells[1])]))
    expect(agents).toEqual({ plan: 3, research: 1, build: 2, merge: 1, checks: 2, final: 1, walk: 1, review: 3, fix: 1, release: 1, other: 2, lead: 1, total: 19 })
    const build = body.find((cells) => cells[0] === 'build')
    expect(build).toEqual(['build', '2', '2', '2026-12-09 09:55', '2026-12-09 10:00', '2', '4', '2', 'model-a'])
    const lead = body.find((cells) => cells[0] === 'lead')
    expect(lead).toEqual(['lead', '1', '60', '2026-12-09 08:00', '2026-12-09 11:30', '200', '500', '300', 'model-b'])
    const total = body.find((cells) => cells[0] === 'total')
    expect(total).toEqual(['total', '19', '78', '2026-12-09 08:00', '2026-12-09 11:30', '218', '536', '318', 'model-a, model-b'])
  })

  it("puts a 1.7.0 line's tokens in a note under the first table, never split, and names the bad line", async () => {
    const r = await run(top(fixture()), [EPIC])
    const stage = section(r.out, 'By stage')
    expect(stage).toContain('Note: 1.7.0 lines: 1 (500 tokens, 3 minutes). They have no split into output, new input and cache read')
    expect(rows(stage).find((cells) => cells[0] === 'total').slice(5, 8)).toEqual(['218', '536', '318'])
    expect(section(r.out, 'Skipped lines')).toContain('- line 21: not UTF-8 JSON: skipped')
  })

  it('prints By story, one row a line, with the lead as `lead`', async () => {
    const r = await run(top(fixture()), [EPIC])
    const table = rows(section(r.out, 'By story'))
    expect(table[0]).toEqual(['Story', 'Stage', 'Model', 'Start', 'End', 'Minutes', 'Output', 'New input', 'Cache read'])
    const body = table.slice(1)
    expect(body).toHaveLength(19)
    expect(body[0]).toEqual(['9.1', 'research', 'model-a', '2026-12-09 09:55', '2026-12-09 10:00', '1', '1', '2', '1'])
    expect(body.at(-1)).toEqual(['-', 'lead', 'model-b', '2026-12-09 08:00', '2026-12-09 11:30', '60', '200', '500', '300'])
  })

  it('shows - for a time that is unknown (a line with no start or end)', async () => {
    const r = await run(top([hookLine({ start: undefined, end: undefined, minutes: null })]), [EPIC])
    const build = rows(section(r.out, 'By stage')).find((cells) => cells[0] === 'build')
    expect(build.slice(0, 5)).toEqual(['build', '1', '-', '-', '-'])
  })

  it('break-it: -5, a text and 1e30 as tokens are skipped and named, never summed', async () => {
    const r = await run(top([hookLine({ outTokens: -5 }), hookLine({ outTokens: '7' }), hookLine({ inTokens: 1e30 }), hookLine({ outTokens: 1 })]), [EPIC])
    expect(r.code).toBe(0)
    const skipped = section(r.out, 'Skipped lines')
    expect(skipped).toContain('- line 1: outTokens is not a whole number from 0: skipped')
    expect(skipped).toContain('- line 2: outTokens is not a whole number from 0: skipped')
    expect(skipped).toContain('- line 3: inTokens is not a whole number from 0: skipped')
    expect(rows(section(r.out, 'By stage')).find((cells) => cells[0] === 'total').slice(1, 2)).toEqual(['1'])
  })

  it('break-it: sums that would pass a safe integer skip the line that would do it', async () => {
    const big = Number.MAX_SAFE_INTEGER - 1
    const r = await run(top([hookLine({ outTokens: big }), hookLine({ outTokens: 5 })]), [EPIC])
    expect(section(r.out, 'Skipped lines')).toContain('- line 2: the tokens are too large: skipped')
  })

  it('break-it: a main line with a stage counts as lead only', async () => {
    const r = await run(top([hookLine({ agentType: 'main', stage: 'review' })]), [EPIC])
    const agents = Object.fromEntries(rows(section(r.out, 'By stage')).slice(1).map((cells) => [cells[0], cells[1]]))
    expect(agents.lead).toBe('1')
    expect(agents.review).toBe('0')
    expect(agents.build).toBe('0')
  })

  it('R13 M2: two lines of one agent run (a resumed agent, a resumed session): counted once, the last totals', async () => {
    const lines = [hookLine({ agentId: 'r1', outTokens: 100 }), hookLine({ agentId: 'r1', outTokens: 150 }),
      hookLine({ agentId: 's1', agentType: 'main', outTokens: 7 }), hookLine({ agentId: 's1', agentType: 'main', outTokens: 9 })]
    const r = await run(top(lines), [EPIC])
    expect(rows(section(r.out, 'By story')).slice(1)).toHaveLength(2)
    const stage = (name) => rows(section(r.out, 'By stage')).find((cells) => cells[0] === name)
    expect([stage('build')[1], stage('build')[5]]).toEqual(['1', '150'])
    expect([stage('lead')[1], stage('lead')[5]]).toEqual(['1', '9'])
    expect([stage('total')[1], stage('total')[5]]).toEqual(['2', '159'])
    // one id under two agent types is two runs
    const two = await run(top([hookLine({ agentId: 'x' }), hookLine({ agentId: 'x', agentType: 'main' })]), [EPIC])
    expect(rows(section(two.out, 'By story')).slice(1)).toHaveLength(2)
  })

  it('break-it: a story id like `12.1; rm` or with control characters is printed escaped', async () => {
    const r = await run(top([hookLine({ story: '12.1; rm | x' }), hookLine({ story: 'a\u001b[31mb‮' })]), [EPIC])
    const text = section(r.out, 'By story')
    expect(text).toContain('| 12.1; rm \\| x |')
    expect(text).toContain('a\\x1b\\[31mb\\u202e')
    expect(r.out).not.toMatch(/[\u001b‮]/)
  })

  it('DW-7: prints no agent id, branch, transcript text or path', async () => {
    const r = await run(top([hookLine({ agentId: 'secret-agent-id', branch: 'secret/branch' })]), [EPIC])
    expect(r.out).not.toContain('secret')
    const json = await run(top([hookLine({ agentId: 'secret-agent-id', branch: 'secret/branch' })]), [EPIC, '--json'])
    expect(json.out).not.toContain('secret')
  })
})

describe('108.3 DW-4: Check runs through check-records.mjs read()', () => {
  it('lists the epic records: kind, story or epic, commit, exit, minutes and time', async () => {
    const records = [record(), record({ kind: 'light-check', story: null, commit: 'd'.repeat(40), exit: 1, ranS: 30, time: '2026-12-09T13:00:00.000Z' })]
    const r = await run(top([hookLine()]), [EPIC], { records })
    expect(r.asked).toEqual([{ epic: EPIC }])
    const table = rows(section(r.out, 'Check runs'))
    expect(table[0]).toEqual(['Kind', 'Story or epic', 'Commit', 'Exit', 'Minutes', 'Time'])
    expect(table.slice(1)).toEqual([
      ['own-tests', '9.1', 'a'.repeat(12), '0', '1.5', '2026-12-09 12:34'],
      ['light-check', EPIC, 'd'.repeat(12), '1', '0.5', '2026-12-09 13:00'],
    ])
  })

  it('shows a signal when there is no exit code, and escapes a text from a record', async () => {
    const r = await run(top([hookLine()]), [EPIC], { records: [record({ exit: null, signal: 'SIGTERM', kind: 'own|tests\u0007' })] })
    expect(rows(section(r.out, 'Check runs'))[1].slice(0, 4)).toEqual(['own\\|tests\\x07', '9.1', 'a'.repeat(12), 'SIGTERM'])
  })

  it('without check-records.mjs beside it: `Check runs: not read (check-records.mjs not here)`; the rest prints', async () => {
    const r = await run(top([hookLine()]), [EPIC], { loadRecords: async () => ({ missing: true }) })
    expect(r.code).toBe(0)
    expect(r.out).toContain('Check runs: not read (check-records.mjs not here)')
    expect(rows(section(r.out, 'By stage')).length).toBeGreaterThan(5)
  })

  it('the real loader says the same when no check-records.mjs is beside the script', async () => {
    const root = top([hookLine()])
    mkdirSync(join(root, '.saen'))
    copyFileSync(SOURCE, join(root, '.saen', 'usage.mjs'))
    copyFileSync(LINES, join(root, '.saen', 'usage-lines.mjs')) // the reader beside it, as the core layer has it (110.5)
    const ran = spawnSync(process.execPath, [join(root, '.saen', 'usage.mjs'), EPIC], { cwd: root, encoding: 'utf8', timeout: 20000 })
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.stdout).toContain('Check runs: not read (check-records.mjs not here)')
    expect(ran.stdout).toContain('| build | 1 | 5 |')
  })

  it('break-it: a record store that cannot be read says why; the other tables still print', async () => {
    const r = await run(top([hookLine()]), [EPIC], { loadRecords: async () => ({ read: () => { throw new Error('store\nunreadable') } }) })
    expect(r.code).toBe(0)
    expect(r.out).toContain('Check runs: not read (store\\x0aunreadable)')
    expect(rows(section(r.out, 'By story')).slice(1)).toHaveLength(1)
  })

  it('says when there are no records for the epic', async () => {
    const r = await run(top([hookLine()]), [EPIC], { records: [] })
    expect(r.out).toContain(`Check runs: no records for ${EPIC}.`)
  })
})

describe('108.3 DW-5: --json and the exit codes', () => {
  it('--json prints one JSON object with the same figures', async () => {
    const root = top([hookLine(), hookLine({ agentType: 'main', story: undefined }), oldLine(), 'bad'])
    const r = await run(root, [EPIC, '--json'], { records: [record()] })
    expect(r.code).toBe(0)
    expect(r.out.trim().split('\n')).toHaveLength(1)
    const value = JSON.parse(r.out)
    expect(value.epic).toBe(EPIC)
    expect(value.stages.map((s) => s.stage)).toEqual(['plan', 'research', 'build', 'merge', 'checks', 'final', 'walk', 'review', 'fix', 'release', 'other', 'lead'])
    expect(value.stages[2]).toMatchObject({ agents: 1, minutes: 5, output: 20, newInput: 50, cacheRead: 30, models: ['model-a'], firstStart: '2026-12-09T09:55:00.000Z' })
    expect(value.total).toMatchObject({ stage: 'total', agents: 2, output: 40, newInput: 100, cacheRead: 60 })
    expect(value.old).toEqual({ lines: 1, tokens: 500, notReported: 0, minutes: 3 })
    expect(value.stories).toHaveLength(2)
    expect(value.checks.records[0]).toMatchObject({ kind: 'own-tests', commit: 'a'.repeat(12), exit: 0, minutes: 1.5 })
    expect(value.skipped).toEqual([{ line: 4, why: 'not UTF-8 JSON' }])
  })

  it.each([[[]], [['9_bad']], [['../9-sample']], [[EPIC, 'extra']], [[EPIC, '--json', '--json']], [['--json']]])('bad arguments %j: exit 2', async (args) => {
    const r = await run(top([hookLine()]), args)
    expect(r.code).toBe(2)
    expect(r.out).toBe('')
    expect(r.err).toContain('usage: node .saen/usage.mjs <epic folder> [--json]')
  })

  it('takes docs/epics/<name>/ as the folder too', async () => {
    expect((await run(top([hookLine()]), [`docs/epics/${EPIC}/`])).code).toBe(0)
  })

  it('a missing log: the hook line, exit 1', async () => {
    const r = await run(top(undefined), [EPIC])
    expect({ code: r.code, err: r.err, out: r.out }).toEqual({ code: 1, err: NO_LOG, out: '' })
    const root = scratch('usage-')
    mkdirSync(join(root, 'docs', 'epics', EPIC), { recursive: true })
    expect((await run(root, [EPIC])).err).toBe(NO_LOG)
  })

  it('a missing epic folder: exit 2', async () => {
    const r = await run(top([hookLine()]), ['8-other'])
    expect(r.code).toBe(2)
    expect(r.err).toBe('usage: docs/epics/8-other is not a folder\n')
  })

  it('break-it: a log that is a link, or _evidence a link, is not read: exit 2', async () => {
    const real = top([hookLine()])
    const linked = top(undefined)
    symlinkSync(join(real, 'docs', 'epics', EPIC, '_evidence', 'agent-runs.jsonl'), join(linked, 'docs', 'epics', EPIC, '_evidence', 'agent-runs.jsonl'))
    const r = await run(linked, [EPIC])
    expect({ code: r.code, out: r.out }).toEqual({ code: 2, out: '' })
    expect(r.err).toContain('is a symbolic link')

    const folder = scratch('usage-')
    mkdirSync(join(folder, 'docs', 'epics', EPIC), { recursive: true })
    symlinkSync(join(real, 'docs', 'epics', EPIC, '_evidence'), join(folder, 'docs', 'epics', EPIC, '_evidence'))
    const e = await run(folder, [EPIC])
    expect({ code: e.code, err: e.err }).toEqual({ code: 2, err: `usage: docs/epics/${EPIC}/_evidence is a symbolic link: not read\n` })
  })

  it('a log over 5 MiB: exit 2; one of 5 MiB is read', async () => {
    const root = top(undefined)
    const log = join(root, 'docs', 'epics', EPIC, '_evidence', 'agent-runs.jsonl')
    const line = `${JSON.stringify(hookLine())}\n`
    const fill = 5 * 1024 * 1024 - line.length
    writeFileSync(log, `${line}${' '.repeat(fill - 1)}\n`)
    expect((await run(root, [EPIC])).code).toBe(0)
    writeFileSync(log, `${line}${' '.repeat(fill)}\n`)
    const r = await run(root, [EPIC])
    expect({ code: r.code, err: r.err }).toEqual({ code: 2, err: `usage: docs/epics/${EPIC}/_evidence/agent-runs.jsonl is larger than 5 MiB: not read\n` })
  })

  it('started as a file: the same exit codes', () => {
    const root = top(undefined)
    mkdirSync(join(root, '.saen'))
    copyFileSync(SOURCE, join(root, '.saen', 'usage.mjs'))
    copyFileSync(LINES, join(root, '.saen', 'usage-lines.mjs')) // the reader beside it, as the core layer has it (110.5)
    const ran = (args) => spawnSync(process.execPath, [join(root, '.saen', 'usage.mjs'), ...args], { cwd: root, encoding: 'utf8', timeout: 20000 })
    expect(ran([EPIC])).toMatchObject({ status: 1, stdout: '', stderr: NO_LOG })
    expect(ran([]).status).toBe(2)
  })
})

describe('108.3 DW-7: size, names, importing', () => {
  it('stays within 500 lines and 40,960 bytes, and its lines within 120 characters', () => {
    const text = readFileSync(SOURCE, 'utf8')
    expect(text.split('\n').length).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
    expect(text.split('\n').filter((l) => [...l].length > 120)).toEqual([])
  })

  it('imports only Node built-ins and the reader, ./usage-lines.mjs (110.5), and importing runs nothing', async () => {
    const text = readFileSync(SOURCE, 'utf8')
    const from = [...text.matchAll(/^import\s[^;]*?from\s+'([^']+)'/gms)].map((m) => m[1])
    for (const name of from) expect(name).toMatch(/^(?:node:[a-z_/]+|\.\/usage-lines\.mjs)$/)
    const module = await load()
    expect(Object.isFrozen(module.SYSTEM)).toBe(true)
    expect(typeof module.main).toBe('function')
  })
})

describe('110.5: the one reader (usage-lines.mjs)', () => {
  const main = (over) => hookLine({ agentId: 's1', agentType: 'main', stage: null, story: undefined, ...over })

  it('DW-7: a log of 1.8.3 lines only gives the figures 1.8.3 printed (a fixture of each kind of line)', async () => {
    // a resumed agent and a resumed session (the hook logged each twice, the second with all its turns), a plain
    // agent, a main line of a second session, a 1.7.0 line and a bad line: the figures below are what usage.mjs
    // printed for this log at kit 1.8.3 (c8355bf)
    const lines = [
      hookLine({ agentId: 'r1', outTokens: 100, inTokens: 1, cacheWrite: 2, cacheRead: 3, minutes: 4 }),
      main({ outTokens: 7, inTokens: 1, cacheWrite: 1, cacheRead: 1, minutes: 2 }),
      hookLine({ agentId: 'p1', stage: 'plan', model: 'model-b', outTokens: 5, inTokens: 5, cacheWrite: 5, cacheRead: 5, minutes: 1 }),
      hookLine({ agentId: 'r1', outTokens: 150, inTokens: 2, cacheWrite: 3, cacheRead: 4, minutes: 6 }),
      main({ outTokens: 9, inTokens: 2, cacheWrite: 2, cacheRead: 2, minutes: 3 }),
      main({ agentId: 's2', outTokens: 11, inTokens: 3, cacheWrite: 3, cacheRead: 3, minutes: 1 }),
      oldLine(),
      'not json',
    ]
    const r = await run(top(lines), [EPIC, '--json'])
    expect(r.code).toBe(0)
    const usage = JSON.parse(r.out)
    const row = (name) => usage.stages.find((one) => one.stage === name)
    const pick = (one) => [one.agents, one.minutes, one.output, one.newInput, one.cacheRead, one.models]
    expect(pick(row('build'))).toEqual([1, 6, 150, 5, 4, ['model-a']])
    expect(pick(row('plan'))).toEqual([1, 1, 5, 10, 5, ['model-b']])
    expect(pick(row('lead'))).toEqual([2, 4, 20, 10, 5, ['model-a']])
    expect(pick(usage.total)).toEqual([4, 11, 175, 25, 14, ['model-a', 'model-b']])
    expect(usage.stories.map((one) => one.output)).toEqual([5, 150, 9, 11])
    expect(usage.old).toEqual({ lines: 1, tokens: 500, notReported: 0, minutes: 3 })
    expect(usage.skipped).toEqual([{ line: 8, why: 'not UTF-8 JSON' }])
  })

  it('a main line with `after` adds to the session\'s line before it; one without replaces it', async () => {
    const after = '2026-12-09T10:00:00.000Z'
    const lines = [
      main({ outTokens: 7, inTokens: 1, cacheWrite: 1, cacheRead: 1, minutes: 2 }),
      main({ outTokens: 3, inTokens: 2, cacheWrite: 2, cacheRead: 2, minutes: 1, after, start: '2026-12-09T10:01:00.000Z', end: '2026-12-09T10:05:00.000Z' }),
      main({ outTokens: 4, inTokens: 0, cacheWrite: 0, cacheRead: 0, minutes: 1, after, model: 'model-b' }),
    ]
    const r = await run(top(lines), [EPIC, '--json'])
    const lead = JSON.parse(r.out).stages.find((one) => one.stage === 'lead')
    expect(lead).toMatchObject({ agents: 1, minutes: 4, output: 14, newInput: 6, cacheRead: 3, models: ['model-a', 'model-b'] })
    expect(lead.firstStart).toBe('2026-12-09T09:55:00.000Z')
    expect(lead.lastEnd).toBe('2026-12-09T10:05:00.000Z')
    // a later line with no `after` (a 1.8.3 session end) holds the whole session again: it replaces
    const again = await run(top([...lines, main({ outTokens: 50, inTokens: 0, cacheWrite: 0, cacheRead: 0 })]), [EPIC, '--json'])
    expect(JSON.parse(again.out).stages.find((one) => one.stage === 'lead')).toMatchObject({ agents: 1, output: 50 })
  })

  it('break-it: an `after` that is not a time is skipped and named, not added', async () => {
    const r = await run(top([main({ outTokens: 7 }), main({ outTokens: 70, after: 'yesterday' }), main({ outTokens: 70, after: 5 })]), [EPIC, '--json'])
    const usage = JSON.parse(r.out)
    expect(usage.skipped).toEqual([{ line: 2, why: 'after is not an ISO time' }, { line: 3, why: 'after is not an ISO time' }])
    expect(usage.stages.find((one) => one.stage === 'lead').output).toBe(7)
  })
})
