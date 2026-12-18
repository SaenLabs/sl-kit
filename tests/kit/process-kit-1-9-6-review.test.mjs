/**
 * process-kit-1-9-6-review.test.mjs — the fixes of the 1.9.6 final review: the soft-limit streak (M2), the node check
 * on macOS (M3), the soft-limit watchman item (M4), the macOS memory of a lease (M9), and the LaunchAgent's PATH,
 * uninstall, unload wait and log read (L1 to L4).
 *
 * No test touches the real ~/Library or the real home: home and state are temporary folders, launchctl and ps are
 * fakes, and nothing is started or reniced. KIT_196_CORE can name another kit/core/.saen (to show these tests failing
 * on the copy before the fixes).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { closeSync, copyFileSync, existsSync, ftruncateSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = process.env.KIT_196_CORE ?? join(__dirname, '..', '..', 'kit', 'core', '.saen')
const LABEL = 'io.saenlabs.kit.watchman'
const LAUNCHCTL = '/bin/launchctl'
const ON = { watchman: { enabled: true, everyMin: 10 } }
const MIN = 60_000
const uid = process.getuid()

const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
function temp(prefix = 'kit-196-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  if (!d.startsWith(`${realpathSync(tmpdir())}${sep}`)) throw new Error('refused: not a temporary folder')
  scratch.push(d)
  return d
}

let W
let L
let soft
let R
let caps
beforeAll(async () => {
  const load = (name) => import(pathToFileURL(join(CORE, name)).href)
  ;[W, L, soft, R, caps] = await Promise.all(['watchman-install.mjs', 'watchman-launchd.mjs', 'broker-soft.mjs', 'watchman-rules.mjs', 'broker-caps.mjs'].map(load))
})

// ── a fake Mac for the LaunchAgent (as process-kit-watchman-launchd.test.mjs) ──

function mac({ stuck = false } = {}) {
  const l = { home: temp('kit-196-home-'), state: temp('kit-196-state-'), here: temp('kit-196-here-'), node: temp('kit-196-node-'), out: [], err: [], calls: [], loaded: new Set(), stuck }
  for (const file of W.COPIES) copyFileSync(join(CORE, file), join(l.here, file))
  writeFileSync(join(l.here, 'process-kit.lock.json'), JSON.stringify({ kitVersion: '1.9.6' }))
  writeFileSync(join(l.node, 'node'), '#!/bin/sh\n', { mode: 0o755 })
  const NOT_LOADED = { code: 113, text: 'Could not find service\n' }
  const fake = (args) => {
    const target = (args[1] ?? '').split('/').slice(2).join('/')
    if (args[0] === 'bootout') return l.loaded.has(target) ? (l.stuck || l.loaded.delete(target), { code: 0, text: '' }) : NOT_LOADED
    if (args[0] === 'print') return l.loaded.has(target) ? { code: 0, text: 'runs = 1\nlast exit code = 0\n' } : NOT_LOADED
    if (args[0] === 'print-disabled') return { code: 0, text: 'disabled services = {\n}\n' }
    if (args[0] === 'bootstrap') {
      const name = args[2].split('/').pop().replace(/\.plist$/, '')
      return l.loaded.has(name) ? { code: 5, text: 'Bootstrap failed: 5: Input/output error\n' } : (l.loaded.add(name), { code: 0, text: '' })
    }
    return { code: 64, text: 'usage' }
  }
  l.system = {
    ...W.SYSTEM,
    platform: 'darwin',
    uid,
    user: () => 'tester',
    home: () => l.home,
    stateDir: () => l.state,
    here: () => l.here,
    headFile: (dir, name) => { try { return readFileSync(join(dir, name)) } catch { return null } },
    top: () => '/work/repo-a',
    execPath: () => join(l.node, 'node'),
    repo: () => 'repo-a',
    now: () => Date.UTC(2026, 11, 18, 12),
    wall: () => Date.UTC(2026, 11, 18, 12),
    out: (line) => l.out.push(line),
    err: (line) => l.err.push(line),
    sleep: () => {},
    label: () => undefined,
    run: (file, args) => (l.calls.push([file, ...args].join(' ')), file === LAUNCHCTL ? fake(args) : { code: 127, text: '' }),
  }
  return l
}
const plist = (l) => join(l.home, 'Library', 'LaunchAgents', `${LABEL}.plist`)
const installedJson = (l) => join(l.state, 'watchman', 'installed.json')
const incidents = (l) => (existsSync(join(l.state, 'incidents', 'repo-a.jsonl')) ? readFileSync(join(l.state, 'incidents', 'repo-a.jsonl'), 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)) : [])

// ── the soft-limit watch (M2) ──

const START = 'Fri Dec 18 18:00:00 2026'
const LATER = 'Fri Dec 18 18:00:05 2026'
const EARLIER = 'Fri Dec 18 17:59:00 2026'
const GROUP = 1000
const LEASE = { id: 'aaaaaaaa-1111-4222-8333-444455556666', class: 'builder', what: 'busy loops', repo: 'repo-a', cpu: { min: 1, max: 1, grant: 1 } }
const psLine = ({ pid, ppid = 1, pgid, nice = 0, cpu = 0, start = LATER }) => `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${String(pgid).padStart(5)} ${String(nice).padStart(3)} ${cpu.toFixed(1).padStart(5)} ${start}`
const BROKER = [{ pid: 40, pgid: 40, start: EARLIER }, { pid: 50, ppid: 40, pgid: 50, start: EARLIER }]
const busy = (cpu) => [...BROKER, { pid: GROUP, ppid: 50, pgid: GROUP, start: START }, { pid: 1001, ppid: GROUP, pgid: GROUP, cpu }, { pid: 1002, ppid: GROUP, pgid: GROUP, cpu }]
const [OVER, UNDER] = [busy(100), busy(70)] // 2 CPUs over a grant of 1; 1.4: at or under grant + 0.5

function watched() {
  const lab = { rows: UNDER, now: 0, tick: null, renices: [], events: [] }
  const system = {
    platform: 'darwin', pid: 50, ps: () => `${lab.rows.map(psLine).join('\n')}\n`,
    renice: (pid, value) => (lab.renices.push([pid, value]), { ok: true }), now: () => lab.now, err: () => {},
    log: (event) => lab.events.push(event), every: (ms, fn) => { lab.tick = fn; return () => {} },
  }
  soft.watchSoft(LEASE, () => ({ pid: GROUP, start: START }), system)
  lab.at = (at, rows) => { lab.rows = rows; lab.now = at; lab.tick() }
  return lab
}

describe('M2: the soft-limit streak starts at its first sample over and a gap restarts it', () => {
  it('under before a sleep of 40 s, over after: no renice on that one reading; the streak runs 30 s from it', () => {
    const lab = watched()
    for (const at of [5_000, 10_000, 15_000, 20_000]) lab.at(at, UNDER)
    lab.at(60_000, OVER) // the Mac slept (or the broker was suspended) for 40 s
    expect([lab.renices, lab.events]).toEqual([[], []])
    for (const at of [65_000, 70_000, 75_000, 80_000, 85_000]) lab.at(at, OVER)
    expect(lab.renices).toEqual([])
    lab.at(90_000, OVER)
    expect(lab.renices).toHaveLength(3)
    expect(lab.events).toEqual([expect.objectContaining({ overSince: new Date(60_000).toISOString(), overS: 30 })])
  })

  it('over before a gap longer than two intervals and over after: the streak restarts after the gap', () => {
    const lab = watched()
    for (const at of [5_000, 10_000, 15_000]) lab.at(at, OVER)
    lab.at(26_000, OVER) // 11 s since the last sample: over 2 x 5 s
    for (const at of [31_000, 36_000, 41_000, 46_000, 51_000]) lab.at(at, OVER)
    expect(lab.renices).toEqual([])
    lab.at(56_000, OVER)
    expect(lab.events).toEqual([expect.objectContaining({ overSince: new Date(26_000).toISOString(), overS: 30 })])
  })

  it('a gap of two intervals or less keeps the streak', () => {
    const lab = watched()
    lab.at(5_000, OVER)
    lab.at(15_000, OVER) // 10 s: two intervals
    for (const at of [20_000, 25_000, 30_000]) lab.at(at, OVER)
    expect(lab.renices).toEqual([])
    lab.at(35_000, OVER)
    expect(lab.events).toEqual([expect.objectContaining({ overSince: new Date(5_000).toISOString(), overS: 30 })])
  })

  it('30 s observed from the first sample over: the sample 25 s after it does not fire, the one 30 s after it does', () => {
    const lab = watched()
    lab.at(5_000, UNDER)
    for (const at of [10_000, 15_000, 20_000, 25_000, 30_000, 35_000]) lab.at(at, OVER) // six samples over: 25 s from the first
    expect([lab.renices, lab.events]).toEqual([[], []])
    lab.at(40_000, OVER)
    expect(lab.events).toEqual([expect.objectContaining({ overSince: new Date(10_000).toISOString(), overS: 30 })])
  })
})

// ── the node check on macOS (M3) ──

describe('M3: on macOS the node check reads the plist and opens timer-node-missing when its node is gone', () => {
  it('installed: ok; node gone (brew upgrade removed the Cellar folder): missing and one owner incident; back: done', () => {
    const l = mac()
    expect(W.install(ON, l.system)).toBe(0)
    expect(W.checkNode(l.system)).toBe('ok')
    expect(incidents(l)).toEqual([])
    rmSync(join(l.node, 'node'))
    expect(W.checkNode(l.system)).toBe('missing')
    expect(W.checkNode(l.system)).toBe('missing') // one open at a time
    const lines = incidents(l)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ level: 'owner', rule: 'timer-node-missing', state: 'open', subject: `the timer's node is gone from ${l.node}` })
    writeFileSync(join(l.node, 'node'), '#!/bin/sh\n', { mode: 0o755 })
    expect(W.checkNode(l.system)).toBe('ok')
    expect(incidents(l).at(-1)).toEqual({ ...lines[0], state: 'done' })
  })

  it('no kit plist: null, nothing opened, launchctl not asked', () => {
    const l = mac()
    expect(W.checkNode(l.system)).toBe(null)
    expect([incidents(l), l.calls]).toEqual([[], []])
  })
})

// ── the soft-limit watchman item (M4) ──

describe('M4: the soft-limit item says what was measured and stays until the lease ends', () => {
  const NOW = Date.parse('2026-12-18T19:00:00Z')
  const lease = { ...LEASE, since: NOW - 30 * MIN }
  const event = { type: 'soft-limit', lease: LEASE.id, usedCpu: 2, grant: 1, overSince: new Date(NOW - 12.5 * MIN).toISOString(), overS: 30, time: new Date(NOW - 12 * MIN).toISOString() }
  const look = (used, leases = [lease]) => ({ queue: [], leases, free: null, now: NOW, gap: 0, idle: {}, used: () => used, silent: () => 0, soft: () => event })
  const found = (one) => R.measureFindings(one).filter((x) => x.rule === 'soft-limit')

  it('reniced N min ago (from the event time), what it used then and its grant; no claim of 10 min over', () => {
    expect(found(look(null))).toEqual([{ rule: 'soft-limit', subject: LEASE.id, repo: 'repo-a', target: { lease: LEASE.id }, action: "builder 'busy loops' reniced 12 min ago (it used 2 CPUs, grant 1)" }])
    const row = R.RULES.find((one) => one.id === 'soft-limit')
    expect(row.symptom).toMatch(/reniced/)
    expect(row.symptom).not.toMatch(/over its CPU grant|for 10 min/)
  })

  it('no reading on macOS, a reading under or over: the item stays; the lease gone: no item (its incident closes)', () => {
    for (const used of [null, undefined, 1.4, 1.6]) expect(found(look(used))).toHaveLength(1)
    expect(found(look(null, []))).toEqual([])
  })
})

// ── the macOS memory of a lease (M9) ──

describe("M9 (lead): a lease's memory on macOS is its command's group, not the run's own pid", () => {
  const PS_ARGS = ['-A', '-ww', '-o', 'pid=', '-o', 'pgid=', '-o', 'rss=', '-o', 'lstart=']
  const ROWS = [
    { pid: 50, pgid: 50, rss: 16_000, start: EARLIER }, // the broker run (lease.pid)
    { pid: GROUP, pgid: GROUP, rss: 1_000, start: START }, // the command's group leader
    { pid: 1001, pgid: GROUP, rss: 2_000, start: LATER },
    { pid: 999, pgid: GROUP, rss: 4_000, start: EARLIER }, // a process older than the group: a PID used again
    { pid: 2000, pgid: 2000, rss: 8_000, start: EARLIER }, // another group
  ]
  const row = (one) => `${String(one.pid).padStart(5)} ${String(one.pgid).padStart(5)} ${String(one.rss).padStart(8)} ${one.start}`
  const lease = { id: LEASE.id, pid: 50, pgid: GROUP, pgidStart: START }
  /** A fake ps: the whole table for -A; for `-o rss= -g <pid>` (the old reading) the rss of that group. */
  const system = (rows = ROWS, calls = []) => ({
    platform: 'darwin',
    tool: (file, args) => {
      calls.push([file, ...args])
      if (args.includes('-g')) return { text: `${rows.filter((one) => one.pgid === Number(args.at(-1))).map((one) => String(one.rss).padStart(6)).join('\n')}\n` }
      return { text: `${rows.map(row).join('\n')}\n` }
    },
  })

  it("sums the group's members (bytes): never the broker's own group, another group or a process older than the group", () => {
    const calls = []
    expect(caps.useOf(lease, system(ROWS, calls))).toBe((1_000 + 2_000) * 1024)
    expect(calls).toEqual([['/bin/ps', ...PS_ARGS]])
  })

  it('a group number used again (its leader seen with another start) or a leader gone: 0', () => {
    expect(caps.useOf({ ...lease, pgidStart: LATER }, system())).toBe(0)
    expect(caps.useOf(lease, system(ROWS.filter((one) => one.pid !== GROUP)))).toBe(0)
  })

  it('ps missing, failing or throwing, or a lease with no group yet: null (unread)', () => {
    expect(caps.useOf(lease, { platform: 'darwin', tool: () => ({ why: 'missing' }) })).toBe(null)
    expect(caps.useOf(lease, { platform: 'darwin', tool: () => { throw new Error('spawn failed') } })).toBe(null)
    expect(caps.useOf({ id: LEASE.id, pid: 50 }, system())).toBe(null)
  })

  it('Linux is unchanged: the /proc tree of lease.pid, no ps', () => {
    const proc = { '/proc/50/stat': '50 (node) S 1 50 50', '/proc/50/status': 'VmRSS:\t  300 kB\n', '/proc/51/stat': '51 (a b) c) S 50 50 50', '/proc/51/status': 'VmRSS:\t  200 kB\n' }
    const linux = { platform: 'linux', readDir: () => ['50', '51', 'self'], readFile: (path) => { if (path in proc) return Buffer.from(proc[path]); throw new Error('ENOENT') }, tool: () => { throw new Error('no ps on Linux') } }
    expect(caps.useOf(lease, linux)).toBe(500 * 1024)
  })
})

// ── the LaunchAgent (L1 to L4) ──

describe('L1 to L4: the LaunchAgent', () => {
  it("L1: the plist's PATH has /usr/local/bin and /opt/homebrew/bin (docker on a Mac), after the node's folder", () => {
    const text = L.plistText({ node: '/opt/n/bin/node', copy: '/c', state: { path: '/s', overridden: false }, everyMin: 10 })
    expect(text).toContain('<key>PATH</key><string>/opt/n/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>')
  })

  it('L2: uninstall with the plist already deleted still boots the loaded job out', () => {
    const l = mac()
    expect(W.install(ON, l.system)).toBe(0)
    rmSync(plist(l)) // deleted by hand: the job stays loaded
    l.calls.length = 0
    l.out.length = 0
    expect(W.uninstall(l.system)).toBe(0)
    expect(l.calls).toEqual([`${LAUNCHCTL} bootout gui/${uid}/${LABEL}`])
    expect(l.loaded.size).toBe(0)
    expect(existsSync(installedJson(l))).toBe(false)
  })

  it('L3: a bootout still pending after 5 s: exit 1 "still unloading", no bootstrap, the plist and installed.json kept', () => {
    const l = mac()
    expect(W.install(ON, l.system)).toBe(0)
    l.stuck = true
    l.calls.length = 0
    l.err.length = 0
    expect(W.install(ON, l.system)).toBe(1)
    expect(l.err).toEqual([`watchman: the agent ${LABEL} is still unloading after 5 s: run install again`])
    expect(l.calls.filter((c) => c.includes(' bootstrap '))).toEqual([])
    expect([existsSync(plist(l)), existsSync(installedJson(l))]).toEqual([true, true])
  })

  it('L4: status reads only the tail of the pass log: a log over 2 GiB (too large to read whole) still gets the EPERM line', () => {
    const l = mac()
    expect(W.install(ON, l.system)).toBe(0)
    const log = join(l.state, 'watchman', 'launchd.log')
    const fd = openSync(log, 'w')
    try {
      ftruncateSync(fd, 2 ** 31 + 4096) // sparse: no disk used
      writeSync(fd, "Error: EPERM: operation not permitted, scandir '~/Documents/repo'\n", 2 ** 31 + 4096)
    } finally {
      closeSync(fd)
    }
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    expect(l.out.filter((line) => line.includes('cannot read repos in Documents'))).toHaveLength(1)
    writeFileSync(log, `EPERM\n${'x'.repeat(64 * 1024)}\n`) // EPERM only before the last 64 KiB: no line
    l.out.length = 0
    expect(W.status(l.system)).toBe(0)
    expect(l.out.filter((line) => line.includes('cannot read repos in Documents'))).toEqual([])
  })
})
