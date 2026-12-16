/**
 * process-kit-agent-runs-target.test.mjs: story 112.30. Where the token hook puts a line: the epic of the story or
 * branch, else the repo's one open epic (read from the main worktree), else <git common folder>/saen/agent-runs.jsonl
 * with `epic: null` and the branch. No line is ever written to .saen/agent-runs.jsonl of a worktree of a git repo.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'

const SOURCE = fileURLToPath(new URL('../../kit/guard/.saen/agent-runs.mjs', import.meta.url))
const FALLBACK = join('.git', 'saen', 'agent-runs.jsonl')
const CORE = fileURLToPath(new URL('../../kit/core/.saen/', import.meta.url))
const log = (epic) => join('docs', 'epics', epic, '_evidence', 'agent-runs.jsonl')
afterAll(cleanup)

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', ...args], { cwd, stdio: 'pipe' })
const lines = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((text) => JSON.parse(text))

/** A git repo with the hook and the epics { name: status | null } committed. */
function repo(epics = {}) {
  const root = scratch('agent-target-')
  mkdirSync(join(root, '.saen'))
  copyFileSync(SOURCE, join(root, '.saen', 'agent-runs.mjs'))
  for (const [name, status] of Object.entries(epics)) {
    mkdirSync(join(root, 'docs', 'epics', name), { recursive: true })
    writeFileSync(join(root, 'docs', 'epics', name, 'README.md'), status === null ? '# e\n' : `# e\n\n**Status**: ${status}\n`)
  }
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'start')
  return root
}

/** A worktree of `root` in a folder outside it. */
function worktree(root, branch) {
  const path = join(scratch('agent-target-wt-'), 'wt')
  git(root, 'worktree', 'add', '-q', '-b', branch, path)
  return path
}

/** Runs the hook of the checkout at `top` for an agent on `branch`. */
function run(top, branch, stderr = '') {
  const path = join(scratch('agent-target-t-'), 't.jsonl')
  const at = { cwd: '/work/repo', ...(branch ? { gitBranch: branch } : {}), timestamp: '2026-12-08T10:00:00.000Z' }
  const items = [
    { type: 'user', message: { role: 'user', content: 'Build it.' }, ...at },
    { type: 'assistant', message: { id: 'm', model: 'model-a', usage: { input_tokens: 1 } }, ...at },
  ]
  writeFileSync(path, `${items.map((item) => JSON.stringify(item)).join('\n')}\n`)
  const input = { hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'general-purpose', agent_transcript_path: path }
  const ran = spawnSync(process.execPath, [join(top, '.saen', 'agent-runs.mjs')], { cwd: top, input: JSON.stringify(input), encoding: 'utf8', timeout: 20000 })
  expect({ status: ran.status, stderr: ran.stderr }).toEqual({ status: 0, stderr })
}

const noStray = (...tops) => tops.forEach((top) => expect(existsSync(join(top, '.saen', 'agent-runs.jsonl'))).toBe(false))

describe('112.30 DW-1: the epic of a line', () => {
  it('a story branch goes to its epic, with two open epics', () => {
    const root = repo({ '7-a': 'In Progress', '8-b': 'Planning' })
    run(root, 'story/8.1-x')
    expect(lines(join(root, log('8-b')))[0]).not.toHaveProperty('epic')
    noStray(root)
  })

  it('a fix branch goes to the one open epic; finished epics do not count', () => {
    const root = repo({ '6-old': 'Done', '7-a': 'In Progress', '5-older': 'Released (2026-12-01)' })
    run(root, 'fix-b24')
    expect(lines(join(root, log('7-a')))).toHaveLength(1)
    noStray(root)
  })

  it('an epic with no status line is open', () => {
    const root = repo({ '6-old': 'Done', '7-a': null })
    run(root, 'fix-a11y')
    expect(lines(join(root, log('7-a')))).toHaveLength(1)
  })

  it('a worktree outside the main checkout: the same answers, the open epic read from the main one', () => {
    const root = repo({ '6-old': 'Done', '7-a': 'In Progress' })
    const tree = worktree(root, 'fix-b24')
    writeFileSync(join(root, 'docs', 'epics', '6-old', 'README.md'), '**Status**: Done\n')
    writeFileSync(join(tree, 'docs', 'epics', '6-old', 'README.md'), '**Status**: Building\n') // the main one counts
    run(tree, 'fix-b24')
    expect(lines(join(root, log('7-a')))).toHaveLength(1)
    expect(existsSync(join(tree, log('7-a')))).toBe(false)
    run(tree, 'story/7.1-x')
    expect(lines(join(tree, log('7-a')))).toHaveLength(1)
    noStray(root, tree)
  })
})

describe('112.30 DW-2 and DW-3: the fallback', () => {
  it('two open epics and no epic in the branch: the fallback, with epic null and the branch, 0600', () => {
    const root = repo({ '7-a': 'In Progress', '8-b': null })
    const tree = worktree(root, 'fix-b24')
    run(tree, 'fix-b24')
    run(root, undefined)
    const got = lines(join(root, FALLBACK))
    expect(got.map((line) => [line.epic, line.branch])).toEqual([[null, 'fix-b24'], [null, null]])
    expect(got[0]).toMatchObject({ agentId: 'a1', inTokens: 1 })
    expect(statSync(join(root, FALLBACK)).mode & 0o777).toBe(0o600)
    expect(existsSync(join(root, log('7-a')))).toBe(false)
    noStray(root, tree)
  })

  it('a branch that names an epic with no folder is not guessed into the open one', () => {
    const root = repo({ '7-a': 'In Progress' })
    run(root, 'story/9.1-x')
    expect(lines(join(root, FALLBACK))).toHaveLength(1)
    expect(existsSync(join(root, log('7-a')))).toBe(false)
    noStray(root)
  })

  it('no epic at all: the fallback', () => {
    const root = repo()
    run(root, 'fix-x')
    expect(lines(join(root, FALLBACK))).toHaveLength(1)
    noStray(root)
  })
})

describe('112.30 DW-4: never through a link', () => {
  it('a link as the fallback file or as its folder is not written', () => {
    for (const part of ['file', 'folder']) {
      const root = repo()
      const target = scratch('agent-target-link-')
      if (part === 'folder') symlinkSync(target, join(root, '.git', 'saen'))
      else {
        mkdirSync(join(root, '.git', 'saen'))
        writeFileSync(join(target, 'agent-runs.jsonl'), '')
        symlinkSync(join(target, 'agent-runs.jsonl'), join(root, FALLBACK))
      }
      run(root, 'fix-x', 'agent-runs: the log is not a plain file; nothing was logged\n')
      expect(existsSync(join(target, 'agent-runs.jsonl')) ? readFileSync(join(target, 'agent-runs.jsonl'), 'utf8') : '').toBe('')
      noStray(root)
    }
  })
})

describe('112.30 DW-2: usage lists the fallback lines, with their totals', () => {
  it('a worktree\'s untied line is under "Not tied to an epic" and in no stage row', () => {
    const root = repo({ '7-a': 'In Progress', '8-b': null })
    for (const name of ['usage.mjs', 'usage-lines.mjs']) copyFileSync(join(CORE, name), join(root, '.saen', name))
    run(root, 'story/7.1-x')
    const usage = (...args) => execFileSync(process.execPath, [join(root, '.saen', 'usage.mjs'), '7-a', ...args], { encoding: 'utf8' })
    expect(usage()).not.toContain('Not tied to an epic')
    const tree = worktree(root, 'fix-b24')
    run(tree, 'fix-b24')
    run(tree, 'fix-a11y')
    const value = JSON.parse(usage('--json'))
    expect(value.untied.stories).toHaveLength(1) // one agent run: the later line replaces the earlier
    expect(value.untied.total).toMatchObject({ agents: 1, newInput: 1 })
    expect(value.total.newInput).toBe(1)
    expect(usage()).toMatch(/## Not tied to an epic\n\n\| Story [^]*\n\| total \| 1 \|/)
  })
})
