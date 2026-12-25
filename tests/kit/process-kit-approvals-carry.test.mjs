/**
 * process-kit-approvals-carry.test.mjs: story 119.19 (kit 1.9.8) DW-1 to DW-5, an owner approval whose session log is on
 * another machine (approvals-carry.mjs, design attack A2-H1, A2-M21, ruling R9). Break-it B-1 to B-4, B-8 to B-10.
 *
 * Each case makes a real git repo in a temporary folder: a kit lock at 1.9.8 on `main` (so rules198 holds), epic
 * `docs/epics/12-demo/` with its records (session S1), two stories and BATCHES.md, and a done design attack. Machine A
 * is a temporary home that holds S1's session log and a state folder of its own; machine B is another temporary home with
 * no log and its own state folder. No test reads or writes the real ~/.claude or ~/.saen-kit, and no terminal is used:
 * `accept` gets its terminal and its answer through the system argument (and once through a pipe, which it refuses).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { childEnv } from '../setup/no-real-home.mjs'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as C from '../../kit/core/.saen/approvals-carry.mjs'
import { planHash, readyLines } from '../../kit/core/.saen/plan-gate.mjs'
import { repoOf } from '../../kit/core/.saen/broker-log.mjs'

const CORE = join(dirname(new URL(import.meta.url).pathname), '..', '..', 'kit', 'core', '.saen')
const S1 = 'dddddddd-0000-4000-8000-000000000001'
const S2 = 'dddddddd-0000-4000-8000-000000000002'
const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const PLAN = 'approve the demo plan'
const READY = 'ready to implement it now'
const CARRIED = `${EPIC}/_evidence/approvals-carried.jsonl`
const ZERO = '0'.repeat(64)
const sha = (text) => createHash('sha256').update(text).digest('hex')

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-carry-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // the review store of the design attack; never the real state folder
const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const r = spawnSync('git', [...who, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
}
function commitAt(root, files, date) {
  put(root, files)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '--allow-empty', '-m', 'change'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })

const TASKS = ['- **T1** the first (~30 min). Files: `src/a.mjs`. Meets: DW-1.', '- **T2** the second (~30 min). Files: `src/b.mjs`. Meets: DW-2.']
const DONE = ['- [ ] **DW-1** one thing works (test: `tests/a.test.mjs`)', '- [ ] **DW-2** two things work (test: `tests/b.test.mjs`)']
const storyText = ({ id = '12.1', done = DONE } = {}) => [
  `# Story ${id}: a`, '', '**Model**: sonnet', '**Risk**: none', '', '## Goal', '', 'Build it.', '', '## Screens and flow', '', 'No UI', '',
  '## Tasks', '', ...TASKS, '', '## Done When', '', ...done, '', '## Break-it list', '', '- [ ] **B-1** a bad input: refused.',
  '- [ ] **B-2** an empty input: refused.', '', '## Files', '', '- Create: `src/a.mjs`', '- Modify: `src/b.mjs`', '',
].join('\n')
const BATCHES = ['# Epic 12: batches', '', '## Contracts fixed by this plan', '', '| Contract | Value | Written by |', '|---|---|---|',
  '| The reader | `read(top)` | 12.1 |', '', '## Limits shared across stories', '', '| Limit | Value | Test |', '|---|---|---|',
  '| A limit | 10 min | `tests/a.test.mjs` |', '', '## Lead rulings', '', '- **R1**: the first ruling.', ''].join('\n')
const readme = ({ plan = PLAN, ready = READY, session = S1 } = {}) => [
  '# Epic 12', '', '## Approvals', '',
  `- **Plan approved**: 2026-12-08, the owner: "${plan}" (session ${session})`,
  '- **UI approved**: not needed: no screens',
  `- **Ready to implement**: 2026-12-08, the owner: "${ready}" (session ${session})`, '',
].join('\n')
const STORY = (id) => `${EPIC}/stories/STORY-${id}-a.md`

const RECORD = join(CORE, 'review-record.mjs')
/** A done design attack on the plan at HEAD, through review-record.mjs's own command (self-attested: no guard layer). */
function attack(root, state = process.env.SAEN_STATE_DIR) {
  const run = (args) => {
    const r = spawnSync(process.execPath, [RECORD, ...args], { cwd: root, encoding: 'utf8', env: { ...ENV, SAEN_STATE_DIR: state } })
    if (r.status !== 0) throw new Error(`review-record ${args.join(' ')}: ${r.stdout}${r.stderr}`)
    return r.stdout.trim().split('\n').at(-1)
  }
  const id = run(['start', '--kind', 'design-attack', '--epic', FOLDER, '--commit', git(root, ['rev-parse', 'HEAD'])])
  run(['done', '--id', id, '--findings', 'none'])
  return id
}

/**
 * One machine: a home (with or without S1's log) and a state folder; `run(script, args, extra)` gives { code, out, err }.
 * `own`: the machine's state folder is SAEN_STATE_DIR while it runs (its review store too, as on a real machine).
 */
function machine(root, own = false) {
  const [home, state] = [temp(), temp()]
  const said = { out: [], err: [] }
  const system = (extra = {}) => ({
    cwd: () => root, home: () => home, stateDir: () => state, env: () => undefined,
    out: (t) => said.out.push(t), err: (t) => said.err.push(t), ...extra,
  })
  const run = async (module, args, extra) => {
    said.out = []
    said.err = []
    const before = process.env.SAEN_STATE_DIR
    if (own) process.env.SAEN_STATE_DIR = state
    let code
    try { code = await module.main(args, system(extra)) } finally { process.env.SAEN_STATE_DIR = before }
    return { code, out: said.out.join(''), err: said.err.join('') }
  }
  const logFile = (id = S1) => join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`)
  const log = (lines, id = S1) => {
    mkdirSync(dirname(logFile(id)), { recursive: true })
    writeFileSync(logFile(id), lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  }
  const check = () => run(A, ['check', EPIC])
  const write = () => run(C, ['write', '--epic', FOLDER])
  const accept = (answer = 'yes', extra = {}) => run(C, ['accept', '--epic', FOLDER], { terminal: () => true, ask: async () => answer, ...extra })
  const accepted = () => {
    const file = join(state, 'check-records', 'approvals-carried', `${repoOf(root).repo}.jsonl`)
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
  }
  return { home, state, system, run, log, logFile, check, write, accept, accepted }
}

/** Epic 12 with its records committed; machine A holds the log of S1 (the Plan answer at 10:01, Ready at 10:03). */
function lab({ kit = '1.9.8', records = readme(), recordAt = null, own = false } = {}) {
  const root = join(temp(), 'repo')
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  commitAt(root, {
    '.saen/process.json': { approvals: { since: '2026-12-01' } },
    '.saen/process-kit.lock.json': { schemaVersion: 1, kitVersion: kit, layers: ['core'], files: {} },
  }, '2026-12-04T12:00:00Z')
  commitAt(root, { [`${EPIC}/README.md`]: recordAt === null ? records : '# Epic 12\n\n## Approvals\n\n', [`${EPIC}/BATCHES.md`]: BATCHES,
    [STORY('12.1')]: storyText(), [STORY('12.2')]: storyText({ id: '12.2' }) }, '2026-12-05T12:00:00Z')
  if (recordAt !== null) commitAt(root, { [`${EPIC}/README.md`]: records }, at(recordAt)) // the records committed after the answers
  const [a, b] = [machine(root, own), machine(root, own)]
  const attackId = attack(root, own ? a.state : undefined) // own: on machine A only
  const answers = [typed(PLAN, 1), typed(READY, 3)]
  a.log(answers)
  const commit = (message = 'carried', date = at(20)) => { git(root, ['add', '-A']); git(root, ['commit', '-q', '-m', message], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date }) }
  const lines = () => readFileSync(join(root, CARRIED), 'utf8').split('\n').filter(Boolean)
  return { root, a, b, answers, commit, lines, attackId, head: () => git(root, ['rev-parse', 'HEAD']) }
}
/** A lab whose carried file machine A wrote and the branch committed. */
async function carried(options) {
  const l = lab(options)
  const w = await l.a.write()
  if (w.code !== 0) throw new Error(`write: ${w.out}${w.err}`)
  l.commit()
  return l
}
/** A chained carried file of `rows` (each a partial line), as a hand or a forged commit would make it. */
function chained(rows) {
  let [prev, text] = [ZERO, '']
  for (const row of rows) {
    const line = { v: 1, time: at(30), epic: FOLDER, record: 'Plan approved', session: S1, offset: 0, at: at(1), quote: PLAN, sha256: sha('x'), plan: ZERO, ...row }
    delete line.prev // prev last, after a Ready line's attack
    const raw = JSON.stringify({ ...line, prev })
    text += `${raw}\n`
    prev = sha(raw)
  }
  return text
}
const carriedLine = (record) => `approvals: ${record}: carried from another machine (written `

describe('DW-1: approvals-carry.mjs write, on the machine that holds the log', () => {
  it('writes one chained line per record whose owner message it found, with its offset, time, quote, sha256 and plan', async () => {
    const l = lab()
    const w = await l.a.write()
    expect(w.code).toBe(0)
    expect(w.out).toContain(`approvals-carry: wrote 2 line(s) to ${CARRIED}; commit it with the epic`)
    const [plan, ready] = l.lines()
    const [p, r] = [JSON.parse(plan), JSON.parse(ready)]
    expect(Object.keys(p)).toEqual(['v', 'time', 'epic', 'record', 'session', 'offset', 'at', 'quote', 'sha256', 'plan', 'prev'])
    const logText = readFileSync(l.a.logFile(), 'utf8')
    expect(p).toMatchObject({ v: 1, epic: FOLDER, record: 'Plan approved', session: S1, offset: 0, at: at(1), quote: PLAN, sha256: sha(PLAN), prev: ZERO })
    expect(r).toMatchObject({ record: 'Ready to implement', offset: logText.indexOf('\n') + 1, at: at(3), quote: READY, sha256: sha(READY), attack: l.attackId, prev: sha(plan) })
    expect(Object.keys(r)).toEqual(['v', 'time', 'epic', 'record', 'session', 'offset', 'at', 'quote', 'sha256', 'plan', 'attack', 'prev']) // R31.4
    expect(p.plan).toBe(planHash(l.root, FOLDER, l.head()))
    expect(C.chainOf(`${plan}\n${ready}\n`).lines).toHaveLength(2)
  })
  it('a record already carried with the same sha256 and plan is not written twice', async () => {
    const l = lab()
    await l.a.write()
    const again = await l.a.write()
    expect([again.code, l.lines()]).toEqual([0, l.lines()])
    expect(again.out).toContain('approvals-carry: nothing new to carry')
    expect(l.lines()).toHaveLength(2)
  })
  it('refused, nothing written: the check refuses here, or the epic is not under rules198', async () => {
    const l = lab()
    const b = await l.b.write() // machine B has no log: the check refuses
    expect(b.code).toBe(1)
    expect(b.out).toContain('approvals-carry: refused: the approvals check refuses this epic here; nothing written')
    expect(existsSync(join(l.root, CARRIED))).toBe(false)
    const old = lab({ kit: '1.9.7' })
    const o = await old.a.write()
    expect([o.code, o.out]).toEqual([1, `approvals-carry: refused: epic ${FOLDER} is not under the 1.9.8 rules, so a carried approval is not read for it; nothing written\n`])
    expect(existsSync(join(old.root, CARRIED))).toBe(false)
  })
  it('A2-M21: a quote over 300 characters is refused naming the record; nothing written', async () => {
    const long = `ready to implement ${'and build every story of the plan '.repeat(9)}`.trim()
    expect([...long].length).toBeGreaterThan(300)
    const l = lab({ records: readme({ ready: long }) })
    l.a.log([typed(PLAN, 1), typed(long, 3)])
    expect((await l.a.check()).code).toBe(0) // the record itself is good (the README allows 500)
    const w = await l.a.write()
    expect([w.code, w.out]).toEqual([1, "approvals-carry: refused: the Ready to implement quote is over 300 characters: shorten the README quote, the owner's words still fitting; nothing written\n"])
    expect(existsSync(join(l.root, CARRIED))).toBe(false)
  })
  it('the arguments: a verb, --epic and a folder name only', async () => {
    const l = lab()
    for (const args of [[], ['write'], ['write', '--epic'], ['take', '--epic', FOLDER], ['write', '--epic', '../x'], ['write', '--epic', '99-none']]) {
      expect((await l.a.run(C, args)).code, args.join(' ')).toBe(2)
    }
  })
})

describe('DW-2: approvals-carry.mjs accept, by the owner in a terminal outside Claude', () => {
  it('prints each committed carried line not yet accepted and the question; only yes writes the accept lines (0600, a file)', async () => {
    const l = await carried()
    let asked = ''
    const r = await l.b.accept('yes', { ask: async (q) => { asked = q; return 'yes' } })
    expect(r.code).toBe(0)
    expect(asked).toBe(`type yes to accept these 2 approvals for epic ${FOLDER}: `)
    const plan = JSON.parse(l.lines()[0]).plan
    expect(r.out).toContain(`  Plan approved: at ${at(1)}, "${PLAN}", session ${S1}, plan ${plan.slice(0, 12)}\n`)
    expect(r.out).toContain(`  Ready to implement: at ${at(3)}, "${READY}", session ${S1}, plan ${plan.slice(0, 12)}\n`)
    const got = l.b.accepted()
    expect(got.map((one) => Object.keys(one))).toEqual([['v', 'time', 'epic', 'record', 'sha256', 'plan', 'line'], ['v', 'time', 'epic', 'record', 'sha256', 'plan', 'line']])
    expect(got.map(({ record, sha256, line }) => [record, sha256, line])).toEqual([['Plan approved', sha(PLAN), sha(l.lines()[0])], ['Ready to implement', sha(READY), sha(l.lines()[1])]]) // S-M1
    const file = join(l.b.state, 'check-records', 'approvals-carried', `${repoOf(l.root).repo}.jsonl`) // S-H1: inside check-records/
    const stat = lstatSync(file)
    expect([stat.isFile(), stat.mode & 0o777]).toEqual([true, 0o600])
    const again = await l.b.accept()
    expect([again.code, again.out]).toEqual([0, `approvals-carry: nothing to accept for epic ${FOLDER}\n`])
  })
  it('B-8: refused, nothing written, with CLAUDECODE or CLAUDE_CODE_SESSION_ID set, with no terminal, or any answer but yes', async () => {
    const l = await carried()
    const envs = [{ CLAUDECODE: '1' }, { CLAUDE_CODE_SESSION_ID: S2 }, { CLAUDECODE: '' }]
    for (const env of envs) {
      const r = await l.b.accept('yes', { env: (name) => env[name] })
      expect([r.code, r.out]).toEqual([1, 'approvals-carry: refused: accept is for the owner in a terminal, not a Claude Code session; nothing written\n'])
    }
    const pipe = await l.b.accept('yes', { terminal: () => false })
    expect([pipe.code, pipe.out]).toEqual([1, 'approvals-carry: refused: accept needs a terminal to ask the owner; nothing written\n'])
    for (const answer of ['y', 'YES', 'yes ', ' yes', 'yes please', '']) {
      const r = await l.b.accept(answer)
      expect(r.code, JSON.stringify(answer)).toBe(1)
      expect(r.out).toContain('approvals-carry: refused: the answer was not yes; nothing written\n')
    }
    expect(l.b.accepted()).toEqual([])
  })
  it('B-8: the real command with stdin from a pipe holding yes, or with CLAUDECODE=1: refused, nothing written', async () => {
    const l = await carried()
    const script = join(CORE, 'approvals-carry.mjs')
    const env = { PATH: process.env.PATH, HOME: l.b.home, SAEN_STATE_DIR: l.b.state, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
    const piped = spawnSync(process.execPath, [script, 'accept', '--epic', FOLDER], { cwd: l.root, env, input: 'yes\n', encoding: 'utf8' })
    expect([piped.status, piped.stdout]).toEqual([1, 'approvals-carry: refused: accept needs a terminal to ask the owner; nothing written\n'])
    const inClaude = spawnSync(process.execPath, [script, 'accept', '--epic', FOLDER], { cwd: l.root, env: { ...env, CLAUDECODE: '1' }, input: 'yes\n', encoding: 'utf8' })
    expect([inClaude.status, inClaude.stdout]).toEqual([1, 'approvals-carry: refused: accept is for the owner in a terminal, not a Claude Code session; nothing written\n'])
    expect(existsSync(join(l.b.state, 'check-records', 'approvals-carried'))).toBe(false)
    expect(existsSync(join(l.b.state, 'approvals-carried'))).toBe(false)
  })
})

describe('DW-3: on the reading machine, a carried record counts once accepted', () => {
  it('refused before accept (naming accept), approved after, printing carried on every run', async () => {
    const l = await carried()
    const before = await l.b.check()
    expect(before.code).toBe(1)
    expect(before.out).toContain(`approvals: Plan approved: carried from another machine and not accepted here: the owner runs node .saen/approvals-carry.mjs accept --epic ${FOLDER} in a terminal outside Claude`)
    await l.b.accept()
    for (let run = 0; run < 2; run++) {
      const r = await l.b.check()
      expect([r.code, r.out]).toEqual([0, 'approvals: approved\n'])
      expect(r.err).toContain(carriedLine('Plan approved'))
      expect(r.err).toMatch(/approvals: Ready to implement: carried from another machine \(written \S+Z, accepted \S+Z\)\n/)
    }
  })
  it('1.9.7: the same lab with no carried file prints no owner message found (the record names a log not here)', async () => {
    const l = lab()
    const r = await l.b.check()
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/not found/)
    expect(r.out).not.toContain('carried')
  })
  it('B-1: a line whose quote was changed by hand and committed breaks the chain; the last line changed counts for nothing', async () => {
    const l = await carried()
    await l.b.accept()
    const [plan, ready] = l.lines()
    put(l.root, { [CARRIED]: `${plan.replace(PLAN, 'approve the other plan')}\n${ready}\n` })
    l.commit('edit')
    const r = await l.b.check()
    expect(r.code).toBe(1)
    expect(r.out).toContain(`approvals: Plan approved: the carried approvals file (${CARRIED} at ${l.head().slice(0, 12)}) has a broken chain at line 2; nothing in it counts`)
    put(l.root, { [CARRIED]: `${plan}\n${ready.replace(READY, 'ready to implement all of it')}\n` })
    l.commit('edit the last line')
    const last = await l.b.check()
    expect(last.code).toBe(1)
    expect(last.out).toContain(`approvals: the owner's words were not checked (session ${S1}: not found)`)
    expect(last.err).not.toContain(carriedLine('Ready to implement'))
  })
  it('B-2: a carried file in the work tree only, not committed, is not read', async () => {
    const l = lab()
    await l.a.write() // not committed
    const r = await l.b.accept()
    expect([r.code, r.out]).toEqual([0, `approvals-carry: nothing to accept for epic ${FOLDER}\n`])
    const c = await l.b.check()
    expect(c.code).toBe(1)
    expect(c.out).not.toContain('carried')
  })
  it('B-3: a carried line of another epic or of another session is not used for this record', async () => {
    for (const row of [{ epic: '13-other' }, { session: S2 }]) {
      const l = lab()
      put(l.root, { [CARRIED]: chained([{ plan: planHash(l.root, FOLDER, l.head()), sha256: sha(PLAN), ...row }]) })
      l.commit()
      await l.b.accept()
      const r = await l.b.check()
      expect(r.code, JSON.stringify(row)).toBe(1)
      expect(r.err, JSON.stringify(row)).not.toContain('carried from another machine (')
    }
  })
  it('B-4: the session log on this machine refuses the record and an accepted carried line says yes: refused (the log wins)', async () => {
    const l = await carried()
    await l.b.accept()
    l.b.log([typed('wait, no plan yet', 1), typed('stop, not ready to implement', 3)]) // B now holds a log of S1
    const r = await l.b.check()
    expect(r.code).toBe(1)
    expect(r.out).toContain('approvals: Plan approved: words not found in an owner message of session')
    expect(r.err).not.toContain('carried from another machine')
  })
  it('B-8: a made-up session in the README and a self-built chained line, committed, with no accept line: not counted', async () => {
    const l = lab({ records: readme({ session: S2 }) })
    const plan = planHash(l.root, FOLDER, l.head())
    put(l.root, { [CARRIED]: chained([{ session: S2, plan }, { session: S2, plan, record: 'Ready to implement', quote: READY, at: at(3), offset: 99, attack: 'r0123456789ab' }]) })
    l.commit()
    const r = await l.b.check()
    expect(r.code).toBe(1)
    expect(r.out).toContain('approvals: Plan approved: carried from another machine and not accepted here')
  })
  it('B-9: an accepted carried Ready record, then a story\'s Done When edited and committed: the approved-spec rule refuses it', async () => {
    const l = await carried()
    await l.b.accept()
    expect((await l.b.check()).code).toBe(0)
    put(l.root, { [STORY('12.1')]: storyText({ done: [...DONE, '- [ ] **DW-3** three (test: `tests/c.test.mjs`)'] }) })
    l.commit('a story edit', at(25))
    const r = await l.b.check()
    expect(r.code).toBe(1)
    expect(r.out).toContain('story 12.1: a line of "## Done When" was added after Ready: "- [ ] **DW-3** three')
  })
  it('B-9: a new Ready line committed with a plan change: the carried Plan line is for another plan, not counted', async () => {
    const m = await carried({ recordAt: 4 }) // the records are committed at 10:04, after the plan
    put(m.root, { [STORY('12.1')]: storyText({ done: [...DONE, '- [ ] **DW-3** three (test: `tests/c.test.mjs`)'] }) })
    put(m.root, { [`${EPIC}/README.md`]: readme({ ready: 'ready to implement the new plan' }) })
    m.commit('a new plan and a new Ready line', at(25))
    await m.b.accept()
    const r = await m.b.check()
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/approvals: the Plan record: carried from another machine for another plan \(plan [0-9a-f]{12} there, [0-9a-f]{12} at [0-9a-f]{12}\); ask the owner again/)
  })
  it('F-H3: a line added to BATCHES.md after the Ready record keeps the carried approvals counted (the plan at the Ready record\'s first commit)', async () => {
    const l = await carried()
    await l.b.accept()
    expect((await l.b.check()).code).toBe(0)
    put(l.root, { [`${EPIC}/BATCHES.md`]: BATCHES.replace('- **R1**: the first ruling.', '- **R1**: the first ruling.\n- **R2**: a lead ruling after Ready.') })
    l.commit('a ruling', at(25))
    const r = await l.b.check()
    expect([r.code, r.out]).toEqual([0, 'approvals: approved\n'])
    expect(r.err).toContain(carriedLine('Plan approved'))
  })
  it('S-M1: an accept binds the raw carried line: the same epic, record, sha256 and plan in a rewritten line is not accepted', async () => {
    const l = await carried()
    await l.b.accept()
    expect((await l.b.check()).code).toBe(0)
    const rows = l.lines().map((raw) => JSON.parse(raw))
    let [prev, text] = [ZERO, '']
    for (const row of rows) {
      const raw = JSON.stringify({ ...row, time: at(40), offset: row.offset + 1, prev }) // re-chained: the chain is intact
      text += `${raw}\n`
      prev = sha(raw)
    }
    put(l.root, { [CARRIED]: text })
    l.commit('rewritten', at(41))
    const r = await l.b.check()
    expect(r.code).toBe(1)
    expect(r.out).toContain(`approvals: Plan approved: carried from another machine and not accepted here: the owner runs node .saen/approvals-carry.mjs accept --epic ${FOLDER}`)
  })
  it('B-10: a carried line whose at is older than the epic folder\'s first commit does not count; one off its record date neither', async () => {
    for (const [when, want] of [['2026-12-05T11:00:00.000Z', "the carried owner message is older than the epic folder's first commit"],
      ['2026-12-10T10:00:00.000Z', "is not within a day of the record's date 2026-12-08"]]) {
      const l = lab()
      put(l.root, { [CARRIED]: chained([{ at: when, plan: planHash(l.root, FOLDER, l.head()), sha256: sha(PLAN) }]) })
      l.commit('carried', '2026-12-05T12:00:00Z') // the same plan: the carried file is outside the plan hash
      await l.b.accept()
      const r = await l.b.check()
      expect(r.code, when).toBe(1)
      expect(r.out, when).toContain(want)
    }
  })
  it('119.9: a carried Ready answer older than the earlier Ready record\'s first commit does not move the approved plan', async () => {
    const l = await carried({ recordAt: 4 })
    await l.b.accept()
    expect((await l.b.check()).code).toBe(0)
    // a new Ready line with words the owner typed at 10:02, before the first Ready record (committed at 10:04), forged
    put(l.root, { [`${EPIC}/README.md`]: readme({ ready: 'ready to implement the demo' }) })
    l.commit('a new Ready line', at(26))
    const plan = planHash(l.root, FOLDER, l.head())
    const text = readFileSync(join(l.root, CARRIED), 'utf8')
    const prev = sha(text.trim().split('\n').at(-1))
    const raw = JSON.stringify({ v: 1, time: at(27), epic: FOLDER, record: 'Ready to implement', session: S1, offset: 500, at: at(2),
      quote: 'ready to implement the demo', sha256: sha('ready to implement the demo'), plan, attack: JSON.parse(text.trim().split('\n').at(-1)).attack, prev })
    put(l.root, { [CARRIED]: `${text}${raw}\n` })
    l.commit('carried again', at(27))
    await l.b.accept()
    const r = await l.b.check()
    expect(r.code).toBe(1)
    expect(r.out).toContain('approvals: Plan approved: the Ready record changed after an earlier Ready record, but the owner answer its words are in is older than that record')
  })
  it('an epic not under rules198 never reads the carried file', async () => {
    const l = lab({ kit: '1.9.7' })
    put(l.root, { [CARRIED]: chained([{ plan: planHash(l.root, FOLDER, l.head()), sha256: sha(PLAN) }]) })
    l.commit()
    await l.b.accept()
    expect(l.b.accepted()).toHaveLength(1)
    const r = await l.b.check()
    expect(r.code).toBe(1)
    expect(r.out).not.toContain('carried')
    expect(r.err).not.toContain('carried')
  })
})

describe('R31.4: the design attack of the Ready plan, carried with the Ready record', () => {
  it('machine B has no design attack: after accept, the carried attack covers the Ready plan, and the gate says so', async () => {
    const l = await carried({ own: true })
    expect(JSON.parse(l.lines()[1]).attack).toBe(l.attackId)
    const before = await l.b.check()
    expect(before.code).toBe(1)
    await l.b.accept()
    const said = []
    const write = process.stderr.write
    process.stderr.write = (text, ...rest) => (said.push(String(text)), typeof rest.at(-1) === 'function' && rest.at(-1)(), true) // the Ready gate's note
    let r
    try { r = await l.b.check() } finally { process.stderr.write = write }
    expect([r.code, r.out]).toEqual([0, expect.stringContaining('approved')])
    expect(said.join('')).toContain(`plan: design attack ${l.attackId} carried from another machine (accepted `)
  })
  it('only that plan: a plan changed after it has no done design attack on machine B', async () => {
    const l = await carried({ own: true })
    await l.b.accept()
    const old = l.head()
    const system = { stateDir: () => l.b.state }
    const notes = []
    const carriedReady = { session: S1, quote: READY } // the Ready record counted as carried (approvals.mjs passes it)
    expect(readyLines(l.root, FOLDER, { at: old, system, note: (line) => notes.push(line), carried: carriedReady })).toEqual([])
    expect(notes).toEqual([expect.stringContaining(`plan: design attack ${l.attackId} carried from another machine`)])
    put(l.root, { [`${EPIC}/BATCHES.md`]: BATCHES.replace('- **R1**: the first ruling.', '- **R1**: the first ruling.\n- **R2**: a later ruling.') })
    l.commit('a plan edit', at(25))
    expect(readyLines(l.root, FOLDER, { system, note: () => {}, carried: carriedReady })).toEqual([expect.stringMatching(/^plan: no done design attack on this plan \(node \.saen\/review-record\.mjs start --epic 12-demo/)])
    expect(readyLines(l.root, FOLDER, { at: old, system: { stateDir: () => temp() }, note: () => {}, carried: carriedReady })).toHaveLength(1) // not accepted there: not covered
  })
  it('S-H1: the carried attack stands in only for a Ready record that itself counted as carried', async () => {
    const l = await carried({ own: true })
    await l.b.accept()
    const old = l.head()
    const system = { stateDir: () => l.b.state }
    // the question (ask-guard.mjs) and a Ready record read from a log here pass no carried record: no carried attack
    expect(readyLines(l.root, FOLDER, { at: old, system, note: () => {} })).toEqual([expect.stringMatching(/^plan: no done design attack on this plan/)])
    expect(readyLines(l.root, FOLDER, { at: old, system, note: () => {}, carried: { session: S2, quote: READY } })).toHaveLength(1) // another session
    expect(readyLines(l.root, FOLDER, { at: old, system, note: () => {}, carried: { session: S1, quote: 'another quote' } })).toHaveLength(1)
    l.b.log(l.answers) // machine B now holds the owner's log: its Ready record is read from it, not carried
    const r = await l.b.check()
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/Ready to implement: not counted: the Ready gate at its commit [0-9a-f]{12} has 1 problem\(s\): plan: no done design attack on this plan/)
  })
  it('write is refused on a machine with no done design attack of its own: a Ready record read from its log takes no carried attack (S-H1)', async () => {
    const l = await carried({ own: true })
    await l.b.accept()
    l.b.log(l.answers) // machine B now holds the log too, so it has its own records to carry
    const w = await l.b.write()
    expect(w.code).toBe(1)
    expect(w.out).toMatch(/^approvals-carry: approvals: Ready to implement: not counted: the Ready gate at its commit [0-9a-f]{12} has 1 problem\(s\): plan: no done design attack on this plan \(node \.saen\/review-record\.mjs start --epic 12-demo --commit [0-9a-f]{12} --kind design-attack\)$/m)
    expect(w.out).toContain('approvals-carry: refused: the approvals check refuses this epic here; nothing written\n')
    expect(l.lines()).toHaveLength(2)
  })
})

describe('DW-4: carriedCount', () => {
  it('is the number of records that counted by the carried rule', async () => {
    const l = await carried()
    const system = l.b.system()
    expect(await C.carriedCount(l.root, FOLDER, system)).toBe(0)
    await l.b.accept()
    expect(await C.carriedCount(l.root, FOLDER, system)).toBe(2)
    expect(await C.carriedCount(l.root, FOLDER, l.a.system())).toBe(0) // machine A reads its own log
  })
})

/**
 * The real command as the entry program (live proof row 40): `node .saen/approvals-carry.mjs write` once exited 13,
 * "unsettled top-level await", because approvals.mjs imported approvals-carry.mjs back while it was still the entry.
 * The kit reads the logs from the user record's home (userInfo().homedir), so the child gets a preload that points
 * userInfo().homedir at the machine's temp home (the child's own HOME); no real home is read or written.
 */
function entry(dir, script, args, home, extra = {}) {
  const preload = join(temp(), 'user-home.mjs')
  writeFileSync(preload, [
    "import os from 'node:os'", "import { syncBuiltinESMExports } from 'node:module'", 'const home = process.env.HOME', 'const original = os.userInfo',
    'os.userInfo = function userInfo(...args) { return { ...original.apply(this, args), homedir: home } }', 'syncBuiltinESMExports()', ''].join('\n'))
  const env = childEnv({ HOME: home, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', ...extra })
  for (const name of Object.keys(env)) if (/^CLAUDE/.test(name)) delete env[name]
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(preload).href}`.trim()
  const r = spawnSync(process.execPath, [join(CORE, script), ...args], { cwd: dir, env, encoding: 'utf8', timeout: 60_000 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

describe('the real command as the entry program (live proof row 40)', () => {
  it('node approvals-carry.mjs write --epic <folder>: writes the carried lines and exits 0', () => {
    const l = lab()
    const w = entry(l.root, 'approvals-carry.mjs', ['write', '--epic', FOLDER], l.a.home)
    expect(w.err).not.toContain('unsettled top-level await')
    expect([w.code, w.out]).toEqual([0, expect.stringContaining(`approvals-carry: wrote 2 line(s) to ${CARRIED}; commit it with the epic`)])
    expect(l.lines().map((line) => JSON.parse(line).record)).toEqual(['Plan approved', 'Ready to implement'])
  })
  it('a refusal through the approvals check (machine B, no log): exit 1, its documented line, nothing written', () => {
    const l = lab()
    const w = entry(l.root, 'approvals-carry.mjs', ['write', '--epic', FOLDER], l.b.home)
    expect(w.err).not.toContain('unsettled top-level await')
    expect([w.code, w.out]).toEqual([1, expect.stringContaining('approvals-carry: refused: the approvals check refuses this epic here; nothing written\n')])
    expect(existsSync(join(l.root, CARRIED))).toBe(false)
  })
  it('each of approvals.mjs, approvals-carry.mjs and approvals-transcript.mjs runs as the entry program and settles', async () => {
    const l = await carried()
    const runs = [
      ['approvals.mjs', ['check', EPIC], l.a.home, 0],
      ['approvals-carry.mjs', ['write', '--epic', FOLDER], l.a.home, 0], // nothing new to carry: the check still runs
      ['approvals-carry.mjs', ['take'], l.a.home, 2],
      ['approvals-transcript.mjs', [], l.a.home, 0],
    ]
    for (const [script, args, home, code] of runs) {
      const r = entry(l.root, script, args, home)
      expect([r.code, r.err.includes('unsettled top-level await')], `${script} ${args.join(' ')}: ${r.err}`).toEqual([code, false])
    }
  })
})

describe('DW-5: the key-word refusal names the words that count and that a question-box answer counts', () => {
  it('a Ready answer with no key word', async () => {
    const l = lab()
    l.a.log([typed(PLAN, 1), typed(`${READY}`.replace('ready to implement', 'go ahead and build'), 3)])
    put(l.root, { [`${EPIC}/README.md`]: readme({ ready: 'go ahead and build it now' }) })
    l.commit('words')
    const r = await l.a.check()
    expect(r.out).toContain('approvals: Ready to implement: the owner message holds no "ready to implement", nor does the question it answers; ' +
      'Ready to implement takes "ready to implement" in the owner\'s own message or in the question the owner answered (an answer in the question box counts)')
  })
})
