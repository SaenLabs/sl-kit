/**
 * process-kit-watchman.test.mjs — story 106.17: the watchman, `kit/core/.saen/watchman.mjs`.
 *
 * Every test runs main() in this process with a fake system: its own state folder (a new folder under the temporary
 * folder), fake process identities, fake broker modules (snapshot, review, stop, sweep, list, pressure, rebalance),
 * a fake git that answers HEAD's files from a table, a fake node runner, fake browser processes and a fake home with
 * transcript fixtures. No container, no real timer, no real signal. KIT_WATCHMAN_SCRIPT can name another copy.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { cleanup, makeRepo, sync } from '../fixtures/cli/helpers.mjs'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_WATCHMAN_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'watchman.mjs')
const RULES = join(REPO, 'kit', 'core', '.saen', 'watchman-rules.mjs')
const INSTALL = join(REPO, 'kit', 'core', '.saen', 'watchman-install.mjs')
const CHECKS = join(REPO, 'kit', 'core', '.saen', 'watchman-checks.mjs')
const CORE = join(REPO, 'kit', 'core', '.saen')
const FIX = join(REPO, 'tests', 'fixtures', 'kit', 'watchman')
const NOW = Date.parse('2026-12-08T10:00:00Z')
const MIN = 60_000
const GIB = 1024 ** 3
const ME = 4242
const L1 = '11111111-1111-4111-8111-111111111111'
const L2 = '22222222-2222-4222-8222-222222222222'
const W1 = '33333333-3333-4333-8333-333333333333'

const scratch = []
afterAll(() => { cleanup(); for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let W, I
beforeAll(async () => { W = await import(pathToFileURL(SCRIPT).href); I = await import(pathToFileURL(INSTALL).href) })

const lease = (id, extra = {}) => ({ id, pid: 900, bootId: 'boot', start: 's900', class: 'builder', what: 'tests', since: NOW - 5 * MIN, repo: 'app', worktree: '/nowhere/app', cpu: { min: 1, max: 4, grant: 2 }, mem: { min: 1, max: 4, grant: 2 }, ...extra })
/** 114.2: a capped nightly run above its minimum, the lease a give-back can lower for a waiting builder. */
const LOWERABLE = lease(L2, { class: 'nightly', scope: `app.slice/saen-${L2}.scope` })

/** A test world. o: settings, leases, queue, review actions, pool, sweep actions, psi, disk, processes, git files, ... */
function world(o = {}) {
  const state = temp('kit-watchman-state-')
  const home = temp('kit-watchman-home-')
  const w = { state, home, out: [], err: [], calls: [], unlinks: [], git: [], node: [], nodeAt: [], tails: [], live: new Set([ME, 900, ...(o.live ?? [])]), now: o.now ?? NOW }
  const settings = { watchman: { enabled: true, fix: o.fix ?? 'kit-owned' }, broker: {}, commands: {}, ...(o.settings ?? {}) }
  const snap = { leases: o.leases ?? [], queue: o.queue ?? [], free: o.free ?? { cpu: 0, mem: 0 }, caps: { on: o.capsOn === true } }
  w.snap = snap
  const mods = {
    'broker.mjs': { snapshot: () => snap },
    'broker-log.mjs': { log: () => {}, history: () => o.events ?? [], expected: (what) => o.expected?.[what] ?? null, givebacks: () => {} },
    'broker-idle.mjs': { review: (snap, s) => (o.reviewOf ? o.reviewOf(snap, s) : o.review ?? []), stop: async (l) => (w.calls.push(['stop', l.id]), o.stopResult ?? { stopped: true }) },
    'broker-stacks.mjs': { sweep: async () => (w.calls.push(['sweep']), o.sweep ?? []), list: () => o.pool ?? [] },
    'broker-psi.mjs': { pressure: () => o.psi ?? { avg10: 0, ok: true } },
    'broker-caps.mjs': { rebalance: () => (w.calls.push(['rebalance']), o.rebalance ?? []), settle: () => {} },
    'broker-names.mjs': { withLock: async (dir, me, sys, alive, work) => (w.calls.push(['lock', dir]), work()), canTake: () => ({ ok: true }) },
    'broker-status.mjs': { waitReason: () => o.reason ?? '2 CPUs / 0 GB short' },
    ...(o.install ? { 'watchman-install.mjs': o.install } : {}),
    ...(o.mods ?? {}), // 113.5: a fuller broker-caps.mjs, batch-records.mjs, check-records.mjs
  }
  w.system = {
    here: () => o.here ?? '/nowhere/copy', platform: o.platform ?? 'linux', pid: ME, uid: process.getuid(), cwd: () => '/nowhere/app', home: () => home, stateDir: () => state,
    wall: () => w.now, out: (t) => w.out.push(t), err: (t) => w.err.push(t),
    identity: (pid) => (w.live.has(pid) ? { is: 'running', pid, bootId: 'boot', start: `s${pid}` } : { is: 'gone' }),
    exists: (p) => (o.folders ?? []).includes(p) || existsSync(p),
    lstat: (p) => { try { return statSync(p) } catch { return undefined } },
    unlink: (p) => { w.unlinks.push(p); rmSync(p) },
    settings: (cwd) => { w.calls.push(['settings', cwd]); return o.settingsRead ?? { ok: true, settings: o.repoSettings?.[cwd] ?? settings } },
    git: (top, args) => {
      w.git.push(args)
      if (!['rev-parse', 'cat-file', 'ls-tree'].includes(args[0])) throw new Error('a git that writes')
      if (args[0] === 'rev-parse') return { ok: false, text: '' }
      const text = o.files?.[top]?.[args[2].slice('HEAD:'.length)]
      return text === undefined ? { ok: false, text: '' } : { ok: true, text }
    },
    node: (script, args, cwd) => (w.node.push([script, ...args]), w.nodeAt.push(cwd), { status: o.nodeStatus?.[script.split('/').pop()] ?? 0 }),
    module: (name) => (w.calls.push(['module', name]), Promise.resolve(mods[name] ?? null)),
    memory: () => ({ total: 64 * GIB, available: (o.availableGb ?? 4) * GIB }),
    disk: () => o.disk ?? { free: 500 * GIB, total: 1000 * GIB },
    processes: () => o.processes ?? [],
    tail: (p, max) => { w.tails.push(p); try { return readFileSync(p, 'utf8').slice(-max) } catch { return null } },
    ...(o.system ?? {}), // 113.5: start, judge, git, loadavg of a test; no test starts a real process or agent
  }
  w.run = (...args) => W.main(args, w.system)
  w.text = () => w.out.join('')
  w.incidents = (repo = 'app') => { try { return readFileSync(join(state, 'incidents', `${repo}.jsonl`), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
  w.rules = (repo = 'app') => w.incidents(repo).map((l) => [l.rule, l.level, l.state])
  return w
}
const leaseFile = (w, name, value) => { mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 }); writeFileSync(join(w.state, 'leases', name), JSON.stringify(value), { mode: 0o600 }) }

describe('DW-1 commands', () => {
  it('pass with watchman.enabled not true: exit 0, the off line, nothing else read', async () => {
    const w = world({ settingsRead: { ok: true, settings: { watchman: { enabled: false } } } })
    expect(await w.run('pass')).toBe(0)
    expect(w.text()).toBe('watchman: off in this repo (watchman.enabled)\n')
    expect(w.calls.map((c) => c[0])).toEqual(['settings'])
    expect(existsSync(join(w.state, 'watchman'))).toBe(false)
  })
  for (const command of [['install'], ['uninstall'], ['ack', 'disk-low-abc'], ['status']]) {
    it(`${command[0]} without watchman-install.mjs: exit 2 with the needs line`, async () => {
      const w = world()
      expect(await w.run(...command)).toBe(2)
      expect(w.err.join('')).toContain(`watchman: ${command[0]} needs .saen/watchman-install.mjs`)
    })
  }
  it('ack, install, uninstall and status call watchman-install.mjs (R16)', async () => {
    const seen = []
    const install = { ack: (id, sys) => (seen.push(['ack', id, sys !== undefined]), 0), install: (s) => (seen.push(['install', s.watchman.enabled]), 0), uninstall: () => (seen.push(['uninstall']), 0), timerState: () => ({ installed: true, everyMin: 10, linger: true, lastRun: null }) }
    const w = world({ install })
    expect(await w.run('ack', 'disk-low-abc')).toBe(0)
    expect(await w.run('install')).toBe(0)
    expect(await w.run('uninstall')).toBe(0)
    expect(await w.run('status')).toBe(0)
    expect(seen).toEqual([['ack', 'disk-low-abc', true], ['install', true], ['uninstall']])
    expect(w.text()).toContain('watchman: timer installed, every 10 min, linger on, last run never')
  })
  it('a pass ends with escalate(incidents, system) when the file is there', async () => {
    const got = []
    const w = world({ install: { SYSTEM: I.SYSTEM, escalate: (list, sys) => got.push([list, sys]) }, disk: { free: 1 * GIB, total: 100 * GIB } })
    expect(await w.run('pass')).toBe(0)
    expect(got).toHaveLength(1)
    expect(got[0][0].map((one) => one.rule)).toEqual(['disk-low'])
    for (const key of ['execPath', 'run', 'user', 'which', 'repo']) expect(typeof got[0][1][key], key).toBe('function') // R54 D1
    expect(got[0][1].stateDir()).toBe(w.state)
  })
  it('bad arguments exit 2; another system exits 3', async () => {
    expect(await world().run('pass', '--now')).toBe(2)
    expect(await world().run('ack', 'BAD ID')).toBe(2)
    expect(await world({ platform: 'win32' }).run('pass')).toBe(3)
  })
  it('exports repoId (R40)', () => expect(W.repoId(REPO)).toMatch(/^[A-Za-z0-9._-]+$/))
})

describe('DW-2 one pass at a time', () => {
  it('a live holder: exit 0 with the running line', async () => {
    const w = world({ live: [777] })
    mkdirSync(join(w.state, 'watchman'), { recursive: true, mode: 0o700 })
    writeFileSync(join(w.state, 'watchman', 'pass.lock'), JSON.stringify({ pid: 777, bootId: 'boot', start: 's777' }))
    expect(await w.run('pass')).toBe(0)
    expect(w.text()).toBe('watchman: a pass is running (pid 777)\n')
  })
  it('a dead holder (or a reused pid): taken over, and the lock is gone after the pass', async () => {
    const w = world({ live: [777] })
    mkdirSync(join(w.state, 'watchman'), { recursive: true, mode: 0o700 })
    writeFileSync(join(w.state, 'watchman', 'pass.lock'), JSON.stringify({ pid: 777, bootId: 'other-boot', start: 's777' }))
    expect(await w.run('pass')).toBe(0)
    expect(w.text()).not.toContain('a pass is running')
    expect(existsSync(join(w.state, 'watchman', 'pass.lock'))).toBe(false)
    expect(existsSync(join(w.state, 'watchman', 'last-pass'))).toBe(true)
  })
  it('two passes started at the same instant: one runs, one exits 0 (break-it)', async () => {
    const w = world()
    const codes = await Promise.all([w.run('pass'), w.run('pass')])
    expect(codes).toEqual([0, 0])
    expect(w.out.filter((t) => t.includes('a pass is running'))).toHaveLength(1)
  })
})

describe('DW-3 the checks', () => {
  it('dead lease and wait files are removed under leases/.lock; a reused pid is never signalled (break-it)', async () => {
    const w = world({ live: [901] })
    leaseFile(w, `${L1}.json`, lease(L1, { pid: 901, start: 'old-start' })) // pid 901 runs, but is another process now
    leaseFile(w, `${W1}.wait`, { ...lease(W1, { pid: 902 }) })
    leaseFile(w, `${L2}.json`, lease(L2)) // alive
    expect(await w.run('pass')).toBe(0)
    expect(readdirSync(join(w.state, 'leases')).sort()).toEqual([`${L2}.json`])
    expect(w.calls.filter((c) => c[0] === 'lock')).toHaveLength(2)
    expect(w.rules()).toEqual([['dead-lease', 'fixed', 'done'], ['dead-lease', 'fixed', 'done']])
    expect(w.calls.some((c) => c[0] === 'stop')).toBe(false)
  })
  it('a wait over 10 minutes is a lead incident to its repo, with its reason', async () => {
    const w = world({ queue: [{ ...lease(W1, { repo: 'other' }), arrival: NOW - 12 * MIN }], reason: 'stack: 2 of 2 busy' })
    await w.run('pass')
    const line = w.incidents('other').find((l) => l.rule === 'wait-long')
    expect(line).toMatchObject({ level: 'lead', state: 'open', subject: W1 })
    expect(line.action).toContain('waits 12 min: stack: 2 of 2 busy')
  })
  it('a run past 1.5 x expectedS: lead with progress; a final with none goes to the owner', async () => {
    const w = world({ leases: [lease(L1, { since: NOW - 40 * MIN, expectedS: 600 }), lease(L2, { class: 'final', since: NOW - 40 * MIN, expectedS: 600 })] })
    mkdirSync(join(w.state, 'progress'), { recursive: true })
    writeFileSync(join(w.state, 'progress', `${L1}.txt`), 'step 3')
    utimesSync(join(w.state, 'progress', `${L1}.txt`), new Date(NOW - MIN), new Date(NOW - MIN))
    await w.run('pass')
    expect(w.rules()).toEqual([['run-overtime', 'lead', 'open'], ['final-stuck', 'owner', 'open']])
  })
  it('review(): report -> idle-holder, stop -> rule6-stop by stop(), wall -> wall', async () => {
    const w = world({ leases: [lease(L1), lease(L2, { repo: 'b' })], review: [{ lease: L1, act: 'stop', why: 'idle 31 min' }, { lease: L2, act: 'report', why: 'idle 16 min' }, { lease: L2, act: 'wall', why: 'past' }] })
    await w.run('pass')
    expect(w.calls.filter((c) => c[0] === 'stop')).toEqual([['stop', L1]])
    expect(w.rules()).toEqual([['rule6-stop', 'fixed', 'done']])
    expect(w.rules('b')).toEqual([['idle-holder', 'lead', 'open'], ['wall', 'lead', 'open']])
  })
  it('a lease its own run stopped already (R47) is not stopped a second time', async () => {
    const w = world({ leases: [lease(L1)], review: [{ lease: L1, act: 'stop', why: 'idle 31 min' }] })
    mkdirSync(join(w.state, 'idle'), { recursive: true })
    writeFileSync(join(w.state, 'idle', `${L1}.stopped`), '{}')
    await w.run('pass')
    expect(w.calls.some((c) => c[0] === 'stop')).toBe(false)
  })
  it('sweep() runs once; its actions are fixed incidents', async () => {
    const w = world({ sweep: [{ stack: 2, repo: 'app', act: 'stop', why: 'idle 25 min' }, { stack: 3, repo: 'app', act: 'free', why: 'lease x ended' }] })
    await w.run('pass')
    expect(w.calls.filter((c) => c[0] === 'sweep')).toHaveLength(1)
    expect(w.rules()).toEqual([['stack-idle', 'fixed', 'done'], ['stack-orphaned', 'fixed', 'done']])
  })
  it('memory pressure over broker.psi.disturbAvg10 and low disk go to the owner', async () => {
    const w = world({ psi: { avg10: 31, ok: true }, disk: { free: 9 * GIB, total: 1000 * GIB }, settings: { watchman: { enabled: true }, broker: { psi: { disturbAvg10: 25 } } } })
    await w.run('pass')
    expect(w.rules('machine')).toEqual([['memory-pressure', 'owner', 'open'], ['disk-low', 'owner', 'open']])
  })
  it('PR-B M6: leftover-browser flags only this user\'s browsers whose SAEN_LEASE names no live lease, as one machine incident with a count', async () => {
    const uid = process.getuid()
    const processes = [
      { pid: 5001, name: 'firefox', ageS: 7200, uid, lease: null }, // the owner's desktop browser
      { pid: 5005, name: 'chrome_crashpad', ageS: 60_000, uid, lease: null }, // a desktop app's helper
      { pid: 5002, name: 'chrome', ageS: 7200, uid, lease: L1 }, // in a live lease
      { pid: 5003, name: 'headless_shell', ageS: 120, uid, lease: L2 }, // young
      { pid: 5006, name: 'chrome', ageS: 7200, uid: uid + 1, lease: L2 }, // another user's
      { pid: 5007, name: 'chromium', ageS: 900, uid, lease: L2 }, // its lease ended
      { pid: 5008, name: 'headless_shell', ageS: 900, uid, lease: L2 },
    ]
    const w = world({ leases: [lease(L1, { pgid: 900 })], processes })
    await w.run('pass')
    const lines = w.incidents('machine')
    expect(lines.map((l) => [l.rule, l.level, l.state])).toEqual([['leftover-browser', 'lead', 'open']])
    expect(lines[0].action).toBe('2 browser processes of ended leases, over 10 min old')
    expect(w.calls.some((c) => c[0] === 'stop')).toBe(false)
    const desktop = world({ processes: processes.slice(0, 2) })
    await desktop.run('pass')
    expect(desktop.incidents('machine')).toEqual([])
  })
  it('a silent agent transcript of a known repo is found; a repo outside the lease history is never opened (R24)', async () => {
    const w = world({ leases: [lease(L1, { worktree: '/work/app' })] })
    const known = join(w.home, '.claude', 'projects', '-work-app', 'session-1', 'subagents')
    const other = join(w.home, '.claude', 'projects', '-work-secret')
    mkdirSync(known, { recursive: true })
    mkdirSync(other, { recursive: true })
    const old = new Date(NOW - 20 * MIN)
    for (const [dir, name, fixture] of [[known, 'agent-a.jsonl', 'silent.jsonl'], [known, 'agent-b.jsonl', 'answered.jsonl'], [known, 'agent-c.jsonl', 'not-json.jsonl'], [other, 'agent-x.jsonl', 'silent.jsonl']]) {
      writeFileSync(join(dir, name), readFileSync(join(FIX, fixture)))
      utimesSync(join(dir, name), old, old)
    }
    await w.run('pass')
    expect(w.incidents().filter((l) => l.rule === 'silent-agent').map((l) => l.subject)).toEqual(['agent-a'])
    expect(w.tails.some((p) => p.includes('-work-secret'))).toBe(false)
    expect(w.tails.filter((p) => p.includes('-work-app'))).toHaveLength(3)
  })
  it('a malformed events.jsonl line, a missing incidents folder: skipped, the pass goes on (break-it)', async () => {
    const w = world({ events: [null, 'x', { repo: 'app' }], disk: { free: 1 * GIB, total: 10 * GIB } })
    expect(await w.run('pass')).toBe(0)
    expect(w.rules('machine')).toEqual([['disk-low', 'owner', 'open']])
  })
})

describe('DW-4 the daily drift', () => {
  const TOP = '/work/app'
  const goodHooks = readFileSync(join(FIX, 'hooks.json'), 'utf8')
  const files = (extra = {}) => ({ [TOP]: {
    '.saen/process.json': JSON.stringify({ layers: ['core', 'guard'] }), '.saen/process-kit.lock.json': JSON.stringify({ kitVersion: '1.7.0' }),
    '.saen/process-kit-check.mjs': '//', '.claude/settings.json': JSON.stringify({ hooks: JSON.parse(goodHooks) }), 'package.json': JSON.stringify({ scripts: { test: 'vitest' } }),
    'scripts/a.mjs': '//', ...extra,
  } })
  const repoSettings = (over = {}) => ({ [TOP]: { watchman: { enabled: true }, broker: { commands: [{ pattern: 'vitest' }] }, commands: { verifyCommit: 'npm run test && node scripts/a.mjs' }, ...over } })
  const drifted = (o) => world({ leases: [lease(L1, { worktree: TOP })], folders: [TOP], ...o })

  it('a clean repo has no drift incident, and the date is kept: a second pass the same day reads nothing', async () => {
    const w = drifted({ files: files(), repoSettings: repoSettings() })
    await w.run('pass')
    expect(w.incidents()).toEqual([])
    expect(JSON.parse(readFileSync(join(w.state, 'watchman', 'drift.json'), 'utf8'))).toEqual({ app: '2026-12-08' })
    const before = w.git.length
    await w.run('pass')
    expect(w.git.slice(before).filter((a) => a[0] === 'cat-file')).toEqual([])
  })
  it('each lead finding: kit check, commands empty, a missing file and script, a failing doctor', async () => {
    const w = drifted({
      files: files(), nodeStatus: { 'process-kit-check.mjs': 1, 'stack-doctor.mjs': 1 }, pool: [{ stack: 4, repo: 'app', state: 'free', idleMin: 3 }],
      repoSettings: repoSettings({ broker: { commands: [] }, commands: { verifyCommit: 'node scripts/gone.mjs', lint: 'npm run lint', stackDoctor: 'x' } }),
    })
    await w.run('pass')
    expect(w.incidents().map((l) => [l.rule, l.level, l.subject])).toEqual([
      ['drift-kit-check', 'lead', 'process-kit-check'], ['drift-commands-empty', 'lead', 'broker.commands'],
      ['drift-command-missing', 'lead', 'commands.verifyCommit'], ['drift-command-missing', 'lead', 'commands.lint'], ['doctor-failed', 'lead', 'stack 4'],
    ])
    expect(w.node.find((n) => n[0].endsWith('stack-doctor.mjs'))).toEqual(['/nowhere/copy/stack-doctor.mjs', '--stack', '4'])
  })
  it('a kit version behind the newest seen on this machine is a lead incident', async () => {
    const w = world({ leases: [lease(L1, { worktree: TOP }), lease(L2, { repo: 'b', worktree: '/work/b' })], folders: [TOP, '/work/b'],
      files: { ...files(), ...{ '/work/b': { ...files()[TOP], '.saen/process-kit.lock.json': JSON.stringify({ kitVersion: '1.8.0' }) } } },
      repoSettings: { ...repoSettings(), '/work/b': repoSettings()[TOP] } })
    await w.run('pass')
    expect(w.rules()).toEqual([['drift-kit-behind', 'lead', 'open']])
    expect(w.rules('b')).toEqual([])
  })
  it('owner: no guard layer, missing hook entries (one incident naming the events), guard overrides (the count only)', async () => {
    const hooks = JSON.parse(goodHooks)
    delete hooks.Stop
    delete hooks.SessionEnd
    // 112.6 DW-7: hooks-missing reads the work tree through hooks.mjs, so this repo is a real folder
    const real = temp('kit-watchman-top-')
    mkdirSync(join(real, '.saen')), mkdirSync(join(real, '.claude'))
    writeFileSync(join(real, '.saen', 'process-kit.lock.json'), JSON.stringify({ files: Object.fromEntries(['command-guard', 'session-guard', 'agent-runs'].map((n) => [`.saen/${n}.mjs`, 'x'])) }))
    writeFileSync(join(real, '.claude', 'settings.json'), JSON.stringify({ hooks }))
    const all = files({ '.saen/process.json': JSON.stringify({ layers: ['core'] }) })
    const w = world({ leases: [lease(L1, { worktree: real })], folders: [real], files: { [real]: all[TOP] }, repoSettings: { [real]: repoSettings()[TOP] } })
    writeFileSync(join(w.state, 'guard-overrides.jsonl'), [
      { time: new Date(NOW - MIN).toISOString(), repo: 'app', pattern: 'p', reason: 'r' }, { time: new Date(NOW - 2 * MIN).toISOString(), repo: 'app' },
      { time: new Date(NOW - 2 * 24 * 60 * MIN).toISOString(), repo: 'app' }, { time: new Date(NOW).toISOString(), repo: 'other' }, 'bad',
    ].map((l) => JSON.stringify(l)).join('\n'))
    await w.run('pass')
    const lines = w.incidents()
    expect(lines.map((l) => [l.rule, l.level])).toEqual([['guard-layer-missing', 'owner'], ['hooks-missing', 'owner'], ['guard-overrides', 'owner']])
    expect(lines[1].action).toBe('missing: Stop, SessionEnd')
    expect(lines[2].action).toBe('2 in 24 h')
  })
  it('a repo with watchman.enabled off at HEAD has no drift check', async () => {
    const w = drifted({ files: files({ '.saen/process.json': '{}' }), repoSettings: repoSettings({ watchman: { enabled: false } }) })
    await w.run('pass')
    expect(w.incidents()).toEqual([])
    expect(w.node).toEqual([])
  })
  it('a repo folder that no longer exists: its drift is skipped with one line (break-it)', async () => {
    const w = world({ leases: [lease(L1, { worktree: '/gone/app' })] })
    await w.run('pass')
    expect(w.err.filter((t) => t.includes('drift check is skipped'))).toEqual(['watchman: app: no folder of it is here; its drift check is skipped\n'])
    expect(w.calls.filter((c) => c[0] === 'sweep')).toHaveLength(1) // sweep() sees its stacks as orphaned
  })
})

describe('DW-6 the ladder in a pass', () => {
  const waiting = (o) => world({ queue: [{ ...lease(W1), arrival: NOW - 15 * MIN, needs: o.needs }], ...o })
  it('start a stack: sweep() for a stack wait with room, in a repo with a pool (113.5: commands.stackUp)', async () => {
    const w = waiting({ needs: ['stack'], availableGb: 20, sweep: [{ stack: 1, repo: 'app', act: 'start', why: 'waits for a stack' }], settings: { commands: { stackUp: 'x' } } })
    await w.run('pass')
    expect(w.rules().map((r) => r[0])).toEqual(['stack-start', 'wait-long', 'stack-start', 'stack-wait']) // 113.5 measures the stack wait too
  })
  it('give-back when caps are on, under leases/.lock', async () => {
    const w = waiting({ capsOn: true, rebalance: [{ lease: lease(L1), cpu: -1, mem: 0, for: {} }], leases: [LOWERABLE] }) // 114.2: a lease it can lower
    mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
    await w.run('pass')
    expect(w.calls.filter((c) => c[0] === 'rebalance' || c[0] === 'lock').map((c) => c[0])).toEqual(['lock', 'rebalance'])
    expect(w.rules()).toContainEqual(['give-back', 'fixed', 'done'])
  })
  it('tell the owner with a queue estimate, at least when one time is unknown', async () => {
    const w = world({ leases: [lease(L1, { expectedS: 900, since: NOW - 5 * MIN }), lease(L2)], queue: [{ ...lease(W1), arrival: NOW - 15 * MIN }] })
    await w.run('pass')
    const line = w.incidents().find((l) => l.rule === 'wait-queue')
    expect(line).toMatchObject({ level: 'owner' })
    expect(line.action).toContain('queue at least ~10 min')
  })
})

describe('DW-7 incidents and output', () => {
  it('mode 0600, ISO time, ids only on stdout; a repeat pass adds nothing; a cleared symptom is done', async () => {
    const o = { disk: { free: 1 * GIB, total: 100 * GIB } }
    const w = world(o)
    await w.run('pass')
    const file = join(w.state, 'incidents', 'machine.jsonl')
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const [line] = w.incidents('machine')
    expect(line.time).toBe('2026-12-08T10:00:00.000Z')
    expect(w.text()).toBe(`watchman: opened owner disk-low machine ${line.id}\n`)
    await w.run('pass')
    expect(w.incidents('machine')).toHaveLength(1)
    w.system.disk = () => ({ free: 500 * GIB, total: 1000 * GIB })
    await w.run('pass')
    expect(w.incidents('machine').map((l) => l.state)).toEqual(['open', 'done'])
  })
  it('a lease what with control characters and 10 KB: stored and printed escaped, cut to 200 (break-it)', async () => {
    const what = `x\u001b]0;pwn\u0007${'y'.repeat(10_240)}`
    const w = world({ leases: [lease(L1, { what })], review: [{ lease: L1, act: 'report', why: 'idle 16 min' }], install: { timerState: () => ({ installed: false }) } })
    await w.run('pass')
    const [line] = w.incidents()
    expect(line.action.length).toBe(200)
    expect(/[\u0000-\u001f]/.test(line.action)).toBe(false)
    expect(w.text()).not.toContain('yyy')
    w.out.length = 0
    await w.run('status')
    expect(w.text()).toContain('x\\x1b]0;pwn\\x07yyy')
    expect(/[\u0000-\u0009\u000b-\u001f]/.test(w.text())).toBe(false)
  })
  it('--dry-run prints what it would do and changes nothing', async () => {
    const w = world({ disk: { free: 1 * GIB, total: 100 * GIB }, sweep: [{ stack: 1, repo: 'app', act: 'stop', why: 'idle 30 min' }], pool: [{ stack: 1, repo: 'app', state: 'free', idleMin: 30 }] })
    leaseFile(w, `${L1}.json`, lease(L1, { pid: 31337 })) // its process is gone
    const before = readdirSync(w.state).sort()
    expect(await w.run('pass', '--dry-run')).toBe(0)
    expect(readdirSync(w.state).sort()).toEqual(before)
    expect(existsSync(join(w.state, 'leases', `${L1}.json`))).toBe(true)
    expect(w.calls.some((c) => c[0] === 'sweep' || c[0] === 'lock')).toBe(false)
    expect(w.text()).toContain('watchman: would fix fixed dead-lease app ')
    expect(w.text()).toContain('watchman: would fix fixed stack-idle app ')
    expect(w.text()).toContain('watchman: would report owner disk-low machine ')
  })
})

describe('DW-8 the never list', () => {
  it('a forged review() stop for a final or release lease is refused and logged; an owner incident; never a stop (break-it: idle 2 h)', async () => {
    const w = world({ leases: [lease(L1, { class: 'final' }), lease(L2, { class: 'release' })], review: [{ lease: L1, act: 'stop', why: 'idle 120 min' }, { lease: L2, act: 'stop', why: 'idle 120 min' }], fix: 'all' })
    await w.run('pass')
    expect(w.calls.some((c) => c[0] === 'stop')).toBe(false)
    expect(w.err.filter((t) => t.includes('refused: a final run is never stopped'))).toHaveLength(1)
    expect(w.rules()).toEqual([['final-stuck', 'owner', 'open'], ['final-stuck', 'owner', 'open']])
  })
  it('a busy pass removes only its own files and dead lease files, runs only reading git, changes no repo file', async () => {
    const repo = temp('kit-watchman-repo-')
    writeFileSync(join(repo, 'file.txt'), 'keep')
    const w = world({ leases: [lease(L1, { worktree: repo })], folders: [repo], files: { [repo]: { '.saen/process.json': '{"layers":["core"]}' } }, repoSettings: { [repo]: { watchman: { enabled: true }, commands: {} } } })
    leaseFile(w, `${L2}.json`, lease(L2, { pid: 31337 }))
    await w.run('pass')
    expect(w.unlinks.every((p) => p === join(w.state, 'leases', `${L2}.json`) || p.startsWith(join(w.state, 'watchman') + sep))).toBe(true)
    expect(w.git.every((a) => ['rev-parse', 'cat-file', 'ls-tree'].includes(a[0]))).toBe(true)
    expect(readdirSync(repo)).toEqual(['file.txt'])
    expect(readFileSync(join(repo, 'file.txt'), 'utf8')).toBe('keep')
  })
  it('the real git helper refuses a command that writes', () => {
    expect(() => W.SYSTEM.git(REPO, ['commit', '-m', 'x'])).toThrow(/not a command the watchman may run/)
    expect(() => W.SYSTEM.git(REPO, ['push'])).toThrow()
  })
  it('the source starts no claude process and chooses no process by its name for a signal', () => {
    for (const file of [SCRIPT, RULES, CHECKS]) {
      const text = readFileSync(file, 'utf8')
      expect(text).not.toMatch(/\b(pkill|killall)\b/)
      expect(text).not.toMatch(/(spawn|spawnSync|exec|execFile|execSync|fork|start)\(\s*['"`]claude/)
      expect(text).not.toMatch(/\.signal\(|process\.kill\(/)
      for (const line of text.split('\n')) if (/\bkill\b/i.test(line)) expect(line).not.toMatch(/chrome|chromium|headless_shell|firefox/)
    }
  })
})

describe('DW-9 size', () => {
  for (const file of [SCRIPT, RULES, CHECKS, INSTALL]) {
    it(`${file.split(sep).pop()} is at most 500 lines and 40,960 bytes`, () => {
      const text = readFileSync(file)
      expect(text.length).toBeLessThanOrEqual(40_960)
      expect(text.toString().split('\n').length).toBeLessThanOrEqual(500)
    })
  }
})

describe('DW-10 watchman.fix in a pass', () => {
  const run = async (fix) => {
    const w = world({ fix, leases: [lease(L1)], review: [{ lease: L1, act: 'stop', why: 'idle 31 min' }], pool: [{ stack: 2, repo: 'app', state: 'free', idleMin: 40 }], sweep: [{ stack: 2, repo: 'app', act: 'stop', why: 'idle 40 min' }] })
    leaseFile(w, `${L2}.json`, lease(L2, { pid: 31337 }))
    await w.run('pass')
    return { w, done: w.calls.filter((c) => ['stop', 'sweep'].includes(c[0])).map((c) => c[0]).sort(), file: existsSync(join(w.state, 'leases', `${L2}.json`)), rules: w.rules() }
  }
  it('kit-owned and all act on the kit-owned rows', async () => {
    for (const fix of ['kit-owned', 'all']) {
      const got = await run(fix)
      expect(got.done).toEqual(['stop', 'sweep'])
      expect(got.file).toBe(false)
      expect(got.rules.every((r) => r[1] === 'fixed')).toBe(true)
    }
  })
  it('off: every action is a report at level lead; the dead lease file stays (break-it)', async () => {
    const got = await run('off')
    expect(got.done).toEqual([])
    expect(got.file).toBe(true)
    expect(got.rules.map((r) => r[0]).sort()).toEqual(['dead-lease', 'rule6-stop', 'stack-idle'])
    expect(got.rules.every((r) => r[1] === 'lead' && r[2] === 'open')).toBe(true)
  })
})

describe('DW-11 hooks --print', () => {
  it('prints the six hook entries as JSON, exactly the fixture, and changes nothing', async () => {
    const w = world()
    expect(await w.run('hooks', '--print')).toBe(0)
    expect(JSON.parse(w.text())).toEqual(JSON.parse(readFileSync(join(FIX, 'hooks.json'), 'utf8')))
    expect(Object.keys(JSON.parse(w.text()))).toEqual(['PreToolUse', 'UserPromptSubmit', 'Stop', 'SessionStart', 'SubagentStop', 'SessionEnd'])
    expect(readdirSync(w.state)).toEqual([])
  })
})

describe('R54 D2: the timer pass reads the installed settings, never the working folder', () => {
  const copyDir = (settings, mode = 0o600) => {
    const here = temp('kit-watchman-copy-')
    for (const file of I.COPIES) copyFileSync(join(CORE, file), join(here, file))
    if (settings !== undefined) (writeFileSync(join(here, 'settings.json'), JSON.stringify(settings), { mode }), chmodSync(join(here, 'settings.json'), mode))
    return here
  }
  const ON = { watchman: { enabled: true, fix: 'kit-owned' }, broker: {}, commands: {} }
  it('pass --installed reads <copy>/settings.json and not HEAD of the working folder', async () => {
    const w = world({ here: copyDir(ON), install: I, disk: { free: 1 * GIB, total: 100 * GIB } })
    w.system.which = () => null
    expect(await w.run('pass', '--installed')).toBe(0)
    expect(w.calls.filter((c) => c[0] === 'settings')).toEqual([])
    expect(w.rules('machine')).toEqual([['disk-low', 'owner', 'open']])
  })
  it('pass --installed with watchman.enabled off in the file: the off line', async () => {
    const w = world({ here: copyDir({ watchman: { enabled: false } }), install: I })
    expect(await w.run('pass', '--installed')).toBe(0)
    expect(w.text()).toBe('watchman: off in this repo (watchman.enabled)\n')
  })
  it('break-it: a missing file, or one others can read: exit 3, one line, nothing done', async () => {
    for (const here of [copyDir(undefined), copyDir(ON, 0o644)]) {
      const w = world({ here, install: I })
      expect(await w.run('pass', '--installed')).toBe(3)
      expect(w.err).toHaveLength(1)
      expect(w.err[0]).toMatch(/^watchman: .*settings\.json is missing or not this user's own settings file \(mode 0600\); run node \.saen\/watchman\.mjs install again\n$/)
      expect(readdirSync(w.state)).toEqual([])
    }
  })
  it('the installed copy run as the unit runs it, from its own folder (not a git repo): exit 0', () => {
    const here = copyDir(ON)
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([n]) => !n.startsWith('GIT_') && !n.startsWith('SAEN_'))), SAEN_STATE_DIR: temp('kit-watchman-unit-state-') }
    const ran = spawnSync(process.execPath, [join(here, 'watchman.mjs'), 'pass', '--installed', '--dry-run', '--quick'], { cwd: here, env, encoding: 'utf8', timeout: 60_000 })
    expect([ran.status, ran.stderr]).toEqual([0, ''])
    rmSync(join(here, 'settings.json'))
    const refused = spawnSync(process.execPath, [join(here, 'watchman.mjs'), 'pass', '--installed'], { cwd: here, env, encoding: 'utf8', timeout: 60_000 })
    expect(refused.status).toBe(3)
    expect(refused.stderr.trim().split('\n')).toHaveLength(1)
  }, 90_000)
})

describe('R54 D3: a pass escalates by the wall clock', () => {
  it('an incident open 31 minutes becomes a lead decision (never an owner line), though the system\'s now() is a process clock', async () => {
    const w = world({ install: I })
    w.system.now = () => 18 // what run-ledger.mjs SYSTEM.now (performance.now) gives early in a process
    w.system.which = () => null
    mkdirSync(join(w.state, 'incidents'), { recursive: true, mode: 0o700 })
    const line = { id: 'hooks-missing-0123456789ab', time: new Date(NOW - 31 * MIN).toISOString(), level: 'lead', rule: 'hooks-missing', subject: 'hook entries', action: 'a', state: 'open' } // a daily check: this pass leaves it open
    writeFileSync(join(w.state, 'incidents', 'app.jsonl'), `${JSON.stringify(line)}\n`, { mode: 0o600 })
    expect(await w.run('pass')).toBe(0)
    expect(w.err.join('')).toBe('')
    expect(w.incidents('app').filter((one) => one.id === line.id).map((one) => [one.level, one.state])).toEqual([['lead', 'open']])
    const decisions = readFileSync(join(w.state, 'watchman', 'decisions.jsonl'), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x))
    expect(decisions.map((d) => [d.id, d.state])).toEqual([[line.id, 'open']])
  })
})

describe('PR review B: the watchman', () => {
  const TOP = '/work/app'
  const head = (extra = {}) => ({ '.saen/process.json': JSON.stringify({ layers: ['core', 'guard'] }), '.saen/process-kit.lock.json': JSON.stringify({ kitVersion: '1.8.0' }), '.saen/process-kit-check.mjs': '//', ...extra })
  const on = (over = {}) => ({ watchman: { enabled: true }, broker: { commands: [{ pattern: 'x' }] }, commands: { stackDoctor: 'x' }, ...over })
  const env = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([n]) => !n.startsWith('GIT_') && !n.startsWith('SAEN_'))), SAEN_STATE_DIR: temp('kit-watchman-prb-state-') })

  it('PR-B H1: the drift check runs the watchman\'s own copies, in the repo\'s folder, never a script of the repo', async () => {
    const w = world({ here: '/copy/1.8.0', leases: [lease(L1, { worktree: TOP })], folders: [TOP], files: { [TOP]: head() }, repoSettings: { [TOP]: on() }, pool: [{ stack: 4, repo: 'app', state: 'free', idleMin: 3 }] })
    await w.run('pass')
    expect(w.node).toEqual([['/copy/1.8.0/process-kit-check.mjs'], ['/copy/1.8.0/stack-doctor.mjs', '--stack', '4']])
    expect(w.nodeAt).toEqual([TOP, TOP])
    expect(['process-kit-check.mjs', 'quality-floor.mjs', 'stack-doctor.mjs'].filter((f) => !I.COPIES.includes(f))).toEqual([])
  })

  it('PR-B H1: --dry-run executes nothing', async () => {
    const w = world({ leases: [lease(L1, { worktree: TOP })], folders: [TOP], files: { [TOP]: head() }, repoSettings: { [TOP]: on() }, pool: [{ stack: 4, repo: 'app', state: 'free', idleMin: 3 }] })
    expect(await w.run('pass', '--dry-run')).toBe(0)
    expect(w.node).toEqual([])
  })

  it('PR-B H1: the installed copy run as the timer runs it never runs an edited work-tree script of a known repo (--dry-run)', () => {
    const repo = makeRepo(['core'], (c) => { c.watchman = { enabled: true } })
    const synced = sync(repo, [], join(REPO, 'kit'))
    if (synced.code !== 0) throw new Error(synced.text)
    const e = env()
    const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env: e, encoding: 'utf8' })
    git('init', '-q', '-b', 'main')
    git('add', '-A')
    expect(git('commit', '-q', '-m', 'init').status).toBe(0)
    const marker = join(repo, 'ran.txt')
    writeFileSync(join(repo, '.saen', 'process-kit-check.mjs'), `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(marker)}, 'ran')\n`)
    const here = temp('kit-watchman-prb-copy-')
    for (const file of I.COPIES) copyFileSync(join(CORE, file), join(here, file))
    writeFileSync(join(here, 'settings.json'), JSON.stringify({ watchman: { enabled: true } }), { mode: 0o600 })
    mkdirSync(join(e.SAEN_STATE_DIR, 'watchman'), { mode: 0o700 })
    writeFileSync(join(e.SAEN_STATE_DIR, 'watchman', 'repos.json'), JSON.stringify({ app: [repo] }), { mode: 0o600 })
    const ran = spawnSync(process.execPath, [join(here, 'watchman.mjs'), 'pass', '--installed', '--dry-run'], { cwd: here, env: e, encoding: 'utf8', timeout: 60_000 })
    expect(ran.status, ran.stderr).toBe(0)
    expect(existsSync(marker)).toBe(false)
  }, 90_000)

  it('PR-B M1: started through a folder that is a symbolic link, the script runs', () => {
    const link = join(temp('kit-watchman-link-'), 'saen')
    symlinkSync(CORE, link)
    const ran = spawnSync(process.execPath, [join(link, 'watchman.mjs'), 'hooks', '--print'], { env: env(), encoding: 'utf8', timeout: 30_000 })
    expect(ran.status).toBe(0)
    expect(Object.keys(JSON.parse(ran.stdout))).toHaveLength(6)
    const bad = spawnSync(process.execPath, [join(link, 'watchman.mjs'), 'nonsense'], { env: env(), encoding: 'utf8', timeout: 30_000 })
    expect(bad.status).toBe(2)
  })

  describe('PR-B M2: the installed snapshot against the installing repo\'s HEAD', () => {
    const installed = (w, record, settings) => {
      const dir = join(w.state, 'watchman', '1.8.0')
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(join(dir, 'timer.json'), JSON.stringify(record), { mode: 0o600 })
      writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings), { mode: 0o600 })
    }
    const SNAP = { watchman: { enabled: true, fix: 'kit-owned' } }
    const stale = (w) => w.incidents('machine').filter((l) => l.rule === 'watchman-install-stale').map((l) => [l.level, l.state])
    it('the same settings and kit version: no incident', async () => {
      const w = world({ folders: [TOP], files: { [TOP]: head() }, repoSettings: { [TOP]: SNAP } })
      installed(w, { kitVersion: '1.8.0', everyMin: 10, repo: TOP }, SNAP)
      await w.run('pass', '--quick')
      expect(stale(w)).toEqual([])
    })
    it('settings changed at HEAD (fix off): one owner incident; a second pass adds none; done once it matches', async () => {
      const w = world({ folders: [TOP], files: { [TOP]: head() }, repoSettings: { [TOP]: { watchman: { enabled: true, fix: 'off' } } } })
      installed(w, { kitVersion: '1.8.0', everyMin: 10, repo: TOP }, SNAP)
      await w.run('pass')
      await w.run('pass')
      expect(stale(w)).toEqual([['owner', 'open']])
      w.system.settings = () => ({ ok: true, settings: SNAP })
      await w.run('pass')
      expect(stale(w)).toEqual([['owner', 'open'], ['owner', 'done']])
    })
    it('a newer kit at HEAD: one owner incident', async () => {
      const w = world({ folders: [TOP], files: { [TOP]: head({ '.saen/process-kit.lock.json': JSON.stringify({ kitVersion: '1.8.1' }) }) }, repoSettings: { [TOP]: SNAP } })
      installed(w, { kitVersion: '1.8.0', everyMin: 10, repo: TOP }, SNAP)
      await w.run('pass')
      expect(stale(w)).toEqual([['owner', 'open']])
    })
  })

  describe('PR-B M4: rule 6 and watchman.fix come from each lease\'s own repo', () => {
    const B = '/work/b'
    const idle35 = (snap, s) => snap.leases.filter((l) => 35 >= (s?.broker?.idle?.stopMin ?? 30)).map((l) => ({ lease: l.id, act: 'stop', why: 'idle 35 min' }))
    it('repo b says stopMin 120: its builder is not stopped; repo app\'s is', async () => {
      const w = world({ leases: [lease(L1), lease(L2, { repo: 'b', worktree: B })], reviewOf: idle35, repoSettings: { [B]: { watchman: { enabled: true }, broker: { idle: { stopMin: 120 } } } } })
      await w.run('pass')
      expect(w.calls.filter((c) => c[0] === 'stop')).toEqual([['stop', L1]])
      expect(w.rules('b')).toEqual([])
    })
    it.each([['fix off', { watchman: { enabled: true, fix: 'off' } }], ['fix off and the watchman off', { watchman: { enabled: false, fix: 'off' } }]])('repo b with %s: its stop is a report only (113.5 DW-1b: only fix off stops acting)', async (_, settings) => {
      const w = world({ leases: [lease(L2, { repo: 'b', worktree: B })], reviewOf: idle35, repoSettings: { [B]: settings } })
      await w.run('pass')
      expect(w.calls.filter((c) => c[0] === 'stop')).toEqual([])
      expect(w.rules('b')).toEqual([['rule6-stop', 'lead', 'open']])
    })
  })
})

// Story 113.5: the watcher measures, does what needs no judgement, and gets the lead moving. Every start and every
// judgement agent is a stub (system.start, system.judge): no test starts a process, an agent or a session.
describe('113.5 the watcher acts', () => {
  const C = 'c'.repeat(40)
  const D = 'd'.repeat(40)
  const EPIC = '9-demo'
  const TOP = '/work/app'
  const W2 = '44444444-4444-4444-8444-444444444444'
  const iso = (ms) => new Date(ms).toISOString()
  const part = (name, over = {}) => ({ v: 1, epic: EPIC, commit: C, base: D, part: name, exit: 0, signal: null, clean: true, ranS: 300, time: iso(NOW - 20 * MIN), ...over })
  /** A world whose git answers from a table of [pattern of the joined arguments, text]; `status` is clean unless told. */
  function acting(o = {}) {
    const starts = []
    const asked = []
    const table = o.gitTable ?? []
    const w = world({
      ...o,
      folders: [TOP, `${TOP}/.saen/batch-check.mjs`, ...(o.folders ?? [])],
      mods: { 'batch-records.mjs': { readBatches: () => o.lines ?? [] }, ...(o.mods ?? {}) },
      system: {
        start: (script, args, cwd, log) => (starts.push({ script, args, cwd, log }), { ok: true, pid: 4321 }),
        ...(o.judge ? { judge: (one) => (asked.push(one), o.judge(one)) } : {}),
        git: (top, args) => {
          w.git.push(args)
          const key = args.join(' ')
          for (const [pattern, text] of table) if (pattern.test(key)) return { ok: true, text }
          return args[0] === 'status' ? { ok: true, text: o.dirty ? ' M a.txt\n' : '' } : { ok: false, text: '' }
        },
        ...(o.system ?? {}),
      },
    })
    mkdirSync(join(w.state, 'watchman'), { recursive: true, mode: 0o700 })
    writeFileSync(join(w.state, 'watchman', 'repos.json'), JSON.stringify({ app: [TOP] }))
    Object.assign(w, { starts, asked })
    return w
  }
  const opened = (w, rule) => w.incidents().filter((l) => l.rule === rule && l.state === 'open')
  const TREE = [/^worktree list/, `worktree ${TOP}\nHEAD ${C}\nbranch refs/heads/feature/epic-9\n`]

  describe('DW-1 and DW-1b: the causes of the zero actions', () => {
    const B = '/work/b'
    const idle = (snap) => snap.leases.map((l) => ({ lease: l.id, act: 'stop', why: 'idle 35 min' }))
    it.each([['no watchman setting', { commands: {} }], ['watchman.enabled false', { watchman: { enabled: false } }]])('a repo with %s: the kit-owned rows act', async (_, settings) => {
      const w = world({ leases: [lease(L2, { repo: 'b', worktree: B })], reviewOf: idle, repoSettings: { [B]: settings } })
      await w.run('pass')
      expect(w.calls.filter((c) => c[0] === 'stop')).toEqual([['stop', L2]])
      expect(w.rules('b')).toEqual([['rule6-stop', 'fixed', 'done']])
    })
    it('watchman.fix off still turns acting off', async () => {
      const w = world({ leases: [lease(L2, { repo: 'b', worktree: B })], reviewOf: idle, repoSettings: { [B]: { watchman: { fix: 'off' } } } })
      await w.run('pass')
      expect(w.calls.filter((c) => c[0] === 'stop')).toEqual([])
    })
    it('a stack wait in a repo with no pool is not stack-start: the ladder goes on to give-back', async () => {
      const w = world({ queue: [{ ...lease(W1), arrival: NOW - 15 * MIN, needs: ['stack'] }], leases: [LOWERABLE], availableGb: 20, capsOn: true, rebalance: [{ lease: lease(L1), cpu: -1, mem: 0, for: {} }] }) // 114.2: a lease it can lower
      mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
      await w.run('pass')
      expect(w.rules().map((r) => r[0])).not.toContain('stack-start')
      expect(w.rules()).toContainEqual(['give-back', 'fixed', 'done'])
    })
    it('a head that fits the lent room (1.9.1 lending) is woken: lend-wake, the wake file made and removed', async () => {
      const caps = { rebalance: () => [], settle: () => {}, lendRoom: () => ({ cpu: 8, mem: 10 }), cpuUsed: () => 0.5, machineCpus: () => 32, reserveOf: () => ({ reserveCpu: 4, reserveMemGb: 8 }) }
      const w = world({ leases: [lease(L1)], queue: [{ ...lease(W1), arrival: NOW - 15 * MIN, scoped: true, cpu: { min: 4, max: 4 }, mem: { min: 2, max: 2 } }], capsOn: true, mods: { 'broker-caps.mjs': caps }, system: { loadavg: () => [2, 2, 2] } })
      mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
      await w.run('pass')
      expect(w.rules()).toContainEqual(['lend-wake', 'fixed', 'done'])
      expect(w.unlinks.filter((p) => p.startsWith(join(w.state, 'leases', '.watchman-wake-')))).toHaveLength(1)
      expect(readdirSync(join(w.state, 'leases'))).toEqual([])
    })
    it('lending off in the repo (broker.lend off): no wake', async () => {
      const caps = { rebalance: () => [], settle: () => {}, lendRoom: () => ({ cpu: 8, mem: 10 }), cpuUsed: () => 0.5, machineCpus: () => 32, reserveOf: () => ({ reserveCpu: 4, reserveMemGb: 8 }) }
      const w = world({ leases: [lease(L1)], queue: [{ ...lease(W1), arrival: NOW - 15 * MIN, scoped: true, cpu: { min: 4, max: 4 }, mem: { min: 2, max: 2 } }], capsOn: true, mods: { 'broker-caps.mjs': caps }, settings: { broker: { lend: 'off' } }, system: { loadavg: () => [2, 2, 2] } })
      await w.run('pass')
      expect(w.rules().map((r) => r[0])).not.toContain('lend-wake')
    })
  })

  describe('DW-2 the measures', () => {
    it('idle-wait: a run waits while CPUs are free; idle-wait.json holds the repo\'s minutes (0600, a regular file), added up each pass', async () => {
      const w = world({ queue: [{ ...lease(W1), arrival: NOW - 12 * MIN }], free: { cpu: 6, mem: 20 } })
      await w.run('pass')
      const file = join(w.state, 'watchman', 'idle-wait.json')
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ app: 12 })
      expect(statSync(file).mode & 0o777).toBe(0o600)
      expect(opened(w, 'idle-wait')).toHaveLength(1)
      w.now = NOW + 5 * MIN
      await w.run('pass')
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ app: 17 })
    })
    it('idle-wait stays 0 (the target) when the free CPUs do not cover the run\'s minimum', async () => {
      const w = world({ queue: [{ ...lease(W1), arrival: NOW - 12 * MIN, cpu: { min: 8, max: 8 } }], free: { cpu: 6, mem: 20 } })
      await w.run('pass')
      expect(JSON.parse(readFileSync(join(w.state, 'watchman', 'idle-wait.json'), 'utf8'))).toEqual({ app: 0 })
      expect(opened(w, 'idle-wait')).toEqual([])
    })
    it('booked against used per lease, a final included; no progress for 15 min; a run waiting on a stack', async () => {
      const caps = { rebalance: () => [], settle: () => {}, cpuUsed: (l) => (l.id === L1 ? 2 : 1) }
      const w = world({
        leases: [lease(L1, { class: 'final', since: NOW - 30 * MIN, cpu: { min: 18, max: 18, grant: 18 } }), lease(L2, { since: NOW - 30 * MIN })],
        queue: [{ ...lease(W1), arrival: NOW - 6 * MIN, needs: ['stack'] }], mods: { 'broker-caps.mjs': caps },
      })
      mkdirSync(join(w.state, 'progress'), { recursive: true })
      writeFileSync(join(w.state, 'progress', `${L2}.txt`), 'step 1')
      utimesSync(join(w.state, 'progress', `${L2}.txt`), new Date(NOW - 20 * MIN), new Date(NOW - 20 * MIN))
      await w.run('pass')
      expect(opened(w, 'booked-unused').map((l) => [l.subject, l.action])).toEqual([[L1, "final 'tests' booked 18 CPUs, uses 2"]])
      expect(opened(w, 'run-stalled').map((l) => l.subject)).toEqual([L2])
      expect(opened(w, 'stack-wait').map((l) => l.subject)).toEqual([W1])
    })
    it('a red batch check with no fix started: one `watch: <id> <epic> fix <parts>` line, as the lead incident\'s action', async () => {
      const w = acting({ lines: [part('units', { exit: 1 }), part('screens')], gitTable: [TREE] })
      await w.run('pass')
      const [line] = opened(w, 'batch-red-nofix')
      expect(line.level).toBe('lead')
      expect(line.action).toBe(`watch: ${line.id} ${EPIC} fix units`)
      expect(w.starts).toEqual([]) // a part that ran red is never run again on the same commit
    })
    it('no fix line while the red is under 10 minutes old, or once a fix/ branch newer than it exists', async () => {
      const young = acting({ lines: [part('units', { exit: 1, time: iso(NOW - 5 * MIN) })], gitTable: [TREE] })
      await young.run('pass')
      expect(opened(young, 'batch-red-nofix')).toEqual([])
      const fixing = acting({ lines: [part('units', { exit: 1 })], gitTable: [TREE, [/^for-each-ref/, `fix/units ${D} ${Math.floor((NOW - 5 * MIN) / 1000)}\n`]] })
      await fixing.run('pass')
      expect(opened(fixing, 'batch-red-nofix')).toEqual([])
    })
    const STORIES = {
      '9.1': '**Status**: Approved\n**Batch**: 1\n', '9.2': '**Status**: Approved\n**Batch**: 2\n', '9.3': '**Status**: Approved\n**Batch**: 2\n', '9.4': '**Status**: Approved\n**Batch**: 3\n',
    }
    const INT = `feature/epic-9 ${C} 1765000000\n` // the integration branch that holds the record's commit (M7)
    const storyTable = (extra = []) => [TREE, ...extra, [/^for-each-ref/, INT],
      [/^ls-tree --name-only/, Object.keys(STORIES).map((id) => `docs/epics/${EPIC}/stories/STORY-${id}-x.md`).join('\n')],
      [/^cat-file -p .*BATCHES\.md$/, '## Batch 1\n## Batch 2\n## Batch 3\n'],
      ...Object.entries(STORIES).map(([id, text]) => [new RegExp(`^cat-file -p .*STORY-${id.replace('.', '\\.')}-x\\.md$`), text]),
    ]
    it('a next batch with approved stories and no builder, and free worker slots: `build` lines with the story ids', async () => {
      const w = acting({ lines: [part('units')], gitTable: storyTable([[/^log --merges/, "Merge branch 'story/9.1-x' into feature/epic-9\n"]]) })
      await w.run('pass')
      const [first] = opened(w, 'batch-no-builder')
      expect(first.action).toBe(`watch: ${first.id} ${EPIC} build 9.2,9.3`)
      const [more] = opened(w, 'slots-free')
      expect(more.action).toBe(`watch: ${more.id} ${EPIC} build 9.4`)
    })
    it('final review Low 10: a merge with a subject of its own (its first story id) counts as merged too', async () => {
      const w = acting({ lines: [part('units')], gitTable: storyTable([[/^log --merges/, 'merge(9.1): the first story\n']]) })
      await w.run('pass')
      expect(opened(w, 'batch-no-builder').map((l) => l.action.split(' ').slice(-2).join(' '))).toEqual(['build 9.2,9.3'])
    })
    it('M7: no branch holds the record\'s commit (only story branches): no `build` line (when in doubt, nothing)', async () => {
      const w = acting({ lines: [part('units')], gitTable: [TREE, [/^for-each-ref/, `story/9.9-x ${D} 1765000000\n`], ...storyTable().slice(2)] })
      await w.run('pass')
      expect([...opened(w, 'batch-no-builder'), ...opened(w, 'slots-free')]).toEqual([])
    })
    it('an agent waiting on its merge turn (its records pass on its tip, nothing of it runs): a `close` line', async () => {
      const T = 'e'.repeat(40)
      const records = { read: () => [{ kind: 'own-tests', commit: T, exit: 0, clean: true, what: '9.2-tests' }, { kind: 'own-tests', commit: T, exit: 0, clean: true, what: '9.2-units' }] }
      const tree = [/^worktree list/, `worktree ${TOP}\nHEAD ${C}\nbranch refs/heads/feature/epic-9\n\nworktree /work/w92\nHEAD ${T}\nbranch refs/heads/story/9.2-x\n`]
      const w = acting({ lines: [part('units')], mods: { 'check-records.mjs': records }, gitTable: [tree, [/^for-each-ref/, `story/9.2-x ${T} 1765000001\n${INT}`], ...storyTable().slice(2)] })
      await w.run('pass')
      const close = opened(w, 'record-wait')
      expect(close.map((l) => l.action)).toEqual([`watch: ${close[0].id} ${EPIC} close 9.2`])
    })
    it('with a driver (the epic\'s drive state folder), each new `watch:` line is appended there and printed', async () => {
      const w = acting({ lines: [part('units', { exit: 1 })], gitTable: [TREE] })
      mkdirSync(join(w.state, 'drive', 'app', EPIC), { recursive: true, mode: 0o700 })
      await w.run('pass')
      const [line] = opened(w, 'batch-red-nofix')
      expect(readFileSync(join(w.state, 'drive', 'app', EPIC, 'watch'), 'utf8')).toBe(`${line.action}\n`)
      expect(w.text()).toContain(`watchman: ${line.action}\n`)
      await w.run('pass') // still open: no second line
      expect(readFileSync(join(w.state, 'drive', 'app', EPIC, 'watch'), 'utf8')).toBe(`${line.action}\n`)
    })
  })

  describe('DW-3 what needs no judgement', () => {
    it('a part that never ran (under 1 s, not clean at the start): the same complete check starts once, in the clean worktree at that commit', async () => {
      const w = acting({ lines: [part('units'), part('screens', { exit: 1, ranS: 0, clean: false })], gitTable: [TREE] })
      await w.run('pass')
      expect(w.starts.map((s) => [s.script, s.args, s.cwd])).toEqual([[`${TOP}/.saen/batch-check.mjs`, ['--epic', EPIC, '--parts', 'units,screens'], TOP]])
      expect(w.rules()).toContainEqual(['part-never-ran', 'fixed', 'done'])
      await w.run('pass')
      expect(w.starts).toHaveLength(1) // once per commit
    })
    it('final review M3: a story or fix worktree at that commit is never used; with none other, nothing starts', async () => {
      const lines = [part('units'), part('screens', { exit: 1, ranS: 0, clean: false })]
      const story = `worktree /work/s92\nHEAD ${C}\nbranch refs/heads/story/9.2-x\n\nworktree /work/fx\nHEAD ${C}\nbranch refs/heads/fix/units\n`
      const only = acting({ lines, gitTable: [[/^worktree list/, story]] })
      await only.run('pass')
      expect(only.starts).toEqual([])
      const both = acting({ lines, gitTable: [[/^worktree list/, `${story}\nworktree ${TOP}\nHEAD ${C}\nbranch refs/heads/feature/epic-9\n`]] })
      await both.run('pass')
      expect(both.starts.map((s) => s.cwd)).toEqual([TOP])
    })
    it('a part that ran red beside one that never ran: nothing is run again on that commit (break-it)', async () => {
      const w = acting({ lines: [part('units', { exit: 1 }), part('screens', { exit: 1, ranS: 0, clean: false })], gitTable: [TREE] })
      await w.run('pass')
      expect(w.starts).toEqual([])
      expect(opened(w, 'batch-red-nofix')).toHaveLength(1)
    })
    it('no clean worktree at that commit, a batch run live, or watchman.fix off: nothing starts', async () => {
      const dirty = acting({ lines: [part('screens', { exit: 1, ranS: 0, clean: false })], gitTable: [TREE], dirty: true })
      await dirty.run('pass')
      expect(dirty.starts).toEqual([])
      const busy = acting({ lines: [part('screens', { exit: 1, ranS: 0, clean: false })], gitTable: [TREE], leases: [lease(L1, { what: 'batch units' })] })
      await busy.run('pass')
      expect(busy.starts).toEqual([])
      const off = acting({ lines: [part('screens', { exit: 1, ranS: 0, clean: false })], gitTable: [TREE], fix: 'off' })
      await off.run('pass')
      expect(off.starts).toEqual([])
    })
    it('a units record a builder waited 10 min for: a `close` line naming it; once its wait is gone the watchman starts the same record', async () => {
      const tree = join(temp('kit-watchman-tree-'), '9.2')
      mkdirSync(join(tree, 'docs', 'epics', EPIC), { recursive: true })
      mkdirSync(join(tree, '.saen'))
      writeFileSync(join(tree, '.saen', 'broker.mjs'), '')
      const recs = []
      const trees = [/^worktree list/, `worktree ${TOP}\nHEAD ${C}\nbranch refs/heads/feature/epic-9\n\nworktree ${tree}\nHEAD ${C}\nbranch refs/heads/story/9.2-x\n`]
      const recordWorld = () => acting({ queue: [{ ...lease(W1, { worktree: tree, what: '9.2-units' }), arrival: NOW - 12 * MIN }], gitTable: [[/^rev-parse HEAD$/, `${C}\n`], trees], settings: { commands: { unitAll: 'npm test' } }, mods: { 'check-records.mjs': { read: () => recs } } })
      const w = recordWorld()
      await w.run('pass')
      const [close] = opened(w, 'record-wait')
      expect(close.action).toBe(`watch: ${close.id} ${EPIC} close 9.2`)
      expect(w.starts).toEqual([])
      w.snap.queue.length = 0 // the lead closed the agent: its wait is gone, and no record of that commit was written
      await w.run('pass')
      expect(w.starts.map((s) => [s.script, s.args, s.cwd])).toEqual([[join(tree, '.saen', 'broker.mjs'), ['run', '--record', 'own-tests', '--story', '9.2', '--class', 'builder', '--what', '9.2-units', '--', 'bash', '-c', 'npm test'], tree]])
      await w.run('pass')
      expect(w.starts).toHaveLength(1) // one try
      w.snap.queue.push({ ...lease(W2, { worktree: tree, what: '9.2-units' }), arrival: NOW - 12 * MIN }) // the record it started waits in turn
      await w.run('pass')
      expect(opened(w, 'record-wait').map((l) => l.subject)).not.toContain(`record ${W2}`) // never a close line for its own (H3)
      w.snap.queue.length = 0
      await w.run('pass')
      expect(w.starts).toHaveLength(1)
    })
    it('H3: a remembered wait that got its lease and ended normally (its record is there): nothing is run again', async () => {
      const tree = join(temp('kit-watchman-tree-'), '9.2')
      mkdirSync(join(tree, 'docs', 'epics', EPIC), { recursive: true })
      mkdirSync(join(tree, '.saen'))
      writeFileSync(join(tree, '.saen', 'broker.mjs'), '')
      const recs = []
      const trees = [/^worktree list/, `worktree ${TOP}\nHEAD ${C}\nbranch refs/heads/feature/epic-9\n\nworktree ${tree}\nHEAD ${C}\nbranch refs/heads/story/9.2-x\n`]
      const w = acting({ queue: [{ ...lease(W1, { worktree: tree, what: '9.2-units' }), arrival: NOW - 12 * MIN }], gitTable: [[/^rev-parse HEAD$/, `${C}\n`], trees], settings: { commands: { unitAll: 'npm test' } }, mods: { 'check-records.mjs': { read: () => recs } } })
      await w.run('pass')
      w.snap.queue.length = 0
      recs.push({ kind: 'own-tests', what: '9.2-units', commit: C, exit: 1, clean: true, time: iso(NOW + MIN) })
      w.now = NOW + 2 * MIN
      await w.run('pass')
      expect(w.starts).toEqual([])
    })
    it('H1: a repo known only from repos.json with watchman.fix off is never acted on, though the installing repo acts', async () => {
      const w = acting({ lines: [part('screens', { exit: 1, ranS: 0, clean: false })], gitTable: [TREE], repoSettings: { [TOP]: { watchman: { fix: 'off' } } } })
      await w.run('pass')
      expect(w.starts).toEqual([])
      expect(w.rules()).toContainEqual(['part-never-ran', 'lead', 'open'])
    })
    it('H2 and M5: after a reboot, three lost parts of one check start ONE complete check, also when a quick pass removed the dead leases first', async () => {
      const tree = join(temp('kit-watchman-tree-'), '9-int')
      mkdirSync(join(tree, 'docs', 'epics', EPIC), { recursive: true })
      mkdirSync(join(tree, '.saen'))
      writeFileSync(join(tree, '.saen', 'batch-check.mjs'), '')
      const w = acting({ gitTable: [[/^rev-parse HEAD$/, `${C}\n`], TREE] })
      const dead = [L1, L2, W2].map((id, at) => lease(id, { pid: 31337 + at, bootId: 'old-boot', what: `batch ${['units', 'units-shared', 'screens'][at]}`, worktree: tree }))
      for (const one of dead) leaseFile(w, `${one.id}.json`, one)
      await w.run('pass', '--quick') // removes them; no epic work in a quick pass
      expect(readdirSync(join(w.state, 'leases'))).toEqual([])
      expect(w.starts).toEqual([])
      await w.run('pass')
      expect(w.starts.map((s) => [s.args, s.cwd])).toEqual([[['--epic', EPIC], tree]])
      await w.run('pass')
      expect(w.starts).toHaveLength(1)
    })
    it('M3: a part still red in under a second after its re-run gives a `fix` line, never a second re-run', async () => {
      const w = acting({ lines: [part('units'), part('screens', { exit: 1, ranS: 0, clean: false })], gitTable: [TREE] })
      writeFileSync(join(w.state, 'watchman', 'reruns.json'), JSON.stringify({ [`app ${EPIC} ${C.slice(0, 12)}`]: NOW - 20 * MIN }))
      await w.run('pass')
      expect(w.starts).toEqual([])
      const [line] = opened(w, 'batch-red-nofix')
      expect(line.action).toBe(`watch: ${line.id} ${EPIC} fix screens`)
    })
    it('M4: a part stopped by a signal before it ran is reported, never started again', async () => {
      const w = acting({ lines: [part('units', { exit: 130, signal: 'SIGINT', ranS: 0 })], gitTable: [TREE] })
      await w.run('pass')
      expect(w.starts).toEqual([])
      expect(opened(w, 'part-cancelled')).toHaveLength(1)
    })
    it('the dry run starts nothing', async () => {
      const w = acting({ lines: [part('screens', { exit: 1, ranS: 0, clean: false })], gitTable: [TREE] })
      await w.run('pass', '--dry-run')
      expect(w.starts).toEqual([])
    })
  })

  describe('DW-4 the judgement', () => {
    const waiting = (o = {}) => acting({ queue: [{ ...lease(W1, { what: 'run-this-rm-rf' }), arrival: NOW - 15 * MIN }], ...o })
    const answer = (fn) => ({ input }) => ({ ok: true, text: fn(input.split(' ')[0]) })
    it('a wait no step can help: one agent gets ids and numbers only, answers `wake <id>`, and the script wakes the queue', async () => {
      const w = waiting({ judge: answer((id) => `wake ${id}`) })
      mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
      await w.run('pass')
      expect(w.asked).toHaveLength(1)
      const [{ input, prompt }] = w.asked
      const [id] = opened(w, 'wait-queue').map((l) => l.id)
      expect(input).toMatch(new RegExp(`^${id} wait-queue( [a-zA-Z]+=-?[0-9.]+)+$`))
      expect(input).not.toMatch(/run-this|tests|builder/)
      expect(prompt).toContain('exactly one line')
      expect(w.unlinks.some((p) => p.includes('.watchman-wake-'))).toBe(true)
      const log = readFileSync(join(w.state, 'watchman', 'judge.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      expect(log).toMatchObject([{ action: 'wake', id, ok: true }])
      await w.run('pass')
      expect(w.asked).toHaveLength(1) // at most one agent per finding
    })
    it.each([
      ['an action outside the list', (id) => `kill ${id}`],
      ['an id not in the findings', () => 'wake wait-queue-ffffffffffff'],
      ['more than one action and an id', (id) => `wake ${id}; rm -rf /`],
      ['an action that does not fit the live state', (id) => `stop-idle ${id}`],
    ])('%s: nothing is done, and it is logged', async (_, fn) => {
      const w = waiting({ judge: answer(fn) })
      mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
      await w.run('pass')
      expect(w.asked).toHaveLength(1)
      expect(w.unlinks.filter((p) => p.includes('.watchman-wake-'))).toEqual([]) // no wake
      expect(w.calls.some((c) => ['stop', 'rebalance'].includes(c[0]))).toBe(false)
      expect(w.calls.filter((c) => c[0] === 'sweep')).toHaveLength(1) // the pool's own upkeep only, as every pass
      const log = readFileSync(join(w.state, 'watchman', 'judge.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
      expect(log).toMatchObject([{ ok: false }])
      expect(w.text()).toContain('nothing done')
    })
    it('tell-lead opens one lead incident naming the finding', async () => {
      const w = waiting({ judge: answer((id) => `tell-lead ${id}`) })
      await w.run('pass')
      const [id] = opened(w, 'wait-queue').map((l) => l.id)
      expect(opened(w, 'judge-lead').map((l) => [l.level, l.subject])).toEqual([['lead', id]])
    })
    it('a pass with nothing off starts no agent', async () => {
      const w = acting({ judge: () => ({ ok: true, text: 'none x' }) })
      await w.run('pass')
      expect(w.asked).toEqual([])
      expect(existsSync(join(w.state, 'watchman', 'judge.json'))).toBe(false)
    })
    it('no agent with watchman.fix off, in a quick pass, or in a dry run', async () => {
      for (const [o, flags] of [[{ fix: 'off' }, []], [{}, ['--quick']], [{}, ['--dry-run']]]) {
        const w = waiting({ judge: answer((id) => `wake ${id}`), ...o })
        await w.run('pass', ...flags)
        expect(w.asked).toEqual([])
      }
    })
    it('the agent that does not answer, or answers with an error: nothing done, logged', async () => {
      const w = waiting({ judge: () => { throw new Error('no network') } })
      await w.run('pass')
      expect(readFileSync(join(w.state, 'watchman', 'judge.jsonl'), 'utf8')).toContain('"ok":false')
    })
    it('M1: no claude program found: nothing is asked and nothing counts as asked', async () => {
      const w = waiting({ judge: answer((id) => `wake ${id}`), system: { judgeProgram: () => null } })
      await w.run('pass')
      expect(w.asked).toEqual([])
      expect(existsSync(join(w.state, 'watchman', 'judge.json'))).toBe(false)
      expect(w.text()).toContain('watchman: judge: no claude program found; nothing asked')
    })
    it('M6: a finding a quick pass opened is judged by the next full pass, once', async () => {
      const w = waiting({ judge: answer((id) => `none ${id}`) })
      await w.run('pass', '--quick')
      expect(w.asked).toEqual([])
      await w.run('pass')
      await w.run('pass')
      expect(w.asked).toHaveLength(1)
    })
    const stalled = (review) => {
      const w = acting({ leases: [lease(L1, { since: NOW - 30 * MIN })], review, judge: answer((id) => `stop-idle ${id}`) })
      mkdirSync(join(w.state, 'progress'), { recursive: true })
      writeFileSync(join(w.state, 'progress', `${L1}.txt`), 'step 1')
      utimesSync(join(w.state, 'progress', `${L1}.txt`), new Date(NOW - 20 * MIN), new Date(NOW - 20 * MIN))
      return w
    }
    it('H4: stop-idle stops a stalled builder only when rule 6\'s own review calls it idle', async () => {
      const w = stalled([{ lease: L1, act: 'report', why: 'idle 20 min' }])
      await w.run('pass')
      expect(w.calls.filter((c) => c[0] === 'stop')).toEqual([['stop', L1]])
    })
    it('H4: a run with old progress that rule 6 does not call idle (it works) is never stopped', async () => {
      const w = stalled([])
      await w.run('pass')
      expect(opened(w, 'run-stalled')).toHaveLength(1)
      expect(w.asked).toHaveLength(1)
      expect(w.calls.filter((c) => c[0] === 'stop')).toEqual([])
      expect(w.text()).toContain('nothing done')
    })
    it('H1: a judged action against a repo with watchman.fix off does nothing', async () => {
      const B = '/work/b'
      const w = acting({ queue: [{ ...lease(W1, { repo: 'b', worktree: B }), arrival: NOW - 15 * MIN }], repoSettings: { [B]: { watchman: { fix: 'off' } } }, judge: answer((id) => `wake ${id}`) })
      mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
      await w.run('pass')
      expect(w.asked).toHaveLength(1)
      expect(w.unlinks.filter((p) => p.includes('.watchman-wake-'))).toEqual([])
    })
  })

  describe('DW-5 the lead starts builders and fixers, never the watcher', () => {
    it('the watcher starts only a batch check or a units record through system.start, and the judgement only through system.judge', () => {
      const text = readFileSync(CHECKS, 'utf8')
      expect([...text.matchAll(/started\(ctx, join\([^)]*'([\w.-]+\.mjs)'\)/g)].map((m) => m[1]).sort()).toEqual(['batch-check.mjs', 'broker.mjs'])
      expect(text.match(/['"]claude['"]/g)).toEqual(["'claude'"]) // the program is named once: askJudge finds it on PATH
      expect(/export function askJudge[\s\S]*?\n}/.exec(text)[0]).toContain('spawnSync(claude, judgeArgs(prompt)')
      expect(readFileSync(SCRIPT, 'utf8')).toMatch(/start: startDetached, judge: askJudge/)
    })
  })
})

// Story 114.2 (kit 1.9.3). broker-caps.mjs's activity, used and lendRoom (story 114.1's contract) come from stubs here.
describe('114.2 a busy run is not stalled; a give-back with nothing to lower is no failure', () => {
  const MB = 1024 ** 2
  const opened = (w, rule) => w.incidents().filter((l) => l.rule === rule && l.state === 'open')
  const progressAt = (w, id, ms) => {
    mkdirSync(join(w.state, 'progress'), { recursive: true })
    writeFileSync(join(w.state, 'progress', `${id}.txt`), 'step')
    utimesSync(join(w.state, 'progress', `${id}.txt`), new Date(ms), new Date(ms))
  }
  /** One run, 30 min old, its progress file 20 min old, with the activity `act` (absent: no activity function). */
  async function stalled(act, o = {}) {
    const caps = { rebalance: () => [], settle: () => {}, cpuUsed: () => 1, ...(act === undefined ? {} : { activity: (l, sys) => (typeof sys === 'object' ? act : null) }) }
    const w = world({ leases: [lease(L1, { since: NOW - (o.ranMin ?? 30) * MIN, ...(o.lease ?? {}) })], mods: { 'broker-caps.mjs': caps } })
    progressAt(w, L1, NOW - (o.progressMin ?? 20) * MIN)
    await w.run('pass')
    return w
  }
  describe('DW-1 silent only with an old progress file AND under 0.5 CPU AND memory moved under 100 MB', () => {
    it('busy on CPU: no run-stalled', async () => expect(opened(await stalled({ cpu: 3, memDelta: null }), 'run-stalled')).toEqual([]))
    it('busy on memory only (CPU 0.2, memory moved 300 MB): no run-stalled', async () => expect(opened(await stalled({ cpu: 0.2, memDelta: 300 * MB }), 'run-stalled')).toEqual([]))
    it('idle (CPU 0.2, memory moved 10 MB): run-stalled', async () => expect(opened(await stalled({ cpu: 0.2, memDelta: 10 * MB }), 'run-stalled').map((l) => l.subject)).toEqual([L1]))
    it('memDelta null: the CPU alone decides (0.2: run-stalled)', async () => expect(opened(await stalled({ cpu: 0.2, memDelta: null }), 'run-stalled')).toHaveLength(1))
    it('no reading (no activity function, activity null, or CPU null): as 1.9.2, run-stalled', async () => {
      for (const act of [undefined, null, { cpu: null, memDelta: 900 * MB }]) expect(opened(await stalled(act), 'run-stalled'), JSON.stringify(act)).toHaveLength(1)
    })
  })
  describe('DW-2 a busy run whose progress file is older than 60 minutes is reported as before', () => {
    it('a builder: run-stalled', async () => {
      const w = await stalled({ cpu: 8, memDelta: 900 * MB }, { ranMin: 90, progressMin: 61 })
      expect(opened(w, 'run-stalled').map((l) => l.subject)).toEqual([L1])
    })
    it('a final past its time: final-stuck', async () => {
      const w = await stalled({ cpu: 8, memDelta: 900 * MB }, { ranMin: 90, progressMin: 61, lease: { class: 'final', expectedS: 360 } })
      expect(opened(w, 'final-stuck').map((l) => l.subject)).toEqual([L1])
      expect(opened(w, 'run-stalled').map((l) => l.subject)).toEqual([L1])
    })
  })
  describe('DW-3 a final 20 minutes past a 6 minute expectation', () => {
    const final = { class: 'final', expectedS: 360, cpu: { min: 24, max: 24, grant: 24 } }
    it('that uses CPU: no final-stuck and no run-stalled; run-overtime at level lead at most', async () => {
      const w = await stalled({ cpu: 20, memDelta: 50 * MB }, { ranMin: 26, progressMin: 26, lease: final })
      expect(opened(w, 'final-stuck')).toEqual([])
      expect(opened(w, 'run-stalled')).toEqual([])
      expect(w.rules().filter((r) => r[0] === 'run-overtime')).toEqual([['run-overtime', 'lead', 'open']])
      expect(w.incidents().filter((l) => l.level === 'owner')).toEqual([])
    })
    it('the same final with no progress file at all, using CPU: no final-stuck', async () => {
      const caps = { rebalance: () => [], settle: () => {}, cpuUsed: () => 20, activity: () => ({ cpu: 20, memDelta: null }) }
      const w = world({ leases: [lease(L1, { ...final, since: NOW - 26 * MIN })], mods: { 'broker-caps.mjs': caps } })
      await w.run('pass')
      expect(opened(w, 'final-stuck')).toEqual([])
      expect(opened(w, 'run-stalled')).toEqual([])
    })
    it('an idle one still gives final-stuck', async () => {
      const w = await stalled({ cpu: 0.1, memDelta: 1 * MB }, { ranMin: 26, progressMin: 26, lease: final })
      expect(opened(w, 'final-stuck').map((l) => [l.subject, l.level])).toEqual([[L1, 'owner']])
    })
  })
  describe('DW-4 give-back only when a lease of a lower class can be lowered; nothing to change is no failure', () => {
    const capped = (id, cls, grant) => lease(id, { class: cls, scope: `app.slice/saen-${id}.scope`, cpu: { min: 1, max: 4, grant }, mem: { min: 1, max: 4, grant: 1 } })
    const waiting = (leases, o = {}) => world({ leases, queue: [{ ...lease(W1), arrival: NOW - 15 * MIN }], capsOn: true, ...o })
    const steps = (w) => w.rules().map((r) => r[0])
    for (const [name, leases] of [['no lease runs', []], ['only a higher or the same class', [capped(L1, 'final', 4), capped(L2, 'builder', 4)]],
      ['a lower class at its minimum', [capped(L1, 'nightly', 1)]], ['a lower class with no scope', [lease(L1, { class: 'nightly', cpu: { min: 1, max: 4, grant: 4 } })]]]) {
      it(`${name}: no give-back step, no rebalance, no fix-failed`, async () => {
        const w = waiting(leases)
        await w.run('pass')
        await w.run('pass')
        expect(steps(w)).not.toContain('give-back')
        expect(steps(w)).not.toContain('fix-failed')
        expect(w.calls.filter((c) => c[0] === 'rebalance')).toEqual([])
      })
    }
    it('a lower class above its minimum: give-back is taken; a rebalance that changes nothing is done, never failed, twice', async () => {
      const w = waiting([capped(L1, 'nightly', 3)], { rebalance: [], free: { cpu: 0, mem: 5 } }) // only CPUs lacking: the nightly covers them
      mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
      await w.run('pass')
      w.now = NOW + MIN
      await w.run('pass')
      expect(w.calls.filter((c) => c[0] === 'rebalance')).toHaveLength(2)
      const back = w.incidents().filter((l) => l.rule === 'give-back')
      expect(back.map((l) => [l.level, l.state, l.action])).toEqual([['fixed', 'done', 'nothing to give back'], ['fixed', 'done', 'nothing to give back']])
      expect(steps(w)).not.toContain('fix-failed')
    })
    it('M2: a lower class above its minimum that cannot cover what the head lacks: no give-back, wait-queue opened, no fix-failed', async () => {
      const w = waiting([capped(L1, 'nightly', 3)], { rebalance: [] }) // the head lacks 1 GB; the nightly holds only its minimum memory
      mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
      await w.run('pass')
      w.now = NOW + MIN
      await w.run('pass')
      expect(steps(w)).not.toContain('give-back')
      expect(steps(w)).not.toContain('fix-failed')
      expect(w.calls.filter((c) => c[0] === 'rebalance')).toEqual([])
      expect(opened(w, 'wait-queue').map((l) => l.subject)).toEqual([W1]) // dfa6d69: give-back changed nothing, no wait-queue
    })
  })
  describe('DW-5 lend-wake uses the room the broker computes: lendRoom with broker-caps.mjs used()', () => {
    const head = (mem) => ({ ...lease(W1), arrival: NOW - 15 * MIN, scoped: true, cpu: { min: 4, max: 4 }, mem: { min: mem, max: mem } })
    /** lendRoom as 114.1 states it: the memory side from what used() reads (here: 64 GB available, 8 GB reserve). */
    const caps = (seen) => ({ rebalance: () => [], settle: () => {}, cpuUsed: () => 0.5, useOf: () => 0, machineCpus: () => 32, reserveOf: () => ({ reserveCpu: 4, reserveMemGb: 8 }),
      used: (one, sys) => (seen.push([one.id, typeof sys]), { cpu: 1, mem: 20 * GIB }),
      lendRoom: (look, used) => ({ cpu: 8, mem: look.memory.available / GIB - look.limits.reserveMemGb - look.leases.reduce((t, one) => t + used(one).mem / GIB, 0) }) })
    it('the head fits what used() leaves: lend-wake, read through used(lease, sys)', async () => {
      const seen = []
      const w = world({ leases: [lease(L1)], queue: [head(30)], capsOn: true, availableGb: 64, mods: { 'broker-caps.mjs': caps(seen) }, system: { loadavg: () => [2, 2, 2] } })
      mkdirSync(join(w.state, 'leases'), { recursive: true, mode: 0o700 })
      await w.run('pass')
      expect(seen).toEqual([[L1, 'object']])
      expect(w.rules()).toContainEqual(['lend-wake', 'fixed', 'done'])
    })
    it('a head the broker refuses (it needs more than used() leaves, though useOf would read 0): no lend-wake', async () => {
      const w = world({ leases: [lease(L1)], queue: [head(40)], capsOn: true, availableGb: 64, mods: { 'broker-caps.mjs': caps([]) }, system: { loadavg: () => [2, 2, 2] } })
      await w.run('pass')
      expect(w.rules().map((r) => r[0])).not.toContain('lend-wake')
    })
  })
})
