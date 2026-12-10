/**
 * process-kit-check-gate.test.mjs — story 108.5: check-gate.mjs, the batch rule and the PR rule read from the check
 * records and the full runs (DW-1 to DW-6, DW-9).
 *
 * Each test makes a throwaway repo (main, then the integration branch feature/epic-12-x with story merges) and a state
 * folder of its own; records are added with check-records.mjs append, and full runs are written as full-check.mjs
 * saves them (record and result under checks/<repo id>/<run id>/). Nothing is run but git and the script.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const GATE = join(CORE, 'check-gate.mjs')
const { SYSTEM, batchGate, prChecks, guardBatch, main } = await import(GATE)
const { append } = await import(join(CORE, 'check-records.mjs'))
const { repoPath } = await import(join(CORE, 'run-ledger.mjs'))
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
  /** A full run of this repo, saved as full-check.mjs saves it. */
  fullRun(commit, state, { at = Date.now(), cut } = {}) {
    const n = (this.runs = (this.runs ?? 0) + 1)
    const id = `w0123456789ab-20261210T0350000${String(n).padStart(2, '0')}-0000000${n}`
    const folder = join(this.state, 'checks', sha256(repoPath(this.repo).path), id)
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    for (const dir of [join(this.state, 'checks'), dirname(folder)]) spawnSync('chmod', ['700', dir])
    writeFileSync(join(folder, 'record'), JSON.stringify({ id, commit, at }), { mode: 0o600 })
    const result = { id, state, left: [], seconds: 1, ...(cut ? { cut } : {}) }
    writeFileSync(join(folder, 'result'), JSON.stringify(result), { mode: 0o600 })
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
  it('with it on, the same command reads the store once and is refused with the guard\'s last line', () => {
    const lab = new Lab()
    const merge = lab.merge('12.1')
    const found = guardBatch(gits(lab, add(lab)), classify, lab.system)
    expect(found).toEqual({
      lines: [mergeLine(merge, 'merge story 12.1')],
      last: `epic ${EPIC} waits for its batch check. Override: SAEN_GUARD_OVERRIDE=<reason>, logged.`,
      pattern: `checks batch ${EPIC}`,
      overrides: [undefined],
    })
    expect(lab.reads).toBe(1)
  })
})

describe('DW-4: the PR rule', () => {
  /** An epic branch that adds tests/a.test.mjs and src/a.js; the head. */
  const prLab = () => {
    const lab = new Lab()
    lab.write('tests/a.test.mjs', 'test a\n')
    lab.commit('code and test', 'src/a.js')
    return lab
  }
  const fileA = [{ path: 'tests/a.test.mjs', sha256: sha256('test a\n') }]
  const failBefore = (lab, over = {}) =>
    lab.record({ kind: 'fail-before', commit: lab.base, files: fileA, exit: 1, clean: false, ...over })
  it('no fail-before record and no full run: both lines', () => {
    const lab = prLab()
    expect(lab.pr()).toEqual({ ok: false, lines: [
      `checks: no fail-before record for ${lab.base.slice(0, 12)}`,
      `checks: no full run covering ${lab.head().slice(0, 12)} (node .saen/full-check.mjs start)`,
    ] })
  })
  it.each([
    ['one that passed on the base', { exit: 0 },
      ['checks: fail-before run passed on the base: every new test passed there']],
    ['one missing a new test file', { files: [] }, ['checks: fail-before run misses tests/a.test.mjs']],
    ['one holding an old sha256', { files: [{ path: 'tests/a.test.mjs', sha256: sha256('old\n') }] },
      ['checks: fail-before run misses tests/a.test.mjs']],
  ])('a fail-before record: %s', (_name, over, lines) => {
    const lab = prLab()
    lab.fullRun(lab.head(), 'passed')
    failBefore(lab, over)
    expect(lab.pr()).toEqual({ ok: false, lines })
  })
  it('a fail-before record made on the final commit instead of the base does not count', () => {
    const lab = prLab()
    lab.fullRun(lab.head(), 'passed')
    failBefore(lab, { commit: lab.head() })
    expect(lab.pr().lines).toEqual([`checks: no fail-before record for ${lab.base.slice(0, 12)}`])
  })
  it('a full run that failed, and one cut with a line not cleared, are refused; a cut-rerun record clears it', () => {
    const lab = prLab()
    failBefore(lab)
    lab.fullRun(lab.head(), 'failed')
    expect(lab.pr().lines).toEqual([`checks: the full run on ${lab.head().slice(0, 12)} is failed`])
    lab.fullRun(lab.head(), 'cut', { cut: ['tests/a.test.mjs', 'group:slow'] })
    const notCleared = (line) => `checks: cut file not cleared: ${line}`
    expect(lab.pr().lines).toEqual([notCleared('tests/a.test.mjs'), notCleared('group:slow')])
    lab.record({ kind: 'cut-rerun', files: fileA, what: 'other', exit: 1 })
    lab.record({ kind: 'cut-rerun', files: fileA, what: 'slow-ish' })
    expect(lab.pr().lines).toEqual(['checks: cut file not cleared: group:slow'])
    lab.record({ kind: 'cut-rerun', files: [], what: 'slow' })
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
  it('all present: a failing fail-before run on the base holding every new test, and a passed full run', () => {
    const lab = prLab()
    failBefore(lab)
    lab.fullRun(lab.head(), 'passed')
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
  it('the newest covering run decides: a pass after a failure passes, a failure after a pass does not', () => {
    const lab = prLab()
    failBefore(lab)
    lab.fullRun(lab.head(), 'failed', { at: 1000 })
    lab.fullRun(lab.head(), 'passed', { at: 2000 })
    expect(lab.pr().ok).toBe(true)
    lab.fullRun(lab.head(), 'timed-out', { at: 3000 })
    expect(lab.pr().lines).toEqual([`checks: the full run on ${lab.head().slice(0, 12)} is timed-out`])
  })
})

describe('lead ruling: the PR rule judges the --head branch, not the folder\'s HEAD', () => {
  it('from main, the epic branch named is judged; a branch that is not here is a fixed line', async () => {
    const lab = new Lab()
    lab.write('tests/a.test.mjs', 'test a\n')
    const tip = lab.commit('code and test', 'src/a.js')
    lab.git('checkout', '-q', 'main')
    const noRun = (sha) => `checks: no full run covering ${sha.slice(0, 12)} (node .saen/full-check.mjs start)`
    const judged = prChecks({ repo: lab.repo, epic: EPIC, branch: BRANCH }, lab.system)
    expect(judged.lines.at(-1)).toBe(noRun(tip))
    lab.fullRun(tip, 'passed')
    const files = [{ path: 'tests/a.test.mjs', sha256: sha256('test a\n') }]
    lab.record({ kind: 'fail-before', commit: lab.base, files, exit: 1 })
    expect(prChecks({ repo: lab.repo, epic: EPIC, branch: BRANCH }, lab.system)).toEqual({ ok: true, lines: [] })
    expect(prChecks({ repo: lab.repo, epic: EPIC }, lab.system).lines).toEqual([noRun(lab.base)])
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
    const files = [{ path: 'tests/a.test.mjs', sha256: sha256('test a\n') }]
    lab.record({ kind: 'fail-before', commit: lab.base, files, exit: 1 })
    lab.fullRun(ran, 'passed')
    lab.commit('status', `docs/epics/${EPIC}/STATUS.md`)
    lab.commit('report', 'docs/releases/1.0.0.md')
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
    lab.commit('another epic', 'docs/epics/13-y/README.md')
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
    expect([code, said.split('\n')[0]]).toEqual([1, `checks: no fail-before record for ${lab.base.slice(0, 12)}`])
  })
  it('exit 2 on a bad folder or arguments; exit 3 on settings in error', async () => {
    const lab = new Lab()
    const bad = [['batch', '--epic', '13-none'], ['pr', '--epic', '../x'], ['batch'], ['other', '--epic', EPIC],
      ['pr', '--epic', EPIC, 'x']]
    for (const args of bad) {
      expect((await run(lab, args))[0], args.join(' ')).toBe(2)
    }
    lab.write('.saen/process.json', JSON.stringify({ checks: { batch: 'yes' } }))
    lab.commit('bad settings')
    const [code, said] = await run(lab, ['batch', '--epic', EPIC])
    expect([code, said.startsWith("check-gate: checks: HEAD's .saen/process.json is in error: ")]).toEqual([3, true])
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
