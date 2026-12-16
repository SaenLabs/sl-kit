/**
 * process-kit-approvals-mockups-changed.test.mjs: story 112.10 (kit 1.9.0), T1.
 *
 * DW-2: `changedSince(found, top, approvalTime)` returns [{ path, story, before, after }] for the mockups that differ
 * between the commit before the approval and the epic's commit; `before` is null for a new mockup and `after` null
 * for a removed one; a moved mockup is one row; it reads git, never the work tree.
 * DW-11: `mockupState` reads the override (`overrideFirst`) before its mockup walk.
 *
 * Each case makes a real git repo in a temporary folder with epic `docs/epics/12-demo/`; no case reads the real home.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as M from '../../kit/core/.saen/approvals-mockups.mjs'

const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const MOCK = `${EPIC}/_evidence/mockups`
const UI_TIME = Date.parse('2026-12-08T10:02:00Z')
const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const ENV = { PATH: process.env.PATH ?? '', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const home = dir
  const r = spawnSync('git', [...who, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, HOME: home, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const at = (m, s = 0) => `2026-12-08T10:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}Z`
function commitAt(root, files, date, remove = []) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  for (const path of remove) rmSync(join(root, path))
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'change'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
  return git(root, ['rev-parse', 'HEAD'])
}
const story = (id, ...links) => `# Story ${id}\n\n## Screens and flow\n\n${links.map((l) => `- [x](../_evidence/mockups/${l})`).join('\n')}\n\n## Done When\n`

/** Mockups a.png and b.png linked by story 12.1 and c.png by 12.2, all committed at 10:00, before the approval. */
function lab() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-changed-')))
  scratch.push(root)
  git(root, ['init', '-q', '-b', 'main'])
  commitAt(root, {
    [`${EPIC}/stories/STORY-12.1-a.md`]: story('12.1', 'a.png', 'b.png'),
    [`${EPIC}/stories/STORY-12.2-b.md`]: story('12.2', 'c.png'),
    [`${MOCK}/a.png`]: 'A', [`${MOCK}/b.png`]: 'B', [`${MOCK}/c.png`]: 'C',
  }, at(0))
  const rows = (head) => M.changedSince({ copy: { commit: head ?? git(root, ['rev-parse', 'HEAD']) }, folder: FOLDER }, root, UI_TIME)
  return { root, rows }
}
const plain = (rows) => rows?.map(({ path, story: s, before, after }) => ({ path, story: s, before, after }))

describe('DW-2: changedSince', () => {
  it('nothing changed: an empty list', () => {
    expect(lab().rows()).toEqual([])
  })

  it('a rewritten mockup: one row, before and after the same path, with the two blobs', () => {
    const l = lab()
    commitAt(l.root, { [`${MOCK}/a.png`]: 'A2' }, at(5))
    const rows = l.rows()
    expect(plain(rows)).toEqual([{ path: `_evidence/mockups/a.png`, story: '12.1', before: '_evidence/mockups/a.png', after: '_evidence/mockups/a.png' }])
    expect(rows[0].beforeId).not.toBe(rows[0].afterId)
  })

  it('a new mockup has before null; a removed one has after null', () => {
    const l = lab()
    commitAt(l.root, { [`${MOCK}/d.png`]: 'D', [`${EPIC}/stories/STORY-12.2-b.md`]: story('12.2', 'c.png', 'd.png') }, at(5), [`${MOCK}/b.png`])
    expect(plain(l.rows())).toEqual([
      { path: '_evidence/mockups/b.png', story: '12.1', before: '_evidence/mockups/b.png', after: null },
      { path: '_evidence/mockups/d.png', story: '12.2', before: null, after: '_evidence/mockups/d.png' },
    ])
  })

  it('a mockup moved to a new path with the same bytes is one row: before the old path, after the new', () => {
    const l = lab()
    commitAt(l.root, { [`${MOCK}/a2.png`]: 'A' }, at(5), [`${MOCK}/a.png`])
    expect(plain(l.rows())).toEqual([{ path: '_evidence/mockups/a2.png', story: null, before: '_evidence/mockups/a.png', after: '_evidence/mockups/a2.png' }])
  })

  it('reads git, never the work tree: an uncommitted change, and a commit after the head, are not listed', () => {
    const l = lab()
    const head = git(l.root, ['rev-parse', 'HEAD'])
    writeFileSync(join(l.root, MOCK, 'a.png'), 'edited, not committed')
    expect(l.rows()).toEqual([])
    writeFileSync(join(l.root, MOCK, 'a.png'), 'A')
    commitAt(l.root, { [`${MOCK}/c.png`]: 'C2' }, at(6))
    expect(l.rows(head)).toEqual([])
    expect(plain(l.rows())).toHaveLength(1)
  })

  it('what counts as before the approval: a commit a second earlier is the baseline, one in the same second is not', () => {
    const l = lab()
    commitAt(l.root, { [`${MOCK}/a.png`]: 'A2' }, at(1, 59))
    expect(l.rows()).toEqual([])
    commitAt(l.root, { [`${MOCK}/a.png`]: 'A3' }, at(2, 0))
    expect(plain(l.rows())).toHaveLength(1)
  })

  it('no commit before the approval: every mockup is new', () => {
    const l = lab()
    const rows = M.changedSince({ copy: { commit: git(l.root, ['rev-parse', 'HEAD']) }, folder: FOLDER }, l.root, Date.parse('2026-12-08T09:00:00Z'))
    expect(rows.map((r) => [r.before, r.after !== null])).toEqual([[null, true], [null, true], [null, true]])
  })

  it('a head git cannot read gives null', () => {
    const l = lab()
    expect(M.changedSince({ copy: { commit: '0'.repeat(40) }, folder: FOLDER }, l.root, UI_TIME)).toBe(null)
  })
})

describe('DW-11: the override is read before the mockup walk', () => {
  const ctx = (extra) => ({ found: null, top: '/nonexistent', ref: null, scope: {}, stories: [], keys: ['ui'], records: { ui: { words: 'x' } }, states: {}, ...extra })

  it('with a valid override, mockupState returns at once: no hook, no git', () => {
    const states = {}
    let called = 0
    M.mockupState(ctx({ states, overrideFirst: () => true, after: { afterReadyPlan: () => { called++ } } }))
    expect(called).toBe(0)
    expect(states).toEqual({})
  })

  it('with none, the walk goes on: the after-Ready hook is called with the same context', () => {
    let seen = null
    M.mockupState(ctx({ overrideFirst: () => false, after: { afterReadyPlan: (c) => { seen = c } } }))
    expect(seen?.top).toBe('/nonexistent')
  })

  it('the source reads overrideFirst before kitStart and the mockup walk', () => {
    const text = readFileSync(join(__dirname, '..', '..', 'kit', 'core', '.saen', 'approvals-mockups.mjs'), 'utf8')
    const body = text.slice(text.indexOf('export function mockupState'))
    expect(body.indexOf('overrideFirst')).toBeGreaterThan(-1)
    expect(body.indexOf('overrideFirst')).toBeLessThan(body.indexOf('kitStart(top)'))
    expect(body.indexOf('overrideFirst')).toBeLessThan(body.indexOf('folderIndex('))
  })
})
