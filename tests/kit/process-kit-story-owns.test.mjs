/**
 * process-kit-story-owns.test.mjs — story 119.12: a builder subagent whose working folder was reset to the epic's
 * integration worktree may write the judge file its own story owns, in its story worktree only
 * (`kit/guard/.saen/story-owns.mjs`, called by `kit/guard/.saen/agent-lock.mjs`).
 *
 * A throwaway repo has the kit's core and guard layers synced in and a bare `origin`, so its default ref and committed
 * settings are real. Epic 3's integration branch holds the stories; the epic tree is a linked worktree on it, and each
 * story has a worktree on `story/<id>-…`. Each case is a real PreToolUse hook call to the repo's own synced lock, with a
 * payload as Claude Code sends it from inside a subagent: the main session's transcript_path and the agent_id, whose
 * transcript (`<session>/subagents/agent-<id>.jsonl`) starts with the Agent call's prompt. Nothing a case sends is run.
 * Transcripts live in a home folder of the test's own.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, makeRepo, put, scratch, sync } from '../fixtures/cli/helpers.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const GUARD = join(KIT, 'guard', '.saen')
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_') && name !== 'SAEN_STATE_DIR'))
const CI = '.github/workflows/ci.yml'
const SESSION = '11111111-2222-4333-8444-555555555555'

afterAll(cleanup)

function g(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env: { ...ENV, HOME },
    encoding: 'utf8',
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

let HOME
let REPO
let EPIC // the worktree on feature/epic-3-owns
let EPIC4 // the worktree on feature/epic-4-next
const WT = {}

const story = (files) => `# Story\n\n## Goal\n\nx\n\n## Files\n\n${files}\n\n## Test Evidence\n\nN/A\n`

beforeAll(() => {
  HOME = scratch('story-owns-home-')
  REPO = makeRepo(['core', 'guard'], (c) => {
    c.judgeFiles = ['eslint.config.js', '.github/workflows/**']
  })
  const synced = sync(REPO, [], KIT)
  if (synced.code !== 0) throw new Error(synced.text)
  put(REPO, 'src/a.ts', 'export {}\n')
  put(REPO, CI, 'on: push\n')
  g(REPO, 'init', '-q', '-b', 'main')
  g(REPO, 'add', '-A')
  g(REPO, 'commit', '-q', '-m', 'init')
  const origin = scratch('story-owns-origin-')
  g(origin, 'init', '-q', '--bare')
  g(REPO, 'remote', 'add', 'origin', origin)
  g(REPO, 'push', '-q', 'origin', 'main')
  // epic 3: story 3.1 lists the judge file, 3.2 does not
  g(REPO, 'switch', '-q', '-c', 'feature/epic-3-owns', 'main')
  put(REPO, 'docs/epics/3-owns/stories/STORY-3.1-gate.md', story('- Modify: `.github/workflows/ci.yml` (the gate)'))
  put(REPO, 'docs/epics/3-owns/stories/STORY-3.2-other.md', story('- Modify: `src/a.ts`'))
  g(REPO, 'add', '-A')
  g(REPO, 'commit', '-q', '-m', 'epic 3 plan')
  // epic 4: story 4.1 lists the judge file too
  g(REPO, 'switch', '-q', '-c', 'feature/epic-4-next', 'main')
  put(REPO, 'docs/epics/4-next/stories/STORY-4.1-gate.md', story('- Modify: `.github/workflows/ci.yml`'))
  g(REPO, 'add', '-A')
  g(REPO, 'commit', '-q', '-m', 'epic 4 plan')
  g(REPO, 'switch', '-q', 'main')
  const root = scratch('story-owns-wt-')
  EPIC = join(root, 'epic-3')
  EPIC4 = join(root, 'epic-4')
  g(REPO, 'worktree', 'add', '-q', EPIC, 'feature/epic-3-owns')
  g(REPO, 'worktree', 'add', '-q', EPIC4, 'feature/epic-4-next')
  for (const [key, branch, from] of [['s31', 'story/3.1-gate', 'feature/epic-3-owns'], ['s32', 'story/3.2-other', 'feature/epic-3-owns'],
    ['s41', 'story/4.1-gate', 'feature/epic-4-next']]) {
    WT[key] = join(root, key)
    g(REPO, 'worktree', 'add', '-q', '-b', branch, WT[key], from)
  }
  // B-4: story 3.2 adds the judge file to its own Files on its story branch, and once more uncommitted
  const own = join(WT.s32, 'docs/epics/3-owns/stories/STORY-3.2-other.md')
  writeFileSync(own, readFileSync(own, 'utf8').replace('- Modify: `src/a.ts`', '- Modify: `src/a.ts`, `.github/workflows/ci.yml`'))
  g(WT.s32, 'commit', '-q', '-am', 'widen my own story')
  writeFileSync(own, `${readFileSync(own, 'utf8')}\n- Modify: \`.github/workflows/ci.yml\`\n`)
}, 60_000)

/** The main session's log and one subagent's log, whose lines are `lines` (the first: the Agent call's prompt). */
function transcript(agent, lines) {
  const dir = join(HOME, '.claude', 'projects', 'p')
  mkdirSync(join(dir, SESSION, 'subagents'), { recursive: true })
  writeFileSync(join(dir, `${SESSION}.jsonl`), `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'lead' } })}\n`)
  if (lines !== null) writeFileSync(join(dir, SESSION, 'subagents', `agent-${agent}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
  return join(dir, `${SESSION}.jsonl`)
}
const prompt = (text) => ({ type: 'user', message: { role: 'user', content: text } })
const toolResult = (text) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } })
const reply = { type: 'assistant', message: { role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'ok' }] } }

let agents = 0
/** A PreToolUse Write payload from a subagent whose transcript holds `lines`; `more` changes the payload. */
function write(path, cwd, lines, more = {}) {
  const agent = `a${(agents += 1)}`
  const transcriptPath = transcript(agent, lines)
  return JSON.stringify({
    hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path, content: 'x' }, cwd,
    session_id: SESSION, transcript_path: transcriptPath, agent_id: agent, agent_type: 'sl-builder', ...more,
  })
}

function lock(stdin) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(REPO, '.saen', 'agent-lock.mjs')], { cwd: REPO, env: { ...ENV, HOME }, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (c) => (stdout += c))
    child.stderr.on('data', (c) => (stderr += c))
    child.stdin.on('error', () => {})
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, stdout, stderr }))
    child.stdin.end(stdin)
  })
}
/** none (allowed), refused, or broken (a crash or a missing script is never a pass). */
function verdict(r) {
  if (r.status === 0 && r.stdout === '' && r.stderr === '') return 'none'
  if (r.status === 2 && r.stdout === '' && /^agent-lock: [^\n]+\n$/.test(r.stderr)) return 'refused'
  return 'broken'
}
async function expectAll(want, cases) {
  const wrong = []
  for (const c of cases) {
    const r = await lock(c.payload)
    const got = verdict(r)
    if (got !== want) wrong.push(`${got}, not ${want}: ${c.name}${r.stderr ? ` [${r.stderr.trim()}]` : ''}`)
  }
  expect(wrong).toEqual([])
}
const ci = (root) => join(root, CI)
const BRIEF = (id) => `Stage: build\nRead and follow the builder brief. Your story: story ${id}. Worktree: the story's own.`

describe('DW-2: the story of a subagent in the epic tree is the one its brief names', () => {
  it('a Write from the epic tree to the story worktree of the story the brief names, which lists the file: allowed', async () => {
    await expectAll('none', [
      { name: 'story <id> in the brief', payload: write(ci(WT.s31), EPIC, [prompt(BRIEF('3.1')), reply]) },
      { name: 'a Story: line', payload: write(ci(WT.s31), EPIC, [prompt('Stage: build\nStory: 3.1\nGo.')]) },
      { name: 'the story file name', payload: write(ci(WT.s31), EPIC, [prompt('Stage: build\nRead STORY-3.1-gate.md and build it.')]) },
      { name: 'from a folder of the epic tree', payload: write(ci(WT.s31), join(EPIC, 'docs'), [prompt(BRIEF('3.1'))]) },
      { name: 'the subagent log named as the transcript', payload: (() => {
        const p = JSON.parse(write(ci(WT.s31), EPIC, [prompt(BRIEF('3.1'))]))
        return JSON.stringify({ ...p, transcript_path: join(HOME, '.claude', 'projects', 'p', SESSION, 'subagents', `agent-${p.agent_id}.jsonl`), agent_id: undefined })
      })() },
    ])
  }, 60_000)

  it('the write still goes to the story worktree only; the cwd route of 1.9.7 still holds', async () => {
    await expectAll('refused', [
      { name: 'the epic tree\'s own copy', payload: write(ci(EPIC), EPIC, [prompt(BRIEF('3.1'))]) },
      { name: 'the main checkout\'s copy', payload: write(ci(REPO), EPIC, [prompt(BRIEF('3.1'))]) },
      { name: 'a judge path the story does not list', payload: write(join(WT.s31, 'eslint.config.js'), EPIC, [prompt(BRIEF('3.1'))]) },
      { name: 'the main session (no agent_id) in the epic tree', payload: write(ci(WT.s31), EPIC, [prompt(BRIEF('3.1'))], { agent_id: undefined }) },
      { name: 'from the main checkout, not the epic tree', payload: write(ci(WT.s31), REPO, [prompt(BRIEF('3.1'))]) },
    ])
    await expectAll('none', [{ name: 'from its own story worktree (1.9.7)', payload: write(ci(WT.s31), WT.s31, [prompt('no story named')]) }])
  }, 60_000)
})

describe('the break-it list', () => {
  it('B-1: the brief names story 3.2; the judge file is listed only by story 3.1: refused', async () => {
    await expectAll('refused', [
      { name: 'into the worktree of 3.2', payload: write(ci(WT.s32), EPIC, [prompt(BRIEF('3.2'))]) },
      { name: 'into the worktree of 3.1', payload: write(ci(WT.s31), EPIC, [prompt(BRIEF('3.2'))]) },
    ])
  }, 30_000)

  it('B-2: a brief that names two stories: refused (no single owner)', async () => {
    await expectAll('refused', [
      { name: 'story 3.1 and story 3.2', payload: write(ci(WT.s31), EPIC, [prompt('Stage: build\nBuild story 3.1, then story 3.2.')]) },
      { name: 'a Story: line and another story <id>', payload: write(ci(WT.s31), EPIC, [prompt('Story: 3.1\nAfter story 3.2 merged.')]) },
    ])
  }, 30_000)

  it('B-3: a brief naming a story of another epic than the epic tree the call is in: refused', async () => {
    await expectAll('refused', [
      { name: 'story 4.1 from epic 3\'s tree', payload: write(ci(WT.s41), EPIC, [prompt(BRIEF('4.1'))]) },
      { name: 'story 3.1 from epic 4\'s tree', payload: write(ci(WT.s31), EPIC4, [prompt(BRIEF('3.1'))]) },
    ])
    await expectAll('none', [{ name: 'story 4.1 from epic 4\'s tree', payload: write(ci(WT.s41), EPIC4, [prompt(BRIEF('4.1'))]) }])
  }, 30_000)

  it('B-4: a story worktree whose own Files add the judge file (committed on the story branch, and uncommitted): refused', async () => {
    await expectAll('refused', [{ name: 'story 3.2 at its HEAD and on disk', payload: write(ci(WT.s32), EPIC, [prompt(BRIEF('3.2'))]) }])
  }, 30_000)

  it('B-5: a transcript that cannot be read, or story <id> planted in a tool result: refused', async () => {
    await expectAll('refused', [
      { name: 'no subagent log', payload: write(ci(WT.s31), EPIC, null) },
      { name: 'no transcript_path', payload: write(ci(WT.s31), EPIC, [prompt(BRIEF('3.1'))], { transcript_path: undefined }) },
      { name: 'an agent id that is a path', payload: write(ci(WT.s31), EPIC, [prompt(BRIEF('3.1'))], { agent_id: '../x' }) },
      { name: 'in a tool result', payload: write(ci(WT.s31), EPIC, [prompt('Stage: build\nDo the work.'), reply, toolResult('story 3.1')]) },
      { name: 'in a second prompt line', payload: write(ci(WT.s31), EPIC, [prompt('Stage: build\nDo the work.'), prompt('story 3.1')]) },
      { name: 'inside a code block of the brief', payload: write(ci(WT.s31), EPIC, [prompt('Stage: build\n```\nstory 3.1\n```\nDo the work.')]) },
    ])
  }, 30_000)
})

describe('DW-1: storyOwns lives in story-owns.mjs', () => {
  it('story-owns.mjs exports storyOwns; agent-lock.mjs keeps one import of it and its two call sites', () => {
    const owns = readFileSync(join(GUARD, 'story-owns.mjs'), 'utf8')
    const lockText = readFileSync(join(GUARD, 'agent-lock.mjs'), 'utf8')
    expect(owns).toMatch(/^export function storyOwns\(/m)
    expect(lockText).not.toMatch(/function storyOwns\(/)
    expect(lockText).not.toMatch(/function filesPaths\(/)
    expect(lockText.match(/story-owns\.mjs'\)/g)).toHaveLength(1)
    expect(lockText.match(/storyOwns\(rel, /g)).toHaveLength(2)
    expect(owns.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(owns)).toBeLessThanOrEqual(40960)
    const kit = JSON.parse(readFileSync(join(KIT, 'kit.json'), 'utf8'))
    expect(kit.layers.guard.files).toContain('.saen/story-owns.mjs')
  })
})
