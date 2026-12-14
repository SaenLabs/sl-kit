/**
 * process-kit-failure-log.test.mjs: story 111.5, `kit/core/.saen/failure-log.mjs`, a failure log that writes itself.
 *
 * Each test makes a git repo in a temporary folder with an epic folder and a state folder of its own (the system the
 * script is given names it; the tests that start the script set SAEN_STATE_DIR). Stores are written with the kit's own
 * writers, or by hand where the store is another story's (the batch records).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'failure-log.mjs')
const FL = await import(SCRIPT)
const CHECKS = await import(join(CORE, 'check-records.mjs'))
const RERUNS = await import(join(CORE, 'rerun-records.mjs'))
const LEDGER = await import(join(CORE, 'run-ledger.mjs'))
const BROKER = await import(join(CORE, 'broker-log.mjs'))
const EPIC = '12-x'
const COMMIT = 'a'.repeat(40)
const T = '2026-12-14T10:00:00.000Z'
const scratch = []
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })

class Lab {
  constructor() {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-failure-log-')))
    scratch.push(this.dir)
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.state, { mode: 0o700 })
    mkdirSync(join(this.repo, 'docs', 'epics', EPIC), { recursive: true })
    spawnSync('git', ['init', '-q', this.repo])
    this.out = ''
    this.err = ''
    this.names = undefined
    this.clock = Date.parse(T)
    this.system = { ...FL.SYSTEM, ...this.parts() }
  }
  parts() {
    return { stateDir: () => this.state, cwd: () => this.repo, out: (t) => { this.out += t }, err: (t) => { this.err += t },
      wall: () => (this.clock += 1000), names: () => this.names }
  }
  id() { return CHECKS.SYSTEM.repo(this.repo).repo }
  async run(...args) { this.out = ''; this.err = ''; return FL.main(args, this.system) }
  check(over = {}) {
    CHECKS.append({ v: 1, time: T, kind: 'own-tests', story: '12.1', epic: EPIC, commit: COMMIT, clean: true, files: [],
      exit: 1, signal: null, ranS: 3, lease: null, what: 'own tests', argv: 'b'.repeat(64), ...over }, this.system)
  }
  rerun(over = {}) {
    RERUNS.appendRerun({ v: 1, time: T, kind: 'rerun', epic: EPIC, since: COMMIT, commit: COMMIT, clean: true, verdict: 'fail',
      failed: 1, touched: 0, commands: { failureList: 'c'.repeat(64), checksForChange: 'c'.repeat(64), runChecks: 'c'.repeat(64) },
      exit: 1, signal: null, ranS: 2, ...over }, this.system)
  }
  batch(over = {}) {
    const line = { v: 1, time: T, epic: EPIC, commit: COMMIT, base: COMMIT, part: 'units', clean: true, exit: 1, signal: null,
      ranS: 4, command: 'd'.repeat(64), checks: 3, scope: 'full', prev: '0'.repeat(64), ...over }
    LEDGER.appendLine(LEDGER.openState(this.system), `check-records/${this.id()}.batches.jsonl`, line)
  }
  stop(what, repo = this.id()) {
    BROKER.log({ type: 'stop', lease: 'x', class: 'run', what, repo, reason: 'rule 6: idle 30 min' }, this.system)
  }
  override(pattern, repo = this.id()) {
    LEDGER.appendLine(LEDGER.openState(this.system), 'guard-overrides.jsonl', { time: T, repo, pattern, reason: 'a reason' })
  }
  store() { return join(this.state, 'failures', `${this.id()}.jsonl`) }
  ids() { return this.out.split('\n').filter((l) => /^[a-z]-[0-9a-f]{8} /.test(l)).map((l) => l.split(' ')[0]) }
}
const TEXT = { cause: 'the rule was unclear', fix: 'the rule now says it', prevent: 'a test pins the wording' }
const explain = (lab, id, extra = []) => lab.run('explain', id, '--cause', TEXT.cause, '--fix', TEXT.fix, '--prevent', TEXT.prevent, ...extra)

describe('111.5 DW-1: list reads the other stores', () => {
  it('check records: a failed run is listed, a passed one and a fail-before run are not, and nothing is copied', async () => {
    const lab = new Lab()
    lab.check()
    lab.check({ exit: 0, what: 'green' })
    lab.check({ kind: 'fail-before', what: 'fail before' })
    lab.check({ epic: '13-y', story: '13.1' })
    expect(await lab.run('list', '--epic', EPIC)).toBe(0)
    expect(lab.ids()).toHaveLength(1)
    expect(lab.out).toMatch(/ run 12\.1 open own-tests run/)
    expect(existsSync(join(lab.state, 'failures'))).toBe(false)
  })
  it('re-run records: a failed re-run is listed, a passed one is not', async () => {
    const lab = new Lab()
    lab.rerun()
    lab.rerun({ verdict: 'pass', exit: 0 })
    await lab.run('list', '--epic', EPIC)
    expect(lab.ids()).toHaveLength(1)
    expect(lab.out).toContain('re-run exited 1')
  })
  it('batch records: a store of 1.8.4 with no batch lines lists nothing; a failed part is listed', async () => {
    const lab = new Lab()
    expect(await lab.run('list', '--epic', EPIC)).toBe(0)
    expect(lab.ids()).toHaveLength(0)
    lab.batch()
    lab.batch({ part: 'screens', exit: 0 })
    await lab.run('list', '--epic', EPIC)
    expect(lab.ids()).toHaveLength(1)
    expect(lab.out).toContain('batch check, part units exited 1')
  })
  it('broker stops: listed when the label names the epic or a story; the others are counted', async () => {
    const lab = new Lab()
    lab.stop('own-tests 12.3')
    lab.stop(`run of ${EPIC}`)
    lab.stop('something else')
    lab.stop('own-tests 12.4', 'another-repo-000000000000')
    await lab.run('list', '--epic', EPIC)
    expect(lab.ids()).toHaveLength(2)
    expect(lab.out).toMatch(/ broker-stop 12\.3 open /)
    expect(lab.out).toContain('not matched to an epic: 1 broker stops, 0 guard overrides')
  })
  it('guard overrides: listed when the pattern names a story of the epic; the others are counted', async () => {
    const lab = new Lab()
    lab.override('git push for 12.2')
    lab.override('git push for 112.2')
    lab.override('rm -rf')
    await lab.run('list', '--epic', EPIC)
    expect(lab.ids()).toHaveLength(1)
    expect(lab.out).toMatch(/ override 12\.2 open /)
    expect(lab.out).toContain('not matched to an epic: 0 broker stops, 2 guard overrides')
  })
})

describe('R23 c: one red full run is one failure', () => {
  it('the entry with the names stands for the check record of the same run, and for no other', async () => {
    const lab = new Lab()
    lab.check({ kind: 'full-run', story: null, what: 'fail' })
    lab.check({ kind: 'full-run', story: null, what: 'fail', commit: 'e'.repeat(40) })
    FL.addFailure({ epic: EPIC, story: null, source: 'run', what: 'full run: 2 failed checks', commit: COMMIT, complete: true,
      checks: ['a', 'b'] }, lab.system)
    await lab.run('list', '--epic', EPIC)
    expect(lab.out).toContain('failure-log: 2 failures, 2 without a cause')
    expect(lab.out).toContain('full run: 2 failed checks')
    expect(lab.out.match(/full-run run/g)).toHaveLength(1)
  })
})

describe('111.5 DW-2 and DW-3: explain and add', () => {
  it('explain adds the three texts, a second call replaces them, and a listed failure shows it', async () => {
    const lab = new Lab()
    lab.check()
    await lab.run('list', '--epic', EPIC)
    const [id] = lab.ids()
    expect(await explain(lab, id)).toBe(0)
    await lab.run('list', '--epic', EPIC)
    expect(lab.out).toContain(`${id} ${T} run 12.1 explained`)
    await lab.run('explain', id, '--cause', 'another cause here', '--fix', TEXT.fix, '--prevent', TEXT.prevent)
    const lines = readFileSync(lab.store(), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines).toHaveLength(2)
    await lab.run('report', '--epic', EPIC)
    const page = readFileSync(join(lab.repo, 'docs', 'epics', EPIC, '_evidence', 'failures.md'), 'utf8')
    expect(page).toContain('another cause here')
    expect(page).not.toContain(TEXT.cause)
  })
  it('each text is 10 to 500 characters', async () => {
    const lab = new Lab()
    lab.check()
    await lab.run('list', '--epic', EPIC)
    const [id] = lab.ids()
    for (const bad of ['x'.repeat(9), 'x'.repeat(501)]) {
      expect(await lab.run('explain', id, '--cause', bad, '--fix', TEXT.fix, '--prevent', TEXT.prevent)).toBe(2)
      expect(await lab.run('explain', id, '--cause', TEXT.cause, '--fix', bad, '--prevent', TEXT.prevent)).toBe(2)
      expect(await lab.run('explain', id, '--cause', TEXT.cause, '--fix', TEXT.fix, '--prevent', bad)).toBe(2)
    }
    expect(await lab.run('explain', id, '--cause', 'x'.repeat(10), '--fix', 'y'.repeat(500), '--prevent', TEXT.prevent)).toBe(0)
  })
  it('add takes a problem no script saw, and explain finds it without --epic', async () => {
    const lab = new Lab()
    expect(await lab.run('add', '--epic', EPIC, '--story', '12.2', '--what', 'the rule about re-runs is unclear')).toBe(0)
    const id = /added (h-[0-9a-f]{8})/.exec(lab.out)[1]
    await lab.run('list', '--epic', EPIC)
    expect(lab.out).toContain(`${id} `)
    expect(lab.out).toContain(' by-hand 12.2 open ')
    expect(await explain(lab, id)).toBe(0)
    expect(await lab.run('add', '--epic', EPIC, '--what', 'short')).toBe(2)
  })
  it('two sessions that explain one failure at once leave whole lines and one answer', async () => {
    const lab = new Lab()
    await lab.run('add', '--epic', EPIC, '--what', 'a problem found by hand')
    const id = /added (\S+)/.exec(lab.out)[1]
    const env = { PATH: process.env.PATH, SAEN_STATE_DIR: lab.state }
    const go = (cause) => new Promise((done) => {
      const child = spawn('node', [SCRIPT, 'explain', id, '--cause', cause, '--fix', TEXT.fix, '--prevent', TEXT.prevent],
        { cwd: lab.repo, env })
      child.on('close', done)
    })
    expect(await Promise.all([go('first cause text'), go('second cause text')])).toEqual([0, 0])
    const lines = readFileSync(lab.store(), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines).toHaveLength(3)
    await lab.run('list', '--epic', EPIC)
    expect(lab.out).toContain(`${id} `)
    expect(lab.out).toContain('1 failures, 0 without a cause')
  })
})

describe('111.5 DW-4 to DW-6: report and list --open', () => {
  async function seeded() {
    const lab = new Lab()
    for (const w of ['one', 'two', 'three']) await lab.run('add', '--epic', EPIC, '--what', `problem ${w} of the rules`)
    lab.out = ''
    await lab.run('list', '--epic', EPIC)
    return { lab, ids: lab.ids() }
  }
  it('list --open exits 1 while a failure has no cause, and 0 otherwise', async () => {
    const { lab, ids } = await seeded()
    expect(await lab.run('list', '--epic', EPIC, '--open')).toBe(1)
    expect(lab.ids()).toHaveLength(3)
    for (const id of ids) await explain(lab, id)
    expect(await lab.run('list', '--epic', EPIC, '--open')).toBe(0)
    expect(lab.ids()).toHaveLength(0)
  })
  it('report writes failures.md: one row a failure, the same cause grouped, no cause first', async () => {
    const { lab, ids } = await seeded()
    await lab.run('explain', ids[0], '--cause', 'cause number one', '--fix', TEXT.fix, '--prevent', TEXT.prevent)
    await lab.run('explain', ids[2], '--cause', 'cause number one', '--fix', TEXT.fix, '--prevent', TEXT.prevent)
    expect(await lab.run('report', '--epic', EPIC)).toBe(0)
    const page = readFileSync(join(lab.repo, 'docs', 'epics', EPIC, '_evidence', 'failures.md'), 'utf8')
    for (const id of ids) expect(page.split(`| ${id} |`)).toHaveLength(2)
    expect(page.indexOf('## No cause yet (1)')).toBeGreaterThan(-1)
    expect(page.indexOf('## No cause yet')).toBeLessThan(page.indexOf('## Cause (2): cause number one'))
    expect(page.indexOf(`| ${ids[1]} |`)).toBeLessThan(page.indexOf(`| ${ids[0]} |`))
    expect(page.indexOf(`| ${ids[0]} |`)).toBeLessThan(page.indexOf(`| ${ids[2]} |`))
  })
  it('report writes one draft per --kit cause through kit-feedback new, and sends nothing', async () => {
    const { lab, ids } = await seeded()
    await explain(lab, ids[0], ['--kit'])
    await explain(lab, ids[1], ['--kit'])
    await lab.run('explain', ids[2], '--cause', 'not the kit at all', '--fix', TEXT.fix, '--prevent', TEXT.prevent)
    expect(await lab.run('report', '--epic', EPIC)).toBe(0)
    const folder = join(lab.repo, '.saen', 'kit-feedback')
    const files = readdirSync(folder)
    expect(files).toHaveLength(1)
    const text = readFileSync(join(folder, files[0]), 'utf8')
    expect(text).toContain('## Problem\n\nthe rule was unclear')
    expect(text).toContain('2 failures of one epic.')
    expect(text).not.toContain('Form opened')
    expect(lab.out).toContain('draft .saen/kit-feedback/')
  })
  it('a text with an absolute path is refused by the kit-feedback scan: no draft is made', async () => {
    const { lab, ids } = await seeded()
    const path = ['/ho', 'me/someone/work'].join('')
    await lab.run('explain', ids[0], '--cause', `it broke in ${path}`, '--fix', TEXT.fix, '--prevent', TEXT.prevent, '--kit')
    expect(await lab.run('report', '--epic', EPIC)).toBe(1)
    expect(lab.err).toContain('path')
    expect(existsSync(join(lab.repo, '.saen', 'kit-feedback'))).toBe(false)
    expect(existsSync(join(lab.repo, 'docs', 'epics', EPIC, '_evidence', 'failures.md'))).toBe(true)
  })
})

describe('111.5 DW-7: addFailure', () => {
  it('adds a failure and returns its id', () => {
    const lab = new Lab()
    const id = FL.addFailure({ epic: EPIC, story: '12.1', source: 'run', what: 'a red full run', commit: COMMIT,
      checks: ['a', 'b'], complete: true, kit: false }, lab.system)
    expect(id).toMatch(/^r-[0-9a-f]{8}$/)
    const line = JSON.parse(readFileSync(lab.store(), 'utf8'))
    expect(line).toMatchObject({ v: 1, id, epic: EPIC, story: '12.1', source: 'run', checks: ['a', 'b'], complete: true, kit: false })
  })
  it('one that cannot write prints one line, returns null and throws nothing', () => {
    const lab = new Lab()
    writeFileSync(join(lab.state, 'failures'), 'not a folder\n')
    expect(FL.addFailure({ epic: EPIC, source: 'run', what: 'x' }, lab.system)).toBeNull()
    expect(lab.err.trim().split('\n')).toHaveLength(1)
    expect(lab.err).toContain('the run goes on')
    expect(FL.addFailure({ epic: 'bad', source: 'run', what: 'x' }, lab.system)).toBeNull()
  })
  it('a script that calls it keeps its own exit code (the command line, started as a process)', () => {
    const lab = new Lab()
    const env = { PATH: process.env.PATH, SAEN_STATE_DIR: lab.state }
    writeFileSync(join(lab.state, 'failures'), 'not a folder\n')
    const ran = spawnSync('node', [SCRIPT, 'add', '--epic', EPIC, '--what', 'a problem found by hand'], { cwd: lab.repo, env, encoding: 'utf8' })
    expect(ran.status).toBe(1)
    expect(ran.stderr.trim().split('\n')).toHaveLength(1)
    const bad = spawnSync('node', [SCRIPT, 'list'], { cwd: lab.repo, env, encoding: 'utf8' })
    expect(bad.status).toBe(2)
  })
})

describe('111.14: one explain command for several failures of one cause', () => {
  const T3 = ['--cause', TEXT.cause, '--fix', TEXT.fix, '--prevent', TEXT.prevent]
  async function many() {
    const lab = new Lab()
    lab.check({ story: '12.1', what: 'first a.b run' })
    lab.check({ story: '12.1', what: 'second aXb run', time: '2026-12-14T10:01:00.000Z' })
    lab.check({ story: '12.2', what: 'third run', time: '2026-12-14T10:02:00.000Z' })
    await lab.run('list', '--epic', EPIC)
    return { lab, ids: lab.ids() }
  }
  const stored = (lab) => readFileSync(lab.store(), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  it('DW-1: several ids get the same three texts, --kit included', async () => {
    const { lab, ids } = await many()
    expect(await lab.run('explain', ...ids, ...T3, '--kit')).toBe(0)
    const lines = stored(lab)
    expect(lines.map((l) => l.id).sort()).toEqual([...ids].sort())
    for (const l of lines) expect(l).toMatchObject({ cause: TEXT.cause, fix: TEXT.fix, prevent: TEXT.prevent, kit: true })
  })
  it('DW-1: 200 ids are allowed and 201 are refused', async () => {
    const lab = new Lab()
    for (let i = 0; i < 201; i += 1) lab.check({ what: `run ${i}`, argv: String(i).padStart(64, '0') })
    await lab.run('list', '--epic', EPIC)
    const ids = lab.ids()
    expect(ids).toHaveLength(201)
    expect(await lab.run('explain', ...ids, ...T3)).toBe(1)
    expect(existsSync(lab.store())).toBe(false)
    expect(await lab.run('explain', ...ids.slice(0, 200), ...T3)).toBe(0)
    expect(stored(lab)).toHaveLength(200)
  })
  it('DW-2: an unknown, badly shaped or repeated id writes nothing and is named', async () => {
    const { lab, ids } = await many()
    expect(await lab.run('explain', ids[0], 'r-00000000', ...T3)).toBe(1)
    expect(lab.err).toContain('r-00000000')
    expect(await lab.run('explain', ids[0], 'nonsense', 'also bad', ...T3)).toBe(2)
    expect(lab.err).toContain('nonsense')
    expect(lab.err).toContain('also')
    expect(await lab.run('explain', ids[0], ids[1], ids[0], ...T3)).toBe(1)
    expect(lab.err).toContain(ids[0])
    expect(existsSync(lab.store())).toBe(false)
  })
  it('DW-3: --open --story and --open --what take the open failures that fit; others are left alone', async () => {
    const { lab, ids } = await many()
    await lab.run('explain', ids[0], '--cause', 'an older cause here', '--fix', TEXT.fix, '--prevent', TEXT.prevent)
    expect(await lab.run('explain', '--open', '--story', '12.1', '--epic', EPIC, ...T3)).toBe(0)
    expect(stored(lab).filter((l) => l.id === ids[0])).toHaveLength(1)
    expect(stored(lab).map((l) => l.id)).toContain(ids[1])
    expect(stored(lab).map((l) => l.id)).not.toContain(ids[2])
    expect(await lab.run('explain', '--open', '--what', 'third', '--epic', EPIC, ...T3)).toBe(0)
    expect(stored(lab).map((l) => l.id)).toContain(ids[2])
  })
  it('DW-3: --what is plain text, and --open alone or without --epic is refused', async () => {
    const { lab } = await many()
    expect(await lab.run('explain', '--open', '--what', 't a.b run', '--epic', EPIC, ...T3)).toBe(0)
    expect(lab.out).toContain('first a.b run')
    expect(stored(lab)).toHaveLength(1)
    expect(await lab.run('explain', '--open', '--epic', EPIC, ...T3)).toBe(2)
    for (const what of ['', '   ', 'run']) expect(await lab.run('explain', '--open', '--what', what, '--epic', EPIC, ...T3)).toBe(2)
    expect(await lab.run('explain', '--open', '--story', '12.1', ...T3)).toBe(2)
    expect(await lab.run('explain', '--what', 'run', '--epic', EPIC, ...T3)).toBe(2)
    expect(stored(lab)).toHaveLength(1)
  })
  it('DW-4: it prints each explained failure as list does and the number still open; none found is exit 1', async () => {
    const { lab, ids } = await many()
    expect(await lab.run('explain', ids[0], ids[1], ...T3)).toBe(0)
    expect(lab.out).toContain(`${ids[0]} ${T} run 12.1 explained own-tests run (first a.b run) exited 1`)
    expect(lab.out).toContain(`${ids[1]} `)
    expect(lab.out).not.toContain(`${ids[2]} `)
    expect(lab.out).toContain('2 explained, 1 still open')
    expect(await lab.run('explain', '--open', '--what', 'no such text', '--epic', EPIC, ...T3)).toBe(1)
  })
  it('DW-5: report still groups the failures by cause', async () => {
    const { lab, ids } = await many()
    await lab.run('explain', ids[0], ids[2], ...T3)
    expect(await lab.run('report', '--epic', EPIC)).toBe(0)
    const page = readFileSync(join(lab.repo, 'docs', 'epics', EPIC, '_evidence', 'failures.md'), 'utf8')
    expect(page).toContain(`## Cause (2): ${TEXT.cause}`)
    expect(page).toContain('## No cause yet (1)')
  })
})
