/**
 * process-kit-model-check.test.mjs: the model check over the token log, `kit/core/.saen/model-check.mjs` (story 106.23).
 *
 * Each case makes a temporary top folder with docs/epics/9-fixture/ (the fixture stories under
 * tests/fixtures/kit/model-check/stories and a token log written by the case), imports the script and calls its main
 * with a system whose root is that folder; two cases run it with node, as a lead does.
 *
 * KIT_MODEL_CHECK_SCRIPT can name another copy of the script (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_MODEL_CHECK_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'model-check.mjs')
const FIXTURE = join(REPO, 'tests', 'fixtures', 'kit', 'model-check')
const EPIC = '9-fixture'
const FABLE_LINE = 'fable runs only the design attack, the security review and the final review'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})

const load = () => import(pathToFileURL(SCRIPT).href)

/** A top folder with the fixture stories; `log` is the token log's text (null: no log file). */
function top(log, { stories = true } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-model-check-')))
  scratch.push(root)
  const epic = join(root, 'docs', 'epics', EPIC)
  mkdirSync(join(epic, '_evidence'), { recursive: true })
  if (stories) cpSync(join(FIXTURE, 'stories'), join(epic, 'stories'), { recursive: true })
  if (log !== null) writeFileSync(join(epic, '_evidence', 'agent-runs.jsonl'), log)
  return { root, log: join(epic, '_evidence', 'agent-runs.jsonl') }
}

/** A hook line (agent-runs.mjs's schema). */
const hook = (fields) =>
  JSON.stringify({ time: '2026-12-08T10:00:00.000Z', agentId: 'a1', agentType: 'x', stage: 'build', model: 'claude-sonnet-x', inTokens: 1, outTokens: 1, cacheRead: 0, cacheWrite: 0, minutes: 1, ...fields })
/** A 1.7.0 line of the 8 keys. */
const old = (fields) => JSON.stringify({ date: '2026-12-08', story: '-', stage: 'other', model: 'opus', tokens: 1, minutes: 1, kind: 'agent', note: null, ...fields })

async function check(log, args = ['--epic', EPIC], options) {
  const { main } = await load()
  const { root } = typeof log === 'object' && log !== null ? log : top(log, options)
  const out = []
  const err = []
  const code = await main(args, { platform: 'linux', root, out: (t) => out.push(t), err: (t) => err.push(t) })
  const lines = out.join('').split('\n').filter(Boolean)
  return { code, lines, findings: lines.slice(1), err: err.join('') }
}

describe('DW-3: the tier of a model name', () => {
  it.each([
    ['claude-fable-x', 'fable'],
    ['claude-opus-5-5', 'opus'],
    ['Claude-Sonnet-4', 'sonnet'],
    ['haiku', 'haiku'],
    ['opus-sonnet-mix', 'opus'],
    ['sonnet-then-opus', 'opus'],
    ['gpt-x', 'unknown'],
    [null, 'unknown'],
  ])('%s is %s', async (model, tier) => {
    const { tierOf } = await load()
    expect(tierOf(model)).toBe(tier)
    expect(tierOf(model)).toBe(tier) // the same answer every run
  })

  it('an unknown model is printed, never a failure', async () => {
    const r = await check(`${hook({ agentId: 'u1', stage: 'research', model: 'gpt-x' })}\n${hook({ agentId: 'u2', stage: 'merge', model: null })}\n`)
    expect(r.code).toBe(0)
    expect(r.findings).toEqual(['model-check: u1 research on unknown: model unknown', 'model-check: u2 merge on unknown: model unknown'])
  })

  it('reads both schemas and the fixture log: the fable final-review and security-review lines pass', async () => {
    const r = await check(readFileSync(join(FIXTURE, 'agent-runs.jsonl'), 'utf8'))
    expect(r.code).toBe(0)
    expect(r.lines[0]).toBe('model-check: 5 lines read, 0 skipped, 1 findings, 1 stage unknown, 0 on fable outside its stages')
    expect(r.findings).toEqual(['model-check: s1 - on opus: stage unknown'])
  })
})

describe('DW-4: the stage table, a row each', () => {
  // [stage, story, model, expected finding or null]
  const rows = [
    ['research', null, 'sonnet', null],
    ['research', null, 'opus', 'research on opus: off the stage table (wants sonnet)'],
    ['tests', null, 'sonnet', null],
    ['tests', null, 'haiku', 'tests on haiku: off the stage table (wants sonnet)'],
    ['walk', null, 'sonnet', null],
    ['walk', null, 'opus', 'walk on opus: off the stage table (wants sonnet)'],
    ['checks', null, 'sonnet', null],
    ['checks', null, 'opus', 'checks on opus: off the stage table (wants sonnet)'],
    ['stories', null, 'opus', null],
    ['stories', null, 'sonnet', 'stories on sonnet: off the stage table (wants opus)'],
    ['build', '9.1', 'sonnet', null],
    ['build', '9.1', 'opus', 'build on opus: escalated'],
    ['build', '9.1', 'haiku', 'build on haiku: off the stage table (wants sonnet)'],
    ['build', '9.2', 'opus', null],
    ['build', '9.2', 'sonnet', 'build on sonnet: off the stage table (wants opus)'],
    ['build', '9.3', 'sonnet', 'build on sonnet: story model unknown'],
    ['build', '9.4', 'opus', 'build on opus: story model unknown'],
    ['build', '9.9', 'sonnet', 'build on sonnet: story model unknown'],
    ['build', null, 'sonnet', 'build on sonnet: story model unknown'],
    ['merge', null, 'sonnet', null],
    ['merge', null, 'opus', null],
    ['merge', null, 'haiku', 'merge on haiku: off the stage table (wants sonnet or opus)'],
    ['fix', '9.1', 'sonnet', null],
    ['fix', '9.1', 'opus', null],
    ['fix', '9.1', 'haiku', 'fix on haiku: off the stage table (wants opus or sonnet)'],
    ['fix', '9.3', 'opus', null],
    ['fix', '9.3', 'sonnet', 'fix on sonnet: story model unknown'],
    ['fix-review', null, 'fable', null], // 119.20 DW-6: a fix-diff pass is logged as fix-review, on Fable
    ['fix-review', null, 'opus', 'fix-review on opus: off the stage table (wants fable)'],
    ['fix-review', null, 'sonnet', 'fix-review on sonnet: off the stage table (wants fable)'],
    ['final-review', null, 'opus', null],
    ['final-review', null, 'fable', null],
    ['final-review', null, 'sonnet', 'final-review on sonnet: off the stage table (wants opus or fable)'],
    ['security-review', null, 'fable', null],
    ['security-review', null, 'opus', 'security-review on opus: off the stage table (wants fable)'],
    ['design-attack', null, 'fable', null],
    ['design-attack', null, 'opus', 'design-attack on opus: off the stage table (wants fable)'],
    ['other', null, 'sonnet', null],
    ['other', null, 'opus', null],
    ['other', null, 'haiku', null],
  ]
  it.each(rows)('%s (story %s) on %s', async (stage, story, model, finding) => {
    const r = await check(`${hook({ agentId: 'r1', stage, model: `claude-${model}-x`, ...(story === null ? {} : { story }) })}\n`)
    expect(r.code).toBe(0)
    expect(r.findings).toEqual(finding === null ? [] : [`model-check: r1 ${finding}`])
  })

  it('the table is frozen and has exactly the stages of the contract', async () => {
    const { STAGE_TABLE } = await load()
    expect(Object.isFrozen(STAGE_TABLE)).toBe(true)
    expect(Object.keys(STAGE_TABLE).sort()).toEqual(
      ['research', 'tests', 'walk', 'checks', 'stories', 'build', 'merge', 'fix', 'fix-review', 'final-review', 'security-review', 'design-attack', 'other'].sort(),
    )
  })

  it('a hook line with a stage text the table does not know counts as other', async () => {
    const r = await check(`${hook({ agentId: 'o1', stage: 'lunch', model: 'claude-fable-x' })}\n`)
    expect(r.code).toBe(1)
    expect(r.findings).toEqual([`model-check: o1 ran other on fable: ${FABLE_LINE}`])
  })
})

describe('DW-5: exit 1 only for fable outside its stages, or no log', () => {
  it.each(['research', 'tests', 'walk', 'checks', 'stories', 'build', 'merge', 'fix', 'other'])('fable on %s fails', async (stage) => {
    const r = await check(`${hook({ agentId: 'f1', stage, story: '9.2', model: 'claude-fable-x' })}\n`)
    expect(r.code).toBe(1)
    expect(r.findings).toEqual([`model-check: f1 ran ${stage} on fable: ${FABLE_LINE}`])
  })

  it.each(['design-attack', 'security-review', 'final-review', 'fix-review'])('fable on %s passes', async (stage) => {
    const r = await check(`${hook({ stage, model: 'claude-fable-x' })}\n`)
    expect(r.code).toBe(0)
    expect(r.findings).toEqual([])
  })

  it('a hand-written 1.7.0 line of fable on final-review passes', async () => {
    const r = await check(`${old({ stage: 'final-review', model: 'fable' })}\n`)
    expect(r.code).toBe(0)
    expect(r.lines[0]).toBe('model-check: 1 lines read, 0 skipped, 0 findings, 0 stage unknown, 0 on fable outside its stages')
  })

  it('a 1.7.0 line of fable on build fails, shown by its line number', async () => {
    const r = await check(`${old({ stage: 'research', model: 'sonnet' })}\n\n${old({ stage: 'build', story: '9.2', model: 'fable' })}\n`)
    expect(r.code).toBe(1)
    expect(r.findings).toEqual([`model-check: line-3 ran build on fable: ${FABLE_LINE}`])
  })

  it('PR-B M9: a line on fable with stage null is stage unknown, counted, and fails (exit 1); on another tier it passes', async () => {
    const r = await check(`${hook({ agentId: 'n1', stage: null, model: 'claude-fable-x' })}\n${hook({ agentId: 'n2', stage: null })}\n`)
    expect(r.code).toBe(1)
    expect(r.lines[0]).toContain('2 stage unknown, 1 on fable outside its stages')
    expect(r.findings).toEqual(['model-check: n1 - on fable: stage unknown', 'model-check: n2 - on sonnet: stage unknown'])
    const main = await check(`${hook({ agentId: 'm1', agentType: 'main', stage: null, model: 'claude-fable-x' })}\n`)
    expect(main.code).toBe(1)
    const other = await check(`${hook({ agentId: 'n2', stage: null })}\n`)
    expect([other.code, other.lines[0]]).toEqual([0, 'model-check: 1 lines read, 0 skipped, 1 findings, 1 stage unknown, 0 on fable outside its stages'])
  })

  it('the failing lines come first, before the other findings', async () => {
    const r = await check(`${hook({ agentId: 'p1', stage: 'research', model: 'claude-opus-x' })}\n${hook({ agentId: 'p2', stage: 'walk', model: 'claude-fable-x' })}\n`)
    expect(r.code).toBe(1)
    expect(r.findings).toEqual([`model-check: p2 ran walk on fable: ${FABLE_LINE}`, 'model-check: p1 research on opus: off the stage table (wants sonnet)'])
  })

  it('no log: exit 1 with the line', async () => {
    const r = await check(null)
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([`model-check: no token log for ${EPIC}`])
  })

  it('no epic folder: exit 1 with the same line', async () => {
    const r = await check('', ['--epic', '8-missing'])
    expect(r.code).toBe(1)
    expect(r.lines).toEqual(['model-check: no token log for 8-missing'])
  })

  it('an empty log: exit 0, nothing read', async () => {
    const r = await check('')
    expect(r.code).toBe(0)
    expect(r.lines).toEqual(['model-check: 0 lines read, 0 skipped, 0 findings, 0 stage unknown, 0 on fable outside its stages'])
  })
})

describe('break-it: the log as 106.22 reads it', () => {
  it('a log that is a link is not read, named, exit 1', async () => {
    const t = top(null)
    const real = join(t.root, 'elsewhere.jsonl')
    writeFileSync(real, `${hook({})}\n`)
    symlinkSync(real, t.log)
    const r = await check(t)
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([`model-check: docs/epics/${EPIC}/_evidence/agent-runs.jsonl is a symbolic link: not read`])
  })

  it('an _evidence folder that is a link is not read', async () => {
    const t = top(null)
    const evidence = join(t.root, 'docs', 'epics', EPIC, '_evidence')
    rmSync(evidence, { recursive: true })
    const real = join(t.root, 'real-evidence')
    mkdirSync(real)
    writeFileSync(join(real, 'agent-runs.jsonl'), `${hook({})}\n`)
    symlinkSync(real, evidence)
    const r = await check(t)
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([`model-check: docs/epics/${EPIC}/_evidence is a symbolic link: not read`])
  })

  it('a 6 MiB log is not read, named, exit 1', async () => {
    const line = `${hook({})}\n`
    const r = await check(line.repeat(Math.ceil((6 * 1024 * 1024) / line.length)))
    expect(r.code).toBe(1)
    expect(r.lines).toEqual([`model-check: docs/epics/${EPIC}/_evidence/agent-runs.jsonl is over 5 MiB: not read`])
  })

  it('a 1 MB line is skipped and named; the lines around it are read', async () => {
    const long = hook({ agentId: 'x'.repeat(1_000_000) })
    const r = await check(`${hook({ agentId: 'b1', stage: 'build', story: '9.1', model: 'claude-fable-x' })}\n${long}\n${hook({ agentId: 'b3', stage: 'research' })}\n`)
    expect(r.code).toBe(1)
    expect(r.lines[0]).toBe('model-check: 3 lines read, 1 skipped, 1 findings, 0 stage unknown, 1 on fable outside its stages')
    expect(r.findings).toEqual([`model-check: b1 ran build on fable: ${FABLE_LINE}`, 'model-check: line 2: longer than 65536 bytes: skipped'])
  })

  it('lines of neither shape are skipped and named, exit 0', async () => {
    const r = await check(['not json', '[1]', '{"date":"2026-12-08"}', old({ stage: 'lunch' }), old({ model: 'Opus!' }), hook({ agentId: 7 }), hook({ model: 3 })].join('\n'))
    expect(r.code).toBe(0)
    expect(r.findings).toEqual([
      'model-check: line 1: not UTF-8 JSON: skipped',
      'model-check: line 2: not a JSON object: skipped',
      'model-check: line 3: neither a hook line nor a 1.7.0 line: skipped',
      'model-check: line 4: stage is not one of the known stages: skipped',
      'model-check: line 5: model is not 1 to 64 of a-z 0-9 . -: skipped',
      'model-check: line 6: agentId is not text: skipped',
      'model-check: line 7: model is not text or null: skipped',
    ])
  })

  it('a printed agent id is cut and has its odd characters replaced', async () => {
    const r = await check(`${hook({ agentId: 'a b\u001b[31m‮', stage: 'research', model: 'claude-opus-x' })}\n`)
    expect(r.findings).toEqual(['model-check: a?b??31m? research on opus: off the stage table (wants sonnet)'])
  })

  it('a story file that is a link gives story model unknown', async () => {
    const t = top(`${hook({ agentId: 'l1', stage: 'build', story: '9.5', model: 'claude-sonnet-x' })}\n`)
    symlinkSync(join(FIXTURE, 'stories', 'STORY-9.1-sonnet-story.md'), join(t.root, 'docs', 'epics', EPIC, 'stories', 'STORY-9.5-link.md'))
    const r = await check(t)
    expect(r.findings).toEqual(['model-check: l1 build on sonnet: story model unknown'])
  })
})

describe('DW-6: conventions', () => {
  it('prints at most 200 lines, then the count of the rest', async () => {
    const log = Array.from({ length: 250 }, (_, i) => hook({ agentId: `m${i}`, stage: 'research', model: 'claude-opus-x' })).join('\n')
    const r = await check(log)
    expect(r.code).toBe(0)
    expect(r.lines).toHaveLength(201)
    expect(r.lines[0]).toContain('250 lines read, 0 skipped, 250 findings')
    expect(r.lines[200]).toBe('… and 51 more')
  })

  it.each([[[]], [['--epic']], [['--epic', '../x']], [['--epic', EPIC, '--epic', EPIC]], [['--story', EPIC]]])('bad arguments %j: exit 2', async (args) => {
    const r = await check('', args)
    expect(r.code).toBe(2)
    expect(r.err).toContain('usage: node .saen/model-check.mjs --epic <folder>')
  })

  it('a system that is neither Linux nor macOS: exit 3', async () => {
    const { main } = await load()
    const err = []
    expect(await main(['--epic', EPIC], { platform: 'win32', root: '/', out: () => {}, err: (t) => err.push(t) })).toBe(3)
    expect(err.join('')).toContain('not supported on win32')
  })

  it('importing runs nothing; the file stays within 500 lines / 40,960 bytes, and starts no process', async () => {
    await load()
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.split('\n').length).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
    expect(text).not.toMatch(/child_process|spawn|execFile|writeFile|appendFile|\bfetch\(/)
  })

  it('run with node from its own folder, as a lead runs it: the exit code and the lines', () => {
    const t = top(`${hook({ agentId: 'c1', stage: 'build', story: '9.1', model: 'claude-fable-x' })}\n`)
    mkdirSync(join(t.root, '.saen'))
    cpSync(SCRIPT, join(t.root, '.saen', 'model-check.mjs'))
    const r = spawnSync(process.execPath, ['.saen/model-check.mjs', '--epic', EPIC], { cwd: t.root, encoding: 'utf8' })
    expect(r.status).toBe(1)
    expect(r.stdout).toContain(`model-check: c1 ran build on fable: ${FABLE_LINE}`)
    const ok = spawnSync(process.execPath, [join(t.root, '.saen', 'model-check.mjs'), '--epic', '8-none'], { cwd: tmpdir(), encoding: 'utf8' })
    expect(ok.status).toBe(1)
    expect(ok.stdout).toBe('model-check: no token log for 8-none\n')
  })
})

describe('119.20 DW-6: fix-review runs on the Fable tier', () => {
  it('STAGE_TABLE gives fix-review fable only; the header names the fix-review stage on Fable, not the final-review one', async () => {
    const { STAGE_TABLE } = await load()
    expect(STAGE_TABLE['fix-review'].tiers).toEqual(['fable'])
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text).toContain('a fix-diff pass is logged as fix-review, on Fable')
    expect(text).not.toContain('a Fable fix-diff pass is logged as final-review')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(350)
  })
})
