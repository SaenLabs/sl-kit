/**
 * process-kit-attention.test.mjs — story 112.6 part b: the watchman's attention items (DW-10, 11, 17, 18, 23, 25, 26).
 *
 * A fake system and a fresh state folder per test: fake leases, waits and listening processes. No real process is
 * signalled. The queue-idle lines are built from the shared fixture tests/fixtures/attention/queue-idle.jsonl (C8).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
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

let A, W, G, L, R
beforeAll(async () => {
  const load = (path) => import(pathToFileURL(path).href)
  ;[A, W, G, L, R] = await Promise.all([load(join(CORE, 'attention.mjs')), load(join(CORE, 'watchman.mjs')), load(join(CORE, 'check-gate.mjs')),
    load(join(ROOT, 'kit', 'guard', '.saen', 'logs-guard.mjs')), load(join(CORE, 'run-ledger.mjs'))])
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
    out: (t) => w.out.push(t), err: (t) => w.out.push(t), listeners: () => (typeof w.scanned === 'function' ? w.scanned() : w.scanned),
    // the process list: each fake listener as a plain `node` with no terminal, or (table: 'real') this machine's, read only
    processTable: o.table === 'real' ? undefined : o.table ?? (() => new Map((Array.isArray(w.scanned) ? w.scanned : []).map((s) => [s.pid, { pid: s.pid, parent: 1, group: s.pgrp, tty: 0, start: 's1', name: 'node', exe: '/usr/bin/node' }]))),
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
  it('an old server in a worktree with no lease is reported with pid, port, folder, age; "look at it", no stop command (1.9.1 DW-4)', async () => {
    const { found } = await stray({ scanned: [server()] })
    expect(found).toHaveLength(1)
    expect(found[0].what).toContain('port 5000 (pid 77) in /nowhere/wt/x')
    expect(found[0].why).toContain('31 minutes')
    expect(found[0].recommend).toBe('look at it: port 5000, pid 77, program node, folder /nowhere/wt/x, 31 minutes old. An alert is not permission to stop a process.')
    expect(found[0].recommend).not.toContain('stop-server')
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
  it('a server in a live lease\'s scope, or under it, is leased; the same server is listed once the lease ends (R29)', async () => {
    const scope = 'user.slice/app.slice/saen-l1.scope'
    const listed = async (cgroup, leases) => {
      const w = world({ trees: ['/nowhere/wt'], tmp: '/nowhere-tmp', scanned: [server()], leases })
      w.system.cgroupOf = () => { if (cgroup === null) throw new Error('unreadable'); return `0::/${cgroup}\n` }
      await w.run()
      return w.lines().filter((l) => l.reason === 'stray-server').length
    }
    expect([await listed(scope, [lease({ scope })]), await listed(`${scope}/child`, [lease({ scope })])]).toEqual([0, 0])
    expect(await listed(scope, [])).toBe(1)
    expect([await listed(`${scope}x`, [lease({ scope })]), await listed(null, [lease({ scope })]), await listed(scope, [lease()])]).toEqual([1, 1, 1])
  })
  // lead's R14d (1.9.5 fix round): a full check's shard servers that left the lease's scope were called strays
  it('R14d: a server whose cwd is in a live lease\'s run folder, or whose ancestor is the lease\'s process, is not stray with its cgroup elsewhere', async () => {
    const id = '0123abcd-1111-4222-8333-444455556666'
    const boot = R.identity(process.pid).bootId
    const elsewhere = 'user.slice/user-1000.slice/user@1000.service/app.slice/app-x.scope'
    const listed = async (cwd, leases, table) => {
      const w = world({ trees: ['/nowhere/wt'], tmp: '/nowhere-tmp', scanned: [server({ cwd })], leases, ...(table ? { table } : {}) })
      w.system.cgroupOf = () => `0::/${elsewhere}\n`
      await w.run()
      return w.lines().filter((l) => l.reason === 'stray-server').length
    }
    const scoped = lease({ id, scope: `user.slice/user-1000.slice/user@1000.service/app.slice/saen-${id}.scope` })
    expect(await listed(`/nowhere/wt/tests/e2e/shots/verify-${id}/chain/shard-2/server`, [scoped])).toBe(0) // its run folder
    expect(await listed(`/nowhere/wt/tests/e2e/shots/verify-${id}/chain/shard-2/server`, [])).toBe(1) // the lease ended
    expect(await listed('/nowhere/wt/tests/e2e/shots/verify-other/chain/shard-2/server', [scoped])).toBe(1) // another run's folder
    const chain = () => new Map([[77, { pid: 77, parent: 60, group: 77, tty: 0, start: 's77', name: 'node', exe: null }], [60, { pid: 60, parent: 1, group: 60, tty: 0, start: 's60', name: 'node', exe: null }]])
    expect(await listed('/nowhere/wt/x', [lease({ id, pid: 60, start: 's60', bootId: boot })], chain)).toBe(0) // its ancestor is the lease's process
    expect(await listed('/nowhere/wt/x', [lease({ id, pid: 60, start: 'another', bootId: boot })], chain)).toBe(1) // that PID is another process now
  })
  it('a server in a story worktree goes to the story and its epic file, by folder name or by story branch', async () => {
    for (const [o, cwd] of [[{ trees: ['/nowhere/wt-12.1'] }, '/nowhere/wt-12.1/web'], [{ trees: ['/nowhere/wt'], branch: 'story/12.1-a' }, '/nowhere/wt/x']]) {
      const { w, found } = await stray({ scanned: [server({ cwd })], ...o })
      expect(found).toHaveLength(1)
      expect(found[0]).toMatchObject({ story: '12.1', epic: '12' })
      expect(found[0].recommend).toContain('look at it: port 5000, pid 77')
      expect(found[0].recommend).not.toContain('stop-server') // no kit run is shown to have started it (1.9.1 DW-4)
      expect(readdirSync(w.dir)).toContain('12.jsonl')
      expect(readdirSync(w.dir)).not.toContain('unknown.jsonl')
    }
    const { found } = await stray({ scanned: [server({ cwd: '/nowhere-tmp/app-run' })] })
    expect(found[0].recommend).toContain('look at it')
    expect(found[0].recommend).not.toContain('stop-server')
  })
  it('1.9.1 DW-4: the stop command only when the run ledger shows a kit run started the pid or an ancestor, with its start, this boot', async () => {
    const boot = R.identity(process.pid).bootId
    const table = (start) => () => new Map([[77, { pid: 77, parent: 70, group: 77, tty: 0, start: 's77', name: 'node', exe: null }], [70, { pid: 70, parent: 1, group: 70, tty: 0, start, name: 'npm', exe: null }]])
    const ledger = (w) => writeFileSync(join(w.state, 'run-ledger.jsonl'), `${JSON.stringify({ id: 'e1', repo: '/r', story: '12.1', kind: 'server', pid: 70, group: 70, bootId: boot, start: 's70', program: 'npm', ports: [], stack: null })}\n`, { mode: 0o600 })
    for (const [start, stops] of [['s70', true], ['s70-other', false]]) {
      const w = world({ trees: ['/nowhere/wt'], tmp: '/nowhere-tmp', scanned: [server()], table: table(start) })
      ledger(w)
      await w.run()
      const [one] = w.lines().filter((l) => l.reason === 'stray-server')
      if (stops) expect(one.recommend).toContain('the run ledger shows a kit run started it, so it may be stopped from /nowhere/wt with: node .saen/stop-server.mjs 5000')
      else expect(one.recommend).not.toContain('stop-server')
    }
  })
  it('1.9.1 DW-6: the next pass closes an open item the new rule would not list, and a 1.9.0 item with its stop command', async () => {
    const w = world({ trees: ['/nowhere/wt'], tmp: '/nowhere-tmp', scanned: [server()], table: () => new Map([[77, { pid: 77, parent: 1, group: 77, tty: 0, start: 's', name: 'claude', exe: null }]]) })
    mkdirSync(w.dir, { recursive: true, mode: 0o700 })
    const old = { time: new Date(NOW - MIN).toISOString(), id: 'stray-server-0123456789ab', epic: 'unknown', story: null, reason: 'stray-server', what: 'a server on port 5000 (pid 77) in /nowhere/wt/x',
      why: 'listening for 30 minutes with no lease and not a standing service', recommend: 'stop it from /nowhere/wt with: node .saen/stop-server.mjs 5000', cleared: null, by: 'watchman' }
    writeFileSync(join(w.dir, 'unknown.jsonl'), `${JSON.stringify(old)}\n`, { mode: 0o600 })
    await w.run()
    const lines = w.lines().filter((l) => l.id === old.id)
    expect(lines.at(-1).cleared).not.toBeNull()
    expect([...new Map(w.lines().map((l) => [l.id, l])).values()].filter((l) => l.cleared === null)).toEqual([]) // the claude-named server is not listed again
  })
  it('1.9.1 DW-3: a Claude program, an ancestor of one, a standing port of another known repo, and a terminal of its own: none', async () => {
    const t = (rows) => () => new Map(rows.map((r) => [r.pid, { group: r.pid, tty: 0, start: 's', exe: null, parent: 1, name: 'node', ...r }]))
    const other = temp('kit-att-other-')
    const known = new Map([['app', new Set(['/nowhere/app'])], ['other', new Set([other])]])
    const settingsAt = (at) => ({ ok: true, settings: { standingServices: at === other ? [{ port: 5000 }] : [] } })
    for (const o of [
      { table: t([{ pid: 77, name: 'claude' }]) },
      { table: t([{ pid: 77, name: '2.1.0', exe: '/opt/u/.local/share/claude/versions/2.1.0' }]) },
      { table: t([{ pid: 77 }, { pid: 78, parent: 77, name: 'claude' }]) },
      { table: t([{ pid: 77, tty: 34817 }]) },
      { known, settingsAt },
    ]) {
      const w = world({ trees: ['/nowhere/wt'], tmp: '/nowhere-tmp', scanned: [server()], ...o })
      await w.run(NOW, o.known)
      expect(w.lines().filter((l) => l.reason === 'stray-server')).toEqual([])
    }
    // a terminal a live Claude program holds is not "its own": a builder's server there is listed (DW-5)
    const w = world({ trees: ['/nowhere/wt'], tmp: '/nowhere-tmp', scanned: [server()], table: t([{ pid: 77, tty: 34817, parent: 78 }, { pid: 78, tty: 34817, name: 'claude' }]) })
    await w.run()
    expect(w.lines().filter((l) => l.reason === 'stray-server')).toHaveLength(1)
    // a known repo whose settings cannot be read: none listed, one line
    const u = world({ trees: ['/nowhere/wt'], tmp: '/nowhere-tmp', scanned: [server()], settingsAt: (at) => (at === other ? { ok: false } : { ok: true, settings: { standingServices: [] } }) })
    await u.run(NOW, known)
    expect(u.lines()).toEqual([])
    expect(u.out.join('')).toContain('cannot be read, so none is listed')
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

/**
 * Story 112.41 DW-7: real listeners, each started by this test (detached, so with no terminal, and ending when their
 * stdin closes), found by the real /proc scan and the real process list, read only. Only their age is made older.
 * Nothing is signalled by the code under test; afterAll signals only the children this file started.
 */
const has = (cmd) => !spawnSync(cmd, ['--version']).error
describe.skipIf(process.platform !== 'linux')('112.41 DW-7 stray-server with real processes', () => {
  const children = []
  let repo, bin
  const real = {}
  const LISTEN = "const s=require('net').createServer(()=>{});s.listen(0,'127.0.0.1',()=>console.log(s.address().port))"
  const start = async (code, { program = process.execPath, args = ['-e'], detached = true } = {}) => {
    const child = spawn(program, [...args, `${code};process.stdin.on('end',()=>process.exit(0)).resume()`], { cwd: repo, detached, stdio: ['pipe', 'pipe', 'inherit'] })
    children.push(child)
    const [line] = await once(child.stdout, 'data')
    return { child, port: Number(String(line).trim()) }
  }
  afterAll(() => {
    for (const child of children) { try { child.stdin.end() } catch {} }
    for (const child of children) if (child.exitCode === null && child.signalCode === null) { try { child.kill() } catch {} } // only our own children
  })
  beforeAll(async () => {
    const root = temp('kit-att-real-')
    repo = join(root, 'repo')
    bin = join(root, 'bin')
    for (const dir of [repo, join(bin, 'named'), join(bin, 'claude', 'versions')]) mkdirSync(dir, { recursive: true })
    const nodeFile = realpathSync(process.execPath)
    symlinkSync(nodeFile, join(bin, 'named', 'claude'))
    try { linkSync(nodeFile, join(bin, 'claude', 'versions', '2.1.0')) } catch { copyFileSync(nodeFile, join(bin, 'claude', 'versions', '2.1.0')) }
    const claude = JSON.stringify(join(bin, 'named', 'claude'))
    real.claude = await start(LISTEN, { program: join(bin, 'named', 'claude') })
    real.version = await start(LISTEN, { program: join(bin, 'claude', 'versions', '2.1.0') })
    real.parent = await start(`const c=require('child_process').spawn(${claude},['-e',"process.stdin.on('end',()=>process.exit(0)).resume()"],{stdio:['pipe','ignore','ignore']});process.stdin.on('end',()=>c.stdin.end());${LISTEN}`)
    real.standing = await start(LISTEN)
    real.plain = await start(LISTEN)
    real.ledger = await start(LISTEN)
    // a builder's session that still runs (a live `claude`) left a server: its child
    const relay = (program, code) => `const c=require('child_process').spawn(${program},['-e',${JSON.stringify(`${code};process.stdin.on('end',()=>process.exit(0)).resume()`)}],{stdio:['pipe','pipe','ignore']});c.stdout.once('data',(d)=>process.stdout.write(d));process.stdin.on('end',()=>c.stdin.end())`
    real.builder = await start(relay(claude, relay('process.execPath', LISTEN))) // this test -> node -> `claude` -> node listener
    // a broker run: its leader (recorded in the lease as pgid and pgidStart) started a server in a group of its own
    real.broker = await start(relay('process.execPath', LISTEN).replace("{stdio:", '{detached:true,stdio:'))
    if (has('script')) { // a listener with a terminal of its own (a new one from script, which no Claude program holds)
      const file = join(root, 'terminal.cjs')
      writeFileSync(file, `${LISTEN}\n`)
      const child = spawn('script', ['-qec', `${JSON.stringify(process.execPath)} ${JSON.stringify(file)}`, '/dev/null'], { cwd: repo, detached: true, stdio: ['pipe', 'pipe', 'ignore'] })
      children.push(child)
      const [line] = await once(child.stdout, 'data')
      real.terminal = { child, port: Number(String(line).trim()) }
    }
    for (let i = 0; i < 100 && !spawnSync('pgrep', ['-P', String(real.parent.child.pid)]).stdout?.toString().trim(); i += 1) await new Promise((r) => setTimeout(r, 20))
  })
  const pass = async (o = {}) => {
    const ports = new Set(Object.values(real).filter(Boolean).map((one) => one.port))
    const w = world({ trees: [repo], table: 'real', standing: [{ port: real.standing.port }], ...o })
    w.scanned = () => A.listeners({ platform: 'linux' }).filter((one) => ports.has(one.port) && one.cwd === repo).map((one) => ({ ...one, ageS: one.ageS + 3600 }))
    await w.run(NOW, new Map([['app', new Set([repo])]]))
    const found = w.lines().filter((l) => l.reason === 'stray-server')
    return { w, at: (one) => found.filter((l) => l.what.includes(`port ${one.port} `)) }
  }
  it('lists no Claude program, no program under a claude versions folder, no ancestor of a live one, no standing port', async () => {
    const { at } = await pass()
    for (const name of ['claude', 'version', 'parent', 'standing']) expect([name, at(real[name])]).toEqual([name, []])
  })
  it.skipIf(!has('script'))('lists no listener with a terminal of its own', async () => {
    expect(real.terminal).toBeDefined()
    const { at } = await pass()
    expect(at(real.terminal)).toEqual([])
  })
  it('a plain stray and a builder\'s server whose session still runs (DW-5): listed, "look at it", no stop command', async () => {
    const { at } = await pass()
    for (const one of [real.plain, real.builder]) {
      expect(at(one)).toHaveLength(1)
      expect(at(one)[0].recommend).toMatch(new RegExp(`^look at it: port ${one.port}, pid \\d+, program (node|claude), folder ${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}, \\d+ minutes old\\. An alert is not permission to stop a process\\.$`))
    }
  })
  it('one started by a broker run: not listed while its lease lives (its leader, with its start); after, no stop command', async () => {
    const leader = R.identity(real.broker.child.pid)
    const lease = { id: 'lb', class: 'builder', what: 'dev', repo: 'app', worktree: repo, since: NOW, cpu: { grant: 1 }, pid: process.pid, bootId: leader.bootId, start: 'other', pgid: real.broker.child.pid, pgidStart: leader.start }
    expect((await pass({ leases: [lease] })).at(real.broker)).toEqual([]) // held by the live run, in a group of its own
    expect((await pass({ leases: [{ ...lease, pgidStart: `${leader.start}9` }] })).at(real.broker)).toHaveLength(1) // another process by that pid
    const { at } = await pass() // the run has ended: the broker's log records no process of it
    expect(at(real.broker)).toHaveLength(1)
    expect(at(real.broker)[0].recommend).not.toContain('stop-server')
  })
  it('one recorded in the run ledger (pid and start, this boot): the stop command', async () => {
    const own = R.identity(real.ledger.child.pid)
    const { w, at } = await pass()
    expect(at(real.ledger)[0].recommend).not.toContain('stop-server')
    writeFileSync(join(w.state, 'run-ledger.jsonl'), `${JSON.stringify({ id: 'e1', repo: '/r', story: 's', kind: 'server', pid: own.pid, group: own.group, bootId: own.bootId, start: own.start, program: 'node', ports: [], stack: null })}\n`, { mode: 0o600 })
    w.scanned = () => A.listeners({ platform: 'linux' }).filter((one) => one.port === real.ledger.port).map((one) => ({ ...one, ageS: one.ageS + 3600 }))
    const items = A.strayItems({ system: w.system, snap: w.snap, now: NOW, flags: {}, findings: [], mods: {} }, new Map([['app', new Set([repo])]]), w.scanned())
    expect(items).toHaveLength(1)
    expect(items[0].recommend).toContain(`the run ledger shows a kit run started it, so it may be stopped from ${repo} with: node .saen/stop-server.mjs ${real.ledger.port}`)
  })
})

/**
 * Story 113.6: the status page's list shows one line a problem, the idle-CPU wait first, then by the minutes a
 * problem costs, each with its measure and what the watchman did.
 */
describe('113.6 the list on the status page', () => {
  const HEAD = /## Open attention items \((\d+)\)\n([\s\S]*?)(?=\n\n|$)/
  const page = (w, epic = '112') => readFileSync(join(w.dir, `${epic}-status.md`), 'utf8')
  const list = (w, epic) => (HEAD.exec(page(w, epic))?.[2] ?? '').split('\n').filter(Boolean)
  const servers = [1, 2, 3, 4, 5].map((n) => ({ pid: 70 + n, port: 5000 + n, cwd: '/nowhere/wt-112.6/x', ageS: 40 * 60, pgrp: 70 + n }))
  // two ports of one process are one problem
  const scanned = [...servers, { ...servers[0], port: 6001 }]
  const make = (o = {}) => world({ trees: ['/nowhere/wt-112.6'], tmp: '/nowhere-tmp', scanned, free: 16,
    leases: [lease({ ends: ends(60) })], queue: [wait('a', { what: 'unit run A' })], ...o })
  const idleFile = (w, text) => {
    mkdirSync(join(w.state, 'watchman'), { recursive: true, mode: 0o700 })
    writeFileSync(join(w.state, 'watchman', 'idle-wait.json'), text, { mode: 0o600 })
  }

  it('DW-2/DW-3: many small items and one wait: the idle-CPU wait is the first line', async () => {
    const w = make()
    await w.run(NOW + 12 * MIN)
    const rows = list(w)
    expect(rows[0]).toMatch(/^idle-CPU wait: 12 min \(target 0\) \| waiting: unit run A \| watcher: reported only$/)
    expect(rows.filter((r) => r.includes('queue-idle'))).toEqual([])
  })
  it('DW-1: then one row a problem, the most minutes first, each with its measure and what the watcher did', async () => {
    const w = make({ leases: [lease({ ends: ends(60) }), lease({ id: 'l9', what: 'late run', ends: ends(-20) })] })
    await w.run(NOW + 12 * MIN)
    const rows = list(w).slice(1)
    expect(rows[0]).toMatch(/^32 min \| lease-overtime 112\.6b \| late run \(lease l9\) \| 32 minutes past its end \| watcher: reported only \|/)
    const strays = rows.slice(1)
    expect(strays).toHaveLength(5) // 6 listeners, 5 processes
    expect(strays.every((r) => /^0 min \| stray-server .*\| listening 40 min \| watcher: reported only \|/.test(r))).toBe(true)
    expect(strays.filter((r) => r.includes('also port 6001'))).toHaveLength(1)
    expect(HEAD.exec(page(w))[1]).toBe(String(rows.length + 1))
  })
  it('DW-1: what the watcher already did comes from the fixes in its incidents, failures too', async () => {
    const w = make({ leases: [lease({ id: 'l9', what: 'late run', ends: ends(-20) })] })
    mkdirSync(join(w.state, 'incidents'), { recursive: true, mode: 0o700 })
    const fix = (id, rule, subject, state, action) => JSON.stringify({ id, time: new Date(NOW).toISOString(), level: 'fixed', rule, subject, action, state })
    writeFileSync(join(w.state, 'incidents', 'app.jsonl'), `${fix('i1', 'give-back', 'for a', 'done', '2 grants changed')}\n${fix('i2', 'rule6-stop', 'l9', 'open', 'failed: stop failed')}\n`, { mode: 0o600 })
    await w.run(NOW + 12 * MIN)
    const rows = list(w)
    expect(rows[0]).toContain('watcher: give-back: 2 grants changed')
    expect(rows[1]).toContain('watcher: rule6-stop: failed: stop failed')
  })
  it('DW-2: the figure the watchman wrote wins; 0 gives no standing line', async () => {
    const w = make()
    idleFile(w, '{"app": 47}')
    await w.run(NOW + 12 * MIN)
    expect(list(w)[0]).toMatch(/^idle-CPU wait: 47 min \(target 0\)/)
    idleFile(w, '{"app": 0}')
    await w.run(NOW + 13 * MIN)
    expect(page(w)).not.toContain('idle-CPU wait')
    expect(list(w).filter((r) => r.includes('queue-idle'))).toHaveLength(1) // the open item is still listed
    idleFile(w, 'not json')
    await w.run(NOW + 14 * MIN)
    expect(list(w)[0]).toMatch(/^idle-CPU wait: 14 min/) // counted from the waiting runs again
  })
  it('DW-2: a figure above 0 shows even when the repo has no other row', async () => {
    const w = world()
    idleFile(w, '{"app": 5}')
    await w.run()
    expect(list(w, 'unknown')[0]).toMatch(/^idle-CPU wait: 5 min \(target 0\) \| waiting: none now/)
  })
  it('DW-1: a problem fixed closes itself on the next pass, and the others stay', async () => {
    const w = make()
    await w.run(NOW + 12 * MIN)
    expect(list(w)[0]).toMatch(/^idle-CPU wait: 12 min/)
    w.snap.queue = []
    w.scanned = [servers[1]]
    await w.run(NOW + 13 * MIN)
    expect(page(w)).not.toContain('idle-CPU wait')
    expect(list(w)).toHaveLength(1)
    expect(list(w)[0]).toContain('port 5002')
    w.scanned = []
    await w.run(NOW + 14 * MIN)
    expect(page(w)).toContain('## Open attention items (0)')
    expect([...new Map(w.lines().map((l) => [l.id, l])).values()].filter((l) => l.cleared === null)).toEqual([])
  })
  it('a stray row keeps the sentence that an alert is no permission to stop it', async () => {
    const w = make({ scanned: [servers[0]] })
    await w.run(NOW + 12 * MIN)
    expect(list(w)[1]).toMatch(/\| look at it: [^|]*\. An alert is not permission to stop a process\.$/)
  })
  it('a waited count that is not a number starts again from 0', async () => {
    for (const bad of ['\n# x', -1000, '0x12']) {
      const w = make({ scanned: [] })
      idleFile(w, '{}')
      writeFileSync(join(w.state, 'watchman', 'attention.json'), JSON.stringify({ waited: { a: bad } }))
      await w.run(NOW + 12 * MIN)
      expect(list(w)).toEqual([expect.stringMatching(/^idle-CPU wait: 12 min /)])
      expect(JSON.parse(readFileSync(join(w.state, 'watchman', 'attention.json'), 'utf8')).waited).toEqual({ a: 12 })
    }
  })
  it('a forged store line: no NaN, the page is still written, a fix with no subject is credited to no row', async () => {
    const w = make({ scanned, queue: [] })
    mkdirSync(w.dir, { recursive: true, mode: 0o700 })
    mkdirSync(join(w.state, 'incidents'), { recursive: true, mode: 0o700 })
    writeFileSync(join(w.state, 'incidents', 'app.jsonl'), `${JSON.stringify({ id: 'i', level: 'fixed', rule: 'sweep', action: 'other', state: 'done' })}\n`, { mode: 0o600 })
    writeFileSync(join(w.dir, '112.jsonl'), `${JSON.stringify({ time: 'junk', id: 'pid 71', epic: '112', story: null, reason: 'agent-idle', what: 'forged', recommend: 'r', cleared: null })}\n`, { mode: 0o600 })
    await w.run(NOW)
    const [forged] = list(w).filter((r) => r.includes('forged'))
    expect(forged).toMatch(/^0 min \| .*\| watcher: reported only \|/)
    expect(list(w)).toHaveLength(6)
    expect(page(w)).not.toContain('NaN')
  })
  it('a written figure that is no finite number is not used, and a link is not followed', async () => {
    for (const bad of ['{"app": 1e400}', '{"app": true}', '{"app": "9"}']) {
      const w = make({ scanned: [] })
      idleFile(w, bad)
      await w.run(NOW + 12 * MIN)
      expect(list(w)[0]).toMatch(/^idle-CPU wait: 12 min /)
    }
    const w = make({ scanned: [] })
    const target = join(temp('kit-att-t-'), 'x')
    writeFileSync(target, '{"app": 99}', { mode: 0o600 })
    mkdirSync(join(w.state, 'watchman'), { recursive: true, mode: 0o700 })
    symlinkSync(target, join(w.state, 'watchman', 'idle-wait.json'))
    await w.run(NOW + 12 * MIN)
    expect(list(w)[0]).toMatch(/^idle-CPU wait: 12 min /)
  })
  it('the page stays under 8 KB: the cheapest rows are left out, never the first line', async () => {
    const many = Array.from({ length: 80 }, (_, i) => ({ pid: 100 + i, port: 7000 + i, cwd: '/nowhere/wt-112.6/x', ageS: 40 * 60, pgrp: 100 + i }))
    const w = make({ scanned: many, queue: Array.from({ length: 30 }, (_, i) => wait(`w${i}`, { what: `run ${'z'.repeat(70)}` })) })
    await w.run(NOW + 12 * MIN)
    expect(Buffer.byteLength(page(w))).toBeLessThan(8 * 1024)
    expect(list(w)[0]).toMatch(/^idle-CPU wait: 360 min/)
    expect(page(w)).toMatch(/\d+ cheaper rows not shown/)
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
