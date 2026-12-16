/**
 * process-kit-agent-start-guard.test.mjs: story 107.2, the agent-start guard (`kit/guard/.saen/agent-start-guard.mjs`,
 * a PreToolUse hook on `Agent|Task`) over 107.1's `approvals.mjs`.
 *
 * Each case makes a real git repo in a temporary folder with the kit's core files and the guard in `.saen/`, an epic
 * `docs/epics/12-demo/` and `.saen/process.json` committed on `main`, and a session log of JSONL lines. The guard gets
 * hook JSON on stdin; no agent is started.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as G from '../../kit/guard/.saen/agent-start-guard.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const SOURCE = join(GUARD_DIR, 'agent-start-guard.mjs')
const FOLDER = '12-demo'
const S1 = 'aaaaaaaa-0000-4000-8000-000000000001'
const S2 = 'aaaaaaaa-0000-4000-8000-000000000002'
const PAYLOAD = 'agent-start-guard: the hook input is not one this guard can check, so the start is refused.\n'
const SLOW = 'agent-start-guard: the approvals check took over 8 s, so the start is refused.\n'
const BUILDER = 'agent-start-guard: a builder start must name its story (STORY-<id>)\n'

// The names are cut into pieces, one to a line, so that this file does not hold the names it looks for.
const PRODUCTS = new RegExp(
  [
    ['qk',
      'fill'],
    ['saen-',
      'platform'],
    ['@saen',
      'labs'],
  ]
    .map((pieces) => pieces.join(''))
    .join('|'),
  'i',
)

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-agent-start-')))
  scratch.push(d)
  return d
}
const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
function git(dir, args, env = {}) {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1', ...env },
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

const story = (title, screens = 'No UI') => `# Story ${title}\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\n${screens}\n\n## Done When\n`
const record = (key, words, tail = '') => `- **${key}**: 2026-12-08, the owner: "${words}"${tail}`
// R7: a record's message holds the record's key, and the Plan record carries the brief's hash.
const ONE = 'approve the demo plan; ready to implement'
const BRIEF = '# Brief\n'
const BRIEF_HASH = A.briefHash(BRIEF)
const R1 = ['# Epic 12', '', '## Approvals', '', record('Plan approved', ONE, ` (brief ${BRIEF_HASH})`), '- **UI approved**: not needed: no screens', record('Ready to implement', ONE), ''].join('\n')
const OPEN = '# Epic 12\n\n## Approvals\n\n'

/** A repo whose `main` holds the kit, the settings and epic 12; `readme` is the work tree's README. */
function lab({ readme = OPEN, since = '2026-12-01', brief = true, batches = '## Batch 1\n\n## Batch 2\n', stories = { 'STORY-12.1-a.md': story('12.1: a') }, date = '2026-12-05T12:00:00Z', core = true, exempt } = {}) {
  const base = temp()
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  if (core) for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(CORE, name), join(root, '.saen', name))
  for (const name of ['agent-start-guard.mjs', 'approvals-guard.mjs', 'approvals-git.mjs', 'override-first.mjs']) copyFileSync(join(GUARD_DIR, name), join(root, '.saen', name))
  git(root, ['init', '-q', '-b', 'main'])
  // R17 (M3): `exempt` is the kit lock's approvalsExempt, committed with the kit
  if (exempt) put(root, { '.saen/process-kit.lock.json': JSON.stringify({ schemaVersion: 1, kitVersion: '1.8.1', layers: [], files: {}, approvalsExempt: exempt }) })
  put(root, { '.saen/process.json': JSON.stringify(since ? { approvals: { since } } : {}) })
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'kit'], { GIT_COMMITTER_DATE: '2026-11-01T12:00:00Z', GIT_AUTHOR_DATE: '2026-11-01T12:00:00Z' })
  const epic = { [`docs/epics/${FOLDER}/README.md`]: OPEN, [`docs/epics/${FOLDER}/BATCHES.md`]: batches, ...(brief ? { [`docs/epics/${FOLDER}/BRIEF.md`]: BRIEF } : {}) }
  for (const [name, text] of Object.entries(stories)) epic[`docs/epics/${FOLDER}/stories/${name}`] = text
  put(root, epic)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'epic'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
  writeFileSync(join(root, `docs/epics/${FOLDER}/README.md`), readme)
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  return { root, base, state, home: base, script: join(root, '.saen', 'agent-start-guard.mjs') }
}

const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m = 1) => ({ type: 'user', isSidechain: false, origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })
const said = (text, m = 1) => ({ type: 'assistant', isSidechain: false, timestamp: at(m), message: { content: [{ type: 'text', text }] } })
const toolResult = (text, m = 1) => ({ type: 'user', isSidechain: false, timestamp: at(m), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: text }] } })
function session(repo, lines, id = S1) {
  const folder = join(repo.home, '.claude', 'projects', 'p')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, `${id}.jsonl`)
  writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  return path
}
const approvedLog = (repo) => session(repo, [typed('Approve the demo plan; ready to implement.')])

const hook = (toolInput, { cwd, transcript, tool = 'Agent', event = 'PreToolUse' } = {}) =>
  JSON.stringify({ hook_event_name: event, session_id: S1, tool_name: tool, tool_input: toolInput, cwd, ...(transcript ? { transcript_path: transcript } : {}) })

/** Runs the repo's guard with `stdin` (null: left open) and only these variables. */
function guard(repo, stdin, env = {}) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const child = spawn(process.execPath, [repo.script], { cwd: repo.root, env: { PATH: process.env.PATH, HOME: repo.home, SAEN_STATE_DIR: repo.state, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = ''
    child.stdout.on('data', (c) => (out += c))
    child.stderr.on('data', (c) => (out += c))
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, out, ms: Date.now() - started }))
    if (stdin !== null) child.stdin.end(stdin)
  })
}
/** [label, exit code, output] of each start input. */
async function results(repo, inputs, options = {}, env) {
  const got = await Promise.all(Object.entries(inputs).map(async ([label, input]) => {
    const r = await guard(repo, hook(input, { cwd: repo.root, ...options }), env)
    return [label, r.status, r.out]
  }))
  return got
}
const want = (inputs, status, text) => Object.keys(inputs).map((label) => [label, status, text])
// Epic 112 (DW-4, R89): approvals, epic-PR and main refusals end with the owner-away words.
const AWAY = 'Only the owner can pass this. Tell the owner in your next message with this line, then go on with the stories that are not blocked. Do not set SAEN_GUARD_OVERRIDE for the owner.'
// Story 112.38: an owner-only refusal also asks for one push to the owner (alerts.ownerPush, on by default).
const PUSH = 'Send the owner one push notification now if this session has a tool for it, naming what waits, once for each wait, with no private text.'
// Final review L1: the owner-away words replace the override line the gate's last refusal line ends with.
const OVERRIDE_LINE = ' Override: SAEN_GUARD_OVERRIDE=<reason>, logged.'
const gateText = (repo, transcriptPath, story = '12.1') => {
  const lines = A.refusalLines(A.gate({ repo: repo.root, story, transcriptPath }), 'agent-start-guard')
  if (!lines.at(-1).endsWith(OVERRIDE_LINE)) throw new Error(`the gate's last line no longer ends with the override line: ${lines.at(-1)}`)
  return `${[...lines.slice(0, -1), lines.at(-1).slice(0, -OVERRIDE_LINE.length)].join('\n')}\n${PUSH}\n${AWAY}\n`
}

/** The starts the contract names, each for story 12.1. */
const starts = (repo) => ({
  builder: { subagent_type: 'sl-builder', description: 'Build STORY-12.1', prompt: 'Build the story. Done When in the file.' },
  'builder (prompt)': { subagent_type: 'sl-builder', description: 'build', prompt: 'You build STORY-12.1 of epic 12.' },
  branch: { subagent_type: 'general-purpose', description: 'build', prompt: 'Work on branch story/12.1-a and commit there.' },
  'off-pattern branch': { description: 'x', prompt: 'Check out feat/12.1-x, then run the tests.' },
  'worktree path': { description: 'x', prompt: `Your worktree: ${repo.base}/wt/12.1. Work only there.` },
  'relative worktree': { description: 'x', prompt: 'Work in ../wt/12.1 only.' },
  isolation: { description: 'x', prompt: 'Build STORY-12.1.', isolation: 'worktree' },
})
/** Starts that name no story to build. */
const OTHERS = {
  research: { subagent_type: 'general-purpose', description: 'Research', prompt: 'Read the hooks reference and summarise PreToolUse.' },
  drafter: { description: 'Draft story', prompt: 'Draft STORY-12.1 in docs/epics/12-demo/stories/STORY-12.1-a.md from the plan; do not build.' },
  explore: { subagent_type: 'Explore', description: 'Find', prompt: 'Find where kit/core/.saen/approvals.mjs reads version 1.8.1 and fix/12.1-typo.' },
}

describe('DW-5: the starts the contract names are refused for an epic not approved; other starts pass', () => {
  it('each named start: 107.1 lines with the agent-start-guard line; approved, all pass', async () => {
    const repo = lab()
    const log = approvedLog(repo)
    const text = gateText(repo, log)
    expect(text.split('\n').at(-2)).toBe(AWAY) // DW-4
    expect(text.split('\n').at(-3)).toMatch(/^agent-start-guard: epic 12-demo is not approved for building\. Show the owner /)
    expect(await results(repo, starts(repo), { transcript: log })).toEqual(want(starts(repo), 2, text))
    expect(await results(repo, starts(repo), { transcript: log, tool: 'Task' })).toEqual(want(starts(repo), 2, text))
    expect(await results(repo, OTHERS, { transcript: log })).toEqual(want(OTHERS, 0, ''))
    writeFileSync(join(repo.root, `docs/epics/${FOLDER}/README.md`), R1)
    expect(await results(repo, starts(repo), { transcript: log })).toEqual(want(starts(repo), 0, ''))
  }, 120_000)
  it('an sl-builder start that names no story is refused with the fixed line', async () => {
    const repo = lab({ readme: R1 })
    const none = { builder: { subagent_type: 'sl-builder', description: 'build it', prompt: 'Build the next story.' } }
    expect(await results(repo, none, { transcript: approvedLog(repo) })).toEqual(want(none, 2, BUILDER))
  }, 60_000)
  it('a payload that is not PreToolUse, not JSON, or a tool input that is not an object is refused; another tool passes', async () => {
    const repo = lab()
    const bad = ['{', '[]', hook({ prompt: 'x' }, { event: 'PostToolUse' }), JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: 'x' }), '\xff']
    for (const stdin of bad) expect([stdin, (await guard(repo, stdin)).out]).toEqual([stdin, PAYLOAD])
    const bash = await guard(repo, hook({ command: 'ls' }, { tool: 'Bash', cwd: repo.root }))
    expect([bash.status, bash.out]).toEqual([0, ''])
  }, 60_000)
  it('no stdin within 5 s is refused', async () => {
    const r = await guard(lab(), null)
    expect([r.status, r.out]).toEqual([2, PAYLOAD])
    expect(r.ms).toBeGreaterThanOrEqual(4900)
  }, 30_000)
  it('the gate off, approvals.mjs absent, an epic the kit lock lists in approvalsExempt, or the bug lane: every start passes', async () => {
    const all = (repo) => ({ ...starts(repo), none: { subagent_type: 'sl-builder', description: 'x', prompt: 'Build STORY-12.1.' } })
    for (const repo of [lab({ since: null }), lab({ core: false }), lab({ since: null, exempt: [FOLDER] })]) expect(await results(repo, all(repo))).toEqual(want(all(repo), 0, ''))
    const readme = ['## Approvals', record('Plan approved', ONE), ''].join('\n')
    const bug = lab({ readme, brief: false, batches: '## Batch 1\n', stories: { 'STORY-12.1-a.md': story('12.1: fix the login bug') } })
    expect(await results(bug, starts(bug), { transcript: approvedLog(bug) })).toEqual(want(starts(bug), 0, ''))
  }, 120_000)
})

describe('break-it: the records and the session log', () => {
  it("a forged record, or the owner's words only in an agent's text or a tool result: refused, words not found", async () => {
    const repo = lab({ readme: R1 })
    const one = { builder: starts(repo).builder }
    for (const log of [session(repo, [typed('something else entirely')]), session(repo, [typed('go on'), said(ONE, 2), toolResult(ONE, 3)], S2)]) {
      const text = gateText(repo, log)
      expect(text).toContain('words not found in an owner message of session')
      expect(await results(repo, one, { transcript: log })).toEqual(want(one, 2, text))
    }
  }, 60_000)
  it('a missing session log, or no transcript_path: refused, the session log cannot be read', async () => {
    const repo = lab({ readme: R1 })
    const one = { builder: starts(repo).builder }
    for (const transcript of [join(repo.home, '.claude', 'projects', 'p', `${S2}.jsonl`), undefined]) {
      const text = gateText(repo, transcript ?? null)
      expect(text).toContain('session log cannot be read')
      expect(await results(repo, one, { transcript })).toEqual(want(one, 2, text))
    }
  }, 60_000)
})

describe("DW-6: a subagent's transcript_path reads the main session's log", () => {
  it('<dir>/<session>/subagents/agent-x.jsonl is read as <dir>/<session>.jsonl', async () => {
    const repo = lab({ readme: R1 })
    const main = approvedLog(repo)
    const sub = join(dirname(main), S1, 'subagents', 'agent-x.jsonl')
    mkdirSync(dirname(sub), { recursive: true })
    writeFileSync(sub, `${JSON.stringify(typed('nothing from the owner here'))}\n`)
    const one = { builder: starts(repo).builder }
    expect(await results(repo, one, { transcript: sub })).toEqual(want(one, 0, ''))
    rmSync(main)
    expect(await results(repo, one, { transcript: sub })).toEqual(want(one, 2, gateText(repo, main)))
  }, 60_000)
})

describe('DW-7: SAEN_GUARD_OVERRIDE in the hook environment passes and is logged; a bad reason or an unwritable log is refused', () => {
  // Epic 112 (R89): an approvals refusal takes no free-text reason, only the owner's quote (owner-away tests pass one).
  it('a free-text reason is refused, whatever its length, and nothing is logged', async () => {
    const repo = lab()
    const log = approvedLog(repo)
    const one = { builder: starts(repo).builder }
    for (const reason of ['the owner said go', 'x'.repeat(201), '']) expect(await results(repo, one, { transcript: log }, { SAEN_GUARD_OVERRIDE: reason })).toEqual(want(one, 2, gateText(repo, log)))
    expect(existsSync(join(repo.state, 'guard-overrides.jsonl'))).toBe(false)
  }, 60_000)
})

describe('DW-9: the file, and the 8 s limit', () => {
  it('is at most 500 lines and 40,960 bytes and names no product', () => {
    const text = readFileSync(SOURCE, 'utf8')
    expect(text.split('\n').length).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40960)
    expect(text).not.toMatch(PRODUCTS)
    expect(readFileSync(join(GUARD_DIR, 'approvals-guard.mjs'), 'utf8')).not.toMatch(PRODUCTS)
  })
  it('a slow system: main gives up at 8 s with a refusal', async () => {
    let err = ''
    const started = Date.now()
    const code = await G.main([], {
      stdin: async () => Buffer.from(hook({ subagent_type: 'sl-builder', prompt: 'Build STORY-12.1.' }, { cwd: '/' })),
      err: (t) => (err += t),
      decide: () => new Promise(() => {}),
    })
    const ms = Date.now() - started
    expect([code, err]).toEqual([2, SLOW])
    expect(ms).toBeGreaterThanOrEqual(7900)
    expect(ms).toBeLessThan(9500)
  }, 20_000)
  it('a slow git: the real check is given up at 8 s with a refusal', async () => {
    const repo = lab({ readme: R1 })
    const bin = join(repo.base, 'bin')
    mkdirSync(bin)
    const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
    writeFileSync(join(bin, 'git'), `#!/bin/sh\nsleep 3\nexec '${real}' "$@"\n`, { mode: 0o755 })
    const r = await guard(repo, hook(starts(repo).builder, { cwd: repo.root, transcript: approvedLog(repo) }), { PATH: `${bin}:${process.env.PATH}` })
    expect([r.status, r.out]).toEqual([2, SLOW])
    expect(r.ms).toBeGreaterThanOrEqual(7900)
    expect(r.ms).toBeLessThan(10_000)
  }, 30_000)
})

// ── PR review A (R8): builder starts the guard did not see, and a missing kit file ──

describe('review A M9: builder starts named another way are refused for an epic not approved', () => {
  it('story <id> in any case with isolation or a builder type, a branch in the description, a file in a story worktree, an implement prompt', async () => {
    const repo = lab()
    const log = approvedLog(repo)
    const hidden = {
      'isolation, Build story 12.1': { subagent_type: 'general-purpose', isolation: 'worktree', description: 'x', prompt: 'Build story 12.1 of epic 12: write the code and its tests, then commit.' },
      'isolation, Story-12.1': { subagent_type: 'general-purpose', isolation: 'worktree', description: 'x', prompt: 'Implement Story-12.1.' },
      'branch in description': { subagent_type: 'general-purpose', description: 'build on story/12.1-a', prompt: 'Do the work and commit.' },
      'file in a story worktree': { subagent_type: 'general-purpose', description: 'x', prompt: 'Edit ../wt/12.1/src/a.js and commit.' },
      'SL-Builder': { subagent_type: 'SL-Builder', description: 'x', prompt: 'Build STORY-12.1.' },
      'plugin builder': { subagent_type: 'kit:sl-builder', description: 'x', prompt: 'Build STORY-12.1.' },
      'implement prompt': { subagent_type: 'general-purpose', description: 'x', prompt: 'Implement docs/epics/12-demo/stories/STORY-12.1-a.md in this checkout, on a new branch build/twelve.' },
    }
    expect(await results(repo, hidden, { transcript: log })).toEqual(want(hidden, 2, gateText(repo, log)))
    const none = { 'SL-Builder, no story': { subagent_type: 'SL-Builder', description: 'x', prompt: 'Build the next one.' } }
    expect(await results(repo, none, { transcript: log })).toEqual(want(none, 2, BUILDER))
    expect(await results(repo, OTHERS, { transcript: log })).toEqual(want(OTHERS, 0, ''))
  }, 120_000)
})

describe('review A M9 (R11): the Workflow and EnterWorktree tools reach the guard too', () => {
  it('a workflow script or a worktree entry that names a story is refused for an epic not approved; approved, it passes', async () => {
    const repo = lab()
    const log = approvedLog(repo)
    const flows = {
      'builder in a script': { script: "await agent({ subagent_type: 'sl-builder', prompt: 'Build STORY-12.1.' })" },
      'branch in an argument': { script: 'await agent({ prompt: args.p })', args: { p: 'Commit on story/12.1-a.' } },
      'implement, nested': { script: 'run()', args: { steps: [{ text: 'Implement story 12.1 now.' }] } },
    }
    const entries = { 'worktree named for the story': { name: 'story-12.1' }, 'worktree path': { name: '../wt/12.1' } }
    expect(await results(repo, flows, { transcript: log, tool: 'Workflow' })).toEqual(want(flows, 2, gateText(repo, log)))
    expect(await results(repo, entries, { transcript: log, tool: 'EnterWorktree' })).toEqual(want(entries, 2, gateText(repo, log)))
    const builderNoStory = { 'sl-builder, no story': { script: "await agent({ subagent_type: 'sl-builder', prompt: 'Build the next one.' })" } }
    expect(await results(repo, builderNoStory, { transcript: log, tool: 'Workflow' })).toEqual(want(builderNoStory, 2, BUILDER))
    const research = { research: { script: "await agent({ prompt: 'Summarise the hooks reference.' })" } }
    expect(await results(repo, research, { transcript: log, tool: 'Workflow' })).toEqual(want(research, 0, ''))
    expect(await results(repo, { plain: { name: 'scratch' } }, { transcript: log, tool: 'EnterWorktree' })).toEqual(want({ plain: 0 }, 0, ''))
    writeFileSync(join(repo.root, `docs/epics/${FOLDER}/README.md`), R1)
    expect(await results(repo, flows, { transcript: log, tool: 'Workflow' })).toEqual(want(flows, 0, ''))
    expect(await results(repo, entries, { transcript: log, tool: 'EnterWorktree' })).toEqual(want(entries, 0, ''))
  }, 120_000)
  it('asStart reads every string at most 6 levels deep, and only EnterWorktree is a worktree start', () => {
    expect(G.asStart('EnterWorktree', { name: 'x' })).toEqual({ prompt: 'x', description: '', isolation: 'worktree' })
    expect(G.asStart('Workflow', { a: { b: ['STORY-12.1'] } })).toEqual({ prompt: 'STORY-12.1', description: '' })
    expect(G.asStart('Workflow', { s: 'use kit:sl-builder' }).subagent_type).toBe('sl-builder')
    expect(G.asStart('Workflow', { s: 'my-sl-builder-notes' }).subagent_type).toBeUndefined()
    expect(G.asStart('Workflow', { a: { b: { c: { d: { e: { f: { g: 'deep' } } } } } } }).prompt).toBe('')
  })
})

describe('review A M6: approvals.mjs missing while the kit lock lists it: the start is refused, not let through', () => {
  it('a builder start that names STORY-12.1', async () => {
    const repo = lab()
    put(repo.root, { '.saen/process-kit.lock.json': JSON.stringify({ kitVersion: '1.8.1', files: { '.saen/approvals.mjs': 'x' } }) })
    rmSync(join(repo.root, '.saen', 'approvals.mjs'))
    const one = { builder: starts(repo).builder }
    expect(await results(repo, one, { transcript: approvedLog(repo) })).toEqual(want(one, 2, 'agent-start-guard: the check failed, so the start is refused.\n'))
  }, 60_000)
})
