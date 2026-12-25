/**
 * process-kit-plan-spec.test.mjs — story 119.8 DW-1 and DW-2: the spec check of the Ready gate,
 * `specLines(top, epic, commit, only, system)` in `kit/core/.saen/plan-spec.mjs`.
 *
 * Each case makes a git repo in a temporary folder with an epic `docs/epics/7-demo/` committed on main (the default
 * ref, whose `.saen/process.json` holds riskyPaths), and a state folder of its own for the review store. A tight story
 * passes; each rule of DW-1 is broken once and named by story id and section; the break-it cases B-1 to B-3, the VAGUE
 * words of BATCHES.md's limits table, the finding ids of DW-2 and live proof row R6 (four problems, all named).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { childEnv } from '../setup/no-real-home.mjs'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SPEC = await import(join(CORE, 'plan-spec.mjs'))
const REC = await import(join(CORE, 'review-record.mjs'))
const EPIC = '7-demo'
const RISKY = { riskyPaths: { auth: ['src/auth/**'], money: ['src/pay.mjs'] } }

const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

function git(dir, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
    '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: childEnv({ GIT_CONFIG_NOSYSTEM: '1' }) })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

/** One story's text; `parts` replaces a part (null leaves it out). */
function story(id, parts = {}) {
  const p = {
    head: [`# STORY-${id}: a story`, '', '**Model**: sonnet', '**Risk**: none', ''],
    goal: ['## Goal', '', 'Return one from the helper.', ''],
    tasks: ['## Tasks', '', `- **T1** the helper (~30 min). Files: \`src/a${id}.mjs\`, \`tests/a${id}.test.mjs\`. Meets: DW-1,`, '  DW-2.', ''],
    done: ['## Done When', '', '**Must pass (all stories):**', '',
      "- [ ] `commands.verifyCommit` passes in the story's worktree", '- [ ] Each Done When item has a test, written and committed',
      '- [ ] No new console errors on any page this story touches', "- [ ] **Final gate:** This story's new tests fail on the base",
      '- [ ] **Test catalogue updated**: if this story created a test file', '',
      `- [ ] **DW-1** the helper returns one (test: \`tests/a${id}.test.mjs\`)`,
      '- [ ] **DW-2** the log says so', '      (log line: `helper: one`)', ''],
    breaks: [],
    files: ['## Files', '', `- Create: \`src/a${id}.mjs\``, `- Create: \`tests/a${id}.test.mjs\` (its test; \`one\` is checked)`,
      '- Merger: rows in `kit/kit.json`', '', 'A paragraph about the list is not an item.', ''],
    ...parts,
  }
  return [p.head, p.goal, p.tasks, p.done, p.breaks, p.files].filter(Boolean).flat().join('\n')
}
const BREAKS = ['## Break-it list', '', '- [ ] **B-1** an empty input: refused.', '- [ ] **B-2** a link: refused.',
  '- [ ] **B-3** a huge file: refused.', '']
const riskyHead = (id, risk = 'risky — auth') => [`# STORY-${id}: a story`, '', '**Model**: opus (the sign-in code path)', `**Risk**: ${risk}`, '']

class Lab {
  constructor(stories = { 'STORY-7.1-a.md': story('7.1') }, settings = RISKY) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-plan-spec-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.top)
    mkdirSync(this.state, { mode: 0o700 })
    chmodSync(this.state, 0o700)
    this.now = Date.parse('2026-12-24T10:00:00.000Z')
    this.ids = 0
    git(this.top, 'init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify(settings))
    this.write(`docs/epics/${EPIC}/README.md`, '# Epic 7\n')
    this.write(`docs/epics/${EPIC}/BATCHES.md`, '# batches\n')
    for (const [name, text] of Object.entries(stories)) this.write(`docs/epics/${EPIC}/stories/${name}`, text)
    this.head = this.commit()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.top, path)), { recursive: true })
    writeFileSync(join(this.top, path), text)
  }
  commit(files = {}) {
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    git(this.top, 'add', '-A')
    git(this.top, 'commit', '-q', '--allow-empty', '-m', 'change')
    return git(this.top, 'rev-parse', 'HEAD')
  }
  get system() {
    return { ...REC.SYSTEM, stateDir: () => this.state, cwd: () => this.top, wall: () => this.now,
      newId: () => `r${String((this.ids += 1)).padStart(12, '0')}`, out: () => {}, err: () => {} }
  }
  lines(only, commit = 'HEAD') {
    return SPEC.specLines(this.top, EPIC, commit, only, this.system)
  }
  /** A done design attack (no guard layer: self-attested) with these findings. */
  async attack(findings) {
    expect(await REC.main(['start', '--kind', 'design-attack', '--epic', EPIC, '--commit', this.head], this.system)).toBe(0)
    expect(await REC.main(['done', '--id', `r${String(this.ids).padStart(12, '0')}`, '--findings', findings], this.system)).toBe(0)
  }
}
const one = (id, parts) => new Lab({ [`STORY-${id}-a.md`]: story(id, parts) })

describe('DW-1: a tight story passes', () => {
  it('the template-shaped story has no problem, and its evidence lines are not read', () => {
    expect(new Lab().lines()).toEqual([])
    const done = ['## Done When', '', '- [x] **DW-1** the helper returns one (test: `tests/a7.1.test.mjs`)',
      '      - → ran it, etc, TBD: 1 passed', '- [X] **DW-2** the log says so', '      (log line: `helper: one`)', '      - → seen', '']
    expect(one('7.1', { done }).lines()).toEqual([])
  })
  it('each evidence kind counts: screenshot, log line, live row, manual', () => {
    for (const evidence of ['(screenshot: `_evidence/a.png`)', '(log line: the run says ok)', '(live row R6)', '(live row R1 to R16: the PASS lines)', '(manual: the owner opens it)']) {
      const done = ['## Done When', '', `- [ ] **DW-1** it works ${evidence}`, '- [ ] **DW-2** it says so (test: tests/b.test.mjs)', '']
      expect(one('7.1', { done }).lines(), evidence).toEqual([])
    }
  })
  it('a split story (STORY-7.2a) is read, and a STORY-*.md off the pattern is a problem', () => {
    const lab = new Lab({ 'STORY-7.2a-split.md': story('7.2a', { goal: ['## Goal', '', 'Do it TBD.', ''] }), 'STORY-x.md': 'x' })
    expect(lab.lines()).toEqual([
      'spec: STORY-7.2a Goal: a vague word: "tbd"',
      'spec: STORY-STORY-x.md file: STORY-x.md: not a story file name (STORY-<epic>.<n>[a-z]-<name>.md)',
    ])
  })
})

describe('DW-1: each rule names its story and section', () => {
  it.each([
    ['goal', 'Goal'], ['tasks', 'Tasks'], ['done', 'Done When'], ['files', 'Files'],
  ])('no ## %s section', (key, section) => {
    expect(one('7.1', { [key]: null }).lines()).toContain(`spec: STORY-7.1 ${section}: missing`)
  })
  it('a section twice', () => {
    expect(one('7.1', { breaks: ['## Goal', '', 'again', ''] }).lines()).toContain('spec: STORY-7.1 Goal: 2 sections: a story has one')
  })
  it.each([
    ['opus', true], ['opus (two words)', true], ['haiku', true], ['sonnet (docs)', true], ['opus (three whole words)', false],
  ])('Model %s', (model, bad) => {
    const lines = one('7.1', { head: ['# s', '', `**Model**: ${model}`, '**Risk**: none', ''] }).lines()
    expect(lines.some((l) => l.startsWith('spec: STORY-7.1 Model:'))).toBe(bad)
  })
  it('no Model line, no Risk line, a Risk line of neither form', () => {
    expect(one('7.1', { head: ['# s', ''] }).lines()).toEqual(['spec: STORY-7.1 Model: no **Model**: line', 'spec: STORY-7.1 Risk: no **Risk**: line'])
    expect(one('7.1', { head: ['# s', '', '**Model**: sonnet', '**Risk**: low', ''] }).lines()).toEqual(['spec: STORY-7.1 Risk: low: none, or risky — <why>'])
  })
  it('a Done When section with no item', () => {
    expect(one('7.1', { done: ['## Done When', '', 'Nothing yet.', ''] }).lines()).toContain('spec: STORY-7.1 Done When: no item')
  })
  it('Tasks: no Files:, no Meets:, a DW met by no task, a Files path in no task', () => {
    const tasks = ['## Tasks', '', '- **T1** one (~30 min). Meets: DW-1.', '- **T2** two (~30 min). Files: `src/a7.1.mjs`.', '']
    expect(one('7.1', { tasks }).lines()).toEqual([
      'spec: STORY-7.1 Tasks: T1: no Files: with backticked paths or none',
      'spec: STORY-7.1 Tasks: T2: no Meets: with DW ids',
      'spec: STORY-7.1 Tasks: DW-2 is met by no task',
      "spec: STORY-7.1 Tasks: tests/a7.1.test.mjs is in no task's Files",
    ])
    expect(one('7.1', { tasks: ['## Tasks', '', 'Only words.', ''] }).lines()).toContain('spec: STORY-7.1 Tasks: no task')
    const none = ['## Tasks', '', '- **T1** a (~30 min). Files: `src/a7.1.mjs`, `tests/a7.1.test.mjs`. Meets: DW-1.', '- **T2** the base run (~10 min). Files: none. Meets: DW-2.', '']
    expect(one('7.1', { tasks: none }).lines()).toEqual([])
    const same = ['## Tasks', '', '- **T1** a (~30 min). Files: the same two. Meets: DW-1, DW-2.', '']
    expect(one('7.1', { tasks: same }).lines()).toContain('spec: STORY-7.1 Tasks: T1: no Files: with backticked paths or none')
  })
  it('Files: an item of no known kind, two paths in one item', () => {
    const files = ['## Files', '', '- Change: `src/a7.1.mjs`', '- Create: `src/a7.1.mjs`, `tests/a7.1.test.mjs`', '']
    const lines = one('7.1', { files }).lines()
    expect(lines.filter((l) => l.startsWith('spec: STORY-7.1 Files:'))).toHaveLength(2)
  })
})

describe('B-1: a Done When item with no evidence or no id', () => {
  it.each([
    ['(test) with no path', '- [ ] **DW-1** it works (test)'],
    ['(test: ) with nothing', '- [ ] **DW-1** it works (test: )'],
    ['no brackets at all', '- [ ] **DW-1** it works'],
  ])('%s: a problem', (_, item) => {
    const done = ['## Done When', '', item, '- [ ] **DW-2** two (test: `tests/a7.1.test.mjs`)', '']
    expect(one('7.1', { done }).lines()).toEqual([
      'spec: STORY-7.1 Done When: DW-1: names no evidence: (test: <path>), (screenshot: <path>), (log line: <text>), (live row R<n>) or (manual: <text>)',
    ])
  })
  it('an item with no DW id: a problem naming its text', () => {
    const done = ['## Done When', '', '- [ ] it works (test: `tests/a7.1.test.mjs`)', '- [ ] **DW-1** one (test: `t/a.mjs`)', '- [ ] **DW-2** two (test: `t/b.mjs`)', '']
    expect(one('7.1', { done }).lines()).toEqual(['spec: STORY-7.1 Done When: "it works (test: `tests/a7.1.test.mjs`)": no DW-<n> id at its start'])
  })
})

describe('B-2: Files are paths, and VAGUE words are whole words', () => {
  it.each([
    ['a folder', 'kit/core/.saen/', 'a folder, not one path'],
    ['a glob', 'tests/kit/*.test.mjs', 'a pattern or a folder, not one path'],
    ['a question mark', 'src/a?.mjs', 'a pattern or a folder, not one path'],
    ['dots', 'src/.../a.mjs', 'a pattern or a folder, not one path'],
  ])('%s in Files and in a task: problems', (_, path, why) => {
    const files = ['## Files', '', `- Modify: \`${path}\``, `- Create: \`src/a7.1.mjs\``, `- Create: \`tests/a7.1.test.mjs\``, '']
    const tasks = ['## Tasks', '', `- **T1** a (~30 min). Files: \`${path}\`, \`src/a7.1.mjs\`, \`tests/a7.1.test.mjs\`. Meets: DW-1, DW-2.`, '']
    expect(one('7.1', { files, tasks }).lines()).toEqual([`spec: STORY-7.1 Files: ${path}: ${why}`, `spec: STORY-7.1 Tasks: T1: ${path}: ${why}`])
  })
  it.each(SPEC.VAGUE)('the word %s in Goal is a problem, any case', (word) => {
    const goal = ['## Goal', '', `Read the file, ${word.toUpperCase()}.`, '']
    expect(one('7.1', { goal }).lines()).toEqual([`spec: STORY-7.1 Goal: a vague word: "${word.toLowerCase()}"`])
  })
  it('fetch is not etc, decides is not decide, and the words are read in Tasks, Done When and Files too', () => {
    expect(one('7.1', { goal: ['## Goal', '', 'fetch the page; the owner decides; a todolist; etcetera.', ''] }).lines()).toEqual([])
    const lines = one('7.1', {
      tasks: ['## Tasks', '', '- **T1** a, if needed (~30 min). Files: `src/a7.1.mjs`, `tests/a7.1.test.mjs`. Meets: DW-1, DW-2.', ''],
      files: ['## Files', '', '- Create: `src/a7.1.mjs` (and so on)', '- Create: `tests/a7.1.test.mjs`', ''],
    }).lines()
    expect(lines).toEqual(['spec: STORY-7.1 Tasks: a vague word: "if needed"', 'spec: STORY-7.1 Files: a vague word: "and so on"'])
  })
})

describe('DW-1: risky stories and B-3', () => {
  it('B-3: Risk none with a Files path under a riskyPaths.auth pattern: a problem naming the pattern (and the break-it list)', () => {
    const files = ['## Files', '', '- Create: `src/auth/login.mjs`', '- Create: `tests/a7.1.test.mjs`', '']
    const tasks = ['## Tasks', '', '- **T1** a (~30 min). Files: `src/auth/login.mjs`, `tests/a7.1.test.mjs`. Meets: DW-1, DW-2.', '']
    expect(one('7.1', { files, tasks }).lines()).toEqual([
      'spec: STORY-7.1 Risk: none, but src/auth/login.mjs fits riskyPaths.auth pattern src/auth/**',
      'spec: STORY-7.1 Break-it list: missing (a risky story has one)',
    ])
    expect(one('7.1', { files, tasks, head: riskyHead('7.1'), breaks: BREAKS }).lines()).toEqual([])
  })
  it('a risky story needs 3 break-it items, each - [ ] **B-<n>**', () => {
    const breaks = ['## Break-it list', '', '- [ ] **B-1** one: refused.', '- an unboxed case', '']
    expect(one('7.1', { head: riskyHead('7.1'), breaks }).lines()).toEqual([
      'spec: STORY-7.1 Break-it list: "an unboxed case": not - [ ] **B-<n>** ...',
      'spec: STORY-7.1 Break-it list: 1 items: a risky story has at least 3',
    ])
    expect(one('7.1', { head: riskyHead('7.1') }).lines()).toEqual(['spec: STORY-7.1 Break-it list: missing (a risky story has one)'])
  })
  it('the default refs\' riskyPaths are read, never the work tree\'s', () => {
    const files = ['## Files', '', '- Create: `src/pay.mjs`', '- Create: `tests/a7.1.test.mjs`', '']
    const tasks = ['## Tasks', '', '- **T1** a (~30 min). Files: `src/pay.mjs`, `tests/a7.1.test.mjs`. Meets: DW-1, DW-2.', '']
    const lab = new Lab({ 'STORY-7.1-a.md': story('7.1', { files, tasks }) }, {})
    expect(lab.lines()).toEqual([])
    lab.write('.saen/process.json', JSON.stringify(RISKY)) // not committed
    expect(lab.lines()).toEqual([])
    git(lab.top, 'checkout', '-q', '-b', 'feature/epic-7-demo')
    lab.commit() // the branch's own copy commits it; main still has none
    expect(lab.lines()).toEqual([])
  })
})

describe('DW-2: finding ids recorded against a story', () => {
  it('a risky story\'s break-it list names each finding id a done design attack recorded against it', async () => {
    const lab = new Lab({ 'STORY-7.1-a.md': story('7.1', { head: riskyHead('7.1'), breaks: BREAKS }), 'STORY-7.2-b.md': story('7.2') })
    await lab.attack('7.1-H1,7.1-M2,E-L1')
    expect(lab.lines()).toEqual([
      "spec: STORY-7.1 Break-it list: the design attack's finding 7.1-H1 is not named",
      "spec: STORY-7.1 Break-it list: the design attack's finding 7.1-M2 is not named",
    ])
    const named = [...BREAKS.slice(0, -1), '- [ ] **B-4** the attack\'s 7.1-H1 and 7.1-M2: refused.', '']
    lab.commit({ [`docs/epics/${EPIC}/stories/STORY-7.1-a.md`]: story('7.1', { head: riskyHead('7.1'), breaks: named }) })
    expect(lab.lines()).toEqual([])
    expect(lab.lines('7.2')).toEqual([])
  })
  it('F-M6: only an attack that covers the plan judged counts: an older attack of another plan asks for nothing', async () => {
    const lab = new Lab({ 'STORY-7.1-a.md': story('7.1', { head: riskyHead('7.1'), breaks: BREAKS }) })
    await lab.attack('7.1-H1') // on the first plan
    const first = lab.head
    expect(lab.lines()).toEqual(["spec: STORY-7.1 Break-it list: the design attack's finding 7.1-H1 is not named"])
    lab.head = lab.commit({ [`docs/epics/${EPIC}/BATCHES.md`]: '# batches\n\nA new plan line.\n' }) // a new plan
    await lab.attack('none') // the attack of the new plan
    expect(lab.lines()).toEqual([])
    expect(lab.lines(undefined, first)).toEqual(["spec: STORY-7.1 Break-it list: the design attack's finding 7.1-H1 is not named"])
  })
})

describe('specLines: the commit judged and one story', () => {
  it('reads the commit, never the work tree; `only` gives one story\'s lines', () => {
    const lab = new Lab({ 'STORY-7.1-a.md': story('7.1'), 'STORY-7.2-b.md': story('7.2', { goal: ['## Goal', '', 'etc', ''] }) })
    expect(lab.lines('7.1')).toEqual([])
    expect(lab.lines('7.2')).toEqual(['spec: STORY-7.2 Goal: a vague word: "etc"'])
    expect(lab.lines('7.9')).toEqual([`spec: STORY-7.9 file: no story file at ${lab.head.slice(0, 12)}`])
    lab.write(`docs/epics/${EPIC}/stories/STORY-7.1-a.md`, 'nothing')
    expect(lab.lines('7.1')).toEqual([])
    expect(() => SPEC.specLines(lab.top, '8-none', 'HEAD', undefined, lab.system)).toThrow(/has no docs\/epics\/8-none/)
    expect(() => lab.lines(undefined, 'no-such-ref')).toThrow(/not a commit/)
  })
})

describe('R6: the live proof row\'s fixture', () => {
  it('four bad stories: every problem is named; the fixed plan passes the spec part', () => {
    const risky = ['## Files', '', '- Create: `src/auth/a.mjs`', '- Create: `tests/a7.4.test.mjs`', '']
    const lab = new Lab({
      'STORY-7.1-a.md': story('7.1', { head: ['# s', '', '**Model**: sonnet', ''] }),
      'STORY-7.2-b.md': story('7.2', { done: ['## Done When', '', '- [ ] **DW-1** it works', '- [ ] **DW-2** two (test: `t/b.mjs`)', ''] }),
      'STORY-7.3-c.md': story('7.3', { files: ['## Files', '', '- Create: `src/a7.3.mjs` TBD', '- Create: `tests/a7.3.test.mjs`', ''] }),
      'STORY-7.4-d.md': story('7.4', { files: risky, tasks: ['## Tasks', '', '- **T1** a (~30 min). Files: `src/auth/a.mjs`, `tests/a7.4.test.mjs`. Meets: DW-1, DW-2.', ''] }),
    })
    const lines = lab.lines()
    expect(lines.some((l) => l.startsWith('spec: STORY-7.1 Risk: no **Risk**: line'))).toBe(true)
    expect(lines.some((l) => l.startsWith('spec: STORY-7.2 Done When: DW-1: names no evidence'))).toBe(true)
    expect(lines).toContain('spec: STORY-7.3 Files: a vague word: "tbd"')
    expect(lines).toContain('spec: STORY-7.4 Break-it list: missing (a risky story has one)')
    for (const name of ['STORY-7.1-a.md', 'STORY-7.2-b.md', 'STORY-7.3-c.md']) {
      lab.write(`docs/epics/${EPIC}/stories/${name}`, story(/STORY-([\d.]+)-/.exec(name)[1]))
    }
    lab.write(`docs/epics/${EPIC}/stories/STORY-7.4-d.md`, story('7.4', { head: riskyHead('7.4'), breaks: BREAKS, files: risky,
      tasks: ['## Tasks', '', '- **T1** a (~30 min). Files: `src/auth/a.mjs`, `tests/a7.4.test.mjs`. Meets: DW-1, DW-2.', ''] }))
    lab.commit()
    expect(lab.lines()).toEqual([])
  })
})
