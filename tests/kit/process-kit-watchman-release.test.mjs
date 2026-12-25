/**
 * process-kit-watchman-release.test.mjs — story 119.6: the watchman's four release rules
 * (`kit/core/.saen/watchman-release.mjs`), `epic-no-entries`, `full-outside-release`, `release-open` and
 * `checklist-hand-edit`, and their wiring in watchman.mjs.
 *
 * Each case is a real git repo in a temp folder: main adopts kit 1.9.8 (its lock), an epic approved before that keeps
 * the 1.9.7 rules (rules-198.mjs rules198, H11). The rules run with the real rules198 and planRun (full-run-rule.mjs)
 * and the pass's own read-only git; the review and check stores are the test's (the module's SYSTEM). Two cases run a
 * whole `watchman.mjs pass`: once with --dry-run (nothing written), then twice (four incidents, then none new).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const R = await import(join(CORE, 'watchman-release.mjs'))
const W = await import(join(CORE, 'watchman.mjs'))
const F = await import(join(CORE, 'release-checks-file.mjs'))
const LOG = await import(join(CORE, 'broker-log.mjs'))
const MIN = 60_000
const HOUR = 60 * MIN
const RUN = 'w0123456789ab-20261224T110000000-0123abcd'
const L1 = '11111111-1111-4111-8111-111111111111'
const L2 = '22222222-2222-4222-8222-222222222222'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  chmodSync(dir, 0o700)
  scratch.push(dir)
  return dir
}
const iso = (ms) => new Date(ms).toISOString()
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']

/** A checklist file's text: the header, then each [op, id, data] row chained. */
function checklist(name, rows, follows = 'none') {
  const lines = F.headerOf(name, follows)
  let before = lines[5]
  for (const [op, id, data] of rows) {
    const line = F.rowLine(before, op, id, '2026-12-24T10:00:00.000Z', data)
    lines.push(line)
    before = line
  }
  return `${lines.join('\n')}\n`
}

/**
 * A repo: main at A (lock 1.9.7, epic 7-old), feature/epic-7-old from A, main at B (lock 1.9.8, epic 8-new), and
 * feature/epic-8-new from B with a code commit. Nothing is merged yet.
 */
function repo() {
  const dir = temp('kit-wm-release-')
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
  const commit = (message) => (git('add', '-A'), git('commit', '-q', '-m', message), git('rev-parse', 'HEAD'))
  git('init', '-q', '-b', 'main')
  write('.saen/process.json', `${JSON.stringify({ schemaVersion: 1 })}\n`)
  write('.saen/process-kit.lock.json', `${JSON.stringify({ kitVersion: '1.9.7' })}\n`)
  write('docs/epics/7-old/README.md', '# old epic\n')
  write('app.js', 'one\n')
  const a = commit('one')
  git('checkout', '-q', '-b', 'feature/epic-7-old')
  write('old.js', 'old\n')
  commit('old work')
  git('checkout', '-q', 'main')
  write('.saen/process-kit.lock.json', `${JSON.stringify({ kitVersion: '1.9.8' })}\n`)
  write('docs/epics/8-new/README.md', '# new epic\n')
  const b = commit('adopt 1.9.8')
  git('checkout', '-q', '-b', 'feature/epic-8-new')
  write('new.js', 'new\n')
  commit('new work')
  git('checkout', '-q', 'main')
  const merge = (branch, message) => (git('merge', '-q', '--no-ff', '-m', message, branch), git('rev-parse', 'HEAD'))
  return { top, state, git, write, commit, merge, a, b, repoId: LOG.repoOf(top).repo }
}

/** A pass context for `r`: o.leases, o.grants, o.records, o.lines, o.readFails, o.now. */
function lab(r, o = {}) {
  const l = { found: [] }
  l.ctx = {
    now: o.now ?? Date.now(), snap: { leases: o.leases ?? [] }, notes: [], checked: new Set(), state: r.state,
    system: { stateDir: () => r.state, exists: (path) => existsSync(path), git: W.SYSTEM.git },
    mods: { log: { history: (filter) => (o.grants ?? []).filter((one) => filter.type === undefined || one.type === filter.type) } },
    sys: () => ({}),
    find: (rules, list) => { for (const rule of [rules].flat()) l.ctx.checked.add(rule); l.found.push(...list) },
  }
  l.system = {
    ...R.SYSTEM,
    readAll: () => { if (o.readFails) throw new Error('the chain is broken'); return (o.records ?? []).map((record) => ({ record, line: JSON.stringify(record) })) },
    readLines: () => o.lines ?? [],
  }
  l.run = () => R.release(l.ctx, new Map([['app', new Set([r.top])]]), l.system)
  return l
}
const lease = (r, extra = {}) => ({ id: L1, class: 'final', what: RUN, since: Date.now() - 20 * MIN, repo: 'app', worktree: r.top, ...extra })
const fullRun = (commit, extra = {}) => ({ v: 1, time: iso(Date.now() - 30 * MIN), kind: 'full-run', story: null, epic: '8-new', commit, clean: true,
  files: [], exit: 0, signal: null, ranS: 600, lease: L2, what: 'pass', argv: 'c'.repeat(64), ...extra })
const releaseRun = (commit, ago, version = '1.0.0') => ({ v: 1, time: iso(Date.now() - ago), kind: 'release-run', version, commit, clean: true, what: 'pass', run: RUN, lease: null })
const of = (l, rule) => l.found.filter((one) => one.rule === rule)

describe('DW-1 epic-no-entries', () => {
  it('an epic under the 1.9.8 rules merged into main with no checklist file: one finding by its epic', () => {
    const r = repo()
    const merge = r.merge('feature/epic-8-new', "Merge branch 'feature/epic-8-new'")
    const l = lab(r)
    l.run()
    expect(of(l, 'epic-no-entries')).toEqual([{ rule: 'epic-no-entries', subject: 'epic 8-new', repo: 'app',
      action: `8-new was merged into the default branch in ${merge.slice(0, 12)} with no release checklist file: node .saen/release-checks.mjs add --epic 8-new ...` }])
    expect(l.ctx.checked).toEqual(new Set(R.RULES))
  })
  it('B-1: an epic whose only entry is --none: not flagged; an entry closed into a version folder counts too', () => {
    const r = repo()
    r.git('checkout', '-q', 'feature/epic-8-new')
    r.write('docs/releases/checks/next/8-new.md', checklist('8-new', [['none', '8-1', { reason: 'nothing to check at release' }]]))
    r.commit('checks: none')
    r.git('checkout', '-q', 'main')
    r.merge('feature/epic-8-new', "Merge branch 'feature/epic-8-new'")
    const l = lab(r)
    l.run()
    expect(of(l, 'epic-no-entries')).toEqual([])
    const v = repo()
    v.git('checkout', '-q', 'feature/epic-8-new')
    v.write('docs/releases/checks/1.0.0/8-new.md', checklist('8-new', [['none', '8-1', { reason: 'nothing to check at release' }]]))
    v.commit('checks: closed')
    v.git('checkout', '-q', 'main')
    v.merge('feature/epic-8-new', "Merge branch 'feature/epic-8-new'")
    const m = lab(v)
    m.run()
    expect(of(m, 'epic-no-entries')).toEqual([])
  })
  it('B-2: an epic approved under 1.9.7 (branched before the adopt commit) merged with no entries: not flagged', () => {
    const r = repo()
    r.merge('feature/epic-7-old', "Merge branch 'feature/epic-7-old'")
    const l = lab(r)
    l.run()
    expect(of(l, 'epic-no-entries')).toEqual([])
  })
  it('a merge subject that names a story id of the epic (mergedIds) and changes its folder: flagged; one that does not change it: not', () => {
    const r = repo()
    r.git('checkout', '-q', 'feature/epic-8-new')
    r.write('docs/epics/8-new/stories/STORY-8.1-x.md', '# story\n')
    r.commit('story file')
    r.git('checkout', '-q', 'main')
    r.merge('feature/epic-8-new', 'Merge 8.1: the first story')
    const l = lab(r)
    l.run()
    expect(of(l, 'epic-no-entries').map((one) => one.subject)).toEqual(['epic 8-new'])
    const s = repo()
    s.git('checkout', '-q', '-b', 'side')
    s.write('side.js', 'x\n')
    s.commit('side')
    s.git('checkout', '-q', 'main')
    s.merge('side', 'Merge 8.2: not the epic folder')
    const m = lab(s)
    m.run()
    expect(of(m, 'epic-no-entries')).toEqual([])
  })
  it('a merge older than 7 days is not judged', () => {
    const r = repo()
    r.merge('feature/epic-8-new', "Merge branch 'feature/epic-8-new'")
    const l = lab(r, { now: Date.now() + 8 * 24 * HOUR })
    l.run()
    expect(of(l, 'epic-no-entries')).toEqual([])
  })
})

describe('DW-1 full-outside-release (H6)', () => {
  /** A repo with a scratch branch holding one empty commit, checked out: the design attack's H6 case. */
  const scratchBranch = () => {
    const r = repo()
    r.git('checkout', '-q', '-b', 'scratch')
    r.git('commit', '-q', '--allow-empty', '-m', 'scratch')
    return { ...r, head: r.git('rev-parse', 'HEAD') }
  }
  it('a live final lease on a scratch branch with no ruling: one finding by its run, even with two leases of it', () => {
    const r = scratchBranch()
    const l = lab(r, { leases: [lease(r), lease(r, { id: L2, class: 'release' })] })
    l.run()
    expect(of(l, 'full-outside-release')).toEqual([{ rule: 'full-outside-release', subject: `run ${RUN}`, repo: 'app',
      action: `run ${RUN} on ${r.head.slice(0, 12)} is neither a release run, a default-ref run nor ruled` }])
  })
  it('B-3: a ruled run is not flagged; the same run with a ruling label but no store line is', () => {
    const r = scratchBranch()
    const label = `${RUN.slice(0, 36)} ruling 0a1b2c3d` // the run id cut to fit 64 (R24)
    const line = { v: 1, time: iso(Date.now() - 21 * MIN), op: 'ruling', epic: '8-new', commit: r.head, run: RUN, session: 's', offset: 10 }
    const ruled = lab(r, { leases: [lease(r, { what: label })], lines: [line] })
    ruled.run()
    expect(of(ruled, 'full-outside-release')).toEqual([])
    const bare = lab(r, { leases: [lease(r, { what: label })], lines: [] })
    bare.run()
    expect(of(bare, 'full-outside-release')).toEqual([expect.objectContaining({ subject: `lease ${L1}` })])
    const other = lab(r, { leases: [lease(r, { what: label })], lines: [{ ...line, commit: r.b }] }) // a ruling of another commit
    other.run()
    expect(of(other, 'full-outside-release')).toHaveLength(1)
    const why = lab(r, { leases: [lease(r, { what: label })], lines: [{ v: 1, time: line.time, op: 'ruling', kind: 'builder-why', what: 'x', session: 's', offset: 1, hex: '0a1b2c3d' }] })
    why.run()
    expect(of(why, 'full-outside-release')).toHaveLength(1) // a builder --why ruling is not a full run's
  })
  it('the main run (a lease on the default tip) and a record on an old default-ref commit: not flagged', () => {
    const r = repo()
    const main = lab(r, { leases: [lease(r)] })
    main.run()
    expect(of(main, 'full-outside-release')).toEqual([])
    const old = lab(r, { records: [fullRun(r.a)] }) // A was main's tip once: the first-parent history
    old.run()
    expect(of(old, 'full-outside-release')).toEqual([])
  })
  it('a full-run record of the last 24 h on the epic branch: named by its lease grant; older than 24 h: not judged', () => {
    const r = repo()
    const tip = r.git('rev-parse', 'feature/epic-8-new')
    const grants = [{ type: 'grant', lease: L2, what: `${RUN} rv 00000001` }]
    const l = lab(r, { records: [fullRun(tip)], grants })
    l.run()
    expect(of(l, 'full-outside-release')).toEqual([expect.objectContaining({ subject: `run ${RUN}`, action: expect.stringContaining(tip.slice(0, 12)) })])
    const old = lab(r, { records: [fullRun(tip, { time: iso(Date.now() - 25 * HOUR) })], grants })
    old.run()
    expect(of(old, 'full-outside-release')).toEqual([])
  })
  it('an epic under the 1.9.7 rules keeps its full run (planRun says old): not flagged', () => {
    const r = repo()
    const tip = r.git('rev-parse', 'feature/epic-7-old')
    const l = lab(r, { records: [fullRun(tip, { epic: '7-old' })] })
    l.run()
    expect(of(l, 'full-outside-release')).toEqual([])
  })
  it('a release-run record on a start commit (open or closed since) is a release run: not flagged', () => {
    const r = repo()
    const start = r.git('rev-parse', 'HEAD')
    r.write('docs/releases/checks/1.0.0/_release.md', checklist('_release', [['start', '1.0.0', { commit: start }], ['close', '1.0.0', { commit: start, run: 'abcdef012345' }]]))
    r.commit('close 1.0.0')
    r.git('checkout', '-q', '-b', 'scratch')
    r.git('commit', '-q', '--allow-empty', '-m', 'x')
    const l = lab(r, { records: [releaseRun(start, 2 * HOUR)] })
    l.run()
    expect(of(l, 'full-outside-release')).toEqual([])
  })
})

describe('DW-1 release-open (H3)', () => {
  /** main's tip S, then the start row on S committed (a documents-only commit), then a tag v1.0.0 on S. */
  const started = () => {
    const r = repo()
    const s = r.git('rev-parse', 'HEAD')
    r.write('docs/releases/checks/next/_release.md', checklist('_release', [['start', '1.0.0', { commit: s }]]))
    r.commit('release: start 1.0.0')
    r.git('tag', 'v1.0.0', s)
    return { ...r, s }
  }
  it('a tag on the start commit and no close 24 h after the release run: one finding by its version', () => {
    const r = started()
    const l = lab(r, { records: [releaseRun(r.s, 25 * HOUR)] })
    l.run()
    expect(of(l, 'release-open')).toEqual([{ rule: 'release-open', subject: 'release 1.0.0', repo: 'app',
      action: expect.stringMatching(new RegExp(`^v1\\.0\\.0 is tagged on ${r.s.slice(0, 12)} and the release is not closed 24 h after its release run \\(.*\\): node \\.saen/release-checks\\.mjs close --version 1\\.0\\.0$`)) }])
  })
  it('under 24 h, no tag, a tag on another commit, or a close row: not flagged', () => {
    const r = started()
    const young = lab(r, { records: [releaseRun(r.s, 2 * HOUR)] })
    young.run()
    expect(of(young, 'release-open')).toEqual([])
    const none = lab(r, { records: [releaseRun(r.s, 25 * HOUR, '1.1.0')] }) // no tag v1.1.0
    none.run()
    expect(of(none, 'release-open')).toEqual([])
    r.git('tag', '-f', 'v1.0.0', r.a)
    const moved = lab(r, { records: [releaseRun(r.s, 25 * HOUR)] })
    moved.run()
    expect(of(moved, 'release-open')).toEqual([])
    r.git('tag', '-f', 'v1.0.0', r.s)
    r.write('docs/releases/checks/1.0.0/_release.md', checklist('_release', [['start', '1.0.0', { commit: r.s }], ['close', '1.0.0', { commit: r.s, run: 'abcdef012345' }]]))
    r.write('docs/releases/checks/next/_release.md', checklist('_release', [], 'ffffffffffffffff'))
    r.commit('release: close 1.0.0')
    const closed = lab(r, { records: [releaseRun(r.s, 25 * HOUR)] })
    closed.run()
    expect(of(closed, 'release-open')).toEqual([])
  })
})

describe('119.19 DW-4 approval-carried', () => {
  const accept = (r, lines, repo = 'app') => {
    mkdirSync(join(r.state, 'check-records', 'approvals-carried'), { recursive: true, mode: 0o700 })
    writeFileSync(join(r.state, 'check-records', 'approvals-carried', `${repo}.jsonl`), lines.map((one) => `${JSON.stringify(one)}\n`).join(''), { mode: 0o600 })
  }
  const line = (extra) => ({ v: 1, time: iso(Date.now() - HOUR), epic: '8-new', record: 'Ready to implement', sha256: 'a'.repeat(64), plan: 'b'.repeat(64), line: 'c'.repeat(64), ...extra })
  it('one line per accepted carried record: approval-carried: epic <folder> <record> accepted <time>', () => {
    const r = repo()
    const [t1, t2] = [iso(Date.now() - HOUR), iso(Date.now() - 2 * HOUR)]
    accept(r, [line({ time: t1 }), line({ record: 'Plan approved', time: t2 }), { v: 2, epic: 'x' }])
    accept(r, [line({})], 'other') // a repo the pass does not know
    const l = lab(r)
    l.run()
    expect(of(l, 'approval-carried')).toEqual([
      { rule: 'approval-carried', subject: `epic 8-new Ready to implement accepted ${t1}`, repo: 'app', action: `approval-carried: epic 8-new Ready to implement accepted ${t1}` },
      { rule: 'approval-carried', subject: `epic 8-new Plan approved accepted ${t2}`, repo: 'app', action: `approval-carried: epic 8-new Plan approved accepted ${t2}` },
    ])
    expect(l.ctx.checked.has('approval-carried')).toBe(true)
  })
  it('S-H1: a line whose time is dated back (8 days, a year) is reported too; one at the old path outside check-records is not read', () => {
    const r = repo()
    const [old, older] = [iso(Date.now() - 8 * 24 * HOUR), '2025-01-01T00:00:00.000Z']
    accept(r, [line({ time: old }), line({ record: 'Plan approved', time: older })])
    mkdirSync(join(r.state, 'approvals-carried'), { recursive: true, mode: 0o700 })
    writeFileSync(join(r.state, 'approvals-carried', 'app.jsonl'), `${JSON.stringify(line({ epic: '9-old-path' }))}\n`, { mode: 0o600 })
    const l = lab(r)
    l.run()
    expect(of(l, 'approval-carried').map((one) => one.subject)).toEqual([`epic 8-new Ready to implement accepted ${old}`, `epic 8-new Plan approved accepted ${older}`])
  })
  it('no accept file: none; an accept file that is not a regular file: a note, never a finding', () => {
    const r = repo()
    const l = lab(r)
    l.run()
    expect(of(l, 'approval-carried')).toEqual([])
    mkdirSync(join(r.state, 'check-records', 'approvals-carried', 'app.jsonl'), { recursive: true })
    const m = lab(r)
    m.run()
    expect(of(m, 'approval-carried')).toEqual([])
    expect(m.ctx.notes).toContain('approval-carried: the accepted carried approvals of app cannot be read')
  })
})

describe('DW-1 checklist-hand-edit', () => {
  it('a guard refusal with key checklist of the last 24 h: one finding for its repo; another key or an old line: none', () => {
    const r = repo()
    const line = (extra) => `${JSON.stringify({ time: iso(Date.now() - 5 * MIN), repo: 'app', guard: 'command-guard', key: 'checklist', ms: 3, line: 'echo x >> f', ownerOnly: false, ...extra })}\n`
    writeFileSync(join(r.state, 'guard-refusals.jsonl'), line({}) + line({ time: iso(Date.now() - MIN) }) + line({ key: 'wip-push' }) + line({ repo: 'old', time: iso(Date.now() - 25 * HOUR) }))
    const l = lab(r)
    l.run()
    expect(of(l, 'checklist-hand-edit')).toEqual([{ rule: 'checklist-hand-edit', subject: 'checklist edit refused', repo: 'app',
      action: expect.stringMatching(/^2 hand edits of the release checklist refused in 24 h, the last at \d{4}-/) }])
  })
  it('a row edited by hand between the last two commits that touch the checklist: one finding by the commit', () => {
    const r = repo()
    const text = checklist('8-new', [['none', '8-1', { reason: 'nothing to check at release' }]])
    r.write('docs/releases/checks/next/8-new.md', text)
    r.commit('checks: none')
    r.write('docs/releases/checks/next/8-new.md', text.replace('nothing to check', 'nothing at all to check'))
    const head = r.commit('hand edit')
    const l = lab(r)
    l.run()
    expect(of(l, 'checklist-hand-edit')).toEqual([{ rule: 'checklist-hand-edit', subject: `checklist ${head.slice(0, 12)}`, repo: 'app',
      action: `${head.slice(0, 12)}: checks: docs/releases/checks/next/8-new.md: row 8-1 (none) was edited` }])
  })
  it('B-4: a checklist file that cannot be parsed: one note, no crash, no finding, the same on a second run', () => {
    const r = repo()
    const text = checklist('8-new', [['none', '8-1', { reason: 'nothing to check at release' }]])
    r.write('docs/releases/checks/next/8-new.md', text)
    r.commit('checks: none')
    r.write('docs/releases/checks/next/8-new.md', `${text}not a row\n`)
    r.commit('garbage')
    for (let n = 0; n < 2; n += 1) {
      const l = lab(r, { records: [releaseRun(r.a, 25 * HOUR)] })
      expect(() => l.run()).not.toThrow()
      expect(l.found).toEqual([])
      expect(l.ctx.notes).toEqual([expect.stringMatching(/^checklist-hand-edit: the release checklist of app cannot be read \(/)])
    }
  })
  it('DW-4: a store that cannot be read is a note, never a finding', () => {
    const r = repo()
    r.git('checkout', '-q', '-b', 'scratch')
    r.git('commit', '-q', '--allow-empty', '-m', 'scratch')
    const l = lab(r, { leases: [lease(r)], readFails: true })
    l.run()
    expect(of(l, 'full-outside-release')).toEqual([])
    expect(l.ctx.notes).toEqual(['full-outside-release: the review or check records of app cannot be read (the chain is broken)'])
  })
})

describe('DW-3 the wiring: a whole watchman.mjs pass', () => {
  /** The four cases staged in one repo, and the pass's system. */
  const staged = () => {
    const r = repo()
    r.merge('feature/epic-8-new', "Merge branch 'feature/epic-8-new'") // no entries
    const s = r.git('rev-parse', 'HEAD')
    const text = checklist('_release', [['start', '1.0.0', { commit: s }]])
    r.write('docs/releases/checks/next/_release.md', text)
    r.commit('release: start 1.0.0')
    r.git('tag', 'v1.0.0', s) // tagged, never closed
    r.write('docs/releases/checks/next/9-later.md', checklist('9-later', [['none', '9-1', { reason: 'nothing to check at release' }]]))
    r.commit('checks: none')
    rmSync(join(r.top, 'docs/releases/checks/next/9-later.md'))
    r.commit('hand edit') // a removed row: appendOnly refuses it, and every file left still reads
    r.git('checkout', '-q', '-b', 'scratch', r.b) // not after the start row: planRun takes a docs-only descendant of S as the release
    r.git('commit', '-q', '--allow-empty', '-m', 'scratch') // a full run here, with no ruling
    const home = temp('kit-wm-release-home-')
    const leaseOf = { id: L1, pid: 900, bootId: 'boot', start: 's900', class: 'final', what: RUN, since: Date.now() - 5 * MIN, repo: r.repoId, worktree: r.top,
      cpu: { min: 1, max: 4, grant: 2 }, mem: { min: 1, max: 4, grant: 2 } }
    const mods = { 'broker.mjs': { snapshot: () => ({ leases: [leaseOf], queue: [], free: { cpu: 4, mem: 4 }, caps: { on: false } }) }, 'broker-log.mjs': { log: () => {}, history: () => [] },
      'watchman-release.mjs': R } // watchman.mjs loads it by name, as it loads its other modules
    const out = []
    const system = { ...W.SYSTEM, platform: 'linux', pid: 4242, cwd: () => r.top, home: () => home, stateDir: () => r.state, out: (t) => out.push(t), err: () => {},
      identity: (pid) => ([4242, 900].includes(pid) ? { is: 'running', pid, bootId: 'boot', start: `s${pid}` } : { is: 'gone' }),
      settings: () => ({ ok: true, settings: { watchman: { enabled: true } } }), module: (name) => Promise.resolve(mods[name] ?? null),
      memory: () => ({ total: 64 * 1024 ** 3, available: 32 * 1024 ** 3 }), disk: () => ({ free: 500 * 1024 ** 3, total: 1000 * 1024 ** 3 }), processes: () => [], node: () => ({ status: 0 }) }
    return { r, s, out, system }
  }
  const mine = (path) => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map((x) => JSON.parse(x)) : [])
    .filter((one) => R.RULES.includes(one.rule))

  it('watchman.mjs loads watchman-release.mjs by name once and calls release once, on full passes', () => {
    const text = readFileSync(join(CORE, 'watchman.mjs'), 'utf8')
    expect(text.match(/watchman-release\.mjs/g)).toHaveLength(1)
    expect(text).toContain("['release', 'watchman-release.mjs']")
    expect(text.match(/ctx\.mods\.release\?\.release\(ctx, known\)/g)).toHaveLength(1)
    expect(text).toMatch(/if \(!flags\.quick\) \(.*ctx\.mods\.release\?\.release\(ctx, known\)\)/)
  })

  it('B-5: with --dry-run it prints what it would report and writes no incident', async () => {
    const { r, out, system } = staged()
    expect(await W.main(['pass', '--dry-run'], system)).toBe(0)
    expect(existsSync(join(r.state, 'incidents', `${r.repoId}.jsonl`))).toBe(false)
    const said = out.join('')
    expect(said).toMatch(new RegExp(`watchman: would report lead epic-no-entries ${r.repoId} epic-no-entries-[0-9a-f]{12}\\n`))
    expect(said).toMatch(/would report lead full-outside-release /)
    expect(said).toMatch(/would report lead checklist-hand-edit /)
  })

  it('a pass opens one incident a staged rule, ids only printed; a second pass opens none', async () => {
    const { r, s, out, system } = staged()
    // a release run of 1.0.0 on S 25 h ago, through the real check record store of the repo
    const REC = await import(join(CORE, 'check-records.mjs'))
    const NEXT = await import(join(CORE, 'check-records-next.mjs'))
    const own = { ...REC.SYSTEM, stateDir: () => r.state, cwd: () => r.top, wall: () => Date.now() }
    NEXT.writeReleaseRun(releaseRun(s, 25 * HOUR), own, { chained: REC.chained, appendChained: REC.appendChained, storeName: REC.storeName, isRecord: REC.isRecord })
    expect(await W.main(['pass'], system)).toBe(0)
    const path = join(r.state, 'incidents', `${r.repoId}.jsonl`)
    const first = mine(path)
    expect(first.map((one) => [one.rule, one.level, one.state]).sort()).toEqual([
      ['checklist-hand-edit', 'lead', 'open'], ['epic-no-entries', 'lead', 'open'], ['full-outside-release', 'lead', 'open'], ['release-open', 'lead', 'open']])
    const said = out.join('')
    for (const one of first) expect(said).toContain(`watchman: opened lead ${one.rule} ${r.repoId} ${one.id}\n`)
    expect(said).not.toContain('8-new was merged') // the action text is for status, never printed by the pass
    out.length = 0
    expect(await W.main(['pass'], system)).toBe(0)
    expect(mine(path)).toHaveLength(4)
    expect(out.join('')).not.toMatch(/opened lead (epic-no-entries|full-outside-release|release-open|checklist-hand-edit)/)
  })
})
