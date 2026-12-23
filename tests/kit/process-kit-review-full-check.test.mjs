/**
 * process-kit-review-full-check.test.mjs — story 118.2: full-check.mjs and the review rule (review-gate.mjs through
 * full-check-results.mjs): the refusal, --no-review, the lease label, the local-gate pass record of a run that passed,
 * and the check-record stores a 1.9.6 reader still reads after a 1.9.7 full run.
 *
 * The runs are real: the runner, the broker and the command, through a small driver that sets the computer the
 * broker sees (32 idle CPUs, 64 GB), so that this computer's load cannot hold them. Each test has a git repo and a state
 * folder of its own. The 1.9.6 reader is kept as a fixture (tests/fixtures/kit/kit-1.9.6): CI clones one commit.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'full-check.mjs')
const REC = await import(join(CORE, 'review-record.mjs'))
const broker = await import(join(CORE, 'broker.mjs'))
const EPIC = '7-demo'
const BRANCH = `feature/epic-${EPIC}`
const GIB = 1024 ** 3
const COMPUTER = { cpus: 32, load: 0 }
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
// 1.9.6's full-run record: exactly these keys (check-records.mjs KEYS at v1.9.6)
const KEYS_196 = ['v', 'time', 'kind', 'story', 'epic', 'commit', 'clean', 'files', 'exit', 'signal', 'ranS', 'lease', 'what', 'argv']
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(check, what, ms = 30_000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(50)
  }
}

/** Runs full-check.mjs's main, and its runner, with the computer in KIT_COMPUTER (as the full-check-results tests). */
const DRIVER = `
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const { main, SYSTEM } = await import(${JSON.stringify(SCRIPT)})
const { cpus, load } = JSON.parse(process.env.KIT_COMPUTER)
const system = { ...SYSTEM, cpus: () => cpus, loadavg: () => [load, load, load], busyCores: () => null,
  memory: () => ({ total: 64 * 1024 ** 3, available: 64 * 1024 ** 3 }),
  startRunner: (args, cwd) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '_runner', ...args],
      { cwd, detached: true, stdio: 'ignore' })
    child.unref()
    return child.pid
  } }
const code = await main(process.argv.slice(2), system)
if (process.argv[2] === '_runner') process.exit(code)
process.exitCode = code
`

class Lab {
  constructor({ optIn = { agentLimits: true }, more = {} } = {}) {
    this.dir = temp('kit-review-full-')
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.flag = join(this.dir, 'go')
    this.seen = join(this.dir, 'seen')
    mkdirSync(this.top)
    mkdirSync(join(this.dir, 'home'))
    mkdirSync(this.state, { mode: 0o700 })
    chmodSync(this.state, 0o700)
    writeFileSync(join(this.dir, 'driver.mjs'), DRIVER)
    // the check: says it runs, then waits (at most 30 s) for the test to let it end
    writeFileSync(join(this.dir, 'check.sh'), `echo running > '${this.seen}'\nfor i in $(seq 300); do [ -e '${this.flag}' ] && exit 0; sleep 0.1; done\nexit 0\n`)
    this.ids = 0
    this.git('init', '-q', '-b', 'main')
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.write('.saen/process.json', JSON.stringify({ optIn, ...more, fullCheck: { memoryMaxGb: 1 },
      commands: { verifyPr: `/bin/bash '${this.dir}/check.sh'` } }))
    this.commit('app.js', 'one\n')
    this.git('checkout', '-q', '-b', BRANCH)
    this.head = this.commit('app.js', 'two\n')
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.top, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.top, path)), { recursive: true })
    writeFileSync(join(this.top, path), text)
  }
  commit(path, text) {
    this.write(path, text)
    this.git('add', '-A')
    this.git('commit', '-q', '-m', path)
    return this.git('rev-parse', 'HEAD')
  }
  get system() {
    return { ...REC.SYSTEM, stateDir: () => this.state, cwd: () => this.top, out: () => {}, err: () => {},
      newId: () => `r${String((this.ids += 1)).padStart(12, '0')}` }
  }
  async review() {
    await REC.main(['start', '--epic', EPIC, '--commit', this.head, '--kind', 'final'], this.system)
    const id = `r${String(this.ids).padStart(12, '0')}`
    expect(await REC.main(['done', '--id', id, '--findings', 'none'], this.system)).toBe(0)
    return id
  }
  run(...args) {
    const r = spawnSync(process.execPath, [join(this.dir, 'driver.mjs'), ...args], { cwd: this.top, encoding: 'utf8', timeout: 90_000,
      env: { PATH: process.env.PATH, HOME: join(this.dir, 'home'), TMPDIR: tmpdir(), SAEN_STATE_DIR: this.state, KIT_COMPUTER: JSON.stringify(COMPUTER) } })
    expect(r.error).toBeUndefined()
    expect(r.stderr).not.toMatch(/\n {4}at |ERR_|unsettled top-level await/)
    return r
  }
  /** broker.mjs status, as this lab's broker sees the computer. */
  async status() {
    let text = ''
    const view = { ...broker.SYSTEM, cwd: () => this.top, stateDir: () => this.state, env: () => ({}), cpus: () => 32, loadavg: () => [0, 0, 0],
      busyCores: () => null, memory: () => ({ total: 64 * GIB, available: 64 * GIB }), memoryUse: () => 0, out: (line) => (text += line), err: () => {} }
    await broker.main(['status'], view)
    return text
  }
  /** start; while the check runs, broker.mjs status; then wait: { id, started, status, waited }. */
  async full(...args) {
    const started = this.run('start', ...args)
    expect(started.status, started.stderr).toBe(0)
    const id = /^started: (\S+)$/m.exec(started.stdout)?.[1]
    expect(id).toBeDefined()
    await until(() => existsSync(this.seen), 'the check to start')
    const status = await this.status()
    writeFileSync(this.flag, '')
    const waited = this.run('wait')
    return { id, started, status, waited }
  }
}

describe('DW-3, DW-4: full-check start meets the review rule on an epic\'s integration branch', () => {
  it('no review: refused (exit 3) before anything runs, with the commands that record one and the --no-review way', () => {
    const lab = new Lab()
    const r = lab.run('start')
    expect(r.status).toBe(3)
    expect(r.stderr).toMatch(/^full-check: refused: the final review comes before the full check on 7-demo's integration branch: no done final review of 7-demo; record the review: node \.saen\/review-record\.mjs start --epic 7-demo --commit [0-9a-f]{40} --kind final, then done --id <id> --findings <ids\|none>; or start it anyway: node \.saen\/full-check\.mjs start --no-review "<reason>"$/m)
    expect(existsSync(join(lab.state, 'checks'))).toBe(false)
    expect(lab.run('plan').status).toBe(3)
  })

  it('an unrecorded code change after the review: refused', async () => {
    const lab = new Lab()
    await lab.review()
    lab.commit('app.js', 'three\n')
    expect(lab.run('start').stderr).toMatch(/refused: .*code changed: app\.js, after review r000000000001/)
  })

  it('covered: it runs; the lease label carries the review id; a pass saves the local-gate pass record', async () => {
    const lab = new Lab()
    const review = await lab.review()
    const { id, started, status, waited } = await lab.full()
    expect(started.stdout).toContain(`review rule: final review ${review} on ${lab.head.slice(0, 12)} covers ${lab.head.slice(0, 12)}\n`)
    expect(status).toContain(`final  '${id} review ${review}'`)
    expect(waited.status, waited.stdout).toBe(0)
    expect(waited.stdout).toContain(`\nreview: ${review}\nlocal-gate pass record: saved\n`)
    const gate = spawnSync(process.execPath, [join(CORE, 'local-gate.mjs'), 'status'], { cwd: lab.top, encoding: 'utf8' })
    expect(gate.stdout).toBe(`passed: ${lab.head}\n`)
  }, 90_000)

  it('--no-review "<reason>": it runs, recorded in the review store against the run; the label says no-review', async () => {
    const lab = new Lab()
    expect(lab.run('start', '--no-review', 'too short').status).toBe(2)
    const { id, status, waited } = await lab.full('--no-review', 'the lead starts it before the review, test only')
    expect(status).toContain(`final  '${id} no-review'`)
    expect(waited.stdout).toContain('\nreview: no-review\n')
    expect(REC.readLines(lab.system).map(({ time, ...line }) => line)).toEqual([{ v: 1, op: 'no-review', epic: EPIC,
      commit: lab.head, run: id, reason: 'the lead starts it before the review, test only' }])
    let text = ''
    await REC.main(['status'], { ...lab.system, out: (line) => (text += line) })
    expect(text).toContain(`no-review: full run ${id} on ${lab.head.slice(0, 12)} (${EPIC})`)
  }, 90_000)

  it('off an epic\'s integration branch: no rule, said; the label is the run id alone', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', 'main')
    lab.head = lab.git('rev-parse', 'HEAD')
    const { id, started, status, waited } = await lab.full()
    expect(started.stdout).toContain("review rule: off (main is not an epic's integration branch)\n")
    expect(status).toContain(`final  '${id}'`)
    expect(waited.stdout).not.toMatch(/^review: /m)
    expect(waited.stdout).toContain('\nlocal-gate pass record: saved\n')
  }, 90_000)
})

describe('final review #4: a full run never got SAEN_JUDGE_BASE, so it saves no pass record under judgeFromMain', () => {
  it('optIn.judgeFromMain on at the merge base: the run passes, the record is not saved, and it says why', async () => {
    const lab = new Lab({ optIn: { agentLimits: true, judgeFromMain: true }, more: { judgeFiles: ['.saen/**'] } })
    lab.git('update-ref', 'refs/remotes/origin/main', 'main')
    await lab.review()
    const { waited } = await lab.full()
    expect(waited.status, waited.stdout).toBe(0)
    expect(waited.stdout).toContain(`\nlocal-gate pass record: not saved: optIn.judgeFromMain is on: verify runs commands.verifyPr with SAEN_JUDGE_BASE=${lab.git('rev-parse', 'main')}, and this run had none\n`)
    expect(existsSync(join(lab.top, '.git', 'saen-local-gate', 'passed', lab.head))).toBe(false)
  }, 90_000)
})

describe('DW-9: a full run whose tree changed saves no pass record, and says so', () => {
  it('a file added while the check runs: changed, not saved', async () => {
    const lab = new Lab()
    await lab.review()
    const started = lab.run('start')
    expect(started.status, started.stderr).toBe(0)
    await until(() => existsSync(lab.seen), 'the check to start')
    writeFileSync(join(lab.top, 'stray.txt'), 'x\n')
    writeFileSync(lab.flag, '')
    const waited = lab.run('wait')
    expect(waited.stdout).toMatch(/^changed/m)
    expect(waited.stdout).toContain('\nlocal-gate pass record: not saved: HEAD, its tree or the clean state changed during the run\n')
    expect(existsSync(join(lab.top, '.git', 'saen-local-gate', 'passed', lab.head))).toBe(false)
  }, 90_000)
})

describe('DW-2: a 1.9.6 reader still reads every store after a 1.9.7 full run', () => {
  it('the review lines are in a store of their own; the full-run record keeps 1.9.6\'s keys; the 1.9.6 reader reads it', async () => {
    const lab = new Lab()
    await lab.review()
    const { waited } = await lab.full()
    expect(waited.status).toBe(0)
    const repoId = REC.SYSTEM.repo(lab.top).repo
    const folder = join(lab.state, 'check-records')
    const stores = readdirSync(folder).filter((name) => name.endsWith('.jsonl'))
    expect(stores).toEqual(expect.arrayContaining([`${repoId}.jsonl`, `${repoId}.reviews.jsonl`]))
    expect(stores.filter((name) => ![`${repoId}.jsonl`, `${repoId}.reviews.jsonl`, `${repoId}.skips.jsonl`].includes(name))).toEqual([])
    const stored = readFileSync(join(folder, `${repoId}.jsonl`), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    expect(stored.map(({ prev, ...record }) => Object.keys(record))).toEqual([KEYS_196])
    const old = temp('kit-review-196-')
    cpSync(CORE, old, { recursive: true })
    for (const name of ['check-records.mjs', 'check-records-next.mjs']) {
      writeFileSync(join(old, name), readFileSync(join(REPO, 'tests', 'fixtures', 'kit', 'kit-1.9.6', name)))
    }
    const base = await import(join(old, 'check-records.mjs'))
    const system = { ...base.SYSTEM, stateDir: () => lab.state, cwd: () => lab.top }
    const records = base.read({}, system)
    expect(records.map((record) => [record.kind, record.what, record.epic, record.commit])).toEqual([['full-run', 'pass', EPIC, lab.head]])
    expect(base.readAll(system)).toHaveLength(1)
    expect(base.read({ kind: 'full-run', epic: EPIC }, system)).toHaveLength(1)
  }, 90_000)
})
