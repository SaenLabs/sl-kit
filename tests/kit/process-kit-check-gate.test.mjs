/**
 * process-kit-check-gate.test.mjs — story 108.5: check-gate.mjs, the batch rule and the PR rule read from the check
 * records and the full runs (DW-1 to DW-6, DW-9).
 *
 * Each test makes a throwaway repo (main, then the integration branch feature/epic-12-x with story merges) and a state
 * folder of its own; records are added with check-records.mjs append, full runs too, as full-run records (review A
 * M2: the lead's contract; full-check.mjs's runner appends them). Nothing is run but git and the script.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const GATE = join(CORE, 'check-gate.mjs')
const { SYSTEM, batchGate, prChecks, guardBatch, mergeGate, main } = await import(GATE)
const { append, PROBED } = await import(join(CORE, 'check-records.mjs'))
const { classify } = await import(join(__dirname, '..', '..', 'kit', 'guard', '.saen', 'approvals-git.mjs'))

const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`
const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const RUN = `node .saen/broker.mjs run --record light-check --epic ${EPIC} -- <command>`
const mergeLine = (sha, subject) =>
  `checks: batch merge ${sha.slice(0, 12)} (${subject}) has no light-check record; run the batch's light check: ${RUN}`

class Lab {
  constructor({ settings = { layers: ['core', 'guard'] } } = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-check-gate-')))
    scratch.push(root)
    this.repo = join(root, 'repo')
    this.state = join(root, 'state')
    mkdirSync(this.repo)
    mkdirSync(this.state, { mode: 0o700 })
    this.reads = 0
    const records = SYSTEM.records
    this.system = {
      ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo,
      out: (t) => this.said.push(t), err: (t) => this.said.push(t),
      records: (...args) => (this.reads++, records(...args)),
    }
    this.said = []
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify(settings))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.commit('base')
    this.base = this.head()
    this.git('checkout', '-q', '-b', BRANCH)
  }
  git(...args) {
    const config = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false',
      'core.hooksPath=/dev/null']
    const r = spawnSync('git', [...config.flatMap((c) => ['-c', c]), ...args], { cwd: this.repo, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }
  commit(message, path) {
    if (path) this.write(path, `${message}\n`)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.head()
  }
  head(name = 'HEAD') {
    return this.git('rev-parse', name)
  }
  /** A story branch from the integration branch, one commit, merged with --no-ff; the merge's id. */
  merge(story, from = BRANCH) {
    this.git('checkout', '-q', '-b', `story/${story}-a`, from)
    this.commit(`story ${story}`, `src/${story}.js`)
    this.git('checkout', '-q', BRANCH)
    this.git('merge', '-q', '--no-ff', '-m', `merge story ${story}`, `story/${story}-a`)
    return this.head()
  }
  record(over = {}) {
    const record = {
      v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'light-check', story: null, epic: EPIC, commit: this.head(),
      clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'light', argv: '0'.repeat(64), ...over,
    }
    append(record, this.system)
  }
  /** A full run of this repo: the full-run record full-check.mjs's runner appends (what: pass, cut, fail, ...). */
  fullRun(commit, what, { files = [] } = {}) {
    this.record({ kind: 'full-run', commit, what, files })
  }
  batch() {
    return batchGate({ repo: this.repo, epic: EPIC }, this.system)
  }
  pr() {
    return prChecks({ repo: this.repo, epic: EPIC }, this.system)
  }
}

describe('DW-2: the batch rule', () => {
  it('a story merge with no light-check record gives the contract line; a record on it, or later, passes', () => {
    const lab = new Lab()
    const merge = lab.merge('12.1')
    expect(lab.batch()).toEqual({ ok: false, lines: [mergeLine(merge, 'merge story 12.1')] })
    lab.record()
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
    const lab2 = new Lab()
    lab2.merge('12.1')
    lab2.commit('docs after the merge', `docs/epics/${EPIC}/STATUS.md`)
    lab2.record()
    expect(lab2.batch()).toEqual({ ok: true, lines: [] })
  })
  it('a merge after the newest record is named; one before it is not; a merge from the default branch counts', () => {
    const lab = new Lab()
    lab.merge('12.1')
    lab.record()
    const second = lab.merge('12.2')
    expect(lab.batch().lines).toEqual([mergeLine(second, 'merge story 12.2')])
    lab.git('checkout', '-q', 'main')
    lab.commit('on main', 'main.txt')
    lab.git('checkout', '-q', BRANCH)
    lab.record()
    lab.git('merge', '-q', '--no-ff', '-m', 'merge main', 'main')
    const fromMain = lab.head()
    expect(lab.batch().lines).toEqual([mergeLine(fromMain, 'merge main')])
  })
})

describe('DW-3: records that do not count', () => {
  const refused = (over) => {
    const lab = new Lab()
    const merge = lab.merge('12.1')
    lab.record(over(lab))
    return [lab.batch(), merge]
  }
  it.each([
    ['exit 1', () => ({ exit: 1 })],
    ['not clean', () => ({ clean: false })],
    ['another epic', () => ({ epic: '13-y' })],
    ['another kind', () => ({ kind: 'own-tests', story: '12.1' })],
    ['a commit on a side branch only', (lab) => ({ commit: lab.head('story/12.1-a') })],
  ])('%s: the merge is still named', (_name, over) => {
    const [gate, merge] = refused(over)
    expect(gate).toEqual({ ok: false, lines: [mergeLine(merge, 'merge story 12.1')] })
  })
  it('a first batch (no merges yet) passes with no record; so does an epic with no integration branch', () => {
    const lab = new Lab()
    lab.commit('a docs commit', `docs/epics/${EPIC}/x.md`)
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
    lab.git('checkout', '-q', 'main')
    lab.git('branch', '-q', '-D', BRANCH)
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
  })
  it('a store that cannot be read is a line, never a pass', () => {
    const lab = new Lab()
    lab.merge('12.1')
    mkdirSync(join(lab.state, 'check-records'), { mode: 0o755 })
    const { ok, lines } = lab.batch()
    expect([ok, lines.length, lines[0].startsWith('checks: check records cannot be read: ')]).toEqual([false, 1, true])
  })
})

describe('DW-1: no record is read without a gate point, or with checks.batch off', () => {
  const words = (line) => line.split(' ').map((value) => ({ value, literal: true }))
  const gits = (lab, line) => [{ cwd: lab.repo, override: undefined, args: words(line) }]
  const add = (lab) => `worktree add ${lab.repo}-12.3 -b story/12.3-x ${BRANCH}`
  it('git commands that make no story branch or worktree read nothing', () => {
    const lab = new Lab()
    lab.merge('12.1')
    for (const line of ['status', 'log --oneline', 'commit -m x', 'branch --list', 'checkout main', 'worktree list']) {
      expect(guardBatch(gits(lab, line), classify, lab.system), line).toBeNull()
    }
    expect(lab.reads).toBe(0)
  })
  it('with checks.batch off (no guard layer, or set false) a story worktree reads nothing and passes', () => {
    for (const settings of [{}, { layers: ['core'] }, { layers: ['core', 'guard'], checks: { batch: false } }]) {
      const lab = new Lab({ settings })
      lab.merge('12.1')
      expect(guardBatch(gits(lab, add(lab)), classify, lab.system)).toBeNull()
      expect(lab.reads).toBe(0)
    }
  })
  it('kit 1.9.2: with it on, the same command reads nothing and passes while the batch rule does not hold', () => {
    const lab = new Lab()
    const merge = lab.merge('12.1')
    expect(guardBatch(gits(lab, add(lab)), classify, lab.system)).toBeNull()
    expect(lab.reads).toBe(0)
    expect(lab.batch().lines).toEqual([mergeLine(merge, 'merge story 12.1')]) // the rule itself is unchanged
  })
})

describe('kit 1.9.2 (story 113.1 DW-2, DW-3, DW-5): builds overlap, merges wait (mergeGate)', () => {
  const s12 = (sha) => sha.slice(0, 12)
  const stories = (lab, extra = {}) => {
    for (const [id, text] of Object.entries({ '12.1': '**Batch**: 1', '12.2': '**Batch**: 1', '12.3': '**Batch**: 2',
      '12.4': '**Batch**: 2', ...extra })) lab.write(`docs/epics/${EPIC}/stories/STORY-${id}-s.md`, `# Story ${id}\n\n${text}\n`)
    lab.commit('stories')
  }
  /** A story branch cut from the integration tip now, with one code commit; its tip. */
  const cut = (lab, id) => {
    lab.git('checkout', '-q', '-b', `story/${id}-a`, BRANCH)
    const tip = lab.commit(`story ${id}`, `src/${id}.js`)
    lab.git('checkout', '-q', BRANCH)
    return tip
  }
  const land = (lab, id) => (lab.git('merge', '-q', '--no-ff', '-m', `merge story ${id}`, `story/${id}-a`), lab.head())
  /** The builder merges `what` into the story branch; the new tip. */
  const mergeIn = (lab, id, what = BRANCH) => {
    lab.git('checkout', '-q', `story/${id}-a`)
    lab.git('merge', '-q', '--no-ff', '-m', `take ${what}`, what)
    const tip = lab.head()
    lab.git('checkout', '-q', BRANCH)
    return tip
  }
  const gate = (lab, story, tip) => mergeGate({ repo: lab.repo, epic: EPIC, story, tip, head: lab.head(BRANCH),
    into: BRANCH }, lab.system)
  const unmerged = (story, other, batch) => `checks: story ${story} may not merge yet: story ${other} of the earlier ` +
    `batch ${batch} is not merged; merges keep the batch order`
  const wait = (story, merge, of, batch) => `checks: story ${story} may not merge yet: merge ${s12(merge)} of story ${of} ` +
    `has no green batch check; finish batch ${batch} first: ${RUN}`
  const holdNot = (story, green) => `checks: story ${story} does not hold the green integration commit ${s12(green)}: merge ` +
    `${BRANCH} into the story in its worktree (a conflict goes back to a builder), then record its own tests and units on ` +
    'the new tip'

  it('a next-batch story is refused until the batch is green, then until it holds the green commit; same batch merges', () => {
    const lab = new Lab()
    stories(lab)
    const [t1, t2, t3] = ['12.1', '12.2', '12.3'].map((id) => cut(lab, id))
    const t4 = cut(lab, '12.4')
    expect(gate(lab, '12.1', t1)).toEqual({ ok: true, lines: [] })
    const M1 = land(lab, '12.1')
    expect(gate(lab, '12.2', t2)).toEqual({ ok: true, lines: [] }) // its own batch
    expect(gate(lab, '12.3', t3)).toEqual({ ok: false, lines: [unmerged('12.3', '12.2', '1')] }) // R14: batch order
    const M2 = land(lab, '12.2')
    expect(gate(lab, '12.3', t3)).toEqual({ ok: false, lines: [wait('12.3', M1, '12.1', '1')] }) // the check runs
    lab.record({ exit: 1 }) // red
    expect(gate(lab, '12.3', t3).lines).toEqual([wait('12.3', M1, '12.1', '1')])
    lab.record() // green on M2
    lab.commit('tick the evidence', `docs/epics/${EPIC}/STATUS.md`)
    expect(gate(lab, '12.3', t3).lines).toEqual([holdNot('12.3', M2)])
    const n3 = mergeIn(lab, '12.3')
    expect(gate(lab, '12.3', n3)).toEqual({ ok: true, lines: [] })
    land(lab, '12.3')
    // R6: the merge-in is once, of the green commit; the same batch's merges after it need none
    const n4 = mergeIn(lab, '12.4', M2)
    expect(gate(lab, '12.4', t4).lines).toEqual([holdNot('12.4', M2)])
    expect(gate(lab, '12.4', n4)).toEqual({ ok: true, lines: [] })
  })

  it('a fix story that names the red check merges before any next-batch story; the line alone exempts nothing', () => {
    const lab = new Lab()
    stories(lab, { '12.7': `**Fixes batch check**: ${'0'.repeat(12)}` }) // a line of its own, before any check
    const [t3, t7] = [cut(lab, '12.3'), cut(lab, '12.7')]
    cut(lab, '12.1')
    cut(lab, '12.2')
    const M1 = land(lab, '12.1')
    land(lab, '12.2')
    const red = lab.head()
    expect(gate(lab, '12.7', t7).lines).toEqual([wait('12.7', M1, '12.1', '1')]) // review H2: it names no red check
    stories(lab, { '12.5': `**Fixes batch check**: ${s12(red)}`, '12.6': `**Fixes batch check**: ${s12(red)}` })
    const t5 = cut(lab, '12.5')
    expect(gate(lab, '12.5', t5).ok).toBe(false) // the check of that commit is still running: nothing is red yet
    lab.record({ exit: 1, commit: red }) // the batch check of that commit ended red
    expect(gate(lab, '12.5', t5)).toEqual({ ok: true, lines: [] })
    land(lab, '12.5')
    expect(gate(lab, '12.3', t3).lines).toEqual([wait('12.3', M1, '12.1', '1')]) // the next batch still waits
    const late = new Lab() // a story whose file was there at the red commit is no fix of it
    stories(late, { '12.5': '**Batch**: 1' })
    const lt5 = cut(late, '12.5')
    cut(late, '12.1')
    const R = land(late, '12.1')
    late.record({ exit: 1 })
    stories(late, { '12.5': `**Fixes batch check**: ${s12(R)}` })
    expect(gate(late, '12.5', lt5).lines).toEqual([wait('12.5', R, '12.1', '1')])
  })

  it('review M1: a merge with extra edits, or of more than two heads, is no story merge', () => {
    const lab = new Lab()
    stories(lab)
    const t2 = cut(lab, '12.2')
    cut(lab, '12.1')
    lab.git('merge', '-q', '--no-ff', '--no-commit', 'story/12.1-a')
    lab.write('src/extra.js', 'not in the story\n')
    lab.git('add', '-A')
    lab.git('commit', '-q', '-m', 'merge story 12.1')
    const evil = lab.head()
    expect(gate(lab, '12.2', t2).lines).toEqual([`checks: story 12.2 may not merge yet: merge ${s12(evil)} of story 12.1 ` +
      'is not the clean merge of its two parents: merge stories with merge-story.mjs'])
    const two = new Lab()
    stories(two)
    const u2 = cut(two, '12.2')
    cut(two, '12.1')
    cut(two, '12.4')
    two.git('merge', '-q', '--no-ff', '-m', 'merge story 12.1', 'story/12.1-a', 'story/12.4-a')
    expect(gate(two, '12.2', u2).lines).toEqual([`checks: story 12.2 may not merge yet: merge ${s12(two.head())} of story ` +
      '12.1 has more than two parents'])
  })

  it('a code commit on the integration branch that is no story merge names itself; with checks.batch off nothing is read', () => {
    const lab = new Lab()
    stories(lab)
    const t1 = cut(lab, '12.1')
    const C = lab.commit('hand fix', 'src/hand.js')
    expect(gate(lab, '12.1', t1).lines).toEqual([`checks: story 12.1 may not merge yet: commit ${s12(C)} (hand fix) has no ` +
      `green batch check; finish its batch first: ${RUN}`])
    const off = new Lab({ settings: { layers: ['core'] } })
    stories(off)
    const tip = cut(off, '12.3')
    off.commit('hand fix', 'src/hand.js')
    expect(gate(off, '12.3', tip)).toEqual({ ok: true, off: true, lines: [] })
    expect(off.reads).toBe(0)
  })
})

describe('DW-4: the PR rule', () => {
  /** An epic branch that adds tests/a.test.mjs and src/a.js, with its batch's light check (review A M6). */
  const prLab = () => {
    const lab = new Lab()
    lab.write('tests/a.test.mjs', 'test a\n')
    lab.commit('code and test', 'src/a.js')
    lab.record()
    return lab
  }
  const fileA = [{ path: 'tests/a.test.mjs', sha256: sha256('test a\n') }]
  const failBefore = (lab, over = {}) =>
    lab.record({ kind: 'fail-before', commit: lab.base, files: fileA, exit: 1, clean: false, what: PROBED, ...over })
  // story 110.2 DW-8: with a test file added, each needs a fail-before run of its own
  const noRunOfA = 'checks: no fail-before run of tests/a.test.mjs: run node .saen/fail-before.mjs run ' +
    `--epic ${EPIC} -- <command>`
  it('no fail-before record and no full run: both lines', () => {
    const lab = prLab()
    expect(lab.pr()).toEqual({ ok: false, lines: [
      noRunOfA,
      `checks: no full run covering ${lab.head().slice(0, 12)} (node .saen/full-check.mjs start)`,
    ] })
  })
  it.each([
    ['one that passed on the base', { exit: 0 }, ['checks: tests/a.test.mjs passed on the base']],
    ['one missing a new test file', { files: [] }, [noRunOfA]],
    ['one holding an old sha256', { files: [{ path: 'tests/a.test.mjs', sha256: sha256('old\n') }] }, [noRunOfA]],
  ])('a fail-before record: %s', (_name, over, lines) => {
    const lab = prLab()
    lab.fullRun(lab.head(), 'pass')
    failBefore(lab, over)
    expect(lab.pr()).toEqual({ ok: false, lines })
  })
  it('a fail-before record made on the final commit instead of the base does not count', () => {
    const lab = prLab()
    lab.fullRun(lab.head(), 'pass')
    failBefore(lab, { commit: lab.head() })
    expect(lab.pr().lines).toEqual([noRunOfA])
  })
  it('a full run that failed, and one cut with a file not cleared, are refused; a cut-rerun record clears it', () => {
    const lab = prLab()
    failBefore(lab)
    lab.fullRun(lab.head(), 'fail')
    expect(lab.pr().lines).toEqual([`checks: the full run on ${lab.head().slice(0, 12)} is fail`])
    const fileB = { path: 'tests/b.test.mjs', sha256: sha256('test b\n') }
    lab.fullRun(lab.head(), 'cut', { files: [...fileA, fileB] })
    const notCleared = (line) => `checks: cut file not cleared: ${line}`
    expect(lab.pr().lines).toEqual([notCleared('tests/a.test.mjs'), notCleared('tests/b.test.mjs')])
    lab.record({ kind: 'cut-rerun', files: fileA, what: 'other', exit: 1 })
    lab.record({ kind: 'cut-rerun', files: fileA, what: 'slow-ish' })
    expect(lab.pr().lines).toEqual(['checks: cut file not cleared: tests/b.test.mjs'])
    lab.record({ kind: 'cut-rerun', files: [fileB], what: 'slow' })
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
  it('all present: a failing fail-before run on the base holding every new test, and a passed full run', () => {
    const lab = prLab()
    failBefore(lab)
    lab.fullRun(lab.head(), 'pass')
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
  it('118 final review #13: the moved and split facts are read from git once for the PR, not once per test file', () => {
    const lab = new Lab()
    const tests = ['tests/a.test.mjs', 'tests/b.test.mjs', 'tests/c.test.mjs']
    for (const path of tests) lab.write(path, `${path}\n`)
    lab.commit('code and tests', 'src/a.js')
    lab.record()
    for (const path of tests) {
      lab.record({ kind: 'fail-before', commit: lab.base, files: [{ path, sha256: sha256(`${path}\n`) }], exit: 5,
        clean: false, what: PROBED })
    }
    let reads = 0 // each pairs reading lists the deleted test files once (fail-before-pairs.mjs testsBetween)
    const system = { ...lab.system, git: (top, args) => (args.includes('--diff-filter=D') && reads++, SYSTEM.git(top, args)) }
    const lines = prChecks({ repo: lab.repo, epic: EPIC }, system).lines
    expect(lines.filter((line) => line.includes('which git at the PR\'s base and head does not hold'))).toHaveLength(3)
    expect(reads).toBe(2) // stricter-tests.mjs's once and the PR rule's once; before the fix 4, the PR rule's per file
  })
  it('the newest covering run decides: a pass after a failure passes, a failure after a pass does not', () => {
    const lab = prLab()
    failBefore(lab)
    lab.fullRun(lab.head(), 'fail')
    lab.fullRun(lab.head(), 'pass')
    expect(lab.pr().ok).toBe(true)
    lab.fullRun(lab.head(), 'incomplete')
    expect(lab.pr().lines).toEqual([`checks: the full run on ${lab.head().slice(0, 12)} is incomplete`])
  })
})

describe('lead ruling: the PR rule judges the --head branch, not the folder\'s HEAD', () => {
  it('from main, the epic branch named is judged; a branch that is not here is a fixed line', async () => {
    const lab = new Lab()
    lab.write('tests/a.test.mjs', 'test a\n')
    const tip = lab.commit('code and test', 'src/a.js')
    lab.record()
    lab.git('checkout', '-q', 'main')
    const noRun = (sha) => `checks: no full run covering ${sha.slice(0, 12)} (node .saen/full-check.mjs start)`
    const judged = prChecks({ repo: lab.repo, epic: EPIC, branch: BRANCH }, lab.system)
    expect(judged.lines.at(-1)).toBe(noRun(tip))
    lab.fullRun(tip, 'pass')
    const files = [{ path: 'tests/a.test.mjs', sha256: sha256('test a\n') }]
    lab.record({ kind: 'fail-before', commit: lab.base, files, exit: 1, what: PROBED })
    expect(prChecks({ repo: lab.repo, epic: EPIC, branch: BRANCH }, lab.system)).toEqual({ ok: true, lines: [] })
    // fix pass A (FR-H1): main adds no test file, and a record with no test file is never a pass
    expect(prChecks({ repo: lab.repo, epic: EPIC }, lab.system).lines).toEqual([`checks: no test file added or ` +
      `changed since ${lab.base.slice(0, 12)}: a fail-before run needs one`, noRun(lab.base)])
    const missing = (b) =>
      `checks: the PR's head branch ${b} is not in this repo: fetch it, or run gh pr create from that branch`
    for (const branch of ['feature/epic-12-gone', '-x', 'a..b']) {
      const got = prChecks({ repo: lab.repo, epic: EPIC, branch }, lab.system)
      expect(got, branch).toEqual({ ok: false, lines: [missing(branch)] })
    }
    lab.said = []
    expect(await main(['pr', '--epic', EPIC, '--head', BRANCH], lab.system)).toBe(0)
    expect(await main(['pr', '--epic', EPIC, '--head', 'feature/epic-12-gone'], lab.system)).toBe(1)
    expect(lab.said.join('')).toBe(`${missing('feature/epic-12-gone')}\n`)
    expect(await main(['batch', '--epic', EPIC, '--head', BRANCH], lab.system)).toBe(2)
  })
})

describe('DW-5: a full run on an earlier commit', () => {
  it('covers H when only docs/epics/<folder>/ or docs/releases/ changed since; any other path does not', () => {
    const lab = new Lab()
    lab.write('tests/a.test.mjs', 'test a\n')
    const ran = lab.commit('code and test', 'src/a.js')
    lab.record()
    const files = [{ path: 'tests/a.test.mjs', sha256: sha256('test a\n') }]
    lab.record({ kind: 'fail-before', commit: lab.base, files, exit: 1, what: PROBED })
    lab.fullRun(ran, 'pass')
    lab.commit('status', `docs/epics/${EPIC}/STATUS.md`)
    lab.commit('report', 'docs/releases/1.0.0.md')
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
    lab.commit('another epic', 'docs/epics/13-y/README.md')
    lab.record() // review A M6: that commit is a batch commit too; its light check is here
    const line = `checks: no full run covering ${lab.head().slice(0, 12)} (node .saen/full-check.mjs start)`
    expect(lab.pr().lines).toEqual([line])
  })
})

describe('DW-6: the command line', () => {
  const run = async (lab, args) => {
    lab.said = []
    const code = await main(args, lab.system)
    return [code, lab.said.join('')]
  }
  it('batch and pr print the lines and exit 1, or exit 0, also in a repo without the guard layer', async () => {
    const lab = new Lab({ settings: {} })
    const merge = lab.merge('12.1')
    expect(await run(lab, ['batch', '--epic', EPIC])).toEqual([1, `${mergeLine(merge, 'merge story 12.1')}\n`])
    lab.record()
    expect(await run(lab, ['batch', '--epic', EPIC])).toEqual([0, ''])
    const [code, said] = await run(lab, ['pr', '--epic', EPIC])
    expect([code, said.split('\n')[0]]).toEqual([1, `checks: no test file added or changed since ` +
      `${lab.base.slice(0, 12)}: a fail-before run needs one`])
  })
  it('exit 2 on a bad folder or arguments; exit 3 on settings in error', async () => {
    const lab = new Lab()
    const bad = [['batch', '--epic', '13-none'], ['pr', '--epic', '../x'], ['batch'], ['other', '--epic', EPIC],
      ['pr', '--epic', EPIC, 'x']]
    for (const args of bad) {
      expect((await run(lab, args))[0], args.join(' ')).toBe(2)
    }
    lab.git('checkout', '-q', 'main') // review A H1: the default branch's settings are read, never HEAD's
    lab.write('.saen/process.json', JSON.stringify({ checks: { batch: 'yes' } }))
    lab.commit('bad settings')
    const [code, said] = await run(lab, ['batch', '--epic', EPIC])
    const line = "check-gate: checks: the default branch's .saen/process.json is in error: "
    expect([code, said.startsWith(line)]).toEqual([3, true])
  })
  it('the script started from its file', () => {
    const lab = new Lab()
    const env = { ...process.env, SAEN_STATE_DIR: lab.state }
    const r = spawnSync(process.execPath, [GATE, 'batch', '--epic', EPIC], { cwd: lab.repo, encoding: 'utf8', env })
    expect([r.status, r.stdout, r.stderr]).toEqual([0, '', ''])
  })
})

describe('DW-9: size and words', () => {
  it('check-gate.mjs is at most 500 lines and 40,960 bytes, and names no product', () => {
    const text = readFileSync(GATE, 'utf8')
    expect(text.split('\n').length).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
    expect(text).not.toMatch(/claude code|anthropic|github actions/i)
  })
})
