/**
 * process-kit-rerun-records.test.mjs — story 110.2: rerun.mjs writes one re-run record per run that got as far as a
 * verdict (rerun-records.mjs; DW-1, DW-2), the old store is untouched (DW-10), and the sizes (DW-12).
 *
 * Each test makes a git repo in a temporary folder on the integration branch feature/epic-12-x, with fake commands
 * (failureList and checksForChange print files the test wrote; runChecks exits with the code a test asks for), and a
 * state folder of its own (SAEN_STATE_DIR). The real rerun.mjs runs with node, as a person runs it.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync,
  writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'rerun.mjs')
const RECORDS = await import(join(CORE, 'check-records.mjs'))
const { SYSTEM, readReruns, isRerun } = await import(join(CORE, 'rerun-records.mjs'))
const BASE_COMMIT = 'c8355bf'
const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-rerun-records-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']

class Lab {
  constructor({ failures = 'a\tFAIL one\n', touched = 'b\n', runCode = 0, branch = BRANCH } = {}) {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.home = join(this.dir, 'home')
    this.runDir = join(this.dir, 'run')
    for (const d of [join(this.repo, '.saen'), join(this.repo, 'docs', 'epics', EPIC), this.runDir, this.home]) {
      mkdirSync(d, { recursive: true })
    }
    mkdirSync(this.state, { mode: 0o700 })
    writeFileSync(join(this.dir, 'failures.txt'), failures)
    writeFileSync(join(this.dir, 'touched.txt'), touched)
    this.commands = {
      failureList: `cat '${this.dir}/failures.txt'`,
      checksForChange: `cat '${this.dir}/touched.txt'`,
      runChecks: `exit ${runCode}`,
    }
    const settings = JSON.stringify({ schemaVersion: 1, commands: this.commands })
    writeFileSync(join(this.repo, '.saen', 'process.json'), settings)
    writeFileSync(join(this.repo, 'docs', 'epics', EPIC, 'README.md'), '# epic\n')
    this.git('init', '-q', '-b', 'main')
    this.git('add', '-A')
    this.git('commit', '-q', '-m', 'base')
    this.base = this.git('rev-parse', 'HEAD')
    this.git('checkout', '-q', '-b', branch)
    writeFileSync(join(this.repo, 'fix.js'), 'fix\n')
    this.git('add', '-A')
    this.git('commit', '-q', '-m', 'the fix')
    this.head = this.git('rev-parse', 'HEAD')
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo }
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.repo, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  rerun(extra = [], env = {}) {
    const r = spawnSync(process.execPath, [SCRIPT, '--run', this.runDir, '--since', this.base, ...extra], {
      cwd: this.repo, encoding: 'utf8', timeout: 60_000,
      env: { PATH: process.env.PATH, HOME: this.home, LC_ALL: 'C', SAEN_STATE_DIR: this.state, ...env },
    })
    expect(r.error).toBeUndefined()
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }
  records() {
    return readReruns({}, this.system)
  }
}

describe('DW-1: one record per run that got as far as a verdict', () => {
  it.each([
    ['pass', {}, [], 0, { failed: 1, touched: 1 }],
    ['fail', { runCode: 1 }, [], 1, { failed: 1, touched: 1 }],
    ['full', { touched: 'FULL\n' }, [], 3, { failed: 1, touched: 0 }],
    ['empty', { failures: '', touched: '' }, ['--allow-empty'], 0, { failed: 0, touched: 0 }],
  ])('%s', (verdict, options, extra, code, counts) => {
    const lab = new Lab(options)
    const r = lab.rerun(extra)
    expect(r.status, r.stdout + r.stderr).toBe(code)
    expect(r.stdout).toContain(`rerun: re-run record written (epic ${EPIC}, ${verdict})`)
    const got = lab.records()
    expect(got).toHaveLength(1)
    const [one] = got
    expect(isRerun(one)).toBe(true)
    expect(Object.keys(one)).toEqual(['v', 'time', 'kind', 'epic', 'since', 'commit', 'clean', 'verdict', 'failed',
      'touched', 'commands', 'exit', 'signal', 'ranS'])
    expect(one).toMatchObject({ v: 1, kind: 'rerun', epic: EPIC, since: lab.base, commit: lab.head, clean: true,
      verdict, exit: code, signal: null, ...counts })
    expect(one.commands).toEqual({ failureList: sha256(lab.commands.failureList),
      checksForChange: sha256(lab.commands.checksForChange), runChecks: sha256(lab.commands.runChecks) })
    const line = readFileSync(join(lab.state, 'check-records', `${SYSTEM.repo(lab.repo).repo}.reruns.jsonl`), 'utf8')
    expect(JSON.parse(line).prev).toBe('0'.repeat(64))
  })
  it('a tree that changes during the run is recorded as not clean; a signal of runChecks is kept', () => {
    // 110.12: a tree that is not clean at the start is refused, with no record (process-kit-work-state.test.mjs)
    const lab = new Lab()
    writeFileSync(join(lab.repo, 'fix.js'), 'changed\n')
    expect(lab.rerun().status).toBe(1)
    expect(lab.records()).toEqual([])
    const changing = new Lab()
    const file = join(changing.repo, '.saen', 'process.json')
    writeFileSync(file, JSON.stringify({ commands: { ...changing.commands, runChecks: 'printf changed > fix.js' } }))
    changing.git('commit', '-q', '-am', 'a runChecks that changes the tree')
    expect(changing.rerun().status).toBe(0)
    expect(changing.records()[0].clean).toBe(false)
    const killed = new Lab()
    const settings = join(killed.repo, '.saen', 'process.json')
    writeFileSync(settings, JSON.stringify({ commands: { ...killed.commands, runChecks: 'kill -TERM $$' } }))
    killed.git('commit', '-q', '-am', 'a runChecks that is killed')
    expect(killed.rerun().status).toBe(1)
    expect(killed.records()[0]).toMatchObject({ verdict: 'fail', exit: 1, signal: 'SIGTERM' })
  })
  it('a refusal before a verdict writes none, with exit codes 1 and 2 as before', () => {
    const lab = new Lab({ failures: '' })
    expect(lab.rerun().status).toBe(1) // an empty failure list without --allow-empty
    rmSync(lab.runDir, { recursive: true })
    expect(lab.rerun(['--allow-empty']).status).toBe(1) // no run folder
    expect(lab.rerun(['--epic', '../x']).status).toBe(2)
    expect(lab.records()).toEqual([])
    expect(existsSync(join(lab.state, 'check-records'))).toBe(false)
  })
  it('two re-runs add two chained records, oldest first', () => {
    const lab = new Lab()
    lab.rerun()
    lab.rerun()
    const store = join(lab.state, 'check-records', `${SYSTEM.repo(lab.repo).repo}.reruns.jsonl`)
    const lines = readFileSync(store, 'utf8').trim().split('\n')
    expect(JSON.parse(lines[1]).prev).toBe(sha256(lines[0]))
    expect((statSync(store).mode & 0o777).toString(8)).toBe('600')
  })
})

describe('DW-2: which epic, and a record that cannot be written', () => {
  it('--epic names the epic; on a branch that is no integration branch, without it, no record and a line', () => {
    const lab = new Lab({ branch: 'fix/one' })
    const none = lab.rerun()
    expect(none.status).toBe(0)
    expect(none.stderr).toContain('rerun: no re-run record written (no --epic, and the branch fix/one is no ' +
      'integration branch)')
    expect(lab.records()).toEqual([])
    expect(lab.rerun(['--epic', EPIC]).status).toBe(0)
    expect(lab.records().map((r) => r.epic)).toEqual([EPIC])
    const missing = lab.rerun(['--epic', '13-none'])
    expect([missing.status, missing.stderr.includes('rerun: no re-run record written (docs/epics/13-none is not a ' +
      'folder)')]).toEqual([0, true])
    lab.git('checkout', '-q', '--detach')
    expect(lab.rerun().stderr).toContain('no re-run record written (no --epic, and HEAD is on no branch)')
  })
  it('a store that cannot be written prints one line and keeps the exit code', () => {
    const lab = new Lab({ runCode: 1 })
    writeFileSync(join(lab.state, 'check-records'), 'not a folder\n')
    const r = lab.rerun()
    expect(r.status).toBe(1)
    expect(r.stderr.split('\n').filter((l) => l.startsWith('rerun: no re-run record written ('))).toHaveLength(1)
  })
})

describe('DW-10: the old store is untouched', () => {
  it('after a re-run record, the base commit\'s check-records.mjs still reads its own store', async () => {
    const lab = new Lab()
    RECORDS.append({ v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'light-check', story: null, epic: EPIC,
      commit: lab.head, clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'light',
      argv: '0'.repeat(64) }, lab.system)
    expect(lab.rerun().status).toBe(0)
    const old = temp('kit-rerun-records-base-')
    cpSync(CORE, old, { recursive: true })
    const text = spawnSync('git', ['show', `${BASE_COMMIT}:kit/core/.saen/check-records.mjs`], { cwd: REPO,
      encoding: 'utf8' })
    expect(text.status).toBe(0)
    writeFileSync(join(old, 'check-records.mjs'), text.stdout)
    const base = await import(join(old, 'check-records.mjs'))
    const got = base.read({}, { ...base.SYSTEM, stateDir: () => lab.state, cwd: () => lab.repo })
    expect(got.map((r) => r.kind)).toEqual(['light-check'])
    // 110.12: the re-run's skip line goes to a store of its own too
    expect(readdirSync(join(lab.state, 'check-records')).sort()).toEqual([
      `${SYSTEM.repo(lab.repo).repo}.jsonl`, `${SYSTEM.repo(lab.repo).repo}.reruns.jsonl`,
      `${SYSTEM.repo(lab.repo).repo}.skips.jsonl`])
    expect(RECORDS.read({}, lab.system)).toHaveLength(1)
  })
})

describe('DW-12: the files stay in their size limits', () => {
  const size = (name) => {
    const text = readFileSync(join(CORE, name), 'utf8')
    return [text.split('\n').length - 1, Buffer.byteLength(text)]
  }
  it('rerun.mjs within its record (389 lines, 19,234 bytes) and margin; check-gate.mjs and the new modules within ' +
    '500 lines and 40,960 bytes', () => {
    const [lines, bytes] = size('rerun.mjs')
    expect(lines).toBeLessThanOrEqual(389 + 20)
    expect(bytes).toBeLessThanOrEqual(19_234 + 1_024)
    for (const name of ['check-gate.mjs', 'check-chain.mjs', 'rerun-records.mjs', 'check-records.mjs']) {
      const [l, b] = size(name)
      expect(l, name).toBeLessThanOrEqual(500)
      expect(b, name).toBeLessThanOrEqual(40_960)
    }
  })
})
