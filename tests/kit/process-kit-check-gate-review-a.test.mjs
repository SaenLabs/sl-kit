/**
 * process-kit-check-gate-review-a.test.mjs — epic 108's PR review A (ruling R14), the gate side: H1 (checks.* from the
 * default branch), M2 (the PR rule reads only full-run records), M5 (any merge style), M6 (the PR rule asks for the
 * last batch's light check), M7 (a cut re-run on a clean tree at the run's commit), L1 (a fail-before run that never
 * ran), the record chain, the full-run record's shape, and prHead (H2's reading of `gh pr create` words).
 *
 * Each test makes a throwaway repo (main with the settings, then the integration branch feature/epic-12-x) and a state
 * folder of its own; records are added with check-records.mjs append. Nothing is run but git.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const GATE = await import(join(CORE, 'check-gate.mjs'))
const RECORDS = await import(join(CORE, 'check-records.mjs'))
const { repoPath } = await import(join(CORE, 'run-ledger.mjs'))
const { classify } = await import(join(__dirname, '..', '..', 'kit', 'guard', '.saen', 'approvals-git.mjs'))
const { SYSTEM, batchGate, prChecks, guardBatch } = GATE
const { append, read } = RECORDS

const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`
const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const words = (line) => line.split(' ').map((value) => ({ value, literal: true }))

class Lab {
  constructor({ settings = { layers: ['core', 'guard'] } } = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-gate-review-a-')))
    scratch.push(root)
    this.repo = join(root, 'repo')
    this.state = join(root, 'state')
    mkdirSync(this.repo)
    mkdirSync(this.state, { mode: 0o700 })
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo, out: () => {}, err: () => {} }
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
  /** A story branch from the integration branch with one commit, merged with `how` (git merge flags). */
  merge(story, how = ['--no-ff']) {
    this.git('checkout', '-q', '-b', `story/${story}-a`, BRANCH)
    this.commit(`story ${story}`, `src/${story}.js`)
    this.git('checkout', '-q', BRANCH)
    this.git('merge', '-q', ...how, `story/${story}-a`)
    if (how.includes('--squash')) this.commit(`squash story ${story}`)
    return this.head()
  }
  record(over = {}) {
    append({
      v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'light-check', story: null, epic: EPIC, commit: this.head(),
      clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'light', argv: '0'.repeat(64), ...over,
    }, this.system)
  }
  /** A full-run record, as full-check.mjs's runner appends it (the lead's M2 contract). */
  fullRun(what, over = {}) {
    this.record({ kind: 'full-run', what, files: [], ...over })
  }
  batch() {
    return batchGate({ repo: this.repo, epic: EPIC }, this.system)
  }
  pr() {
    return prChecks({ repo: this.repo, epic: EPIC }, this.system)
  }
}
const worktree = (lab) => [{ cwd: lab.repo, override: undefined, args: words(`worktree add ${lab.repo}-12.3 -b story/12.3-x ${BRANCH}`) }]
const testA = [{ path: 'tests/a.test.mjs', sha256: sha256('test a\n') }]
/** An epic branch that adds tests/a.test.mjs and src/a.js, with a failing fail-before record on the base. */
const prLab = () => {
  const lab = new Lab()
  lab.write('tests/a.test.mjs', 'test a\n')
  lab.commit('code and test', 'src/a.js')
  lab.record({ kind: 'fail-before', commit: lab.base, files: testA, exit: 1, clean: false, what: RECORDS.PROBED })
  return lab
}

describe('H1: checks.* come from the default branch, never HEAD or a work tree', () => {
  it('checks.batch false, or no settings file, committed on the integration branch does not turn the batch rule off', () => {
    for (const change of ['off', 'removed']) {
      const lab = new Lab()
      const merge = lab.merge('12.1')
      if (change === 'off') lab.write('.saen/process.json', JSON.stringify({ layers: ['core', 'guard'], checks: { batch: false, ready: false, pr: false } }))
      else lab.git('rm', '-q', '.saen/process.json')
      lab.commit(`settings ${change}`)
      expect(GATE.settingsOf(lab.repo, lab.system).checks?.batch, change).toBe(true)
      // kit 1.9.2 (story 113.1): the batch rule holds the merge, not the branch
      const asked = { repo: lab.repo, epic: EPIC, story: '12.3', tip: lab.base, head: lab.head(BRANCH), into: BRANCH }
      expect(GATE.mergeGate(asked, lab.system), change).toEqual({ ok: false, lines: [`checks: story 12.3 may not merge ` +
        `yet: merge ${merge.slice(0, 12)} of story 12.1 has no green batch check; finish its batch first: node ` +
        `.saen/broker.mjs run --record light-check --epic ${EPIC} -- <command>`] })
      expect(guardBatch(worktree(lab), classify, lab.system), change).toBeNull()
    }
  })
  it('settings turned on on a branch only do not count; settings in error there are not the default branch\'s', () => {
    const lab = new Lab({ settings: { layers: ['core'] } })
    lab.write('.saen/process.json', JSON.stringify({ layers: ['core', 'guard'] }))
    lab.commit('guard on, on the branch only')
    expect(GATE.settingsOf(lab.repo, lab.system)).toEqual({ checks: { ready: false, batch: false, pr: false, testFiles: [] } })
    lab.write('.saen/process.json', JSON.stringify({ checks: { batch: 'yes' } }))
    lab.commit('bad settings on the branch')
    expect(GATE.settingsOf(lab.repo, lab.system).error).toBeUndefined()
  })
  it('settings in error on the default branch are an error', () => {
    const lab = new Lab()
    lab.git('checkout', '-q', 'main')
    lab.write('.saen/process.json', JSON.stringify({ checks: { batch: 'yes' } }))
    lab.commit('bad settings on main')
    expect(GATE.settingsOf(lab.repo, lab.system).error).toMatch(/checks\.batch/)
  })
})

describe('M5: the batch rule counts every commit that changes code, whatever the merge style', () => {
  it.each([['a fast-forward', ['--ff']], ['a squash', ['--squash']]])('%s merge with no light-check record is named', (_name, how) => {
    const lab = new Lab()
    lab.merge('12.1', how)
    const { ok, lines } = lab.batch()
    expect([ok, lines.length, /^checks: batch commit [0-9a-f]{12} \(/.test(lines[0] ?? '')]).toEqual([false, 1, true])
    lab.record()
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
  })
  it('a commit of the epic folder only is not a batch commit', () => {
    const lab = new Lab()
    lab.commit('status', `docs/epics/${EPIC}/STATUS.md`)
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
  })
})

describe('M6: the PR rule asks for the last batch\'s light-check record', () => {
  it('a merged last batch with no light check is named at the PR; a record at the head clears it', () => {
    const lab = prLab()
    const merge = lab.merge('12.1')
    lab.fullRun('pass')
    const { ok, lines } = lab.pr()
    expect([ok, lines.some((l) => l.startsWith(`checks: batch merge ${merge.slice(0, 12)} `))]).toEqual([false, true])
    lab.record()
    lab.fullRun('pass')
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
})

describe('M2: the PR rule trusts only full-run records in the store', () => {
  it('a hand-made run folder with a passed result does not satisfy the rule', () => {
    const lab = prLab()
    lab.record()
    const id = 'w0123456789ab-20261210T040000000-00000001'
    const folder = join(lab.state, 'checks', sha256(repoPath(lab.repo).path), id)
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    for (const dir of [join(lab.state, 'checks'), dirname(folder)]) spawnSync('chmod', ['700', dir])
    writeFileSync(join(folder, 'record'), JSON.stringify({ id, commit: lab.head(), at: 1 }), { mode: 0o600 })
    writeFileSync(join(folder, 'result'), JSON.stringify({ id, state: 'passed', left: [] }), { mode: 0o600 })
    expect(lab.pr().lines).toEqual([`checks: no full run covering ${lab.head().slice(0, 12)} (node .saen/full-check.mjs start)`])
    lab.fullRun('pass')
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
  it.each(['changed', 'incomplete', 'fail'])('a %s run never passes; a dirty pass does not either', (what) => {
    const lab = prLab()
    lab.record()
    lab.fullRun(what)
    expect(lab.pr().lines).toEqual([`checks: the full run on ${lab.head().slice(0, 12)} is ${what}`])
    lab.fullRun('pass', { clean: false })
    expect(lab.pr().lines).toEqual([`checks: the full run on ${lab.head().slice(0, 12)} ran on a dirty tree`])
  })
  it('the full-run shape: epic required, story null, what one of five; --record cannot write one', () => {
    const lab = new Lab()
    const good = { v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'full-run', story: null, epic: EPIC, commit: lab.head(),
      clean: true, files: testA, exit: 0, signal: null, ranS: 1, lease: null, what: 'cut', argv: '0'.repeat(64) }
    expect(RECORDS.isRecord(good)).toBe(true)
    for (const what of ['pass', 'cut', 'changed', 'incomplete', 'fail']) expect(RECORDS.isRecord({ ...good, what })).toBe(true)
    for (const bad of [{ epic: null }, { story: '12.1' }, { what: 'passed' }, { what: 'light' }]) {
      expect(RECORDS.isRecord({ ...good, ...bad }), JSON.stringify(bad)).toBe(false)
    }
    expect(RECORDS.askProblem({ record: 'full-run', epic: EPIC })).toMatch(/^--record must be /)
  })
})

describe('M7: a cut file is cleared only by a later re-run on a clean tree at the run\'s commit', () => {
  it('dirty, another commit, another sha256, or before the run: not cleared; the right one clears it', () => {
    const lab = prLab()
    lab.record()
    const rerun = (over) => lab.record({ kind: 'cut-rerun', files: testA, what: 'slow', ...over })
    rerun({}) // before the run
    lab.fullRun('cut', { files: testA })
    const line = ['checks: cut file not cleared: tests/a.test.mjs']
    expect(lab.pr().lines).toEqual(line)
    rerun({ clean: false })
    rerun({ commit: lab.base })
    rerun({ files: [{ path: 'tests/a.test.mjs', sha256: sha256('a comment\n') }] })
    rerun({ exit: 137, signal: 'SIGKILL' })
    expect(lab.pr().lines).toEqual(line)
    rerun({})
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
})

describe('L1: a fail-before run that never ran, or was killed, does not count', () => {
  it.each([[127, null], [137, 'SIGKILL'], [126, null]])('exit %s', (exit, signal) => {
    const lab = new Lab()
    lab.write('tests/a.test.mjs', 'test a\n')
    lab.commit('code and test', 'src/a.js')
    lab.record()
    lab.fullRun('pass')
    lab.record({ kind: 'fail-before', commit: lab.base, files: testA, exit, signal })
    expect(lab.pr().ok).toBe(false)
    lab.record({ kind: 'fail-before', commit: lab.base, files: testA, exit: 1, what: RECORDS.PROBED })
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
})

describe('M1 (R14): the store is a chain; a line added by hand breaks it and every gate says so', () => {
  it('a forged light-check line appended with echo makes read throw and the batch rule print its line', () => {
    const lab = new Lab()
    lab.merge('12.1')
    lab.record({ commit: lab.base }) // a real record, not covering the merge
    const store = join(lab.state, 'check-records', `${RECORDS.SYSTEM.repo(lab.repo).repo}.jsonl`)
    const forged = { v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'light-check', story: null, epic: EPIC,
      commit: lab.head(), clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'light',
      argv: '0'.repeat(64) }
    appendFileSync(store, `${JSON.stringify(forged)}\n`)
    expect(() => read({}, lab.system)).toThrow(/chain is broken at .*line 2/)
    const { ok, lines } = lab.batch()
    expect([ok, lines.length, lines[0].startsWith('checks: check records cannot be read: ')]).toEqual([false, 1, true])
    // a copied prev of another line does not help either
    const lines2 = readFileSync(store, 'utf8').trim().split('\n')
    writeFileSync(store, `${lines2[0]}\n${JSON.stringify({ ...forged, prev: JSON.parse(lines2[0]).prev })}\n`, { mode: 0o600 })
    expect(() => read({}, lab.system)).toThrow(/chain is broken/)
  })
  it('records appended through append chain, and read returns them without the chain key', () => {
    const lab = new Lab()
    lab.record()
    lab.record({ exit: 1 })
    const got = read({}, lab.system)
    expect(got.map((r) => [r.exit, Object.hasOwn(r, 'prev')])).toEqual([[0, false], [1, false]])
  })
})

describe('H2: prHead reads the head of `gh pr create` as gh does', () => {
  const head = (line) => GATE.prHead(line.split(' ').filter(Boolean).map((value) => ({ value, literal: !value.includes('$') })))
  it.each([
    ['--fill', undefined], ['-Hfeature/epic-12-x', 'feature/epic-12-x'], ['--fill -dH feature/epic-12-x', 'feature/epic-12-x'],
    ['--head story/12.1-a --head feature/epic-12-x', 'feature/epic-12-x'], ['--head=o:feature/epic-12-x', 'o:feature/epic-12-x'],
    ['-H=feature/epic-12-x', 'feature/epic-12-x'], ['-H feature/epic-12-x', 'feature/epic-12-x'], ['-tH --fill', undefined],
    ['-t T --body=$X', undefined], ['--head $B', null], ['--fill $X', null], ['--head=', null], ['--head', null],
  ])('%s', (line, expected) => {
    expect(head(line)).toBe(expected)
  })
})
