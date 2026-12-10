/**
 * process-kit-watchman-sessions.test.mjs — story 108.6: main sessions idle with work in flight,
 * `kit/core/.saen/watchman-sessions.mjs`, and its place in a watchman pass.
 *
 * Each test has a real git repo (its worktree is the session's folder), a fake home with transcript fixtures written
 * here, its own state folder and a fixed clock: files are dated against NOW. sessions() gets a pass context with the
 * watchman's own read-only git and tail; the pass tests run watchman.mjs main() with fake broker modules.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core', '.saen')
const NOW = Date.now()
const MIN = 60_000
const ME = 4242

const made = []
afterAll(() => { for (const d of made) rmSync(d, { recursive: true, force: true }) })
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  made.push(d)
  return d
}

let S, W, R
beforeAll(async () => {
  S = await import(pathToFileURL(join(CORE, 'watchman-sessions.mjs')).href)
  W = await import(pathToFileURL(join(CORE, 'watchman.mjs')).href)
  R = await import(pathToFileURL(join(CORE, 'watchman-rules.mjs')).href)
})

const ENV = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
function g(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, env: ENV, encoding: 'utf8' })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
const at = (path, minutes) => utimesSync(path, new Date(NOW - minutes * MIN), new Date(NOW - minutes * MIN))

/** A committed repo on `branch`, every file old. */
function gitRepo(branch = 'main') {
  const top = temp('kit-sessions-repo-')
  g(top, 'init', '-q', '-b', branch)
  writeFileSync(join(top, 'a.txt'), 'a\n')
  g(top, 'add', '-A')
  g(top, 'commit', '-q', '-m', 'init')
  at(join(top, 'a.txt'), 600)
  return top
}

// transcript lines, in Claude Code's shape
const user = (cwd, text = 'go on') => ({ type: 'user', cwd, sessionId: 's', message: { role: 'user', content: text } })
const said = (cwd) => ({ type: 'assistant', cwd, message: { role: 'assistant', content: [{ type: 'text', text: 'done for now' }] } })
const calls = (cwd) => ({ type: 'assistant', cwd, message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu-1', name: 'Bash', input: {} }] } })
const PENDING = (cwd) => [user(cwd), calls(cwd)]
const ANSWERED = (cwd) => [user(cwd), said(cwd)]

/** A world: a repo, a home with the repo's project folder, a state folder, the pass's context for sessions(). */
function world(o = {}) {
  const top = o.top ?? gitRepo(o.branch)
  const home = temp('kit-sessions-home-')
  const state = temp('kit-sessions-state-')
  const project = join(home, '.claude', 'projects', top.replace(/[^A-Za-z0-9]/g, '-'))
  mkdirSync(project, { recursive: true })
  const w = { top, home, state, project, tails: [], lstats: [], findings: [], checked: [], now: o.now ?? NOW }
  const system = {
    home: () => home,
    lstat: (p) => (w.lstats.push(p), lstatSync(p, { throwIfNoEntry: false })),
    tail: (p, max) => (w.tails.push(p), W.SYSTEM.tail(p, max)),
    git: o.git ?? ((cwd, args) => W.SYSTEM.git(cwd, args)),
    // HEAD's settings of a folder: the session's own repo (R13 M3); o.own names them per folder
    settings: (folder) => ({ ok: true, settings: o.own?.[folder] ?? o.settings ?? {} }),
  }
  w.ctx = () => ({
    system, now: w.now, state, settings: o.settings ?? {}, me: { bootId: 'boot' },
    snap: { leases: o.leases ?? [], queue: o.queue ?? [] },
    repoSettings: () => o.settings ?? {},
    find: (rule, list) => { w.checked.push(rule); w.findings.push(...list) },
  })
  w.run = () => { const ctx = w.ctx(); S.sessions(ctx, new Map([['app', new Set([top])]])); w.notes = ctx.notes; return w.findings }
  /** A main transcript `minutes` old. */
  w.session = (name, lines, minutes, dir = project) => {
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `${name}.jsonl`)
    writeFileSync(path, `${lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`)
    at(path, minutes)
    return path
  }
  return w
}

describe('DW-1 a session idle after a tool call with no result', () => {
  it('21 minutes with nothing newer: one session-idle finding, level owner, with the subject and action of the contract', () => {
    const w = world()
    w.session('sess-1', PENDING(w.top), 21)
    expect(w.run()).toEqual([{ rule: 'session-idle', subject: 'sess-1', repo: 'app', action: 'idle 21 min on main: a tool call with no result' }])
    expect(w.checked).toEqual(['session-idle'])
    expect(R.decide(w.findings, {})).toEqual([{ rule: 'session-idle', level: 'owner', subject: 'sess-1', act: 'report', repo: 'app' }])
  })
  it('19 minutes: none, and the transcript is not even read', () => {
    const w = world()
    w.session('sess-1', PENDING(w.top), 19)
    expect(w.run()).toEqual([])
    expect(w.tails).toEqual([])
  })
  it('the fake clock moves it: the same file at a clock 2 minutes on is a finding', () => {
    const w = world({ now: NOW + 2 * MIN })
    w.session('sess-1', PENDING(w.top), 19)
    expect(w.run().map((f) => f.action)).toEqual(['idle 21 min on main: a tool call with no result'])
  })
  it('the rule is a row of the table at level owner', () => {
    expect(R.RULES.find((row) => row.id === 'session-idle')).toMatchObject({ level: 'owner' })
  })
})

describe('DW-2 work in flight', () => {
  it('no work in flight (last line an assistant text, no lease, no ledger entry), idle for hours: no finding', () => {
    const w = world()
    w.session('sess-1', ANSWERED(w.top), 300)
    expect(w.run()).toEqual([])
  })
  it('a live lease in its worktree: a finding once idle, naming the lease', () => {
    const top = gitRepo()
    const w = world({ top, leases: [{ id: 'L1', what: 'tests', worktree: top }] })
    w.session('sess-1', ANSWERED(top), 25)
    expect(w.run().map((f) => f.action)).toEqual(['idle 25 min on main: lease tests'])
  })
  it('a waiting lease in a folder of its worktree counts; one in another folder does not', () => {
    const top = gitRepo()
    const here = world({ top, queue: [{ id: 'W1', what: 'build', worktree: join(top, 'sub') }] })
    here.session('sess-1', ANSWERED(top), 25)
    expect(here.run().map((f) => f.action)).toEqual(['idle 25 min on main: waiting build'])
    const there = world({ top, queue: [{ id: 'W1', what: 'build', worktree: `${top}-other` }] })
    there.session('sess-1', ANSWERED(top), 25)
    expect(there.run()).toEqual([])
  })
  it('an open run-ledger entry of its repo from this boot counts; a closed one or one from another boot does not', () => {
    const w = world()
    const repo = g(w.top, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    const entry = (id, bootId) => ({ id, story: `story-${id}`, kind: 'server', repo, bootId, at: 'x', ports: [], stack: null })
    writeFileSync(join(w.state, 'run-ledger.jsonl'), [entry('e1', 'boot'), entry('e2', 'boot'), { closed: 'e2' }, entry('e3', 'old-boot')].map((l) => JSON.stringify(l)).join('\n'))
    w.session('sess-1', ANSWERED(w.top), 25)
    expect(w.run().map((f) => f.action)).toEqual(['idle 25 min on main: run-ledger story-e1'])
  })
})

describe('DW-3 what counts as a change', () => {
  it('a changed file in its worktree newer than the limit: no finding; older: a finding', () => {
    const w = world()
    w.session('sess-1', PENDING(w.top), 40)
    writeFileSync(join(w.top, 'new.txt'), 'x\n')
    at(join(w.top, 'new.txt'), 5)
    expect(w.run()).toEqual([])
    const old = world({ top: w.top })
    at(join(w.top, 'new.txt'), 30)
    old.session('sess-1', PENDING(w.top), 40)
    expect(old.run().map((f) => f.action)).toEqual(['idle 30 min on main: a tool call with no result'])
  })
  it('its lease\'s progress file newer than the limit: no finding', () => {
    const top = gitRepo()
    const leased = world({ top, leases: [{ id: 'L1', what: 'tests', worktree: top }] })
    mkdirSync(join(leased.state, 'progress'))
    writeFileSync(join(leased.state, 'progress', 'L1.txt'), '3 of 9\n')
    at(join(leased.state, 'progress', 'L1.txt'), 2)
    leased.session('sess-1', PENDING(top), 40)
    expect(leased.run()).toEqual([])
  })
  it('a transcript older than 24 h is not read', () => {
    const w = world()
    w.session('sess-1', PENDING(w.top), 25 * 60)
    expect(w.run()).toEqual([])
    expect(w.tails).toEqual([])
  })
})

describe('DW-4 the setting and subagents', () => {
  it('watchman.sessionIdleMinutes 45 moves the limit', () => {
    const settings = { watchman: { enabled: true, sessionIdleMinutes: 45 } }
    const before = world({ settings })
    before.session('sess-1', PENDING(before.top), 44)
    expect(before.run()).toEqual([])
    const after = world({ top: before.top, settings })
    after.session('sess-1', PENDING(before.top), 46)
    expect(after.run().map((f) => f.action)).toEqual(['idle 46 min on main: a tool call with no result'])
  })
  it('idleLimit: 5 to 240 whole minutes, else the default 20', () => {
    for (const [given, want] of [[undefined, 20], [5, 5], [240, 240], [4, 20], [241, 20], [30.5, 20], ['30', 20]]) {
      expect(S.idleLimit({ watchman: { sessionIdleMinutes: given } }), String(given)).toBe(want)
    }
  })
  it('a subagent transcript (under the session\'s folder, or with isSidechain lines) is left to the silent-agent rule', () => {
    const w = world()
    w.session('agent-a', PENDING(w.top), 40, join(w.project, 'sess-1', 'subagents'))
    w.session('sess-2', PENDING(w.top).map((l) => ({ ...l, isSidechain: true })), 40)
    expect(w.run()).toEqual([])
    expect(w.tails.some((p) => p.includes('subagents'))).toBe(false)
  })
})

describe('R13 H: a lead waiting on builders is not idle while they work', () => {
  /** A repo with a builder worktree for story 12.1 and an open run-ledger entry of that story. */
  function withBuilder(branch = 'story/12.1-login', folder = 'builder') {
    const w = world()
    const tree = join(temp('kit-sessions-wt-'), folder)
    g(w.top, 'worktree', 'add', '-q', '-b', branch, tree)
    at(join(tree, 'a.txt'), 600)
    const repo = g(w.top, 'rev-parse', '--path-format=absolute', '--git-common-dir')
    const entry = { id: 'e1', story: '12.1', kind: 'server', repo, bootId: 'boot', at: 'x', ports: [], stack: null }
    writeFileSync(join(w.state, 'run-ledger.jsonl'), `${JSON.stringify(entry)}\n`)
    return { w, tree }
  }
  it('the builder changed a file in its own worktree 1 minute ago: no finding; silent past the limit: one', () => {
    const { w, tree } = withBuilder()
    w.session('sess-1', ANSWERED(w.top), 25)
    writeFileSync(join(tree, 'work.mjs'), 'x\n')
    at(join(tree, 'work.mjs'), 1)
    expect(w.run()).toEqual([])
    at(join(tree, 'work.mjs'), 22)
    const again = world({ top: w.top })
    writeFileSync(join(again.state, 'run-ledger.jsonl'), readFileSync(join(w.state, 'run-ledger.jsonl')))
    again.session('sess-1', ANSWERED(w.top), 25)
    expect(again.run().map((f) => f.action)).toEqual(['idle 22 min on main: run-ledger 12.1'])
  })
  it('a worktree named by its folder (worktreeRoot/<story>) counts too; one of another story does not', () => {
    const named = withBuilder('feature/other', '12.1')
    named.w.session('sess-1', ANSWERED(named.w.top), 25)
    writeFileSync(join(named.tree, 'work.mjs'), 'x\n')
    at(join(named.tree, 'work.mjs'), 1)
    expect(named.w.run()).toEqual([])
    const other = withBuilder('story/12.10-other', 'other')
    other.w.session('sess-1', ANSWERED(other.w.top), 25)
    writeFileSync(join(other.tree, 'work.mjs'), 'x\n')
    at(join(other.tree, 'work.mjs'), 1)
    expect(other.w.run().map((f) => f.action)).toEqual(['idle 25 min on main: run-ledger 12.1'])
  })
  it('its own subagent wrote its transcript 1 minute ago: no finding; 30 minutes ago: a finding', () => {
    const w = world()
    w.session('sess-1', PENDING(w.top), 25)
    const agent = w.session('agent-a', PENDING(w.top), 1, join(w.project, 'sess-1', 'subagents'))
    expect(w.run()).toEqual([])
    at(agent, 30)
    const again = world({ top: w.top })
    again.session('sess-1', PENDING(w.top), 25)
    again.session('agent-a', PENDING(w.top), 30, join(again.project, 'sess-1', 'subagents'))
    expect(again.run().map((f) => f.action)).toEqual(['idle 25 min on main: a tool call with no result'])
  })
  it('another session\'s subagent does not count', () => {
    const w = world()
    w.session('sess-1', PENDING(w.top), 25)
    w.session('agent-b', PENDING(w.top), 1, join(w.project, 'sess-2', 'subagents'))
    expect(w.run().map((f) => f.subject)).toEqual(['sess-1'])
  })
})

describe('R13 M3: the idle limit is the session\'s own repo\'s', () => {
  it('repo B sets 60 and holds no lease; the pass runs from a repo with the default: no finding at 25 minutes', () => {
    const b = gitRepo()
    const w = world({ top: b, settings: {}, own: { [b]: { watchman: { sessionIdleMinutes: 60 } } } })
    w.session('sess-1', PENDING(b), 25)
    expect(w.run()).toEqual([])
    const late = world({ top: b, settings: {}, own: { [b]: { watchman: { sessionIdleMinutes: 60 } } } })
    late.session('sess-1', PENDING(b), 61)
    expect(late.run().map((f) => f.action)).toEqual(['idle 61 min on main: a tool call with no result'])
  })
  it('the pass\'s own repo sets 60 but the session\'s repo sets nothing: the default 20, never the other repo\'s', () => {
    const b = gitRepo()
    const w = world({ top: b, settings: { watchman: { sessionIdleMinutes: 60 } }, own: { [b]: {} } })
    w.session('sess-1', PENDING(b), 25)
    expect(w.run().map((f) => f.action)).toEqual(['idle 25 min on main: a tool call with no result'])
  })
})

describe('break-it', () => {
  it('a line that is not JSON, a 1 MiB line, a transcript that is a link: skipped, never a crash', () => {
    const w = world()
    w.session('sess-1', ['{not json', 'x'.repeat(1024 * 1024), ...PENDING(w.top)], 30)
    const target = w.session('real', PENDING(w.top), 30, temp('kit-sessions-elsewhere-'))
    symlinkSync(target, join(w.project, 'sess-link.jsonl'))
    expect(w.run().map((f) => f.subject)).toEqual(['sess-1'])
  })
  it('a session folder that no longer exists: no finding, one note', () => {
    const w = world()
    w.session('sess-1', PENDING(join(w.top, 'gone')), 30)
    expect(w.run()).toEqual([])
    expect(w.notes).toEqual([`session sess-1: its folder ${join(w.top, 'gone')} is gone`])
  })
  it('a worktree with 2100 changed files: at most 2000 are read', () => {
    const w = world()
    for (let i = 0; i < 2100; i += 1) writeFileSync(join(w.top, `f${i}.txt`), '')
    w.session('sess-1', PENDING(w.top), 30)
    const started = performance.now()
    w.run()
    expect(w.lstats.filter((p) => p.startsWith(`${w.top}${sep}f`)).length).toBe(2000)
    expect(performance.now() - started).toBeLessThan(5000)
  })
  it('a branch with control characters is escaped; one of 300 characters is cut to 200', () => {
    const long = `feature/${'a'.repeat(292)}`
    for (const [branch, shown] of [['bad\u001b[31m\u202e', 'bad\\x1b[31m\\u202e'], [long, long.slice(0, 200)]]) {
      const git = (cwd, args) => (args[0] === 'symbolic-ref' ? { ok: true, text: `${branch}\n` } : W.SYSTEM.git(cwd, args))
      const w = world({ git })
      w.session('sess-1', PENDING(w.top), 30)
      const [found] = w.run()
      expect(found.action).toBe(`idle 30 min on ${shown}: a tool call with no result`)
    }
  })
})

describe('in a watchman pass', () => {
  /** watchman.mjs main() with fake broker modules, the repo known from repos.json. */
  function pass(w, settings = {}) {
    mkdirSync(join(w.state, 'watchman'), { recursive: true, mode: 0o700 })
    writeFileSync(join(w.state, 'watchman', 'repos.json'), JSON.stringify({ app: [w.top] }))
    const out = []
    const mods = {
      'broker.mjs': { snapshot: () => ({ leases: [], queue: [], free: { cpu: 0, mem: 0 }, caps: { on: false } }) },
      'broker-log.mjs': { log: () => {}, history: () => [], expected: () => null },
      'broker-psi.mjs': { pressure: () => ({ avg10: 0 }) },
      'watchman-sessions.mjs': S,
    }
    const system = {
      platform: 'linux', pid: ME, uid: process.getuid(), cwd: () => w.top, home: () => w.home, stateDir: () => w.state,
      here: () => '/nowhere', wall: () => w.now, out: (t) => out.push(t), err: () => {},
      identity: (pid) => ({ is: 'running', pid, bootId: 'boot', start: `s${pid}` }),
      exists: () => false, lstat: (p) => lstatSync(p, { throwIfNoEntry: false }), unlink: () => {},
      settings: () => ({ ok: true, settings: { watchman: { enabled: true, ...settings } } }),
      git: W.SYSTEM.git, tail: W.SYSTEM.tail, node: () => ({ status: 0 }),
      module: (name) => Promise.resolve(mods[name] ?? null),
      memory: () => ({ total: 64 * 1024 ** 3, available: 32 * 1024 ** 3 }), disk: () => ({ free: 500 * 1024 ** 3, total: 1000 * 1024 ** 3 }),
      processes: () => [],
    }
    return { run: (...args) => W.main(args, system), out }
  }
  const incidents = (w) => readFileSync(join(w.state, 'incidents', 'app.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))

  it('opens one owner incident for an idle session, and the same session on the next pass is still one incident', async () => {
    const w = world()
    w.session('sess-1', PENDING(w.top), 25)
    const p = pass(w)
    expect(await p.run('pass')).toBe(0)
    expect(await p.run('pass')).toBe(0)
    const lines = incidents(w).filter((l) => l.rule === 'session-idle')
    expect(lines.map((l) => [l.level, l.state, l.subject, l.id])).toEqual([['owner', 'open', 'sess-1', R.incidentId('session-idle', 'app', 'sess-1')]])
    expect(lines[0].action).toBe('idle 25 min on main: a tool call with no result')
  })
  it('a subagent transcript in the same pass is a silent-agent incident, not a session-idle one', async () => {
    const w = world()
    w.session('agent-a', PENDING(w.top), 25, join(w.project, 'sess-1', 'subagents'))
    await pass(w).run('pass')
    const mine = incidents(w).filter((l) => l.rule === 'silent-agent' || l.rule === 'session-idle')
    expect(mine.map((l) => [l.rule, l.subject])).toEqual([['silent-agent', 'agent-a']])
  })
  it('a session whose folder is gone: no incident, and `watchman status` prints its note', async () => {
    const w = world()
    w.session('sess-1', PENDING(join(w.top, 'gone')), 25)
    const p = pass(w)
    await p.run('pass')
    p.out.length = 0
    await p.run('status')
    expect(p.out.join('')).toContain(`watchman: note: session sess-1: its folder ${join(w.top, 'gone')} is gone\n`)
  })
})

describe('DW-9 sizes', () => {
  for (const [file, lines] of [['core/.saen/watchman.mjs', 500], ['core/.saen/watchman-sessions.mjs', 500], ['guard/.saen/session-handoff.mjs', 500]]) {
    it(`${file} stays within ${lines} lines and 40,960 bytes`, () => {
      const text = readFileSync(join(REPO, 'kit', file))
      expect(text.toString('utf8').split('\n').length - 1).toBeLessThanOrEqual(lines)
      expect(text.length).toBeLessThanOrEqual(40960)
    })
  }
})
