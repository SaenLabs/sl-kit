/**
 * process-kit-plan-page-split-stories.test.mjs: story 118.1. The plan page lists split stories (STORY-22.1a-name.md),
 * sorts them 22.1, 22.1a, 22.1b, 22.2, and fails by name on a STORY-*.md file it cannot match or read.
 * KIT_PLAN_PAGE_SCRIPT can name another copy of the script.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_PLAN_PAGE_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'plan-page.mjs')
const scratch = []
afterAll(() => scratch.forEach((d) => rmSync(d, { recursive: true, force: true })))
const ENV = { PATH: process.env.PATH ?? '', HOME: tmpdir(), LC_ALL: 'C' }
const story = (id, title) => `# Story ${id}: ${title}\n\n**Batch**: 1\n**Model**: sonnet\n\n## Goal\n\nGoal ${id}.\n\n## Done When\n\n- [ ] done\n`
function epic(files) {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), 'kit-plan-split-'))), 'epic')
  scratch.push(dir)
  mkdirSync(join(dir, 'stories'), { recursive: true })
  writeFileSync(join(dir, 'BRIEF.md'), '# Epic 22 brief\n\n## Goal\n\nOne goal.\n')
  writeFileSync(join(dir, 'BATCHES.md'), '# Epic 22: batches\n\n## Batch 1: all\n\n| Story | Model |\n|---|---|\n| 22.1 A | sonnet |\n')
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, 'stories', name), text)
  return dir
}
const run = (dir) => spawnSync(process.execPath, [SCRIPT, dir], { cwd: REPO, encoding: 'utf8', env: ENV })
const SPLIT = { 'STORY-22.2-d.md': story('22.2', 'Dee'), 'STORY-22.1b-c.md': story('22.1b', 'Cee'), 'STORY-22.1-a.md': story('22.1', 'Aye'), 'STORY-22.1a-b.md': story('22.1a', 'Bee') }

describe('plan page: split stories', () => {
  it('lists 22.1a and counts the real number', () => {
    const dir = epic(SPLIT)
    const r = run(dir)
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('(4 stories)')
    const html = readFileSync(join(dir, '_evidence', 'plan.html'), 'utf8')
    expect(html).toContain('id="s-22-1a"')
    expect(html).toContain('Bee')
  })
  it('sorts 22.1, 22.1a, 22.1b, 22.2', () => {
    const dir = epic(SPLIT)
    expect(run(dir).status).toBe(0)
    const html = readFileSync(join(dir, '_evidence', 'plan.html'), 'utf8')
    const at = ['s-22-1"', 's-22-1a"', 's-22-1b"', 's-22-2"'].map((a) => html.indexOf(`<section class="story" id="${a}`))
    expect(at.every((i) => i > 0)).toBe(true)
    expect([...at].sort((x, y) => x - y)).toEqual(at)
  })
  it('fails with its name on a STORY file that does not match', () => {
    const r = run(epic({ 'STORY-22.1-a.md': story('22.1', 'A'), 'STORY-22.1AB-bad.md': story('22.1', 'Bad') }))
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('STORY-22.1AB-bad.md')
  })
  it('fails with its name on a story it cannot read', () => {
    const dir = epic({ 'STORY-22.1-a.md': story('22.1', 'A') })
    symlinkSync('/nonexistent-target', join(dir, 'stories', 'STORY-22.2-link.md'))
    const r = run(dir)
    expect(r.status).not.toBe(0)
    expect(r.stderr).toContain('STORY-22.2-link.md')
  })
  it('sorts 22.2 before 22.10 (numeric order)', () => {
    const dir = epic({ 'STORY-22.10-j.md': story('22.10', 'Jay'), 'STORY-22.2-d.md': story('22.2', 'Dee'), 'STORY-22.1-a.md': story('22.1', 'Aye') })
    expect(run(dir).status).toBe(0)
    const html = readFileSync(join(dir, '_evidence', 'plan.html'), 'utf8')
    const at = ['s-22-1"', 's-22-2"', 's-22-10"'].map((a) => html.indexOf(`<section class="story" id="${a}`))
    expect(at.every((i) => i > 0)).toBe(true)
    expect([...at].sort((x, y) => x - y)).toEqual(at)
  })
  it('a story id matches only its own BATCHES row (22.1 is not 22.1a)', () => {
    const dir = epic({ 'STORY-22.1-a.md': story('22.1', 'Aye'), 'STORY-22.1a-b.md': story('22.1a', 'Bee') })
    writeFileSync(join(dir, 'BATCHES.md'), '# Epic 22: batches\n\n## Batch 1: all\n\n| Story | Model |\n|---|---|\n| 22.1a B | opus |\n')
    expect(run(dir).status).toBe(0)
    const html = readFileSync(join(dir, '_evidence', 'plan.html'), 'utf8')
    expect(html.match(/BATCHES\.md says opus/g)).toHaveLength(1)
    expect(html).toMatch(/<a href="#s-22-1a">22\.1a<\/a>[\s\S]*?BATCHES\.md says opus/)
  })
})
