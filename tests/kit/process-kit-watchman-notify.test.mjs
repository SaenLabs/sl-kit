/**
 * process-kit-watchman-notify.test.mjs — story 115.8 (kit 1.9.5): lead incidents never become owner notices on age,
 * and the owner's notices are one summary.
 *
 * DW-1: watchman-install.mjs escalate() never raises a lead incident to the owner on age, in any repo (no Ready epic
 * here): no owner line, no notice; it is recorded once as an open decision.
 * DW-2: desktop notices only for the end-list kinds, as ONE summary at most once an hour:
 * "<n> items for the owner: node .saen/watchman.mjs status".
 * DW-3: the setting watchman.notify, `summary` (default) or `off`, read by opt-in.mjs with the other watchman keys;
 * `off` sends none.
 * DW-4: give-back, a fix-failed of a give-back, record-wait and wait-queue never notify.
 *
 * The notices are counted by a stub `notify-send` put first on this test process's PATH: the watchman's own SYSTEM
 * finds it (which) and starts it (run), and the stub writes one line a call. Every folder is temporary.
 */
import { describe, it, expect, afterAll, beforeAll, beforeEach } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const FIXTURES = join(__dirname, '..', 'fixtures', 'kit', 'opt-in')
const T0 = Date.UTC(2026, 11, 18, 1, 0, 0)
const MIN = 60_000
const SUMMARY = (n) => `${n} items for the owner: node .saen/watchman.mjs status`

const scratch = []
function temp(prefix = 'kit-notify-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let W, O
const PATH_BEFORE = process.env.PATH
const BIN = temp('kit-notify-bin-')
const COUNT = join(BIN, 'notices.txt')
beforeAll(async () => {
  writeFileSync(join(BIN, 'notify-send'), `#!/bin/sh\nprintf '%s\\n' "$3" >> '${COUNT}'\n`)
  chmodSync(join(BIN, 'notify-send'), 0o755)
  process.env.PATH = `${BIN}${delimiter}${PATH_BEFORE ?? '/usr/bin:/bin'}`
  W = await import(pathToFileURL(join(CORE, 'watchman-install.mjs')).href)
  O = await import(pathToFileURL(join(CORE, 'opt-in.mjs')).href)
})
afterAll(() => {
  process.env.PATH = PATH_BEFORE
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
beforeEach(() => rmSync(COUNT, { force: true }))

/** The notices the stub counted: the text of each. */
const notices = () => (existsSync(COUNT) ? readFileSync(COUNT, 'utf8').split('\n').filter(Boolean) : [])

/** A test system on the watchman's own SYSTEM (its which and run find and start the stub); no repo is Ready. */
function lab(extra = {}) {
  const l = { state: temp('kit-notify-state-'), home: temp('kit-notify-home-'), here: temp('kit-notify-here-'), now: T0 }
  l.system = {
    ...W.SYSTEM, platform: 'linux', uid: process.getuid(), home: () => l.home, stateDir: () => l.state, here: () => l.here,
    now: () => l.now, repo: () => null, out: () => {}, err: () => {}, ready: () => false, ...extra,
  }
  return l
}
function addIncident(l, fields, repo = 'repo-a') {
  mkdirSync(join(l.state, 'incidents'), { recursive: true, mode: 0o700 })
  writeFileSync(join(l.state, 'incidents', `${repo}.jsonl`), `${JSON.stringify({ level: 'lead', rule: 'wait-long', subject: 's', action: 'a', state: 'open', ...fields })}\n`, { flag: 'a', mode: 0o600 })
}
const lines = (l, repo = 'repo-a') => readFileSync(join(l.state, 'incidents', `${repo}.jsonl`), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x))
const decisions = (l) => (existsSync(join(l.state, 'watchman', 'decisions.jsonl')) ? readFileSync(join(l.state, 'watchman', 'decisions.jsonl'), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)) : [])
const ago = (l, minutes) => new Date(l.now - minutes * MIN).toISOString()
/** Passes every 5 minutes for `minutes`, as the timer runs them; returns what each escalate returned. */
function passes(l, minutes, every = 5) {
  const out = []
  for (let t = 0; t <= minutes; t += every) {
    out.push(W.escalate(undefined, l.system))
    l.now += every * MIN
  }
  return out
}

describe('DW-1: a lead incident is never the owner\'s on age, in any repo', () => {
  it('lead incidents of any age, over a night of passes: no owner line, no notice, one decision each once 30 minutes old', () => {
    const l = lab()
    const ages = [5, 30, 31, 120, 600, 1440]
    for (const [n, age] of ages.entries()) addIncident(l, { id: `l-${n}`, rule: ['wait-long', 'idle-wait', 'record-wait'][n % 3], time: ago(l, age) }, n % 2 ? 'repo-b' : 'repo-a')
    const first = W.escalate(undefined, l.system)
    expect(first).toEqual([])
    expect(decisions(l).map((one) => one.id).sort()).toEqual(['l-1', 'l-2', 'l-3', 'l-4', 'l-5'])
    expect(passes(l, 8 * 60).every((got) => got.length === 0)).toBe(true)
    expect(notices()).toEqual([])
    for (const repo of ['repo-a', 'repo-b']) expect(lines(l, repo).every((one) => one.level === 'lead')).toBe(true)
    expect([lines(l, 'repo-a').length, lines(l, 'repo-b').length]).toEqual([3, 3])
    expect(decisions(l).map((one) => one.id).sort()).toEqual(['l-0', 'l-1', 'l-2', 'l-3', 'l-4', 'l-5'])
  })
})

describe('DW-2: one summary notice at most once an hour, for the end list only', () => {
  it('two end-list items: one summary; a third an hour later at the earliest; nothing more while nothing is new', () => {
    const l = lab()
    addIncident(l, { id: 'e-1', level: 'owner', rule: 'hooks-missing', time: ago(l, 45) })
    addIncident(l, { id: 'e-2', level: 'owner', rule: 'session-idle', time: ago(l, 40) }, 'repo-b')
    addIncident(l, { id: 'o-1', level: 'owner', rule: 'disk-low', time: ago(l, 90) }, 'machine')
    expect(W.escalate(undefined, l.system)).toEqual([{ repo: 'repo-a', id: 'e-1' }, { repo: 'repo-b', id: 'e-2' }])
    expect(notices()).toEqual([SUMMARY(2)])
    l.now += 5 * MIN
    passes(l, 15) // to T0 + 25 min
    addIncident(l, { id: 'e-3', level: 'owner', rule: 'owner-only', time: ago(l, 30) })
    passes(l, 30) // to T0 + 60 min: the hour is not over before the last of these
    expect(notices()).toEqual([SUMMARY(2)])
    passes(l, 120) // the hour is over: one summary of the three, then nothing new
    expect(notices()).toEqual([SUMMARY(2), SUMMARY(3)])
    for (const [repo, id] of [['repo-a', 'e-1'], ['repo-b', 'e-2'], ['machine', 'o-1']]) expect(lines(l, repo).find((one) => one.id === id).level).toBe('owner')
  })

  it('an item under 30 minutes old is not counted yet; one that is done drops out and counts again when it opens again', () => {
    const l = lab()
    addIncident(l, { id: 'e-1', level: 'owner', rule: 'guard-layer-missing', time: ago(l, 10) })
    expect(W.escalate(undefined, l.system)).toEqual([])
    expect(notices()).toEqual([])
    l.now += 20 * MIN
    W.escalate(undefined, l.system)
    expect(notices()).toEqual([SUMMARY(1)])
    addIncident(l, { id: 'e-1', level: 'owner', rule: 'guard-layer-missing', time: ago(l, 1), state: 'done' })
    l.now += 2 * 60 * MIN
    W.escalate(undefined, l.system)
    addIncident(l, { id: 'e-1', level: 'owner', rule: 'guard-layer-missing', time: ago(l, 31) })
    W.escalate(undefined, l.system)
    expect(notices()).toEqual([SUMMARY(1), SUMMARY(1)])
  })

  it('the summary text is "<n> items for the owner: node .saen/watchman.mjs status", sent by notify-send with the watchman\'s app name', () => {
    const l = lab()
    const calls = []
    l.system.run = (file, args) => (calls.push([file, ...args]), { code: 0, text: '' })
    for (const [n, rule] of ['owner-only', 'hooks-missing', 'guard-layer-missing', 'session-idle'].entries()) addIncident(l, { id: `e-${n}`, level: 'owner', rule, time: ago(l, 60) })
    W.escalate(undefined, l.system)
    expect(calls).toEqual([[join(BIN, 'notify-send'), '--app-name=saen-watchman', 'saen watchman', '4 items for the owner: node .saen/watchman.mjs status']])
  })
})

describe('DW-3: watchman.notify', () => {
  const endList = (l) => addIncident(l, { id: 'e-1', level: 'owner', rule: 'owner-only', time: ago(l, 60) })

  it('off in the installed copy\'s settings: no notice, however many passes', () => {
    const l = lab()
    writeFileSync(join(l.here, 'settings.json'), `${JSON.stringify({ watchman: { enabled: true, notify: 'off' } })}\n`, { mode: 0o600 })
    endList(l)
    expect(passes(l, 180)[0]).toEqual([{ repo: 'repo-a', id: 'e-1' }])
    expect(notices()).toEqual([])
    expect(lines(l).at(-1).level).toBe('owner')
  })

  it('off in the repo\'s settings at its default ref (a pass not from the installed copy): no notice; summary or not set: one', () => {
    for (const [notify, want] of [['off', 0], ['summary', 1], [undefined, 1]]) {
      rmSync(COUNT, { force: true })
      const l = lab({ cwd: () => '/work/repo-a', defaultSettings: () => ({ ok: true, settings: { watchman: { enabled: true, ...(notify ? { notify } : {}) } } }) })
      endList(l)
      passes(l, 30)
      expect(notices(), String(notify)).toHaveLength(want)
    }
  })

  // security review L5: a branch cannot turn the owner's notice off; only the default branch's settings count
  it('notify off on the branch\'s own HEAD, not on main: the summary is still sent (the default ref is read, not HEAD)', () => {
    rmSync(COUNT, { force: true })
    const base = JSON.parse(readFileSync(join(FIXTURES, 'repo-d.json'), 'utf8'))
    const dir = temp('kit-notify-branch-')
    const env = { PATH: PATH_BEFORE, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'k', GIT_AUTHOR_EMAIL: 'k@example.invalid', GIT_COMMITTER_NAME: 'k', GIT_COMMITTER_EMAIL: 'k@example.invalid' }
    const git = (...args) => { const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env }); if (r.status !== 0) throw new Error(r.stderr) }
    const put = (watchman) => writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ ...base, watchman }))
    git('init', '-q', '-b', 'main')
    mkdirSync(join(dir, '.saen'))
    put({ enabled: true })
    git('add', '-A')
    git('commit', '-q', '-m', 'main')
    git('switch', '-q', '-c', 'story/1.1-quiet')
    put({ enabled: true, notify: 'off' })
    git('commit', '-q', '-am', 'notify off on the branch')
    const l = lab({ cwd: () => dir, settings: (cwd) => O.readCommitSettings('HEAD', cwd) }) // watchman.mjs's SYSTEM.settings
    endList(l)
    passes(l, 30)
    expect(notices()).toHaveLength(1)
  })

  it('opt-in.mjs reads summary and off, calls any other value an error, and leaves it out when not set', () => {
    const base = JSON.parse(readFileSync(join(FIXTURES, 'repo-d.json'), 'utf8'))
    const read = (watchman) => {
      const dir = temp('kit-notify-repo-')
      const git = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, encoding: 'utf8', env: { PATH: PATH_BEFORE, HOME: dir, GIT_CONFIG_NOSYSTEM: '1' } })
      if (git.status !== 0) throw new Error(git.stderr)
      mkdirSync(join(dir, '.saen'))
      writeFileSync(join(dir, '.saen', 'process.json'), JSON.stringify({ ...base, watchman }))
      return O.readWorkTreeSettings(dir)
    }
    expect(read({ enabled: true, notify: 'summary' })).toMatchObject({ ok: true, settings: { watchman: { enabled: true, notify: 'summary' } } })
    expect(read({ notify: 'off' })).toMatchObject({ ok: true, settings: { watchman: { notify: 'off' } } })
    const bad = read({ notify: 'loud' })
    expect(bad.ok).toBe(false)
    expect(bad.errors.join('\n')).toContain('watchman.notify: must be summary or off')
    const unset = read({ enabled: true })
    expect(unset.ok).toBe(true)
    expect('notify' in unset.settings.watchman).toBe(false)
  })
})

describe('DW-4: give-back, fix-failed, record-wait and wait-queue never notify', () => {
  it('each, two hours old, over three hours of passes: no notice; the owner-typed ones stay the owner\'s in status', () => {
    const l = lab()
    addIncident(l, { id: 'g-1', level: 'fixed', rule: 'give-back', subject: 'nothing could be given back', time: ago(l, 120) })
    addIncident(l, { id: 'f-1', level: 'owner', rule: 'fix-failed', subject: 'g-1', time: ago(l, 120) })
    addIncident(l, { id: 'r-1', level: 'lead', rule: 'record-wait', time: ago(l, 120) })
    addIncident(l, { id: 'q-1', level: 'owner', rule: 'wait-queue', time: ago(l, 120) })
    expect(passes(l, 180).every((got) => got.length === 0)).toBe(true)
    expect(notices()).toEqual([])
    expect(lines(l).map(({ id, level }) => [id, level])).toEqual([['g-1', 'fixed'], ['f-1', 'owner'], ['r-1', 'lead'], ['q-1', 'owner']])
    expect(decisions(l).map((one) => one.id)).toEqual(['r-1'])
    const out = []
    W.status({ ...l.system, platform: 'other', out: (line) => out.push(line) })
    expect(out.filter((line) => line.startsWith('watchman: owner: ')).length).toBe(2)
  })
})
