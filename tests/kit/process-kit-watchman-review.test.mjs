/**
 * process-kit-watchman-review.test.mjs — story 118.7: the watchman's rule `full-before-review`
 * (`kit/core/.saen/watchman-review.mjs`), its wiring in watchman.mjs, and the status note about an older installed
 * watcher.
 *
 * The rule's cases run review(ctx, known, system) with a pass context of the test's own and a fake review gate and
 * stores (the module's SYSTEM). Two cases use the real gate: a git repo on an epic's integration branch with a final
 * lease on it, judged by review-gate.mjs, once through review() and once through a whole `watchman.mjs pass`.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const R = await import(join(CORE, 'watchman-review.mjs'))
const W = await import(join(CORE, 'watchman.mjs'))
const REC = await import(join(CORE, 'review-record.mjs'))
const RULES = await import(join(CORE, 'watchman-rules.mjs'))
const LOG = await import(join(CORE, 'broker-log.mjs'))
const NOW = Date.parse('2026-12-21T12:00:00Z')
const MIN = 60_000
const C1 = 'a'.repeat(40)
const C2 = 'b'.repeat(40)
const RUN = 'w0123456789ab-20261221T110000000-0123abcd'
const L1 = '11111111-1111-4111-8111-111111111111'
const L2 = '22222222-2222-4222-8222-222222222222'
const EPIC = '7-demo'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  chmodSync(dir, 0o700)
  scratch.push(dir)
  return dir
}
const iso = (ms) => new Date(ms).toISOString()

const lease = (extra = {}) => ({ id: L1, class: 'final', what: `${RUN} review r000000000001`, since: NOW - 20 * MIN, repo: 'app', worktree: '/work/app', ...extra })
const start = (id, at, kind = 'final') => ({ v: 1, time: iso(at), op: 'start', id, epic: EPIC, kind, commit: C1 })
const done = (id, at) => ({ v: 1, time: iso(at), op: 'done', id, findings: [], attested: 'self' })
const record = (extra = {}) => ({ v: 1, time: iso(NOW - 30 * MIN), kind: 'full-run', story: null, epic: EPIC, commit: C1, clean: true, files: [], exit: 0, signal: null, ranS: 600, lease: L2, what: 'pass', argv: 'c'.repeat(64), ...extra })

/** A pass context and the fake gate and stores: o.rule (reviewRule's answer, or a function), o.lines, o.records,
 * o.leases, o.events, o.branch (the integration branch's tip, or null), o.readFails. */
function lab(o = {}) {
  const state = temp('kit-wm-review-')
  const l = { found: [], asked: [], git: [] }
  l.ctx = {
    now: NOW, snap: { leases: o.leases ?? [] }, notes: [], checked: new Set(),
    system: {
      stateDir: () => state,
      exists: (path) => path === '/work/app',
      git: (top, args) => {
        l.git.push(args)
        if (args[0] === 'rev-parse' && args.includes('HEAD^{commit}')) return { ok: true, text: `${o.head ?? C1}\n` }
        if (args[0] === 'rev-parse') return o.branch === null ? { ok: false, text: '' } : { ok: true, text: `${o.branch ?? C1}\n` }
        if (args[0] === 'merge-base') return { ok: o.ancestor !== false, text: '' }
        if (args[0] === 'cat-file') return { ok: true, text: '{}' }
        return { ok: false, text: '' }
      },
    },
    mods: { log: { history: (filter) => (o.events ?? []).filter((one) => filter.type === undefined || one.type === filter.type) } },
    sys: () => ({}),
    find: (rule, list) => { l.ctx.checked.add(rule); l.found.push(...list) },
  }
  l.system = {
    reviewRule: (asked) => (l.asked.push(asked), typeof o.rule === 'function' ? o.rule(asked) : o.rule ?? { epic: EPIC, review: 'r000000000001', line: 'covered' }),
    integrationName: (text, epic) => `feature/epic-${epic}`,
    readLines: () => { if (o.readFails) throw new Error('the chain is broken'); return o.lines ?? [] },
    readRecords: (filter) => (expect(filter).toEqual({ kind: 'full-run' }), o.records ?? []),
  }
  l.run = () => R.review(l.ctx, new Map([['app', new Set(['/work/app'])]]), l.system)
  return l
}
const REFUSED = { epic: EPIC, refused: `the final review comes before the full check on ${EPIC}'s integration branch: no done final review of ${EPIC}; record the review: node .saen/review-record.mjs start ...` }

describe('the rule full-before-review: live final leases', () => {
  it('a final lease with no passing review decision: one finding naming the run and the reason', () => {
    const l = lab({ leases: [lease({ what: RUN })], rule: REFUSED })
    l.run()
    expect(l.ctx.checked.has('full-before-review')).toBe(true)
    expect(l.found).toEqual([{ rule: 'full-before-review', subject: `run ${RUN}`, repo: 'app',
      action: `run ${RUN} (${EPIC}, ${C1.slice(0, 12)}) has no passing review decision (no done final review of ${EPIC})` }])
    expect(l.asked).toEqual([{ top: '/work/app', commit: C1, branch: undefined }])
  })
  it('a final lease started with --no-review: the reason from the review store', () => {
    const lines = [{ v: 1, time: iso(NOW - 21 * MIN), op: 'no-review', epic: EPIC, commit: C1, run: RUN, reason: 'the reviewer is away today' }]
    const l = lab({ leases: [lease({ what: `${RUN} no-review` })], rule: REFUSED, lines })
    l.run()
    expect(l.found).toHaveLength(1) // one finding a run: the lease and its store line are the same run
    expect(l.found[0]).toMatchObject({ subject: `run ${RUN}`, action: `run ${RUN} (${EPIC}, ${C1.slice(0, 12)}) was started with --no-review: the reviewer is away today` })
  })
  it('started while a review of its epic was open (no done, not stale): names that review', () => {
    const lines = [start('r000000000001', NOW - 90 * MIN), done('r000000000001', NOW - 80 * MIN), start('r000000000002', NOW - 30 * MIN, 'security')]
    const l = lab({ leases: [lease()], lines })
    l.run()
    expect(l.found).toEqual([expect.objectContaining({ subject: `run ${RUN}`,
      action: `run ${RUN} (${EPIC}, ${C1.slice(0, 12)}) started ${iso(NOW - 20 * MIN)} while security review r000000000002 was open (started ${iso(NOW - 30 * MIN)})` })])
  })
  it('final review #17: an abandoned start that a later review of the same kind replaced before the run: no finding', () => {
    const lines = [start('r000000000003', NOW - 60 * MIN), start('r000000000001', NOW - 50 * MIN), done('r000000000001', NOW - 40 * MIN)]
    const l = lab({ leases: [lease()], lines })
    l.run()
    expect(l.found).toEqual([])
    // the later review done only after the run started does not clear the open one
    const after = lab({ leases: [lease()], lines: [start('r000000000003', NOW - 60 * MIN), start('r000000000002', NOW - 50 * MIN, 'security'),
      start('r000000000001', NOW - 25 * MIN), done('r000000000001', NOW - 10 * MIN)] })
    after.run()
    expect(after.found).toEqual([expect.objectContaining({ action: expect.stringContaining('while final review r000000000003 was open') })])
  })

  it('a review that started over 3 h before the run with no done is stale then: no finding', () => {
    const lines = [start('r000000000001', NOW - 300 * MIN), done('r000000000001', NOW - 290 * MIN), start('r000000000002', NOW - 201 * MIN)] // 3 h 1 min before the run
    const l = lab({ leases: [lease()], lines })
    l.run()
    expect(l.found).toEqual([])
    expect(l.ctx.checked.has('full-before-review')).toBe(true) // checked, so an old item closes
  })
  it('the covering review was done after the run started: names it', () => {
    const lines = [start('r000000000001', NOW - 10 * MIN), done('r000000000001', NOW - 5 * MIN)]
    const l = lab({ leases: [lease()], lines })
    l.run()
    expect(l.found[0].action).toBe(`run ${RUN} (${EPIC}, ${C1.slice(0, 12)}) started ${iso(NOW - 20 * MIN)}, before review r000000000001 was done (${iso(NOW - 5 * MIN)})`)
  })
  it('a covering review done before the run, and no review open: no finding', () => {
    const l = lab({ leases: [lease()], lines: [start('r000000000001', NOW - 60 * MIN), done('r000000000001', NOW - 50 * MIN)] })
    l.run()
    expect(l.found).toEqual([])
  })
  it('off an epic\'s integration branch, a builder lease, or a worktree with no commit: nothing judged or found', () => {
    const l = lab({ leases: [lease(), lease({ id: L2, class: 'builder' })], rule: { off: 'story/7.1', line: 'review rule: off' } })
    l.run()
    expect(l.found).toEqual([])
    expect(l.asked).toHaveLength(1)
    const m = lab({ leases: [lease()], head: 'not-a-commit' })
    m.run()
    expect(m.asked).toEqual([])
  })
})

describe('the rule full-before-review: full-run records and no-review lines', () => {
  const grant = { type: 'grant', lease: L2, what: `${RUN} review r000000000001`, time: iso(NOW - 41 * MIN) }
  it('a full-run record of the last 24 h on the integration branch with no passing decision: named by its lease\'s run', () => {
    const l = lab({ records: [record()], rule: REFUSED, events: [grant], branch: C2 }) // the branch has moved on since
    l.run()
    expect(l.found).toEqual([expect.objectContaining({ subject: `run ${RUN}`, repo: 'app' })])
    expect(l.asked).toEqual([{ top: '/work/app', commit: C1, branch: `feature/epic-${EPIC}` }])
    expect(l.git.map((args) => args[0])).toEqual(['cat-file', 'rev-parse', 'merge-base'])
  })
  it('a record whose run started before its review was done: start = time less ranS', () => {
    const lines = [start('r000000000001', NOW - 45 * MIN), done('r000000000001', NOW - 35 * MIN)] // run: NOW-40 to NOW-30
    const l = lab({ records: [record()], lines, events: [grant] })
    l.run()
    expect(l.found[0].action).toContain(`started ${iso(NOW - 40 * MIN)} while final review r000000000001 was open`)
  })
  it('a record no integration branch holds, or one over 24 h old: not judged', () => {
    for (const o of [{ branch: null }, { ancestor: false, branch: C2 }, { records: [record({ time: iso(NOW - 25 * 60 * MIN) })] }]) {
      const l = lab({ records: [record()], rule: REFUSED, ...o })
      l.run()
      expect(l.found).toEqual([])
    }
  })
  it('a record with no lease is named by its time; the same lease live and recorded is one finding', () => {
    const l = lab({ records: [record({ lease: null })], rule: REFUSED })
    l.run()
    expect(l.found[0].subject).toBe(`full run of ${iso(NOW - 30 * MIN)}`)
    const m = lab({ leases: [lease({ id: L2 })], records: [record()], rule: REFUSED, events: [grant] })
    m.run()
    expect(m.found).toHaveLength(1)
  })
  it('a no-review line of the store with no lease or record left: a finding of its own', () => {
    const lines = [{ v: 1, time: iso(NOW - 2 * 60 * MIN), op: 'no-review', epic: EPIC, commit: C2, run: RUN, reason: 'hotfix for a broken release' }]
    const l = lab({ lines })
    l.run()
    expect(l.found).toEqual([{ rule: 'full-before-review', subject: `run ${RUN}`, repo: 'app', action: `run ${RUN} (${EPIC}, ${C2.slice(0, 12)}) was started with --no-review: hotfix for a broken release` }])
    const old = lab({ lines: [{ ...lines[0], time: iso(NOW - 25 * 60 * MIN) }] })
    old.run()
    expect(old.found).toEqual([])
  })
  it('a store that cannot be read: a note, no finding, no throw', () => {
    const l = lab({ readFails: true, leases: [lease()] })
    l.run()
    expect(l.ctx.notes).toEqual(['full-before-review: the review or check records of app cannot be read (the chain is broken)'])
    expect(l.found).toEqual([])
  })
})

describe('the status line: the installed watcher is older than these rules', () => {
  const at = (version) => {
    const state = temp('kit-wm-installed-')
    if (version !== null) {
      mkdirSync(join(state, 'watchman'), { mode: 0o700 })
      writeFileSync(join(state, 'watchman', 'installed.json'), JSON.stringify({ version, at: iso(NOW) }), { mode: 0o600 })
    }
    return { stateDir: () => state, uid: process.getuid() }
  }
  it('1.9.6 installed: one line naming both rules; 1.9.7, a 1.9.7 test build, 1.10.0 or none: nothing', () => {
    expect(R.olderWatcher(at('1.9.6'))).toEqual(['the installed watcher (1.9.6) is older than 1.9.7: it does not check full-before-review or prod-touched; run node .saen/watchman.mjs install'])
    for (const version of ['1.9.7', '1.9.7-test.1', '1.10.0', null]) expect(R.olderWatcher(at(version)), String(version)).toEqual([])
  })
  it('a copy numbered 1.9.6 that holds watchman-review.mjs (these rules before the version moved): nothing', () => {
    const system = at('1.9.6')
    mkdirSync(join(system.stateDir(), 'watchman', '1.9.6'), { mode: 0o700 })
    writeFileSync(join(system.stateDir(), 'watchman', '1.9.6', 'watchman.mjs'), '')
    expect(R.olderWatcher(system)).toHaveLength(1)
    writeFileSync(join(system.stateDir(), 'watchman', '1.9.6', 'watchman-review.mjs'), '')
    expect(R.olderWatcher(system)).toEqual([])
  })
  it('watchman.mjs status prints it as a note, before the timer line', async () => {
    const state = at('1.9.6').stateDir()
    const out = []
    const system = { ...W.SYSTEM, platform: 'linux', stateDir: () => state, out: (t) => out.push(t), err: () => {},
      module: (name) => Promise.resolve(name === 'watchman-install.mjs' ? { timerState: () => ({ installed: true, everyMin: 5, linger: true, lastRun: null }) } : null) }
    expect(await W.main(['status'], system)).toBe(0)
    expect(out.join('')).toBe('watchman: note: the installed watcher (1.9.6) is older than 1.9.7: it does not check full-before-review or prod-touched; run node .saen/watchman.mjs install\n' +
      'watchman: timer installed, every 5 min, linger on, last run never\n')
  })
  it('the two rules are rows of the table, at level owner', () => {
    for (const id of ['full-before-review', 'prod-touched']) expect(RULES.decide([{ rule: id, subject: 's' }], {})).toEqual([{ rule: id, level: 'owner', subject: 's', act: 'report', repo: 'machine' }])
  })
})

// ── the real gate ────────────────────────────────────────────────────────────
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
/** A repo: main with the epic folder and settings, then the integration branch with a code commit. */
function repo() {
  const dir = temp('kit-wm-review-repo-')
  const top = join(dir, 'repo')
  const state = join(dir, 'state')
  mkdirSync(top)
  mkdirSync(state, { mode: 0o700 })
  const git = (...args) => {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: top, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  const write = (path, text) => { mkdirSync(dirname(join(top, path)), { recursive: true }); writeFileSync(join(top, path), text) }
  git('init', '-q', '-b', 'main')
  write(`docs/epics/${EPIC}/README.md`, '# epic\n')
  write('.saen/process.json', `${JSON.stringify({ schemaVersion: 1, optIn: { agentLimits: true }, commands: { verifyPr: 'true' } })}\n`)
  write('app.js', 'one\n')
  git('add', '-A'), git('commit', '-q', '-m', 'one')
  git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
  write('app.js', 'two\n')
  git('add', '-A'), git('commit', '-q', '-m', 'two')
  let ids = 0
  const system = { ...REC.SYSTEM, stateDir: () => state, cwd: () => top, out: () => {}, err: () => {}, newId: () => `r${String((ids += 1)).padStart(12, '0')}` }
  return { top, state, head: git('rev-parse', 'HEAD'), system, repoId: LOG.repoOf(top).repo } // the broker's repo id, as a lease has it
}

describe('the rule with the real review gate', () => {
  it('a final lease on the integration branch: no review, then a review done before the run starts', async () => {
    const r = repo()
    const now = Date.now()
    const ctxOf = (since) => {
      const found = []
      const ctx = { now, snap: { leases: [{ id: L1, class: 'final', what: `${RUN} no-review`, since, repo: r.repoId, worktree: r.top }] }, notes: [], checked: new Set(),
        system: { stateDir: () => r.state, exists: (p) => statSync(p, { throwIfNoEntry: false }) !== undefined, git: W.SYSTEM.git },
        mods: {}, sys: () => ({}), find: (rule, list) => found.push(...list) }
      R.review(ctx, new Map([[r.repoId, new Set([r.top])]]))
      return found
    }
    expect(ctxOf(now - MIN)).toEqual([expect.objectContaining({ subject: `run ${RUN}`, action: expect.stringContaining('was started with --no-review') })])
    expect(await REC.main(['start', '--epic', EPIC, '--commit', r.head, '--kind', 'final'], r.system)).toBe(0)
    expect(await REC.main(['done', '--id', 'r000000000001', '--findings', 'none'], r.system)).toBe(0)
    const found = []
    const ctx = { now: Date.now(), snap: { leases: [{ id: L1, class: 'final', what: `${RUN} review r000000000001`, since: Date.now() + 1000, repo: r.repoId, worktree: r.top }] },
      notes: [], checked: new Set(), system: { stateDir: () => r.state, exists: () => true, git: W.SYSTEM.git }, mods: {}, sys: () => ({}), find: (rule, list) => found.push(...list) }
    R.review(ctx, new Map([[r.repoId, new Set([r.top])]]))
    expect(found).toEqual([]) // covered, done before the run started
    ctx.snap.leases[0].since = now - 60 * MIN // the same run, started before the review was done
    R.review(ctx, new Map([[r.repoId, new Set([r.top])]]))
    expect(found).toEqual([expect.objectContaining({ action: expect.stringMatching(/before review r000000000001 was done/) })])
  })

  it('a whole watchman.mjs pass opens a full-before-review incident for a final lease with no review', async () => {
    const r = repo()
    const home = temp('kit-wm-review-home-')
    const leaseOf = { id: L1, pid: 900, bootId: 'boot', start: 's900', class: 'final', what: RUN, since: Date.now() - 5 * MIN, repo: r.repoId, worktree: r.top,
      cpu: { min: 1, max: 4, grant: 2 }, mem: { min: 1, max: 4, grant: 2 } }
    const mods = { 'broker.mjs': { snapshot: () => ({ leases: [leaseOf], queue: [], free: { cpu: 4, mem: 4 }, caps: { on: false } }) }, 'broker-log.mjs': { log: () => {}, history: () => [] } }
    const out = []
    const system = { ...W.SYSTEM, platform: 'linux', pid: 4242, cwd: () => r.top, home: () => home, stateDir: () => r.state, out: (t) => out.push(t), err: () => {},
      identity: (pid) => ([4242, 900].includes(pid) ? { is: 'running', pid, bootId: 'boot', start: `s${pid}` } : { is: 'gone' }),
      settings: () => ({ ok: true, settings: { watchman: { enabled: true } } }), module: (name) => Promise.resolve(mods[name] ?? null),
      memory: () => ({ total: 64 * 1024 ** 3, available: 32 * 1024 ** 3 }), disk: () => ({ free: 500 * 1024 ** 3, total: 1000 * 1024 ** 3 }), processes: () => [], node: () => ({ status: 0 }) }
    expect(await W.main(['pass'], system)).toBe(0)
    const lines = readFileSync(join(r.state, 'incidents', `${r.repoId}.jsonl`), 'utf8').trim().split('\n').map((x) => JSON.parse(x))
    // the fixture repo has no guard layer: its drift item is left out here
    expect(lines.filter((one) => one.rule !== 'guard-layer-missing')).toEqual([expect.objectContaining({ rule: 'full-before-review', level: 'owner', state: 'open', subject: `run ${RUN}`,
      action: expect.stringContaining(`run ${RUN} (${EPIC}, ${r.head.slice(0, 12)}) has no passing review decision`) })])
    expect(out.join('')).toContain(`watchman: opened owner full-before-review ${r.repoId} full-before-review-`)
  })
})
