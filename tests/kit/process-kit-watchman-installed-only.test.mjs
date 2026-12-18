/**
 * process-kit-watchman-installed-only.test.mjs — story 116.14: the installed watcher runs the passes of this machine.
 *
 * The state folder is one per user, and any repo's copy of the kit can run `node .saen/watchman.mjs pass` against it.
 *   (1) `watchman install` records the installed kit version in <state>/watchman/installed.json (0600); uninstall
 *       removes it.
 *   (2) `pass` from a copy of another kit version, with neither --installed nor --dry-run, writes nothing, escalates
 *       nothing and notifies nothing: one line, exit 0. The same version, no record, --dry-run and --installed run as
 *       before.
 *   (3) the installed pass judges every open item again and closes what its rules would not raise now: a stray-server
 *       item an older copy opened for a live Claude session is closed (a state write only); an item whose rule still
 *       holds stays open.
 *
 * Every test runs with a test system: temporary home and state folders, a fake systemctl, a fake process list and
 * fake listeners. No process is started, stopped or signalled.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const ROOT = join(__dirname, '..', '..')
const CORE = join(ROOT, 'kit', 'core', '.saen')
const T0 = Date.UTC(2026, 11, 18, 13, 0, 0)
const MIN = 60_000
const ON = { watchman: { enabled: true, everyMin: 5, fix: 'off' } }

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let I, W, A, R
beforeAll(async () => {
  const load = (name) => import(pathToFileURL(join(CORE, name)).href)
  ;[I, W, A, R] = await Promise.all([load('watchman-install.mjs'), load('watchman.mjs'), load('attention.mjs'), load('watchman-rules.mjs')])
})

/** A .saen folder holding a lock of `version` (and, for install, every file install copies). */
function copyOf(version, all = false) {
  const here = temp('kit-wio-here-')
  if (all) for (const file of I.COPIES) copyFileSync(join(CORE, file), join(here, file))
  if (version !== null) writeFileSync(join(here, 'process-kit.lock.json'), JSON.stringify({ kitVersion: version }))
  return here
}

/** Every file of a folder, with its bytes and mode: equal before and after means nothing was written. */
function snapshot(dir) {
  if (!existsSync(dir)) return {}
  return Object.fromEntries(readdirSync(dir, { recursive: true }).sort().map((name) => {
    const path = join(dir, name)
    const stat = statSync(path)
    return [name, stat.isDirectory() ? `dir ${stat.mode & 0o777}` : `${stat.mode & 0o777} ${readFileSync(path, 'base64')}`]
  }))
}

// ── (1) the record ──────────────────────────────────────────────────────────

/** An install test system: fake systemctl and loginctl, temporary home and state. */
function installLab(version = '1.9.5', { enable = 0 } = {}) {
  const l = { home: temp('kit-wio-home-'), state: temp('kit-wio-state-'), here: copyOf(version, true), out: [], err: [], node: temp('kit-wio-node-') }
  writeFileSync(join(l.node, 'node'), '#!/bin/sh\n')
  chmodSync(join(l.node, 'node'), 0o755)
  l.system = {
    ...I.SYSTEM, platform: 'linux', uid: process.getuid(), user: () => 'tester', home: () => l.home, stateDir: () => l.state, here: () => l.here,
    headFile: (dir, name) => { try { return readFileSync(join(dir, name)) } catch { return null } }, top: () => '/work/repo-a', execPath: () => join(l.node, 'node'),
    repo: () => 'repo-a', now: () => T0, out: (line) => l.out.push(line), err: (line) => l.err.push(line), which: () => null,
    run: (file, args) => (file === 'systemctl' ? { code: args[1] === 'enable' ? enable : 0, text: args[1] === 'is-active' ? 'active\n' : '' } : file === 'loginctl' ? { code: 0, text: 'Linger=yes\n' } : { code: 127, text: '' }),
  }
  return l
}
const record = (state) => join(state, 'watchman', 'installed.json')

describe('116.14 (1): install records the installed kit version', () => {
  it('install writes watchman/installed.json { version, at }, mode 0600; installedVersion reads it', async () => {
    const l = installLab('1.9.5')
    expect(I.install(ON, l.system)).toBe(0)
    expect(JSON.parse(readFileSync(record(l.state), 'utf8'))).toEqual({ version: '1.9.5', at: new Date(T0).toISOString() })
    expect(statSync(record(l.state)).mode & 0o777).toBe(0o600)
    const V = await import(pathToFileURL(join(CORE, 'watchman-version.mjs')).href)
    expect(V.installedVersion(l.system)).toBe('1.9.5')
    expect(V.copyVersion(join(l.state, 'watchman', '1.9.5'))).toBe('1.9.5') // the installed copy names its version by timer.json
  })
  it('the same install again keeps the record; another version replaces it; uninstall removes it', () => {
    const l = installLab('1.9.5')
    expect(I.install(ON, l.system)).toBe(0)
    rmSync(record(l.state))
    expect(I.install(ON, l.system)).toBe(0) // nothing to do: the record is written again
    expect(JSON.parse(readFileSync(record(l.state), 'utf8')).version).toBe('1.9.5')
    l.here = copyOf('1.9.6', true)
    expect(I.install(ON, l.system)).toBe(0)
    expect(JSON.parse(readFileSync(record(l.state), 'utf8')).version).toBe('1.9.6')
    expect(I.uninstall(l.system)).toBe(0)
    expect(existsSync(record(l.state))).toBe(false)
  })
  it('an install whose systemctl fails records nothing', () => {
    const l = installLab('1.9.5', { enable: 1 })
    expect(I.install(ON, l.system)).toBe(1)
    expect(existsSync(record(l.state))).toBe(false)
  })
  it('the installed copy holds watchman-version.mjs', () => {
    expect(I.COPIES).toContain('watchman-version.mjs')
  })
})

// ── (2) another copy's pass ─────────────────────────────────────────────────

const overtime = { id: 'l1', pid: 900, class: 'builder', what: 'tests', since: T0 - 5 * MIN, ends: new Date(T0 - 3 * MIN).toISOString(), repo: 'app', worktree: '/nowhere/app', cpu: { grant: 2 } }

/** A pass test system as the attention tests build it, with a copy of `copy` and an installed record of `installed`;
 * `copied`: the installed copy's watchman.mjs is there too (as install leaves it). */
function passLab({ copy = '1.9.5', installed = '1.9.5', copied = true, world = {} } = {}) {
  const l = { home: temp('kit-wio-home-'), state: temp('kit-wio-state-'), here: copyOf(copy), out: [], escalated: 0, notified: 0 }
  mkdirSync(join(l.state, 'leases'), { mode: 0o700 })
  if (installed !== null) {
    mkdirSync(join(l.state, 'watchman'), { mode: 0o700 })
    writeFileSync(record(l.state), JSON.stringify({ version: installed, at: new Date(T0 - MIN).toISOString() }), { mode: 0o600 })
    if (copied) {
      mkdirSync(join(l.state, 'watchman', installed), { mode: 0o700 })
      writeFileSync(join(l.state, 'watchman', installed, 'watchman.mjs'), '')
    }
  }
  const snap = world.snap ?? { leases: [overtime], queue: [], free: { cpu: 0 } }
  const install = { SYSTEM: {}, escalate: () => { l.escalated += 1; return [] }, installedSettings: () => ({ ok: true, settings: ON }) }
  const mods = { 'broker.mjs': { snapshot: () => snap }, 'attention.mjs': A, 'watchman-install.mjs': install }
  l.system = {
    platform: 'linux', pid: 4242, uid: process.getuid(), home: () => l.home, stateDir: () => l.state, cpus: () => 32, tmpdir: () => '/nowhere-tmp',
    here: () => l.here, cwd: () => '/nowhere/app', wall: () => T0, now: () => T0, identity: () => ({ is: 'running', pid: 4242, bootId: 'b', start: 's' }),
    out: (t) => l.out.push(t), err: (t) => l.out.push(t), settings: () => ({ ok: true, settings: { ...ON, standingServices: [] } }),
    git: (top, args) => (args[0] === 'worktree' ? { ok: true, text: 'worktree /nowhere/wt\n' } : { ok: false, text: '' }),
    exists: () => false, lstat: (p) => { try { return statSync(p) } catch { return undefined } }, unlink: rmSync,
    module: (name) => Promise.resolve(mods[name] ?? null), memory: () => ({ total: 1, available: 1 }), disk: () => ({ free: 500, total: 1000 }),
    processes: () => [], tail: () => null, listeners: () => world.scanned ?? [], processTable: () => world.table ?? new Map(),
    run: () => { l.notified += 1; return { code: 0, text: '' } }, which: () => '/fake/notify-send',
  }
  return l
}
const LINE = 'watchman: the installed watcher (1.9.5) runs passes on this machine; this copy is 1.9.2\n'

describe('116.14 (2): a pass from a copy of another kit version', () => {
  it('writes nothing (the state folder is byte-identical), escalates and notifies nothing, prints exactly one line, exit 0', async () => {
    const l = passLab({ copy: '1.9.2' })
    const before = snapshot(l.state)
    expect(await W.main(['pass'], l.system)).toBe(0)
    expect(l.out).toEqual([LINE])
    expect(snapshot(l.state)).toEqual(before)
    expect([l.escalated, l.notified]).toEqual([0, 0])
  })
  it('--quick (the broker\'s pass) is held the same way; a copy naming no version is "unknown"', async () => {
    const l = passLab({ copy: '1.9.2' })
    const before = snapshot(l.state)
    expect(await W.main(['pass', '--quick'], l.system)).toBe(0)
    expect(l.out).toEqual([LINE])
    expect(snapshot(l.state)).toEqual(before)
    const n = passLab({ copy: null })
    expect(await W.main(['pass'], n.system)).toBe(0)
    expect(n.out).toEqual(['watchman: the installed watcher (1.9.5) runs passes on this machine; this copy is unknown\n'])
  })
  it('the same version runs the pass as before: the item is written and escalate runs', async () => {
    const l = passLab({ copy: '1.9.5' })
    expect(await W.main(['pass'], l.system)).toBe(0)
    expect(l.out.join('')).not.toContain('the installed watcher')
    expect(l.out.join('')).toContain('opened lead attention app')
    expect(l.escalated).toBe(1)
  })
  it('no installed record: the pass runs as before, whatever the copy', async () => {
    const l = passLab({ copy: '1.9.2', installed: null })
    expect(await W.main(['pass'], l.system)).toBe(0)
    expect(l.out.join('')).toContain('opened lead attention app')
    expect(l.escalated).toBe(1)
  })
  it('last review L-B: a record with no installed copy behind it silences nothing: the pass runs as with no record', async () => {
    const l = passLab({ copy: '1.9.2', copied: false })
    expect(await W.main(['pass'], l.system)).toBe(0)
    expect(l.out.join('')).not.toContain('the installed watcher')
    expect(l.out.join('')).toContain('opened lead attention app')
    expect(l.escalated).toBe(1)
    const k = passLab({ copy: '1.9.2', copied: false })
    mkdirSync(join(k.state, 'watchman', '1.9.5', 'watchman.mjs'), { recursive: true }) // a folder by that name is no copy
    expect(await W.main(['pass'], k.system)).toBe(0)
    expect(k.out.join('')).toContain('opened lead attention app')
  })
  it('--dry-run keeps working from another copy: it prints what it would do and writes nothing', async () => {
    const l = passLab({ copy: '1.9.2' })
    const before = snapshot(l.state)
    expect(await W.main(['pass', '--dry-run'], l.system)).toBe(0)
    expect(l.out.join('')).not.toContain('the installed watcher')
    expect(l.out.join('')).toContain('watchman: would add attention')
    expect(snapshot(l.state)).toEqual(before)
    expect(l.escalated).toBe(0)
  })
  it('--installed is never held, whatever the copy says', async () => {
    const l = passLab({ copy: '1.9.2' })
    expect(await W.main(['pass', '--installed'], l.system)).toBe(0)
    expect(l.out.join('')).not.toContain('the installed watcher')
    expect(l.out.join('')).toContain('opened lead attention app')
    expect(l.escalated).toBe(1)
  })
})

describe('116.14 (2b, lead ruling): the broker\'s quick pass of a differing copy runs the installed copy', () => {
  let LOG
  beforeAll(async () => { LOG = await import(pathToFileURL(join(CORE, 'broker-log.mjs')).href) })
  const kick = (l) => {
    const detached = []
    const system = { ...LOG.SYSTEM, stateDir: () => l.state, here: () => l.here, cwd: () => '/nowhere/app', detach: (program, args, cwd) => detached.push({ program, args, cwd }) }
    writeFileSync(join(l.here, 'watchman.mjs'), '')
    LOG.kickWatchman(ON, system)
    return detached
  }
  const installedCopy = (l, version = '1.9.5') => {
    const dir = join(l.state, 'watchman', version)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, 'watchman.mjs'), '')
    return dir
  }
  it('a differing copy starts `node <state>/watchman/<v>/watchman.mjs pass --quick --installed` in that folder', () => {
    const l = passLab({ copy: '1.9.2' })
    const dir = installedCopy(l)
    expect(kick(l)).toEqual([{ program: process.execPath, args: [join(dir, 'watchman.mjs'), 'pass', '--quick', '--installed'], cwd: dir }])
  })
  it('the same version, or no record, starts its own quick pass as before', () => {
    for (const l of [passLab({ copy: '1.9.5' }), passLab({ copy: '1.9.2', installed: null })]) {
      expect(kick(l)).toEqual([{ program: process.execPath, args: [join(l.here, 'watchman.mjs'), 'pass', '--quick'], cwd: '/nowhere/app' }])
    }
  })
  it('a missing installed folder, or a record that names no version, does not throw', () => {
    const l = passLab({ copy: '1.9.2', copied: false })
    expect(() => kick(l)).not.toThrow()
    expect(kick(l)).toEqual([])
    mkdirSync(join(l.state, 'watchman', '1.9.5', 'watchman.mjs'), { recursive: true }) // not a regular file: nothing starts
    expect(kick(l)).toEqual([])
    rmSync(join(l.state, 'watchman', '1.9.5'), { recursive: true })
    writeFileSync(record(l.state), JSON.stringify({ version: '../../x' }), { mode: 0o600 })
    expect(kick(l)).toEqual([{ program: process.execPath, args: [join(l.here, 'watchman.mjs'), 'pass', '--quick'], cwd: '/nowhere/app' }])
  })
})

// ── (3) the installed pass judges every open item again ─────────────────────

describe('116.14 (3): the installed pass closes what its rules would not raise now', () => {
  const server = (pid, port) => ({ pid, port, cwd: `/nowhere/wt/s${pid}`, ageS: 40 * 60, pgrp: pid })
  // pid 77: a live Claude session (its exe under a claude/versions/ folder); pid 78: a plain node server, a real stray
  const table = new Map([[77, { pid: 77, parent: 1, group: 77, tty: 0, start: 's77', name: '2.1.0', exe: '/opt/u/.local/share/claude/versions/2.1.0' }],
    [78, { pid: 78, parent: 1, group: 78, tty: 0, start: 's78', name: 'node', exe: '/usr/bin/node' }]])
  const store = (l) => join(l.state, 'check-records', 'attention', 'app')
  const lines = (l) => readdirSync(store(l)).filter((n) => n.endsWith('.jsonl')).flatMap((n) => readFileSync(join(store(l), n), 'utf8').trim().split('\n').map((x) => JSON.parse(x)))
  const newest = (l) => new Map(lines(l).map((one) => [one.id, one]))
  const incidents = (l) => readFileSync(join(l.state, 'incidents', 'app.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x))

  it('an older copy\'s stray-server item for a live Claude session is closed (a state write only); a real stray stays open', async () => {
    const l = passLab({ copy: '1.9.5', world: { snap: { leases: [], queue: [], free: { cpu: 0 } }, scanned: [server(77, 5077), server(78, 5078)], table } })
    writeFileSync(join(l.state, 'watchman', 'repos.json'), JSON.stringify({ app: ['/nowhere/app'] }), { mode: 0o600 })
    // what an older copy wrote, in its own wording: the item and its lead incident
    mkdirSync(store(l), { recursive: true, mode: 0o700 })
    const old = { time: new Date(T0 - 2 * MIN).toISOString(), id: 'stray-server-0123456789ab', epic: 'unknown', story: null, reason: 'stray-server', what: 'a server on port 5077 (pid 77) in /nowhere/wt/s77',
      why: 'listening for 38 minutes with no lease and not a standing service', recommend: 'stop it from /nowhere/wt with: node .saen/stop-server.mjs 5077', cleared: null, by: 'watchman' }
    writeFileSync(join(store(l), 'unknown.jsonl'), `${JSON.stringify(old)}\n`, { mode: 0o600 })
    mkdirSync(join(l.state, 'incidents'), { mode: 0o700 })
    const oldIncident = { id: R.incidentId('attention', 'app', old.id), time: old.time, level: 'lead', rule: 'attention', subject: old.id, action: 'stray-server: ...', state: 'open' }
    writeFileSync(join(l.state, 'incidents', 'app.jsonl'), `${JSON.stringify(oldIncident)}\n`, { mode: 0o600 })

    expect(await W.main(['pass', '--installed'], l.system)).toBe(0)
    const after = newest(l)
    expect(after.get(old.id).cleared).toBe(new Date(T0).toISOString())
    expect(incidents(l).filter((one) => one.id === oldIncident.id).at(-1).state).toBe('done')
    const open = [...after.values()].filter((one) => one.cleared === null)
    expect(open.map((one) => one.what)).toEqual(['a server on port 5078 (pid 78) in /nowhere/wt/s78']) // the live session is not raised again
    expect(l.notified).toBe(0) // nothing signalled or started: only state lines

    // the next installed pass: the real stray still holds, so its item stays open; the closed one stays closed
    const count = lines(l).length
    expect(await W.main(['pass', '--installed'], l.system)).toBe(0)
    expect(lines(l).length).toBe(count)
    expect([...newest(l).values()].filter((one) => one.cleared === null).map((one) => one.what)).toEqual(['a server on port 5078 (pid 78) in /nowhere/wt/s78'])
  })
})
