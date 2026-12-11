/**
 * process-kit-check-chain.test.mjs — story 110.2: the PR rule reads a green full run plus a chain of passing re-runs
 * (check-chain.mjs through check-gate.mjs), the light check a passing re-run gives, and the fail-before run of each
 * added test file (DW-3 to DW-10, DW-13).
 *
 * Each test makes a throwaway repo (main with the three re-run commands in its committed settings, then the
 * integration branch feature/epic-12-x) and a state folder of its own (SAEN_STATE_DIR through the system). Check
 * records are added with check-records.mjs append, as the broker and full-check.mjs's runner add them; re-run records
 * with rerun-records.mjs appendRerun, as rerun.mjs adds them (the rerun-records test runs the real rerun.mjs).
 * Nothing is run but git and the gate.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const { SYSTEM, batchGate, prChecks, main } = await import(join(CORE, 'check-gate.mjs'))
const { append, PROBED } = await import(join(CORE, 'check-records.mjs'))
const { appendRerun, commandHashes } = await import(join(CORE, 'rerun-records.mjs'))

const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`
const COMMANDS = { failureList: 'node tools/failures.mjs', checksForChange: 'node tools/touched.mjs',
  runChecks: 'node tools/run.mjs' }
const SETTINGS = { layers: ['core', 'guard'], commands: COMMANDS }
const FULL = 'run the full check'
const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const s12 = (sha) => sha.slice(0, 12)

class Lab {
  constructor({ settings = SETTINGS } = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-check-chain-')))
    scratch.push(root)
    this.repo = join(root, 'repo')
    this.state = join(root, 'state')
    mkdirSync(this.repo)
    mkdirSync(this.state, { mode: 0o700 })
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo, out: (t) => this.said.push(t),
      err: (t) => this.said.push(t) }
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
  record(over = {}) {
    append({
      v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'light-check', story: null, epic: EPIC, commit: this.head(),
      clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'light', argv: '0'.repeat(64), ...over,
    }, this.system)
  }
  fullRun(commit, what, over = {}) {
    this.record({ kind: 'full-run', commit, what, exit: what === 'pass' ? 0 : 1, ...over })
  }
  /** Writes a test file (committed with the next commit) and its fail-before proof on the base, as the probe writes
   * it (fix pass A: only a PROBED record with exit 1 proves; an epic with no test file cannot pass). */
  proven(path = 'tests/fb.test.mjs', text = 'fb\n') {
    this.write(path, text)
    this.record({ kind: 'fail-before', commit: this.base, files: [{ path, sha256: sha256(text) }], exit: 1,
      clean: false, what: PROBED })
  }
  rerun(since, commit, over = {}) {
    appendRerun({
      v: 1, time: '2026-12-10T01:00:00.000Z', kind: 'rerun', epic: EPIC, since, commit, clean: true, verdict: 'pass',
      failed: 0, touched: 1, commands: commandHashes(COMMANDS), exit: 0, signal: null, ranS: 1, ...over,
    }, this.system)
  }
  batch() {
    return batchGate({ repo: this.repo, epic: EPIC }, this.system)
  }
  pr() {
    return prChecks({ repo: this.repo, epic: EPIC }, this.system)
  }
}

/** A green full run F on A (a code commit with its light check, the fail-before record on the base), then a fix C1. */
function greenStart(options) {
  const lab = new Lab(options)
  lab.proven()
  lab.A = lab.commit('the epic\'s code', 'src/a.js')
  lab.record()
  lab.fullRun(lab.A, 'pass')
  lab.C1 = lab.commit('fix one', 'src/a.js')
  return lab
}

describe('DW-3: a green full run and passing re-runs up to the final commit pass, with no new light check', () => {
  it('one fix, one link: check-gate.mjs pr exits 0 (the base asks for a full run)', async () => {
    const lab = greenStart()
    const gap = `checks: no passing re-run continues the chain from ${s12(lab.A)} to ${s12(lab.C1)}: ${FULL}`
    expect(lab.pr().lines).toEqual([gap,
      `checks: batch commit ${s12(lab.C1)} (fix one) has no light-check record; run the batch's light check: ` +
      `node .saen/broker.mjs run --record light-check --epic ${EPIC} -- <command>`])
    lab.rerun(lab.A, lab.C1)
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
    lab.said = []
    expect(await main(['pr', '--epic', EPIC], lab.system)).toBe(0)
    expect(lab.said).toEqual([])
  })
  it('two fixes, two links', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1)
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.rerun(lab.C1, C2)
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
  it('a docs-only commit of the epic\'s folder between links and after the last one', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1)
    const D = lab.commit('status', `docs/epics/${EPIC}/STATUS.md`)
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.rerun(D, C2)
    lab.commit('status again', `docs/epics/${EPIC}/STATUS.md`)
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
  it('a fix branch merged with git merge --no-ff: the link on its tip covers the merge commit', () => {
    const lab = new Lab()
    lab.proven()
    const A = lab.commit('the epic\'s code', 'src/a.js')
    lab.record()
    lab.fullRun(A, 'pass')
    lab.git('checkout', '-q', '-b', 'fix/one', A)
    const x1 = lab.commit('fix one', 'src/a.js')
    lab.rerun(A, x1)
    lab.git('checkout', '-q', BRANCH)
    lab.git('merge', '-q', '--no-ff', '-m', 'merge fix one', 'fix/one')
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
  })
})

describe('DW-4: only a clean green full run starts a chain', () => {
  const red = (lab, sha) => `checks: the full run on ${s12(sha)} was red: ${FULL} on the fixed commit`
  it.each([['fail', {}], ['fail with a signal', { exit: 143, signal: 'SIGTERM' }]])('a %s run: no chain, and the ' +
    'older green run is not used in its place', (_name, over) => {
    const lab = greenStart()
    lab.record()
    lab.fullRun(lab.C1, 'fail', over)
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.rerun(lab.C1, C2)
    lab.rerun(lab.A, C2)
    expect(lab.pr()).toEqual({ ok: false, lines: [red(lab, lab.C1)] })
  })
  it.each(['changed', 'incomplete'])('a %s run starts no chain', (what) => {
    const lab = greenStart()
    lab.fullRun(lab.A, what)
    lab.rerun(lab.A, lab.C1)
    expect(lab.pr().lines).toEqual([`checks: the full run on ${s12(lab.A)} is ${what}: ${FULL}`])
  })
  it('a dirty green run starts no chain', () => {
    const lab = greenStart()
    lab.fullRun(lab.A, 'pass', { clean: false })
    lab.rerun(lab.A, lab.C1)
    expect(lab.pr().lines).toEqual([`checks: the full run on ${s12(lab.A)} ran on a dirty tree: ${FULL}`])
  })
  it('M3: a red run on a dirty tree after a clean green one is F; the green one is not used', () => {
    const lab = greenStart()
    lab.record()
    lab.fullRun(lab.C1, 'fail', { clean: false })
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.rerun(lab.A, C2, { failed: 0 })
    expect(lab.pr()).toEqual({ ok: false, lines: [red(lab, lab.C1)] })
  })
  it('a red full run newer than F on a commit amended away also asks for a full run', () => {
    const lab = greenStart()
    lab.fullRun(lab.C1, 'fail')
    lab.git('commit', '-q', '--amend', '-m', 'fix one, amended')
    const amended = lab.head()
    lab.rerun(lab.A, amended)
    expect(lab.pr().lines).toEqual([`checks: the full run on ${s12(lab.C1)} was red and is not in this branch's ` +
      `history: ${FULL} on the fixed commit`])
  })
})

describe('DW-5: a broken chain is refused with one line that names the reason and asks for a full run', () => {
  const at = (sha, reason) => `checks: the re-run on ${s12(sha)} ${reason}: ${FULL}`
  it('a gap between links', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1)
    const C2 = lab.commit('fix two', 'src/b.js')
    const C3 = lab.commit('fix three', 'src/c.js')
    lab.rerun(C2, C3)
    expect(lab.pr().lines).toContain(`checks: no passing re-run continues the chain from ${s12(lab.C1)} to ` +
      `${s12(C3)}: ${FULL}`)
  })
  it('a failed link', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1, { verdict: 'fail', exit: 1 })
    expect(lab.pr().lines).toContain(at(lab.C1, 'failed'))
  })
  it('a full record from F on, also when later links split the range; one from before F is not read', () => {
    const lab = greenStart()
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.rerun(lab.A, C2, { verdict: 'full', exit: 3, touched: 0 })
    lab.rerun(lab.A, lab.C1)
    lab.rerun(lab.C1, C2)
    expect(lab.pr()).toEqual({ ok: false, lines: [`checks: the re-run on ${s12(C2)} said FULL since ${s12(lab.A)}: ` +
      FULL] })
    const before = greenStart()
    before.rerun(before.base, before.A, { verdict: 'full', exit: 3, touched: 0 })
    before.rerun(before.A, before.C1)
    expect(before.pr()).toEqual({ ok: true, lines: [] })
  })
  it('an empty re-run over a code change', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1, { verdict: 'empty', touched: 0 })
    expect(lab.pr().lines).toContain(at(lab.C1, 'ran no check over a code change'))
  })
  it('a link on a dirty tree', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1, { clean: false })
    expect(lab.pr().lines).toContain(at(lab.C1, 'ran on a dirty tree'))
  })
  it('a since that is not an ancestor of the commit', () => {
    const lab = greenStart()
    lab.git('checkout', '-q', '-b', 'side', lab.A)
    const side = lab.commit('elsewhere', 'src/side.js')
    lab.git('checkout', '-q', BRANCH)
    lab.rerun(side, lab.C1)
    expect(lab.pr().lines).toContain(at(lab.C1, `starts from ${s12(side)}, which is not an ancestor of it`))
  })
  it('a newer failing record on the same commit, whatever its since', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1)
    expect(lab.pr().ok).toBe(true)
    lab.rerun(lab.C1, lab.C1, { verdict: 'fail', exit: 1 })
    expect(lab.pr().lines).toContain(at(lab.C1, 'failed'))
  })
})

describe('DW-6: the three commands come from the default refs', () => {
  it('a branch that changes commands.checksForChange to print nothing gets no chain', () => {
    const lab = greenStart()
    lab.write('.saen/process.json', JSON.stringify({ ...SETTINGS, commands: { ...COMMANDS, checksForChange: 'true' } }))
    const C2 = lab.commit('quiet change list')
    lab.rerun(lab.A, C2, { commands: commandHashes({ ...COMMANDS, checksForChange: 'true' }) })
    expect(lab.pr().lines).toContain(`checks: the re-run on ${s12(C2)} ran other commands than the default branch ` +
      `sets: ${FULL}`)
  })
  it('two default refs with different texts: no chain', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1)
    lab.git('update-ref', 'refs/remotes/origin/main', 'main')
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
    lab.git('checkout', '-q', '-b', 'other', 'main')
    lab.write('.saen/process.json', JSON.stringify({ ...SETTINGS, commands: { ...COMMANDS, runChecks: 'true' } }))
    lab.git('update-ref', 'refs/remotes/origin/master', lab.commit('other commands'))
    lab.git('checkout', '-q', BRANCH)
    // fix pass A (FR-M1): the doubt refuses the chain only; the light rule then takes no link (as 1.8.3)
    expect(lab.pr().lines).toEqual([`checks: the default branches set different re-run commands: ${FULL}`,
      `checks: batch commit ${s12(lab.C1)} (fix one) has no light-check record; run the batch's light check: ` +
      `node .saen/broker.mjs run --record light-check --epic ${EPIC} -- <command>`])
  })
  it('a repo that has not set them gets today\'s rule and today\'s line', () => {
    const lab = greenStart({ settings: { layers: ['core', 'guard'] } })
    lab.record()
    lab.rerun(lab.A, lab.C1)
    expect(lab.pr().lines).toEqual([`checks: no full run covering ${s12(lab.C1)} (node .saen/full-check.mjs start)`])
  })
})

describe('DW-7: a link is the light check only of the commits it covers', () => {
  const batchLine = (sha, subject, kind = 'commit') => `checks: batch ${kind} ${s12(sha)} (${subject}) has no ` +
    `light-check record; run the batch's light check: node .saen/broker.mjs run --record light-check --epic ${EPIC} ` +
    '-- <command>'
  it('a commit after the last link is still refused', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1)
    const C2 = lab.commit('fix two', 'src/b.js')
    expect(lab.batch().lines).toEqual([batchLine(C2, 'fix two')])
  })
  it('a code commit before F that had no light check is still refused', () => {
    const lab = new Lab()
    const B = lab.commit('early code', 'src/early.js')
    const A = lab.commit('the epic\'s code', 'src/a.js')
    lab.fullRun(A, 'pass')
    const C1 = lab.commit('fix one', 'src/a.js')
    lab.rerun(A, C1)
    expect(lab.batch().lines).toEqual([batchLine(B, 'early code'), batchLine(A, 'the epic\'s code')])
  })
  it('a merge whose since lies on the merged side branch is still refused', () => {
    const lab = new Lab()
    const A = lab.commit('the epic\'s code', 'src/a.js')
    lab.record()
    lab.fullRun(A, 'pass')
    lab.git('checkout', '-q', '-b', 'fix/one', A)
    const x1 = lab.commit('fix one', 'src/a.js')
    const x2 = lab.commit('fix one more', 'src/b.js')
    lab.rerun(x1, x2)
    lab.git('checkout', '-q', BRANCH)
    lab.git('merge', '-q', '--no-ff', '-m', 'merge fix one', 'fix/one')
    expect(lab.batch().lines).toEqual([batchLine(lab.head(), 'merge fix one', 'merge')])
  })
  it('two fix branches merged one after the other: the second merge is named', () => {
    const lab = greenStart()
    lab.git('reset', '-q', '--hard', lab.A)
    for (const name of ['x', 'y']) {
      lab.git('checkout', '-q', '-b', `fix/${name}`, lab.A)
      lab.rerun(lab.A, lab.commit(`fix ${name}`, `src/${name}.js`))
    }
    lab.git('checkout', '-q', BRANCH)
    lab.git('merge', '-q', '--no-ff', '-m', 'merge fix x', 'fix/x')
    lab.git('merge', '-q', '--no-ff', '-m', 'merge fix y', 'fix/y')
    const M2 = lab.head()
    const line = `checks: merge ${s12(M2)} joins fixes no single re-run covers: run the re-run on ${s12(M2)}`
    expect(lab.batch().lines).toEqual([line])
    expect(lab.pr().lines).toContain(line)
    lab.rerun(lab.A, M2)
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
})

describe('DW-8 and DW-9: a fail-before run for each added test file', () => {
  const testA = { path: 'tests/a.test.mjs', sha256: sha256('test a\n') }
  const testB = { path: 'tests/b.test.mjs', sha256: sha256('test b\n') }
  const noRun = (path) => `checks: no fail-before run of ${path}: run node .saen/fail-before.mjs run --epic ${EPIC} ` +
    '-- <command>'
  /** An epic branch adding two test files, with its light check and a passed full run on its head. */
  const twoTests = () => {
    const lab = new Lab()
    lab.write('tests/a.test.mjs', 'test a\n')
    lab.write('tests/b.test.mjs', 'test b\n')
    lab.commit('code and tests', 'src/a.js')
    lab.record()
    lab.fullRun(lab.head(), 'pass')
    lab.failBefore = (files, over = {}) =>
      lab.record({ kind: 'fail-before', commit: lab.base, files, exit: 1, what: PROBED, ...over })
    return lab
  }
  it('one run of both files does not count (it passes on the base today): each file is named', () => {
    const lab = twoTests()
    lab.failBefore([testA, testB])
    expect(lab.pr().lines).toEqual([noRun('tests/a.test.mjs'), noRun('tests/b.test.mjs')])
  })
  it('one passing file among failing ones is refused by name; both failing passes', () => {
    const lab = twoTests()
    lab.failBefore([testA])
    lab.failBefore([testB], { exit: 0 })
    expect(lab.pr().lines).toEqual(['checks: tests/b.test.mjs passed on the base'])
    lab.failBefore([testB])
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
  it('the newest record decides; an old sha256 or a killed run does not count; another file beside it may', () => {
    const lab = twoTests()
    lab.failBefore([testA])
    lab.failBefore([{ ...testB, sha256: sha256('old\n') }])
    expect(lab.pr().lines).toEqual([noRun('tests/b.test.mjs')])
    lab.failBefore([testB, { path: 'vitest.config.mjs', sha256: sha256('x') }])
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
    lab.failBefore([testA], { exit: 0 })
    expect(lab.pr().lines).toEqual(['checks: tests/a.test.mjs passed on the base'])
    lab.failBefore([testA], { exit: 137, signal: 'SIGKILL' })
    expect(lab.pr().lines).toEqual(['checks: the fail-before run of tests/a.test.mjs ended with exit 137 (SIGKILL): ' +
      'the test did not run'])
  })
  it('DW-9 (fix pass A, FR-H1): an epic that adds or changes no test file is refused, also with a record that names ' +
    'no test file', () => {
    const lab = new Lab()
    lab.commit('code only', 'src/a.js')
    lab.record()
    lab.fullRun(lab.head(), 'pass')
    const none = `checks: no test file added or changed since ${s12(lab.base)}: a fail-before run needs one`
    expect(lab.pr().lines).toEqual([none])
    lab.record({ kind: 'fail-before', commit: lab.base, files: [], exit: 1, what: PROBED })
    expect(lab.pr()).toEqual({ ok: false, lines: [none] })
  })
  it('fix pass A (FR-H1): a changed test file needs its own fail-before run, of the epic\'s version', () => {
    const lab = new Lab()
    lab.write('tests/old.test.mjs', 'old\n')
    lab.git('checkout', '-q', 'main')
    lab.commit('an old test on main')
    lab.base = lab.head()
    lab.git('checkout', '-q', BRANCH)
    lab.git('reset', '-q', '--hard', 'main')
    lab.write('tests/old.test.mjs', 'old, changed\n')
    lab.commit('code and a changed test', 'src/a.js')
    lab.record()
    lab.fullRun(lab.head(), 'pass')
    expect(lab.pr().lines).toEqual([noRun('tests/old.test.mjs')])
    const old = { path: 'tests/old.test.mjs', sha256: sha256('old\n') }
    lab.record({ kind: 'fail-before', commit: lab.base, files: [old], exit: 1, what: PROBED })
    expect(lab.pr().lines).toEqual([noRun('tests/old.test.mjs')])
    lab.record({ kind: 'fail-before', commit: lab.base, files: [{ ...old, sha256: sha256('old, changed\n') }], exit: 1,
      what: PROBED })
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
  it('fix pass A (SR-M3): only a record the probe wrote, with exit 1, proves; any other exit is not proven', () => {
    const lab = twoTests()
    lab.failBefore([testB])
    const notProven = (ended) => `checks: the fail-before run of tests/a.test.mjs is not proven (${ended}; only ` +
      'fail-before.mjs\'s exit 1 with the file named in the output counts): run node .saen/fail-before.mjs run ' +
      `--epic ${EPIC} --all -- <command>`
    lab.failBefore([testA], { what: 'npx' }) // by hand through the broker, as 1.8.3 wrote it
    expect(lab.pr().lines).toEqual([notProven('exit 1')])
    lab.failBefore([testA], { what: 'fail-before' }) // fail-before.mjs before the probe
    expect(lab.pr().lines).toEqual([notProven('exit 1')])
    lab.failBefore([testA], { exit: 2 })
    expect(lab.pr().lines).toEqual([notProven('exit 2')])
    lab.failBefore([testA], { exit: 3 })
    expect(lab.pr().lines).toEqual([notProven('exit 3')])
    lab.failBefore([testA])
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
})

describe('fix pass A (SR-M1): F is the full run on the newest commit of H\'s history, not the newest in the store', () => {
  it('red on B, then a pass on the older A written later, then a link from A to C: refused', () => {
    const lab = greenStart()
    lab.record()
    lab.fullRun(lab.C1, 'fail')
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.fullRun(lab.A, 'pass', { time: '2026-12-10T02:00:00.000Z' })
    lab.rerun(lab.A, C2)
    expect(lab.pr().lines).toContain(`checks: the full run on ${s12(lab.C1)} was red: ${FULL} on the fixed commit`)
    expect(lab.pr().ok).toBe(false)
  })
  it('a red run on a merged side commit that F does not hold asks for a full run', () => {
    const lab = greenStart()
    lab.git('checkout', '-q', '-b', 'side', lab.A)
    const Y = lab.commit('side work', 'src/y.js')
    lab.fullRun(Y, 'fail')
    lab.git('checkout', '-q', BRANCH)
    lab.record()
    lab.fullRun(lab.C1, 'pass', { time: '2026-12-10T02:00:00.000Z' })
    lab.git('merge', '-q', '--no-ff', '-m', 'merge side', 'side')
    lab.rerun(lab.C1, lab.head())
    expect(lab.pr().lines).toContain(`checks: the full run on ${s12(Y)} was red and the full run on ${s12(lab.C1)} ` +
      `does not hold its commit: ${FULL} on the fixed commit`)
  })
})

describe('fix pass A (SR-M2): a full run with no epic code in it starts no chain', () => {
  it('a green full run on the base, then a re-run from the base to the head: refused', () => {
    const lab = new Lab()
    lab.proven()
    lab.fullRun(lab.base, 'pass')
    const A = lab.commit('the epic\'s code', 'src/a.js')
    lab.record()
    lab.rerun(lab.base, A)
    expect(lab.pr().lines).toEqual([`checks: the full run on ${s12(lab.base)} is from before the epic's code: ${FULL}`])
  })
})

describe('fix pass A (FR-M1): a doubt about the links refuses only the chain', () => {
  /** Two default refs whose re-run commands differ. */
  const twoRefs = (lab) => {
    lab.git('update-ref', 'refs/remotes/origin/main', 'main')
    lab.git('checkout', '-q', '-b', 'other', 'main')
    lab.write('.saen/process.json', JSON.stringify({ ...SETTINGS, commands: { ...COMMANDS, runChecks: 'true' } }))
    lab.git('update-ref', 'refs/remotes/origin/master', lab.commit('other commands'))
    lab.git('checkout', '-q', BRANCH)
  }
  it('every light-check record present: the batch rule holds', () => {
    const lab = greenStart()
    lab.record()
    twoRefs(lab)
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
  })
  it('a clean green full run on the head and its light checks: the PR rule holds', () => {
    const lab = greenStart()
    lab.record()
    lab.fullRun(lab.C1, 'pass')
    twoRefs(lab)
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
})

describe('fix pass A (FR-L9): a passing re-run that starts before F names the --since it needs', () => {
  it('a re-run from the base over the whole epic', () => {
    const lab = greenStart()
    lab.rerun(lab.base, lab.C1)
    expect(lab.pr().lines).toContain(`checks: the re-run on ${s12(lab.C1)} starts from ${s12(lab.base)}, before the ` +
      `full run on ${s12(lab.A)}: run it again with --since ${s12(lab.A)}`)
  })
})

describe('DW-10: a broken chain in the new store asks for the full run', () => {
  it('a line added by hand breaks the store: one line, never "no re-runs, all fine"', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1)
    const store = join(lab.state, 'check-records', `${SYSTEM.repo(lab.repo).repo}.reruns.jsonl`)
    appendFileSync(store, `${JSON.stringify({ kind: 'rerun' })}\n`)
    const { ok, lines } = lab.pr()
    expect(ok).toBe(false)
    expect(lines.filter((l) => l.startsWith('checks: the re-run records cannot be read ('))).toHaveLength(1)
    expect(lines.some((l) => l.endsWith(`: ${FULL}`))).toBe(true)
  })
})

describe('DW-13: a story built after the full run asks for a full run', () => {
  const ownTests = (lab, commit) => lab.record({ kind: 'own-tests', story: '12.1', commit, what: 'own' })
  it('an own-tests record on an ancestor of H but not of F is named', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1)
    ownTests(lab, lab.A)
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
    ownTests(lab, lab.C1)
    expect(lab.pr().lines).toEqual([`checks: story 12.1 was built after the full run on ${s12(lab.A)}: ${FULL}`])
  })
  it('a record on a commit that is no ancestor of H (a rebased story branch) is not read', () => {
    const lab = greenStart()
    lab.rerun(lab.A, lab.C1)
    lab.git('checkout', '-q', '-b', 'story/12.1-old', lab.A)
    ownTests(lab, lab.commit('the story before its rebase', 'src/story.js'))
    lab.git('checkout', '-q', BRANCH)
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
})
