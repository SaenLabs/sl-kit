/**
 * process-kit-slow-guard-1-8-8.test.mjs: kit 1.8.8 (story 112.1), a slow guard check uses the last approved verdict
 * and says what was slow.
 *
 * `kit/guard/.saen/command-guard.mjs` with `approvals-guard.mjs` and the new `guard-records.mjs`: after a full check
 * approves an epic, a check given up at 8 s passes when nothing the verdict reads has changed (one line, logged as
 * `approvals cached verdict <folder>`, a timing line `cached`); one changed input, a missing or untrusted store, a
 * stored line of another epic or gate point, an owner message no longer in its log, a fixed refusal, a switch in the
 * text or the pair rules: refused as in 1.8.7, and the refusal names the slowest part and its ms. The slow part is a
 * stand-in: a git on PATH that sleeps 4.5 s on each `git log` (the approvals check's epic start), which the stored verdict's
 * check never runs. `agent-start-guard.mjs` is run with a stand-in worker (its `decide`).
 *
 * Each case makes a real git repo in a temporary folder. No case reads the real home, state folder or session logs.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as A from '../../kit/core/.saen/approvals.mjs'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const GUARD_DIR = join(KIT, 'guard', '.saen')
const FOLDER = '12-demo'
const S1 = 'aaaaaaa1-0000-4000-8000-000000000001'
const REAL_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-slow-guard-188-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder
const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
  const r = spawnSync(REAL_GIT, [...who, ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' || Buffer.isBuffer(text) ? text : JSON.stringify(text))
  }
}
function commitAt(root, files, date, message = 'change') {
  put(root, files)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '--allow-empty', '-m', message], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}

const PLAN = 'approve the demo plan'
const UI = 'the screens are approved'
const READY = 'ready to implement it now'
const BRIEF = '# Brief\n\nThe demo.\n'
const README = ['# Epic 12', '', '## Approvals', '', `- **Plan approved**: 2026-12-08, the owner: "${PLAN}" (brief ${A.briefHash(BRIEF)})`,
  `- **UI approved**: 2026-12-08, the owner: "${UI}"`, `- **Ready to implement**: 2026-12-08, the owner: "${READY}"`, ''].join('\n')
const OPEN = '# Epic 12\n\n## Approvals\n\n'
const STORY = `# Story 12.1: a\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\nNo UI\n\n## Done When\n\n- [x] **DW-1** a thing\n`
const MOCK = `docs/epics/${FOLDER}/_evidence/mockups`
const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })
const LOG_LINES = [typed(PLAN, 1), typed(UI, 2), typed(READY, 3)].map((l) => `${JSON.stringify(l)}\n`)

/**
 * A repo whose main work tree (on `main`, = origin/main) holds the kit's core and guard files, the settings and epic
 * 12 (approved, or not), and a story worktree `wt-12.1` on `story/12.1-a` with a staged change, so `git commit` there
 * is a gate point. `pair`: every guard file, so the pair rules run too.
 */
function lab({ approved = true, pair = false } = {}) {
  const base = temp()
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs'))) copyFileSync(join(CORE, name), join(root, '.saen', name))
  const guards = pair ? readdirSync(GUARD_DIR).filter((n) => n.endsWith('.mjs'))
    : ['command-guard.mjs', 'approvals-guard.mjs', 'approvals-git.mjs', 'logs-guard.mjs', 'guard-records.mjs', 'guard-timing.mjs', 'override-first.mjs']
  for (const name of guards) copyFileSync(join(GUARD_DIR, name), join(root, '.saen', name))
  git(root, ['init', '-q', '-b', 'main'])
  put(root, { '.saen/process.json': { approvals: { since: '2026-12-01' } }, 'src/a.js': 'one\n' })
  commitAt(root, {}, '2026-11-01T12:00:00Z', 'kit')
  commitAt(root, {
    [`docs/epics/${FOLDER}/README.md`]: approved ? README : OPEN, [`docs/epics/${FOLDER}/BRIEF.md`]: BRIEF,
    [`docs/epics/${FOLDER}/stories/STORY-12.1-a.md`]: STORY, [`${MOCK}/list.png`]: 'a picture of the list',
  }, '2026-12-05T12:00:00Z', 'epic')
  git(root, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  const story = join(base, 'wt-12.1')
  git(root, ['worktree', 'add', '-q', '-b', 'story/12.1-a', story])
  put(story, { 'src/a.js': 'two\n' })
  git(story, ['add', 'src/a.js'])
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  const log = join(base, '.claude', 'projects', 'p', `${S1}.jsonl`)
  mkdirSync(dirname(log), { recursive: true })
  writeFileSync(log, LOG_LINES.join(''))
  return { base, root, story, state, log, script: join(root, '.saen', 'command-guard.mjs') }
}
/** A git on PATH that sleeps `wait` seconds on a `git log` (every call when `all`): under the 5 s each git call of the
 * approvals check may take, so the calls add up past 8 s rather than one of them failing early. */
function slowGit(repo, { wait = 4.5, all = false } = {}) {
  const bin = join(repo.base, `bin-${Math.random().toString(36).slice(2)}`)
  mkdirSync(bin)
  const sleep = all ? `sleep ${wait}\n` : `case " $* " in *" log "*) sleep ${wait};; esac\n`
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${sleep}exec '${REAL_GIT}' "$@"\n`, { mode: 0o755 })
  return { PATH: `${bin}:${process.env.PATH}` }
}
/** Runs the repo's command guard on a Bash call of `command` in the story worktree: { status, text }. */
function guard(repo, command, env = {}, cwd = repo.story) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [repo.script], { cwd, env: { PATH: process.env.PATH, HOME: repo.base, SAEN_STATE_DIR: repo.state, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    let text = ''
    child.stdout.on('data', (c) => (text += c))
    child.stderr.on('data', (c) => (text += c))
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, text }))
    child.stdin.end(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: S1, tool_name: 'Bash', tool_input: { command }, cwd, transcript_path: repo.log }))
  })
}
const jsonl = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const overrides = (repo) => jsonl(join(repo.state, 'guard-overrides.jsonl')).map((l) => [l.pattern, l.reason])
const timings = (repo) => jsonl(join(repo.state, 'guard-timing.jsonl'))
const VERDICTS = (repo) => join(repo.state, 'check-records', 'approvals-verdicts.jsonl')
/** A lab whose approved verdict for `git commit` in the story worktree is stored by one full (fast) check. */
async function stored(options) {
  const repo = lab(options)
  const r = await guard(repo, 'git commit -m x')
  expect([r.status, r.text]).toEqual([0, ''])
  expect(jsonl(VERDICTS(repo))).toHaveLength(1)
  return repo
}
const COMMIT = 'git commit -m x'
const SLOW_REFUSED = /^command-guard: the approvals check took over 8 s, so the call is refused \(slowest: git [a-z-]+ \d+ ms\)\.\n$/
const CACHED = /^command-guard: slow \((\d+\.\d) s in git log\); used the approved verdict of (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z), nothing it reads has changed\n$/
/** Every lab refused on a slow check, with no cached pass logged. A case: [name, repo, command, slowGit's options]. */
async function allRefused(cases) {
  const runs = await Promise.all(cases.map(async ([name, repo, command = COMMIT, slow]) => [name, await guard(repo, command, slowGit(repo, slow)), repo]))
  expect(runs.map(([name, r]) => [name, r.status, SLOW_REFUSED.test(r.text) ? 'slow line' : r.text])).toEqual(cases.map(([name]) => [name, 2, 'slow line']))
  for (const [, , repo] of runs) expect(overrides(repo).filter(([p]) => p.startsWith('approvals cached verdict'))).toEqual([])
}

describe('DW-3, DW-12: a slow check whose inputs match a stored approved verdict passes, logged', () => {
  it('passes with one line, a timing line `cached` and the log line `approvals cached verdict <folder>`', async () => {
    const repo = await stored()
    const line = jsonl(VERDICTS(repo))[0]
    const r = await guard(repo, COMMIT, slowGit(repo))
    expect(r.status).toBe(0)
    const m = CACHED.exec(r.text)
    expect(m).not.toBeNull()
    expect(Number(m[1])).toBeGreaterThanOrEqual(7.5)
    expect(m[2]).toBe(line.time)
    expect(overrides(repo)).toEqual([[`approvals cached verdict ${FOLDER}`, `slow check; the approved verdict of ${line.time}, nothing it reads has changed`]])
    const cached = timings(repo).filter((t) => t.verdict === 'cached')
    expect(cached).toHaveLength(1)
    expect(Object.keys(cached[0])).toEqual(['time', 'repo', 'guard', 'part', 'ms', 'limit', 'verdict'])
    expect(cached[0]).toMatchObject({ guard: 'command-guard', part: 'git log', limit: 8000, repo: repo.story })
    expect(cached[0].ms).toBeGreaterThanOrEqual(8000)
  }, 120_000)
  it('the stored verdict check has its own 1 s limit: past it, nothing passes and nothing is logged', async () => {
    const repo = await stored()
    const R = await import(pathToFileURL(join(repo.root, '.saen', 'guard-records.mjs')).href)
    const request = { kind: 'command', cwd: repo.story, transcriptPath: repo.log, gits: [{ cwd: repo.story, args: ['commit', '-m', 'x'].map((value) => ({ value, literal: true })) }] }
    const t = { ms: 8000, part: 'git log', partMs: 7900 }
    const before = process.env.SAEN_STATE_DIR
    process.env.SAEN_STATE_DIR = repo.state
    try {
      expect(await R.cachedPass(request, t, { limitMs: 1 })).toEqual({ slow: true, part: 'records', ms: 1 })
      expect(overrides(repo)).toEqual([])
      const passed = await R.cachedPass(request, t)
      expect(passed.folders).toEqual([FOLDER])
      expect(passed.line).toMatch(/^command-guard: slow \(7\.9 s in git log\); used the approved verdict of /)
    } finally {
      process.env.SAEN_STATE_DIR = before
    }
  }, 60_000)
})

describe('DW-4: one input changed since the stored verdict: refused as in 1.8.7', () => {
  it('a README line, a mockup byte, a mockup added, removed or renamed, a story file, BRIEF.md', async () => {
    const epic = (repo, path) => join(repo.root, 'docs', 'epics', FOLDER, path)
    const changes = {
      'a README line': (repo) => writeFileSync(epic(repo, 'README.md'), `${README}\nOne more line.\n`),
      'a mockup byte': (repo) => writeFileSync(join(repo.root, MOCK, 'list.png'), 'a picture of the lisT'),
      'a mockup added': (repo) => writeFileSync(join(repo.root, MOCK, 'more.png'), 'another picture'),
      'a mockup removed': (repo) => unlinkSync(join(repo.root, MOCK, 'list.png')),
      'a mockup renamed': (repo) => renameSync(join(repo.root, MOCK, 'list.png'), join(repo.root, MOCK, 'list-2.png')),
      'a story file': (repo) => writeFileSync(epic(repo, 'stories/STORY-12.1-a.md'), `${STORY}- [ ] **DW-2** one more\n`),
      'BRIEF.md': (repo) => writeFileSync(epic(repo, 'BRIEF.md'), `${BRIEF}More.\n`),
    }
    const cases = await Promise.all(Object.entries(changes).map(async ([name, change]) => {
      const repo = await stored()
      change(repo)
      return [name, repo]
    }))
    await allRefused(cases)
  }, 180_000)
})

describe('DW-10: the key also holds the refs, the work tree commits, other epics and the exempt record', () => {
  it('a default ref moved, the copy\'s commit moved, an integration branch, another epic\'s README, the exempt record: refused', async () => {
    const changes = {
      'origin/main moved': (repo) => git(repo.root, ['update-ref', 'refs/remotes/origin/main', git(repo.root, ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'same tree'])]),
      'the main work tree\'s commit': (repo) => git(repo.root, ['commit', '-q', '--allow-empty', '-m', 'empty']),
      'an integration branch made': (repo) => git(repo.root, ['branch', 'feature/epic-12-demo']),
      'another epic\'s README': (repo) => put(repo.root, { 'docs/epics/13-other/README.md': '# Epic 13\n' }),
      'the exempt record': (repo) => put(repo.state, { 'approvals/repo.json': '{"v":1,"names":[]}' }),
    }
    const cases = await Promise.all(Object.entries(changes).map(async ([name, change]) => {
      const repo = await stored()
      change(repo)
      return [name, repo]
    }))
    await allRefused(cases)
  }, 180_000)
})

describe('DW-7, DW-5 (command guard): no stored verdict to use: a timeout refuses, naming the slow part; an override passes', () => {
  it('first run, not JSON, a link, a wider mode, another epic\'s or another gate point\'s line: refused', async () => {
    const edit = (repo, change) => {
      const [line] = jsonl(VERDICTS(repo))
      writeFileSync(VERDICTS(repo), `${JSON.stringify(change(line))}\n`, { mode: 0o600 })
    }
    const cases = [
      ['first run', lab()],
      ['not JSON', await stored().then((repo) => (writeFileSync(VERDICTS(repo), 'not json\n'), repo))],
      ['a link', await stored().then((repo) => {
        renameSync(VERDICTS(repo), join(repo.state, 'kept.jsonl'))
        symlinkSync(join(repo.state, 'kept.jsonl'), VERDICTS(repo))
        return repo
      })],
      ['a wider mode', await stored().then((repo) => (chmodSync(VERDICTS(repo), 0o644), repo))],
      ['another epic\'s line', await stored().then((repo) => (edit(repo, (l) => ({ ...l, epic: 13 })), repo))],
      ['another gate point\'s line', await stored().then((repo) => (edit(repo, (l) => ({ ...l, point: 'merge:epic' })), repo))],
    ]
    await allRefused(cases)
  }, 180_000)
  it('another owner\'s store is not read', async () => {
    const repo = await stored()
    const R = await import(pathToFileURL(join(GUARD_DIR, 'guard-records.mjs')).href)
    expect(R.readVerdicts({ SAEN_STATE_DIR: repo.state })).toHaveLength(1)
    expect(R.readVerdicts({ SAEN_STATE_DIR: repo.state }, process.getuid() + 1)).toEqual([])
  }, 60_000)
  it('the first run with a good override passes and is logged as in 1.8.7', async () => {
    const repo = lab()
    const r = await guard(repo, `SAEN_GUARD_OVERRIDE="the owner said go" ${COMMIT}`, slowGit(repo))
    expect([r.status, r.text]).toEqual([0, ''])
    expect(overrides(repo)).toEqual([[`approvals slow check: git commit in ${repo.story}`, 'the owner said go']])
    expect(timings(repo).map((t) => t.verdict)).toEqual(['override'])
  }, 120_000)
})

describe('DW-9: each cached pass reads the owner messages again', () => {
  it('a message no longer at its offset, or a hand-written line whose offsets are not the owner\'s, refuses', async () => {
    const moved = await stored()
    const assistant = { type: 'assistant', timestamp: at(0), message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] } }
    writeFileSync(moved.log, `${JSON.stringify(assistant)}\n${LOG_LINES.join('')}`)
    const forged = await stored()
    const [line] = jsonl(VERDICTS(forged))
    const shifted = { ...line, time: new Date().toISOString(), links: line.links.map((l) => ({ ...l, offset: l.offset + 1 })) }
    writeFileSync(VERDICTS(forged), `${JSON.stringify(line)}\n${JSON.stringify(shifted)}\n`, { mode: 0o600 })
    await allRefused([['moved', moved], ['forged', forged]])
  }, 180_000)
})

describe('DW-11: only where 1.8.7 would take an override; never in the pair rules', () => {
  it('a fixed refusal and a switch in the text are refused with a stored verdict', async () => {
    const [fixed, moved] = [await stored(), await stored()]
    await allRefused([
      ['a default ref move', fixed, 'git update-ref refs/remotes/origin/main HEAD', { all: true }], // no git log on this path
      ['a switch before the commit', moved, `git switch story/12.1-a && ${COMMIT}`],
    ])
  }, 180_000)
  it('DW-5 (pair guard): the pair check given up is refused, naming its slowest part, with a stored verdict', async () => {
    const repo = await stored({ pair: true })
    const r = await guard(repo, COMMIT, slowGit(repo, { all: true }))
    expect(r.status).toBe(2)
    expect(r.text).toMatch(/^command-guard: the approvals check took over 8 s, so the call is refused \(slowest: git [a-z-]+ \d+ ms\)\.\n$/)
    expect(overrides(repo)).toEqual([])
    const slow = timings(repo).filter((t) => t.verdict === 'slow')
    expect(slow.map((t) => [t.guard, t.limit])).toEqual([['pair-guard', 8000]])
    expect(jsonl(join(repo.state, 'guard-refusals.jsonl')).map((l) => [l.guard, l.key, l.ownerOnly])).toEqual([['pair-guard', 'slow', false]])
  }, 120_000)
})

// ── the agent-start guard, with a stand-in worker ─────────────────────────────

const START = (cwd) => Buffer.from(JSON.stringify({ hook_event_name: 'PreToolUse', session_id: S1, tool_name: 'Agent', tool_input: { subagent_type: 'sl-builder', prompt: 'Build STORY-12.1.' }, cwd }))
/** A stand-in worker: names `git log` as its part at once, then answers `verdict` after `ms` (never when null). */
const standIn = (verdict, ms) => (request, progress) => {
  Object.assign(progress, { part: 'git log', at: Date.now(), seen: true })
  return verdict === null ? new Promise(() => {}) : new Promise((done) => setTimeout(() => done(verdict), ms))
}

describe('DW-5, DW-6 (agent-start guard): the slow part named; a pass after half its limit prints its time', () => {
  it('a refusal for time names the slow part and its ms, and is recorded', async () => {
    const state = temp()
    const G = await import(pathToFileURL(join(GUARD_DIR, 'agent-start-guard.mjs')).href)
    const R = await import(pathToFileURL(join(GUARD_DIR, 'guard-records.mjs')).href)
    let err = ''
    const before = process.env.SAEN_STATE_DIR
    process.env.SAEN_STATE_DIR = state
    try {
      const code = await G.main([], { stdin: async () => START(state), err: (t) => (err += t), limitMs: 400, decide: standIn(null), records: async () => R })
      expect(code).toBe(2)
      expect(err).toMatch(/^agent-start-guard: the approvals check took over 8 s, so the start is refused \(slowest: git log \d+ ms\)\.\n$/)
      expect(jsonl(join(state, 'guard-timing.jsonl')).map((t) => [t.guard, t.part, t.limit, t.verdict])).toEqual([['agent-start-guard', 'git log', 400, 'slow']])
      expect(jsonl(join(state, 'guard-refusals.jsonl')).map((l) => [l.guard, l.key, l.line, l.ownerOnly])).toEqual([['agent-start-guard', 'slow', err.trim(), false]])
    } finally {
      process.env.SAEN_STATE_DIR = before
    }
  }, 20_000)
  it('a start that passes after half its limit prints one line and still passes; a quick one prints nothing', async () => {
    const state = temp()
    const G = await import(pathToFileURL(join(GUARD_DIR, 'agent-start-guard.mjs')).href)
    const R = await import(pathToFileURL(join(GUARD_DIR, 'guard-records.mjs')).href)
    const before = process.env.SAEN_STATE_DIR
    process.env.SAEN_STATE_DIR = state
    try {
      let err = ''
      const code = await G.main([], { stdin: async () => START(state), err: (t) => (err += t), limitMs: 1000, decide: standIn({}, 700), records: async () => R })
      expect(code).toBe(0)
      expect(err).toMatch(/^agent-start-guard: took 0\.[7-9] s of its 1 s limit \(slowest: git log 0\.[7-9] s\)\n$/)
      let quick = ''
      expect(await G.main([], { stdin: async () => START(state), err: (t) => (quick += t), limitMs: 1000, decide: standIn({}, 10), records: async () => R })).toBe(0)
      expect(quick).toBe('')
      expect(jsonl(join(state, 'guard-timing.jsonl')).map((t) => t.verdict)).toEqual(['pass', 'pass'])
    } finally {
      process.env.SAEN_STATE_DIR = before
    }
  }, 20_000)
  it('the lines, as guard-records.mjs builds them', async () => {
    const R = await import(pathToFileURL(join(GUARD_DIR, 'guard-records.mjs')).href)
    const t = { ms: 4500, part: 'session log', partMs: 3200 }
    expect(R.warnLine('command-guard', t, 8000)).toBe('command-guard: took 4.5 s of its 8 s limit (slowest: session log 3.2 s)')
    expect(R.warnLine('command-guard', { ...t, ms: 3900 }, 8000)).toBeNull()
    expect(R.slowLine('the approvals check took over 8 s, so the call is refused.', t)).toBe('the approvals check took over 8 s, so the call is refused (slowest: session log 3200 ms).')
    expect(R.cachedLine('command-guard', t, '2026-12-15T10:00:00.000Z')).toBe('command-guard: slow (3.2 s in session log); used the approved verdict of 2026-12-15T10:00:00.000Z, nothing it reads has changed')
    const p = { started: 0, parts: { start: 100, 'git log': 900, records: 50 }, part: 'mockups', at: 1000, seen: true }
    expect(R.took(p, 2500)).toEqual({ ms: 2500, part: 'mockups', partMs: 1500 })
    expect(R.took({ started: 0, seen: false }, 300)).toEqual({ ms: 300, part: 'start', partMs: 300 })
  })
})
