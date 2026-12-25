/**
 * process-kit-agent-runs.test.mjs — the guard layer's token log hook (story 106.12).
 *
 * The hook runs from a copy inside a throwaway repo, as Claude Code starts it: node, the hook JSON on stdin. The
 * transcripts are small fixtures (tests/fixtures/kit/agent-runs/) or lines written here; no real transcript is read.
 * A few cases call main() with a system of their own (a failing write, a thrown error, a small size limit).
 */
import { afterAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { cleanup, scratch } from '../fixtures/cli/helpers.mjs'

const KIT = fileURLToPath(new URL('../../kit/', import.meta.url))
const FIXTURES = fileURLToPath(new URL('../fixtures/kit/agent-runs/', import.meta.url))
const SOURCE = join(KIT, 'guard', '.saen', 'agent-runs.mjs')
const THREE = join(FIXTURES, 'subagent-three.jsonl')
const REPEATED = join(FIXTURES, 'repeated-ids.jsonl')
const SHRINKING = join(FIXTURES, 'shrinking-usage.jsonl')
const NO_ASSISTANT = join(FIXTURES, 'no-assistant.jsonl')
const MAIN_SESSION = join(FIXTURES, 'main-session.jsonl')
const NOW = '2026-12-08T12:00:00.000Z'

afterAll(cleanup)

/** A repo with the hook copied into its .saen folder (as a kit sync would), and the epic folders asked for. */
function repo({ epics = [] } = {}) {
  const root = scratch('agent-runs-')
  mkdirSync(join(root, '.saen'), { recursive: true })
  copyFileSync(SOURCE, join(root, '.saen', 'agent-runs.mjs'))
  for (const name of epics) mkdirSync(join(root, 'docs', 'epics', name), { recursive: true })
  return root
}

/** Runs the hook as Claude Code does: node, `input` (an object, or the raw text) on stdin. */
function hook(root, input, { raw } = {}) {
  const ran = spawnSync(process.execPath, [join(root, '.saen', 'agent-runs.mjs')], {
    cwd: root,
    input: raw ?? JSON.stringify(input),
    encoding: 'utf8',
    timeout: 20000,
  })
  return { code: ran.status, out: ran.stdout, err: ran.stderr }
}

const subagent = (path, extra = {}) => ({
  session_id: 's1',
  transcript_path: '/nowhere/main.jsonl',
  cwd: '/work/repo',
  hook_event_name: 'SubagentStop',
  stop_hook_active: false,
  agent_id: 'a1',
  agent_type: 'general-purpose',
  agent_transcript_path: path,
  last_assistant_message: 'done',
  ...extra,
})

const sessionEnd = (path, extra = {}) => ({
  session_id: 'sess-9',
  transcript_path: path,
  cwd: '/work/repo',
  hook_event_name: 'SessionEnd',
  reason: 'other',
  ...extra,
})

const lines = (file) => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((text) => JSON.parse(text))
const logIn = (root) => join(root, '.saen', 'agent-runs.jsonl')
const mode = (path) => statSync(path).mode & 0o777

/** A transcript file of the given lines (objects are written as JSON, strings as they are). */
function transcript(root, name, items) {
  const path = join(root, name)
  writeFileSync(path, `${items.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('\n')}\n`)
  return path
}

const usage = (input = 1, output = 2, read = 3, write = 4) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
})
const assistant = (extra = {}) => ({ type: 'assistant', message: { id: 'm', model: 'model-x', usage: usage() }, ...extra })
const brief = (text) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: '2026-12-08T10:00:00.000Z' })

/** Imports the hook's module the way a test does: nothing runs. */
const load = () => import(pathToFileURL(SOURCE).href)

/** main() with a system of its own: stdin text, a clock, and what it writes to stderr and to the log. */
async function runMain(root, input, over = {}) {
  const { main, SYSTEM } = await load()
  const errors = []
  const appended = []
  const system = {
    ...SYSTEM,
    root,
    now: () => Date.parse(NOW),
    readInput: async () => (typeof input === 'string' ? input : JSON.stringify(input)),
    err: (text) => errors.push(text),
    appendFile: (path, text) => appended.push({ path, text }),
    ...over,
  }
  const code = await main([], system)
  return { code, errors, appended }
}

describe('106.12 DW-1: the sums, the model and the minutes', () => {
  it('gives the exact sums of the three assistant lines of the fixture', () => {
    const root = repo()
    const ran = hook(root, subagent(THREE))
    expect(ran).toMatchObject({ code: 0, out: '' })
    const [line] = lines(logIn(root))
    expect(line).toMatchObject({
      agentId: 'a1',
      agentType: 'general-purpose',
      model: 'model-b', // the last message.model
      inTokens: 33,
      outTokens: 330,
      cacheRead: 3300,
      cacheWrite: 33000,
      minutes: 6.5, // 10:00:00 to 10:06:30
    })
    expect(line.time).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    // 108.3: start and end added after the 1.7.0 keys
    expect(Object.keys(line)).toEqual(['time', 'agentId', 'agentType', 'stage', 'story', 'branch', 'model', 'models', 'inTokens', 'outTokens', 'cacheRead', 'cacheWrite', 'minutes', 'start', 'end']) // 119.18: models
  })

  it('skips a line that is not JSON, a blank line and a line that is not an assistant line', async () => {
    const root = repo()
    const path = transcript(root, 't.jsonl', ['{"type":"assistant"', 'nonsense', '[1,2]', '"text"', 'null', assistant(), { type: 'user', message: { usage: usage(100, 100, 100, 100) } }])
    const { appended } = await runMain(root, subagent(path))
    expect(JSON.parse(appended[0].text)).toMatchObject({ inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4 })
  })

  it('counts one API message once when Claude Code writes it as several lines with the same id', () => {
    const root = repo()
    hook(root, subagent(REPEATED))
    const [line] = lines(logIn(root))
    // msg_a is on three lines (5, 50, 500, 5000 each): once, plus msg_b (7, 70, 700, 7000)
    expect(line).toMatchObject({ inTokens: 12, outTokens: 120, cacheRead: 1200, cacheWrite: 12000, minutes: 1.3 })
  })

  it('counts one message once with the largest figure of each kind among its lines, as release-report does', () => {
    const root = repo()
    hook(root, subagent(SHRINKING))
    const [line] = lines(logIn(root))
    // msg_s on three lines, (2, 90, 200, 3000), (5, 40, 100, 1000), (1, 60, 900, 2000): the largest of each kind is
    // (5, 90, 900, 3000), where the last line alone would give (1, 60, 900, 2000); plus msg_t (7, 70, 700, 7000)
    expect(line).toMatchObject({ inTokens: 12, outTokens: 160, cacheRead: 1600, cacheWrite: 10000, minutes: 0.5 })
  })

  it('counts every line that has no message id', async () => {
    const root = repo()
    const noId = { type: 'assistant', message: { model: 'model-x', usage: usage(1, 1, 1, 1) } }
    const { appended } = await runMain(root, subagent(transcript(root, 't.jsonl', [noId, noId, noId])))
    expect(JSON.parse(appended[0].text)).toMatchObject({ inTokens: 3, outTokens: 3, cacheRead: 3, cacheWrite: 3 })
  })

  it('takes the model of the last real model name and leaves out a synthetic one', async () => {
    const root = repo()
    const path = transcript(root, 't.jsonl', [
      assistant({ message: { id: '1', model: 'model-a', usage: usage() } }),
      assistant({ message: { id: '2', model: '<synthetic>', usage: usage(0, 0, 0, 0) } }),
    ])
    const { appended } = await runMain(root, subagent(path))
    expect(JSON.parse(appended[0].text).model).toBe('model-a')
  })

  it('rounds the minutes to one decimal, and gives 0 when there are no two times', async () => {
    const root = repo()
    const at = (time) => ({ type: 'user', timestamp: time, message: { role: 'user', content: 'x' } })
    const of = async (items) => JSON.parse((await runMain(root, subagent(transcript(root, 't.jsonl', items)))).appended[0].text).minutes
    expect(await of([at('2026-12-08T10:00:00Z'), at('2026-12-08T10:00:20Z')])).toBe(0.3) // 0.333
    expect(await of([at('2026-12-08T10:00:00Z'), at('2026-12-08T10:00:21Z')])).toBe(0.4) // 0.35
    expect(await of([at('2026-12-08T10:00:00Z')])).toBe(0)
    expect(await of([at('not a time'), assistant()])).toBe(0)
    expect(await of([at('2026-12-08T10:10:00Z'), at('2026-12-08T10:00:00Z')])).toBe(0) // never negative
  })

  it('reads a line of its own limit and a transcript of its own limit, and says when it cut one', async () => {
    const { SYSTEM } = await load()
    expect(SYSTEM.limits).toMatchObject({ input: 1024 * 1024, inputMs: 5000, transcript: 512 * 1024 * 1024 })
    const root = repo()
    const long = JSON.stringify(assistant({ message: { id: 'long', model: 'm', usage: usage(1000, 0, 0, 0), pad: 'x'.repeat(500) } }))
    const path = transcript(root, 't.jsonl', [long, assistant({ message: { id: 'short', model: 'm', usage: usage(1, 0, 0, 0) } })])
    // a line over the line limit is skipped, the one after it is read
    let ran = await runMain(root, subagent(path), { limits: { ...SYSTEM.limits, line: 300 } })
    expect(JSON.parse(ran.appended[0].text).inTokens).toBe(1)
    // a transcript over the size limit: only its first part is read, and one line on stderr says so
    const first = JSON.stringify(assistant({ message: { id: 'first', model: 'm', usage: usage(5, 0, 0, 0) } }))
    const cut = transcript(root, 'cut.jsonl', [first, assistant({ message: { id: 'second', model: 'm', usage: usage(7, 0, 0, 0) } })])
    ran = await runMain(root, subagent(cut), { limits: { ...SYSTEM.limits, transcript: first.length + 1 } })
    expect(JSON.parse(ran.appended[0].text).inTokens).toBe(5)
    expect(ran.errors.join('')).toMatch(/^agent-runs: the transcript is over .*; only the first part was read\n$/)
    expect(ran.code).toBe(0)
  })
})

describe('106.12 DW-2: branch, story and stage', () => {
  /** The `story` and `branch` the hook finds for a transcript whose last line carries `branch` and `cwd`. */
  async function found(branch, cwd) {
    const root = repo()
    const extra = {}
    if (branch !== undefined) extra.gitBranch = branch
    if (cwd !== undefined) extra.cwd = cwd
    const path = transcript(root, 't.jsonl', [assistant(extra)])
    const line = JSON.parse((await runMain(root, subagent(path))).appended[0].text)
    return { story: line.story, branch: line.branch, keys: Object.keys(line) }
  }

  it('takes the last gitBranch and the story from a story branch', async () => {
    expect(await found('story/106.12-token-log', '/x')).toMatchObject({ story: '106.12', branch: 'story/106.12-token-log' })
    // the last one wins
    const root = repo()
    const path = transcript(root, 't.jsonl', [assistant({ gitBranch: 'story/1.1-a' }), assistant({ gitBranch: 'story/2.2-b' })])
    expect(JSON.parse((await runMain(root, subagent(path))).appended[0].text)).toMatchObject({ story: '2.2', branch: 'story/2.2-b' })
  })

  it('reads story or STORY in any case, then `-`, `/` or nothing, and the first digits.digits after it', async () => {
    expect((await found('STORY-7.3-x', '/x')).story).toBe('7.3')
    expect((await found('Story/7.4', '/x')).story).toBe('7.4')
    expect((await found('fix/story8.5-y', '/x')).story).toBe('8.5')
    expect((await found('story/9.6.1-z', '/x')).story).toBe('9.6')
    expect((await found('feature/story-bank-2.3', '/x')).story).toBeUndefined() // `story` is not followed by a number
    expect((await found('history/1.2', '/x')).story).toBeUndefined() // `story` inside a word
  })

  it('takes the story from the last cwd when the branch has none, also from a worktree path', async () => {
    expect((await found('main', '/work/wt/story-106.12-x/')).story).toBe('106.12')
    expect((await found(undefined, '/work/wt/106.12-x/')).story).toBe('106.12')
    expect((await found('feature/epic-106-kit-1.8.0', '/srv/dev/repo-wt/106.13')).story).toBe('106.13')
    expect((await found('story/5.5-a', '/work/wt/106.12-x/')).story).toBe('5.5') // the branch first
    expect((await found('main', '/work/wt/106-kit-1.8.0')).story).toBeUndefined()
    expect((await found('main', '/work/node-1.2.3/lib')).story).toBeUndefined()
  })

  it('leaves the keys out when neither is found', async () => {
    const root = repo()
    const path = transcript(root, 't.jsonl', [assistant()])
    const line = JSON.parse((await runMain(root, subagent(path))).appended[0].text)
    expect(Object.keys(line)).toEqual(['time', 'agentId', 'agentType', 'stage', 'model', 'models', 'inTokens', 'outTokens', 'cacheRead', 'cacheWrite', 'minutes'])
    const branchOnly = await found('main', '/work/repo')
    expect(branchOnly.keys).toContain('branch')
    expect(branchOnly.keys).not.toContain('story')
  })

  const stageOf = async (agentType, text) => {
    const root = repo()
    const items = text === undefined ? [assistant()] : [brief(text), assistant()]
    const line = JSON.parse((await runMain(root, subagent(transcript(root, 't.jsonl', items), { agent_type: agentType }))).appended[0].text)
    return line.stage
  }

  it('takes the stage from the agent type', async () => {
    expect(await stageOf('sl-builder')).toBe('build')
    expect(await stageOf('sl-reviewer')).toBe('final-review')
    expect(await stageOf('sl-walker')).toBe('walk')
    expect(await stageOf('sl-merger')).toBe('merge')
  })

  it('takes the stage from a `Stage:` line of the first user message when the type has none, and only a known stage', async () => {
    expect(await stageOf('general-purpose', 'Review the diff.\nStage: security-review\nBe brief.')).toBe('security-review')
    expect(await stageOf('general-purpose', '  stage:   Final-Review  \r\nx')).toBe('final-review')
    expect(await stageOf('general-purpose', 'Stage: bogus')).toBeNull()
    expect(await stageOf('general-purpose', 'We are at Stage: walk today')).toBeNull() // not a line of its own
    expect(await stageOf('general-purpose', 'Stage: bogus\nStage: walk')).toBe('walk')
    expect(await stageOf('general-purpose')).toBeNull()
    expect(await stageOf('')).toBeNull()
  })

  it('reads the brief when the message content is a list of parts, and only the first user message', async () => {
    const root = repo()
    const parts = { type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Go.' }, { type: 'text', text: 'Stage: tests' }] } }
    const later = { type: 'user', message: { role: 'user', content: 'Stage: walk' } }
    const path = transcript(root, 't.jsonl', [parts, later, assistant()])
    expect(JSON.parse((await runMain(root, subagent(path))).appended[0].text).stage).toBe('tests')
    const second = transcript(root, 'u.jsonl', [{ type: 'user', message: { role: 'user', content: 'Go.' } }, later, assistant()])
    expect(JSON.parse((await runMain(root, subagent(second))).appended[0].text).stage).toBeNull()
  })

  it('lets a `Stage: security-review` line refine a reviewer, and no other line change a typed agent', async () => {
    expect(await stageOf('sl-reviewer', 'Stage: security-review')).toBe('security-review')
    expect(await stageOf('sl-reviewer', 'Stage: walk')).toBe('final-review')
    expect(await stageOf('sl-builder', 'Stage: security-review')).toBe('build')
  })

  it('119.18 DW-6: an sl-reviewer whose brief\'s Stage: line is fix-review gets stage fix-review (119.20\'s review); another type keeps its own', async () => {
    expect(await stageOf('sl-reviewer', 'Review the fixes.\nStage: fix-review\n')).toBe('fix-review')
    expect(await stageOf('sl-reviewer', 'Stage: fix-review\nStage: walk')).toBe('fix-review')
    expect(await stageOf('sl-builder', 'Stage: fix-review')).toBe('build')
    expect(await stageOf('general-purpose', 'Stage: fix-review')).toBe('fix-review')
  })

  it('R46: `design-attack` is a known stage: from a brief line, and as a refinement of a reviewer', async () => {
    expect(await stageOf('general-purpose', 'Attack the design.\nStage: design-attack\n')).toBe('design-attack')
    expect(await stageOf('sl-reviewer', 'Stage: design-attack')).toBe('design-attack')
    expect(await stageOf('sl-builder', 'Stage: design-attack')).toBe('build')
  })

  it('108.3 DW-2: `plan`, `batch-check`, `final` and `release` are known stages; `banana` is still null', async () => {
    expect(await stageOf('general-purpose', 'Plan the epic.\nStage: plan\n')).toBe('plan')
    expect(await stageOf('general-purpose', 'Stage: batch-check')).toBe('batch-check')
    expect(await stageOf('general-purpose', 'Stage: final')).toBe('final')
    expect(await stageOf('general-purpose', '  Stage: Release  ')).toBe('release')
    expect(await stageOf('general-purpose', 'Stage: banana')).toBeNull()
    expect(await stageOf('sl-builder', 'Stage: release')).toBe('build') // a typed agent keeps its own stage
    expect(await stageOf('sl-reviewer', 'Stage: final')).toBe('final-review')
  })
})

describe('108.3 DW-1: start and end, the first and the last timestamp', () => {
  it('a SubagentStop on the fixture writes start and end of its first and last timestamp, and the sums as before', () => {
    const root = repo()
    expect(hook(root, subagent(THREE))).toMatchObject({ code: 0, out: '' })
    const [line] = lines(logIn(root))
    expect(line).toMatchObject({ start: '2026-12-08T10:00:00.000Z', end: '2026-12-08T10:06:30.000Z', minutes: 6.5 })
    expect(line).toMatchObject({ inTokens: 33, outTokens: 330, cacheRead: 3300, cacheWrite: 33000 })
  })

  it('takes the first and the last line that has a time, in file order, and skips a time that is not one', async () => {
    const root = repo()
    const at = (timestamp) => ({ ...assistant(), timestamp })
    const path = transcript(root, 't.jsonl', [assistant(), at('nonsense'), at('2026-12-08T09:00:00Z'), at('2026-12-08T09:30:00.500Z'), assistant()])
    const line = JSON.parse((await runMain(root, subagent(path))).appended[0].text)
    expect(line).toMatchObject({ start: '2026-12-08T09:00:00.000Z', end: '2026-12-08T09:30:00.500Z', minutes: 30 })
  })

  it('one timestamp: start and end are equal', async () => {
    const root = repo()
    const path = transcript(root, 't.jsonl', [{ ...assistant(), timestamp: '2026-12-08T09:00:00Z' }])
    const line = JSON.parse((await runMain(root, subagent(path))).appended[0].text)
    expect(line).toMatchObject({ start: '2026-12-08T09:00:00.000Z', end: '2026-12-08T09:00:00.000Z', minutes: 0 })
  })

  it('a transcript with no timestamp leaves both out, for a SubagentStop and a SessionEnd', async () => {
    const root = repo()
    const path = transcript(root, 't.jsonl', [assistant(), assistant({ message: { id: 'n', model: 'model-x', usage: usage() } })])
    for (const input of [subagent(path), sessionEnd(path)]) {
      const line = JSON.parse((await runMain(root, input)).appended[0].text)
      expect(line).not.toHaveProperty('start')
      expect(line).not.toHaveProperty('end')
      expect(line).toMatchObject({ inTokens: 2, outTokens: 4, minutes: 0 })
    }
  })

  it('a SessionEnd line carries start and end too', () => {
    const root = repo()
    hook(root, sessionEnd(MAIN_SESSION))
    const [line] = lines(logIn(root))
    expect(line.agentType).toBe('main')
    expect(typeof line.start).toBe('string')
    expect(Date.parse(line.end)).toBeGreaterThanOrEqual(Date.parse(line.start))
  })
})

describe('106.12 DW-3: where the line goes, and how it is written', () => {
  const EPIC = 'docs/epics/106-kit-1.8.0/_evidence/agent-runs.jsonl'

  it('goes to the epic evidence log when the story is known, creating _evidence 0755 and the file 0600', () => {
    const root = repo({ epics: ['106-kit-1.8.0'] })
    expect(hook(root, subagent(THREE))).toMatchObject({ code: 0, out: '', err: '' })
    expect(lines(join(root, EPIC))).toHaveLength(1)
    expect(existsSync(logIn(root))).toBe(false)
    expect(mode(join(root, 'docs/epics/106-kit-1.8.0/_evidence'))).toBe(0o755)
    expect(mode(join(root, EPIC))).toBe(0o600)
  })

  it('appends a second line, and keeps the mode of a log and of an _evidence folder that are there', () => {
    const root = repo({ epics: ['106-kit-1.8.0'] })
    const evidence = join(root, 'docs/epics/106-kit-1.8.0/_evidence')
    mkdirSync(evidence)
    chmodSync(evidence, 0o700)
    writeFileSync(join(evidence, 'agent-runs.jsonl'), '{"old":1}\n', { mode: 0o640 })
    chmodSync(join(evidence, 'agent-runs.jsonl'), 0o640)
    hook(root, subagent(THREE))
    hook(root, subagent(REPEATED))
    const all = lines(join(evidence, 'agent-runs.jsonl'))
    expect(all.map((line) => line.old ?? line.inTokens)).toEqual([1, 33, 12])
    expect(mode(evidence)).toBe(0o700)
    expect(mode(join(evidence, 'agent-runs.jsonl'))).toBe(0o640)
  })

  it('uses the epic named by the branch alone: feature/epic-<n>-… and epic-<n>/…', async () => {
    for (const branch of ['feature/epic-106-kit-1.8.0', 'epic-106/work']) {
      const root = repo({ epics: ['106-kit-1.8.0'] })
      const path = transcript(root, 't.jsonl', [assistant({ gitBranch: branch, cwd: '/work/repo' })])
      expect(hook(root, subagent(path)).code).toBe(0)
      expect(lines(join(root, EPIC))).toHaveLength(1)
    }
    // the fixture with an epic branch and no story
    const root = repo({ epics: ['106-kit-1.8.0'] })
    hook(root, subagent(NO_ASSISTANT))
    expect(lines(join(root, EPIC))).toHaveLength(1)
  })

  it('goes to .saen/agent-runs.jsonl when two folders hold the epic number', () => {
    const root = repo({ epics: ['106-kit-1.8.0', '106-other'] })
    hook(root, subagent(THREE))
    expect(lines(logIn(root))).toHaveLength(1)
    expect(existsSync(join(root, 'docs/epics/106-kit-1.8.0/_evidence'))).toBe(false)
    expect(mode(logIn(root))).toBe(0o600)
  })

  it('goes to .saen/agent-runs.jsonl when there is no epic folder, no docs/epics, or the number only starts another one', () => {
    for (const epics of [[], ['105-old'], ['1060-big', '10-small']]) {
      const root = repo({ epics })
      hook(root, subagent(THREE))
      expect(lines(logIn(root))).toHaveLength(1)
    }
    const root = repo({ epics: ['106-kit-1.8.0'] })
    hook(root, subagent(MAIN_SESSION)) // a branch with an epic, but no story: the epic is still found
    expect(lines(join(root, EPIC))).toHaveLength(1)
    const bare = repo()
    hook(bare, subagent(NO_ASSISTANT)) // the epic is known, the folder is not
    expect(lines(logIn(bare))).toHaveLength(1)
  })

  it('does not use a link: not as the epic folder, as docs/epics, as _evidence or as the log file', () => {
    // the only 106-* is a link
    let root = repo()
    const target = scratch('agent-runs-target-')
    mkdirSync(join(root, 'docs', 'epics'), { recursive: true })
    symlinkSync(target, join(root, 'docs/epics/106-kit-1.8.0'))
    hook(root, subagent(THREE))
    expect(lines(logIn(root))).toHaveLength(1)
    expect(existsSync(join(target, '_evidence'))).toBe(false)
    // _evidence is a link
    root = repo({ epics: ['106-kit-1.8.0'] })
    symlinkSync(target, join(root, 'docs/epics/106-kit-1.8.0/_evidence'))
    hook(root, subagent(THREE))
    expect(lines(logIn(root))).toHaveLength(1)
    expect(existsSync(join(target, 'agent-runs.jsonl'))).toBe(false)
    // docs/epics is a link
    root = repo()
    mkdirSync(join(target, 'epics', '106-kit-1.8.0'), { recursive: true })
    symlinkSync(target, join(root, 'docs'))
    hook(root, subagent(THREE))
    expect(lines(logIn(root))).toHaveLength(1)
    expect(existsSync(join(target, 'epics', '106-kit-1.8.0', '_evidence'))).toBe(false)
    // the log file is a link: nothing is written through it
    root = repo({ epics: ['106-kit-1.8.0'] })
    mkdirSync(join(root, 'docs/epics/106-kit-1.8.0/_evidence'))
    writeFileSync(join(target, 'elsewhere.jsonl'), '')
    symlinkSync(join(target, 'elsewhere.jsonl'), join(root, EPIC))
    const ran = hook(root, subagent(THREE))
    expect(ran).toMatchObject({ code: 0, out: '' })
    expect(readFileSync(join(target, 'elsewhere.jsonl'), 'utf8')).toBe('')
    expect(ran.err).toMatch(/^agent-runs: .*; nothing was logged\n$/)
  })

  it('writes one line with one appendFile call, and the hook\'s own ISO time', async () => {
    const root = repo({ epics: ['106-kit-1.8.0'] })
    const { appended, errors, code } = await runMain(root, subagent(THREE))
    expect(code).toBe(0)
    expect(errors).toEqual([])
    expect(appended).toHaveLength(1)
    expect(appended[0].path).toBe(join(root, EPIC))
    expect(appended[0].text.endsWith('\n')).toBe(true)
    expect(appended[0].text.slice(0, -1)).not.toContain('\n')
    expect(JSON.parse(appended[0].text).time).toBe(NOW)
  })
})

describe('106.12 DW-4: exit 0 in every case, nothing on stdout', () => {
  const quiet = (ran) => {
    expect(ran.code).toBe(0)
    expect(ran.out).toBe('')
  }
  const nothingWritten = (root) => {
    expect(existsSync(logIn(root))).toBe(false)
    expect(existsSync(join(root, 'docs'))).toBe(false)
  }

  it('does nothing and exits 0 with no stdin, bad JSON, JSON that is no object, or an input over 1 MiB', () => {
    const root = repo({ epics: [] })
    for (const raw of ['', '   ', '{"hook_event_name":', 'null', '[1]', '"SubagentStop"', '42']) {
      const ran = hook(root, null, { raw })
      quiet(ran)
      expect(ran.err).toMatch(/^agent-runs: the hook input cannot be read; nothing was logged\n$/)
    }
    const big = hook(root, null, { raw: JSON.stringify({ ...subagent(THREE), pad: 'x'.repeat(1024 * 1024 + 10) }) })
    quiet(big)
    expect(big.err).toMatch(/nothing was logged/)
    // stdin closed (/dev/null)
    const none = spawnSync(process.execPath, [join(root, '.saen', 'agent-runs.mjs')], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
    expect(none.status).toBe(0)
    expect(none.stdout).toBe('')
    nothingWritten(root)
  })

  it('exits 0 and logs nothing for a transcript that is missing, has no path, is a folder or cannot be read', () => {
    const root = repo()
    const folder = join(root, 'a-folder')
    mkdirSync(folder)
    const locked = join(root, 'locked.jsonl')
    writeFileSync(locked, JSON.stringify(assistant()))
    chmodSync(locked, 0o000)
    const link = join(root, 'link.jsonl')
    symlinkSync(THREE, link)
    for (const path of [join(root, 'absent.jsonl'), folder, undefined, null, 7, '', link, ...(process.getuid?.() === 0 ? [] : [locked])]) {
      const input = subagent(path)
      if (path === undefined) delete input.agent_transcript_path
      const ran = hook(root, input)
      quiet(ran)
      expect(ran.err).toMatch(/^agent-runs: .*; nothing was logged\n$/)
    }
    expect(existsSync(logIn(root))).toBe(false)
    // SessionEnd with no transcript_path is the same
    const ended = hook(root, { hook_event_name: 'SessionEnd', session_id: 's' })
    quiet(ended)
    expect(existsSync(logIn(root))).toBe(false)
  })

  it('writes a line of zeros with model null for a transcript with no assistant line', () => {
    const root = repo()
    quiet(hook(root, subagent(NO_ASSISTANT, { agent_type: 'sl-walker' })))
    expect(lines(logIn(root))[0]).toMatchObject({ model: null, inTokens: 0, outTokens: 0, cacheRead: 0, cacheWrite: 0, minutes: 0.1, stage: 'walk' })
    const empty = repo()
    writeFileSync(join(empty, 'e.jsonl'), '')
    quiet(hook(empty, subagent(join(empty, 'e.jsonl'))))
    expect(lines(logIn(empty))[0]).toMatchObject({ model: null, inTokens: 0, minutes: 0, stage: null })
  })

  it('counts a field that is missing or of the wrong type as 0', async () => {
    const root = repo()
    const wrong = [
      assistant({ message: { id: '1', model: 7, usage: { input_tokens: '5', output_tokens: -3, cache_read_input_tokens: null, cache_creation_input_tokens: 1.5 } } }),
      assistant({ message: { id: '2', model: '', usage: 'lots' } }),
      assistant({ message: { id: '3', usage: { input_tokens: 4 } } }),
      assistant({ message: 'a text' }),
      assistant({ message: null }),
      { type: 'assistant' },
      assistant({ message: { id: '4', usage: [1, 2, 3] } }),
      assistant({ message: { id: '5', usage: { input_tokens: Number.MAX_VALUE, output_tokens: 1e400 } } }),
    ]
    const { appended } = await runMain(root, subagent(transcript(root, 't.jsonl', wrong)))
    expect(JSON.parse(appended[0].text)).toMatchObject({ model: null, inTokens: 4, outTokens: 0, cacheRead: 0, cacheWrite: 0 })
  })

  it('takes a missing or wrong-typed id and type of the hook input as "unknown"', async () => {
    const root = repo()
    const path = transcript(root, 't.jsonl', [assistant()])
    const { appended } = await runMain(root, { hook_event_name: 'SubagentStop', agent_id: 5, agent_type: ['x'], agent_transcript_path: path })
    expect(JSON.parse(appended[0].text)).toMatchObject({ agentId: 'unknown', agentType: 'unknown', stage: null })
    // a type that is the empty string (Claude Code's internal agents) is kept
    const internal = await runMain(root, subagent(path, { agent_type: '' }))
    expect(JSON.parse(internal.appended[0].text).agentType).toBe('')
  })

  it('says why on stderr when the write fails, and exits 0', async () => {
    const root = repo()
    const failing = await runMain(root, subagent(THREE), {
      appendFile: () => {
        throw Object.assign(new Error('EACCES: permission denied, open /x'), { code: 'EACCES' })
      },
    })
    expect(failing.code).toBe(0)
    expect(failing.errors).toHaveLength(1)
    expect(failing.errors[0]).toMatch(/^agent-runs: .+; nothing was logged\n$/)
    // really: the log path is a folder
    mkdirSync(logIn(root))
    const ran = hook(root, subagent(THREE))
    quiet(ran)
    expect(ran.err).toMatch(/^agent-runs: .+; nothing was logged\n$/)
    expect(ran.err.trim().split('\n')).toHaveLength(1)
  })

  it('catches an error thrown anywhere and exits 0', async () => {
    const root = repo()
    const boom = () => {
      throw new Error('boom\u0007 \u001b[31m')
    }
    for (const over of [{ readInput: boom }, { readInput: async () => Promise.reject(new Error('x')) }, { now: boom }, { now: () => Number.NaN }, { err: boom, readInput: boom }]) {
      const ran = await runMain(root, subagent(THREE), over)
      expect(ran.code).toBe(0)
      expect(ran.appended).toEqual([])
      for (const text of ran.errors) expect(text).toMatch(/^agent-runs: [^\u0000-\u001f\u007f]+; nothing was logged\n$/)
    }
    // a system that is not an object at all
    const { main } = await load()
    expect(await main([], null)).toBe(0)
    expect(await main([], {})).toBe(0)
  })

  it('does nothing, on either stream, for an event other than the two', () => {
    const root = repo()
    for (const name of ['Stop', 'UserPromptSubmit', 'SessionStart', 'PreToolUse', 'subagentstop', '', 5, null, undefined]) {
      const input = subagent(THREE, { hook_event_name: name })
      if (name === undefined) delete input.hook_event_name
      expect(hook(root, input)).toEqual({ code: 0, out: '', err: '' })
    }
    nothingWritten(root)
  })

  it('exits 0 when the repo has no .saen folder to write to', async () => {
    const root = scratch('agent-runs-bare-')
    const ran = await runMain(root, subagent(THREE))
    expect(ran.code).toBe(0)
    expect(ran.appended).toHaveLength(1) // the appendFile of this system is a stand-in; the real one is next
    const real = await runMain(root, subagent(THREE), { appendFile: (await load()).SYSTEM.appendFile })
    expect(real.code).toBe(0)
    expect(real.errors.join('')).toMatch(/nothing was logged/)
  })
})

describe('106.12 DW-5: the header states the entries and the transcript caveat', () => {
  const headerOf = () => readFileSync(SOURCE, 'utf8').split('*/')[0]
  /** The header with each line's ` * ` margin taken out, so a sentence is found wherever it wraps. */
  const flat = () => headerOf().replace(/\n \* ?/g, ' ')

  it('names both hook entries with the RUNS text, built as session-guard builds its GUARD text', () => {
    const header = headerOf()
    expect(header).toContain('"SubagentStop": [{ "hooks": [{ "type": "command", "command": RUNS, "timeout": 30 }] }]')
    expect(header).toMatch(/"SessionEnd":\s+\[\{ "hooks": \[\{ "type": "command", "command": RUNS, "timeout": 30 \}\] \}\]/)
    expect(header).toContain('where RUNS is the text')
    const guard = readFileSync(join(KIT, 'guard', '.saen', 'session-guard.mjs'), 'utf8')
    const shape = (text, name) => text.match(new RegExp(`"(d=\\\\"\\$\\{CLAUDE_PROJECT_DIR:-\\$PWD\\}\\\\"; test -f \\\\"\\$d/\\.saen/${name}\\.mjs\\\\" \\|\\| exit 0; exec node \\\\"\\$d/\\.saen/${name}\\.mjs\\\\")"`))
    expect(shape(guard, 'session-guard')).not.toBeNull()
    expect(shape(header, 'agent-runs')).not.toBeNull()
  })

  it('says the transcript format is Claude Code\'s own, read on this machine, not a documented contract', () => {
    const header = flat()
    expect(header).toMatch(/The transcript format is Claude Code's own, read on this machine.{0,60}, not a documented contract/)
  })

  it('has a RUNS text that runs the hook where the repo has it, and does nothing where it has not', () => {
    const header = headerOf()
    const text = header.match(/"(d=\\"\$\{CLAUDE_PROJECT_DIR:-\$PWD\}\\"; test -f[^\n]*exec node \\"\$d\/\.saen\/agent-runs\.mjs\\")"/)[1]
    const command = JSON.parse(`"${text}"`)
    const root = repo({ epics: ['106-kit-1.8.0'] })
    const input = JSON.stringify(subagent(THREE))
    const env = { ...process.env, CLAUDE_PROJECT_DIR: root }
    const ran = spawnSync('sh', ['-c', command], { input, env, encoding: 'utf8', cwd: scratch('agent-runs-elsewhere-') })
    expect(ran).toMatchObject({ status: 0, stdout: '', stderr: '' })
    expect(lines(join(root, 'docs/epics/106-kit-1.8.0/_evidence/agent-runs.jsonl'))).toHaveLength(1)
    // a project with no hook: exit 0, nothing
    const other = scratch('agent-runs-other-')
    const none = spawnSync('sh', ['-c', command], { input, env: { ...env, CLAUDE_PROJECT_DIR: other }, encoding: 'utf8', cwd: other })
    expect(none).toMatchObject({ status: 0, stdout: '', stderr: '' })
    // the variable empty: the hook's own folder
    const same = spawnSync('sh', ['-c', command], { input, env: { ...env, CLAUDE_PROJECT_DIR: '', PWD: root }, encoding: 'utf8', cwd: root })
    expect(same.status).toBe(0)
    expect(lines(join(root, 'docs/epics/106-kit-1.8.0/_evidence/agent-runs.jsonl'))).toHaveLength(2)
  })
})

describe('106.12 DW-6: SessionEnd, the main session', () => {
  it('writes agentType main, stage null, agentId = session_id and the sums of the session transcript', () => {
    const root = repo({ epics: ['106-kit-1.8.0'] })
    const ran = hook(root, sessionEnd(MAIN_SESSION))
    expect(ran).toEqual({ code: 0, out: '', err: '' })
    const [line] = lines(join(root, 'docs/epics/106-kit-1.8.0/_evidence/agent-runs.jsonl'))
    expect(line).toMatchObject({
      agentId: 'sess-9',
      agentType: 'main',
      stage: null,
      branch: 'feature/epic-106-kit-1.8.0',
      model: 'model-m', // the synthetic line at the end does not name the model
      inTokens: 3,
      outTokens: 30,
      cacheRead: 300,
      cacheWrite: 3000,
      minutes: 90,
    })
    expect(Object.keys(line)).toEqual(['time', 'agentId', 'agentType', 'stage', 'branch', 'model', 'models', 'inTokens', 'outTokens', 'cacheRead', 'cacheWrite', 'minutes', 'start', 'end']) // 108.3; 119.18: models
  })

  it('places a session line as DW-3 does, and reads transcript_path, not agent_transcript_path', () => {
    const root = repo()
    hook(root, sessionEnd(MAIN_SESSION, { agent_transcript_path: THREE, agent_type: 'sl-builder' }))
    expect(lines(logIn(root))).toHaveLength(1)
    expect(lines(logIn(root))[0]).toMatchObject({ agentType: 'main', inTokens: 3 })
    // and a SubagentStop reads agent_transcript_path, not transcript_path
    const sub = repo()
    hook(sub, subagent(THREE, { transcript_path: MAIN_SESSION }))
    expect(lines(logIn(sub))[0]).toMatchObject({ agentType: 'general-purpose', inTokens: 33 })
  })

  it('keeps DW-1 for a SubagentStop, and takes any reason of the SessionEnd', () => {
    const root = repo()
    for (const reason of ['clear', 'resume', 'logout', 'prompt_input_exit', 'other', undefined, 3]) hook(root, sessionEnd(MAIN_SESSION, { reason }))
    expect(lines(logIn(root))).toHaveLength(7)
    expect(hook(root, subagent(REPEATED))).toEqual({ code: 0, out: '', err: '' })
    expect(lines(logIn(root)).at(-1)).toMatchObject({ inTokens: 12 })
  })

  it('writes nothing for another event name, with fixture inputs of both events', () => {
    const root = repo()
    expect(hook(root, sessionEnd(MAIN_SESSION, { hook_event_name: 'SessionStart' }))).toEqual({ code: 0, out: '', err: '' })
    expect(hook(root, subagent(THREE, { hook_event_name: 'Stop' }))).toEqual({ code: 0, out: '', err: '' })
    expect(existsSync(logIn(root))).toBe(false)
  })
})

describe('106.12 DW-7: size, and importing runs nothing', () => {
  it('stays within 500 lines and 40,960 bytes', () => {
    const text = readFileSync(SOURCE, 'utf8')
    expect(text.split('\n').length).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
  })

  it('exports main and a frozen SYSTEM, and importing runs nothing', async () => {
    const mod = await load()
    expect(typeof mod.main).toBe('function')
    expect(Object.isFrozen(mod.SYSTEM)).toBe(true)
    expect(Object.isFrozen(mod.SYSTEM.limits)).toBe(true)
    const root = repo()
    const imported = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(pathToFileURL(join(root, '.saen', 'agent-runs.mjs')).href)})`], {
      cwd: root,
      input: JSON.stringify(subagent(THREE)),
      encoding: 'utf8',
      timeout: 20000,
    })
    expect(imported).toMatchObject({ status: 0, stdout: '', stderr: '' })
    expect(existsSync(logIn(root))).toBe(false)
  })

  it('is started as a file by node, also through a link', () => {
    const root = repo()
    symlinkSync(join(root, '.saen', 'agent-runs.mjs'), join(root, 'via-link.mjs'))
    const ran = spawnSync(process.execPath, [join(root, 'via-link.mjs')], { cwd: root, input: JSON.stringify(subagent(THREE)), encoding: 'utf8' })
    expect(ran.status).toBe(0)
    expect(lstatSync(logIn(root)).isFile()).toBe(true)
  })
})

describe('110.5: the session end with the mark of usage-lines.mjs; without it, as 1.8.3', () => {
  /** A repo with usage-lines.mjs beside the hook, as the core layer puts it, and a git folder for the mark. */
  function withLines() {
    const root = repo()
    copyFileSync(join(KIT, 'core', '.saen', 'usage-lines.mjs'), join(root, '.saen', 'usage-lines.mjs'))
    mkdirSync(join(root, '.git'))
    return root
  }
  const at = (minute) => `2026-12-08T10:0${minute}:00.000Z`
  const turn = (id, minute) => [
    { type: 'user', timestamp: at(minute), message: { role: 'user', content: 'go' } },
    { type: 'assistant', timestamp: at(minute), message: { id, model: 'model-x', usage: usage() } },
  ]

  it('a second session end of one session writes `after` and only the new turns; the mark is in the git folder', () => {
    const root = withLines()
    const path = transcript(root, 'main.jsonl', turn('m1', 1))
    expect(hook(root, sessionEnd(path))).toMatchObject({ code: 0, out: '', err: '' })
    writeFileSync(path, `${[...turn('m1', 1), ...turn('m2', 3)].map((item) => JSON.stringify(item)).join('\n')}\n`)
    expect(hook(root, sessionEnd(path))).toMatchObject({ code: 0, out: '', err: '' })
    const [one, two] = lines(logIn(root))
    expect(one.after).toBeUndefined()
    expect(two).toMatchObject({ after: one.end, inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4, start: at(3), end: at(3) })
    expect(JSON.parse(readFileSync(join(root, '.git', 'saen-agent-runs', 'sess-9.json'), 'utf8'))).toEqual({ v: 1, end: at(3), epic: null })
    expect(mode(join(root, '.git', 'saen-agent-runs'))).toBe(0o700)
    expect(mode(join(root, '.git', 'saen-agent-runs', 'sess-9.json'))).toBe(0o600)
  })

  it('DW-9: without usage-lines.mjs the hook writes two full lines, as 1.8.3 did; a subagent line is the same either way', () => {
    const bare = repo()
    const path = transcript(bare, 'main.jsonl', turn('m1', 1))
    hook(bare, sessionEnd(path))
    hook(bare, sessionEnd(path))
    expect(lines(logIn(bare)).map((line) => line.after)).toEqual([undefined, undefined])
    const strip = ({ time, ...line }) => line
    const lined = withLines()
    hook(bare, subagent(THREE))
    hook(lined, subagent(THREE))
    expect(strip(lines(logIn(lined))[0])).toEqual(strip(lines(logIn(bare))[2]))
  })

  it('DW-9: a mark folder it cannot write, or an error in usage-lines.mjs: still exit 0, nothing on stdout', () => {
    const root = withLines()
    writeFileSync(join(root, '.git', 'saen-agent-runs'), 'a file, not a folder')
    const path = transcript(root, 'main.jsonl', turn('m1', 1))
    expect(hook(root, sessionEnd(path))).toMatchObject({ code: 0, out: '' })
    const broken = withLines()
    writeFileSync(join(broken, '.saen', 'usage-lines.mjs'), 'export function commonDir() { throw new Error("boom") }\n')
    expect(hook(broken, sessionEnd(transcript(broken, 'main.jsonl', turn('m1', 1))))).toMatchObject({ code: 0, out: '' })
  })
})

describe('story 119.18 DW-5: the line lists every model the agent ran on', () => {
  const said = (model, id) => ({ type: 'assistant', message: { id, model, usage: usage() }, timestamp: '2026-12-08T10:00:00.000Z' })
  const lineOf = async (models) => {
    const root = repo()
    const path = transcript(root, 't.jsonl', [brief('Review it.'), ...models.map((model, at) => said(model, `m${at}`))])
    return JSON.parse((await runMain(root, subagent(path, { agent_type: 'sl-reviewer' }))).appended[0].text)
  }

  it('B-5: a Fable message, then a Sonnet one, then a Fable one: models is the two, first seen first; model the last', async () => {
    const line = await lineOf(['claude-fable-1', 'claude-sonnet-4', 'claude-fable-1'])
    expect(line.models).toEqual(['claude-fable-1', 'claude-sonnet-4'])
    expect(line.model).toBe('claude-fable-1')
    expect(line).not.toHaveProperty('modelsMore')
  })

  it('a <synthetic> message is not a model; no assistant model at all: models is empty', async () => {
    const line = await lineOf(['claude-sonnet-4', '<synthetic>', 'claude-sonnet-4'])
    expect(line.models).toEqual(['claude-sonnet-4'])
    const none = await lineOf(['<synthetic>'])
    expect([none.model, none.models]).toEqual([null, []])
  })

  it('B-10: nine distinct models: models holds the first 8 and modelsMore is true; eight: no modelsMore', async () => {
    const nine = Array.from({ length: 9 }, (_, at) => `model-${at + 1}`)
    const line = await lineOf([...nine, 'model-2'])
    expect(line.models).toEqual(nine.slice(0, 8))
    expect(line.modelsMore).toBe(true)
    expect(line.model).toBe('model-2')
    const eight = await lineOf(nine.slice(0, 8))
    expect(eight.models).toHaveLength(8)
    expect(eight).not.toHaveProperty('modelsMore')
  })
})
