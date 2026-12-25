/**
 * process-kit-agent-runs-target.test.mjs: story 112.30. Where the token hook puts a line: the epic of the story or
 * branch, else the repo's one open epic (read from the main worktree), else <git common folder>/saen/agent-runs.jsonl
 * with `epic: null` and the branch. No line is ever written to .saen/agent-runs.jsonl of a worktree of a git repo.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'
import { childEnv } from '../setup/no-real-home.mjs'

// KIT_GUARD_DIR and KIT_CORE_DIR can name another kit's .saen folders (story 119.18: to show the slip on 1.9.7)
const GUARD_DIR = process.env.KIT_GUARD_DIR ?? fileURLToPath(new URL('../../kit/guard/.saen/', import.meta.url))
const SOURCE = join(GUARD_DIR, 'agent-runs.mjs')
const FALLBACK = join('.git', 'saen', 'agent-runs.jsonl')
const CORE = fileURLToPath(new URL('../../kit/core/.saen/', import.meta.url))
const CORE_DIR = process.env.KIT_CORE_DIR ?? CORE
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

  it('a worktree outside the main checkout (1.9.8, 119.18): with no epic tree its lines go to the git common folder, never into it', () => {
    // 1.9.7 put the fix branch's line in the main worktree's open epic and the story branch's in the worktree's own
    // docs/epics (an untracked file there); a linked worktree off the epic tree now writes to the epic tree, else here
    const root = repo({ '6-old': 'Done', '7-a': 'In Progress' })
    const tree = worktree(root, 'fix-b24')
    writeFileSync(join(root, 'docs', 'epics', '6-old', 'README.md'), '**Status**: Done\n')
    writeFileSync(join(tree, 'docs', 'epics', '6-old', 'README.md'), '**Status**: Building\n')
    run(tree, 'fix-b24')
    run(tree, 'story/7.1-x')
    expect(lines(join(root, FALLBACK)).map((line) => line.branch)).toEqual(['fix-b24', 'story/7.1-x'])
    for (const top of [root, tree]) expect(existsSync(join(top, log('7-a')))).toBe(false)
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

// ── story 119.18: a linked worktree's line goes to the epic tree, never into that worktree ───────────────────────

describe('story 119.18 DW-0, DW-4: a subagent that stops in a worktree off the epic tree writes to the epic tree\'s log', () => {
  const FOLDER = '12-records'
  const STORY = `docs/epics/${FOLDER}/stories/STORY-12.1-a-story.md`
  const STORY_TEXT = '# Story 12.1: a story\n\n**Batch**: 1\n\n## Goal\n\nSomething.\n\n## Done When\n\n- [ ] **DW-1** a thing\n\n## Files\n\n- `src/x.mjs`\n'
  const KIT_LOCK = { schemaVersion: 1, kitVersion: '1.9.7', layers: ['core', 'guard'], files: { '.saen/agent-runs.mjs': 'x' } }
  const HOOK = { hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'node .saen/agent-runs.mjs' }] }] } }
  const ENV = { PATH: process.env.PATH ?? '', LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
  const status = (cwd) => execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd, env: childEnv(ENV), encoding: 'utf8' })
  const copyIf = (from, to) => existsSync(from) && copyFileSync(from, to)

  /**
   * A repo `main` (on main) with the hook, agent-runs-target.mjs and session-roles.mjs (with opt-in.mjs, which it
   * imports) committed in .saen, the open epic 12-records with its story, the kit lock and the token hook's entry; and
   * a worktree for each of `trees` ({ name: branch, or null for a detached HEAD }), made in that order.
   */
  function lab(trees) {
    const base = realpathSync(scratch('agent-target-119-'))
    const main = join(base, 'main')
    const home = join(base, 'home')
    mkdirSync(join(main, '.saen'), { recursive: true })
    mkdirSync(home)
    copyFileSync(SOURCE, join(main, '.saen', 'agent-runs.mjs'))
    copyIf(join(GUARD_DIR, 'agent-runs-target.mjs'), join(main, '.saen', 'agent-runs-target.mjs'))
    for (const name of ['session-roles.mjs', 'opt-in.mjs']) copyIf(join(CORE_DIR, name), join(main, '.saen', name))
    const files = { [`docs/epics/${FOLDER}/README.md`]: '# e\n\n**Status**: In Progress\n', [STORY]: STORY_TEXT,
      '.saen/process-kit.lock.json': JSON.stringify(KIT_LOCK), '.claude/settings.json': JSON.stringify(HOOK), 'src/x.mjs': 'export const x = 1\n' }
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(main, path)), { recursive: true })
      writeFileSync(join(main, path), text)
    }
    git(main, 'init', '-q', '-b', 'main')
    git(main, 'add', '-A')
    git(main, 'commit', '-qm', 'plan')
    const at = {}
    for (const [name, branch] of Object.entries(trees)) {
      at[name] = join(base, name)
      if (branch === null) git(main, 'worktree', 'add', '-q', '--detach', at[name], 'main')
      else git(main, 'worktree', 'add', '-q', '-b', branch, at[name], 'main')
    }
    if (at.story) { // the story's own commit, as a builder leaves it
      writeFileSync(join(at.story, 'src', 'x.mjs'), 'export const x = 2\n')
      git(at.story, 'commit', '-qam', 'story')
    }
    return { base, main, home, ...at }
  }

  /** The hook of the checkout `top`, run for an agent whose brief names story `story`, on `branch`. */
  function stop(top, { story = '12.1', branch, home, model = 'claude-sonnet-x' } = {}) {
    const path = join(scratch('agent-target-119-t-'), 't.jsonl')
    const at = { cwd: top, ...(branch ? { gitBranch: branch } : {}), timestamp: '2026-12-24T10:00:00.000Z' }
    const items = [
      { type: 'user', message: { role: 'user', content: `Stage: build\nStory: ${story}\nBuild it.` }, ...at },
      { type: 'assistant', message: { id: 'm1', model, usage: { input_tokens: 5 } }, ...at },
    ]
    writeFileSync(path, `${items.map((item) => JSON.stringify(item)).join('\n')}\n`)
    const input = { hook_event_name: 'SubagentStop', agent_id: 'a1', agent_type: 'sl-builder', agent_transcript_path: path }
    const ran = spawnSync(process.execPath, [join(top, '.saen', 'agent-runs.mjs')], { cwd: top, env: { ...ENV, HOME: home }, input: JSON.stringify(input), encoding: 'utf8', timeout: 30000 })
    expect({ status: ran.status, stderr: ran.stderr }).toEqual({ status: 0, stderr: '' })
  }
  const epicLog = (tree) => join(tree, log(FOLDER))
  const lead = (l) => ({ log: existsSync(epicLog(l.epic)) ? lines(epicLog(l.epic)).map((one) => [one.story, one.stage]) : 'no log' })

  /** story-ready's TOKEN LINE for story 12.1 at the story worktree's tip: its token lines (none: the build line was found). */
  async function readyTokens(l) {
    const RR = await import(pathToFileURL(join(CORE_DIR, 'story-ready-records.mjs')).href)
    const system = { ...RR.SYSTEM, stateDir: () => join(l.base, 'state'), hooks: { home: () => l.home }, collect: () => ({ ok: true }), env: {} }
    const got = RR.readyFindings({ top: l.story, storyPath: join(l.story, STORY), base: 'feature/epic-12-records', testFiles: [] }, system)
    expect({ reached: got.text !== null && got.text !== undefined, early: got.text ? [] : got.lines ?? got.usage }).toEqual({ reached: true, early: [] }) // READY got as far as the token line
    return [...got.lines, ...got.notes].filter((line) => /token line/.test(line))
  }

  it('DW-0 / DW-4: a story worktree\'s line goes to the epic tree\'s log, with models; its git status stays empty; READY finds the build line there', async () => {
    const l = lab({ epic: 'feature/epic-12-records', story: 'story/12.1-a' })
    stop(l.story, { branch: 'story/12.1-a', home: l.home })
    // the line went to the epic tree, not to the story worktree (1.9.7: docs/epics/12-records/_evidence there, untracked)
    expect({ storyStatus: status(l.story), storyLog: existsSync(epicLog(l.story)), ...lead(l) }).toEqual({ storyStatus: '', storyLog: false, log: [['12.1', 'build']] })
    expect(lines(epicLog(l.epic))[0]).toMatchObject({ agentType: 'sl-builder', story: '12.1', model: 'claude-sonnet-x', models: ['claude-sonnet-x'] })
    expect(existsSync(join(l.main, FALLBACK))).toBe(false)
    expect(await readyTokens(l)).toEqual([])
  })

  it('B-4: a story worktree whose epic has no integration worktree on this machine: the git common folder\'s log; its git status stays empty', () => {
    const l = lab({ story: 'story/12.1-a' })
    stop(l.story, { branch: 'story/12.1-a', home: l.home })
    expect(status(l.story)).toBe('')
    expect(lines(join(l.main, FALLBACK)).map((one) => [one.story, one.epic, one.branch])).toEqual([['12.1', null, 'story/12.1-a']])
    for (const top of [l.main, l.story]) expect(existsSync(epicLog(top)), top).toBe(false)
  })

  it('READY\'s token collector (token-collect.mjs, run for real) writes into the epic tree, never the story worktree: its git status stays empty (live row 39)', async () => {
    const RR = await import(pathToFileURL(join(CORE_DIR, 'story-ready-records.mjs')).href)
    const TC = await import(pathToFileURL(join(CORE_DIR, 'token-collect.mjs')).href)
    for (const [trees, base, into] of [[{ epic: 'feature/epic-12-records', story: 'story/12.1-a' }, 'feature/epic-12-records', 'epic'], [{ story: 'story/12.1-a' }, 'main', 'main']]) {
      const l = lab(trees)
      stop(l.story, { branch: 'story/12.1-a', home: l.home })
      const roots = []
      const collect = (root, folder) => (roots.push(root), { ok: TC.main(['--epic', folder], { ...TC.SYSTEM, root, projects: join(l.home, 'projects'), out: () => {}, err: () => {} }) === 0, why: 'refused' })
      const system = { ...RR.SYSTEM, stateDir: () => join(l.base, 'state'), hooks: { home: () => l.home }, collect, env: {} }
      const got = RR.readyFindings({ top: l.story, storyPath: join(l.story, STORY), base, testFiles: [] }, system)
      expect({ storyStatus: status(l.story), storyLog: existsSync(epicLog(l.story)), intoLog: existsSync(epicLog(l[into])) }).toEqual({ storyStatus: '', storyLog: false, intoLog: true })
      expect({ reached: typeof got.text === 'string', roots, notCollected: got.notes.filter((line) => /not collected/.test(line)) }).toEqual({ reached: true, roots: [l[into]], notCollected: [] })
    }
  })

  it('B-6: a fix-branch worktree and a detached driver worktree of the epic: both lines go to the epic tree\'s log', () => {
    const l = lab({ epic: 'feature/epic-12-records', fix: 'fix/12-batch-1', driver: null })
    stop(l.fix, { story: '12.2', branch: 'fix/12-batch-1', home: l.home })
    stop(l.driver, { story: '12.3', home: l.home })
    expect(lead(l)).toEqual({ log: [['12.2', 'build'], ['12.3', 'build']] })
    expect([status(l.fix), status(l.driver)]).toEqual(['', ''])
  })

  it('B-7: worktrees on the integration branch pattern of other epics: the one on this epic\'s branch; none for this epic: the git common folder', () => {
    const l = lab({ other: 'feature/epic-11-older', epic: 'feature/epic-12-records', story: 'story/12.1-a' })
    stop(l.story, { branch: 'story/12.1-a', home: l.home })
    expect(lead(l)).toEqual({ log: [['12.1', 'build']] })
    expect(existsSync(epicLog(l.other))).toBe(false)
    const none = lab({ other: 'feature/epic-11-older', later: 'feature/epic-120-x', story: 'story/12.1-a' })
    stop(none.story, { branch: 'story/12.1-a', home: none.home })
    expect(lines(join(none.main, FALLBACK))).toHaveLength(1)
    expect([status(none.story), existsSync(epicLog(none.other)), existsSync(epicLog(none.later))]).toEqual(['', false, false])
  })

  it('two worktrees on branches that fit the epic\'s integration name: no epic tree, the git common folder', () => {
    const l = lab({ one: 'feature/epic-12-records', two: 'feature/epic-12-records-again', story: 'story/12.1-a' })
    stop(l.story, { branch: 'story/12.1-a', home: l.home })
    expect(lines(join(l.main, FALLBACK))).toHaveLength(1)
    expect([status(l.story), existsSync(epicLog(l.one)), existsSync(epicLog(l.two))]).toEqual(['', false, false])
  })

  it('the epic tree itself and the main worktree write where they did (their own epic folder)', () => {
    const l = lab({ epic: 'feature/epic-12-records' })
    stop(l.epic, { branch: 'feature/epic-12-records', home: l.home })
    stop(l.main, { story: '12.4', branch: 'main', home: l.home })
    expect(lead(l)).toEqual({ log: [['12.1', 'build']] })
    expect(lines(epicLog(l.main)).map((one) => one.story)).toEqual(['12.4'])
  })

  it('agent-runs-target.mjs not beside the hook (a guard layer copy without it): a linked worktree\'s line still never goes into it', () => {
    const l = lab({ epic: 'feature/epic-12-records', story: 'story/12.1-a' })
    for (const tree of [l.main, l.story]) rmSync(join(tree, '.saen', 'agent-runs-target.mjs'), { force: true })
    stop(l.story, { branch: 'story/12.1-a', home: l.home })
    expect(existsSync(epicLog(l.story))).toBe(false)
    expect(lines(join(l.main, FALLBACK))).toHaveLength(1)
  })

  it('agent-runs.mjs: one load and one call of targetLog, and it stays within 500 lines', () => {
    const text = readFileSync(join(GUARD_DIR, 'agent-runs.mjs'), 'utf8')
    expect(text.match(/'agent-runs-target\.mjs'/g)).toHaveLength(1)
    expect(text.match(/\.targetLog\(/g)).toHaveLength(1)
    expect(text.split('\n').length).toBeLessThanOrEqual(500)
  })
})
