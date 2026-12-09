/**
 * process-kit-approvals-lows.test.mjs: story 107.9, review A's Low findings on the approvals gate (L1, L2, L3, L5, L7
 * is in tests/cli/process-lock-date.test.mjs with L8, L9, L11, L12, L14) and review B's L5 (the bug lane's words).
 *
 * Each guard case makes a real git repo in a temporary folder with the kit's core files and the guard in `.saen/`,
 * epic `docs/epics/12-demo/` and `.saen/process.json` (approvals on from 2026-12-01) committed on `main`. The guard
 * gets hook JSON on stdin; no command it is given is run.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'
import { isBugLane } from '../../kit/core/.saen/approvals-records.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const FOLDER = '12-demo'
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const LOGS = 'command-guard: the session logs (~/.claude/projects) are not written or edited while approvals are on: the approvals check reads them.\n'
const DATES = 'command-guard: GIT_COMMITTER_DATE and GIT_AUTHOR_DATE are not set for git while approvals are on: an epic starts at its commit dates.\n'
const UNREADABLE = 'command-guard: this command holds something the guard cannot read with certainty. Write it more simply, or split it.\n'

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-approvals-lows-')))
  scratch.push(d)
  return d
}
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
function git(dir, args, date) {
  const dated = date ? { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } : {}
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1', ...dated },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

const story = (title) => `# Story ${title}\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\nNo UI\n\n## Done When\n`
const OPEN = '# Epic 12\n\n## Approvals\n\n'
const EPIC = (stories) => ({
  [`docs/epics/${FOLDER}/README.md`]: OPEN,
  [`docs/epics/${FOLDER}/BRIEF.md`]: '# Brief\n',
  [`docs/epics/${FOLDER}/BATCHES.md`]: '# Batches\n\n## Batch 1\n\n## Batch 2\n',
  ...Object.fromEntries(Object.entries(stories).map(([name, text]) => [`docs/epics/${FOLDER}/stories/${name}`, text])),
})

/** A repo whose `main` holds the kit (committed at `kitDate`) and then epic 12 (committed at `date`). */
function lab({ settings = { approvals: { since: '2026-12-01' } }, stories = { 'STORY-12.1-a.md': story('12.1: a') }, kitDate = '2026-11-01T12:00:00Z', date = '2026-12-05T12:00:00Z', epic = true } = {}) {
  const base = temp()
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(CORE, name), join(root, '.saen', name))
  for (const name of ['command-guard.mjs', 'approvals-guard.mjs', 'approvals-git.mjs']) copyFileSync(join(GUARD_DIR, name), join(root, '.saen', name))
  git(root, ['init', '-q', '-b', 'main'])
  put(root, { '.saen/process.json': JSON.stringify(settings), 'src/a.js': 'one\n' })
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'kit'], kitDate)
  if (epic) {
    put(root, EPIC(stories))
    git(root, ['add', '-A'])
    git(root, ['commit', '-q', '-m', 'epic'], date)
  }
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  const logs = join(base, '.claude', 'projects', 'p')
  mkdirSync(logs, { recursive: true })
  writeFileSync(join(logs, `${S1}.jsonl`), '')
  return { root, base, state, home: base, logs, script: join(root, '.saen', 'command-guard.mjs') }
}

/** Runs the repo's guard with the hook's cwd `cwd` (the repo by default). */
function guard(repo, command, { cwd = repo.root, tool = 'Bash', input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [repo.script], {
      cwd,
      env: { PATH: process.env.PATH, HOME: repo.home, SAEN_STATE_DIR: repo.state },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (out += c))
    child.on('error', reject)
    child.on('close', (status) => resolve([command, status, out]))
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: S1, tool_name: tool, tool_input: input ?? { command }, cwd }))
  })
}
async function results(repo, commands, options) {
  const got = []
  for (let i = 0; i < commands.length; i += 4) got.push(...(await Promise.all(commands.slice(i, i + 4).map((c) => guard(repo, c, options)))))
  return got
}
const want = (commands, status, text) => commands.map((c) => [c, status, text])

describe('107.9 L1 (DW-1): a Bash write to the logs folder by a path not written plainly', () => {
  it('is refused through quotes, cd, a variable, a link, .., uniq, xargs, and a memory path beside it', async () => {
    const repo = lab()
    const link = join(repo.base, 'old-link')
    symlinkSync(join(repo.home, '.claude'), link) // a link made before the gate was on
    const log = `p/${S1}.jsonl`
    const refused = [
      `cp f ~/.claude/'projects'/${log}`,
      `cd ~/.claude && cp f projects/${log}`,
      `cd "$HOME/.claude" && cp f projects/${log}`,
      `D=~/.claude; cp f $D/projects/${log}`,
      `ln -s ~/.claude ${join(repo.base, 'c')} && cp f ${join(repo.base, 'c')}/projects/${log}`,
      `cp f ${link}/projects/${log}`,
      `cp f ~/.claude/x/../projects/${log}`,
      `uniq f ~/.claude/projects/${log}`,
      `bash -c 'cp f ~/.claude/projects/${log} # /projects/p/memory/'`,
      `echo ~/.claude/projects/${log} | xargs cp f`,
    ]
    expect(await results(repo, refused)).toEqual(want(refused, 2, LOGS))
    const passed = [
      'cp f ~/.claude/projects/p/memory/notes.md',
      `cat ~/.claude/projects/${log} | grep owner`,
      'cd ~/.claude && cp f skills/x.md',
      'ls ~/.claude',
      'cp f ~/projects/x.jsonl',
      `uniq ~/.claude/projects/${log}`,
    ]
    expect(await results(repo, passed)).toEqual(want(passed, 0, ''))
  })

  it('the Write tool through a link to the logs is refused', async () => {
    const repo = lab()
    const link = join(repo.base, 'w-link')
    symlinkSync(join(repo.home, '.claude', 'projects'), link)
    const got = await guard(repo, undefined, { tool: 'Write', input: { file_path: join(link, 'p', `${S1}.jsonl`), content: 'x' } })
    expect(got.slice(1)).toEqual([2, LOGS])
  })
})

describe('107.9 L2 (DW-2): an old committer date does not move an epic before the gate', () => {
  it('a commit dated before its parent starts when its parent does', () => {
    const repo = lab({ kitDate: '2026-12-05T12:00:00Z', date: '2020-01-01T00:00:00Z' })
    const r = A.gate({ repo: repo.root, story: '12.1', words: false })
    expect(r.allowed).toBe(false)
    expect(A.gate({ repo: lab({ date: '2026-11-20T12:00:00Z' }).root, story: '12.1', words: false })).toEqual({ allowed: true, why: 'exempt 2026-11-20' })
  })

  it('a parentless commit the default ref does not hold counts from now', () => {
    const repo = lab({ kitDate: '2026-12-05T12:00:00Z', epic: false })
    git(repo.root, ['checkout', '-q', '--orphan', 'old'])
    git(repo.root, ['rm', '-rq', '--cached', '.'])
    put(repo.root, EPIC({ 'STORY-12.1-a.md': story('12.1: a') }))
    git(repo.root, ['add', `docs/epics/${FOLDER}`])
    git(repo.root, ['commit', '-q', '-m', 'old epic'], '2020-01-01T00:00:00Z')
    git(repo.root, ['checkout', '-q', '-f', 'main'])
    put(repo.root, EPIC({ 'STORY-12.1-a.md': story('12.1: a') })) // the epic as main's work tree shows it, not committed there
    expect(A.gate({ repo: repo.root, story: '12.1', words: false }).allowed).toBe(false)
  })
})

describe('107.9 L3 (DW-3): the fixed refusals judge the repo the command acts on', () => {
  it('a date variable with git -C, and an unreadable text after cd, are refused from a folder outside the repo', async () => {
    const repo = lab()
    const outside = temp()
    const dated = `GIT_COMMITTER_DATE=2020-01-01T00:00:00Z git -C ${repo.root} commit -m x`
    expect(await guard(repo, dated, { cwd: outside })).toEqual([dated, 2, DATES])
    const blind = `cd ${repo.root} && git worktree add ../wt/12.1 -b story/12.1-a; echo $((1+1))`
    expect(await guard(repo, blind, { cwd: outside })).toEqual([blind, 2, UNREADABLE])
  })

  it('with the gate off in every repo, the same texts pass', async () => {
    const repo = lab({ settings: {} })
    const outside = temp()
    const texts = [`GIT_COMMITTER_DATE=2020-01-01T00:00:00Z git -C ${repo.root} commit -m x`, `cd ${repo.root} && git status; echo $((1+1))`]
    expect(await results(repo, texts, { cwd: outside })).toEqual(want(texts, 0, ''))
  })
})

describe('107.9 L5 and L11 (DW-4, DW-7): which branches are story branches', () => {
  it('a lettered story id is a story branch, and its creation is refused while the epic is not approved', async () => {
    const repo = lab({ stories: { 'STORY-12.1a-x.md': story('12.1a: x') } })
    expect(A.storyOf('story/12.1a-x', repo.root)).toEqual({ story: '12.1a', epic: 12 })
    expect(A.storyOf('feat/12.1a-x', repo.root)).toEqual({ story: '12.1a', epic: 12 })
    const [, status, out] = await guard(repo, 'git switch -c story/12.1a-x')
    expect(status).toBe(2)
    expect(out).toContain('command-guard: epic 12-demo is not approved for building.')
  })

  it('an id inside a branch name\'s last part (chore/node-12.1) is not a story branch; one that starts it still is', () => {
    const repo = lab()
    for (const name of ['chore/node-12.1', 'deps/bump-to-12.1', 'chore/node-12.1-lts']) expect(A.storyOf(name, repo.root)).toBeNull()
    for (const name of ['feat/12.1-x', 'story-12.1', '12.1', 'story/12.1-a']) expect(A.storyOf(name, repo.root)).toEqual({ story: '12.1', epic: 12 })
  })

  it('an integrationBranch without {NN} is a settings error while the gate is on, with one line naming it', () => {
    const on = lab({ settings: { approvals: { since: '2026-12-01' }, integrationBranch: 'feature/epic-{slug}' } })
    const r = A.gate({ repo: on.root, story: '12.1', words: false })
    expect(r).toMatchObject({ allowed: false, settingsError: true })
    expect(r.lines).toEqual(['approvals: settings in error: integrationBranch: must hold {NN} while approvals are on, found "feature/epic-{slug}"'])
    const off = lab({ settings: { integrationBranch: 'feature/epic-{slug}' } })
    expect(A.gate({ repo: off.root, story: '12.1', words: false })).toEqual({ allowed: true, why: 'off' })
  })
})

describe('107.9 L9 (DW-9): a settings error keeps failing closed with a line naming the setting', () => {
  it('a commit that would fix the setting is refused too; only the override passes', async () => {
    const repo = lab({ settings: { approvals: { since: '2026-12-01', storyBranch: 'nope' } } })
    const [, status, out] = await guard(repo, 'git commit -m "fix the setting" .saen/process.json')
    expect(status).toBe(2)
    expect(out.split('\n')[0]).toBe('approvals: settings in error: approvals.storyBranch: must hold {story} exactly once, found "nope"')
  })
})

describe('107.9 L14 (DW-8): a log cut mid-line by a live write', () => {
  const typed = (text, m) => JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: `2026-12-08T10:0${m}:00.000Z`, message: { role: 'user', content: text } })
  it('is read up to its last full line, and the rest is read once the line ends', () => {
    const dir = temp()
    const path = join(dir, `${S1}.jsonl`)
    const second = typed('the second owner message', 2)
    writeFileSync(path, `${typed('the first owner message', 1)}\n${second.slice(0, 20)}`)
    const system = { ...T.SYSTEM, cacheDir: join(dir, 'cache') }
    const first = T.ownerMessages(path, system)
    expect(first.ok).toBe(true)
    expect(first.messages.map((m) => m.text)).toEqual(['the first owner message'])
    appendFileSync(path, `${second.slice(20)}\n`)
    expect(T.ownerMessages(path, system).messages.map((m) => m.text)).toEqual(['the first owner message', 'the second owner message'])
  })
})

describe('107.9 review B L5: the bug lane reads whole words', () => {
  const copy = { read: (path) => (path.endsWith('BATCHES.md') ? '# Batches\n\n## Batch 1\n' : null) }
  const lane = (title, goal = 'Make it work.') => isBugLane(copy, FOLDER, [{ id: '12.1', text: `# Story 12.1: ${title}\n\n## Goal\n\n${goal}\n` }])
  it('fixture, prefix, debugger and bugle are not fixes; fix, fixes, fixed, bug, bugs and regression are', () => {
    for (const title of ['fixture loader', 'prefix the names', 'debugger panel', 'bugle sound']) expect(lane(title)).toBe(false)
    for (const title of ['fix the loader', 'fixes the loader', 'Fixed: the loader', 'bug in the loader', 'bugs', 'a regression']) expect(lane(title)).toBe(true)
  })
})
