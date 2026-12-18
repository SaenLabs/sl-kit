/**
 * process-kit-watchman-ready.test.mjs — story 115.4 (kit 1.9.4): after an epic's Ready record the owner is not asked.
 *
 * DW-1: in a repo with a Ready epic every rule typed `owner` is typed `lead` (decide() with settings.ready, which
 * watchman-ready.mjs withReady gives each repo's settings), except the end list (owner-only, hooks-missing,
 * guard-layer-missing, session-idle); the machine-wide rules are `lead` too. Ready is approvals.mjs gate() answering
 * `approved` for an open epic, asked in a child process that fails closed.
 * DW-2: watchman-install.mjs escalate() never moves a lead entry of such a repo to the owner after 30 minutes and sends
 * no desktop notice for it; the entry is recorded once as an open decision.
 * DW-3: nothing waits for an end-list item: it stays a report, and escalate() returns at once with nothing moved; since
 * the 1.9.5 fix round (security review M2) it counts for the owner's one summary at 30 minutes, Ready or not.
 *
 * Every test runs on temporary folders; the escalate cases use a test system whose notify-send is a fake.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const T0 = Date.UTC(2026, 11, 17, 12, 0, 0)
const MIN = 60_000
const END = ['owner-only', 'hooks-missing', 'guard-layer-missing', 'session-idle']
const MACHINE = ['disk-low', 'memory-pressure', 'timer-node-missing', 'watchman-install-stale']

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix = 'kit-ready-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}
const git = (dir, ...args) => {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
    { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

let R, Ready, W, Checks
beforeAll(async () => {
  R = await import(pathToFileURL(join(CORE, 'watchman-rules.mjs')).href)
  Ready = await import(pathToFileURL(join(CORE, 'watchman-ready.mjs')).href)
  W = await import(pathToFileURL(join(CORE, 'watchman-install.mjs')).href)
  Checks = await import(pathToFileURL(join(CORE, 'watchman-checks.mjs')).href)
})

const levelOf = (rule, settings) => R.decide([{ rule, subject: 's', repo: 'repo-a' }], settings)[0].level

describe('DW-1: owner rows are the lead\'s in a repo with a Ready epic, but the end list', () => {
  it('END_LIST is exactly the four rows that stay the owner\'s, and each is an owner row', () => {
    expect([...R.END_LIST]).toEqual(END)
    for (const id of END) expect(R.RULES.find((row) => row.id === id)?.level, id).toBe('owner')
  })

  it('every owner row not on the end list is lead with ready; the end list stays owner; lead and fixed rows keep their level', () => {
    const ready = { watchman: { fix: 'kit-owned' }, ready: true }
    for (const row of R.RULES) {
      const want = row.level === 'owner' ? (END.includes(row.id) ? 'owner' : 'lead') : R.decide([{ rule: row.id, subject: 's' }], {})[0].level
      expect(levelOf(row.id, ready), row.id).toBe(want)
    }
    for (const id of MACHINE) expect(levelOf(id, ready), id).toBe('lead')
  })

  it('without a Ready epic the table decides as before (ready missing, false or not exactly true)', () => {
    for (const settings of [{}, { ready: false }, { ready: 'yes' }, undefined]) {
      for (const row of R.RULES.filter((one) => one.level === 'owner')) expect(levelOf(row.id, settings), row.id).toBe('owner')
    }
  })

  it('a retyped row keeps its act: a report, never a fix', () => {
    expect(R.decide([{ rule: 'disk-low', subject: 'state folder' }], { ready: true })).toEqual([{ rule: 'disk-low', subject: 'state folder', repo: 'machine', level: 'lead', act: 'report' }])
  })

  it('ready is asked only for an owner row (a getter that counts)', () => {
    let asked = 0
    const settings = Object.defineProperty({}, 'ready', { get: () => (asked += 1, true) })
    for (const rule of ['wait-long', 'dead-lease', 'judge-lead']) R.decide([{ rule, subject: 's' }], settings)
    expect(asked).toBe(0)
    R.decide([{ rule: 'wait-queue', subject: 's' }], settings)
    expect(asked).toBe(1)
  })
})

describe('DW-1: withReady, readyOf and foldersOf (which folder is asked)', () => {
  function world() {
    const state = temp('kit-ready-state-')
    const [a, b, c] = [temp('kit-ready-a-'), temp('kit-ready-b-'), temp('kit-ready-c-')]
    mkdirSync(join(state, 'watchman'), { recursive: true })
    writeFileSync(join(state, 'watchman', 'repos.json'), JSON.stringify({ 'repo-a': [join(a, 'gone'), a], 'repo-c': c }))
    const asked = []
    const check = (top) => (asked.push(top), top === a)
    return { state, a, b, c, asked, check }
  }

  it('maps repo ids, file ids and folders; the first folder that exists is asked; machine is any known repo', () => {
    const w = world()
    const look = Ready.foldersOf(w.state, [['repo-b', w.b]])
    expect(Ready.readyOf('repo-a', look, w.check)).toBe(true)
    expect(w.asked).toEqual([w.a])
    expect(Ready.readyOf('repo-b', look, w.check)).toBe(false)
    expect(Ready.readyOf(Ready.fileId(w.a), look, w.check)).toBe(true) // a guard record's repo is a folder, filed by its id
    expect(Ready.readyOf(w.a, look, w.check)).toBe(true)
    expect(Ready.readyOf('machine', look, w.check)).toBe(true)
    expect(Ready.readyOf(undefined, look, w.check)).toBe(true)
    expect(Ready.readyOf('repo-unknown', look, w.check)).toBe(false)
    expect(Ready.readyOf('repo-c', look, () => { throw new Error('boom') })).toBe(false) // fails closed
  })

  it('withReady gives each repo\'s settings a ready getter that a spread does not copy, asked once a repo', () => {
    const w = world()
    const base = (repo) => ({ watchman: { fix: 'kit-owned' }, of: repo })
    const ctx = { state: w.state, worktrees: new Map([['repo-b', w.b]]), repoSettings: base }
    Ready.withReady(ctx, w.check)
    const wrapped = ctx.repoSettings
    Ready.withReady(ctx, w.check)
    expect(ctx.repoSettings).toBe(wrapped) // never wrapped twice
    const settings = ctx.repoSettings('repo-a')
    expect({ ...settings }).toEqual({ watchman: { fix: 'kit-owned' }, of: 'repo-a' })
    expect(w.asked).toEqual([])
    expect(settings.ready).toBe(true)
    expect(ctx.repoSettings('repo-a').ready).toBe(true)
    expect(ctx.repoSettings('repo-b').ready).toBe(false)
    expect(w.asked).toEqual([w.a, w.b])
    expect(R.decide([{ rule: 'wait-queue', subject: 's', repo: 'repo-a' }], ctx.repoSettings('repo-a'))[0].level).toBe('lead')
    expect(R.decide([{ rule: 'wait-queue', subject: 's', repo: 'repo-b' }], ctx.repoSettings('repo-b'))[0].level).toBe('owner')
  })

  it('watchman-checks.mjs measures() puts the getter on the pass\'s repoSettings, before the incidents are decided', () => {
    const w = world()
    const ctx = { state: w.state, now: T0, snap: { leases: [], queue: [], free: null }, flags: { dryRun: true }, find: () => {},
      io: { readJson: (path, otherwise) => otherwise, writeOwn: () => {}, ownDir: () => null }, repoSettings: () => ({}) }
    Checks.measures(ctx)
    expect(ctx.repoSettings.ready).toBe(true)
    expect(Object.getOwnPropertyDescriptor(ctx.repoSettings('repo-x'), 'ready')?.enumerable).toBe(false)
  })
})

describe('DW-1: the Ready check in a child process, closed on any failure', () => {
  it('readyFolder reads only `ready <n>` with exit 0; anything else is not Ready; one answer a folder', () => {
    const answers = [
      [{ status: 0, stdout: 'ready 115\n' }, true],
      [{ status: 0, stdout: '' }, false],
      [{ status: 1, stdout: 'ready 115\n' }, false],
      [{ status: 0, stdout: 'ready 115\n', error: new Error('ETIMEDOUT') }, false],
      [{ status: null, stdout: 'ready x\n' }, false],
    ]
    for (const [ran, want] of answers) expect(Ready.readyFolder('/x', () => ran, new Map()), JSON.stringify(ran)).toBe(want)
    expect(Ready.readyFolder('/x', () => { throw new Error('spawn failed') }, new Map())).toBe(false)
    const cache = new Map()
    let runs = 0
    const run = (program, args, options) => (runs += 1, expect([program, args.slice(1), options.cwd]).toEqual([process.execPath, ['ready', '/y'], '/y']), { status: 0, stdout: 'ready 9\n' })
    expect([Ready.readyFolder('/y', run, cache), Ready.readyFolder('/y', run, cache), runs]).toEqual([true, true, 1])
  })

  it('the real child: a repo with no default ref prints nothing (not Ready)', () => {
    const top = temp('kit-ready-repo-')
    git(top, 'init', '-q', '-b', 'main')
    git(top, 'commit', '-q', '--allow-empty', '-m', 'first')
    const r = spawnSync(process.execPath, [join(CORE, 'watchman-ready.mjs'), 'ready', top], { cwd: top, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: top, SAEN_STATE_DIR: temp('kit-ready-st-') }, timeout: 60_000 })
    expect([r.status, r.stdout]).toEqual([0, ''])
    expect(Ready.readyFolder(top, undefined, new Map())).toBe(false)
  })

  it('the real child with approvals.mjs missing beside it fails closed: exit 1, nothing printed', () => {
    const here = temp('kit-ready-here-')
    for (const file of ['watchman-ready.mjs', 'opt-in.mjs', 'run-ledger.mjs', 'watchman-rules.mjs']) copyFileSync(join(CORE, file), join(here, file))
    const top = temp('kit-ready-repo2-')
    git(top, 'init', '-q', '-b', 'main')
    const r = spawnSync(process.execPath, [join(here, 'watchman-ready.mjs'), 'ready', top], { cwd: top, encoding: 'utf8', timeout: 60_000 })
    expect([r.status, r.stdout]).toEqual([1, ''])
    const bad = spawnSync(process.execPath, [join(CORE, 'watchman-ready.mjs'), 'ready', 'relative/path'], { cwd: top, encoding: 'utf8', timeout: 60_000 })
    expect([bad.status, bad.stdout]).toEqual([1, ''])
  })

  it('readyEpics asks gate() only for open integration branches and takes only the verdict `approved`', async () => {
    const top = temp('kit-ready-epics-')
    git(top, 'init', '-q', '-b', 'main')
    git(top, 'commit', '-q', '--allow-empty', '-m', 'first')
    const main = git(top, 'rev-parse', 'HEAD')
    git(top, 'branch', 'feature/epic-114-done') // merged: at main's commit
    git(top, 'checkout', '-q', '-b', 'feature/epic-115-open')
    git(top, 'commit', '-q', '--allow-empty', '-m', 'plan')
    git(top, 'checkout', '-q', '-b', 'story/115.4-x')
    git(top, 'commit', '-q', '--allow-empty', '-m', 'story')
    const settings = { on: true, integrationBranch: 'feature/epic-{NN}-{slug}', ref: { commit: main } }
    const asked = []
    const mods = (why, allowed = true, read = settings) => ({
      readSettings: () => read,
      byHand: (sys) => ({ caller: sys.env('CLAUDE_CODE_SESSION_ID') ?? null, find: () => ({ why: 'test' }) }),
      gate: (query, lookup) => (asked.push([query.epic, query.repo, query.transcriptPath, lookup.caller]), { allowed, why }),
    })
    expect(await Ready.readyEpics(top, mods('approved'))).toEqual([115])
    expect(asked).toEqual([[115, top, null, null]]) // the merged epic and the story branch are not asked; no caller session
    for (const [why, allowed] of [['bug lane', true], ['off', true], ['exempt', true], [undefined, false]]) expect(await Ready.readyEpics(top, mods(why, allowed)), String(why)).toEqual([])
    asked.length = 0
    for (const read of [{ error: 'bad' }, { ...settings, on: false }, { ...settings, ref: null }, { ...settings, integrationBranch: 'epic/x' }]) {
      expect(await Ready.readyEpics(top, mods('approved', true, read))).toEqual([])
    }
    expect(asked).toEqual([])
  })
})

/** A test system for escalate: its state and home folders are temporary; notify-send is a fake that is recorded. */
function lab(ready) {
  const l = { state: temp('kit-ready-esc-'), home: temp('kit-ready-home-'), now: T0, sent: [] }
  l.system = {
    ...W.SYSTEM, platform: 'linux', uid: process.getuid(), home: () => l.home, stateDir: () => l.state, now: () => l.now, repo: () => 'repo-a',
    out: () => {}, err: () => {}, which: (name) => (name === 'notify-send' ? '/fake/notify-send' : null),
    run: (file, args) => (l.sent.push(args.at(-1)), { code: 0, text: '' }), defaultSettings: () => null, // watchman.notify: summary
    ...(ready === undefined ? {} : { ready }),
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

describe('DW-2: escalate() in a repo with a Ready epic', () => {
  it('a lead entry 30 minutes old is not moved to the owner and no notice is sent; it is recorded once as an open decision', () => {
    const l = lab((repo) => repo === 'repo-a')
    addIncident(l, { id: 'w-1', time: ago(l, 31) })
    expect(W.escalate(undefined, l.system)).toEqual([])
    expect(W.escalate(undefined, l.system)).toEqual([])
    expect(lines(l).map((one) => one.level)).toEqual(['lead'])
    expect(l.sent).toEqual([])
    expect(decisions(l)).toEqual([{ time: new Date(T0).toISOString(), repo: 'repo-a', id: 'w-1', rule: 'wait-long', state: 'open' }])
  })

  it('a lead entry under 30 minutes old is not recorded yet', () => {
    const l = lab(() => true)
    addIncident(l, { id: 'w-2', time: ago(l, 5) })
    expect(W.escalate(undefined, l.system)).toEqual([])
    expect(decisions(l)).toEqual([])
  })

  it('an open owner entry not on the end list gets a lead line at once (same id), with no notice', () => {
    const l = lab(() => true)
    addIncident(l, { id: 'q-1', level: 'owner', rule: 'wait-queue', time: ago(l, 1) })
    expect(W.escalate(undefined, l.system)).toEqual([])
    expect(lines(l).map(({ id, level, rule, state }) => [id, level, rule, state])).toEqual([['q-1', 'owner', 'wait-queue', 'open'], ['q-1', 'lead', 'wait-queue', 'open']])
    expect(l.sent).toEqual([])
  })

  it('a machine incident is the lead\'s when the check says a known repo is Ready', () => {
    const l = lab((repo) => repo === 'machine')
    addIncident(l, { id: 'd-1', level: 'owner', rule: 'disk-low', time: ago(l, 45) }, 'machine')
    expect(W.escalate(undefined, l.system)).toEqual([])
    expect(lines(l, 'machine').at(-1).level).toBe('lead')
    expect(decisions(l).map((one) => [one.repo, one.id])).toEqual([['machine', 'd-1']])
  })

  it('without a Ready epic, or when the check fails, a lead entry is the lead\'s all the same (story 115.8): no owner line, no notice, one decision', () => {
    for (const ready of [() => false, () => { throw new Error('boom') }, undefined]) {
      const l = lab(ready)
      addIncident(l, { id: 'w-3', time: ago(l, 31) })
      expect(W.escalate(undefined, l.system)).toEqual([])
      expect(lines(l).map((one) => one.level)).toEqual(['lead'])
      expect(l.sent).toHaveLength(0)
      expect(decisions(l).map((one) => [one.repo, one.id])).toEqual([['repo-a', 'w-3']])
    }
  })
})

describe('DW-3: nothing waits for an end-list item', () => {
  // security review M2 (1.9.5 fix round): an end-list entry of a Ready repo stays the owner's and, 30 minutes old, is
  // counted for the one summary, as in any repo; nothing is moved, nothing waits
  it('an end-list entry stays the owner\'s, is counted for the one summary, and escalate returns at once with nothing moved', () => {
    const l = lab(() => true)
    for (const [n, rule] of END.entries()) addIncident(l, { id: `e-${n}`, level: 'owner', rule, time: ago(l, 120) })
    const started = Date.now()
    expect(W.escalate(undefined, l.system)).toEqual(END.map((_, n) => ({ repo: 'repo-a', id: `e-${n}` })))
    expect(Date.now() - started).toBeLessThan(5000)
    expect(lines(l).map((one) => one.level)).toEqual(['owner', 'owner', 'owner', 'owner'])
    expect([l.sent, decisions(l)]).toEqual([['4 items for the owner: node .saen/watchman.mjs status'], []])
    for (const rule of END) expect(R.decide([{ rule, subject: 's' }], { ready: true })[0].act, rule).toBe('report')
  })

  it('security review M2: an unattended Ready repo whose hooks go missing reaches the owner summary at 30 minutes', () => {
    const l = lab((repo) => repo === 'repo-a' || repo === 'machine')
    addIncident(l, { id: 'h-1', level: 'owner', rule: 'hooks-missing', time: ago(l, 10) })
    expect(W.escalate(undefined, l.system)).toEqual([])
    expect(l.sent).toEqual([])
    l.now += 21 * MIN
    expect(W.escalate(undefined, l.system)).toEqual([{ repo: 'repo-a', id: 'h-1' }])
    expect(l.sent).toEqual(['1 items for the owner: node .saen/watchman.mjs status'])
    expect(lines(l).map((one) => one.level)).toEqual(['owner'])
    addIncident(l, { id: 'g-1', level: 'owner', rule: 'guard-layer-missing', time: ago(l, 40) }, 'machine') // Ready in a known repo
    const both = W.escalate(undefined, l.system)
    expect(both).toHaveLength(2)
    expect(both).toEqual(expect.arrayContaining([{ repo: 'repo-a', id: 'h-1' }, { repo: 'machine', id: 'g-1' }]))
    expect(lines(l, 'machine').map((one) => one.level)).toEqual(['owner'])
  })
})
