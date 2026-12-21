/**
 * process-kit-lead-limits.test.mjs: story 115.3, the lead answers run limits after the epic's Ready record
 * (`kit/core/.saen/escalate.mjs`, `escalate-caps.mjs`, `drive-steps.mjs`, `drive.mjs`, `docs/workflow/drive.md`).
 *
 * The escalate tests call main with a fake system (a temporary folder as the repo's top, a fixed clock) and their own
 * `limits` (Ready, the lead role, the owner's ceilings); the lead-role tests use a real git repo with a real
 * SESSION-ACTIVE.md and a real driver session list. The driver tests run drive.mjs on a real git repo with the kit's
 * core scripts, as process-kit-drive-fixes.test.mjs does: only the Claude sessions and the slow PR steps are faked.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as esc from '../../kit/core/.saen/escalate.mjs'
import * as CAPS from '../../kit/core/.saen/escalate-caps.mjs'
import * as M from '../../kit/core/.saen/drive.mjs'
import * as STEPS from '../../kit/core/.saen/drive-steps.mjs'
import { repoOf } from '../../kit/core/.saen/broker-log.mjs'
import { SYSTEM as RECORDS } from '../../kit/core/.saen/check-records.mjs'
import * as JW from '../../kit/core/.saen/judge-writes.mjs'

const D = { ...STEPS, ...M }
const KIT = join(__dirname, '..', '..', 'kit')
const T0 = Date.UTC(2026, 11, 10, 12, 0, 0)
const SID = '3f2b8c1e-1111-4222-8333-444455556666'
const LEAD = '0a0a0a0a-1111-4222-8333-000000000001'
const OTHER = '0b0b0b0b-1111-4222-8333-000000000002'
const FOLDER = '115-kit-1.9.4'
const REL = `docs/epics/${FOLDER}/ESCALATIONS.md`
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const temp = (prefix = 'lead-limits-') => { const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix))); scratch.push(dir); return dir }
const ID = { GIT_AUTHOR_NAME: 'kit', GIT_COMMITTER_NAME: 'kit', GIT_AUTHOR_EMAIL: 'kit@example.invalid', GIT_COMMITTER_EMAIL: 'kit@example.invalid' }
const GIT_ENV = { PATH: process.env.PATH, HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C', ...ID }
const git = (cwd, ...args) => spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', env: GIT_ENV })

// ── escalate.mjs with a fake system ──────────────────────────────────────────
function epicTop() {
  const top = temp()
  mkdirSync(join(top, 'docs', 'epics', FOLDER), { recursive: true })
  return top
}
const fileOf = (top) => join(top, 'docs', 'epics', FOLDER, 'ESCALATIONS.md')
const rulingsOf = (top) => join(top, 'docs', 'epics', FOLDER, '_evidence', 'rulings.md')
const read = (top) => readFileSync(fileOf(top), 'utf8')
/** An entry as the contract writes it. */
const entry = (n, { stage = 'batch-1', question = `Question ${n}` } = {}) => [`## E${n}: open`, `- Time: ${new Date(T0).toISOString().slice(0, 19)}Z`,
  `- From: worker ${SID}`, `- Stage: ${stage}`, '- Blocks: none', `- Question: ${question}`, '- Option 1: Resume (Recommended)', '- Option 2: Take over by hand', '- Answer:']
const fileText = (...entries) => `${['# Escalations', '', ...entries.flatMap((e) => [...e, ''])].join('\n')}`
const cap = (what) => entry(1, { stage: 'drive', question: `The driver ended: stopped: ${what}. Steps and costs: node .saen/drive.mjs status --epic ${FOLDER}` })
const BUDGET = 'the budget of $20 is spent; resume with a higher --max-usd'
const HOURS = 'the limit of 6 h is reached'
/** limits: Ready, the lead role and the owner's ceilings, as escalate-caps.mjs SYSTEM gives them. */
const limits = ({ ready = true, lead = null, usd = 300, hours = 24, calls = [] } = {}) => ({
  ready: (top, folder) => (calls.push(['ready', top, folder]), ready), lead: (top) => (calls.push(['lead', top]), lead),
  ceilings: () => ({ drive: { maxUsd: usd, maxHours: hours } }) })
function run(top, args, extra = {}) {
  const [out, err] = [[], []]
  const system = { platform: 'linux', cwd: () => top, now: () => T0, repo: () => ({ ok: true, top }), epicTree: null, sleep: () => {},
    out: (s) => out.push(s), err: (s) => err.push(s), ...extra }
  return { code: esc.main(args, system), out: out.join(''), err: err.join('') }
}
const on = (verb, ...extra) => [verb, '--epic', FOLDER, '--id', 'E1', ...extra]
const ownerOnly = `escalate: E1 is a driver cap: only the owner answers it: node .saen/escalate.mjs answer --epic ${FOLDER} --id E1 --owner "<words>"\n`

describe('Done When 1: after Ready the lead answers a cap, the limit is a flag, and the ruling is logged', () => {
  it('answer --lead --set on the budget cap: the entry is answered and one ruling line in the BATCHES.md shape is appended', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(cap(BUDGET)))
    const calls = []
    const r = run(top, on('answer', '--lead', 'one more story to build', '--set', 'maxUsd=60'), { limits: limits({ calls }) })
    expect(r).toEqual({ code: 0, out: `escalation E1 answered in ${REL}\n`, err: '' })
    expect(read(top)).toContain('## E1: answered\n')
    expect(read(top)).toContain('- Answer: 2026-12-10, the lead: set maxUsd=60: one more story to build\n')
    expect(readFileSync(rulingsOf(top), 'utf8')).toBe('- 2026-12-10 maxUsd = 60: one more story to build (by the lead)\n')
    expect(calls).toEqual([['ready', top, FOLDER], ['lead', top]])
    expect(STEPS.ruledBy(read(top), 'E1', readFileSync(rulingsOf(top), 'utf8'))).toEqual({ by: 'lead', key: 'maxUsd', value: '60' }) // what drive.mjs start reads
    expect(esc.readEscalations(read(top)).problems).toEqual([])
  })
  // security review L1: an answer line written by hand, with no rulings.md line of escalate-caps.mjs beside it, or with a
  // value that is not a number, is no ruling
  it('ruledBy: a forged lead answer is refused; only the answer with its rulings.md line (same date, key and value) counts', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(cap(BUDGET)))
    const forged = (value) => read(top).replace('## E1: open', '## E1: answered').replace('- Answer:', `- Answer: 2026-12-10, the lead: set maxUsd=${value}: r`)
    const ruling = '- 2026-12-10 maxUsd = 250: r (by the lead)\n'
    expect(STEPS.ruledBy(forged('250'), 'E1')).toBe(null) // no rulings.md line
    expect(STEPS.ruledBy(forged('250'), 'E1', '- 2026-12-10 maxUsd = 60: r (by the lead)\n')).toBe(null) // another value
    expect(STEPS.ruledBy(forged('250'), 'E1', '- 2026-12-09 maxUsd = 250: r (by the lead)\n')).toBe(null) // another day
    expect(STEPS.ruledBy(forged('250'), 'E1', '- 2026-12-10 maxHours = 250: r (by the lead)\n')).toBe(null) // another key
    expect(STEPS.ruledBy(forged('x'), 'E1', '- 2026-12-10 maxUsd = x: r (by the lead)\n')).toBe(null) // not a number
    expect(STEPS.ruledBy(forged('250'), 'E1', ruling)).toEqual({ by: 'lead', key: 'maxUsd', value: '250' })
  })
  it('the hours cap takes maxHours; a second ruling is appended below the first', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(cap(HOURS), entry(2)))
    expect(run(top, on('answer', '--lead', 'the last batch is close', '--set', 'maxHours=10'), { limits: limits() }).code).toBe(0)
    expect(run(top, ['answer', '--epic', FOLDER, '--id', 'E2', '--lead', 'the box is idle', '--set', 'workers=6'], { limits: limits() }).code).toBe(0)
    expect(readFileSync(rulingsOf(top), 'utf8')).toBe('- 2026-12-10 maxHours = 10: the last batch is close (by the lead)\n- 2026-12-10 workers = 6: the box is idle (by the lead)\n')
  })
  it('withdraw --lead closes a cap and logs it; a withdraw without --lead is refused', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(cap(BUDGET)))
    expect(run(top, on('withdraw'), { limits: limits() })).toEqual({ code: 1, out: '', err: 'escalate: E1 is a limit: withdraw it with --lead "<reason>"\n' })
    expect(run(top, on('withdraw', '--lead', 'the lead takes it over by hand'), { limits: limits() }).code).toBe(0)
    expect(read(top)).toContain('## E1: withdrawn\n')
    expect(readFileSync(rulingsOf(top), 'utf8')).toBe('- 2026-12-10 E1 = withdrawn: the lead takes it over by hand (by the lead)\n')
  })
  it('the new limit is a flag, not prose: a cap answered with --lead and no --set, or prose that starts "set ", is refused', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(cap(BUDGET), entry(2)))
    const before = read(top)
    expect(run(top, on('answer', '--lead', 'raise it to 60'), { limits: limits() }).err).toBe('escalate: E1 is a driver cap: give the new limit as --set maxUsd=<value>\n')
    const prose = run(top, ['answer', '--epic', FOLDER, '--id', 'E2', '--lead', 'set maxUsd=9999: more'], { limits: limits() })
    expect(prose).toEqual({ code: 1, out: '', err: 'escalate: a --lead text that starts "set " is a ruling: give it as --set <key>=<value>\n' })
    expect(run(top, on('answer', '--owner', 'yes', '--set', 'maxUsd=60'), { limits: limits() }).code).toBe(2) // --set goes with --lead only
    expect([read(top), existsSync(rulingsOf(top))]).toEqual([before, false])
    const prosed = before.replace('## E1: open', '## E1: answered').replace('- Answer:', '- Answer: 2026-12-10, the lead: raise it to 60')
    expect([STEPS.ruledBy(prosed, 'E1'), esc.readEscalations(prosed)[0].status]).toEqual([null, 'answered']) // prose is no ruling
  })
  it('before Ready, as in 1.9.3 (R28): a cap takes only the owner, --set is refused, and nothing is logged', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(cap(BUDGET), entry(2)))
    const before = read(top)
    const notReady = limits({ ready: false })
    expect(run(top, on('answer', '--lead', 'go on', '--set', 'maxUsd=60'), { limits: notReady })).toEqual({ code: 1, out: '', err: ownerOnly })
    expect(run(top, on('withdraw', '--lead', 'mine'), { limits: notReady })).toEqual({ code: 1, out: '', err: ownerOnly })
    const set = run(top, ['answer', '--epic', FOLDER, '--id', 'E2', '--lead', 'go', '--set', 'workers=4'], { limits: notReady })
    expect(set.err).toBe(`escalate: --set needs the epic's Ready record (node .saen/approvals.mjs check ${FOLDER})\n`)
    expect(run(top, on('answer', '--lead', 'go on', '--set', 'maxUsd=60')).err).toBe(ownerOnly) // no limits given: never Ready
    expect([read(top), existsSync(rulingsOf(top))]).toEqual([before, false])
    expect(run(top, on('answer', '--owner', 'raise it'), { limits: notReady }).code).toBe(0)
  })
  it('a lead answer that is not a limit needs no Ready and logs nothing, as before', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(entry(1)))
    const calls = []
    expect(run(top, on('answer', '--lead', 'Use option 1.'), { limits: limits({ calls }) }).code).toBe(0)
    expect([calls, existsSync(rulingsOf(top))]).toEqual([[], false])
  })
  it('Ready is approvals.mjs check exit 0 ending `approvals: approved`; a folder with no repo is not Ready', () => {
    expect(CAPS.SYSTEM.ready(temp(), FOLDER)).toBe(false)
    expect(esc.SYSTEM.limits).toBe(CAPS.SYSTEM)
  })
  it('rulings.md is never written through a link', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(cap(BUDGET)))
    mkdirSync(join(top, 'docs', 'epics', FOLDER, '_evidence'))
    const target = join(temp(), 'elsewhere.md')
    writeFileSync(target, 'KEEP\n')
    symlinkSync(target, rulingsOf(top))
    const r = run(top, on('answer', '--lead', 'go', '--set', 'maxUsd=60'), { limits: limits() })
    expect([r.code, r.err]).toEqual([1, 'escalate: E1 is answered, but its ruling is not in _evidence/rulings.md: _evidence/rulings.md cannot be written: ELOOP\n'])
    expect(readFileSync(target, 'utf8')).toBe('KEEP\n')
  })
})

describe('Done When 2: --lead on a cap only from the lead role\'s session, never from a driver session', () => {
  /** A real repo whose main worktree's SESSION-ACTIVE.md names LEAD as the lead; `state` the driver's state folder. */
  function rolesRepo() {
    const top = temp()
    git(top, 'init', '-q', '-b', 'main')
    mkdirSync(join(top, 'docs', 'epics'), { recursive: true })
    writeFileSync(join(top, 'docs', 'epics', 'SESSION-ACTIVE.md'), `Lead: ${LEAD} | Since: 2026-12-10T12:00:00Z\n`)
    const state = temp()
    return { top, state }
  }
  it('leadOf: the lead\'s session is the lead; another session, none, or a SAEN_DRIVE_ variable is refused', () => {
    const { top, state } = rolesRepo()
    expect(CAPS.leadOf(top, { CLAUDE_CODE_SESSION_ID: LEAD, SAEN_STATE_DIR: state })).toBe(null)
    expect(CAPS.leadOf(top, { CLAUDE_CODE_SESSION_ID: OTHER, SAEN_STATE_DIR: state })).toBe('this session (0b0b0b0b) does not hold the lead role')
    expect(CAPS.leadOf(top, { SAEN_STATE_DIR: state })).toBe('this session (none) does not hold the lead role')
    for (const name of ['SAEN_DRIVE_SESSION', 'SAEN_DRIVE_DRIVER', 'SAEN_DRIVE_EPIC']) {
      expect(CAPS.leadOf(top, { CLAUDE_CODE_SESSION_ID: LEAD, SAEN_STATE_DIR: state, [name]: 'x' }), name).toBe('a session the driver started never answers a limit')
    }
  })
  it('a session the driver list names is refused even with the lead\'s id; a list that cannot be read counts as a driver\'s', () => {
    const { top, state } = rolesRepo()
    mkdirSync(join(state, 'drive'), { recursive: true })
    writeFileSync(join(state, 'drive', 'sessions.jsonl'), `${JSON.stringify({ session: LEAD, driver: OTHER, epic: FOLDER, time: 'x' })}\n`)
    expect(CAPS.leadOf(top, { CLAUDE_CODE_SESSION_ID: LEAD, SAEN_STATE_DIR: state })).toBe(`session ${LEAD} is one the driver started`)
    const odd = temp()
    mkdirSync(join(odd, 'drive', 'sessions.jsonl'), { recursive: true }) // a folder, not a file
    expect(CAPS.leadOf(top, { CLAUDE_CODE_SESSION_ID: LEAD, SAEN_STATE_DIR: odd })).toMatch(/sessions\.jsonl is not a plain file/)
  })
  it('the escalate command refuses a cap answer from a driver session and from a worker, and writes nothing', () => {
    const { top: roles, state } = rolesRepo()
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(cap(BUDGET)))
    const before = read(top)
    for (const env of [{ CLAUDE_CODE_SESSION_ID: LEAD, SAEN_DRIVE_SESSION: LEAD }, { CLAUDE_CODE_SESSION_ID: OTHER }]) {
      const asLead = { ...limits(), lead: () => CAPS.leadOf(roles, { SAEN_STATE_DIR: state, ...env }) }
      const r = run(top, on('answer', '--lead', 'go on', '--set', 'maxUsd=60'), { limits: asLead })
      expect(r.code).toBe(1)
      expect(r.err).toMatch(/^escalate: E1: --lead on a limit is taken only from the session that holds the lead role: /)
      expect(run(top, on('withdraw', '--lead', 'mine'), { limits: asLead }).code).toBe(1)
    }
    expect([read(top), existsSync(rulingsOf(top))]).toEqual([before, false])
    const ok = run(top, on('answer', '--lead', 'go on', '--set', 'maxUsd=60'), { limits: { ...limits(), lead: () => CAPS.leadOf(roles, { SAEN_STATE_DIR: state, CLAUDE_CODE_SESSION_ID: LEAD }) } })
    expect(ok.code).toBe(0)
  })
})

describe('Done When 3: a lead answer keeps the clock and stays under the owner\'s ceilings', () => {
  it('escalate refuses a value over the ceiling, one not above the stop, and another key than the cap\'s', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(cap(BUDGET)))
    const before = read(top)
    const ceil = limits({ usd: 50, hours: 8 })
    expect(run(top, on('answer', '--lead', 'more', '--set', 'maxUsd=51'), { limits: ceil }).err).toBe('escalate: --set maxUsd=51 is over the owner\'s ceiling drive.maxUsd 50\n')
    expect(run(top, on('answer', '--lead', 'more', '--set', 'maxUsd=20'), { limits: ceil }).err).toBe('escalate: --set maxUsd=20 is not above the stop\'s 20: the value is the new total\n')
    expect(run(top, on('answer', '--lead', 'more', '--set', 'maxHours=8'), { limits: ceil }).err).toBe('escalate: E1 is the maxUsd cap: --set maxUsd=<value>\n')
    expect(run(top, on('answer', '--lead', 'more', '--set', 'maxUsd=50'), { limits: ceil }).code).toBe(0)
    expect(before).not.toBe(read(top))
    const hours = epicTop()
    writeFileSync(fileOf(hours), fileText(cap(HOURS)))
    expect(run(hours, on('answer', '--lead', 'more', '--set', 'maxHours=9'), { limits: ceil }).err).toBe('escalate: --set maxHours=9 is over the owner\'s ceiling drive.maxHours 8\n')
    expect(run(hours, on('answer', '--lead', 'more', '--set', 'maxHours=7.5'), { limits: ceil }).code).toBe(0)
  })
  it('a stop at the owner\'s ceiling is answered by nobody: the lead\'s answer and withdraw are refused and it stays open', () => {
    for (const [what, ceil] of [['the budget of $300 is spent; resume with a higher --max-usd', limits()], ['the limit of 24 h is reached', limits()],
      ['the budget of $40 leaves no room for the next session; resume with a higher --max-usd', limits({ usd: 40 })]]) {
      const top = epicTop()
      writeFileSync(fileOf(top), fileText(cap(what)))
      const before = read(top)
      const key = what.includes('$') ? 'maxUsd' : 'maxHours'
      const line = `escalate: E1 stopped at the owner's ceiling drive.${key} ${key === 'maxUsd' ? (what.includes('$40') ? 40 : 300) : 24}: nobody answers it; it is on the owner's end list\n`
      expect(run(top, on('answer', '--lead', 'more', '--set', `${key}=1000`), { limits: ceil }).err, what).toBe(line)
      expect(run(top, on('withdraw', '--lead', 'over'), { limits: ceil }).err, what).toBe(line)
      expect([read(top), existsSync(rulingsOf(top))]).toEqual([before, false])
    }
  })
  it('settings in error at the default branch refuse a lead ruling', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(cap(BUDGET)))
    const r = run(top, on('answer', '--lead', 'more', '--set', 'maxUsd=60'), { limits: { ...limits(), ceilings: () => ({ error: 'bad JSON' }) } })
    expect(r.err).toBe('escalate: the owner\'s ceilings cannot be read: bad JSON\n')
  })
  it('resumeOf: the lead\'s answer keeps the first start and sets its key; the owner\'s counts anew; every value at most the ceiling', () => {
    const ceiling = { drive: { maxUsd: 300, maxHours: 24 } }
    const old = { startedAt: 1000, capStop: true, maxUsd: 20, maxHours: 24, end: `stopped: ${BUDGET}` }
    const lead = { by: 'lead', key: 'maxUsd', value: '60' }
    expect(D.resumeOf({ o: {}, ceiling, old, ruled: lead, now: 9000 })).toEqual({ cap: 8, maxUsd: 60, maxHours: 24, startedAt: 1000 })
    expect(D.resumeOf({ o: {}, ceiling, old, ruled: { by: 'owner' }, now: 9000 })).toEqual({ cap: 8, maxUsd: 300, maxHours: 24, startedAt: 9000 })
    expect(D.resumeOf({ o: {}, ceiling, old, ruled: { ...lead, value: '99999' }, now: 9000 }).maxUsd).toBe(300) // a hand-edited file passes no ceiling
    // security review L2: the lead's answer to the hours cap leaves the budget as it was (20), never the ceiling (300)
    expect(D.resumeOf({ o: {}, ceiling, old: { ...old, end: `stopped: ${HOURS}` }, ruled: { by: 'lead', key: 'maxHours', value: '30' }, now: 9000 }))
      .toEqual({ cap: 8, maxUsd: 20, maxHours: 24, startedAt: 1000 })
    expect(D.resumeOf({ o: {}, ceiling, old: { ...old, maxHours: 6 }, ruled: lead, now: 9000 })).toMatchObject({ maxUsd: 60, maxHours: 6 })
    expect(D.resumeOf({ o: {}, ceiling, old: { ...old, maxUsd: 'x' }, ruled: { by: 'lead', key: 'maxHours', value: '30' }, now: 9000 }).maxUsd).toBe(300)
    expect(D.resumeOf({ o: {}, ceiling, old: { startedAt: 1000 }, ruled: { by: 'lead', key: 'workers', value: '3' }, now: 9000 }).cap).toBe(3)
    expect(D.resumeOf({ o: { maxUsd: 30 }, ceiling, old, ruled: lead, now: 9000 }).maxUsd).toBe(30) // a flag may only lower it
    expect(D.resumeOf({ o: {}, ceiling, old: null, ruled: null, now: 9000 })).toEqual({ cap: 8, maxUsd: 300, maxHours: 24, startedAt: 9000 })
  })
  it('startRefusal: the lead\'s answer with the cap\'s key resumes; another key, prose, or a stop at the ceiling does not', () => {
    const base = { o: {}, ceiling: { drive: { maxUsd: 300, maxHours: 24 } }, guard: true, hooks: { code: 0 }, runners: ['npx vitest run'], file: '/s/state.json' }
    const old = { epic: '1-trial', capStop: true, escalation: 'E1', end: `stopped: ${BUDGET}` }
    expect(D.startRefusal({ ...base, old, answered: { by: 'lead', key: 'maxUsd', value: '60' } })).toBe(null)
    expect(D.startRefusal({ ...base, old, answered: { by: 'owner' } })).toBe(null)
    expect(D.startRefusal({ ...base, old, answered: { by: 'lead', key: 'workers', value: '4' } })?.[0]).toMatch(/^the driver stopped at a cap/)
    expect(D.startRefusal({ ...base, old, answered: null })?.[0]).toMatch(/^the driver stopped at a cap/)
    const atCeiling = { ...old, end: 'stopped: the budget of $300 is spent; resume with a higher --max-usd' }
    expect(D.startRefusal({ ...base, old: atCeiling, answered: { by: 'lead', key: 'maxUsd', value: '400' } })).toEqual([
      'the driver stopped at the owner\'s ceiling drive.maxUsd 300 (stopped: the budget of $300 is spent; resume with a higher --max-usd); nobody answers it: it is on the owner\'s end list (drive state: /s/state.json)', 1])
    expect([D.capOf('stopped: the limit of 1.5 h is reached'), D.capOf('stopped: the budget of $20 is spent'), D.capOf('stopped: step x failed 2 times')])
      .toEqual([{ key: 'maxHours', was: 1.5 }, { key: 'maxUsd', was: 20 }, null])
  })
})

describe('Done When 4: worker, CPU and memory limits are answered the same way and logged', () => {
  it('workers, cpu and memory on an entry after Ready, by the lead: answered and each logged', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(entry(1), entry(2), entry(3)))
    const set = (id, value, why) => run(top, ['answer', '--epic', FOLDER, '--id', id, '--lead', why, '--set', value], { limits: limits() })
    expect([set('E1', 'workers=4', 'the load is low').code, set('E2', 'cpu=12', 'a full run needs room').code, set('E3', 'memory=24G', 'the stack is big').code]).toEqual([0, 0, 0])
    expect(readFileSync(rulingsOf(top), 'utf8').split('\n').filter(Boolean)).toEqual(['- 2026-12-10 workers = 4: the load is low (by the lead)',
      '- 2026-12-10 cpu = 12: a full run needs room (by the lead)', '- 2026-12-10 memory = 24G: the stack is big (by the lead)'])
    expect(esc.readEscalations(read(top)).map((e) => e.status)).toEqual(['answered', 'answered', 'answered'])
  })
  it('the same rules hold: Ready, the lead role, and a value of the key\'s shape', () => {
    const top = epicTop()
    writeFileSync(fileOf(top), fileText(entry(1)))
    const before = read(top)
    const set = (value, l = limits()) => run(top, on('answer', '--lead', 'why', '--set', value), { limits: l })
    for (const value of ['workers=9', 'workers=0', 'cpu=0', 'cpu=5000', 'memory=12T', 'memory=0G', 'maxUsd=-1', 'maxUsd=1e9', 'speed=3', 'workers']) {
      expect(set(value).code, value).toBe(1)
    }
    expect(set('workers=4', limits({ lead: 'not the lead' })).code).toBe(1)
    expect(set('workers=4', limits({ ready: false })).code).toBe(1)
    expect([read(top), existsSync(rulingsOf(top))]).toEqual([before, false])
    expect([CAPS.parseSet('memory=512M'), CAPS.parseSet('cpu=4096').key, CAPS.parseSet('cpu=4097').why !== undefined]).toEqual([{ key: 'memory', value: '512M' }, 'cpu', true])
  })
})

// ── drive.mjs on a real repo ─────────────────────────────────────────────────
const EPIC = '1-trial'
function lab({ settings = {} } = {}) {
  const base = temp('lead-limits-drive-')
  const root = join(base, 'repo')
  mkdirSync(join(root, '.saen'), { recursive: true })
  for (const n of readdirSync(join(KIT, 'core', '.saen'))) if (n.endsWith('.mjs')) copyFileSync(join(KIT, 'core', '.saen', n), join(root, '.saen', n))
  copyFileSync(join(KIT, 'guard', '.saen', 'command-guard.mjs'), join(root, '.saen', 'command-guard.mjs'))
  git(base, 'init', '-q', '-b', 'main', root)
  const put = (path, text) => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text) }
  put('.saen/process.json', JSON.stringify({ schemaVersion: 1, layers: ['core'], integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt',
    commands: { unitAll: 'npx vitest run' }, ...settings }))
  put('.gitignore', 'docs/epics/SESSION-ACTIVE.md\n')
  put(`docs/epics/${EPIC}/README.md`, '# Epic 1\n')
  put(`docs/epics/${EPIC}/stories/STORY-1.1-a.md`, '# 1.1\n**Batch**: 1\n**Model**: sonnet\n**Screens**: none\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'kit')
  const state = join(base, 'state')
  mkdirSync(state, { mode: 0o700 })
  return { base, root, state, dir: () => join(state, 'drive', repoOf(root).repo, EPIC), int: join(base, 'wt', '1-int') }
}
const stateOf = (l) => JSON.parse(readFileSync(join(l.dir(), 'state.json'), 'utf8'))
/** The fake system of process-kit-drive-fixes.test.mjs, cut down: git runs for real, the kit scripts `kit` names too,
 * every other script exits 0 (or what `step` says), a Claude session commits a file and returns done. */
function fake(l, { step = () => undefined, kit = [], crash = () => false } = {}) {
  const calls = { launch: [], out: [], err: [] }
  let [clock, pid] = [Date.now(), 4000]
  const system = {
    ...D.SYSTEM, platform: 'linux', now: () => clock, cwd: () => l.root, home: () => l.base,
    env: () => ({ ...GIT_ENV, HOME: l.base, TMPDIR: tmpdir(), SAEN_STATE_DIR: l.state, SAEN_BROKER: 'off' }),
    out: (line) => calls.out.push(line), err: (line) => calls.err.push(line),
    run: (file, args, cwd, e, timeout) => {
      if (file === 'git') return D.SYSTEM.run(file, args, cwd, GIT_ENV)
      if (file === '/bin/bash') return D.SYSTEM.run(file, args, cwd, e, timeout)
      if ([...kit, 'review-record.mjs'].some((name) => String(args[0]).endsWith(name))) return D.SYSTEM.run(file, args, cwd, { ...GIT_ENV, HOME: l.base, SAEN_STATE_DIR: l.state }) // 1.9.7
      return { code: 0, text: '' }
    },
    launch: (o) => {
      const id = /^Step: (\S+)\.$/m.exec(o.input ?? '')?.[1] ?? o.args.map((a) => a.replace(/^.*\//, '')).slice(0, 2).join(' ')
      calls.launch.push({ ...o, id })
      const custom = step(o, id) ?? {}
      if (id === 'merge-story.mjs --epic') git(o.cwd, 'merge', '--no-ff', '--no-edit', git(o.cwd, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/story/1.1-*').stdout.trim())
      if (o.input !== undefined && /^(build|fix):/.test(id)) {
        for (const [path, text] of Object.entries(custom.files ?? { [`${id.replace(/\W/g, '_')}.txt`]: id })) {
          mkdirSync(join(o.cwd, path, '..'), { recursive: true })
          writeFileSync(join(o.cwd, path), text)
        }
        git(o.cwd, 'add', '-A')
        git(o.cwd, 'commit', '-q', '-m', id)
      }
      if (id === 'retro') writeFileSync(join(o.cwd, 'docs', 'epics', EPIC, 'RETRO.md'), '# Retro\n') // 1.9.5: the driver checks and commits it
      const said = /^(review|security|final)\b/.test(id) ? 'FINDINGS: 0 0 0' : 'STATUS: done'
      writeFileSync(o.out, o.input === undefined ? `${custom.text ?? 'ok'}\n` : `${JSON.stringify({ type: 'result', is_error: false, result: said, total_cost_usd: custom.cost ?? 0.25, usage: {} })}\n`)
      return { pid: pid++, done: Promise.resolve(custom.code ?? 0) }
    },
    alive: (p) => p === process.pid, ident: (p) => `id-${p}`, cmdline: () => '', which: () => '/opt/fake/claude', stop: () => {},
    sleep: async () => { clock += 60_000; if (crash(calls)) throw new Error('the keeper died') },
    later: () => new Promise(() => {}),
  }
  return { system, calls }
}
const start = (f, ...more) => D.main(['start', '--epic', EPIC, '--foreground', ...more], f.system)
/** The lock's records (judge-writes.mjs, chained in check-records/), of the lab's main work tree unless `repo` says. */
const record = (l, lines) => lines.forEach((x) => JW.appendWrite({ time: 1, repo: l.root, branch: 'story/1.1-a', via: 'lock', ...x }, { ...RECORDS, stateDir: () => l.state }))
/** 1.9.4's record in the state folder's root, which no guard keeps: never read since the 1.9.5 fix round. */
const forged = (l, lines) => writeFileSync(join(l.state, 'guard-judge-writes.jsonl'), lines.map((x) => `${JSON.stringify({ time: 1, repo: l.root, branch: 'story/1.1-a', via: 'lock', ...x })}\n`).join(''))

describe('Done When 3, drive.mjs: a resume after the lead\'s answer keeps the hours and the cost, under the ceilings', () => {
  it('a budget stop, the lead\'s --set maxUsd: start resumes with the new total, the first start and the cost so far', async () => {
    const l = lab()
    expect(await start({ ...fake(l, { kit: ['escalate.mjs'], step: (o, id) => (id === 'build:1.1' ? { cost: 50 } : undefined) }) }, '--max-usd', '20')).toBe(1)
    const stopped = stateOf(l)
    expect([stopped.end, stopped.capStop, stopped.escalation]).toEqual(['stopped: the budget of $20 is spent; resume with a higher --max-usd', true, 'E1'])
    const refused = fake(l)
    expect(await start(refused)).toBe(1) // no answer yet
    expect(refused.calls.err[0]).toMatch(/^drive: the driver stopped at a cap/)
    const [out, err] = [[], []]
    const answer = (args, lead = null) => esc.main(['answer', '--epic', EPIC, '--id', 'E1', ...args], { ...esc.SYSTEM, cwd: () => l.root, now: () => T0,
      out: (s) => out.push(s), err: (s) => err.push(s), limits: { ...CAPS.SYSTEM, ready: () => true, lead: () => lead } })
    expect(answer(['--lead', 'go on', '--set', 'maxUsd=301'])).toBe(1) // the lab's ceiling: 300, from the default branch
    expect(err.at(-1)).toBe('escalate: --set maxUsd=301 is over the owner\'s ceiling drive.maxUsd 300\n')
    expect(answer(['--lead', 'go on', '--set', 'maxUsd=60'], 'this session does not hold the lead role')).toBe(1)
    expect(answer(['--lead', 'one more story', '--set', 'maxUsd=60'])).toBe(0)
    expect(readFileSync(join(l.int, 'docs', 'epics', EPIC, '_evidence', 'rulings.md'), 'utf8')).toBe('- 2026-12-10 maxUsd = 60: one more story (by the lead)\n')
    expect(await start(fake(l, { crash: () => true }))).toBe(1) // it starts, then the fake keeper dies
    const resumed = stateOf(l)
    expect([resumed.maxUsd, resumed.startedAt, resumed.usd >= stopped.usd, resumed.capStop]).toEqual([60, stopped.startedAt, true, undefined])
  }, 120_000)
})

describe('Done When 5: the gate and the push pass a judge file the lock allowed after Ready', () => {
  const settingsChange = (o, id) => (id === 'build:1.1' ? { files: { '.saen/process.json': `${JSON.stringify({ schemaVersion: 1, layers: ['core'],
    integrationBranch: 'feature/epic-{NN}-{slug}', worktreeRoot: '../wt', commands: { unitAll: 'npx vitest run --reporter dot' } })}\n` } } : undefined)
  const gateFinding = (path) => (o, id) => (id === 'judge-check.mjs changed' ? { code: 1, text: `M ${path}\njudge-check: 1 judge file changed since abc: this change edits what judges it` } : undefined)
  // the records: judge-writes.mjs (1.9.5 fix round, security review M1 and L3); judgeFiles of the default ref
  const JUDGE = ['docs/kit-hashes.json', 'data/other.json', 'scripts/gate.json', 'package.json', '.mcp.json', '.vscode/tasks.json',
    '.devcontainer/devcontainer.json', 'composer.json', 'deno.json', 'config/tsconfig.base.json']
  const factsOf = (records, trees = ['/r']) => ({ records: records.map((r) => ({ repo: '/r', ...r })), trees, writable: (p) => JW.writable(p, { judgeFiles: JUDGE }) })
  it('lockAllowed: only a recorded lock write of this epic, of .saen/process.json or a JSON record outside .claude/ and .github/', () => {
    const records = factsOf([{ epic: EPIC, path: '.saen/process.json', via: 'lock' }, { epic: EPIC, path: 'docs/kit-hashes.json', via: 'watch' },
      { epic: EPIC, path: '.claude/settings.json', via: 'lock' }, { epic: EPIC, path: '.saen/process-kit.lock.json', via: 'lock' },
      { epic: '2-other', path: 'data/other.json', via: 'lock' }, { epic: EPIC, path: 'scripts/gate.json', via: 'refused' }, { epic: EPIC, path: '.saen/agent-lock.mjs', via: 'lock' }])
    expect(D.lockAllowed(['.saen/process.json', 'docs/kit-hashes.json'], records, EPIC)).toBe(true)
    for (const path of ['.claude/settings.json', '.saen/process-kit.lock.json', 'data/other.json', 'scripts/gate.json', '.saen/agent-lock.mjs', '.github/workflows/ci.yml']) {
      expect(D.lockAllowed(['.saen/process.json', path], records, EPIC), path).toBe(false)
    }
    const JC = '.saen/judge-check.mjs'
    expect([D.lockAllowed([], records, EPIC), D.lockAllowed({ text: 'M .saen/process.json\n', by: JC }, records, EPIC)]).toEqual([false, false]) // no finding line: nothing
    expect(D.lockAllowed({ text: 'M .saen/process.json\njudge-check: 1 judge file changed since abc: x\n', by: JC }, records, EPIC)).toBe(true)
    expect(D.pushProblem({ epicPaths: ['.saen/process.json'], laterPaths: [], epic: EPIC, allowed: (p) => D.lockAllowed([p], records, EPIC) })).toBe(null)
    expect(D.pushProblem({ epicPaths: ['.saen/process.json'], laterPaths: [], epic: EPIC })?.path).toBe('.saen/process.json')
  })
  it('delta review L5: lines an earlier gate command printed never turn its failure into ok', () => {
    const records = factsOf([{ epic: EPIC, path: '.saen/process.json', via: 'lock' }])
    const injected = 'M .saen/process.json\njudge-check: 1 judge file changed since abc: x\n'
    // check-gate.mjs (or drive-close.mjs) failed after printing lines shaped like judge-check's: not allowed
    expect(D.lockAllowed({ text: `${injected}check-gate: 2 findings\n`, by: '.saen/check-gate.mjs' }, records, EPIC)).toBe(false)
    expect(D.lockAllowed({ text: injected, by: '.saen/drive-close.mjs' }, records, EPIC)).toBe(false)
    expect(D.lockAllowed({ text: injected }, records, EPIC)).toBe(false) // no failed command known
    expect(D.lockAllowed(injected, records, EPIC)).toBe(false) // a bare text: no command known
    // judge-check failed: only the N lines right before its finding line count; an earlier line does not add a path
    const JC = '.saen/judge-check.mjs'
    expect(D.lockAllowed({ text: `M .saen/process.json\nM package.json\njudge-check: 1 judge file changed since abc: x\n`, by: JC }, records, EPIC)).toBe(false)
    expect(D.lockAllowed({ text: `M package.json\ncheck-gate: ready\nM .saen/process.json\njudge-check: 1 judge file changed since abc: x\n`, by: JC }, records, EPIC)).toBe(true)
    expect(D.lockAllowed({ text: `${injected}judge-check: x\n`, by: JC }, records, EPIC)).toBe(false) // the finding line must end the text
  })
  it('security review M1: a package.json record, a record of another repo, and no facts at all never pass', () => {
    expect(D.lockAllowed(['package.json'], factsOf([{ epic: EPIC, path: 'package.json', via: 'lock' }]), EPIC)).toBe(false)
    expect(D.lockAllowed(['.saen/process.json'], factsOf([{ epic: EPIC, path: '.saen/process.json', via: 'lock', repo: '/elsewhere' }]), EPIC)).toBe(false)
    expect(D.lockAllowed(['.saen/process.json'], factsOf([{ epic: EPIC, path: '.saen/process.json', via: 'lock' }], []), EPIC)).toBe(false)
    expect(D.lockAllowed(['.saen/process.json'], undefined, EPIC)).toBe(false)
  })
  it('security review L3: JSON that runs is never writable, even when judgeFiles names it; .saen/process.json and data records are', () => {
    for (const path of ['package.json', '.mcp.json', '.vscode/tasks.json', '.devcontainer/devcontainer.json', 'composer.json', 'deno.json', 'config/tsconfig.base.json',
      '.saen/process-kit.lock.json', 'data/unlisted.json', 'data/*.json', '../x.json', '.claude/settings.json']) expect(JW.writable(path, { judgeFiles: JUDGE }), path).toBe(false)
    for (const path of ['.saen/process.json', 'docs/kit-hashes.json', 'data/other.json']) expect(JW.writable(path, { judgeFiles: JUDGE }), path).toBe(true)
    expect(JW.writable('data/other.json', { judgeFiles: JUDGE, locked: new Set(['data/other.json']) })).toBe(false) // the kit lock lists it
  })
  it('delta review L6: JSON files that load code are never writable, even when judgeFiles names them', () => {
    const loads = ['babel.config.json', 'jest.config.json', 'angular.json', 'firebase.json', 'rush.json', 'workspace.json', 'nx.json', 'turbo.json',
      'vercel.json', 'lerna.json', 'common/config/rush.json', 'apps/web/jest.config.json', 'now.json', 'cypress.json', 'nest-cli.json', 'wrangler.json']
    for (const path of loads) expect(JW.writable(path, { judgeFiles: [...loads, 'data/other.json'] }), path).toBe(false)
    expect(JW.writable('data/other.json', { judgeFiles: [...loads, 'data/other.json'] })).toBe(true)
  })
  it('security review M1: a forged line in the old root file, a package.json record and another repo\'s record do not let the gate pass', async () => {
    const l = lab()
    forged(l, [{ epic: EPIC, path: '.saen/process.json' }])
    expect(await start(fake(l, { step: gateFinding('.saen/process.json') }))).toBe(1)
    expect(stateOf(l).end).toMatch(/^report ready: judge files changed; the owner pushes \(/)
    const m = lab()
    record(m, [{ epic: EPIC, path: 'package.json' }])
    expect(await start(fake(m, { step: gateFinding('package.json') }))).toBe(1)
    expect(stateOf(m).end).toMatch(/^report ready: judge files changed; the owner pushes \(/)
    const n = lab()
    record(n, [{ epic: EPIC, path: '.saen/process.json', repo: realpathSync(n.base) }])
    expect(await start(fake(n, { step: gateFinding('.saen/process.json') }))).toBe(1)
    expect(stateOf(n).end).toMatch(/^report ready: judge files changed; the owner pushes \(/)
  }, 180_000)
  it('the gate step: a finding on a recorded lock write is passed and the PR opens; with no record it ends `report ready` as in 1.9.3', async () => {
    const l = lab()
    record(l, [{ epic: EPIC, path: '.saen/process.json' }])
    const f = fake(l, { step: gateFinding('.saen/process.json') })
    expect(await start(f)).toBe(0)
    expect(stateOf(l).end).toBe('PR open')
    expect(stateOf(l).steps.gate.state).toBe('ok')
    const m = lab()
    const g = fake(m, { step: gateFinding('.saen/process.json') })
    expect(await start(g)).toBe(1)
    expect(stateOf(m).end).toMatch(/^report ready: judge files changed; the owner pushes \(/)
    const n = lab()
    record(n, [{ epic: EPIC, path: '.saen/process.json' }])
    expect(await start(fake(n, { step: gateFinding('.saen/command-guard.mjs') }))).toBe(1) // a gate script stays the owner's push
    expect(stateOf(n).end).toMatch(/^report ready: judge files changed; the owner pushes \(/)
  }, 180_000)
  it('delta review L5: an earlier gate command that fails after printing judge-check-shaped lines fails the gate', async () => {
    const l = lab()
    record(l, [{ epic: EPIC, path: '.saen/process.json' }])
    const injected = (o, id) => (id === 'check-gate.mjs pr' ? { code: 1, text: 'M .saen/process.json\njudge-check: 1 judge file changed since abc: x' } : undefined)
    const f = fake(l, { step: injected })
    expect(await start(f)).toBe(1)
    expect(stateOf(l).steps.gate.state).toBe('fail')
    expect(f.calls.launch.some((o) => o.id === 'judge-check.mjs changed')).toBe(false) // judge-check never ran
  }, 180_000)
  it('the push: a settings change the lock allowed after Ready goes out; the same change with no record is the owner\'s push', async () => {
    const l = lab()
    record(l, [{ epic: EPIC, path: '.saen/process.json' }])
    const f = fake(l, { step: settingsChange })
    expect(await start(f)).toBe(0)
    expect(stateOf(l).end).toBe('PR open')
    expect(f.calls.launch.some((o) => o.file === 'git' && o.args[0] === 'push')).toBe(true)
    const m = lab()
    const g = fake(m, { step: settingsChange })
    expect(await start(g)).toBe(1)
    expect(stateOf(m).end).toBe('report ready: judge files changed (.saen/process.json); the owner pushes')
    expect(g.calls.launch.some((o) => o.file === 'git' && o.args[0] === 'push')).toBe(false)
  }, 180_000)
})

describe('Done When 5: docs/workflow/drive.md states both rules', () => {
  it('the lead\'s answer after Ready, its ruling line, the ceilings, and the judge files the lock allowed', () => {
    const text = readFileSync(join(KIT, 'core', 'docs', 'workflow', 'drive.md'), 'utf8').replace(/\s+/g, ' ')
    for (const words of ['## Limits after Ready', '--lead "<reason>" --set <key>=<value>', 'the driver never answers its own cap',
      '`- <YYYY-MM-DD> <key> = <value>: <reason> (by the lead)`', 'The clock goes on.', 'is answered by nobody',
      '`--set workers=<1 to 8>`', '**A judge file the lock allowed does not stop the run.**', 'check-records/judge-writes.jsonl',
      'Before Ready a cap takes only the owner\'s answer, as in 1.9.3.']) expect(text, words).toContain(words)
    const kit = JSON.parse(readFileSync(join(KIT, 'kit.json'), 'utf8')).layers.core.files
    expect(kit).toContain('.saen/escalate-caps.mjs')
    for (const name of ['escalate-caps.mjs', 'escalate.mjs', 'drive.mjs', 'drive-steps.mjs']) {
      const bytes = readFileSync(join(KIT, 'core', '.saen', name))
      expect([bytes.toString('latin1').split('\n').length - 1 <= 500, bytes.length <= 40_960], name).toEqual([true, true])
    }
  })
})
