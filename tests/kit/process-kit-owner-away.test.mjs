/**
 * process-kit-owner-away.test.mjs: kit 1.9.0, story 112.9: a refusal only the owner can pass says so.
 *
 * An approvals refusal ends with the owner-away words and its C1 line has `ownerOnly: true`; any other refusal carries
 * neither; an override of an owner-only refusal passes only with the owner's own words quoted; an override taken before
 * the check is logged `checked: false`; the check-gate's records guard covers the three guard logs. Each case works in a
 * temporary state folder; none reads the real home, state folder or session logs.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as lease from '../../kit/core/.saen/require-lease.mjs'
import * as gateFile from '../../kit/core/.saen/check-gate.mjs'

const GUARD = join(__dirname, '..', '..', 'kit', 'guard', '.saen')
const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const timing = await import(join(GUARD, 'guard-timing.mjs'))
const first = await import(join(GUARD, 'override-first.mjs'))
const WORDS = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.'

const scratch = []
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })))
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-owner-away-')))
  scratch.push(d)
  return d
}
const helperOf = (verdict, slowPassable = () => null) => ({
  LIMIT_MS: 8000,
  kitModule: async (name) => import(join(name === './override-first.mjs' || name === './guard-records.mjs' ? GUARD : CORE, name)).catch(() => null),
  runWorker: () => Object.assign(Promise.resolve(verdict), { progress: {} }),
  withLimit: (promise) => promise,
  slowPassable,
  settle: async (v, env) => (lease.overrideReason(env) === null ? v.refusals.at(-1).lines : null),
})
const REFUSAL = { refusals: [{ pattern: 'approvals 12-demo', lines: ['command-guard: epic 12-demo is not approved.'] }] }
async function inState(fn, override) {
  const state = temp()
  const saved = [process.env.SAEN_STATE_DIR, process.env.SAEN_GUARD_OVERRIDE]
  process.env.SAEN_STATE_DIR = state
  if (override === undefined) delete process.env.SAEN_GUARD_OVERRIDE
  else process.env.SAEN_GUARD_OVERRIDE = override
  try {
    const result = await fn(state)
    const lines = (name) => (existsSync(join(state, name)) ? readFileSync(join(state, name), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
    return { result, state, overrides: lines('guard-overrides.jsonl'), refusals: lines('guard-refusals.jsonl') }
  } finally {
    for (const [n, name] of ['SAEN_STATE_DIR', 'SAEN_GUARD_OVERRIDE'].entries()) {
      if (saved[n] === undefined) delete process.env[name]
      else process.env[name] = saved[n]
    }
  }
}
const input = { session_id: 'aaaaaaa1-0000-4000-8000-000000000001', cwd: '/nonexistent-repo', hook_event_name: 'PreToolUse' }
const ARGS = { gate: /x/, input, notes: [], slow: 'slow' }
const kept = (helper, result, key) => timing.keepRefusal(helper, input, { guard: 'command-guard', key, ms: 5, line: `command-guard: ${result.text}` })

describe('T4: the owner-away words and ownerOnly (DW-4, DW-5)', () => {
  it('DW-4: an approvals refusal ends with the owner-away words and its C1 line has ownerOnly: true', async () => {
    const helper = helperOf(REFUSAL)
    const { result, refusals } = await inState(async () => {
      const found = await timing.timedVerdict(helper, { kind: 'command' }, ARGS)
      await kept(helper, found, found.key)
      return found
    })
    expect(result.key).toBe('approvals')
    expect(result.text).toBe(`epic 12-demo is not approved.\n${WORDS}`)
    expect(result.text.endsWith(lease.OWNER_AWAY)).toBe(true)
    expect(refusals.map((one) => [one.key, one.ownerOnly])).toEqual([['approvals', true]])
  })
  it('DW-5: a refusal that is not owner-only has no owner-away words and ownerOnly: false', async () => {
    const helper = helperOf({ slow: true })
    const { result, refusals } = await inState(async () => {
      const found = await timing.timedVerdict({ ...helper, withLimit: async () => ({ slow: true }) }, { kind: 'command' }, ARGS)
      await kept(helper, found, found.key)
      return found
    })
    expect(result.key).toBe('slow')
    expect(JSON.stringify(result)).not.toContain('Only the owner')
    expect(refusals.map((one) => [one.key, one.ownerOnly])).toEqual([['slow', false]])
  })
})

describe('T4: the owner-only override (DW-6, DW-10, DW-11)', () => {
  const OWNER_WORDS = 'go ahead and merge the whole thing now'
  const log = (dir, text, time) => {
    const path = join(dir, 'session.jsonl')
    writeFileSync(path, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: time, message: { role: 'user', content: text } })}\n`)
    return path
  }
  /** The state folder holds one refusal line of `approvals` at `time` for the repo; the transcript holds the owner's words at `said`. */
  async function bar(reason, { said = '2026-12-08T10:05:00.000Z', refused = '2026-12-08T10:00:00.000Z', quoteable = true } = {}) {
    return inState(async (state) => {
      const helper = helperOf(REFUSAL)
      const R = await helper.kitModule('./guard-records.mjs')
      writeFileSync(join(state, 'guard-refusals.jsonl'), `${JSON.stringify({ time: refused, repo: R.repoOf(input.cwd), guard: 'command-guard', key: 'approvals', ms: 1, line: 'x', ownerOnly: true })}\n`)
      const path = log(state, quoteable ? `Please ${OWNER_WORDS}.` : 'something else entirely', said)
      return first.ownerBar(helper, REFUSAL, { ...input, transcript_path: path }, reason)
    }, reason)
  }
  it('DW-10: a reason that quotes a newer owner message passes, logged with ownerOnly, session and offset', async () => {
    const run = await bar(`the owner wrote: ${OWNER_WORDS}`)
    expect(run.result).toEqual({ pass: true })
    expect(run.overrides).toHaveLength(1)
    expect(run.overrides[0]).toMatchObject({ pattern: 'approvals 12-demo', ownerOnly: true, session: input.session_id })
    expect(typeof run.overrides[0].offset).toBe('number')
  })
  it('DW-10: free text, a quote of an older message, or no earlier refusal gets the owner-away words and logs nothing', async () => {
    for (const run of [await bar('owner said yes to everything here'), await bar(`the owner wrote: ${OWNER_WORDS}`, { said: '2026-12-08T09:00:00.000Z' }),
      await bar('x'.repeat(10), { quoteable: false })]) {
      expect(run.result.text.endsWith(lease.OWNER_AWAY)).toBe(true)
      expect(run.overrides).toEqual([])
    }
  })
  it('DW-10: other refusals keep free text (an override outside owner-only quotes nothing)', async () => {
    const run = await inState(() => first.ownerBar(helperOf({ slow: true }), { slow: true }, input, 'free text reason'), 'free text reason')
    expect(run.result).toBeNull()
  })
  it('DW-6 and DW-11: an override taken before the check is logged checked: false and ownerOnly: true', async () => {
    const run = await inState(() => timing.timedVerdict(helperOf(REFUSAL, () => ({ dirs: [], refusals: [{ pattern: 'approvals slow check', override: undefined }] })), { kind: 'command' }, ARGS), 'free text reason')
    expect(run.result).toBeNull()
    expect(run.overrides.map(({ pattern, checked, ownerOnly }) => ({ pattern, checked, ownerOnly }))).toEqual([{ pattern: 'approvals slow check', checked: false, ownerOnly: true }])
  })
})
