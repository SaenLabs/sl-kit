/**
 * process-kit-broker-soft.test.mjs — story 117.4: soft CPU limits on macOS (`kit/core/.saen/broker-soft.mjs`, started
 * from `kit/core/.saen/broker-run.mjs`; the watchman's `soft-limit` rule in watchman-rules.mjs and watchman-checks.mjs).
 *
 * macOS has no cgroups, so a lease over its CPU grant + 0.5 for 30 s (from its first sample over) gets its process group reniced to 10 (absolute
 * form, once a process, only below 10) and one `soft-limit` event (restored: false: an unprivileged user cannot lower a
 * nice value back). ps, renice, the clock and the timer are injected here: nothing is started and nothing is reniced.
 *
 * KIT_BROKER_SOFT_SCRIPT, KIT_BROKER_LOG_SCRIPT, KIT_WATCHMAN_RULES_SCRIPT and KIT_WATCHMAN_CHECKS_SCRIPT can name
 * other copies (to show these tests failing on missing ones).
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SOFT_SCRIPT = process.env.KIT_BROKER_SOFT_SCRIPT ?? join(CORE, 'broker-soft.mjs')
const LOG_SCRIPT = process.env.KIT_BROKER_LOG_SCRIPT ?? join(CORE, 'broker-log.mjs')
const RULES_SCRIPT = process.env.KIT_WATCHMAN_RULES_SCRIPT ?? join(CORE, 'watchman-rules.mjs')
const CHECKS_SCRIPT = process.env.KIT_WATCHMAN_CHECKS_SCRIPT ?? join(CORE, 'watchman-checks.mjs')
const MIN = 60_000

let soft
let LOG
let R
let Checks
beforeAll(async () => {
  soft = await import(pathToFileURL(SOFT_SCRIPT).href)
  LOG = await import(pathToFileURL(LOG_SCRIPT).href)
  R = await import(pathToFileURL(RULES_SCRIPT).href)
  Checks = await import(pathToFileURL(CHECKS_SCRIPT).href)
})

const START = 'Fri Dec 18 18:00:00 2026' // the group leader's lstart (TZ=UTC, as run-ledger.mjs reads it on macOS)
const LATER = 'Fri Dec 18 18:00:05 2026'
const EARLIER = 'Fri Dec 18 17:59:00 2026'
const GROUP = 1000
const LEASE = { id: 'aaaaaaaa-1111-4222-8333-444455556666', class: 'builder', what: 'busy loops', repo: 'repo-a', cpu: { min: 1, max: 1, grant: 1 } }
const ROOT = { pid: GROUP, start: START }

/** One ps line: pid ppid pgid nice %cpu lstart, as `ps -A -ww -o pid= -o ppid= -o pgid= -o nice= -o %cpu= -o lstart=`. */
const line = ({ pid, ppid = 1, pgid, nice = 0, cpu = 0, start = LATER }) => `${String(pid).padStart(5)} ${String(ppid).padStart(5)} ${String(pgid).padStart(5)} ${String(nice).padStart(3)} ${cpu.toFixed(1).padStart(5)} ${start}`
const BROKER = [{ pid: 40, pgid: 40, start: EARLIER }, { pid: 50, ppid: 40, pgid: 50, start: EARLIER }]
const BUSY = [{ pid: GROUP, ppid: 50, pgid: GROUP, start: START }, { pid: 1001, ppid: GROUP, pgid: GROUP, cpu: 100 }, { pid: 1002, ppid: GROUP, pgid: GROUP, cpu: 100 }]
const OTHER = [{ pid: 2000, ppid: 1, pgid: 2000, cpu: 400, start: EARLIER }, { pid: 2001, ppid: 2000, pgid: 2000, cpu: 300 }]

/** A fake macOS: ps from `rows`, renice recorded (answer: its result), the clock and the timer driven by the test. */
function mac({ rows = [...BROKER, ...BUSY, ...OTHER], platform = 'darwin', answer = () => ({ ok: true }) } = {}) {
  const lab = { rows, now: 0, tick: null, ended: false, renices: [], events: [], err: [], psCalls: 0 }
  lab.system = {
    platform,
    pid: 50,
    ps: () => { lab.psCalls += 1; return typeof lab.rows === 'function' ? lab.rows() : lab.rows === null ? null : `${lab.rows.map(line).join('\n')}\n` },
    renice: (pid, value) => { lab.renices.push([pid, value]); return answer(pid, value) },
    now: () => lab.now,
    err: (text) => lab.err.push(text),
    log: (event) => lab.events.push(event),
    every: (ms, fn) => { lab.every = ms; lab.tick = fn; return () => { lab.ended = true } },
  }
  /** Moves the clock to `at` (ms) and runs one sample. */
  lab.at = (at) => { lab.now = at; lab.tick() }
  return lab
}
const watch = (lab, root = ROOT, lease = LEASE) => soft.watchSoft(lease, () => root, lab.system)

describe('117.4 the sample and the members of a lease', () => {
  it('reads ps rows: %cpu / 100 as cores (over 100 for a process on more than one core), lstart as UTC seconds', () => {
    const lab = mac({ rows: [...BROKER, { pid: GROUP, pgid: GROUP, cpu: 250.5, start: START }] })
    const rows = soft.sample(lab.system)
    expect(rows.find((one) => one.pid === GROUP)).toEqual({ pid: GROUP, ppid: 1, pgid: GROUP, nice: 0, cpu: 2.505, start: START, startS: Date.UTC(2026, 11, 18, 18, 0, 0) / 1000 })
  })

  it('ps missing, failing or throwing gives null, never a throw; a row of another shape is skipped', () => {
    for (const ps of [() => null, () => { throw new Error('ENOENT') }, () => undefined]) expect(soft.sample({ ...mac().system, ps })).toBeNull()
    expect(soft.sample({ ...mac().system, ps: () => 'garbage\n  12 1 12 0 1.0 not a date\n' })).toEqual([])
  })

  it('only the group of the lease: never another group, the broker or its parents, or a process older than the group', () => {
    const rows = soft.sample(mac({ rows: [...BROKER, ...BUSY, ...OTHER, { pid: 1003, ppid: 1, pgid: GROUP, start: EARLIER }] }).system)
    expect(soft.membersOf(rows, ROOT, { pid: 50 }).map((one) => one.pid)).toEqual([GROUP, 1001, 1002])
    // a broker that were inside the group (it never is: the command leads a group of its own): it and its parents left out
    const inside = soft.sample(mac({ rows: [...BROKER, ...BUSY, { pid: 1004, ppid: 1001, pgid: GROUP }] }).system)
    expect(soft.membersOf(inside, ROOT, { pid: 1004 }).map((one) => one.pid)).toEqual([1002])
  })

  it('a leader whose start differs (its group number used again) or a leader gone: no member at all', () => {
    const rows = soft.sample(mac().system)
    expect(soft.membersOf(rows, { pid: GROUP, start: LATER }, { pid: 50 })).toEqual([])
    expect(soft.membersOf(rows.filter((one) => one.pid !== GROUP), ROOT, { pid: 50 })).toEqual([])
    expect(soft.membersOf(rows, undefined, { pid: 50 })).toEqual([])
  })
})

describe('117.4 the watch: over for 30 s, reniced once, one event', () => {
  it('samples every 5 s; over for 29 s: nothing; at 30 s: each process of the group reniced to 10 (absolute) and one event', () => {
    const lab = mac()
    watch(lab)
    expect(lab.every).toBe(5_000)
    for (const at of [5_000, 10_000, 15_000, 20_000, 25_000, 29_000]) lab.at(at)
    expect(lab.renices).toEqual([])
    expect(lab.events).toEqual([])
    lab.at(30_000)
    expect(lab.renices).toEqual([[GROUP, 10], [1001, 10], [1002, 10]])
    expect(lab.events).toEqual([{ type: 'soft-limit', lease: LEASE.id, class: 'builder', what: 'busy loops', repo: 'repo-a', usedCpu: 2, grant: 1, overSince: new Date(0).toISOString(), overS: 30, reniced: 3, failed: 0, restored: false, reason: expect.stringContaining('cannot lower a nice value back') }])
    expect(lab.err.join('')).toMatch(/used 2 CPUs for 30 s, over its grant of 1: 3 of its processes now run at nice 10 until it ends/)
  })

  // 1.9.6 review (M2): the 30 s run from the first sample over (it ran from the sample before, 25 s observed), so the
  // first over sample at 30 s fires at 60 s, not 55 s
  it('30 s from the first sample over at the 5 s pace; a sample under (grant + 0.5 or less) starts the count again', () => {
    const lab = mac()
    watch(lab)
    for (const at of [5_000, 10_000, 15_000, 20_000]) lab.at(at)
    lab.rows = [...BROKER, ...BUSY.map((one) => ({ ...one, cpu: one.cpu === undefined ? 0 : 75 }))] // 1.5 cores: not over
    lab.at(25_000)
    lab.rows = [...BROKER, ...BUSY, ...OTHER]
    for (const at of [30_000, 35_000, 40_000, 45_000, 50_000, 55_000]) lab.at(at)
    expect(lab.renices).toEqual([])
    lab.at(60_000)
    expect(lab.renices).toHaveLength(3)
    expect(lab.events).toHaveLength(1)
  })

  it('never twice: the same processes are not reniced again and no second event; a process that joins later is reniced, with no event', () => {
    const lab = mac()
    watch(lab)
    for (let at = 5_000; at <= 30_000; at += 5_000) lab.at(at)
    for (let at = 35_000; at <= 120_000; at += 5_000) lab.at(at)
    expect(lab.renices).toHaveLength(3)
    lab.rows = [...BROKER, ...BUSY.map((one) => ({ ...one, nice: 10 })), { pid: 1003, ppid: 1001, pgid: GROUP, cpu: 50 }, ...OTHER]
    lab.at(125_000)
    lab.at(130_000)
    expect(lab.renices).toEqual([[GROUP, 10], [1001, 10], [1002, 10], [1003, 10]])
    expect(lab.events).toHaveLength(1)
  })

  it('a process at nice 10 or more is left as it is (renice -n would add; the absolute form is used only below 10)', () => {
    const lab = mac({ rows: [...BROKER, { pid: GROUP, ppid: 50, pgid: GROUP, start: START, nice: 10 }, { pid: 1001, ppid: GROUP, pgid: GROUP, cpu: 300, nice: 15 }, { pid: 1002, ppid: GROUP, pgid: GROUP, nice: 4 }] })
    watch(lab)
    for (let at = 5_000; at <= 30_000; at += 5_000) lab.at(at)
    expect(lab.renices).toEqual([[1002, 10]])
    expect(lab.events[0]).toMatchObject({ reniced: 1, failed: 0, restored: false })
  })

  it("another group's processes, the broker and its parents are never reniced", () => {
    const lab = mac({ rows: [...BROKER, ...BUSY, ...OTHER, { pid: 3000, ppid: 1, pgid: 3000, cpu: 800 }] })
    watch(lab)
    for (let at = 5_000; at <= 120_000; at += 5_000) lab.at(at)
    expect(lab.renices.map(([pid]) => pid)).toEqual([GROUP, 1001, 1002])
  })

  it('a reused group number (the leader seen with a later start) or a process older than the group: untouched', () => {
    const lab = mac({ rows: [...BROKER, { pid: GROUP, ppid: 1, pgid: GROUP, start: LATER, cpu: 400 }, { pid: 1001, pgid: GROUP, cpu: 400 }] })
    watch(lab)
    for (let at = 5_000; at <= 120_000; at += 5_000) lab.at(at)
    expect(lab.renices).toEqual([])
    expect(lab.events).toEqual([])
    const old = mac({ rows: [...BROKER, ...BUSY, { pid: 999, ppid: 1, pgid: GROUP, start: EARLIER, cpu: 100 }] })
    watch(old)
    for (let at = 5_000; at <= 30_000; at += 5_000) old.at(at)
    expect(old.renices.map(([pid]) => pid)).toEqual([GROUP, 1001, 1002])
  })

  it('renice refused (EPERM) or throwing: counted as failed, never retried, never a throw; still one event', () => {
    const lab = mac({ answer: (pid) => { if (pid === 1001) throw new Error('boom'); return pid === 1002 ? { ok: false, why: 'Operation not permitted' } : { ok: true } } })
    watch(lab)
    expect(() => { for (let at = 5_000; at <= 90_000; at += 5_000) lab.at(at) }).not.toThrow()
    expect(lab.renices).toEqual([[GROUP, 10], [1001, 10], [1002, 10]])
    expect(lab.events).toEqual([expect.objectContaining({ reniced: 1, failed: 2, restored: false })])
    expect(lab.err.join('')).toMatch(/\(2 could not be reniced\)/)
  })

  it('ps missing or failing: one plain line, no event, no throw; an ended group (no row): no event', () => {
    const lab = mac({ rows: null })
    watch(lab)
    expect(() => { for (let at = 5_000; at <= 60_000; at += 5_000) lab.at(at) }).not.toThrow()
    expect(lab.err).toEqual([expect.stringMatching(/^broker: \/bin\/ps could not be read, so this run's CPU is not watched .* the run goes on\n$/)])
    lab.rows = () => { throw new Error('spawn failed') }
    expect(() => lab.at(65_000)).not.toThrow()
    expect(lab.err).toHaveLength(1)
    const gone = mac({ rows: [...BROKER, ...OTHER] })
    watch(gone)
    for (let at = 5_000; at <= 60_000; at += 5_000) gone.at(at)
    expect(gone.events).toEqual([])
    expect(gone.renices).toEqual([])
  })

  it('before the command runs (no group yet) nothing is sampled; stop() ends the timer and later ticks do nothing', () => {
    const lab = mac()
    let root
    const w = soft.watchSoft(LEASE, () => root, lab.system)
    lab.at(5_000)
    expect(lab.psCalls).toBe(0)
    root = ROOT
    lab.at(10_000)
    expect(lab.psCalls).toBe(1)
    w.stop()
    expect(lab.ended).toBe(true)
    for (let at = 15_000; at <= 120_000; at += 5_000) lab.at(at)
    expect(lab.psCalls).toBe(1)
    expect(lab.renices).toEqual([])
  })

  it('the real timer is unref()ed: the watch never keeps the broker process alive', () => {
    const text = readFileSync(SOFT_SCRIPT, 'utf8')
    expect(text).toMatch(/every: \(ms, fn\) => \{ const timer = setInterval\(fn, ms\); timer\.unref\?\.\(\)/)
    expect(text).not.toMatch(/process\.kill|\.kill\(|SIG[A-Z]+/)
    expect(text).toContain("spawnSync('/usr/bin/renice', [String(value), '-p', String(pid)]")
    expect(text).not.toMatch(/'-n'|'-g'/)
  })
})

describe('117.4 Linux unchanged', () => {
  it('on Linux (or any other platform) the watch never starts: no timer, no ps, no renice', () => {
    for (const platform of ['linux', 'win32', 'freebsd']) {
      const lab = mac({ platform })
      const w = watch(lab)
      expect(lab.tick).toBeNull()
      expect(lab.psCalls).toBe(0)
      expect(() => w.stop()).not.toThrow()
    }
  })

  it('a lease with no CPU grant: no watch', () => {
    const lab = mac()
    watch(lab, ROOT, { ...LEASE, cpu: undefined })
    expect(lab.tick).toBeNull()
  })

  it('broker-run.mjs loads broker-soft.mjs on macOS only, and stops its watch with the lease', () => {
    const text = readFileSync(join(CORE, 'broker-run.mjs'), 'utf8')
    expect(text).toContain("system.platform === 'darwin' ? await LOG.optional('broker-soft.mjs', system) : null")
    expect(text).toContain('soft?.watchSoft(lease, () => ({ pid: facts.pgid, start: facts.pgidStart }), LOG.moduleSystem(soft, system))')
    expect(text).toContain('attempt(() => softWatch?.stop())')
  })
})

describe('117.4 the event type and the watchman rule', () => {
  it('soft-limit is an event type of broker-log.mjs', () => {
    expect(LOG.TYPES).toContain('soft-limit')
  })

  it('kit.json ships broker-soft.mjs', () => {
    const kit = readFileSync(join(__dirname, '..', '..', 'kit', 'kit.json'), 'utf8')
    expect(kit).toContain('".saen/broker-soft.mjs"')
  })

  const NOW = Date.parse('2026-12-18T19:00:00Z')
  const lease = { ...LEASE, since: NOW - 20 * MIN }
  const event = (overMin) => ({ type: 'soft-limit', lease: LEASE.id, usedCpu: 2, grant: 1, overSince: new Date(NOW - overMin * MIN).toISOString() })
  const look = (soft, used = null) => ({ queue: [], leases: [lease], free: null, now: NOW, gap: 0, idle: {}, used: () => used, silent: () => 0, soft: () => soft })
  const softOnly = (found) => found.filter((one) => one.rule === 'soft-limit')

  // 1.9.6 review (M4): the item says what was measured (reniced N min ago, what it used then, its grant), not that the
  // lease is over its grant for 10 min; it was "used 2 CPUs, grant 1, 10 min; at nice 10"
  it('the watchman lists a lease reniced 10 min ago as a lead item, and not before', () => {
    expect(softOnly(R.measureFindings(look(event(9.9))))).toEqual([])
    const found = softOnly(R.measureFindings(look(event(10))))
    expect(found).toEqual([{ rule: 'soft-limit', subject: LEASE.id, repo: 'repo-a', target: { lease: LEASE.id }, action: "builder 'busy loops' reniced 10 min ago (it used 2 CPUs, grant 1)" }])
    expect(R.decide(found, {})).toEqual([{ rule: 'soft-limit', level: 'lead', subject: LEASE.id, act: 'report', repo: 'repo-a' }])
    expect(softOnly(R.measureFindings(look(undefined)))).toEqual([])
  })

  // 1.9.6 review (M4): a reading under the grant cleared it, but on macOS there is no reading (cpuUsed is Linux only),
  // so the item stays while the lease lives, whatever the reading; it was cleared by a reading of 1.4
  it('the item stays while the lease lives, whatever the reading, and goes with the lease', () => {
    for (const used of [1.4, 1.6, undefined]) expect(softOnly(R.measureFindings(look(event(12), used)))).toHaveLength(1)
    expect(softOnly(R.measureFindings({ ...look(event(12)), leases: [] }))).toEqual([])
  })

  it('watchman-checks.mjs measures reads the soft-limit events on macOS only, and checks the rule each pass', () => {
    const run = (platform) => {
      const asked = []
      const found = { rules: [], list: [] }
      const ctx = { system: { platform, lstat: () => undefined }, state: '/nonexistent', now: NOW, snap: { leases: [lease], queue: [], free: null }, flags: { dryRun: true },
        find: (rules, list) => { found.rules.push(...[rules].flat()); found.list.push(...list) },
        io: { readJson: (path, otherwise) => otherwise, writeOwn: () => {}, ownDir: () => null },
        mods: { caps: {}, log: { history: (filter) => (asked.push(filter), [event(11)]) } }, sys: () => ({}), act: () => null }
      Checks.measures(ctx)
      return { asked, found }
    }
    const onMac = run('darwin')
    expect(onMac.asked).toEqual([{ type: 'soft-limit' }])
    expect(onMac.found.rules).toContain('soft-limit')
    expect(softOnly(onMac.found.list)).toHaveLength(1)
    const onLinux = run('linux')
    expect(onLinux.asked).toEqual([])
    expect(softOnly(onLinux.found.list)).toEqual([])
  })
})
