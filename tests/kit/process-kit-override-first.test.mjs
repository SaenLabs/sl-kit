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
import { dirname, join } from 'node:path'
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
  kitModule: async (name) => (name === './guard-records.mjs' ? null : import(join(name === './override-first.mjs' ? GUARD : CORE, name))),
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
  it('DW-1: a good override passes within 1 s while the worker never ends, and is logged unchecked', async () => {
    const began = Date.now()
    const { result, logged } = await withOverride(REASON, () => timing.timedVerdict(helperOf(), ask, { gate: /x/, input: {}, notes: [], slow: 'slow' }))
    expect(result).toBeNull()
    expect(Date.now() - began).toBeLessThan(1000)
    expect(logged.map(({ pattern, reason, checked, ownerOnly }) => ({ pattern, reason, checked, ownerOnly }))).toEqual([
      { pattern: 'approvals slow check: git commit in /x', reason: REASON, checked: false, ownerOnly: true }])
  })
  it('without an override, or with one out of range, the slow check refuses as before and logs nothing', async () => {
    for (const value of [undefined, 'ab']) {
      const { result, logged } = await withOverride(value, () => timing.timedVerdict(helperOf(), ask, { gate: /x/, input: {}, notes: [], slow: 'slow' }))
      expect(result).toEqual({ key: 'slow' })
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
  it('DW-15: call sites only in command-guard.mjs and approvals-guard.mjs; the new module stays under 300 lines', () => {
    const lines = (...path) => read(...path).split('\n').length - 1
    expect(lines('guard', '.saen', 'command-guard.mjs')).toBeLessThanOrEqual(1701)
    expect(lines('guard', '.saen', 'approvals-guard.mjs')).toBeLessThanOrEqual(501)
    expect(lines('guard', '.saen', 'override-first.mjs')).toBeLessThan(300)
    expect(lines('guard', '.saen', 'pair-guard.mjs')).toBeLessThan(500)
    expect(lines('core', '.saen', 'check-gate.mjs')).toBeLessThanOrEqual(489)
    for (const name of ['guard/.saen/agent-start-guard.mjs', 'core/.saen/story-ready.mjs']) expect(lines(...name.split('/'))).toBeLessThan(500)
  })
})

// ── T3: the pair guard ───────────────────────────────────────────────────────

describe('T3: override first in the pair guard; diff-review in its stage list (DW-1, DW-13)', () => {
  const pairHelper = () => ({ kitModule: async (name) => import(join(name === './override-first.mjs' ? GUARD : CORE, name)) })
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
  it('DW-13: the agent stage list holds diff-review', async () => {
    const { STAGES } = await import(join(GUARD, 'pair-guard.mjs'))
    expect(STAGES).toContain('diff-review')
  })
})

// ── T5: overrideFirst() in the agent-start guard and story-ready (DW-14) ─────

describe('T5: the agent-start guard and story-ready read the override first (DW-14)', () => {
  /** A folder holding every kit file, as a repo's .saen/ does, so the guard finds require-lease.mjs beside it. */
  async function lab() {
    const dir = join(temp(), '.saen')
    mkdirSync(dir, { recursive: true })
    for (const from of [CORE, GUARD]) for (const name of readdirSync(from).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(from, name), join(dir, name))
    return dir
  }
  it('the agent-start guard passes a good override within 1 s while the check never ends, logged unchecked and owner-only', async () => {
    const dir = await lab()
    const guard = await import(join(dir, 'agent-start-guard.mjs'))
    const payload = Buffer.from(JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { prompt: 'p', subagent_type: 'x' }, cwd: '/x' }))
    const errors = []
    const began = Date.now()
    const { result, logged } = await withOverride(REASON, () => guard.main([], {
      stdin: async () => payload, err: (text) => errors.push(text), env: () => process.env, limitMs: 8000,
      decide: () => new Promise(() => {}), records: () => null, settle: async () => null,
    }))
    expect(result).toBe(0)
    expect(Date.now() - began).toBeLessThan(1000)
    expect(errors).toEqual([])
    expect(logged.map(({ pattern, checked, ownerOnly }) => ({ pattern, checked, ownerOnly }))).toEqual([{ pattern: 'approvals agent start', checked: false, ownerOnly: true }])
  })
  it('story-ready logs a good override before its check runs (a story that is not there still exits 2)', async () => {
    const dir = await lab()
    const ready = await import(join(dir, 'story-ready.mjs'))
    const errors = []
    const system = { ...ready.SYSTEM, cwd: () => dirname(dir), env: (name) => process.env[name], err: (text) => errors.push(text), out: () => {} }
    const { result, logged } = await withOverride(REASON, () => ready.main(['--story', 'docs/epics/1-x/stories/STORY-1.1-a.md'], system))
    expect(result).toBe(2)
    expect(logged.map(({ pattern, checked }) => ({ pattern, checked }))).toEqual([{ pattern: 'approvals story-ready', checked: false }])
    const none = await withOverride(undefined, () => ready.main(['--story', 'docs/epics/1-x/stories/STORY-1.1-a.md'], system))
    expect(none.logged).toEqual([])
  })
})
