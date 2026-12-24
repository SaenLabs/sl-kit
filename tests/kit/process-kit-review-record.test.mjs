/**
 * process-kit-review-record.test.mjs — story 118.2: the review records, `kit/core/.saen/review-record.mjs`.
 *
 * Each test has a git repo and a state folder of its own; the script runs in this process through its main, with the
 * repo as the working folder, the clock and the id it is given. One test runs it as a person does, from its file.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'review-record.mjs')
const REC = await import(SCRIPT)
const EPIC = '7-demo'
const HOUR = 60 * 60 * 1000
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

class Lab {
  constructor() {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-review-record-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.top)
    mkdirSync(this.state, { mode: 0o700 })
    chmodSync(this.state, 0o700)
    this.now = Date.parse('2026-12-21T10:00:00.000Z')
    this.ids = 0
    this.git('init', '-q', '-b', 'main')
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.base = this.commit('app.js', 'one\n')
    this.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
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
    return { ...REC.SYSTEM, stateDir: () => this.state, cwd: () => this.top, wall: () => this.now,
      newId: () => `r${String((this.ids += 1)).padStart(12, '0')}` }
  }
  /** main with the output kept: { code, out: [lines], err } */
  async run(...args) {
    let [out, err] = ['', '']
    const code = await REC.main(args, { ...this.system, out: (text) => (out += text), err: (text) => (err += text) })
    return { code, out: out.split('\n').filter(Boolean), err }
  }
  get store() {
    return join(this.state, 'check-records', `${REC.SYSTEM.repo(this.top).repo}.reviews.jsonl`)
  }
  lines() {
    return readFileSync(this.store, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  }
}

describe('DW-1: start, done, fixed and status', () => {
  it('start prints the new id alone as its last line; done, fixed and status record and show the review', async () => {
    const lab = new Lab()
    const started = await lab.run('start', '--epic', EPIC, '--commit', lab.head.slice(0, 12), '--kind', 'final')
    expect(started.code, started.err).toBe(0)
    expect(started.out.at(-1)).toBe('r000000000001')
    expect(started.out[0]).toBe(`started: final review of ${EPIC} on ${lab.head.slice(0, 12)}; when it ends: node .saen/review-record.mjs done --id r000000000001 --findings <ids|none>`)
    lab.now += HOUR
    const done = await lab.run('done', '--id', 'r000000000001', '--findings', 'M2,H1,H1')
    expect(done.code, done.err).toBe(0)
    expect(done.out).toEqual([`done: r000000000001, final review of ${EPIC} on ${lab.head.slice(0, 12)}; findings: H1, M2; self-attested (no guard layer: no token log was read)`])
    const fix = lab.commit('app.js', 'three\n')
    const fixed = await lab.run('fixed', '--id', 'r000000000001', '--commit', fix)
    expect(fixed.code, fixed.err).toBe(0)
    expect(fixed.out).toEqual([`fixed: ${lab.head.slice(0, 12)}..${fix.slice(0, 12)} is bound to review r000000000001`])
    expect(lab.lines().map(({ prev, ...line }) => line)).toEqual([
      { v: 1, time: '2026-12-21T10:00:00.000Z', op: 'start', id: 'r000000000001', epic: EPIC, kind: 'final', commit: lab.head },
      { v: 1, time: '2026-12-21T11:00:00.000Z', op: 'done', id: 'r000000000001', findings: ['H1', 'M2'], attested: 'self' },
      { v: 1, time: '2026-12-21T11:00:00.000Z', op: 'fixed', id: 'r000000000001', commit: fix },
    ])
    const status = await lab.run('status')
    expect(status).toMatchObject({ code: 0, out: [
      `r000000000001 final ${EPIC} ${lab.head.slice(0, 12)} done 2026-12-21T11:00:00.000Z, findings H1, M2, self-attested`,
      `  fix range: ${lab.head.slice(0, 12)}..${fix.slice(0, 12)}`,
    ] })
    expect((await lab.run('status', '--epic', '8-other')).out).toEqual(['no review records'])
  })

  it('done --findings none keeps an empty list; a security review is recorded with its kind', async () => {
    const lab = new Lab()
    await lab.run('start', '--epic', EPIC, '--commit', lab.head, '--kind', 'security')
    expect((await lab.run('done', '--id', 'r000000000001', '--findings', 'none')).out[0]).toMatch(/security review .* findings: none; self-attested/)
    expect(lab.lines()[1]).toMatchObject({ op: 'done', findings: [] })
    expect(lab.lines()[0]).toMatchObject({ op: 'start', kind: 'security' })
  })

  it('refuses (exit 1) what does not fit, and writes nothing for it', async () => {
    const lab = new Lab()
    expect((await lab.run('start', '--epic', EPIC, '--commit', 'abcdef1234', '--kind', 'final'))).toMatchObject({ code: 1 })
    const noFolder = await lab.run('start', '--epic', '9-none', '--commit', lab.head, '--kind', 'final')
    expect(noFolder.code).toBe(1)
    expect(noFolder.err).toMatch(/has no docs\/epics\/9-none/)
    expect((await lab.run('done', '--id', 'r000000000009', '--findings', 'none')).err).toMatch(/there is no review r000000000009/)
    await lab.run('start', '--epic', EPIC, '--commit', lab.head, '--kind', 'final')
    expect((await lab.run('fixed', '--id', 'r000000000001', '--commit', lab.head)).err).toMatch(/is not done/)
    await lab.run('done', '--id', 'r000000000001', '--findings', 'none')
    expect((await lab.run('done', '--id', 'r000000000001', '--findings', 'none')).err).toMatch(/is done already/)
    const before = await lab.run('fixed', '--id', 'r000000000001', '--commit', lab.base)
    expect(before.code).toBe(1)
    expect(before.err).toMatch(/does not come after the review's commit/)
    expect((await lab.run('fixed', '--id', 'r000000000001', '--commit', lab.head)).err).toMatch(/does not come after/)
    expect(lab.lines().map((line) => line.op)).toEqual(['start', 'done'])
  })

  it('final review #5: fixed needs findings or a red full run between the review and the fix', async () => {
    const CR = await import(join(CORE, 'check-records.mjs'))
    const redRun = (commit, what = 'fail') => CR.append({ v: 1, time: new Date(lab.now).toISOString(), kind: 'full-run', story: null,
      epic: EPIC, commit, clean: true, files: [], exit: what === 'fail' ? 1 : 0, signal: null, ranS: 60, lease: null, what,
      argv: 'c'.repeat(64) }, lab.system)
    const lab = new Lab()
    await lab.run('start', '--epic', EPIC, '--commit', lab.head, '--kind', 'final')
    await lab.run('done', '--id', 'r000000000001', '--findings', 'none')
    const fix = lab.commit('app.js', 'any later code\n')
    // no findings, no red run: refused, nothing written
    const none = await lab.run('fixed', '--id', 'r000000000001', '--commit', fix)
    expect(none.code).toBe(1)
    expect(none.err).toMatch(/refused: review r000000000001 found nothing .*no red full run or units part of 7-demo is on a commit from [0-9a-f]{12} to [0-9a-f]{12}: there is nothing to fix/)
    // a red run on an older commit than the review: still refused
    redRun(lab.base)
    expect((await lab.run('fixed', '--id', 'r000000000001', '--commit', fix)).code).toBe(1)
    // a green run between them does not count either
    redRun(lab.head, 'pass')
    expect((await lab.run('fixed', '--id', 'r000000000001', '--commit', fix)).code).toBe(1)
    expect(lab.lines().map((line) => line.op)).toEqual(['start', 'done'])
    // a red (cut) full run on the review's commit: the fix round of that run is bound
    redRun(lab.head, 'cut')
    const bound = await lab.run('fixed', '--id', 'r000000000001', '--commit', fix)
    expect(bound.code, bound.err).toBe(0)
    expect(lab.lines().map((line) => line.op)).toEqual(['start', 'done', 'fixed'])
  })

  it('final review #5 (c): a red units part of the batch check between the review and the fix binds it; a green one does not', async () => {
    const BR = await import(join(CORE, 'batch-records.mjs'))
    const lab = new Lab()
    const units = (commit, exit) => BR.appendPart({ v: 1, time: new Date(lab.now).toISOString(), epic: EPIC, commit, base: lab.base,
      part: 'units', clean: true, exit, signal: null, ranS: 60, command: 'c'.repeat(64), checks: null, scope: 'full' }, lab.system)
    await lab.run('start', '--epic', EPIC, '--commit', lab.head, '--kind', 'final')
    await lab.run('done', '--id', 'r000000000001', '--findings', 'none')
    const fix = lab.commit('app.js', 'the units fix\n')
    units(lab.base, 1) // older than the review
    units(lab.head, 0) // green
    expect((await lab.run('fixed', '--id', 'r000000000001', '--commit', fix)).err).toMatch(/no red full run or units part of 7-demo/)
    units(lab.head, 1) // the red units:1 on the review's commit
    const bound = await lab.run('fixed', '--id', 'r000000000001', '--commit', fix)
    expect(bound.code, bound.err).toBe(0)
  })

  it('bad arguments exit 2 and name no value', async () => {
    const lab = new Lab()
    for (const args of [[], ['start', '--epic', EPIC, '--commit', lab.head], ['start', '--epic', EPIC, '--commit', lab.head, '--kind', 'other'],
      ['done', '--id', 'x', '--findings', 'none'], ['done', '--id', 'r000000000001', '--findings', 'a b'],
      ['fixed', '--id', 'r000000000001', '--commit', 'HEAD'], ['status', '--epic', EPIC, '--epic', EPIC], ['nope']]) {
      const ran = await lab.run(...args)
      expect(ran.code, args.join(' ')).toBe(2)
      expect(ran.err).toMatch(/^review-record: the arguments are missing, unknown or badly shaped\nusage:/)
    }
  })

  it('from its file, as a person runs it: start prints the id last', () => {
    const lab = new Lab()
    const env = { PATH: process.env.PATH, HOME: lab.dir, SAEN_STATE_DIR: lab.state }
    const ran = spawnSync(process.execPath, [SCRIPT, 'start', '--epic', EPIC, '--commit', lab.head, '--kind', 'final'],
      { cwd: lab.top, env, encoding: 'utf8' })
    expect(ran.status, ran.stderr).toBe(0)
    expect(ran.stdout.trim().split('\n').at(-1)).toMatch(REC.ID)
  })
})

describe('DW-7: a start with no done in 3 h is stale', () => {
  it('status says stale; done refuses it; just under 3 h it is still open', async () => {
    const lab = new Lab()
    await lab.run('start', '--epic', EPIC, '--commit', lab.head, '--kind', 'final')
    lab.now += 3 * HOUR
    expect((await lab.run('status')).out[0]).toMatch(/ open since 2026-12-21T10:00:00.000Z$/)
    lab.now += 1
    expect((await lab.run('status')).out[0]).toBe(`r000000000001 final ${EPIC} ${lab.head.slice(0, 12)} stale (started 2026-12-21T10:00:00.000Z, no done in 3 h)`)
    const done = await lab.run('done', '--id', 'r000000000001', '--findings', 'none')
    expect(done.code).toBe(1)
    expect(done.err).toMatch(/is stale: it started 2026-12-21T10:00:00.000Z and had no done within 3 h; start a new one/)
    expect(REC.reviewsOf(REC.readLines(lab.system), lab.now)[0].state).toBe('stale')
  })
})

describe('DW-6: the guard layer: done needs the review agent\'s run in the token log', () => {
  const guarded = () => {
    const lab = new Lab()
    lab.write('.saen/agent-runs.mjs', '// the guard layer\n')
    lab.git('add', '-A')
    lab.git('commit', '-q', '-m', 'guard')
    return lab
  }
  const log = (lab, lines, where = join(lab.top, 'docs', 'epics', EPIC, '_evidence')) => {
    mkdirSync(where, { recursive: true })
    writeFileSync(join(where, 'agent-runs.jsonl'), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  }

  it('no run, a run of another stage, or one before the start: refused; one at or after the start: done, token-log', async () => {
    const lab = guarded()
    await lab.run('start', '--epic', EPIC, '--commit', lab.head, '--kind', 'final')
    const none = await lab.run('done', '--id', 'r000000000001', '--findings', 'none')
    expect(none.code).toBe(1)
    expect(none.err).toMatch(/the guard layer is on, and the token log has no run of stage final-review since review r000000000001 started/)
    log(lab, [{ time: '2026-12-21T09:59:59.000Z', stage: 'final-review' }, { time: '2026-12-21T10:30:00.000Z', stage: 'build' }])
    expect((await lab.run('done', '--id', 'r000000000001', '--findings', 'none')).code).toBe(1)
    log(lab, [{ time: '2026-12-21T10:00:00.000Z', stage: 'final-review' }])
    const done = await lab.run('done', '--id', 'r000000000001', '--findings', 'H1')
    expect(done.code, done.err).toBe(0)
    expect(done.out[0]).toMatch(/; the token log holds its final-review run$/)
    expect(done.out.join('\n')).not.toMatch(/self-attested/)
    expect(lab.lines()[1]).toMatchObject({ op: 'done', attested: 'token-log' })
  })

  it('a security review needs a security-review run; the git common folder\'s log counts too', async () => {
    const lab = guarded()
    await lab.run('start', '--epic', EPIC, '--commit', lab.head, '--kind', 'security')
    log(lab, [{ time: '2026-12-21T10:10:00.000Z', stage: 'final-review' }])
    expect((await lab.run('done', '--id', 'r000000000001', '--findings', 'none')).err).toMatch(/no run of stage security-review/)
    log(lab, [{ time: '2026-12-21T10:10:00.000Z', stage: 'security-review' }], join(lab.top, '.git', 'saen'))
    expect((await lab.run('done', '--id', 'r000000000001', '--findings', 'none')).code).toBe(0)
  })
})

describe('DW-2: a chained store of its own', () => {
  it('<repo id>.reviews.jsonl, 0600, chained; nothing else in the check-record folder; a hand edit breaks it', async () => {
    const lab = new Lab()
    await lab.run('start', '--epic', EPIC, '--commit', lab.head, '--kind', 'final')
    await lab.run('done', '--id', 'r000000000001', '--findings', 'none')
    expect(readdirSync(join(lab.state, 'check-records'))).toEqual([`${REC.SYSTEM.repo(lab.top).repo}.reviews.jsonl`])
    expect(statSync(lab.store).mode & 0o777).toBe(0o600)
    const [first, second] = readFileSync(lab.store, 'utf8').trim().split('\n')
    expect(JSON.parse(first).prev).toBe('0'.repeat(64))
    expect(JSON.parse(second).prev).toBe(sha256(first))
    writeFileSync(lab.store, readFileSync(lab.store, 'utf8').replace('"kind":"final"', '"kind":"security"'))
    const status = await lab.run('status')
    expect(status.code).toBe(1)
    expect(status.err).toMatch(/the review records cannot be read or written: the check records' chain is broken/)
  })

  it('isLine takes exactly the four shapes', () => {
    const time = '2026-12-21T10:00:00.000Z'
    const commit = 'a'.repeat(40)
    const good = [
      { v: 1, time, op: 'start', id: 'r0123456789ab', epic: EPIC, kind: 'final', commit },
      { v: 1, time, op: 'done', id: 'r0123456789ab', findings: ['H1', 'M2'], attested: 'self' },
      { v: 1, time, op: 'fixed', id: 'r0123456789ab', commit },
      { v: 1, time, op: 'no-review', epic: EPIC, commit, run: 'w000000000000-20261221T000000000-00000000', reason: 'a reason of ten' },
    ]
    for (const line of good) expect(REC.isLine(line), JSON.stringify(line)).toBe(true)
    const bad = [{ ...good[0], kind: 'other' }, { ...good[0], extra: 1 }, { ...good[1], findings: ['M2', 'H1'] },
      { ...good[1], attested: 'maybe' }, { ...good[3], reason: 'short' }, { ...good[2], op: 'toString' },
      { ...good[2], op: '__proto__' }, { ...good[0], id: 'x' }, null, []]
    for (const line of bad) expect(REC.isLine(line), JSON.stringify(line)).toBe(false)
  })
})
