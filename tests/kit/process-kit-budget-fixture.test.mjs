/**
 * process-kit-budget-fixture.test.mjs — story 112.11 part a (DW-1): the speed-budget fixture generator works at a
 * small size, its log is shaped as approvals-transcript.mjs reads it, it cleans up, and its folder holds only the
 * generator.
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ownerMessages } from '../../kit/core/.saen/approvals-transcript.mjs'
import { makeBudgetFixture, OWNER_TAIL } from '../fixtures/budget/make-budget-fixture.mjs'

describe('budget fixture generator', () => {
  it('builds a repo with linked mockups and a log of the size asked, then removes it', () => {
    const f = makeBudgetFixture({ mockups: 12, logBytes: 2 * 1024 * 1024 })
    try {
      expect(readdirSync(join(f.repo, f.epic, '_evidence', 'mockups'))).toHaveLength(12)
      const story = readFileSync(join(f.repo, f.epic, 'stories', 'STORY-900.1-screens.md'), 'utf8')
      expect(story.match(/_evidence\/mockups\/screen-/g)).toHaveLength(12)
      expect(existsSync(join(f.repo, '.git'))).toBe(true)
      const size = statSync(f.log).size
      expect(size).toBeGreaterThanOrEqual(2 * 1024 * 1024)
      expect(size).toBeLessThan(2 * 1024 * 1024 + OWNER_TAIL)
      const lines = readFileSync(f.log, 'utf8').trimEnd().split('\n')
      const typed = lines.map((l) => JSON.parse(l)).filter((o) => o.origin?.kind === 'human').map((o) => o.message.content)
      expect(typed).toContain('Ready to implement')
    } finally { f.remove() }
    expect(existsSync(f.root)).toBe(false)
  })

  it('gives the owner records to the transcript reader', async () => {
    const f = makeBudgetFixture({ mockups: 2, logBytes: 1024 * 1024 })
    try {
      const r = await ownerMessages(f.log, { uid: () => null, cacheDir: null, maxRead: 256 * 1024 * 1024 })
      expect(r.ok).toBe(true)
      expect(r.messages.map((m) => m.text)).toContain('Ready to implement')
    } finally { f.remove() }
  })

  it('leaves only the generator in its folder', () => {
    expect(readdirSync(join(__dirname, '..', 'fixtures', 'budget'))).toEqual(['make-budget-fixture.mjs'])
  })
})
