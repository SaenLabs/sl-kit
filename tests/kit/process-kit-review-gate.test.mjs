/**
 * process-kit-review-gate.test.mjs — story 118.2: the review rule, `kit/core/.saen/review-gate.mjs`, and the paths
 * that call it besides full-check.mjs: `local-gate.mjs verify` and the pre-push hook's own run, `broker.mjs run` of the
 * verifyPr text, and nightly.mjs.
 *
 * Each test has a git repo (`main`, then the epic's integration branch) and a state folder of its own. The scripts
 * run from their files, as a person runs them, with SAEN_STATE_DIR; the broker is off (SAEN_BROKER=off) except where
 * a test says so. The rule itself is called in this process.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const GATE = await import(join(CORE, 'review-gate.mjs'))
const REC = await import(join(CORE, 'review-record.mjs'))
const PLAN = await import(join(CORE, 'full-check-plan.mjs'))
const broker = await import(join(CORE, 'broker.mjs'))
const EPIC = '7-demo'
const BRANCH = `feature/epic-${EPIC}`
const GIB = 1024 ** 3
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = (prefix) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(dir)
  return dir
}
const q = (text) => `'${text.replaceAll("'", "'\\''")}'`

class Lab {
  /** main with the settings and the epic folder, then the integration branch with one code commit. */
  constructor({ settings = {}, mainSettings = settings } = {}) {
    this.dir = temp('kit-review-gate-')
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.ran = join(this.dir, 'ran.log')
    mkdirSync(this.top)
    mkdirSync(this.state, { mode: 0o700 })
    chmodSync(this.state, 0o700)
    this.verifyPr = `printf 'verifyPr\\n' >> ${q(this.ran)}`
    this.ids = 0
    this.git('init', '-q', '-b', 'main')
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.write('tests/old.test.mjs', 'old\n')
    this.settings(mainSettings)
    this.commit('app.js', 'one\n')
    this.git('checkout', '-q', '-b', BRANCH)
    if (settings !== mainSettings) this.settings(settings)
    this.head = this.commit('app.js', 'two\n')
  }
  settings(more) {
    const value = { schemaVersion: 1, optIn: { agentLimits: true, localGate: true }, ...more,
      commands: { verifyCommit: 'true', verifyPr: this.verifyPr } }
    this.write('.saen/process.json', `${JSON.stringify(value, null, 2)}\n`)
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
    if (path !== undefined) this.write(path, text)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', path ?? 'change')
    return (this.head = this.git('rev-parse', 'HEAD'))
  }
  get system() {
    return { ...REC.SYSTEM, stateDir: () => this.state, cwd: () => this.top, out: () => {}, err: () => {},
      newId: () => `r${String((this.ids += 1)).padStart(12, '0')}` }
  }
  /** A review of `commit`: its id. done: record its end too. */
  async review(commit = this.head, { done = true, kind = 'final', findings = 'none' } = {}) {
    await REC.main(['start', '--epic', EPIC, '--commit', commit, '--kind', kind], this.system)
    const id = `r${String(this.ids).padStart(12, '0')}`
    if (done) await REC.main(['done', '--id', id, '--findings', findings], this.system)
    return id
  }
  async fixed(id, commit = this.head) {
    expect(await REC.main(['fixed', '--id', id, '--commit', commit], this.system)).toBe(0)
  }
  rule(more = {}) {
    return GATE.reviewRule({ top: this.top, commit: this.head, ...more }, { stateDir: () => this.state })
  }
  env(more = {}) {
    return { PATH: process.env.PATH, HOME: this.dir, SAEN_STATE_DIR: this.state, SAEN_BROKER: 'off', ...more }
  }
  /** A kit script from its file: { status, stdout, stderr }. */
  script(name, args, { env = {}, cwd = this.top, input = '' } = {}) {
    const r = spawnSync(process.execPath, [join(CORE, name), ...args], { cwd, env: this.env(env), input, encoding: 'utf8', timeout: 60_000 })
    expect(r.error).toBeUndefined()
    expect(r.stderr).not.toMatch(/\n {4}at |ERR_|unsettled top-level await/)
    return r
  }
  runs() {
    return existsSync(this.ran) ? readFileSync(this.ran, 'utf8').split('\n').filter(Boolean) : []
  }
  passRecord(commit = this.head) {
    return existsSync(join(this.top, '.git', 'saen-local-gate', 'passed', commit))
  }
}

// ── the rule ─────────────────────────────────────────────────────────────────
describe('DW-3: the rule decides', () => {
  it('off an epic\'s integration branch no rule applies, and it says so', () => {
    const lab = new Lab()
    lab.git('checkout', '-q', 'main')
    expect(lab.rule({ commit: lab.git('rev-parse', 'HEAD') })).toEqual({ off: 'main', line: "review rule: off (main is not an epic's integration branch)" })
    lab.git('checkout', '-q', '--detach', 'main~0')
    lab.commit('loose.js', 'no branch ends here\n')
    expect(lab.rule().line).toBe('review rule: off (HEAD is on no branch)')
  })

  it('no review, an open one, or a done security review only: refused, with the commands that record one', async () => {
    const lab = new Lab()
    const none = lab.rule()
    expect(none.refused).toBe(`the final review comes before the full check on ${EPIC}'s integration branch: no done final review of ${EPIC}; ` +
      `record the review: node .saen/review-record.mjs start --epic ${EPIC} --commit ${lab.head} --kind final, then done --id <id> --findings <ids|none>`)
    expect(lab.rule({ via: 'full-check' }).refused).toMatch(/; or start it anyway: node \.saen\/full-check\.mjs start --no-review "<reason>"$/)
    await lab.review(lab.head, { done: false })
    expect(lab.rule().refused).toMatch(/no done final review/)
    await lab.review(lab.head, { kind: 'security' })
    expect(lab.rule().refused).toMatch(/no done final review/)
    const id = await lab.review()
    expect(lab.rule()).toEqual({ epic: EPIC, review: id, line: `review rule: final review ${id} on ${lab.head.slice(0, 12)} covers ${lab.head.slice(0, 12)}` })
  })

  it('after the review: test files added or changed and documents pass; an unrecorded code change is refused', async () => {
    const lab = new Lab()
    const id = await lab.review(lab.head, { findings: 'M1' })
    lab.write('tests/new.test.mjs', 'new\n')
    lab.write('tests/old.test.mjs', 'changed\n')
    lab.write('docs/notes.txt', 'docs\n')
    lab.commit('CHANGELOG.md', 'log\n')
    expect(lab.rule().review).toBe(id)
    lab.commit('app.js', 'three\n')
    const refused = lab.rule()
    expect(refused.refused).toMatch(new RegExp(`: code changed: app\\.js, after review ${id} on ${lab.git('rev-parse', 'HEAD~2').slice(0, 12)}, outside its fix ranges; `))
    expect(refused.refused).toContain(`for a fix of its findings: node .saen/review-record.mjs fixed --id ${id} --commit ${lab.head}`)
  })

  it('final review #5: a review with no findings gets no fix command in the refusal; one with findings does', async () => {
    const lab = new Lab()
    await lab.review()
    lab.commit('app.js', 'any later code\n')
    const refused = lab.rule()
    expect(refused.refused).toMatch(/code changed: app\.js/)
    expect(refused.refused).not.toMatch(/review-record\.mjs fixed/)
    // a security review of the same commit with findings: its fixes bind to the final review too
    const other = new Lab()
    const final = await other.review()
    await other.review(other.head, { kind: 'security', findings: 'H1' })
    other.commit('app.js', 'the security fix\n')
    expect(other.rule().refused).toContain(`for a fix of its findings: node .saen/review-record.mjs fixed --id ${final} --commit ${other.head}`)
    await other.fixed(final)
    expect(other.rule().review).toBe(final)
  })

  it('a deleted test file and a renamed one are refused; never counted as test changes', async () => {
    const lab = new Lab()
    await lab.review()
    lab.git('rm', '-q', 'tests/old.test.mjs')
    lab.commit()
    expect(lab.rule().refused).toMatch(/: test file deleted: tests\/old\.test\.mjs, after review/)
    const other = new Lab()
    await other.review()
    other.git('mv', 'tests/old.test.mjs', 'tests/moved.test.mjs')
    other.commit()
    expect(other.rule().refused).toMatch(/: test file renamed: tests\/old\.test\.mjs -> tests\/moved\.test\.mjs, after review/)
  })

  it('a recorded fix range counts as reviewed; a code change after it does not', async () => {
    const lab = new Lab()
    const id = await lab.review(lab.head, { findings: 'H1' })
    lab.commit('app.js', 'the fix\n')
    expect(lab.rule().refused).toBeDefined()
    await lab.fixed(id)
    expect(lab.rule().review).toBe(id)
    lab.commit('tests/after.test.mjs', 'test\n')
    expect(lab.rule().review).toBe(id)
    lab.commit('app.js', 'more code\n')
    expect(lab.rule().refused).toMatch(/code changed: app\.js/)
  })

  it('a review of a commit HEAD does not hold does not count', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '-b', 'side')
    const side = lab.commit('side.js', 'x\n')
    lab.git('checkout', '-q', BRANCH)
    lab.head = lab.git('rev-parse', 'HEAD')
    const id = await lab.review(side)
    expect(lab.rule().refused).toMatch(new RegExp(`review ${id} is of ${side.slice(0, 12)}, which ${lab.head.slice(0, 12)} does not hold`))
  })

  it('the test-file rule is the default branch\'s checks.testFiles, not the epic branch\'s', async () => {
    const wide = new Lab({ settings: { checks: { testFiles: ['e2e/**'] } } })
    await wide.review()
    wide.commit('e2e/login.flow.js', 'flow\n')
    expect(wide.rule().review).toBeDefined()
    const narrow = new Lab({ settings: { checks: { testFiles: ['e2e/**'] } }, mainSettings: {} })
    await narrow.review()
    narrow.commit('e2e/login.flow.js', 'flow\n')
    expect(narrow.rule().refused).toMatch(/code changed: e2e\/login\.flow\.js/)
  })

  it('the epic comes from the commit\'s integrationBranch pattern, as full-check-plan.mjs integrationName has it', async () => {
    for (const [text, epic] of [['{}', '7-demo'], ['{"integrationBranch":"epic/{NN}"}', '12-x'], ['not json', '118-kit-1.9.7'],
      ['{"integrationBranch":"int/{NN}-{slug}"}', 'nonumber']]) {
      expect(GATE.integrationName(text, epic)).toBe(PLAN.integrationName(text, epic))
    }
    const lab = new Lab({ settings: { integrationBranch: 'epic/{NN}' } })
    expect(lab.rule().off).toBe(BRANCH)
    lab.git('checkout', '-q', '-b', 'epic/7')
    expect(lab.rule().refused).toMatch(/no done final review of 7-demo/)
  })

  it('--no-review: recorded against the run only when the runner gives its id; a covered run needs none', async () => {
    const lab = new Lab()
    const run = 'w000000000000-20261221T000000000-00000000'
    expect(lab.rule({ noReview: 'the lead starts it anyway' })).toMatchObject({ epic: EPIC, noReview: 'the lead starts it anyway' })
    expect(REC.readLines(lab.system)).toEqual([])
    const rule = lab.rule({ noReview: 'the lead starts it anyway', run })
    expect(rule.line).toMatch(/^review rule: --no-review \(the lead starts it anyway\), recorded against the run \(no done final review of 7-demo\)$/)
    expect(GATE.labelOf(rule, run)).toBe(`${run} no-review`)
    expect(REC.readLines(lab.system).map(({ time, ...line }) => line)).toEqual([
      { v: 1, op: 'no-review', epic: EPIC, commit: lab.head, run, reason: 'the lead starts it anyway' }])
    const id = await lab.review()
    const covered = lab.rule({ noReview: 'the lead starts it anyway', run })
    expect(covered.review).toBe(id)
    expect(GATE.labelOf(covered, run)).toBe(`${run} review ${id}`)
    expect(REC.readLines(lab.system).filter((line) => line.op === 'no-review')).toHaveLength(1)
    expect(GATE.labelOf(lab.rule({ branch: 'main', commit: lab.git('rev-parse', 'main') }), run)).toBeUndefined()
  })

  it('a review store that cannot be read refuses', async () => {
    const lab = new Lab()
    await lab.review()
    const store = join(lab.state, 'check-records', `${REC.SYSTEM.repo(lab.top).repo}.reviews.jsonl`)
    writeFileSync(store, readFileSync(store, 'utf8').replace('"kind":"final"', '"kind":"security"'))
    expect(lab.rule().refused).toMatch(/^the review records cannot be read: the check records' chain is broken/)
  })
})

// ── final review #3: the tip of an integration branch never leaves the rule ─
describe('final review #3: the rule judges every branch whose tip is the commit, not only HEAD\'s name', () => {
  /** A pass record for `commit` as verify writes it, made by hand: no run, no review. */
  const handRecord = (lab, commit = lab.head) => {
    const folder = join(lab.top, '.git', 'saen-local-gate', 'passed')
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    chmodSync(join(lab.top, '.git', 'saen-local-gate'), 0o700)
    chmodSync(folder, 0o700)
    const verifyPrSha256 = createHash('sha256').update(lab.verifyPr).digest('hex')
    writeFileSync(join(folder, commit), `${JSON.stringify({ commit, tree: lab.git('rev-parse', `${commit}^{tree}`), verifyPrSha256,
      minutes: 1, date: '2026-12-21T00:00:00.000Z' })}\n`, { mode: 0o600 })
  }

  it('a detached HEAD, another branch name, or only a remote-tracking branch at the tip: refused, as on the branch', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '--detach', BRANCH)
    expect(lab.rule().refused).toMatch(/^the final review comes before the full check on 7-demo's integration branch: no done final review/)
    lab.git('checkout', '-q', '-b', 'story/7.1')
    expect(lab.rule().refused).toMatch(/no done final review of 7-demo/)
    expect(lab.rule({ branch: 'main' }).refused).toMatch(/no done final review of 7-demo/)
    lab.git('update-ref', 'refs/remotes/origin/feature/epic-7-demo', lab.head)
    lab.git('branch', '-q', '-D', BRANCH)
    expect(lab.rule().refused).toMatch(/no done final review of 7-demo/)
    const id = await lab.review()
    expect(lab.rule().review).toBe(id)
  })

  it('local-gate.mjs verify and broker.mjs run on a detached HEAD at the tip: refused, nothing ran', () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '--detach', BRANCH)
    const verify = lab.script('local-gate.mjs', ['verify'])
    expect(verify.status).toBe(1)
    expect(verify.stderr).toMatch(/^local-gate: refused: the final review comes before the full check on 7-demo's integration branch/m)
    const broker = lab.script('broker.mjs', ['run', '--', 'bash', '-c', lab.verifyPr])
    expect(broker.status).toBe(2)
    expect(broker.stderr).toMatch(/the final review comes before the full check on 7-demo's integration branch/)
    expect(lab.runs()).toEqual([])
    expect(lab.passRecord()).toBe(false)
  })

  it('the pre-push hook judges each pushed ref with a pass record too, whatever HEAD\'s branch', async () => {
    const lab = new Lab()
    const tip = lab.head
    handRecord(lab, tip)
    lab.git('checkout', '-q', 'main')
    const push = (remote) => lab.script('local-gate.mjs', ['hook', 'pre-push', 'origin', 'https://example.invalid/r.git'],
      { input: `refs/heads/x ${tip} refs/heads/${remote} ${'0'.repeat(40)}\n` })
    for (const remote of [BRANCH, 'other']) {
      const refused = push(remote)
      expect(refused.status, remote).toBe(1)
      expect(refused.stderr).toContain(`local-gate: refused: refs/heads/${remote}: ${tip}: the final review comes before the full check on 7-demo's integration branch`)
    }
    expect(lab.runs()).toEqual([])
    await lab.review(tip)
    const passed = push(BRANCH)
    expect(passed.status, passed.stderr).toBe(0)
    expect(lab.runs()).toEqual([])
  })
})

// ── local-gate.mjs verify and the pre-push hook ─────────────────────────────
describe('DW-4: local-gate.mjs verify meets the rule', () => {
  it('on the integration branch with no review: refused, nothing ran; with one: it runs and says which review', async () => {
    const lab = new Lab()
    const refused = lab.script('local-gate.mjs', ['verify'])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toMatch(/^local-gate: refused: the final review comes before the full check on 7-demo's integration branch/m)
    expect(lab.runs()).toEqual([])
    const id = await lab.review()
    const ran = lab.script('local-gate.mjs', ['verify'])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.stdout).toContain(`local-gate: review rule: final review ${id} on ${lab.head.slice(0, 12)} covers ${lab.head.slice(0, 12)}\n`)
    expect(lab.runs()).toEqual(['verifyPr'])
  })

  it('off the integration branch: it says the rule is off and runs as before, with its hold', () => {
    const lab = new Lab()
    lab.git('checkout', '-q', 'main')
    const ran = lab.script('local-gate.mjs', ['verify'])
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.stdout).toContain("local-gate: review rule: off (main is not an epic's integration branch)\n")
    expect(ran.stderr).toMatch(/^local-gate: machine-wide hold [0-9a-f-]{36}$/m)
  })
})

describe('DW-10: the pre-push hook\'s own run takes a final lease when the broker is on', () => {
  const push = (lab, env) => lab.script('local-gate.mjs', ['hook', 'pre-push', 'origin', 'https://example.invalid/r.git'],
    { env, input: `refs/heads/main ${lab.head} refs/heads/main ${'0'.repeat(40)}\n` })

  it('leasedVerify: broker.mjs run --class final of verify, from this kit folder, in the top folder; null when off', () => {
    const calls = []
    const spawnSync = (program, args, options) => (calls.push({ program, args, cwd: options.cwd }), { status: 7 })
    expect(GATE.leasedVerify('/repo', { env: () => ({}), spawnSync })).toBe(7)
    expect(calls).toEqual([{ program: process.execPath, cwd: '/repo', args: [join(CORE, 'broker.mjs'), 'run', '--class', 'final',
      '--what', 'local-gate pre-push', '--', process.execPath, join(CORE, 'local-gate.mjs'), 'verify'] }])
    expect(GATE.leasedVerify('/repo', { env: () => ({ SAEN_BROKER: 'off' }), spawnSync })).toBe(null)
    expect(calls).toHaveLength(1)
  })

  it('off: the hold as before; on, inside a live lease: verify runs through broker.mjs run, within it, with no hold', async () => {
    const off = new Lab()
    off.git('checkout', '-q', 'main')
    off.head = off.git('rev-parse', 'HEAD')
    const held = push(off)
    expect(held.status, held.stderr).toBe(0)
    expect(held.stderr).toMatch(/^local-gate: machine-wide hold /m)
    const lab = new Lab()
    lab.git('checkout', '-q', 'main')
    lab.head = lab.git('rev-parse', 'HEAD')
    const view = { ...broker.SYSTEM, cwd: () => lab.top, stateDir: () => lab.state, cpus: () => 32, loadavg: () => [0, 0, 0],
      busyCores: () => null, memory: () => ({ total: 64 * GIB, available: 48 * GIB }), memoryUse: () => 0, err: () => {} }
    const outer = await broker.acquire({ class: 'builder', what: 'outer', cpu: { min: 1, max: 2 }, mem: { min: 1, max: 2 } }, view)
    try {
      const ran = push(lab, { SAEN_BROKER: '', SAEN_LEASE: outer.id })
      expect(ran.status, ran.stderr).toBe(0)
      expect(ran.stderr).toContain(`broker: inside lease ${outer.id}, running within its grant`)
      expect(ran.stderr).not.toMatch(/machine-wide hold/)
      expect(existsSync(join(lab.state, 'holds.jsonl'))).toBe(false)
      expect(lab.runs()).toEqual(['verifyPr'])
      expect(lab.passRecord()).toBe(true)
    } finally {
      await broker.release(outer.id, view)
    }
  }, 60_000)
})

// ── broker.mjs run of the verifyPr text ──────────────────────────────────────
describe('DW-4, DW-9: broker.mjs run of HEAD\'s commands.verifyPr (bash -c <text>)', () => {
  const run = (lab, command = lab.verifyPr, cwd = lab.top) => lab.script('broker.mjs', ['run', '--', 'bash', '-c', command], { cwd })

  it('on the integration branch with no review: refused (exit 2) before the command runs', () => {
    const lab = new Lab()
    const ran = run(lab)
    expect(ran.status).toBe(2)
    expect(ran.stderr).toMatch(/^broker: .*the final review comes before the full check on 7-demo's integration branch/m)
    expect(lab.runs()).toEqual([])
    expect(lab.passRecord()).toBe(false)
  })

  it('covered by a review: it runs, says the rule, and saves the pass record through verify\'s checks', async () => {
    const lab = new Lab()
    const id = await lab.review()
    const ran = run(lab)
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.stderr).toContain(`broker: review rule: final review ${id} on ${lab.head.slice(0, 12)}`)
    expect(ran.stderr).toContain(`broker: pass record: saved for ${lab.head}\n`)
    expect(lab.passRecord()).toBe(true)
    expect(lab.script('local-gate.mjs', ['status']).stdout).toBe(`passed: ${lab.head}\n`)
  })

  it('a dirty tree, or another folder than the top: it runs, and no pass record is saved, said', async () => {
    const lab = new Lab()
    await lab.review()
    lab.write('untracked.txt', 'x\n')
    const dirty = run(lab)
    expect(dirty.status).toBe(0)
    expect(dirty.stderr).toMatch(/^broker: pass record: not saved \(the work tree is not clean: commit or remove every change first; nothing was run\)$/m)
    rmSync(join(lab.top, 'untracked.txt'))
    const below = run(lab, lab.verifyPr, join(lab.top, 'docs'))
    expect(below.status).toBe(0)
    expect(below.stderr).toMatch(/^broker: pass record: not saved \(the command did not run in the top folder, as verify runs it\)$/m)
    expect(lab.passRecord()).toBe(false)
    expect(lab.runs()).toEqual(['verifyPr', 'verifyPr'])
  })

  it('final review #4: optIn.judgeFromMain on, the run had no SAEN_JUDGE_BASE: no pass record, said', async () => {
    const lab = new Lab({ settings: { optIn: { agentLimits: true, localGate: true, judgeFromMain: true }, judgeFiles: ['.saen/**'] } })
    lab.git('update-ref', 'refs/remotes/origin/main', 'main')
    await lab.review()
    const ran = run(lab)
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.stderr).toContain(`broker: pass record: not saved (optIn.judgeFromMain is on: verify runs commands.verifyPr with SAEN_JUDGE_BASE=${lab.git('rev-parse', 'main')}, and this run had none)\n`)
    expect(lab.passRecord()).toBe(false)
    expect(lab.runs()).toEqual(['verifyPr'])
  })

  it('another bash -c text is not the verifyPr run: no rule, no record; off the branch the rule says off', () => {
    const lab = new Lab()
    const other = run(lab, `${lab.verifyPr} `)
    expect(other.status).toBe(0)
    expect(other.stderr).not.toMatch(/review rule|pass record/)
    lab.git('checkout', '-q', 'main')
    lab.head = lab.git('rev-parse', 'HEAD')
    const main = run(lab)
    expect(main.stderr).toContain("broker: review rule: off (main is not an epic's integration branch)\n")
    expect(main.stderr).toContain(`broker: pass record: saved for ${lab.head}\n`)
  })
})

// ── nightly.mjs ──────────────────────────────────────────────────────────────
describe('DW-4: nightly.mjs on an epic\'s integration branch meets the rule', () => {
  const WRAPPER = `import { pathToFileURL } from 'node:url'
const { main, SYSTEM } = await import(pathToFileURL(${JSON.stringify(join(CORE, 'nightly.mjs'))}).href)
const system = { ...SYSTEM, turnGap: 0, tickMs: 100, date: () => new Date('2026-12-04T23:30:00'), loadavg: () => [0, 0, 0],
  busyCores: () => null, cpus: () => 16 }
process.exit(await main(process.argv.slice(2), system))
`
  const nightly = (lab) => {
    const wrapper = join(lab.dir, 'nightly-wrapper.mjs')
    writeFileSync(wrapper, WRAPPER)
    const r = spawnSync(process.execPath, [wrapper, 'run'], { cwd: lab.top, encoding: 'utf8', timeout: 60_000,
      env: { ...lab.env(), TZ: 'UTC', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } })
    const folder = join(lab.dir, 'wt', 'saen-nightly', 'reports')
    const reports = existsSync(folder) ? readdirSync(folder).sort() : []
    return { ...r, report: reports.length === 0 ? '' : readFileSync(join(folder, reports.at(-1)), 'utf8') }
  }
  const nightlyLab = () => {
    const settings = { optIn: { agentLimits: true, nightly: true }, nightly: { window: '22:00-05:00', branch: BRANCH }, worktreeRoot: '../wt' }
    const lab = new Lab({ settings })
    const origin = join(lab.dir, 'origin.git')
    spawnSync('git', ['init', '-q', '--bare', '-b', 'main', origin])
    lab.git('remote', 'add', 'origin', origin)
    lab.git('push', '-q', 'origin', 'main', BRANCH)
    lab.git('fetch', '-q', 'origin')
    return lab
  }

  it('no review: refused, nothing ran; a review of the branch\'s commit: it runs and says the rule', async () => {
    const lab = nightlyLab()
    const refused = nightly(lab)
    expect(refused.status).toBe(1)
    expect(refused.report).toMatch(/- result: refused\n- why: the final review comes before the full check on 7-demo's integration branch: no done final review of 7-demo; .*; nothing ran/)
    expect(lab.runs()).toEqual([])
    const id = await lab.review()
    const ran = nightly(lab)
    expect(ran.status, ran.stdout + ran.stderr).toBe(0)
    expect(ran.stdout).toContain(`nightly: review rule: final review ${id} on ${lab.head.slice(0, 12)}`)
    expect(lab.runs()).toEqual(['verifyPr'])
  }, 60_000)
})
