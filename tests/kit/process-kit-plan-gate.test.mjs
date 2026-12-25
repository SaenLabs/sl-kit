/**
 * process-kit-plan-gate.test.mjs — story 119.8 DW-4: the plan hash and the Ready gate, `planHash(top, epic, commit)`
 * and `readyLines(top, epic, { at, system, note })` in `kit/core/.saen/plan-gate.mjs`.
 *
 * Each case makes a git repo in a temporary folder with a tight epic `docs/epics/7-demo/` on main and a state folder
 * of its own for the review store. The hash ignores README.md, STATUS.md, HANDOFF.md, _evidence/, ticks and evidence
 * lines, and changes with any planned part; the attack rule of the gate (a done design attack whose commit, or its one
 * fixed commit, has the hash judged), its self-attested note, and the break-it cases B-4 and B-5; live proof row R7.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { childEnv } from '../setup/no-real-home.mjs'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const GATE = await import(join(CORE, 'plan-gate.mjs'))
const REC = await import(join(CORE, 'review-record.mjs'))
const EPIC = '7-demo'
const STORY = `docs/epics/${EPIC}/stories/STORY-7.1-a.md`

const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function git(dir, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: childEnv({ GIT_CONFIG_NOSYSTEM: '1' }) })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

const STORY_TEXT = [
  '# STORY-7.1: a story', '', '**Model**: opus (the sign-in code path)', '**Risk**: risky — auth', '**Status**: Pending', '',
  '## Goal', '', 'Return one from the helper.', '',
  '## Tasks', '', '- **T1** the helper (~30 min). Files: `src/a.mjs`, `tests/a.test.mjs`. Meets: DW-1.', '',
  '## Done When', '', '- [ ] **DW-1** the helper returns one (test: `tests/a.test.mjs`)', '',
  '## Break-it list', '', '- [ ] **B-1** an empty input: refused.', '- [ ] **B-2** a link: refused.', '- [ ] **B-3** a huge file: refused.', '',
  '## Files', '', '- Create: `src/a.mjs`', '- Create: `tests/a.test.mjs`', '',
  '## Issues', '', '| Issue | Status | Fix |', '|---|---|---|', '', '',
].join('\n')

class Lab {
  constructor() {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-plan-gate-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.top)
    mkdirSync(this.state, { mode: 0o700 })
    chmodSync(this.state, 0o700)
    this.now = Date.parse('2026-12-24T10:00:00.000Z')
    this.ids = 0
    this.notes = []
    git(this.top, 'init', '-q', '-b', 'main')
    this.head = this.commit({ [`docs/epics/${EPIC}/README.md`]: '# Epic 7\n', [`docs/epics/${EPIC}/BATCHES.md`]: '# batches\n', [STORY]: STORY_TEXT })
  }
  write(path, text) {
    mkdirSync(dirname(join(this.top, path)), { recursive: true })
    writeFileSync(join(this.top, path), text)
  }
  commit(files = {}) {
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    git(this.top, 'add', '-A')
    git(this.top, 'commit', '-q', '--allow-empty', '-m', 'change')
    return (this.head = git(this.top, 'rev-parse', 'HEAD'))
  }
  edit(from, to) {
    const text = git(this.top, 'show', `HEAD:${STORY}`) + '\n'
    if (!text.includes(from)) throw new Error(`no ${from}`)
    return this.commit({ [STORY]: text.replace(from, to) })
  }
  hash(commit = 'HEAD') {
    return GATE.planHash(this.top, EPIC, commit)
  }
  get system() {
    return { ...REC.SYSTEM, stateDir: () => this.state, cwd: () => this.top, wall: () => this.now,
      newId: () => `r${String((this.ids += 1)).padStart(12, '0')}`, out: () => {}, err: () => {} }
  }
  ready(at = 'HEAD') {
    this.notes = []
    return GATE.readyLines(this.top, EPIC, { at, system: this.system, note: (line) => this.notes.push(line) })
  }
  async run(...args) {
    const said = []
    const code = await REC.main(args, { ...this.system, out: (t) => said.push(t), err: (t) => said.push(t) })
    return [code, said.join('')]
  }
  async attack(commit = this.head, findings = 'none') {
    const [code, out] = await this.run('start', '--kind', 'design-attack', '--epic', EPIC, '--commit', commit)
    expect(code, out).toBe(0)
    const id = out.trim().split('\n').at(-1)
    this.now += 60_000
    expect((await this.run('done', '--id', id, '--findings', findings))[0]).toBe(0)
    return id
  }
}
const noAttack = (commit) => `plan: no done design attack on this plan (node .saen/review-record.mjs start --epic ${EPIC} --commit ${commit.slice(0, 12)} --kind design-attack)`

describe('DW-4: planHash', () => {
  it('is 64 hex, the same for the same plan, and README, STATUS.md, HANDOFF.md, _evidence and other sections leave it unchanged', () => {
    const lab = new Lab()
    const first = lab.hash()
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    lab.commit({ [`docs/epics/${EPIC}/README.md`]: '# Epic 7\n\n## Approvals\n\n- **Ready to implement**: 2026-12-24, the owner: "go"\n' })
    lab.commit({ [`docs/epics/${EPIC}/STATUS.md`]: 'status\n', [`docs/epics/${EPIC}/HANDOFF.md`]: 'handoff\n', [`docs/epics/${EPIC}/_evidence/a.md`]: 'a\n' })
    lab.edit('**Status**: Pending', '**Status**: Done')
    lab.edit('|---|---|---|\n', '|---|---|---|\n| a thing | Open | - |\n')
    expect(lab.hash()).toBe(first)
  })
  it('ticks, evidence lines and blank lines leave it unchanged (B-5: later ticks)', () => {
    const lab = new Lab()
    const first = lab.hash()
    lab.edit('- [ ] **DW-1** the helper returns one (test: `tests/a.test.mjs`)', '- [x] **DW-1** the helper returns one (test: `tests/a.test.mjs`)\n      - → 1 passed\n        more of it\n')
    lab.edit('- [ ] **B-1** an empty input: refused.', '- [x] **B-1** an empty input: refused.\n  - → `tests/a.test.mjs` "empty"')
    expect(lab.hash()).toBe(first)
  })
  it.each([
    ['Goal', 'Return one from the helper.', 'Return two from the helper.'],
    ['Tasks', 'Meets: DW-1.', 'Meets: DW-1 (and more).'],
    ['Done When', 'returns one (test', 'returns one quickly (test'],
    ['Files', '- Create: `tests/a.test.mjs`', '- Create: `tests/a.test.mjs`\n- Create: `tests/b.test.mjs`'],
    ['Risk', '**Risk**: risky — auth', '**Risk**: risky — auth and money'],
    ['Model', '**Model**: opus (the sign-in code path)', '**Model**: sonnet'],
    ['Break-it list', '- [ ] **B-3** a huge file: refused.', '- [ ] **B-3** a huge file: cut.'],
  ])('a change of %s changes it', (_, from, to) => {
    const lab = new Lab()
    const first = lab.hash()
    lab.edit(from, to)
    expect(lab.hash()).not.toBe(first)
  })
  it('BATCHES.md, a new story and a renamed story change it', () => {
    const lab = new Lab()
    const hashes = [lab.hash()]
    lab.commit({ [`docs/epics/${EPIC}/BATCHES.md`]: '# batches\n\nR1: a ruling.\n' })
    hashes.push(lab.hash())
    lab.commit({ [`docs/epics/${EPIC}/stories/STORY-7.2-b.md`]: STORY_TEXT })
    hashes.push(lab.hash())
    git(lab.top, 'mv', STORY, `docs/epics/${EPIC}/stories/STORY-7.1-renamed.md`)
    lab.commit()
    hashes.push(lab.hash())
    expect(new Set(hashes).size).toBe(4)
  })
  it('throws for a commit with no epic folder', () => {
    const lab = new Lab()
    expect(() => GATE.planHash(lab.top, '8-none', 'HEAD')).toThrow(/has no docs\/epics\/8-none/)
  })
})

describe('DW-4: readyLines and the attack rule', () => {
  it('a tight plan with no design attack: the one plan line naming the command', () => {
    const lab = new Lab()
    expect(lab.ready()).toEqual([noAttack(lab.head)])
  })
  it('a done attack on the plan passes; with no guard layer it is self-attested, said on the note', async () => {
    const lab = new Lab()
    const id = await lab.attack()
    expect(lab.ready()).toEqual([])
    expect(lab.notes).toEqual([`plan: design attack ${id} is self-attested`])
  })
  it('an open (not done) attack does not count; a stale one does not either', async () => {
    const lab = new Lab()
    expect((await lab.run('start', '--kind', 'design-attack', '--epic', EPIC, '--commit', lab.head))[0]).toBe(0)
    expect(lab.ready()).toEqual([noAttack(lab.head)])
    lab.now += 4 * 60 * 60 * 1000
    expect(lab.ready()).toEqual([noAttack(lab.head)])
  })
  it('another kind of review, or an attack of another epic, does not count', async () => {
    const lab = new Lab()
    lab.commit({ 'docs/epics/8-other/README.md': '# 8\n', 'docs/epics/8-other/stories/STORY-8.1-a.md': STORY_TEXT })
    for (const [kind, epic] of [['final', EPIC], ['security', EPIC], ['design-attack', '8-other']]) {
      const [code, out] = await lab.run('start', '--kind', kind, '--epic', epic, '--commit', lab.head)
      expect(code).toBe(0)
      expect((await lab.run('done', '--id', out.trim().split('\n').at(-1), '--findings', 'none'))[0]).toBe(0)
    }
    expect(lab.ready()).toEqual([noAttack(lab.head)])
  })
  it('B-4: an edit of one story\'s Done When after the attack, with no fixed: refused; the fixed commit then covers it', async () => {
    const lab = new Lab()
    const planned = lab.head
    const id = await lab.attack(planned, '7.1-H1')
    const fix = lab.edit('returns one (test', 'returns one and never two (test')
    expect(lab.ready()).toEqual(["spec: STORY-7.1 Break-it list: the design attack's finding 7.1-H1 is not named", noAttack(fix)])
    lab.edit('a huge file: refused.', 'a huge file: refused (7.1-H1).')
    expect(lab.ready()).toEqual([noAttack(lab.head)])
    expect(await lab.run('fixed', '--id', id, '--commit', lab.head)).toEqual([0, `fixed: ${planned.slice(0, 12)}..${lab.head.slice(0, 12)} is bound to review ${id}\n`])
    expect(lab.ready()).toEqual([])
    const later = lab.edit('returns one and never two', 'returns one, never two')
    expect(lab.ready(), 'any later change needs a new design attack (ruling R1)').toEqual([noAttack(later)])
    const [code, out] = await lab.run('fixed', '--id', id, '--commit', later)
    expect([code, out]).toEqual([1, expect.stringContaining('has its one fixed commit already')])
  })
  it('B-5: the Ready record\'s own README commit, and later ticks: the attack still covers the plan', async () => {
    const lab = new Lab()
    await lab.attack()
    const record = lab.commit({ [`docs/epics/${EPIC}/README.md`]: '# Epic 7\n\n## Approvals\n\n- **Ready to implement**: 2026-12-24, the owner: "go"\n' })
    expect(lab.ready(record)).toEqual([])
    lab.edit('- [ ] **DW-1**', '- [x] **DW-1**')
    expect(lab.ready()).toEqual([])
  })
  it('the spec lines come first, at the commit judged', async () => {
    const lab = new Lab()
    await lab.attack()
    const bad = lab.edit('Return one from the helper.', 'Return one from the helper, TBD.')
    expect(lab.ready()).toEqual(['spec: STORY-7.1 Goal: a vague word: "tbd"', noAttack(bad)])
    expect(lab.ready('HEAD~1')).toEqual([])
  })
  it('with the guard layer, a self-attested attack does not count; one attested by the token log does', async () => {
    const lab = new Lab()
    await lab.attack()
    lab.write('.saen/agent-runs.mjs', '// the guard layer\n')
    expect(lab.ready()).toEqual([noAttack(lab.head)])
    const [, out] = await lab.run('start', '--kind', 'design-attack', '--epic', EPIC, '--commit', lab.head)
    lab.now += 60_000
    const line = { time: new Date(lab.now).toISOString(), agentId: 'a0123', agentType: 'general-purpose', stage: 'design-attack', model: 'claude-fable-5' }
    mkdirSync(join(lab.top, 'docs', 'epics', EPIC, '_evidence'), { recursive: true })
    appendFileSync(join(lab.top, 'docs', 'epics', EPIC, '_evidence', 'agent-runs.jsonl'), `${JSON.stringify(line)}\n`)
    expect((await lab.run('done', '--id', out.trim().split('\n').at(-1), '--findings', 'none'))[0]).toBe(0)
    expect(lab.ready()).toEqual([])
    expect(lab.notes).toEqual([])
  })
  it('throws when the commit, the folder or the review store cannot be read', () => {
    const lab = new Lab()
    expect(() => GATE.readyLines(lab.top, EPIC, { at: 'nothing-here', system: lab.system })).toThrow(/not a commit/)
    expect(() => GATE.readyLines(lab.top, '8-none', { system: lab.system })).toThrow(/8-none/)
    chmodSync(lab.state, 0o755)
    expect(() => GATE.readyLines(lab.top, EPIC, { system: lab.system })).toThrow()
  })
})

describe('R7: the live proof row\'s sequence', () => {
  it('no record: refused; start and done: passes; the README commit: passes; one more Done When edit: refused', async () => {
    const lab = new Lab()
    expect(lab.ready()).toHaveLength(1)
    await lab.attack()
    expect(lab.ready()).toEqual([])
    lab.commit({ [`docs/epics/${EPIC}/README.md`]: '# Epic 7\n\n- **Ready to implement**: 2026-12-24, the owner: "go"\n' })
    expect(lab.ready()).toEqual([])
    lab.edit('returns one (test', 'returns one or zero (test')
    expect(lab.ready()).toHaveLength(1)
  })
})

describe('F-M7: node .saen/plan-gate.mjs check --epic <folder>, the step before the design attack', () => {
  const check = (lab, args = ['check', '--epic', EPIC]) => {
    const [out, err] = [[], []]
    const code = GATE.main(args, { cwd: () => lab.top, out: (t) => out.push(t), err: (t) => err.push(t), review: lab.system })
    return { code, out: out.join(''), err: err.join('') }
  }
  it('prints each spec problem at HEAD and exits 1; a tight plan exits 0 with the next step; the design attack is not asked for', () => {
    const lab = new Lab()
    expect(check(lab)).toEqual({ code: 0, out: `plan-gate: the spec of ${EPIC} passes at HEAD; next, its design attack\n`, err: '' })
    lab.edit('Return one from the helper.', 'Return one from the helper, TBD.')
    expect(check(lab)).toEqual({ code: 1, out: `spec: STORY-7.1 Goal: a vague word: "tbd"\nplan-gate: 1 spec problem(s) in ${EPIC} at HEAD\n`, err: '' })
  })
  it('bad arguments or no epic folder: exit 2 with the usage; the real command runs as the entry program', () => {
    const lab = new Lab()
    for (const args of [[], ['check'], ['check', '--epic'], ['take', '--epic', EPIC], ['check', '--epic', '../x']]) expect(check(lab, args).code, args.join(' ')).toBe(2)
    expect(check(lab, ['check', '--epic', '8-none'])).toMatchObject({ code: 2, err: 'plan-gate: no epic folder docs/epics/8-none\n' })
    const r = spawnSync(process.execPath, [join(CORE, 'plan-gate.mjs'), 'check', '--epic', EPIC], { cwd: lab.top, encoding: 'utf8', env: childEnv({ SAEN_STATE_DIR: lab.state }) })
    expect([r.status, r.stdout]).toEqual([0, `plan-gate: the spec of ${EPIC} passes at HEAD; next, its design attack\n`])
  })
})
