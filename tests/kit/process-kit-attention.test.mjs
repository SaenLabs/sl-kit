/**
 * process-kit-attention.test.mjs — story 112.6 part b: the watchman's attention items (DW-10, 11, 17, 18, 23, 25, 26).
 *
 * A fake system and a fresh state folder per test: fake leases, waits and listening processes. No real process is
 * signalled. The queue-idle lines are built from the shared fixture tests/fixtures/attention/queue-idle.jsonl (C8).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = join(__dirname, '..', '..')
const CORE = join(ROOT, 'kit', 'core', '.saen')
const FIXTURE = readFileSync(join(ROOT, 'tests', 'fixtures', 'attention', 'queue-idle.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const NOW = Date.parse('2026-12-10T10:00:00Z')
const MIN = 60_000

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
const temp = (prefix) => { const d = realpathSync(mkdtempSync(join(tmpdir(), prefix))); scratch.push(d); return d }

let A, W, G, L
beforeAll(async () => {
  const load = (path) => import(pathToFileURL(path).href)
  ;[A, W, G, L] = await Promise.all([load(join(CORE, 'attention.mjs')), load(join(CORE, 'watchman.mjs')), load(join(CORE, 'check-gate.mjs')),
    load(join(ROOT, 'kit', 'guard', '.saen', 'logs-guard.mjs'))])
})

const lease = (extra = {}) => ({ id: 'l1', pid: 900, class: 'builder', what: 'tests', since: NOW - 5 * MIN, repo: 'app', worktree: '/nowhere/112.6b', cpu: { grant: 2 }, ...extra })
const wait = (id, extra = {}) => ({ id, class: 'builder', what: `run ${id}`, repo: 'app', worktree: '/nowhere/112.6b', arrival: NOW, ...extra })

function world(o = {}) {
  const state = temp('kit-att-state-')
  const home = temp('kit-att-home-')
  mkdirSync(join(state, 'leases'), { mode: 0o700 })
  const w = { state, home, out: [], now: NOW, snap: { leases: o.leases ?? [], queue: o.queue ?? [], free: { cpu: o.free ?? 0 } }, findings: [], scanned: o.scanned ?? [] }
  w.system = {
    platform: 'linux', pid: 4242, uid: process.getuid(), home: () => home, stateDir: () => state, cpus: () => 32, tmpdir: () => o.tmp ?? '/nowhere-tmp',
    out: (t) => w.out.push(t), err: (t) => w.out.push(t), listeners: () => w.scanned,
    git: (top, args) => (args[0] === 'worktree' ? { ok: true, text: (o.trees ?? []).map((t) => `worktree ${t}\n`).join('') }
      : args[0] === 'symbolic-ref' && o.branch ? { ok: true, text: `${o.branch}\n` } : { ok: false, text: '' }),
    settings: (at) => (o.settingsAt ? o.settingsAt(at) : { ok: true, settings: { standingServices: o.standing ?? [] } }),
  }
  w.run = async (at = w.now, known = o.known ?? new Map([['app', new Set(['/nowhere/app'])]]), flags = {}) => {
    const ctx = {
      system: w.system, snap: w.snap, now: at, flags, findings: w.findings, mods: { broker: { snapshot: () => w.snap } },
      repoSettings: () => ({ standingServices: o.standing ?? [] }),
      io: { ownDir: () => { mkdirSync(join(state, 'watchman'), { recursive: true, mode: 0o700 }); return join(state, 'watchman') }, writeOwn: (dir, name, text) => { writeFileSync(join(dir, `.d`), text); renameSync(join(dir, '.d'), join(dir, name)) } },
    }
    await A.attention(ctx, known)
  }
  w.dir = join(state, 'check-records', 'attention', 'app')
  w.lines = (epic) => {
    const names = (() => { try { return readdirSync(w.dir) } catch { return [] } })().filter((n) => n.endsWith('.jsonl') && (!epic || n === `${epic}.jsonl`))
    return names.flatMap((n) => readFileSync(join(w.dir, n), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)))
  }
  w.incidents = () => { try { return readFileSync(join(state, 'incidents', 'app.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch { return [] } }
  return w
}
const over = (w) => w.lines().filter((l) => l.reason === 'lease-overtime')
const ends = (min) => new Date(NOW + min * MIN).toISOString()

describe('DW-10 the store', () => {
  it('one item with the C8 keys, not written twice, and one lead incident', async () => {
    const w = world({ leases: [lease({ ends: ends(-7) })] })
    await w.run()
    await w.run(NOW + MIN)
    expect(over(w)).toHaveLength(1)
    expect(Object.keys(over(w)[0])).toEqual(['time', 'id', 'epic', 'story', 'reason', 'what', 'why', 'recommend', 'cleared', 'by'])
    expect(over(w)[0]).toMatchObject({ epic: '112', story: '112.6b', cleared: null, by: 'watchman' })
    expect(w.incidents().map((l) => [l.rule, l.level, l.state])).toEqual([['attention', 'lead', 'open']])
    expect(readdirSync(join(w.state, 'check-records', 'attention', 'app'))).toContain('112.jsonl')
  })
  it('a store that is a link is refused and named', async () => {
    const w = world({ leases: [lease({ ends: ends(-1) })] })
    mkdirSync(w.dir, { recursive: true, mode: 0o700 })
    const target = join(temp('kit-att-t-'), 'x')
    writeFileSync(target, '')
    symlinkSync(target, join(w.dir, '112.jsonl'))
    await w.run()
    expect(w.out.join('')).toContain('attention store refused')
    expect(readFileSync(target, 'utf8')).toBe('')
  })
})

describe('DW-11 only the watchman closes', () => {
  it('a repo whose name starts with _ opens and closes the same incident', async () => {
    const w = world({ leases: [lease({ ends: ends(-1), repo: '_app' })] })
    await w.run(NOW, new Map([['_app', new Set(['/nowhere/app'])]]))
    w.snap.leases = []
    await w.run(NOW + MIN, new Map([['_app', new Set(['/nowhere/app'])]]))
    const lines = w.incidents()
    expect(lines.map((l) => l.state)).toEqual(['open', 'done'])
    expect(lines[0].id).toBe(lines[1].id)
  })
  it('closes at the first pass where the reason no longer holds', async () => {
    const w = world({ leases: [lease({ ends: ends(-1) })] })
    await w.run()
    w.snap.leases = []
    await w.run(NOW + MIN)
    expect(over(w).map((l) => [l.cleared !== null, l.by])).toEqual([[false, 'watchman'], [true, 'watchman']])
    expect(w.incidents().map((l) => l.state)).toEqual(['open', 'done'])
  })
  it('an agent write to the store is refused by the records guard', async () => {
    await L.loadParser()
    const state = temp('kit-att-guard-')
    const system = { stateDir: () => state, home: () => state }
    const path = join(state, 'check-records', 'attention', 'app', '112.jsonl')
    expect(G.recordsWrite({ input: { tool_input: { file_path: path, content: '{"cleared": true}' } }, cwd: state, logs: L }, system)).toBe(true)
    expect(G.recordsWrite({ command: `echo '{"cleared": true}' >> ${path}`, cwd: state, logs: L }, system)).toBe(true)
  })
})

describe('DW-17 agent-idle', () => {
  it('comes from the silent-agent finding, with the agent id and story, and closes with it', async () => {
    const w = world()
    const folder = join(w.home, '.claude', 'projects', '-nowhere-app', 's', 'subagents')
    mkdirSync(folder, { recursive: true })
    const file = join(folder, 'agent-abc.jsonl')
    writeFileSync(file, [{ type: 'user', timestamp: new Date(NOW - 30 * MIN).toISOString(), message: { content: 'Story: 112.6b\nbuild it' } },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'sleep 1' } }] } }].map((l) => JSON.stringify(l)).join('\n'))
    utimesSync(file, new Date(NOW - 16 * MIN), new Date(NOW - 16 * MIN))
    w.findings = [{ rule: 'silent-agent', subject: 'agent-abc', repo: 'app', action: 'silent 16 min after a tool call' }]
    await w.run()
    const [one] = w.lines()
    expect(one).toMatchObject({ reason: 'agent-idle', story: '112.6b', epic: '112' })
    expect(one.what).toContain('agent-abc')
    w.findings = []
    await w.run(NOW + MIN)
    expect(w.lines().at(-1).cleared).not.toBeNull()
  })
  it('a quick pass reads no transcript and closes no idle item', async () => {
    const w = world()
    mkdirSync(join(w.home, '.claude', 'projects'), { recursive: true })
    w.findings = [{ rule: 'silent-agent', subject: 'agent-abc', repo: 'app', action: 'silent' }]
    await w.run()
    w.findings = []
    await w.run(NOW + MIN, undefined, { quick: true })
    expect(w.lines()).toHaveLength(1)
  })
})

describe('DW-18 queue-idle', () => {
  it('appends one delta a pass as the shared fixture does: two runs, sum 40, the name only where waited for', async () => {
    const w = world({ free: 8, queue: [wait('a', { arrival: NOW })] })
    for (const min of [10, 20, 24]) await w.run(NOW + min * MIN)
    w.snap.queue = [wait('b', { arrival: NOW + 60 * MIN, needs: ['test-db'] })]
    for (const min of [70, 76]) await w.run(NOW + min * MIN)
    w.snap.free.cpu = 7
    await w.run(NOW + 90 * MIN)
    await w.run(NOW + 100 * MIN)
    const lines = w.lines().filter((l) => l.cleared === null)
    expect(lines.map((l) => l.minutes)).toEqual(FIXTURE.map((l) => l.minutes))
    expect(lines.reduce((sum, l) => sum + l.minutes, 0)).toBe(40)
    expect(lines.map((l) => Object.keys(l))).toEqual(FIXTURE.map((l) => Object.keys(l)))
    expect(lines.map((l) => l.name)).toEqual(FIXTURE.map((l) => l.name))
    expect(lines.slice(0, 3).map((l) => Date.parse(l.since))).toEqual(FIXTURE.slice(0, 3).map((l) => Date.parse(l.since)))
    expect(w.incidents().filter((l) => l.state === 'open')).toHaveLength(2)
  })
  it('fewer than 8 free CPUs: no item', async () => {
    const w = world({ free: 7, queue: [wait('a')] })
    await w.run(NOW + 10 * MIN)
    expect(w.lines()).toEqual([])
  })
})

describe('DW-26 lease-overtime', () => {
  it('reports minutes over; a lease with no ends is skipped', async () => {
    const w = world({ leases: [lease({ ends: ends(-12) }), lease({ id: 'old' }), lease({ id: 'ok', ends: ends(5) })] })
    await w.run()
    expect(over(w)).toHaveLength(1)
    expect(over(w)[0].why).toContain('12 minutes')
  })
})

describe('DW-25 builder-heavy', () => {
  it('over a quarter of the CPUs for over 60 minutes in all', async () => {
    const big = (since) => [lease({ cpu: { grant: 6 }, since }), lease({ id: 'l2', cpu: { grant: 3 }, since })]
    const w = world({ leases: big(NOW - 50 * MIN) })
    const heavy = () => w.lines().filter((l) => l.reason === 'builder-heavy')
    await w.run()
    expect(heavy()).toEqual([])
    await w.run(NOW + 11 * MIN)
    expect(heavy()).toHaveLength(1)
    expect(heavy()[0].why).toContain('61 minutes')
    expect(heavy()[0].what).toContain('9 CPUs')
  })
  it('after a dip the time counts again from the pass before, not from the lease start (40, a dip, 45, 65)', async () => {
    const big = () => [lease({ cpu: { grant: 6 }, since: NOW - 40 * MIN }), lease({ id: 'l2', cpu: { grant: 3 }, since: NOW - 40 * MIN })]
    const w = world({ leases: big() })
    const heavy = () => w.lines().filter((l) => l.reason === 'builder-heavy')
    await w.run()
    w.snap.leases = [lease({ cpu: { grant: 2 }, since: NOW - 40 * MIN })]
    await w.run(NOW + 5 * MIN)
    w.snap.leases = big()
    await w.run(NOW + 10 * MIN)
    expect(heavy()).toEqual([])
    await w.run(NOW + 30 * MIN)
    expect(heavy()).toHaveLength(1)
    expect(heavy()[0].why).toContain('for 65 minutes')
  })
  it('exactly a quarter is not heavy', async () => {
    const w = world({ leases: [lease({ cpu: { grant: 8 }, since: NOW - 120 * MIN })] })
    await w.run()
    expect(w.lines()).toEqual([])
  })
})

describe('DW-23 stray-server', () => {
  const server = (extra = {}) => ({ pid: 77, port: 5000, cwd: '/nowhere/wt/x', ageS: 31 * 60, pgrp: 77, ...extra })
  const stray = async (o) => {
    const w = world({ trees: ['/nowhere/wt'], tmp: '/nowhere-tmp', ...o })
    await w.run()
    return { w, found: w.lines().filter((l) => l.reason === 'stray-server') }
  }
  it('an old server in a worktree with no lease is reported with pid, port, folder, age and the stop command', async () => {
    const { found } = await stray({ scanned: [server()] })
    expect(found).toHaveLength(1)
    expect(found[0].what).toContain('port 5000 (pid 77) in /nowhere/wt/x')
    expect(found[0].why).toContain('31 minutes')
    expect(found[0].recommend).toContain('node .saen/stop-server.mjs 5000')
  })
  it('a temporary folder counts only with the repo id in its path', async () => {
    expect((await stray({ scanned: [server({ cwd: '/nowhere-tmp/app-run' })] })).found).toHaveLength(1)
    expect((await stray({ scanned: [server({ cwd: '/nowhere-tmp/other' })] })).found).toEqual([])
  })
  it('young, standing, leased, or elsewhere: none', async () => {
    expect((await stray({ scanned: [server({ ageS: 60 })] })).found).toEqual([])
    expect((await stray({ scanned: [server()], standing: [{ port: 5000 }] })).found).toEqual([])
    expect((await stray({ scanned: [server()], leases: [lease({ pgid: 77 })] })).found).toEqual([])
    expect((await stray({ scanned: [server()], leases: [lease({ ports: [5000] })] })).found).toEqual([])
    expect((await stray({ scanned: [server({ cwd: '/elsewhere' })] })).found).toEqual([])
  })
  it('reads standingServices of the own repo of the server at its worktree, not the settings of the pass; unreadable: not reported', async () => {
    const own = (port) => (at) => ({ ok: true, settings: { standingServices: at === '/nowhere/wt' ? [{ port }] : [] } })
    expect((await stray({ scanned: [server()], settingsAt: own(5000) })).found).toEqual([])
    expect((await stray({ scanned: [server()], settingsAt: own(6000) })).found).toHaveLength(1)
    expect((await stray({ scanned: [server()], settingsAt: () => ({ ok: false, errors: ['bad'] }) })).found).toEqual([])
    const temp = (at) => ({ ok: true, settings: { standingServices: at === '/nowhere/app' ? [{ port: 5000 }] : [] } })
    expect((await stray({ scanned: [server({ cwd: '/nowhere-tmp/app-run' })], settingsAt: temp })).found).toEqual([])
  })
  it('a server in a story worktree goes to the story and its epic file, by folder name or by story branch', async () => {
    for (const [o, cwd] of [[{ trees: ['/nowhere/wt-12.1'] }, '/nowhere/wt-12.1/web'], [{ trees: ['/nowhere/wt'], branch: 'story/12.1-a' }, '/nowhere/wt/x']]) {
      const { w, found } = await stray({ scanned: [server({ cwd })], ...o })
      expect(found).toHaveLength(1)
      expect(found[0]).toMatchObject({ story: '12.1', epic: '12' })
      expect(found[0].recommend).toBe(`stop it from ${o.trees[0]} with: node .saen/stop-server.mjs 5000`)
      expect(readdirSync(w.dir)).toContain('12.jsonl')
      expect(readdirSync(w.dir)).not.toContain('unknown.jsonl')
    }
    const { found } = await stray({ scanned: [server({ cwd: '/nowhere-tmp/app-run' })] })
    expect(found[0].recommend).toContain('stop it by hand')
  })
  it('a system where nothing answers prints one not-checked line', async () => {
    const { w, found } = await stray({})
    w.scanned = null
    w.out.length = 0
    await w.run()
    expect(found).toEqual([])
    expect(w.out.filter((l) => l.includes('not checked'))).toHaveLength(1)
    expect(A.listeners({ platform: 'win32' })).toBeNull()
  })
})

describe('DW-22 the pass and the installed copy', () => {
  it('a pass runs the step from the module beside it', async () => {
    const w = world()
    const mods = { 'broker.mjs': { snapshot: () => ({ leases: [lease({ ends: ends(-3), repo: 'app' })], queue: [], free: { cpu: 0 } }) }, 'attention.mjs': A }
    const system = { ...w.system, here: () => '/nowhere', cwd: () => '/nowhere/app', wall: () => NOW, identity: () => ({ is: 'running', pid: 4242, bootId: 'b', start: 's' }),
      settings: () => ({ ok: true, settings: { watchman: { enabled: true, fix: 'off' } } }), exists: () => false, lstat: (p) => { try { return statSync(p) } catch { return undefined } },
      module: (name) => Promise.resolve(mods[name] ?? null), memory: () => ({ total: 1, available: 1 }), disk: () => ({ free: 500, total: 1000 }), processes: () => [], tail: () => null, unlink: rmSync }
    expect(await W.main(['pass'], system)).toBe(0)
    expect(w.lines().map((l) => l.reason)).toContain('lease-overtime')
  })
  it('watchman-install.mjs copies both new modules', () => {
    const text = readFileSync(join(CORE, 'watchman-install.mjs'), 'utf8')
    for (const name of ['attention.mjs', 'watchman-status.mjs']) expect(text).toContain(`'${name}'`)
  })
})
