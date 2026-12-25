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
import { pathToFileURL } from 'node:url'
import { childEnv } from '../setup/no-real-home.mjs'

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

// ── story 119.8 DW-3: the design attack ──

describe('119.8 DW-3: the design-attack record', () => {
  const ATTACK = 'r000000000001'
  const guarded = () => {
    const lab = new Lab()
    lab.write('.saen/agent-runs.mjs', '// the guard layer\n')
    lab.git('add', '-A')
    lab.git('commit', '-q', '-m', 'guard')
    return lab
  }
  const log = (lab, lines) => {
    const where = join(lab.top, 'docs', 'epics', EPIC, '_evidence')
    mkdirSync(where, { recursive: true })
    writeFileSync(join(where, 'agent-runs.jsonl'), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  }
  const hookLine = (extra = {}) => ({ time: '2026-12-21T10:30:00.000Z', agentId: 'a0001', agentType: 'general-purpose',
    stage: 'design-attack', model: 'claude-fable-5', ...extra })
  const start = (lab) => lab.run('start', '--kind', 'design-attack', '--epic', EPIC, '--commit', lab.head)

  it('start records the kind and prints the Stage: design-attack line the brief must carry (L6), the id last', async () => {
    const lab = new Lab()
    const started = await start(lab)
    expect(started.code, started.err).toBe(0)
    expect(started.out[1]).toMatch(/brief.*`Stage: design-attack`/)
    expect(started.out.at(-1)).toBe(ATTACK)
    expect(lab.lines()[0]).toMatchObject({ op: 'start', kind: 'design-attack', epic: EPIC, commit: lab.head })
  })

  it('finding ids are <story id>-<H|M|L><n> of the epic, or E-<H|M|L><n> (H10)', async () => {
    const lab = new Lab()
    await start(lab)
    for (const bad of ['H1', '7.1-X1', '8.1-H1', '7.1-h1', 'E-H']) {
      const refused = await lab.run('done', '--id', ATTACK, '--findings', `7.1-H1,${bad}`)
      expect(refused.code, bad).toBe(1)
      expect(refused.err).toMatch(/is not a design attack's finding id/)
    }
    const done = await lab.run('done', '--id', ATTACK, '--findings', '7.1-H1,E-M2,7.1a-L3')
    expect(done.code, done.err).toBe(0)
    expect(lab.lines()[1]).toMatchObject({ op: 'done', findings: ['7.1-H1', '7.1a-L3', 'E-M2'], attested: 'self' })
    expect(lab.lines()[1]).not.toHaveProperty('agent')
  })

  it('B-6: with the guard layer, done needs a Fable-tier hook line of stage design-attack at or after start, its agent used once', async () => {
    const lab = guarded()
    await start(lab)
    const refused = async (lines, why) => {
      log(lab, lines)
      const r = await lab.run('done', '--id', ATTACK, '--findings', 'none')
      expect(r.code, JSON.stringify(lines)).toBe(1)
      expect(r.err).toMatch(why)
    }
    await refused([], /no run of stage design-attack/)
    await refused([hookLine({ model: 'claude-sonnet-5' })], /agent a0001 ran on sonnet, not fable/)
    await refused([hookLine({ model: 'claude-opus-5' })], /ran on opus, not fable/)
    await refused([hookLine({ time: '2026-12-21T09:59:59.000Z' })], /no run of stage design-attack/)
    await refused([hookLine({ agentType: 'main' })], /no subagent hook line/)
    await refused([hookLine({ agentId: undefined })], /no subagent hook line/)
    await refused([hookLine({ stage: 'final-review' })], /no run of stage design-attack/)
    log(lab, [hookLine({ model: 'claude-sonnet-5', agentId: 'a0000' }), hookLine()])
    const done = await lab.run('done', '--id', ATTACK, '--findings', 'none')
    expect(done.code, done.err).toBe(0)
    expect(lab.lines()[1]).toMatchObject({ op: 'done', attested: 'token-log', agent: 'a0001' })
    // a second attack with the same agent's line: refused (the id is used once); a new agent: done
    lab.now += HOUR
    await start(lab)
    log(lab, [hookLine({ time: '2026-12-21T11:30:00.000Z' })])
    const again = await lab.run('done', '--id', 'r000000000002', '--findings', 'none')
    expect(again.code).toBe(1)
    expect(again.err).toMatch(/agent a0001 attested a design attack already/)
    log(lab, [hookLine({ time: '2026-12-21T11:30:00.000Z' }), hookLine({ time: '2026-12-21T11:31:00.000Z', agentId: 'a0002' })])
    expect((await lab.run('done', '--id', 'r000000000002', '--findings', 'none')).code).toBe(0)
    expect(lab.lines().at(-1)).toMatchObject({ agent: 'a0002' })
  })

  it('a default ref\'s kit lock that lists the guard turns the rule on, with no .saen/agent-runs.mjs in the work tree', async () => {
    const lab = new Lab()
    lab.git('checkout', '-q', 'main')
    lab.commit('.saen/process-kit.lock.json', JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.8', layers: ['core', 'guard'], files: {} }))
    lab.git('checkout', '-q', `feature/epic-${EPIC}`)
    await start(lab)
    expect((await lab.run('done', '--id', ATTACK, '--findings', 'none')).err).toMatch(/no run of stage design-attack/)
  })

  it('B-4: fixed binds one commit, only with findings; a second fixed is refused', async () => {
    const lab = new Lab()
    await start(lab)
    await lab.run('done', '--id', ATTACK, '--findings', '7.1-H1')
    const fix = lab.commit('docs/epics/7-demo/README.md', '# epic, fixed\n')
    expect((await lab.run('fixed', '--id', ATTACK, '--commit', fix)).code).toBe(0)
    const later = lab.commit('docs/epics/7-demo/README.md', '# epic, again\n')
    const second = await lab.run('fixed', '--id', ATTACK, '--commit', later)
    expect(second.code).toBe(1)
    expect(second.err).toMatch(/has its one fixed commit already .* a later plan change needs a new design attack/)
    lab.now += HOUR
    await start(lab)
    await lab.run('done', '--id', 'r000000000002', '--findings', 'none')
    const nothing = await lab.run('fixed', '--id', 'r000000000002', '--commit', lab.commit('app.js', 'x\n'))
    expect(nothing.code).toBe(1)
    expect(nothing.err).toMatch(/found nothing: there is no findings commit to bind/)
  })

  it('a design attack\'s findings bind no fix of a final review on the same commit', async () => {
    const lab = new Lab()
    await start(lab)
    await lab.run('done', '--id', ATTACK, '--findings', 'E-H1')
    await lab.run('start', '--epic', EPIC, '--commit', lab.head, '--kind', 'final')
    await lab.run('done', '--id', 'r000000000002', '--findings', 'none')
    const r = await lab.run('fixed', '--id', 'r000000000002', '--commit', lab.commit('app.js', 'x\n'))
    expect(r.code).toBe(1)
    expect(r.err).toMatch(/found nothing/)
  })

  it('isLine: a done line may carry agent, of an agent id shape (and 119.20: the fix-review start and ruling lines)', () => {
    const time = '2026-12-21T10:00:00.000Z'
    const fixStart = { v: 1, time, op: 'start', id: ATTACK, epic: EPIC, kind: 'fix-review', commit: 'a'.repeat(40), base: 'b'.repeat(40) }
    expect(REC.isLine(fixStart)).toBe(true)
    for (const bad of [{ ...fixStart, base: 'x' }, { ...fixStart, kind: 'final' }, (({ base, ...rest }) => rest)(fixStart), { ...fixStart, extra: 1 }]) expect(REC.isLine(bad), JSON.stringify(bad)).toBe(false)
    const ruling = { v: 1, time, op: 'ruling', kind: 'accept-review', epic: EPIC, id: ATTACK, session: '0b5e1d2c-1111-4222-8333-444455556666', offset: 3, hex: 'abcdef01' }
    expect([REC.isLine(ruling), REC.isLine({ ...ruling, kind: 're-review' }), REC.isLine({ ...ruling, offset: -1 }), REC.isLine({ ...ruling, run: 'x' })]).toEqual([true, true, false, false])
  })

  it('isLine: a done line may carry agent, of an agent id shape', () => {
    const line = { v: 1, time: '2026-12-21T10:00:00.000Z', op: 'done', id: ATTACK, findings: [], attested: 'token-log' }
    expect(REC.isLine({ ...line, agent: 'a0001' })).toBe(true)
    expect(REC.isLine({ ...line, agent: '' })).toBe(false)
    expect(REC.isLine({ ...line, agent: 'a b' })).toBe(false)
    expect(REC.isLine({ v: 1, time: line.time, op: 'start', id: ATTACK, epic: EPIC, kind: 'design-attack', commit: 'a'.repeat(40) })).toBe(true)
  })
})

// ── story 119.20 DW-3, DW-4, DW-5: the fix-review record and the model tiers ──

describe('119.20: the fix-review record (DW-3, DW-4) and the tiers a review\'s hook lines keep (DW-5)', () => {
  const s12 = (sha) => sha.slice(0, 12)
  const SESSION = '0b5e1d2c-1111-4222-8333-444455556666'
  const today = () => new Date().toISOString().slice(0, 10)
  /** A lab under the 1.9.8 rules (main's kit lock 1.9.8, riskyPaths src/api/**, a Ready record), merged into the
   * branch; the guard layer on unless `guard` is false. lab.final is HEAD. */
  const adopted = ({ guard = true } = {}) => {
    const lab = new Lab()
    lab.home = join(lab.dir, 'home')
    lab.git('checkout', '-q', 'main')
    lab.write('.saen/process-kit.lock.json', JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.8', layers: ['core'], files: {} }))
    lab.write('.saen/process.json', JSON.stringify({ layers: ['core'], riskyPaths: { 'untrusted input': ['src/api/**'] } }))
    lab.write(`docs/epics/${EPIC}/README.md`, `# epic\n\n## Approvals\n\n- **Ready to implement**: ${today()}, the owner: "yes"\n`)
    lab.commit('src/api/form.mjs', 'export const one = 1\n')
    lab.git('checkout', '-q', `feature/epic-${EPIC}`)
    lab.git('merge', '-q', '--no-ff', 'main', '-m', 'merge main')
    if (guard) lab.commit('.saen/agent-runs.mjs', '// the guard layer\n')
    lab.final = lab.git('rev-parse', 'HEAD')
    return lab
  }
  const log = (lab, lines) => {
    const where = join(lab.top, 'docs', 'epics', EPIC, '_evidence')
    mkdirSync(where, { recursive: true })
    writeFileSync(join(where, 'agent-runs.jsonl'), `${lines.map((line) => JSON.stringify(line)).join('\n')}\n`)
  }
  const hook = (extra = {}) => ({ time: new Date(Date.now() + 60_000).toISOString(), agentId: 'a0001', agentType: 'sl-reviewer', stage: 'fix-review',
    model: 'claude-fable-5', models: ['claude-fable-5'], ...extra })
  /** An owner message of this repo's session, typed now. */
  const said = (lab, text) => {
    const folder = join(lab.home, '.claude', 'projects', lab.top.replace(/[^A-Za-z0-9]/g, '-'))
    mkdirSync(folder, { recursive: true })
    const path = join(folder, `${SESSION}.jsonl`)
    writeFileSync(path, `${JSON.stringify({ type: 'user', origin: { kind: 'human' }, timestamp: new Date(Date.now() - 60_000).toISOString(), message: { content: text } })}\n`, { flag: 'a' })
  }
  const run = (lab, ...args) => {
    lab.now = Date.now()
    let [out, err] = ['', '']
    return REC.main(args, { ...lab.system, home: () => lab.home, out: (t) => (out += t), err: (t) => (err += t) })
      .then((code) => ({ code, out: out.split('\n').filter(Boolean), err }))
  }
  /** A done final review of lab.final, attested by an Opus hook line; its id. */
  const finalDone = async (lab) => {
    const started = await run(lab, 'start', '--epic', EPIC, '--commit', lab.final, '--kind', 'final')
    log(lab, [hook({ agentId: 'f0001', stage: 'final-review', model: 'claude-opus-5', models: ['claude-opus-5'] })])
    const done = await run(lab, 'done', '--id', started.out.at(-1), '--findings', 'none')
    expect(done.code, done.err).toBe(0)
    return started.out.at(-1)
  }
  /** A fix commit adding `n` request lines under src/api/, and a fix-review started on it: { id, commit, started }. */
  const fixStart = async (lab, n = 2) => {
    const commit = lab.commit('src/api/form.mjs', `export const one = 1\n${Array.from({ length: n }, (_, i) => `const b${i} = request.body[${i}]`).join('\n')}\n`)
    const started = await run(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', commit)
    return { id: started.out.at(-1), commit, started }
  }

  it('DW-3: start names the sl-reviewer brief with Stage: fix-review, the range and the paths; the start line carries the base', async () => {
    const lab = adopted()
    await finalDone(lab)
    const { id, commit, started } = await fixStart(lab)
    expect(started.code, started.err).toBe(0)
    expect(started.out[0]).toBe(`started: fix-review of ${EPIC} on ${s12(commit)}; when it ends: node .saen/review-record.mjs done --id ${id} --findings <ids|none>`)
    expect(started.out[1]).toContain('the brief goes to an sl-reviewer agent and carries the line `Stage: fix-review`')
    expect(started.out[1]).toContain(`it reviews only the new lines of ${s12(lab.final)}..${s12(commit)} in: src/api/form.mjs (2); finding ids are F-<H|M|L><n>`)
    expect(lab.lines().at(-1)).toMatchObject({ op: 'start', id, epic: EPIC, kind: 'fix-review', commit, base: lab.final })
    expect((await run(lab, 'status')).out).toContain(`${id} fix-review ${EPIC} ${s12(commit)} open since ${lab.lines().at(-1).time}`)
  })

  it('B-6: a --base that no done final or security review has, or that is not an ancestor of --commit: refused; --base is for fix-review only', async () => {
    const lab = adopted()
    const { commit } = await fixStart(lab)
    let r = await run(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', commit)
    expect([r.code, r.err]).toEqual([1, expect.stringMatching(/--base [0-9a-f]{12} is the commit of no done final or security review of 7-demo/)])
    await finalDone(lab)
    r = await run(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', commit, '--commit', commit)
    expect(r.err).toMatch(/is the commit of no done final or security review/)
    r = await run(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', lab.final)
    expect(r.err).toMatch(/is not an ancestor of/)
    expect((await run(lab, 'start', '--kind', 'final', '--epic', EPIC, '--base', lab.final, '--commit', commit)).code).toBe(2)
    expect((await run(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--commit', commit)).code).toBe(2)
  })

  it('B-3: one fix-review per epic and base: a second start is refused, and passes once with an owner ruling holding re-review', async () => {
    const lab = adopted()
    await finalDone(lab)
    const first = await fixStart(lab)
    expect(first.started.code, first.started.err).toBe(0)
    const again = await run(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', first.commit)
    expect(again.code).toBe(1)
    expect(again.err).toMatch(/has a fix-review of the final review on [0-9a-f]{12} already \(r\d{12}\): one per review; a second needs an owner ruling holding "re-review"/)
    said(lab, 'yes, do a re-review of the new form lines after that fix')
    const noWord = await run(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', first.commit, '--owner-ruling', 'the new form lines after that fix')
    expect(noWord.err).toMatch(/the quote does not hold "re-review"/)
    const ruled = await run(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', first.commit, '--owner-ruling', 'do a re-review of the new form lines')
    expect(ruled.code, ruled.err).toBe(0)
    expect(lab.lines().filter((one) => one.op === 'ruling')).toEqual([expect.objectContaining({ kind: 're-review', epic: EPIC, id: ruled.out.at(-1), session: SESSION })])
    const reused = await run(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', first.commit, '--owner-ruling', 'do a re-review of the new form lines')
    expect(reused.err).toMatch(/that owner message was used already/)
  })

  it('DW-4, B-2: done needs an sl-reviewer hook line of stage fix-review on Fable, model and models; its agent used once', async () => {
    const lab = adopted()
    await finalDone(lab)
    const { id } = await fixStart(lab)
    const refused = async (lines, why) => {
      log(lab, lines)
      const r = await run(lab, 'done', '--id', id, '--findings', 'none')
      expect([r.code, JSON.stringify(lines)]).toEqual([1, JSON.stringify(lines)])
      expect(r.err).toMatch(why)
    }
    await refused([], /no run of stage fix-review/)
    await refused([hook({ models: ['claude-fable-5', 'claude-sonnet-5'] })], /ran partly on claude-sonnet-5 \(sonnet\), below fable/)
    await refused([hook({ model: 'claude-opus-5', models: ['claude-opus-5'] })], /ran partly on claude-opus-5 \(opus\), below fable/)
    await refused([hook({ agentType: 'general-purpose' })], /no sl-reviewer hook line/)
    await refused([hook({ time: '2026-01-01T00:00:00.000Z' })], /no run of stage fix-review/)
    expect((await run(lab, 'done', '--id', id, '--findings', 'H1')).err).toMatch(/H1 is not a fix-review's finding id: F-<H\|M\|L><n>/)
    log(lab, [hook()])
    const done = await run(lab, 'done', '--id', id, '--findings', 'F-M2,F-H1')
    expect(done.code, done.err).toBe(0)
    expect(lab.lines().at(-1)).toMatchObject({ op: 'done', id, findings: ['F-H1', 'F-M2'], attested: 'token-log', agent: 'a0001' })
    // the same agent's line attests no second review: a design attack started now refuses it
    const attack = await run(lab, 'start', '--kind', 'design-attack', '--epic', EPIC, '--commit', lab.final)
    log(lab, [hook({ stage: 'design-attack' })])
    expect((await run(lab, 'done', '--id', attack.out.at(-1), '--findings', 'none')).err).toMatch(/agent a0001 attested a design attack already/)
  })

  it('B-9: done --findings none, then fixed with 40 untrusted lines: refused; with findings: one fixed, a second refused', async () => {
    const lab = adopted({ guard: false })
    await run(lab, 'start', '--epic', EPIC, '--commit', lab.final, '--kind', 'final')
    await run(lab, 'done', '--id', 'r000000000001', '--findings', 'none')
    const { id } = await fixStart(lab)
    await run(lab, 'done', '--id', id, '--findings', 'none')
    const forty = lab.commit('src/api/form.mjs', `${Array.from({ length: 40 }, (_, i) => `const q${i} = request.query[${i}]`).join('\n')}\n`)
    const r = await run(lab, 'fixed', '--id', id, '--commit', forty)
    expect([r.code, r.err]).toEqual([1, expect.stringMatching(/fix-review r\d{12} found nothing: there is no findings commit to bind/)])
    const second = await fixStart(lab, 3) // a new pass, its own review (refused: one per base), so the ruling way is shown in B-3
    expect(second.started.code).toBe(1)
  })

  it('B-9: a fix-review with findings binds one fixed commit; a second is refused', async () => {
    const lab = adopted({ guard: false })
    await run(lab, 'start', '--epic', EPIC, '--commit', lab.final, '--kind', 'final')
    await run(lab, 'done', '--id', 'r000000000001', '--findings', 'none')
    const { id } = await fixStart(lab)
    expect((await run(lab, 'done', '--id', id, '--findings', 'F-H1')).code).toBe(0)
    const fix = lab.commit('src/api/form.mjs', 'export const fixed = 1\n')
    expect((await run(lab, 'fixed', '--id', id, '--commit', fix)).code).toBe(0)
    const r = await run(lab, 'fixed', '--id', id, '--commit', lab.commit('app.js', 'later\n'))
    expect(r.err).toMatch(/fix-review r\d{12} has its one fixed commit already .*: a later fix needs a new fix-review/)
  })

  it('DW-5, B-11: under rules198 a final review\'s hook line with no models, modelsMore or a model below its tier: refused; an owner ruling accepts it once', async () => {
    const lab = adopted()
    const started = await run(lab, 'start', '--epic', EPIC, '--commit', lab.final, '--kind', 'final')
    const id = started.out.at(-1)
    const refused = async (line, why) => {
      log(lab, [line])
      const r = await run(lab, 'done', '--id', id, '--findings', 'none')
      expect(r.code).toBe(1)
      expect(r.err).toMatch(why)
    }
    const final = (extra) => hook({ stage: 'final-review', model: 'claude-opus-5', models: ['claude-opus-5'], ...extra })
    await refused(final({ models: undefined }), /the final-review hook line of agent a0001 has no models \(a 1\.9\.7 hook's line\)/)
    await refused(final({ modelsMore: true }), /ran on more than 8 models \(modelsMore\)/)
    await refused(final({ models: ['claude-opus-5', 'claude-sonnet-5'] }), /ran partly on claude-sonnet-5 \(sonnet\), below opus or fable: a review that ran partly below its tier does not count/)
    said(lab, `yes, accept review ${id} as it ran`)
    const wrong = await run(lab, 'done', '--id', id, '--findings', 'none', '--owner-ruling', 'yes, accept review as it ran')
    expect(wrong.err).toMatch(new RegExp(`the quote does not hold "${id}"`))
    const ruled = await run(lab, 'done', '--id', id, '--findings', 'none', '--owner-ruling', `accept review ${id} as it ran`)
    expect(ruled.code, ruled.err).toBe(0)
    expect(lab.lines().filter((one) => one.op === 'ruling')).toEqual([expect.objectContaining({ kind: 'accept-review', id, session: SESSION })])
    expect((await run(lab, 'status')).out).toContain(`ruling: accept-review of review ${id} (${EPIC}), ${lab.lines().find((one) => one.op === 'ruling').time}: owner message at ${lab.lines().find((one) => one.op === 'ruling').offset} of session ${SESSION}`)
    // the same owner message is used once: a security review below its tier is refused with it
    const security = await run(lab, 'start', '--epic', EPIC, '--commit', lab.final, '--kind', 'security')
    log(lab, [hook({ stage: 'security-review', model: 'claude-opus-5', models: ['claude-opus-5'] })])
    const plain = await run(lab, 'done', '--id', security.out.at(-1), '--findings', 'none')
    expect(plain.err).toMatch(/the security-review hook line of agent a0001 ran partly on claude-opus-5 \(opus\), below fable/)
  })

  it('DW-5: under the 1.9.7 rules a final-review hook line with no models still attests (the rule is rules198 only)', async () => {
    const lab = new Lab()
    lab.commit('.saen/agent-runs.mjs', '// the guard layer\n')
    const started = await lab.run('start', '--epic', EPIC, '--commit', lab.head, '--kind', 'final')
    log(lab, [{ time: '2026-12-21T10:30:00.000Z', agentId: 'f1', agentType: 'sl-reviewer', stage: 'final-review', model: 'claude-sonnet-5' }])
    const done = await lab.run('done', '--id', started.out.at(-1), '--findings', 'none')
    expect([done.code, done.err]).toEqual([0, ''])
  })

  /**
   * Live proof row 41: the real command, run from its file as the entry program. `start --kind fix-review` once exited
   * 13 ("unsettled top-level await"): review-fix.mjs import()ed rereview-gate.mjs and full-run-rule.mjs, which imported
   * review-record.mjs back while it waited in its top-level await. The kit reads the session logs from the user
   * record's home (userInfo().homedir), so the child gets a preload pointing it at the lab's temp home ($HOME).
   */
  const cli = (lab, ...args) => {
    const preload = join(lab.dir, 'user-home.mjs')
    writeFileSync(preload, ["import os from 'node:os'", "import { syncBuiltinESMExports } from 'node:module'", 'const home = process.env.HOME',
      'const original = os.userInfo', 'os.userInfo = function userInfo(...a) { return { ...original.apply(this, a), homedir: home } }', 'syncBuiltinESMExports()', ''].join('\n'))
    const env = childEnv({ HOME: lab.home, SAEN_STATE_DIR: lab.state, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' })
    for (const name of Object.keys(env)) if (/^CLAUDE/.test(name)) delete env[name]
    env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim()
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: lab.top, env, encoding: 'utf8', timeout: 60_000 })
    expect(r.stderr, args.join(' ')).not.toContain('unsettled top-level await')
    return { code: r.status, out: r.stdout.split('\n').filter(Boolean), err: r.stderr }
  }

  it('row 41: every start and done kind runs from its file and exits with its documented code', () => {
    const lab = adopted({ guard: false })
    mkdirSync(lab.home, { recursive: true })
    const ok = (r) => (expect([r.code, r.err]).toEqual([0, '']), r.out.at(-1))
    const final = ok(cli(lab, 'start', '--epic', EPIC, '--commit', lab.final, '--kind', 'final'))
    ok(cli(lab, 'done', '--id', final, '--findings', 'none'))
    const commit = lab.commit('src/api/form.mjs', 'export const one = 1\nconst b0 = request.body[0]\n')
    const started = cli(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', commit)
    const fix = ok(started)
    expect(started.out[0]).toBe(`started: fix-review of ${EPIC} on ${s12(commit)}; when it ends: node .saen/review-record.mjs done --id ${fix} --findings <ids|none>`)
    const again = cli(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', commit)
    expect([again.code, again.err]).toEqual([1, expect.stringMatching(/^review-record: refused: .* already \(r[0-9a-f]{12}\): one per review; a second needs an owner ruling holding "re-review"/)])
    said(lab, 'yes, do a re-review of the new form lines after that fix')
    const ruled = ok(cli(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--base', lab.final, '--commit', commit, '--owner-ruling', 'do a re-review of the new form lines'))
    expect(lab.lines().filter((one) => one.op === 'ruling')).toEqual([expect.objectContaining({ kind: 're-review', id: ruled, session: SESSION })])
    ok(cli(lab, 'done', '--id', fix, '--findings', 'F-H1'))
    ok(cli(lab, 'fixed', '--id', fix, '--commit', lab.commit('src/api/form.mjs', 'export const fixed = 1\n')))
    const security = ok(cli(lab, 'start', '--epic', EPIC, '--commit', lab.final, '--kind', 'security'))
    ok(cli(lab, 'done', '--id', security, '--findings', 'none'))
    const attack = ok(cli(lab, 'start', '--kind', 'design-attack', '--epic', EPIC, '--commit', lab.final))
    ok(cli(lab, 'done', '--id', attack, '--findings', 'none'))
    const release = ok(cli(lab, 'start', '--kind', 'release', '--version', '1.9.8', '--commit', lab.final))
    ok(cli(lab, 'done', '--id', release, '--findings', 'none'))
    const status = cli(lab, 'status', '--epic', EPIC)
    expect([status.code, status.out.some((line) => line.startsWith(`${fix} fix-review ${EPIC} ${s12(commit)} done `))]).toEqual([0, true])
    expect(cli(lab, 'done', '--id', 'r000000000999', '--findings', 'none')).toMatchObject({ code: 1, err: expect.stringMatching(/^review-record: refused: there is no review r000000000999/) })
    expect(cli(lab, 'start', '--kind', 'fix-review', '--epic', EPIC, '--commit', commit).code).toBe(2) // no --base
  })

  it('S-L5 / F-L11: under rules198 a design attack\'s hook line with a model below fable in `models` is refused; all fable: done', async () => {
    const lab = adopted()
    const started = await run(lab, 'start', '--kind', 'design-attack', '--epic', EPIC, '--commit', lab.final)
    const id = started.out.at(-1)
    const attack = (extra) => hook({ agentType: 'general-purpose', stage: 'design-attack', ...extra })
    for (const [line, why] of [[attack({ models: ['claude-fable-5', 'claude-sonnet-5'] }), /the design-attack hook line of agent a0001 ran partly on claude-sonnet-5 \(sonnet\), below fable: a design attack that ran partly below its tier does not count; run the attack again on a Fable-tier model/],
      [attack({ models: undefined }), /the design-attack hook line of agent a0001 has no models/]]) {
      log(lab, [line])
      const r = await run(lab, 'done', '--id', id, '--findings', 'none')
      expect([r.code, r.err]).toEqual([1, expect.stringMatching(why)])
    }
    log(lab, [attack({})])
    const done = await run(lab, 'done', '--id', id, '--findings', 'none')
    expect(done.code, done.err).toBe(0)
  })
})
