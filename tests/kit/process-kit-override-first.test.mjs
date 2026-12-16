/**
 * process-kit-override-first.test.mjs: kit 1.9.0, story 112.9: override first.
 *
 * A refusal that is not a hard safety rule reads SAEN_GUARD_OVERRIDE before its slow work (git, a log, a mockup walk);
 * the hard rules are one exported list; the overridable patterns are one exported list. Each case works in a
 * temporary state folder and a stand-in worker; none reads the real home, state folder or session logs.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, existsSync } from 'node:fs'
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
