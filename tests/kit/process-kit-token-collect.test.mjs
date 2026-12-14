/**
 * process-kit-token-collect.test.mjs: token-collect.mjs (story 111.4).
 *
 * Every repo, worktree and Claude projects folder is a throwaway folder; main() gets its own system, so no real log of
 * the owner is read. The logs are written here, with a planted phrase where a leak would show.
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const FIXTURES = fileURLToPath(new URL('../fixtures/kit/agent-runs/', import.meta.url))
const { main, SYSTEM } = await import(pathToFileURL(join(KIT, 'core', '.saen', 'token-collect.mjs')).href)
const runs = await import(pathToFileURL(join(KIT, 'guard', '.saen', 'agent-runs.mjs')).href)
const FOLDER = '7-demo'
const PLANT = 'PLANTED-PHRASE-xyzzy'
const SESSION = '11111111-1111-4111-8111-111111111111'

afterAll(cleanup)

const git = (cwd, ...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd, encoding: 'utf8' })
const stamp = (n) => new Date(Date.UTC(2026, 11, 8, 9, 0, 0) + n * 60_000).toISOString()

/** A repo with one worktree in `trees/`, an epic folder and an empty projects folder. */
function world() {
  const base = scratch('token-collect-')
  const root = join(base, 'repo')
  mkdirSync(join(root, 'docs', 'epics', FOLDER, '_evidence'), { recursive: true })
  git(base, 'init', '-q', '-b', 'main', root)
  git(root, 'commit', '-q', '--allow-empty', '-m', 'start')
  mkdirSync(join(base, 'trees'))
  git(root, 'worktree', 'add', '-q', '-b', 'side', join(base, 'trees', 'wt1'))
  const projects = join(base, 'projects')
  mkdirSync(projects)
  const log = join(root, 'docs', 'epics', FOLDER, '_evidence', 'agent-runs.jsonl')
  const system = { ...SYSTEM, root, projects, out: (t) => (system.said += t), err: (t) => (system.said += t), said: '' }
  return { base, root, projects, log, system, wt: join(base, 'trees', 'wt1'), gone: join(base, 'trees', 'gone') }
}

const user = (n, text, extra = {}) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: stamp(n), ...extra })
const reply = (n, id, usage, extra = {}) => ({
  type: 'assistant',
  message: { id, model: 'model-a', role: 'assistant', content: [{ type: 'text', text: PLANT }], usage },
  timestamp: stamp(n),
  ...extra,
})
const use = (i, o, r = 0, w = 0) => ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: r, cache_creation_input_tokens: w })
const jsonl = (lines) => `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`

/** Writes a session log and its agents ({ id, type, lines }) under a project folder. */
function session(w, folder, id, lines, agents = []) {
  const dir = join(w.projects, folder)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, `${id}.jsonl`), jsonl(lines))
  for (const agent of agents) {
    const sub = join(dir, id, 'subagents')
    mkdirSync(sub, { recursive: true })
    writeFileSync(join(sub, `agent-${agent.id}.jsonl`), jsonl(agent.lines))
    writeFileSync(join(sub, `agent-${agent.id}.meta.json`), JSON.stringify({ agentType: agent.type ?? 'general-purpose', description: PLANT }))
  }
}

/** One agent whose brief is `brief`, working in `cwd` on `branch`. */
function agent(id, brief, { cwd, branch = 'HEAD', type, usage = use(1, 2, 3, 4) } = {}) {
  const at = { cwd, gitBranch: branch, isSidechain: true, agentId: id }
  return { id, type, lines: [user(0, brief, at), reply(1, `m-${id}`, usage, at), reply(3, `n-${id}`, use(10, 20), at)] }
}

const collect = (w, extra = []) => main(['--epic', FOLDER, ...extra], w.system)
const lines = (w) => readFileSync(w.log, 'utf8').trim().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
const byId = (w, id) => lines(w).filter((l) => l.agentId === id)

describe('DW-1: a session in a folder with no kit, or in a worktree that is gone', () => {
  it('collects both, and no run in a folder beside the worktrees that is there and no repo', () => {
    const w = world()
    session(w, 'folder-a', SESSION, [user(0, 'x', { cwd: w.wt, gitBranch: 'docs/epic-7-demo' }), reply(1, 'm1', use(1, 2), { cwd: w.wt, gitBranch: 'docs/epic-7-demo' })], [
      agent('aa1', 'Build STORY-7.1 now', { cwd: w.gone }),
      agent('aa2', 'Build STORY-7.2 now', { cwd: join(w.base, 'trees') }),
    ])
    expect(existsSync(join(w.wt, '.saen'))).toBe(false)
    expect(collect(w)).toBe(0)
    expect(byId(w, 'aa1')[0].story).toBe('7.1')
    expect(byId(w, 'aa2')).toHaveLength(0)
    expect(byId(w, SESSION)[0].agentType).toBe('main')
    expect(w.system.said).toMatch(/2 lines collected/)
  })

  it('does not collect a log of another repo, and says how many it left', () => {
    const w = world()
    const other = join(w.base, 'other')
    mkdirSync(other)
    git(w.base, 'init', '-q', '-b', 'main', other)
    session(w, 'folder-b', SESSION, [user(0, 'x', { cwd: other, gitBranch: 'epic/7-demo' })], [agent('bb1', 'Build STORY-7.1', { cwd: other })])
    expect(collect(w)).toBe(0)
    expect(readFileSync(w.log, 'utf8')).toBe('\n')
    expect(w.system.said).toMatch(/0 lines collected, 0 left out, 2 logs of other repos not read, 0 unreadable/)
  })
})

describe('DW-2: a second run changes nothing; replace by agent id; hand-written stays', () => {
  it('keeps the file the same, swaps the hook line and keeps the rest', () => {
    const w = world()
    session(w, 'f', SESSION, [user(0, 'x', { cwd: w.wt })], [agent('cc1', 'STORY-7.1', { cwd: w.wt })])
    const hand = { date: '2026-12-08', story: '-', stage: 'stories', model: 'opus', tokens: 5, note: 'by hand' }
    const hook = { time: stamp(9), agentId: 'cc1', agentType: 'general-purpose', stage: null, model: 'old', inTokens: 99, outTokens: 0, cacheRead: 0, cacheWrite: 0, minutes: 0 }
    const other = { ...hook, agentId: 'zz9', model: 'kept' }
    writeFileSync(w.log, `${JSON.stringify(hand)}\n${JSON.stringify(hook)}\nnot json\n${JSON.stringify(other)}\n`)
    collect(w)
    const first = readFileSync(w.log, 'utf8')
    const all = first.trim().split('\n')
    expect(all.slice(0, 3)).toEqual([JSON.stringify(hand), 'not json', JSON.stringify(other)])
    expect(byId(w, 'cc1')).toHaveLength(1)
    expect(byId(w, 'cc1')[0].model).toBe('model-a')
    collect(w)
    expect(readFileSync(w.log, 'utf8')).toBe(first)
  })
})

describe('DW-3: the story and the stage', () => {
  const go = (briefs) => {
    const w = world()
    session(w, 'f', SESSION, [user(0, 'x', { cwd: w.wt })], briefs.map(([id, brief, opts]) => agent(id, brief, { cwd: w.wt, ...opts })))
    collect(w)
    return w
  }

  it('story: the Story line, then an id in the brief, then the branch, then the folder', () => {
    const w = go([
      ['s1', 'Intro\nStory: 7.3\nSee also STORY-7.9', {}],
      ['s2', 'Build STORY-7.4 and STORY-7.5', {}],
      ['s3', 'docs/epics/7-demo only', { branch: 'story/7.6-name' }],
      ['s4', 'docs/epics/7-demo only', { cwd: '/nonexistent-root/story-7.7' }],
    ])
    expect(byId(w, 's1')[0].story).toBe('7.3')
    expect(byId(w, 's2')[0]).toMatchObject({ story: '7.4', stories: 2 })
    expect(byId(w, 's3')[0].story).toBe('7.6')
    expect(byId(w, 's4')).toHaveLength(0) // cwd outside any worktree of this repo: not collected
  })

  it('story: the folder name is the last step, and another epic leaves the agent out', () => {
    const w = world()
    const inFolder = join(w.base, 'trees', 'story-7.7')
    session(w, 'f', SESSION, [user(0, 'x', { cwd: w.wt })], [
      agent('t1', 'no id here, docs/epics/7-demo', { cwd: inFolder }),
      agent('t2', 'Story: 9.1\ndocs/epics/7-demo', { cwd: w.wt }),
      agent('t3', 'nothing at all', { cwd: w.wt }),
    ])
    collect(w)
    expect(byId(w, 't1')[0].story).toBe('7.7')
    expect(byId(w, 't2')).toHaveLength(0)
    expect(byId(w, 't3')).toHaveLength(0)
    expect(w.system.said).toMatch(/2 left out/)
  })

  it('stage: the type, then a Stage line, then other', () => {
    const w = go([
      ['g1', 'Stage: walk\nSTORY-7.1', { type: 'sl-builder' }],
      ['g2', 'Stage: final-review\nSTORY-7.1', {}],
      ['g3', 'Stage: nonsense\nSTORY-7.1', {}],
      ['g4', 'STORY-7.1', { type: 'sl-merger' }],
    ])
    expect(['g1', 'g2', 'g3', 'g4'].map((id) => byId(w, id)[0].stage)).toEqual(['build', 'final-review', 'other', 'merge'])
  })

  it('a brief with control characters gives clean lines', () => {
    const w = go([['c1', 'Story: 7.1\u0000\u001b[31m‮\nStage: build\u0007', {}]])
    expect(byId(w, 'c1')[0]).toMatchObject({ story: '7.1', stage: 'other' })
    expect(/[\u0000-\u0008\u000b-\u001f‮]/.test(readFileSync(w.log, 'utf8'))).toBe(false)
  })
})

describe('DW-4: a main session is split at the Ready answer', () => {
  const at = (w) => ({ cwd: w.wt, gitBranch: 'epic/7-demo' })

  it('plan before the answer, lead after it, lead has after', () => {
    const w = world()
    const answer = {
      ...user(5, 'x', at(w)),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] },
      toolUseResult: { answers: { 'Ready to implement?': 'Yes, go' } },
    }
    session(w, 'f', SESSION, [user(0, 'idea', at(w)), reply(1, 'a', use(1, 1), at(w)), reply(4, 'b', use(2, 2), at(w)), answer, reply(6, 'c', use(4, 4), at(w)), reply(8, 'd', use(8, 8), at(w))])
    collect(w)
    const [plan, lead] = byId(w, SESSION)
    expect(plan).toMatchObject({ stage: 'plan', inTokens: 3, outTokens: 3, end: stamp(4) })
    expect(lead).toMatchObject({ stage: 'lead', inTokens: 12, outTokens: 12, after: plan.end, start: stamp(6), end: stamp(8) })
  })

  it('with no answer all of it is plan; a refusal is not an answer', () => {
    const w = world()
    const no = { ...user(5, 'No, not yet: ready to implement is wrong', at(w)), origin: { kind: 'human' } }
    session(w, 'f', SESSION, [user(0, 'idea', at(w)), reply(1, 'a', use(1, 1), at(w)), no, reply(6, 'c', use(4, 4), at(w))])
    collect(w)
    const found = byId(w, SESSION)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ stage: 'plan', inTokens: 5 })
    expect(found[0].after).toBeUndefined()
  })
})

describe('DW-5: the counts equal agent-runs.mjs', () => {
  it.each(['repeated-ids', 'shrinking-usage', 'subagent-three', 'main-session'])('on the fixture %s', async (name) => {
    const w = world()
    const text = readFileSync(join(FIXTURES, `${name}.jsonl`), 'utf8').replace(/"cwd":"[^"]*"/g, `"cwd":${JSON.stringify(w.wt)}`)
    const file = join(w.base, `${name}.jsonl`)
    writeFileSync(file, text)
    let written = ''
    const hook = { ...runs.SYSTEM, root: w.base, readInput: async () => JSON.stringify({ hook_event_name: 'SubagentStop', agent_id: 'x1', agent_type: 'general-purpose', agent_transcript_path: file }), appendFile: (_p, t) => (written = t), err: () => {} }
    await runs.main([], hook)
    const expected = JSON.parse(written)
    const dir = join(w.projects, 'f', SESSION, 'subagents')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'agent-x1.jsonl'), `${text.replace(/^(\{"type":"user".*?)"content":"[^"]*"/, '$1"content":"Story: 7.1"')}`)
    writeFileSync(join(w.projects, 'f', `${SESSION}.jsonl`), jsonl([user(0, 'x', { cwd: w.wt })]))
    collect(w)
    const got = byId(w, 'x1')[0]
    expect(got).toBeDefined()
    for (const key of ['inTokens', 'outTokens', 'cacheRead', 'cacheWrite', 'minutes', 'model', 'start', 'end']) expect(got[key]).toEqual(expected[key])
  })
})

describe('DW-6: unreadable logs are named and counted', () => {
  it('names a log it cannot read and counts it in the last line', () => {
    const w = world()
    session(w, 'f', SESSION, [user(0, 'x', { cwd: w.wt })], [agent('dd1', 'STORY-7.1', { cwd: w.wt })])
    symlinkSync(join(w.base, 'nowhere'), join(w.projects, 'f', '22222222-2222-4222-8222-222222222222.jsonl'))
    const sub = join(w.projects, 'f', SESSION, 'subagents')
    rmSync(join(sub, 'agent-dd1.jsonl'))
    symlinkSync(join(w.base, 'nowhere'), join(sub, 'agent-dd1.jsonl'))
    expect(collect(w)).toBe(0)
    expect(w.system.said).toMatch(/cannot read dd1: cannot be read/)
    expect(w.system.said).toMatch(/cannot read 22222222-2222-4222-8222-222222222222/)
    expect(w.system.said.trim().split('\n').at(-1)).toMatch(/2 unreadable, /)
  })

  it('refuses a log file that is a link, writes nothing and exits 1', () => {
    const w = world()
    symlinkSync(join(w.base, 'elsewhere'), w.log)
    expect(collect(w)).toBe(1)
    expect(w.system.said).toMatch(/nothing was written/)
  })

  it('a usage mistake is exit 2', () => {
    const w = world()
    expect(main([], w.system)).toBe(2)
    expect(main(['--epic', '../x'], w.system)).toBe(2)
  })
})

describe('DW-7: no text of a log is written or printed', () => {
  it('has the planted phrase in neither the lines nor the output', () => {
    const w = world()
    session(w, 'f', SESSION, [user(0, `${PLANT} Story: 7.1`, { cwd: w.wt, gitBranch: `epic/7-${PLANT}` })], [
      agent('ee1', `${PLANT}\nStory: 7.1\nStage: build`, { cwd: w.wt, branch: `story/7.1-${PLANT}` }),
    ])
    collect(w)
    expect(readFileSync(w.log, 'utf8')).not.toContain(PLANT)
    expect(w.system.said).not.toContain(PLANT)
    expect(w.system.said).not.toContain('Stage:')
  })
})

describe('R2: a main session counts for one epic only', () => {
  const at = (w) => ({ cwd: w.wt, gitBranch: 'main' })
  const typed = (n, text, w) => ({ ...user(n, text, at(w)), origin: { kind: 'human' } })
  const ask = (n, w, answer) => ({
    ...user(n, 'x', at(w)),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'ok' }] },
    toolUseResult: { answers: { 'Ready to implement?': answer } },
  })
  const withTool = (n, id, input, w) => {
    const line = reply(n, id, use(1, 1), at(w))
    line.message.content = [{ type: 'tool_use', id: `t${n}`, name: 'Agent', input }]
    return line
  }
  const both = (w) => {
    mkdirSync(join(w.root, 'docs', 'epics', '8-other', '_evidence'), { recursive: true })
    const run = (folder) => {
      const file = join(w.base, `out-${folder}.jsonl`)
      main(['--epic', folder, '--out', file], w.system)
      return readFileSync(file, 'utf8').trim().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l))
    }
    return [run('7-demo'), run('8-other')]
  }
  const sum = (found) => found.reduce((n, l) => n + l.inTokens + l.outTokens, 0)

  it('one session on two epics: the two collections equal the log', () => {
    const w = world()
    mkdirSync(join(w.root, 'docs', 'epics', '8-other', '_evidence'), { recursive: true })
    session(w, 'f', SESSION, [
      typed(0, 'work on docs/epics/7-demo', w), reply(1, 'a', use(1, 1), at(w)), reply(2, 'b', use(2, 2), at(w)),
      typed(3, 'now epic-8 please', w), reply(4, 'c', use(4, 4), at(w)), reply(5, 'd', use(8, 8), at(w)),
    ])
    const [one, two] = both(w)
    expect(sum(one)).toBe(6)
    expect(sum(two)).toBe(24)
    expect(sum(one) + sum(two)).toBe(30)
  })

  it('a Ready answer for the other epic does not end this plan', () => {
    const w = world()
    mkdirSync(join(w.root, 'docs', 'epics', '8-other', '_evidence'), { recursive: true })
    session(w, 'f', SESSION, [
      typed(0, 'docs/epics/8-other', w), reply(1, 'a', use(1, 1), at(w)), ask(2, w, 'Yes'),
      typed(3, 'docs/epics/7-demo', w), reply(4, 'b', use(2, 2), at(w)), reply(5, 'c', use(4, 4), at(w)),
    ])
    const [one, two] = both(w)
    expect(one.map((l) => l.stage)).toEqual(['plan'])
    expect(sum(one)).toBe(12)
    expect(two.map((l) => l.stage)).toEqual(['plan'])
  })

  it('an idle night adds no minutes', () => {
    const w = world()
    session(w, 'f', SESSION, [
      typed(0, 'docs/epics/7-demo', w), reply(1, 'a', use(1, 1), at(w)), reply(5, 'b', use(1, 1), at(w)), reply(700, 'c', use(1, 1), at(w)), reply(703, 'd', use(1, 1), at(w)),
    ])
    const [one] = both(w)
    expect(one[0].minutes).toBe(7) // 1 to 5 and 700 to 703: 4 + 3; the night between is not work
  })

  it('a tool result naming another epic changes nothing; a tool input does', () => {
    const w = world()
    mkdirSync(join(w.root, 'docs', 'epics', '8-other', '_evidence'), { recursive: true })
    const result = { ...user(2, 'x', at(w)), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: 'see docs/epics/8-other and epic-8' }] } }
    session(w, 'f', SESSION, [
      typed(0, 'docs/epics/7-demo', w), reply(1, 'a', use(1, 1), at(w)), result, reply(3, 'b', use(2, 2), at(w)),
      withTool(4, 'c', { prompt: 'Build STORY-8.2' }, w), reply(5, 'd', use(4, 4), at(w)),
    ])
    const [one, two] = both(w)
    expect(sum(one)).toBe(2 + 4 + 2) // a, b and c (the message that holds the tool input is still on epic 7)
    expect(sum(two)).toBe(8)
  })
})
