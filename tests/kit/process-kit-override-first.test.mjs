/**
 * process-kit-override-first.test.mjs: kit 1.9.0, story 112.9: override first.
 *
 * A refusal that is not a hard safety rule reads SAEN_GUARD_OVERRIDE before its slow work (git, a log, a mockup walk);
 * the hard rules are one exported list; the overridable patterns are one exported list. Each case works in a
 * temporary state folder and a stand-in worker; none reads the real home, state folder or session logs.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as lease from '../../kit/core/.saen/require-lease.mjs'

const GUARD = join(__dirname, '..', '..', 'kit', 'guard', '.saen')
const scratch = []
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })))
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-override-first-')))
  scratch.push(d)
  return d
}
/** A lease system that records what is appended instead of writing the real log. */
const recorder = () => {
  const lines = []
  return { lines, system: { ...lease.SYSTEM, env: () => ({}), repo: async () => 'repo', append: async (line) => void lines.push(line), now: () => 0, cwd: () => '/x' } }
}
const REASON = 'the owner said go on'

describe('T1: the allow-list and overrideFirst (DW-9)', () => {
  it('the overridable patterns are the five of 1.8.7 (and the epic PR line), exported once', () => {
    expect(lease.OVERRIDABLE.slice(0, 5)).toEqual(['approvals <epic>', 'approvals slow check', 'checks batch', 'pair <rule>', 'require-lease'])
    expect(['approvals 12-demo', 'approvals slow check: git commit in /x', 'checks batch 12-demo', 'pair file', 'require-lease --needs a', 'gh pr create'].map(lease.overridable)).toEqual(Array(6).fill(true))
    expect(['git push', 'hooks', 'kill', 'records', 'approvalsx'].map(lease.overridable)).toEqual(Array(5).fill(false))
  })
  it('overrideFirst logs each override with checked: false (and ownerOnly when asked); a pattern on no list refuses', async () => {
    const { lines, system } = recorder()
    expect(await lease.overrideFirst('approvals slow check', [REASON], { ownerOnly: true }, system)).toBe(true)
    expect(await lease.overrideFirst('pair file', [REASON], {}, system)).toBe(true)
    expect(await lease.overrideFirst('git push main', [REASON], {}, system)).toBe(false)
    expect(await lease.overrideFirst('pair file', ['ab'], {}, system)).toBe(false)
    expect(lines.map(({ pattern, reason, checked, ownerOnly }) => ({ pattern, reason, checked, ownerOnly }))).toEqual([
      { pattern: 'approvals slow check', reason: REASON, checked: false, ownerOnly: true },
      { pattern: 'pair file', reason: REASON, checked: false, ownerOnly: undefined },
    ])
  })
})

// ── T2: override first, the hard list, the one list of keys ──────────────────

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const timing = await import(join(GUARD, 'guard-timing.mjs'))
const first = await import(join(GUARD, 'override-first.mjs'))
const SLOW_REFUSALS = { dirs: [], refusals: [{ pattern: 'approvals slow check: git commit in /x', override: undefined }] }
/** The helper guard-timing.mjs is given: a worker that never ends, and the kit's own files (guard-records.mjs is not given). */
const helperOf = (slowPassable = () => SLOW_REFUSALS) => ({
  LIMIT_MS: 8000,
  kitModule: async (name) => (name === './guard-records.mjs' ? null : import(join(existsSync(join(GUARD, name)) ? GUARD : CORE, name))),
  runWorker: () => Object.assign(new Promise(() => {}), { progress: {} }),
  withLimit: async () => ({ slow: true }),
  slowPassable,
  settle: async () => null,
})
/** Runs fn with the state folder and the override set; returns the override log's lines. */
async function withOverride(value, fn) {
  const state = temp()
  const saved = [process.env.SAEN_STATE_DIR, process.env.SAEN_GUARD_OVERRIDE]
  process.env.SAEN_STATE_DIR = state
  if (value === undefined) delete process.env.SAEN_GUARD_OVERRIDE
  else process.env.SAEN_GUARD_OVERRIDE = value
  try {
    const result = await fn()
    const file = join(state, 'guard-overrides.jsonl')
    return { result, logged: existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [] }
  } finally {
    for (const [n, name] of ['SAEN_STATE_DIR', 'SAEN_GUARD_OVERRIDE'].entries()) {
      if (saved[n] === undefined) delete process.env[name]
      else process.env[name] = saved[n]
    }
  }
}
const ask = { kind: 'command', gits: [{ cwd: '/x', args: [], override: undefined }], logs: [] }

describe('T2: override first in the command guard (DW-1, DW-2)', () => {
  it('an approvals check is never passed before it runs: a slow one refuses, override or not, and logs nothing', async () => {
    for (const value of [undefined, 'ab', REASON]) {
      const { result, logged } = await withOverride(value, () => timing.timedVerdict(helperOf(), ask, { gate: /x/, input: {}, notes: [], slow: 'slow' }))
      expect(result.key).toBe('slow')
      expect(logged).toEqual([])
    }
  })
  it('DW-2: each hard rule refuses with an override set, with the words, and logs nothing', async () => {
    const requests = { dates: { dates: true }, gitEnv: { gitEnv: true }, logs: { logs: [{ writes: true, paths: [] }] }, refFiles: { refFiles: true },
      keys: { keys: true }, unreadable: { unreadable: true } }
    expect(Object.keys(requests)).toEqual(first.HARD.map((one) => one.name).filter((name) => name !== 'refWrite'))
    for (const [name, fields] of Object.entries(requests)) {
      const rule = first.HARD.find((one) => one.name === name).rule
      const { result, logged } = await withOverride(REASON, () => timing.timedVerdict(helperOf(() => null), { ...ask, ...fields }, { gate: /x/, input: {}, notes: [], slow: 'slow' }))
      expect(result.text, name).toBe(`No override passes this refusal: ${rule}.`)
      expect(logged, name).toEqual([])
    }
    const rule = first.HARD.find((one) => one.name === 'refWrite').rule // a ref write on a slow path: slowPassable gives null
    const { result } = await withOverride(REASON, () => timing.timedVerdict(helperOf(() => null), ask, { gate: /x/, input: {}, notes: [], slow: 'slow' }))
    expect(result.text).toBe(`No override passes this refusal: ${rule}.`)
  })
})

describe('an override that cannot be logged', () => {
  it('the owner bar refusal names the log and the error in one line', async () => {
    const helper = { kitModule: async (name) => (name === './require-lease.mjs' ? { ...lease, ownerPass: async () => ({ offset: 1 }) } : {}) }
    const verdict = { refusals: [{ pattern: 'approvals 12-demo', override: REASON, lines: ['command-guard: not approved.'] }] }
    const state = temp()
    mkdirSync(join(state, 'guard-overrides.jsonl')) // the log cannot be written
    const saved = process.env.SAEN_STATE_DIR
    process.env.SAEN_STATE_DIR = state
    try {
      const { before } = await first.ownerBar(helper, verdict, {})
      expect(before).toHaveLength(1)
      expect(before[0].startsWith(`override not logged: ${join(state, 'guard-overrides.jsonl')}: `)).toBe(true)
    } finally {
      if (saved === undefined) delete process.env.SAEN_STATE_DIR
      else process.env.SAEN_STATE_DIR = saved
    }
  })
})

describe('T2: the hard line on a fixed refusal line (DW-2)', () => {
  it('a worker that answers with the fixed line still ends with the hard words', async () => {
    const helper = { ...helperOf(() => null), runWorker: () => Object.assign(Promise.resolve({ line: 'command-guard: dates are not set.' }), { progress: {} }), withLimit: (p) => p }
    const { result } = await withOverride(REASON, () => timing.timedVerdict(helper, { ...ask, dates: true }, { gate: /x/, input: {}, notes: [], slow: 'slow' }))
    expect(result.text).toBe(`No override passes this refusal: ${first.HARD[0].rule}.`)
    expect(result.before).toBe('dates are not set.')
  })
})

describe('T2: the one list of refusal keys and the size caps (DW-9, DW-15)', () => {
  const read = (...path) => readFileSync(join(__dirname, '..', '..', 'kit', ...path), 'utf8')
  it('DW-9: every refusal key of the four guards is on the overridable list or the hard list, and none is on both', () => {
    const commandGuard = read('guard', '.saen', 'command-guard.mjs')
    const reasons = /const REASONS = \{([\s\S]*?)\n\}/.exec(commandGuard)[1]
    const keys = new Set([...reasons.matchAll(/^ {2}([a-zA-Z]+):/gm)].map((m) => m[1]))
    for (const text of [commandGuard, read('guard', '.saen', 'approvals-guard.mjs'), read('guard', '.saen', 'pair-guard.mjs'), read('core', '.saen', 'check-gate.mjs')]) {
      for (const m of text.matchAll(/(?:\{ key: |refuse\(|Refusal\()'([a-zA-Z]+)'/g)) keys.add(m[1])
    }
    keys.delete('slow') // the slow line is the overridable key `slow`
    const listed = [...Object.keys(first.OVERRIDABLE_KEYS), ...first.HARD_KEYS]
    expect([...keys].filter((key) => !listed.includes(key))).toEqual([])
    expect(Object.keys(first.OVERRIDABLE_KEYS).filter((key) => first.HARD_KEYS.includes(key))).toEqual([])
    expect(Object.values(first.OVERRIDABLE_KEYS).every((pattern) => lease.OVERRIDABLE.includes(pattern))).toBe(true)
  })
  it('119.19 DW-6: the carried approvals key `carried` (checklist-guard.mjs) is a hard key, never an overridable one', () => {
    const keys = [...read('guard', '.saen', 'checklist-guard.mjs').matchAll(/\{ key: '([a-zA-Z-]+)'/g)].map((m) => m[1])
    expect(keys).toEqual(expect.arrayContaining(['checklist', 'carried']))
    expect(keys.filter((key) => !first.HARD_KEYS.includes(key))).toEqual([])
    expect(Object.keys(first.OVERRIDABLE_KEYS)).not.toContain('carried')
    expect(first.OWNER_KEYS).not.toContain('carried')
  })
  it('DW-15: call sites only in command-guard.mjs and approvals-guard.mjs; the new module stays under 300 lines', () => {
    const lines = (...path) => read(...path).split('\n').length - 1
    expect(lines('guard', '.saen', 'command-guard.mjs')).toBeLessThanOrEqual(1701)
    expect(lines('guard', '.saen', 'approvals-guard.mjs')).toBeLessThanOrEqual(501)
    expect(lines('guard', '.saen', 'override-first.mjs')).toBeLessThan(300)
    expect(lines('guard', '.saen', 'pair-guard.mjs')).toBeLessThan(500)
    expect(lines('core', '.saen', 'check-gate.mjs')).toBeLessThanOrEqual(494) // 119.3: epic PR rules import (R20)
    for (const name of ['guard/.saen/agent-start-guard.mjs', 'core/.saen/story-ready.mjs']) expect(lines(...name.split('/'))).toBeLessThan(500)
  })
})

// ── T3: the pair guard ───────────────────────────────────────────────────────

describe('T3: override first in the pair guard; diff-review in its stage list (DW-1, DW-13)', () => {
  const pairHelper = (listed = false) => ({ KIT_TOP: temp(), PAIR_FILES: ['.saen/pair-guard.mjs'], kitListed: () => listed,
    kitModule: async (name) => import(join(['./override-first.mjs', './pair-files.mjs'].includes(name) ? GUARD : CORE, name)) })
  const request = (more = {}) => ({ unreadable: false, files: [], added: [], sessions: [], ...more })
  it('DW-1: a good override passes the pair rules unchecked, logged; none, a short one, or a rule with no override does not', async () => {
    const { result, logged } = await withOverride(REASON, () => first.pairFirst(pairHelper(), request()))
    expect(result).toBe(true)
    expect(logged.map(({ pattern, checked }) => ({ pattern, checked }))).toEqual([{ pattern: 'pair rules not checked', checked: false }])
    for (const [value, more] of [[undefined, {}], ['ab', {}], [REASON, { files: ['/x'] }], [REASON, { added: ['/x'] }], [REASON, { sessions: [{}] }], [REASON, { unreadable: true }]]) {
      const run = await withOverride(value, () => first.pairFirst(pairHelper(), request(more)))
      expect([value, run.result, run.logged]).toEqual([value, false, []])
    }
  })
  it('a pair file the lock lists but that is gone takes no override', async () => {
    const run = await withOverride(REASON, () => first.pairFirst(pairHelper(true), request()))
    expect([run.result, run.logged]).toEqual([false, []])
  })
  it('DW-13: the agent stage list holds diff-review', async () => {
    const { STAGES } = await import(join(GUARD, 'pair-guard.mjs'))
    expect(STAGES).toContain('diff-review')
  })
})

// ── T5: the agent-start guard (R89) ─────────────────────────────────────────

describe('T5: the agent-start guard takes no override for an approvals, failed or fixed refusal', () => {
  async function run(verdict, value = REASON) {
    const dir = join(temp(), '.saen')
    mkdirSync(dir, { recursive: true })
    for (const from of [CORE, GUARD]) for (const name of readdirSync(from).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(from, name), join(dir, name))
    const guard = await import(join(dir, 'agent-start-guard.mjs'))
    const payload = Buffer.from(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { prompt: 'p', subagent_type: 'x' }, cwd: '/x' }))
    const errors = []
    const { result, logged } = await withOverride(value, () => guard.main([], {
      stdin: async () => payload, err: (text) => errors.push(text), env: () => process.env, limitMs: 8000,
      decide: async () => verdict, records: () => null,
    }))
    return { result, logged, errors: errors.join('') }
  }
  it('an approvals refusal is refused on the agent\'s own reason, with the owner-away words', async () => {
    const got = await run({ refusals: [{ pattern: 'approvals 12-demo', lines: ['agent-start-guard: epic 12-demo is not approved.'] }] })
    expect([got.result, got.logged]).toEqual([2, []])
    expect(got.errors).toContain(lease.OWNER_AWAY)
  })
  it('failed and fixed refusals take no override; a pair agent refusal does', async () => {
    for (const verdict of [{ failed: true }, { key: 'internal' }, { line: 'agent-start-guard: a builder start must name its story (STORY-<id>)' }]) {
      const got = await run(verdict)
      expect([got.result, got.logged]).toEqual([2, []])
    }
    const pair = await run({ refusals: [{ pattern: 'pair agent', lines: ['agent-start-guard: not on the list.'] }] })
    expect([pair.result, pair.logged.map((one) => one.pattern)]).toEqual([0, ['pair agent']])
  })
})
