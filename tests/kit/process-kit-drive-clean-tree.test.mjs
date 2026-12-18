/**
 * process-kit-drive-clean-tree.test.mjs: kit 1.9.5, found by the live proof of an unattended epic. (1) The token hook
 * (agent-runs.mjs) writes no line for a session drive.mjs started, so the session's end leaves the story worktree clean
 * for the driver's next step there (drive.mjs treeOf refuses a worktree with anything uncommitted); the driver logs its
 * sessions itself (runLines). A session the driver did not start is logged as before. (2) The handoff of a build or fix
 * says what Bash may run there (no node --check, which the allow rules refuse) and the exact first line of the return.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'
import { promptOf } from '../../kit/core/.saen/drive-steps.mjs'

const SOURCE = fileURLToPath(new URL('../../kit/guard/.saen/agent-runs.mjs', import.meta.url))
const LOG = join('docs', 'epics', '12-live', '_evidence', 'agent-runs.jsonl')
afterAll(cleanup)

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, stdio: 'pipe', encoding: 'utf8' })

/** A repo with the hook and an open epic, and a story worktree of it. -> the worktree. */
function storyTree() {
  const root = scratch('drive-clean-')
  mkdirSync(join(root, '.saen'))
  copyFileSync(SOURCE, join(root, '.saen', 'agent-runs.mjs'))
  mkdirSync(join(root, 'docs', 'epics', '12-live'), { recursive: true })
  writeFileSync(join(root, 'docs', 'epics', '12-live', 'README.md'), '# e\n')
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'start')
  const path = join(scratch('drive-clean-wt-'), '12.1')
  git(root, 'worktree', 'add', '-q', '-b', 'story/12.1-sum', path)
  return path
}

/** The session end of a builder session in `tree`; `driven`: the driver's mark in the hook's environment. */
function sessionEnd(tree, driven) {
  const path = join(scratch('drive-clean-t-'), 't.jsonl')
  const at = { cwd: tree, gitBranch: 'story/12.1-sum', timestamp: '2026-12-18T10:00:00.000Z' }
  const items = [{ type: 'user', message: { role: 'user', content: 'Build story docs/epics/12-live/stories/STORY-12.1-sum.md' }, ...at },
    { type: 'assistant', message: { id: 'm', model: 'model-a', usage: { input_tokens: 1 } }, ...at }]
  writeFileSync(path, `${items.map((item) => JSON.stringify(item)).join('\n')}\n`)
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'SAEN_DRIVE_SESSION'))
  if (driven) env.SAEN_DRIVE_SESSION = '11111111-1111-4111-8111-111111111111'
  const input = { hook_event_name: 'SessionEnd', session_id: '11111111-1111-4111-8111-111111111111', transcript_path: path, reason: 'other' }
  const ran = spawnSync(process.execPath, [join(tree, '.saen', 'agent-runs.mjs')], { cwd: tree, env, input: JSON.stringify(input), encoding: 'utf8', timeout: 20000 })
  expect(ran.status).toBe(0)
}

describe('1.9.5: a driven session leaves its story worktree clean', () => {
  it('the session end of a session the driver started writes nothing in the worktree', () => {
    const tree = storyTree()
    sessionEnd(tree, true)
    expect(existsSync(join(tree, LOG))).toBe(false)
    expect(git(tree, 'status', '--porcelain', '--untracked-files=all')).toBe('')
  })

  it('a session the driver did not start is still logged in its epic', () => {
    const tree = storyTree()
    sessionEnd(tree, false)
    expect(existsSync(join(tree, LOG))).toBe(true)
  })
})

describe('1.9.5: the handoff of a build or fix names what Bash may run', () => {
  const s = { epic: '12-live', branch: 'feature/epic-12-live', base: 'abc', runners: ['bash scripts/units.sh'], out: (id, ext = 'out') => `/steps/${id}.${ext}`,
    stories: [{ id: '12.1', file: 'docs/epics/12-live/stories/STORY-12.1-sum.md' }] }
  for (const [id, step] of [['build:12.1', { cwd: '/wt/12.1' }], ['fix:12.1.1', { cwd: '/wt/12.1', why: '/steps/review.reply' }]]) {
    it(id, () => {
      const text = promptOf(s, id, step)
      expect(text).toContain('one plain command a call, no shell variables')
      expect(text).toContain('(no node --check)')
      expect(text).toContain('A refused command does not end the step')
      expect(text).toContain('its first line is exactly STATUS: done when the story is built')
      expect(text).not.toContain('approve')
    })
  }
})
