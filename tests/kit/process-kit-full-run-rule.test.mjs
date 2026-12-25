/**
 * process-kit-full-run-rule.test.mjs — story 119.4 (kit 1.9.8): the full run only at release or on a default ref's tip,
 * else with an owner ruling used once; the release review and the release-run record; the callers (full-check.mjs,
 * broker.mjs run, local-gate.mjs verify, the pre-push hook and post-status, review-gate.mjs).
 *
 * Each test has a git repo, a state folder and a home of its own (the home's ~/.claude/projects holds the session logs
 * a ruling is read from); a repo "takes 1.9.8" by a kit lock of 1.9.8 on main, and an epic is under the 1.9.8 rules
 * when its Ready record is dated today (rules-198.mjs). The full-check runs are real (the runner, the broker and the
 * command) through a small driver that sets the computer the broker sees and the home, as the 118.2 tests do.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { childEnv } from '../setup/no-real-home.mjs'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'full-check.mjs')
const RULE = await import(join(CORE, 'full-run-rule.mjs'))
const REC = await import(join(CORE, 'review-record.mjs'))
const GATE = await import(join(CORE, 'review-gate.mjs'))
const RC = await import(join(CORE, 'release-checks.mjs'))
const EVIDENCE = await import(join(CORE, 'release-checks-evidence.mjs'))
const NEXT = await import(join(CORE, 'check-records-next.mjs'))
const broker = await import(join(CORE, 'broker.mjs'))
const EPIC = '7-demo'
const BRANCH = `feature/epic-${EPIC}`
const GIB = 1024 ** 3
const HOUR = 3_600_000
const COMPUTER = { cpus: 32, load: 0 }
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
const TODAY = new Date().toISOString().slice(0, 10)
const READY_WORDS = 'yes, ready to implement epic 7'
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

/** full-check.mjs's main and its runner, with the computer in KIT_COMPUTER and the home in KIT_HOME. */
const DRIVER = `
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const { main, SYSTEM } = await import(${JSON.stringify(SCRIPT)})
const { cpus, load } = JSON.parse(process.env.KIT_COMPUTER)
const system = { ...SYSTEM, cpus: () => cpus, loadavg: () => [load, load, load], busyCores: () => null,
  memory: () => ({ total: 64 * 1024 ** 3, available: 64 * 1024 ** 3 }), home: () => process.env.KIT_HOME,
  startRunner: (args, cwd) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '_runner', ...args], { cwd, detached: true, stdio: 'ignore', env: process.env })
    child.unref()
    return child.pid
  } }
const code = await main(process.argv.slice(2), system)
if (process.argv[2] === '_runner') process.exit(code)
process.exitCode = code
`

/** A repo on main (taken 1.9.8 unless adopt is false) with epic 7-demo, Ready today; the check waits for `go`. */
class Lab {
  constructor({ adopt = true, settings = {} } = {}) {
    this.dir = temp('kit-full-run-rule-')
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.home = join(this.dir, 'home')
    this.flag = join(this.dir, 'go')
    this.seen = join(this.dir, 'seen')
    this.ids = 0
    mkdirSync(this.top)
    mkdirSync(this.home)
    mkdirSync(this.state, { mode: 0o700 })
    chmodSync(this.state, 0o700)
    writeFileSync(join(this.dir, 'driver.mjs'), DRIVER)
    writeFileSync(join(this.dir, 'check.sh'), `echo running > '${this.seen}'\nfor i in $(seq 300); do [ -e '${this.flag}' ] && exit 0; sleep 0.1; done\nexit 0\n`)
    this.verifyPr = `/bin/bash '${this.dir}/check.sh'`
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify({ schemaVersion: 1, optIn: { agentLimits: true, localGate: true }, fullCheck: { memoryMaxGb: 1 },
      commands: { verifyPr: this.verifyPr }, ...settings }))
    this.write('.saen/process-kit.lock.json', JSON.stringify({ kitVersion: adopt ? '1.9.8' : '1.9.7' }))
    this.write(`docs/epics/${EPIC}/README.md`, `# epic\n\n## Approvals\n\n- **Ready to implement**: ${TODAY}, the owner: "${READY_WORDS}"\n`)
    this.main = this.commit('app.js', 'one\n')
    this.sessions = join(this.home, '.claude', 'projects', this.top.replace(/[^A-Za-z0-9]/g, '-'))
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.top, encoding: 'utf8', env: childEnv({ GIT_CONFIG_NOSYSTEM: '1' }) })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.top, path)), { recursive: true })
    writeFileSync(join(this.top, path), text)
  }
  commit(path, text, message = path ?? 'empty') {
    if (path !== null) this.write(path, text)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  /** The epic's integration branch with a code commit on it. */
  epicBranch() {
    this.git('checkout', '-q', '-b', BRANCH)
    this.head = this.commit('app.js', 'two\n')
    return this.head
  }
  get system() {
    return { ...REC.SYSTEM, stateDir: () => this.state, cwd: () => this.top, out: () => {}, err: () => {}, home: () => this.home,
      newId: () => `r${String((this.ids += 1)).padStart(12, '0')}` }
  }
  /** A session log of this repo (or of the folder `folder`) holding `lines`; its session id. */
  log(lines, { session = '0b5e1d2c-1111-4222-8333-444455556666', folder = this.sessions } = {}) {
    mkdirSync(folder, { recursive: true })
    const path = join(folder, `${session}.jsonl`)
    writeFileSync(path, `${(existsSync(path) ? readFileSync(path, 'utf8') : '')}${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
    return session
  }
  /** An owner's typed message `ago` ms before now. */
  static said(text, ago) {
    return { type: 'user', origin: { kind: 'human' }, timestamp: new Date(Date.now() - ago).toISOString(), message: { content: text } }
  }
  /** The Ready message 2 h ago and the messages given after it. */
  owner(...more) {
    return this.log([Lab.said(READY_WORDS, 2 * HOUR), ...more])
  }
  async review(kind = 'final', commit = this.head, version) {
    const args = kind === 'release' ? ['--kind', 'release', '--version', version, '--commit', commit] : ['--epic', EPIC, '--commit', commit, '--kind', kind]
    expect(await REC.main(['start', ...args], this.system)).toBe(0)
    const id = `r${String(this.ids).padStart(12, '0')}`
    expect(await REC.main(['done', '--id', id, '--findings', 'none'], this.system)).toBe(0)
    return id
  }
  /** release-checks.mjs start on HEAD, then the start row committed on main: { start, head }. */
  async release(version = '1.0.0') {
    const start = this.git('rev-parse', 'HEAD')
    const code = await RC.main(['start', '--version', version], { ...RC.SYSTEM, stateDir: () => this.state, cwd: () => this.top, wall: () => Date.now(),
      out: () => {}, err: () => {} })
    expect(code).toBe(0)
    return { start, head: this.commit(null, '', 'the release start row') }
  }
  run(args, env = {}) {
    const r = spawnSync(process.execPath, [join(this.dir, 'driver.mjs'), ...args], { cwd: this.top, encoding: 'utf8', timeout: 90_000,
      env: childEnv({ TMPDIR: tmpdir(), SAEN_STATE_DIR: this.state, KIT_COMPUTER: JSON.stringify(COMPUTER), KIT_HOME: this.home, SAEN_LEASE: undefined, ...env }) })
    expect(r.error).toBeUndefined()
    expect(r.stderr).not.toMatch(/\n {4}at |ERR_|unsettled top-level await/)
    return r
  }
  node(script, args, env = {}, input) {
    return spawnSync(process.execPath, [join(CORE, script), ...args], { cwd: this.top, encoding: 'utf8', timeout: 90_000, input,
      env: childEnv({ TMPDIR: tmpdir(), SAEN_STATE_DIR: this.state, SAEN_BROKER: 'off', ...env }) })
  }
  async status() {
    let text = ''
    const view = { ...broker.SYSTEM, cwd: () => this.top, stateDir: () => this.state, env: () => ({}), cpus: () => 32, loadavg: () => [0, 0, 0],
      busyCores: () => null, memory: () => ({ total: 64 * GIB, available: 64 * GIB }), memoryUse: () => 0, out: (line) => (text += line), err: () => {} }
    await broker.main(['status'], view)
    return text
  }
  /** start; while the check runs, broker.mjs status; then wait. */
  async full(args, env = {}) {
    const started = this.run(['start', ...args], env)
    expect(started.status, started.stderr).toBe(0)
    const id = /^started: (\S+)$/m.exec(started.stdout)?.[1]
    expect(id).toBeDefined()
    await until(() => existsSync(this.seen), 'the check to start')
    const status = await this.status()
    writeFileSync(this.flag, '')
    const waited = this.run(['wait'], env)
    rmSync(this.flag)
    rmSync(this.seen)
    return { id, started, status, waited }
  }
  plan(more = {}) {
    return RULE.planRun({ top: this.top, commit: this.git('rev-parse', 'HEAD'), system: this.system, ...more })
  }
}

describe('DW-1: planRun needs no ruling only on a default ref\'s tip or a release start commit (H6, H11)', () => {
  it('a repo that has not taken 1.9.8: every commit keeps the 1.9.7 rules (kind old, nothing said)', () => {
    const lab = new Lab({ adopt: false })
    lab.epicBranch()
    expect(lab.plan()).toEqual({ kind: 'old', epic: EPIC, line: null })
    lab.git('switch', '-q', '-c', 'scratch')
    lab.commit(null, '')
    expect(lab.plan().kind).toBe('old')
  })

  it('B-1: a scratch branch and an empty commit: refused, naming the touched check; the epic branch too', () => {
    const lab = new Lab()
    lab.git('switch', '-q', '-c', 'scratch')
    lab.commit(null, '')
    const refused = lab.plan().refused
    expect(refused).toMatch(/^full run rule: [0-9a-f]{12} is neither a default ref's tip nor a release start commit: the full run is for the release \(node \.saen\/release-checks\.mjs start --version <v>\) and the main run; an epic's commits take the touched check: node \.saen\/batch-check\.mjs --epic <epic folder>; or quote the owner message that asks for this full run: --owner-ruling "<the words>"$/)
    lab.git('checkout', '-q', 'main')
    lab.epicBranch()
    expect(lab.plan().refused).toContain(`the touched check: node .saen/batch-check.mjs --epic ${EPIC};`)
  })

  it('the tip of a default ref, on main, on any other branch name, and B-8 a detached HEAD there: the main run', () => {
    const lab = new Lab()
    expect(lab.plan()).toMatchObject({ kind: 'main', line: `full run rule: ${lab.main.slice(0, 12)} is a default ref's tip (the main run)` })
    lab.git('switch', '-q', '-c', 'any-name')
    expect(lab.plan().kind).toBe('main')
    lab.git('checkout', '-q', '--detach', 'main')
    expect(lab.plan().kind).toBe('main')
    lab.git('update-ref', 'refs/remotes/origin/main', lab.main)
    lab.git('checkout', '-q', 'main')
    lab.commit('app.js', 'local only\n') // the remote ref is the default ref now; local main is not
    expect(lab.plan().refused).toMatch(/^full run rule: /)
  })

  it('a release start commit, and documents after it: the release run; B-4 a code commit after the start row: not', async () => {
    const lab = new Lab()
    const { start, head } = await lab.release('1.0.0')
    expect(lab.plan()).toMatchObject({ kind: 'release', version: '1.0.0', commit: start, line: `full run rule: the release run of 1.0.0 on ${start.slice(0, 12)}` })
    expect(RULE.releaseStartOf(lab.top, head)).toEqual({ version: '1.0.0', commit: start })
    lab.git('switch', '-q', '-c', 'release-1.0.0')
    lab.commit('docs/releases/1.0.0.md', '# notes\n')
    expect(lab.plan()).toMatchObject({ kind: 'release', commit: start })
    lab.commit('app.js', 'after the start\n')
    expect(lab.plan().refused).toMatch(/is neither a default ref's tip nor a release start commit/)
    lab.git('checkout', '-q', 'main')
    lab.git('merge', '-q', '--ff-only', 'release-1.0.0')
    expect(lab.plan().kind).toBe('main') // the code change is on main now: the main run, no longer the release run
  })

  it('a hand-edited start row breaks the chain: no release start; a start row on a commit no default ref holds: none', async () => {
    const lab = new Lab()
    await lab.release('1.0.0')
    const path = 'docs/releases/checks/next/_release.md'
    lab.write(path, readFileSync(join(lab.top, path), 'utf8').replace('1.0.0', '1.0.1'))
    lab.commit(null, '', 'edit')
    expect(RULE.releaseStartOf(lab.top, lab.git('rev-parse', 'HEAD'))).toBeNull()
    const other = new Lab()
    other.git('switch', '-q', '-c', 'scratch')
    other.commit('app.js', 'off main\n')
    await other.release('2.0.0')
    expect(RULE.releaseStartOf(other.top, other.git('rev-parse', 'HEAD'))).toBeNull()
  })
})

describe('DW-2, DW-3: the owner ruling (H7)', () => {
  const ruled = (lab, quote) => lab.plan({ ownerRuling: quote })

  it('a typed owner message after the Ready message, within 24 h, holding "full run": ruled; its session and offset', () => {
    const lab = new Lab()
    lab.epicBranch()
    const session = lab.owner(Lab.said('please give the epic one full run now, the shard change needs it', HOUR))
    const plan = ruled(lab, 'one full run now, the shard change')
    expect(plan).toMatchObject({ kind: 'ruled', epic: EPIC, ruling: { session } })
    expect(plan.ruling.offset).toBeGreaterThan(0)
    expect(plan.ruling.hex).toMatch(/^[0-9a-f]{8}$/)
    expect(plan.line).toMatch(/^full run rule: the owner ruling of \S+ \(session 0b5e1d2c\) starts it$/)
  })

  it('B-2: the epic\'s own scope message before Ready: refused; a message older than 24 h, naming another epic, or a refusal: refused', () => {
    const lab = new Lab()
    lab.epicBranch()
    lab.log([Lab.said('can we have full run in this epic for each story', 3 * HOUR), Lab.said(READY_WORDS, 2 * HOUR),
      Lab.said('the full run for epic 9 please, the long one', HOUR), Lab.said('no full run today, wait for the fix', HOUR / 2)])
    expect(ruled(lab, 'can we have full run in this epic').refused).toMatch(/the owner ruling is refused: the owner message is not after 7-demo's Ready to implement message/)
    expect(ruled(lab, 'the full run for epic 9 please').refused).toContain('names another epic, not epic 7')
    expect(ruled(lab, 'no full run today, wait').refused).toContain('starts with a refusal')
    expect(ruled(lab, 'short one').refused).toContain('the quote must be 12 to 300 characters')
    expect(ruled(lab, 'x'.repeat(301)).refused).toContain('the quote must be 12 to 300 characters')
    const old = new Lab()
    old.epicBranch()
    old.log([Lab.said('the full run on this branch, yes please', 25 * HOUR)])
    expect(ruled(old, 'the full run on this branch').refused).toMatch(/no owner message .*holds that quote|not within the 24 h/)
  })

  it('a message with no "full run" words: refused; F-H6: a branch of no epic takes the ruling route without the epic steps', () => {
    const lab = new Lab()
    lab.epicBranch()
    const session = lab.owner(Lab.said('go ahead and run everything on it', HOUR), Lab.said('the fix branch needs its full run once, go', HOUR / 2))
    expect(ruled(lab, 'go ahead and run everything').refused).toContain('does not hold the words "full run"')
    lab.git('switch', '-q', '-c', 'fix/a-bug')
    lab.commit(null, '')
    expect(ruled(lab, 'go ahead and run everything').refused).toContain('the quote does not hold the words "full run"')
    expect(ruled(lab, 'the fix branch needs its full run once')).toMatchObject({ kind: 'ruled', epic: null, ruling: { session } })
    expect(lab.plan().refused).toContain('--owner-ruling "<the words>"') // still no run without the owner's words (H6)
  })

  it('S-L2: "full run" elsewhere in the owner message, not in the quote: refused', () => {
    const lab = new Lab()
    lab.epicBranch()
    lab.owner(Lab.said('skip the full run; go ahead and run the units on the epic', HOUR))
    expect(ruled(lab, 'go ahead and run the units on the epic').refused).toContain('the quote does not hold the words "full run"')
  })

  it('F-L10: a message used by a re-review ruling is named as that, not "full run undefined"', () => {
    const lab = new Lab()
    lab.epicBranch()
    lab.owner(Lab.said('re-review it once more, a full run after that', HOUR))
    const found = ruled(lab, 'a full run after that')
    expect(found.kind).toBe('ruled')
    REC.appendReview({ v: 1, time: new Date().toISOString(), op: 'ruling', kind: 're-review', epic: EPIC, id: 'r000000000009',
      session: found.ruling.session, offset: found.ruling.offset, hex: found.ruling.hex }, lab.system)
    const refused = ruled(lab, 'a full run after that').refused
    expect(refused).toContain('that owner message was used for the re-review of review r000000000009 already')
    expect(refused).not.toContain('undefined')
  })

  it('B-3: the quote only in assistant or subagent text, or in another repo\'s session folder: refused', () => {
    const lab = new Lab()
    lab.epicBranch()
    lab.owner({ type: 'assistant', timestamp: new Date(Date.now() - HOUR).toISOString(), message: { content: [{ type: 'text', text: 'shall I start the full run for the epic now' }] } },
      { ...Lab.said('start the full run for the epic now, subagent', HOUR), isSidechain: true, agentId: 'a1' })
    expect(ruled(lab, 'the full run for the epic now').refused).toContain("no owner message of this repo's sessions")
    const other = join(lab.home, '.claude', 'projects', '-elsewhere-repo')
    lab.log([Lab.said(READY_WORDS, 2 * HOUR), Lab.said('yes, the full run for this one is fine', HOUR)], { folder: other, session: '1b5e1d2c-1111-4222-8333-444455556666' })
    expect(ruled(lab, 'the full run for this one is fine').refused).toContain("no owner message of this repo's sessions")
  })

  it('DW-3: each owner message is used once: the ruling line; a second use is refused', () => {
    const lab = new Lab()
    lab.epicBranch()
    const session = lab.owner(Lab.said('ok, one full run on the epic branch now', HOUR))
    const plan = ruled(lab, 'one full run on the epic branch')
    const run = 'w0123456789ab-20261224T100000000-0123abcd'
    REC.recordRuling({ epic: EPIC, commit: lab.head, run, session, offset: plan.ruling.offset }, lab.system)
    expect(REC.readLines(lab.system).map(({ time, ...line }) => line)).toEqual([{ v: 1, op: 'ruling', epic: EPIC, commit: lab.head, run, session, offset: plan.ruling.offset }])
    expect(() => REC.recordRuling({ epic: EPIC, commit: lab.head, run, session, offset: plan.ruling.offset }, lab.system)).toThrow(/used for full run w0123456789ab-20261224T100000000-0123abcd already/)
    expect(ruled(lab, 'one full run on the epic branch').refused).toContain(`that owner message was used for full run ${run} already: each ruling is used once`)
    expect(REC.statusLines(REC.readLines(lab.system), Date.now())).toContain(`ruling: full run ${run} on ${lab.head.slice(0, 12)} (${EPIC}), ${REC.readLines(lab.system)[0].time}: owner message at ${plan.ruling.offset} of session ${session}`)
  })

  it('S-L3: the use-once check runs under the store\'s lock: two writers that both read before either wrote cannot both use one message', () => {
    const lab = new Lab()
    const session = '0b5e1d2c-1111-4222-8333-444455556666'
    const time = new Date().toISOString()
    const why = { v: 1, time, op: 'ruling', kind: 'builder-why', what: 'builder', session, offset: 7, hex: '0a1b2c3d' }
    const run = { v: 1, time, op: 'ruling', epic: EPIC, commit: lab.main, run: 'w0123456789ab-20261224T100000000-0123abcd', session, offset: 7 }
    const review = { v: 1, time, op: 'ruling', kind: 're-review', epic: EPIC, id: 'r000000000001', session, offset: 7, hex: '0a1b2c3d' }
    REC.appendReview(why, lab.system) // the first writer
    for (const second of [why, run, review, { ...why, offset: 8 }]) { // the second already read the store: only appendReview stands between
      expect(() => REC.appendReview(second, lab.system)).toThrow(/that owner message was used for the builder run 'builder' already: each ruling is used once/)
    }
    expect(REC.readLines(lab.system)).toHaveLength(1)
    REC.appendReview({ ...run, offset: 9 }, lab.system) // another message passes
    expect(REC.readLines(lab.system)).toHaveLength(2)
  })
})

describe('F-H6: the release close commit and documents after a passed release run take no ruling', () => {
  it('a commit with only documents after a passed, clean release run: released; a code change, or a failed run: refused', () => {
    const lab = new Lab()
    const start = lab.main
    const record = (what, clean = true) => RULE.runRecord(null, { release: { version: '1.0.0', commit: start }, run: 'w0123456789ab-20261224T100000000-0123abcd' },
      { top: lab.top, result: what, same: clean, leaseId: null }, { ...lab.system, wall: () => Date.now() })
    lab.git('switch', '-q', '-c', 'release-close')
    lab.commit('docs/releases/1.0.0/notes.md', '# closed\n', 'the release close')
    expect(lab.plan().refused).toMatch(/^full run rule: /)
    expect(record('failed').hash).toMatch(/^[0-9a-f]{64}$/)
    expect(lab.plan().refused).toMatch(/^full run rule: /) // a failed run passes nothing
    expect(record('passed', false).hash).toMatch(/^[0-9a-f]{64}$/)
    expect(lab.plan().refused).toMatch(/^full run rule: /) // nor a run on a tree that changed
    expect(record('passed').hash).toMatch(/^[0-9a-f]{64}$/)
    const head = lab.git('rev-parse', 'HEAD')
    expect(lab.plan()).toEqual({ kind: 'released', epic: null,
      line: `full run rule: ${head.slice(0, 12)} changes only documents after ${start.slice(0, 12)}, whose release run of 1.0.0 passed` })
    lab.commit('app.js', 'code after the release\n')
    expect(lab.plan().refused).toMatch(/is neither a default ref's tip nor a release start commit/)
  })
})

describe('DW-4, DW-9: the release review (H8)', () => {
  it('start --kind release --version --commit, no --epic; done as a final review; status names the release', async () => {
    const lab = new Lab()
    const id = await lab.review('release', lab.main, '1.0.0')
    const lines = REC.readLines(lab.system)
    expect(lines[0]).toMatchObject({ op: 'start', id, kind: 'release', version: '1.0.0', commit: lab.main })
    expect(Object.keys(lines[0])).toEqual(['v', 'time', 'op', 'id', 'kind', 'version', 'commit'])
    expect(REC.reviewsOf(lines, Date.now())[0]).toMatchObject({ id, epic: null, version: '1.0.0', state: 'done' })
    expect(REC.statusLines(lines, Date.now())[0]).toMatch(new RegExp(`^${id} release release 1\\.0\\.0 ${lab.main.slice(0, 12)} done `))
    const err = []
    expect(await REC.main(['start', '--kind', 'release', '--version', '1.0.0', '--epic', EPIC, '--commit', lab.main], { ...lab.system, err: (t) => err.push(t) })).toBe(2)
    expect(await REC.main(['start', '--kind', 'final', '--version', '1.0.0', '--commit', lab.main], lab.system)).toBe(2)
    expect(await REC.main(['start', '--kind', 'release', '--commit', lab.main], lab.system)).toBe(2)
  })

  it('releaseRule: a done release review of the version on the start commit covers it; another version, none or a code change: refused', async () => {
    const lab = new Lab()
    expect(GATE.releaseRule({ top: lab.top, start: lab.main, version: '1.0.0' }, lab.system).refused)
      .toBe(`the release review comes before the release run of 1.0.0: no done release review of 1.0.0; record it: node .saen/review-record.mjs start --kind release --version 1.0.0 --commit ${lab.main}, then done --id <id> --findings <ids|none>`)
    await lab.review('final', lab.main) // an epic's final review is not a release review
    await lab.review('release', lab.main, '0.9.0')
    expect(GATE.releaseRule({ top: lab.top, start: lab.main, version: '1.0.0' }, lab.system).refused).toContain('no done release review of 1.0.0')
    const id = await lab.review('release', lab.main, '1.0.0')
    expect(GATE.releaseRule({ top: lab.top, start: lab.main, version: '1.0.0' }, lab.system)).toEqual({ review: id,
      line: `review rule: release review ${id} on ${lab.main.slice(0, 12)} covers the release start ${lab.main.slice(0, 12)}` })
    const later = lab.commit('app.js', 'code after the review\n')
    expect(GATE.releaseRule({ top: lab.top, start: later, version: '1.0.0' }, lab.system).refused).toContain('code changed: app.js')
  })
})

describe('DW-5: the release-run record (H8, M13)', () => {
  it('runRecord writes { v, time, kind, version, commit, clean, what, run, lease } to the second store; release-checks reads it', () => {
    const lab = new Lab()
    const plan = { release: { version: '1.0.0', commit: lab.main }, run: 'w0123456789ab-20261224T100000000-0123abcd' }
    const sys = { ...lab.system, wall: () => Date.now() }
    const facts = (result, same = true) => ({ top: lab.top, result, same, leaseId: null })
    for (const [result, what] of [['passed', 'pass'], ['cut', 'cut'], ['incomplete', 'incomplete'], ['changed', 'incomplete'], ['failed', 'fail'], ['timed-out', 'fail']]) {
      expect(RULE.runRecord(null, plan, facts(result), sys).hash, result).toMatch(/^[0-9a-f]{64}$/)
      const [last] = EVIDENCE.SYSTEM.releaseRuns(lab.top, { ...EVIDENCE.SYSTEM, stateDir: () => lab.state }).slice(-1)
      expect(last).toMatchObject({ kind: 'release-run', version: '1.0.0', commit: lab.main, clean: true, what, run: plan.run, lease: null })
    }
    expect(RULE.runRecord(null, plan, facts('refused'), sys)).toEqual({ hash: null })
    const runs = EVIDENCE.SYSTEM.releaseRuns(lab.top, { ...EVIDENCE.SYSTEM, stateDir: () => lab.state })
    expect(EVIDENCE.passingRuns(runs, { version: '1.0.0', commit: lab.main })).toHaveLength(1)
    const { id, ...stored } = runs[0]
    expect(Object.keys(stored)).toEqual(['v', 'time', 'kind', 'version', 'commit', 'clean', 'what', 'run', 'lease'])
    expect(NEXT.isReleaseRun({ ...stored, what: 'changed' })).toBe(false)
    expect(NEXT.isReleaseRun({ ...stored, epic: EPIC })).toBe(false)
    const list = spawnSync(process.execPath, [join(CORE, 'check-records.mjs'), 'list'], { cwd: lab.top, encoding: 'utf8', env: childEnv({ SAEN_STATE_DIR: lab.state }) })
    expect(list.status, list.stderr).toBe(0)
    expect(list.stdout).toContain(` release-run - ${lab.main.slice(0, 12)} 1.0.0 ${plan.run} clean result pass `)
  })

  it('a full-run run keeps full-check-results.mjs\'s record', () => {
    const around = { appendRunRecord: (facts) => ({ hash: `full ${facts.result}` }) }
    expect(RULE.runRecord(around, { review: null }, { result: 'passed' }, {})).toEqual({ hash: 'full passed' })
  })
})

describe('M8, lead ruling R22: the lease labels fit the broker\'s 64 characters', () => {
  const run = 'w0123456789ab-20261224T100000000-0123abcd'
  const WHAT = /^[A-Za-z0-9 ._-]{1,64}$/ // broker.mjs's
  it('release `<run> rel <v> rv <8 hex>`, ruled `<run> rv <8 hex> ruling <8 hex>` (the run id cut to fit), and 1.9.7\'s', async () => {
    const ruling = { kind: 'ruled', ruling: { hex: '0a1b2c3d' } }
    const labels = [
      [RULE.labelOf({ kind: 'release', version: '1.0.0' }, { review: 'r0a1b2c3d4e5f' }, run), `${run} rel 1.0.0 rv 0a1b2c3d`],
      [RULE.labelOf(ruling, { review: 'r0a1b2c3d4e5f' }, run), `${run.slice(0, 36)} rv 0a1b2c3d ruling 0a1b2c3d`],
      [RULE.labelOf(ruling, { review: 'no-review' }, run), `${run.slice(0, 38)} no-review ruling 0a1b2c3d`],
      [RULE.labelOf(ruling, { review: null }, run), `${run} ruling 0a1b2c3d`],
      [RULE.labelOf({ kind: 'release', version: '10.20.30-rc.1' }, { review: 'r0a1b2c3d4e5f' }, run), `${run.slice(0, 34)} rel 10.20.30-rc.1 rv 0a1b2c3d`],
      // F-L3: a long version never cuts the run id past its time: ` rv` goes first, then the version is cut from its end
      [RULE.labelOf({ kind: 'release', version: `1.0.0-${'a'.repeat(40)}` }, { review: 'r0a1b2c3d4e5f' }, run), `${run.slice(0, 32)} rel 1.0.0-${'a'.repeat(21)}`],
      [RULE.labelOf({ kind: 'release', version: '1.0.0-rc.1234567' }, { review: 'r0a1b2c3d4e5f' }, run), `${run} rel 1.0.0-rc.1234567`],
      [RULE.labelOf({ kind: 'release', version: `1.0.0-${'a'.repeat(20)}.b` }, { review: 'r0a1b2c3d4e5f' }, run), `${run.slice(0, 33)} rel 1.0.0-${'a'.repeat(20)}`],
    ]
    const FULL_ONLY = await import(join(CORE, 'broker-full-only.mjs'))
    for (const [got, want] of labels) {
      expect(got).toBe(want)
      expect(got).toMatch(WHAT) // F-L1: no parenthesis, so a 1.9.7 broker counts the lease
      expect(run.startsWith(FULL_ONLY.runOfLabel(got) ?? '-'), got).toBe(true) // the reader still finds the run
    }
    expect(RULE.labelOf({ kind: 'old' }, { label: `${run} review r000000000001` }, run)).toBe(`${run} review r000000000001`)
    expect(RULE.labelOf(ruling, { review: null }, undefined)).toBeUndefined()
  })
})

describe('DW-6, B-5, B-6: full-check.mjs start meets the rule (live rows R2, R3)', () => {
  it('R2: on the epic\'s integration branch and on a scratch branch: refused, naming the touched check', () => {
    const lab = new Lab()
    lab.epicBranch()
    const epic = lab.run(['start'])
    expect(epic.status).toBe(3)
    expect(epic.stderr).toContain(`full-check: refused: full run rule: ${lab.head.slice(0, 12)} is neither a default ref's tip nor a release start commit`)
    expect(epic.stderr).toContain(`node .saen/batch-check.mjs --epic ${EPIC}`)
    lab.git('switch', '-q', '-c', 'scratch')
    lab.commit(null, '')
    expect(lab.run(['start']).stderr).toContain('full-check: refused: full run rule:')
    expect(existsSync(join(lab.state, 'checks'))).toBe(false)
  })

  it('R2: --owner-ruling quoting an owner message: it starts, its lease label shows the ruling; the same quote again is refused', async () => {
    const lab = new Lab()
    lab.git('switch', '-q', '-c', 'scratch')
    lab.commit(null, '')
    lab.owner(Lab.said('yes, a full run on the scratch branch for epic 7 is fine', HOUR))
    const quote = 'a full run on the scratch branch for epic 7'
    const { id, started, status, waited } = await lab.full(['--epic', EPIC, '--owner-ruling', quote])
    expect(started.stdout).toMatch(/^full run rule: the owner ruling of \S+ \(session 0b5e1d2c\) starts it$/m)
    const hex = RULE.findRuling({ top: lab.top, commit: lab.git('rev-parse', 'HEAD'), epic: EPIC, quote }, lab.system).hex
    expect(hex).toBeUndefined() // used now: findRuling refuses it
    expect(status).toMatch(new RegExp(`final  '${id} ruling [0-9a-f]{8}'`))
    expect(waited.status, waited.stdout).toBe(0)
    expect(REC.readLines(lab.system).filter((line) => line.op === 'ruling').map((line) => line.run)).toEqual([id])
    const again = lab.run(['start', '--epic', EPIC, '--owner-ruling', quote])
    expect(again.status).toBe(3)
    expect(again.stderr).toContain(`that owner message was used for full run ${id} already`)
  }, 90_000)

  it('R3 with SAEN_BROKER=off (B-6): no release review refused; --no-review refused (B-5); reviewed: it runs and leaves a release-run record', async () => {
    const lab = new Lab()
    const { start } = await lab.release('1.0.0')
    const off = { SAEN_BROKER: 'off' }
    const none = lab.run(['start'], off)
    expect(none.status).toBe(3)
    expect(none.stderr).toContain('full-check: refused: the release review comes before the release run of 1.0.0: no done release review of 1.0.0')
    const review = await lab.review('release', start, '1.0.0')
    const skipped = lab.run(['start', '--no-review', 'the lead wants it without the review'], off)
    expect(skipped.status).toBe(3)
    expect(skipped.stderr).toContain('full-check: refused: --no-review is refused on a release run: the release review comes first:')
    const { id, started, waited } = await lab.full([], off)
    expect(started.stdout).toContain(`full run rule: the release run of 1.0.0 on ${start.slice(0, 12)}\n`)
    expect(started.stdout).toContain(`review rule: release review ${review} on ${start.slice(0, 12)} covers the release start ${start.slice(0, 12)}\n`)
    expect(waited.status, waited.stdout).toBe(0)
    const runs = EVIDENCE.SYSTEM.releaseRuns(lab.top, { ...EVIDENCE.SYSTEM, stateDir: () => lab.state })
    expect(runs).toEqual([expect.objectContaining({ kind: 'release-run', version: '1.0.0', commit: start, clean: true, what: 'pass', run: id, lease: null })])
    expect(waited.stdout).not.toContain('check record: not written')
  }, 90_000)

  it('R22: the release run with the broker on gets its release lease, labelled to fit, and the record names the lease', async () => {
    const lab = new Lab()
    const { start } = await lab.release('1.0.0')
    const review = await lab.review('release', start, '1.0.0')
    const { id, status, waited } = await lab.full([])
    expect(status).toContain(`release  '${id} rel 1.0.0 rv ${review.slice(1, 9)}'`)
    expect(waited.status, waited.stdout).toBe(0)
    expect(waited.stdout).not.toMatch(/no lease|label must be/)
    const runs = EVIDENCE.SYSTEM.releaseRuns(lab.top, { ...EVIDENCE.SYSTEM, stateDir: () => lab.state })
    expect(runs).toEqual([expect.objectContaining({ kind: 'release-run', version: '1.0.0', commit: start, what: 'pass', run: id })])
    expect(runs[0].lease).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  }, 90_000)

  it('the release plan: class release, its label, no units record first; inside another lease: refused', async () => {
    const lab = new Lab({ settings: { commands: { verifyPr: 'true', unitAll: 'npx vitest run' } } })
    const { start } = await lab.release('1.0.0')
    const review = await lab.review('release', start, '1.0.0')
    const settings = JSON.parse(readFileSync(join(lab.top, '.saen', 'process.json'), 'utf8'))
    const full = { ...settings, fullCheck: { cpuPerShard: 2, minShards: 1, ...settings.fullCheck } }
    const around = { planOf: () => ({ refused: 'not asked: a release run has a plan of its own' }) }
    const asked = { settings: full, top: lab.top, commit: lab.git('rev-parse', 'HEAD'), run: 'w0123456789ab-20261224T100000000-0123abcd' }
    const sys = { ...lab.system, env: () => ({}), cpus: () => 16 }
    const plan = RULE.planOf(around, asked, sys)
    expect(plan).toMatchObject({ class: 'release', review, release: { version: '1.0.0', commit: start }, on: true, label: `${asked.run} rel 1.0.0 rv ${review.slice(1, 9)}` })
    expect(plan.cpu.min).toBeGreaterThan(0)
    expect(RULE.planOf(around, asked, { ...sys, env: () => ({ SAEN_LEASE: '01234567-89ab-cdef-0123-456789abcdef' }) }).refused).toContain('a release run takes a release lease of its own')
  })
})

describe('DW-7, M14: broker.mjs run of the verifyPr text, and a fullCheck.only command, on a commit that is no default tip', () => {
  it('both refused (exit 2), the verifyPr text even with a done final review; on main it runs', async () => {
    const lab = new Lab({ settings: { fullCheck: { memoryMaxGb: 1, only: ['npm run e2e'] } } })
    lab.epicBranch()
    await lab.review('final', lab.head)
    const env = { SAEN_BROKER: undefined }
    const verify = lab.node('broker.mjs', ['run', '--class', 'final', '--what', 'verify', '--', 'bash', '-c', lab.verifyPr], env)
    expect(verify.status).toBe(2)
    expect(verify.stderr).toContain(`full run rule: ${lab.head.slice(0, 12)} is neither a default ref's tip nor a release start commit`)
    const walk = lab.node('broker.mjs', ['run', '--class', 'builder', '--what', 'walk', '--', 'npm', 'run', 'e2e'], env)
    expect(walk.status).toBe(2)
    expect(walk.stderr).toContain("'npm run e2e' runs only in a full check (fullCheck.only)")
    lab.git('checkout', '-q', 'main')
    writeFileSync(lab.flag, '')
    const main = lab.node('broker.mjs', ['run', '--class', 'final', '--what', 'verify', '--', 'bash', '-c', lab.verifyPr], { SAEN_BROKER: 'off' })
    expect(main.status, main.stderr).toBe(0)
    expect(main.stderr).toContain(`full run rule: ${lab.main.slice(0, 12)} is a default ref's tip (the main run)`)
  })
})

describe('DW-8, B-7: local-gate.mjs verify, the pre-push hook and post-status (M8)', () => {
  /** A pass record of `commit` as local-gate.mjs verify saves it. */
  const passRecord = (lab, commit) => {
    const folder = join(lab.top, '.git', 'saen-local-gate', 'passed')
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    chmodSync(join(lab.top, '.git', 'saen-local-gate'), 0o700)
    chmodSync(folder, 0o700)
    const sha = (text) => spawnSync('sha256sum', { input: text, encoding: 'utf8' }).stdout.split(' ')[0]
    writeFileSync(join(folder, commit), `${JSON.stringify({ commit, tree: lab.git('rev-parse', `${commit}^{tree}`), verifyPrSha256: sha(lab.verifyPr), minutes: 1, date: new Date().toISOString() })}\n`, { mode: 0o600 })
  }

  it('a hand-run verify on an epic\'s commit: exit 1, `local-gate: verify refused: <the rule\'s line>`; on main it runs', () => {
    const lab = new Lab()
    lab.epicBranch()
    const r = lab.node('local-gate.mjs', ['verify'])
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`local-gate: verify refused: full run rule: ${lab.head.slice(0, 12)} is neither a default ref's tip nor a release start commit`)
    lab.git('checkout', '-q', 'main')
    writeFileSync(lab.flag, '')
    const main = lab.node('local-gate.mjs', ['verify'])
    expect(main.status, main.stderr).toBe(0)
  })

  it('B-7: the pre-push hook on the epic branch with a pass record but no green batch check: refused; post-status: nothing sent', async () => {
    const lab = new Lab()
    lab.epicBranch()
    await lab.review('final', lab.head)
    passRecord(lab, lab.head)
    lab.git('remote', 'add', 'origin', 'https://github.com/example/repo')
    const push = lab.node('local-gate.mjs', ['hook', 'pre-push', 'origin', 'https://github.com/example/repo'], {}, `refs/heads/${BRANCH} ${lab.head} refs/heads/${BRANCH} ${'0'.repeat(40)}\n`)
    expect(push.status).toBe(1)
    expect(push.stderr).toContain('local-gate: verify refused: full run rule:')
    expect(push.stderr).toContain('local-gate: the push is refused')
    const status = lab.node('local-gate.mjs', ['post-status'])
    expect(status.status).toBe(1)
    expect(status.stderr).toMatch(/has no green batch check under the 1\.9\.8 rules \(.*\): run node \.saen\/local-gate\.mjs verify first; nothing was sent/)
    const old = new Lab({ adopt: false })
    old.epicBranch()
    passRecord(old, old.head)
    expect(old.node('local-gate.mjs', ['status']).stdout).toBe(`passed: ${old.head}\n`)
  })

  it('touchedPass: green (touchedLines prints nothing) counts in place of a pass record; lines do not; off an epic branch: null', () => {
    const lab = new Lab()
    const head = lab.epicBranch()
    const seen = []
    const green = { ...lab.system, touchedLines: (...args) => (seen.push(args), []) }
    expect(RULE.touchedPass(lab.top, head, green)).toEqual({ ok: true, known: [] })
    expect(seen).toEqual([[lab.top, EPIC, head]])
    const red = { ...lab.system, touchedLines: () => ['checks: no green batch check on 0123456789ab (node .saen/batch-check.mjs --epic 7-demo)'] }
    expect(RULE.touchedPass(lab.top, head, red)).toEqual({ ok: false, why: 'no green batch check under the 1.9.8 rules (checks: no green batch check on 0123456789ab (node .saen/batch-check.mjs --epic 7-demo))' })
    expect(RULE.touchedPass(lab.top, lab.main, green)).toBeNull()
    const old = new Lab({ adopt: false })
    expect(RULE.touchedPass(old.top, old.epicBranch(), green)).toBeNull()
  })
})

describe('R22 (for 119.11): findOwnerQuote, and an owner-named builder --why used once', () => {
  it('findOwnerQuote: a typed owner message of this repo within the window and after `after`; not a refusal, not too short', () => {
    const lab = new Lab()
    const session = lab.log([Lab.said('run the whole suite once now, the merge touched shared code', HOUR), Lab.said('no, wait with the whole suite please', HOUR / 2)])
    const found = RULE.findOwnerQuote({ top: lab.top, quote: 'run the whole suite once now' }, lab.system)
    expect(found).toMatchObject({ session, hex: expect.stringMatching(/^[0-9a-f]{8}$/) })
    expect(found.offset).toBeGreaterThanOrEqual(0)
    expect(RULE.findOwnerQuote({ top: lab.top, quote: 'wait with the whole suite' }, lab.system).why).toContain('starts with a refusal')
    expect(RULE.findOwnerQuote({ top: lab.top, quote: 'run the whole suite once now', within: HOUR / 2 }, lab.system).why).toMatch(/not within the \d+ h before the run/)
    expect(RULE.findOwnerQuote({ top: lab.top, quote: 'run the whole suite once now', after: Date.now() - HOUR / 2 }, lab.system).why).toContain('is not after')
    expect(RULE.findOwnerQuote({ top: lab.top, quote: 'too short' }, lab.system).why).toContain('12 to 300 characters')
  })

  /** broker.mjs run --class builder of a whole-suite command in a story repo, with this lab's home and the kit's modules. */
  async function builderRun(lab, why) {
    const dir = lab.top
    lab.git('checkout', '-q', '-b', 'story/7.1')
    lab.commit('src/a.mjs', 'export const a = 2\n')
    const [state, err, spawned] = [lab.state, [], []]
    const system = { ...broker.SYSTEM, cwd: () => dir, stateDir: () => state, cpus: () => 32, loadavg: () => [0, 0, 0], busyCores: () => null,
      memory: () => ({ total: 64 * GIB, available: 48 * GIB }), memoryUse: () => 0, home: () => lab.home,
      settings: () => ({ ok: true, errors: [], settings: { commands: {}, workers: { max: 4, maxLoad: 0.5 }, broker: { reserveCpu: 4, reserveMemGb: 8, caps: 'off' } } }),
      env: () => ({ PATH: '/usr/bin:/bin', HOME: lab.home }), here: () => CORE, repo: () => ({}), loadWatch: () => null,
      out: () => {}, err: (text) => err.push(text), onSignals: () => () => {},
      spawn: () => { const child = Object.assign(new EventEmitter(), { pid: 990_000 + spawned.length, exitCode: null, signalCode: null, kill: () => {} }); spawned.push(child); return child } }
    const done = broker.main(['run', '--class', 'builder', '--why', why, '--', 'npm', 'test'], system)
    let ended = false
    done.then(() => { ended = true }, () => { ended = true })
    for (let i = 0; i < 1500 && !ended && spawned.length === 0; i += 1) await sleep(10) // a start or a refusal
    for (const child of spawned) Object.assign(child, { exitCode: 0 }).emit('exit', 0, null)
    return { code: await done, err: err.join(''), started: spawned.length }
  }

  it('an owner-named --why quoting an owner message passes and is logged once as kind builder-why; the same quote again is refused', async () => {
    const lab = new Lab()
    const session = lab.log([Lab.said('yes, run the whole suite once now for the shared change', HOUR)])
    const why = 'the owner said "run the whole suite once now for the shared change"'
    const first = await builderRun(lab, why)
    expect(first.err).not.toContain('builder run refused')
    expect(first).toMatchObject({ code: 0, started: 1 })
    const lines = REC.readLines(lab.system).filter((line) => line.op === 'ruling')
    expect(lines.map(({ time, ...line }) => line)).toEqual([{ v: 1, op: 'ruling', kind: 'builder-why', what: expect.any(String), session, offset: expect.any(Number),
      hex: RULE.findOwnerQuote({ top: lab.top, quote: 'run the whole suite once now for the shared change' }, lab.system).hex }])
    expect(REC.statusLines(REC.readLines(lab.system), Date.now()).join('\n')).toMatch(/ruling: builder run '.*' --why, .*: owner message at \d+ of session /)
    lab.git('checkout', '-q', 'main')
    lab.git('branch', '-q', '-D', 'story/7.1')
    const second = await builderRun(lab, why)
    expect(second.code).toBe(2)
    expect(second.started).toBe(0)
    expect(second.err).toContain("that owner message was used for the builder run '")
    expect(REC.readLines(lab.system).filter((line) => line.op === 'ruling')).toHaveLength(1)
  })

  it('useOwnerWhy: no quote, no such message, or a message a full run used: refused, nothing logged', () => {
    const lab = new Lab()
    lab.epicBranch()
    const session = lab.owner(Lab.said('ok, one full run on the epic branch now', HOUR))
    expect(RULE.useOwnerWhy({ top: lab.top, why: 'the owner said so', what: 'x' }, lab.system)).toContain('this one quotes none')
    expect(RULE.useOwnerWhy({ top: lab.top, why: 'the owner said "something else entirely here"', what: 'x' }, lab.system)).toContain('holds that quote')
    const plan = lab.plan({ ownerRuling: 'one full run on the epic branch' })
    REC.recordRuling({ epic: EPIC, commit: lab.head, run: 'w0123456789ab-20261224T100000000-0123abcd', session, offset: plan.ruling.offset }, lab.system)
    expect(RULE.useOwnerWhy({ top: lab.top, why: 'the owner said "one full run on the epic branch"', what: 'x' }, lab.system))
      .toContain('that owner message was used for full run w0123456789ab-20261224T100000000-0123abcd already')
    expect(REC.readLines(lab.system).filter((line) => line.kind === 'builder-why')).toEqual([])
  })
})
