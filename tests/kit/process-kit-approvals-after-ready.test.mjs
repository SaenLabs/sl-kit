/**
 * process-kit-approvals-after-ready.test.mjs: story 119.9 (kit 1.9.8), a change to an approved story after the Ready
 * answer goes back to the owner (approvals-after-ready.mjs with approvals-spec.mjs, THE SPEC).
 *
 * DW-1: the compared set (Done When, Files, Break-it list, the Risk and Model lines, BATCHES.md's contracts and limits
 * tables); DW-2: the normalisation; DW-3: no reworded line passes, an added story keeps 1.9.7's exemptions, a ruling
 * counts only from BATCHES.md at the Ready commit or with an owner quote; DW-6: the PR report lists each change with the
 * answer that approved it, and an epic with rules198 false keeps 1.9.7's rule (H11). Break-it B-1 to B-4, B-6 (the core
 * gate's part), B-7 and B-8.
 *
 * Each case makes a real git repo in a temporary folder: a kit lock at 1.9.8 on `main` (so rules198 holds), then epic
 * `docs/epics/12-demo/` with its records, two stories and BATCHES.md, and a session log in a temporary home. The owner
 * types the Plan answer at 10:01 and the Ready answer at 10:03 on 2026-12-08; later commits change the plan.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'
import * as R from '../../kit/core/.saen/approvals-after-ready.mjs'
import * as P from '../../kit/core/.saen/approvals-spec.mjs'
import * as M from '../../kit/core/.saen/approvals-mockups.mjs'

const S1 = 'dddddddd-0000-4000-8000-000000000001'
const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const PLAN = 'approve the demo plan'
const READY = 'ready to implement it now'
const OK = { allowed: true, why: 'approved' }

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-after-ready-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder
const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const r = spawnSync('git', [...who, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files, remove = []) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
  for (const path of remove) rmSync(join(root, path))
}
function commitAt(root, files, date, remove = []) {
  put(root, files, remove)
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'change'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })

const DONE = ['- [ ] **DW-1** one thing works (test: `tests/a.test.mjs`)', '- [ ] **DW-2** two things work (test: `tests/b.test.mjs`)']
const FILES = ['- Create: `src/a.mjs`', '- Modify: `src/b.mjs`']
const BREAK = ['- [ ] **B-1** a bad input: refused.', '- [ ] **B-2** an empty input: refused.']
// The Tasks section: story 119.8's Ready gate (plan-spec.mjs) needs it on every story of a plan under rules198.
const TASKS = ['- **T1** the first (~30 min). Files: `src/a.mjs`. Meets: DW-1.', '- **T2** the second (~30 min). Files: `src/b.mjs`. Meets: DW-2.']
const TASKS_DW3 = [...TASKS, '- **T3** the third (~30 min). Files: `src/a.mjs`. Meets: DW-3.']
const storyText = ({ id = '12.1', done = DONE, files = FILES, brk = BREAK, risk = 'none', model = 'sonnet', tasks = TASKS, tail = '' } = {}) => [
  `# Story ${id}: a`, '', `**Model**: ${model}`, `**Risk**: ${risk}`, '', '## Goal', '', 'Build it.', '', '## Screens and flow', '', 'No UI', '',
  '## Tasks', '', ...tasks, '',
  '## Done When', '', ...done, '', '## Break-it list', '', ...brk, '', '## Files', '', ...files, '', tail,
].join('\n')
const LIMITS = '| A limit | 10 min | `tests/a.test.mjs` |'
const batchesText = ({ limit = LIMITS, contract = '| The reader | `read(top)` | 12.1 |', rulings = ['- **R1**: the first ruling.'] } = {}) => [
  '# Epic 12: batches', '', '## Contracts fixed by this plan', '', '| Contract | Value | Written by |', '|---|---|---|', contract, '',
  'A paragraph about the threat model, not a table row.', '', '## Limits shared across stories', '', '| Limit | Value | Test |', '|---|---|---|', limit, '',
  '## Lead rulings', '', ...rulings, '',
].join('\n')
const readme = (ready = READY) => [
  '# Epic 12', '', '## Approvals', '',
  `- **Plan approved**: 2026-12-08, the owner: "${PLAN}" (session ${S1})`,
  '- **UI approved**: not needed: no screens',
  `- **Ready to implement**: 2026-12-08, the owner: "${ready}" (session ${S1})`, '',
].join('\n')
const STORY = (id) => `${EPIC}/stories/STORY-${id}-a.md`

const RECORD = join(dirname(new URL(import.meta.url).pathname), '..', '..', 'kit', 'core', '.saen', 'review-record.mjs')
/** A done design attack on the plan at HEAD (story 119.8's Ready gate needs one under rules198), recorded through
 * review-record.mjs's own command in the test's state folder; no guard layer here, so it is self-attested. */
function attack(root) {
  const run = (args) => {
    const r = spawnSync(process.execPath, [RECORD, ...args], { cwd: root, encoding: 'utf8', env: { ...ENV, SAEN_STATE_DIR: process.env.SAEN_STATE_DIR } })
    if (r.status !== 0) throw new Error(`review-record ${args.join(' ')}: ${r.stdout}${r.stderr}`)
    return r.stdout.trim().split('\n').at(-1)
  }
  const id = run(['start', '--kind', 'design-attack', '--epic', FOLDER, '--commit', git(root, ['rev-parse', 'HEAD'])])
  run(['done', '--id', id, '--findings', 'none'])
}

/** Epic 12 approved at 10:03 under a kit lock of `kit` (1.9.8: rules198 holds; 1.9.7: it does not). */
function lab({ kit = '1.9.8', recordAt = null } = {}) {
  const base = temp()
  const [root, home] = [join(base, 'repo'), join(base, 'home')]
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  commitAt(root, {
    '.saen/process.json': { approvals: { since: '2026-12-01' } },
    '.saen/process-kit.lock.json': { schemaVersion: 1, kitVersion: kit, layers: ['core'], files: {} },
  }, '2026-12-04T12:00:00Z')
  commitAt(root, {
    [`${EPIC}/README.md`]: recordAt === null ? readme() : '# Epic 12\n\n## Approvals\n\n', [`${EPIC}/BATCHES.md`]: batchesText(),
    [STORY('12.1')]: storyText(), [STORY('12.2')]: storyText({ id: '12.2' }),
  }, '2026-12-05T12:00:00Z')
  if (recordAt !== null) commitAt(root, { [`${EPIC}/README.md`]: readme() }, at(recordAt)) // the records committed after the answers
  attack(root)
  const file = join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), `${S1}.jsonl`)
  const log = (lines) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  }
  const answers = [typed(PLAN, 1), typed(READY, 3)]
  const system = { ...T.SYSTEM, home: () => home, env: () => undefined }
  const verdict = (lines = answers) => {
    log(lines)
    return A.gate({ repo: root, story: '12.1', transcriptPath: file }, system)
  }
  const later = (files, minute, remove) => commitAt(root, files, at(minute), remove)
  const head = () => git(root, ['rev-parse', 'HEAD'])
  return { root, home, file, log, answers, system, verdict, later, head }
}
const planLine = (l) => l.verdict().lines?.find((line) => line.startsWith('approvals: Plan approved: ')) ?? null

describe('DW-1, B-1 to B-4: a line added, changed or removed in the compared set needs a new answer', () => {
  it('with no change after Ready the epic is approved (and under rules198)', () => {
    const l = lab()
    expect(l.verdict()).toMatchObject(OK)
  })
  it('B-1: a Done When line made stricter by one word is refused, naming the story and the section', () => {
    const l = lab()
    l.later({ [STORY('12.1')]: storyText({ done: [DONE[0].replace('one thing works', 'one thing works fast'), DONE[1]] }) }, 5)
    expect(planLine(l)).toMatch(/^approvals: Plan approved: story 12\.1: a line of "## Done When" was removed after Ready: .*show the owner the plan page again/)
  })
  it('DW-1: a Done When line added is refused (1.9.7 passed it)', () => {
    const l = lab()
    l.later({ [STORY('12.1')]: storyText({ done: [...DONE, '- [ ] **DW-3** three (test: `tests/c.test.mjs`)'] }) }, 5)
    expect(planLine(l)).toContain('story 12.1: a line of "## Done When" was added after Ready: "- [ ] **DW-3** three')
  })
  it('B-2: a Files line added is refused; the Files reordered only passes', () => {
    const l = lab()
    l.later({ [STORY('12.1')]: storyText({ files: [FILES[1], FILES[0]] }) }, 5)
    expect(l.verdict()).toMatchObject(OK)
    l.later({ [STORY('12.1')]: storyText({ files: [FILES[1], FILES[0], '- Create: `src/c.mjs`'] }) }, 6)
    expect(planLine(l)).toContain('story 12.1: a line of "## Files" was added after Ready: "- Create: `src/c.mjs`"')
  })
  it('B-3: the Risk line changed to risky, or the Model line to opus, is refused', () => {
    const l = lab()
    l.later({ [STORY('12.2')]: storyText({ id: '12.2', risk: 'risky — auth' }) }, 5)
    expect(planLine(l)).toContain('story 12.2: its **Risk**: line was removed after Ready: "**Risk**: none"')
    const m = lab()
    m.later({ [STORY('12.1')]: storyText({ model: 'opus (approvals and the guard)' }) }, 5)
    expect(planLine(m)).toContain('story 12.1: its **Model**: line was removed after Ready: "**Model**: sonnet"')
  })
  it('B-4: a break-it item reworded is refused', () => {
    const l = lab()
    l.later({ [STORY('12.1')]: storyText({ brk: [BREAK[0].replace('refused', 'refused at once'), BREAK[1]] }) }, 5)
    expect(planLine(l)).toContain('story 12.1: a line of "## Break-it list" was removed after Ready')
  })
  it('B-4: a limits-table value changed in BATCHES.md is refused; a contracts row too', () => {
    const l = lab()
    l.later({ [`${EPIC}/BATCHES.md`]: batchesText({ limit: LIMITS.replace('10 min', '20 min') }) }, 5)
    expect(planLine(l)).toContain('BATCHES.md: a line of "## Limits shared across stories" was removed after Ready: "| A limit | 10 min |')
    const m = lab()
    m.later({ [`${EPIC}/BATCHES.md`]: batchesText({ contract: '| The reader | `read(top, epic)` | 12.1 |' }) }, 5)
    expect(planLine(m)).toContain('BATCHES.md: a line of "## Contracts fixed by this plan" was removed after Ready')
  })
  it('BATCHES.md text outside the two tables (a paragraph, a new ruling) is not compared', () => {
    const l = lab()
    const text = batchesText({ rulings: ['- **R1**: the first ruling.', '- **R2**: a second ruling.'] }).replace('not a table row', 'still not a table row')
    l.later({ [`${EPIC}/BATCHES.md`]: text }, 5)
    expect(l.verdict()).toMatchObject(OK)
  })
  it('a story removed, or a Break-it heading doubled, is refused', () => {
    const l = lab()
    l.later({}, 5, [STORY('12.2')])
    expect(planLine(l)).toContain('story 12.2 was removed after Ready')
    const m = lab()
    m.later({ [STORY('12.1')]: storyText({ tail: '## Break-it list\n\n- [ ] **B-3** more\n' }) }, 5)
    expect(planLine(m)).toContain('story 12.1: the "## Break-it list" heading is gone, added or doubled after Ready')
  })
})

describe('DW-2, B-8: the normalisation', () => {
  it('ticks, the unverified mark, indented evidence lines and a Verification Report pass', () => {
    const l = lab()
    const done = [
      DONE[0].replace('- [ ]', '- [x]'), '      - → tests/a.test.mjs "one thing works" passes',
      DONE[1].replace('- [ ]', '- [⚠️ unverified — no log]'),
    ]
    const brk = [BREAK[0].replace('- [ ]', '- [X]'), '  - → tests/a.test.mjs "refused"', BREAK[1]]
    const report = '## Verification Report\n\n### Done When\n\n- [x] **DW-9** a line in the report\n\n**Risk**: risky — in the report\n'
    l.later({ [STORY('12.1')]: storyText({ done, brk, tail: report }) }, 5)
    expect(l.verdict()).toMatchObject(OK)
  })
  it('F-H2: an evidence block of two lines, the second indented deeper, is not compared', () => {
    const l = lab()
    const done = [DONE[0].replace('- [ ]', '- [x]'), '      - → tests/a.test.mjs "one thing works" passes', '        and the log line shows it (run 3)',
      DONE[1].replace('- [ ]', '- [x]'), '  - → tests/b.test.mjs passes', '', '      the second line after a blank one']
    const brk = [BREAK[0].replace('- [ ]', '- [x]'), '  - → refused, as the test shows', '    with the refusal text', BREAK[1]]
    l.later({ [STORY('12.1')]: storyText({ done, brk }) }, 5)
    expect(l.verdict()).toMatchObject(OK)
  })
  it('B-8: a tick with an evidence line that also rewrites the Done When text beside it is refused', () => {
    const l = lab()
    const done = [DONE[0].replace('- [ ] **DW-1** one thing works', '- [x] **DW-1** one thing mostly works'), '      - → tests/a.test.mjs passes', DONE[1]]
    l.later({ [STORY('12.1')]: storyText({ done }) }, 5)
    expect(planLine(l)).toContain('story 12.1: a line of "## Done When" was removed after Ready: "- [ ] **DW-1** one thing works')
  })
  it('a struck line counts as removed', () => {
    const l = lab()
    l.later({ [STORY('12.1')]: storyText({ done: [DONE[0], `- [ ] ~~**DW-2** two things work~~ (test: \`tests/b.test.mjs\`)`] }) }, 5)
    expect(planLine(l)).toContain('story 12.1: a line of "## Done When" was removed after Ready: "- [ ] **DW-2** two things work')
  })
  it('specOf reads Files as a set and the rest line by line', () => {
    const one = P.specOf(storyText({ files: [FILES[1], `  ${FILES[0]}`, FILES[1]] }))
    expect(one.get('Files').lines).toEqual([FILES[0], FILES[1]].sort())
    expect(P.specOf(storyText({ done: [DONE[1], DONE[0]] })).get('Done When').lines).toEqual([DONE[1], DONE[0]])
  })
})

describe('DW-3, B-7: rulings and added stories', () => {
  const added = (text) => ({ [`${EPIC}/stories/STORY-12.3-c.md`]: text })
  it('a reworded Done When line whose section names a ruling (R107 in 1.9.7) is refused', () => {
    const l = lab()
    l.later({ [STORY('12.1')]: storyText({ done: [DONE[0].replace('works', 'works (R1)'), DONE[1]] }) }, 5)
    expect(planLine(l)).toContain('story 12.1: a line of "## Done When" was removed after Ready')
  })
  it('an added story with a Fixes batch check line, or naming a ruling BATCHES.md held at Ready, passes', () => {
    const l = lab()
    l.later(added(`${storyText({ id: '12.3' })}\n**Fixes batch check**: batch 1\n`), 5)
    expect(l.verdict()).toMatchObject(OK)
    l.later(added(`${storyText({ id: '12.3' })}\nAdded under R1.\n`), 6)
    expect(l.verdict()).toMatchObject(OK)
  })
  it('B-7: an added story naming R9, a ruling a builder wrote into BATCHES.md after Ready, is not counted', () => {
    const l = lab()
    l.later({ ...added(`${storyText({ id: '12.3' })}\nAdded under R9.\n`), [`${EPIC}/BATCHES.md`]: batchesText({ rulings: ['- **R1**: the first ruling.', '- **R9**: add 12.3.'] }) }, 5)
    expect(planLine(l)).toContain('story 12.3 was added after Ready')
  })
  it('a ruling added after Ready counts when its item quotes an owner message typed after the Ready answer', () => {
    const l = lab()
    const quote = 'add the story for the reader please'
    const rulings = ['- **R1**: the first ruling.', `- **R9**: 12.3 added (owner ruling, "${quote}").`]
    l.later({ ...added(`${storyText({ id: '12.3' })}\nAdded under R9.\n`), [`${EPIC}/BATCHES.md`]: batchesText({ rulings }) }, 5)
    const judge = (lines) => {
      l.log(lines)
      const states = {}
      const stories = [...M.storiesAt(l.root, l.head(), FOLDER)].map(([id, text]) => ({ id, text }))
      const scope = { chosen: [{ key: 'ready', session: S1, message: { time: Date.parse(at(3)) } }] }
      R.afterReadyPlan({ found: { copy: { commit: l.head() }, folder: FOLDER }, top: l.root, scope, stories, states, system: l.system })
      return states.plan ?? null
    }
    expect(judge(l.answers)).toContain('story 12.3 was added after Ready')
    expect(judge([...l.answers, typed(`yes, ${quote}`, 4)])).toBe(null)
    // a quote typed before the Ready answer does not count
    expect(judge([typed(`yes, ${quote}`, 0), ...l.answers])).toContain('story 12.3 was added after Ready')
  })
})

describe('B-6 (the core gate): an edit made with the guard off, or merged in, is not approved', () => {
  it('a Files line changed on another branch and merged into main: the gate says not approved', () => {
    const l = lab()
    git(l.root, ['switch', '-q', '-c', 'story/12.1-a'])
    l.later({ [STORY('12.1')]: storyText({ files: [FILES[0], '- Modify: `src/other.mjs`'] }) }, 5)
    git(l.root, ['switch', '-q', 'main'])
    git(l.root, ['merge', '-q', '--no-ff', '-m', 'merge', 'story/12.1-a'], { GIT_COMMITTER_DATE: at(6), GIT_AUTHOR_DATE: at(6) })
    expect(planLine(l)).toContain('story 12.1: a line of "## Files" was removed after Ready')
  })
})

describe('a new Ready answer recorded with the change lifts the refusal', () => {
  it('the owner answers again and the README record is committed with the change: approved', () => {
    const l = lab()
    const done = [...DONE, '- [ ] **DW-3** three (test: `tests/c.test.mjs`)']
    l.later({ [STORY('12.1')]: storyText({ done, tasks: TASKS_DW3 }) }, 5)
    expect(planLine(l)).toContain('was added after Ready')
    attack(l.root) // 119.8: the new Ready record counts only on a plan with its own design attack (ruling R1)
    const again = 'ready to implement with DW-3 added'
    const answers = [...l.answers, typed(again, 7)]
    l.log(answers)
    l.later({ [`${EPIC}/README.md`]: readme(again) }, 8)
    expect(l.verdict(answers)).toMatchObject(OK)
  })
  it('a new Ready line with the words of the older answer does not move the approved plan; a newer answer does', () => {
    const l = lab({ recordAt: 4 })
    const done = [...DONE, '- [ ] **DW-3** three (test: `tests/c.test.mjs`)']
    l.later({ [STORY('12.1')]: storyText({ done, tasks: TASKS_DW3 }), [`${EPIC}/README.md`]: readme('ready to implement it') }, 5) // a part of the 10:03 answer
    expect(planLine(l)).toContain('ask the owner the Ready question again')
    attack(l.root) // 119.8: the new Ready record counts only on a plan with its own design attack (ruling R1)
    const again = 'ready to implement with DW-3 added'
    const answers = [...l.answers, typed(again, 7)]
    l.later({ [`${EPIC}/README.md`]: readme(again) }, 8)
    expect(l.verdict(answers)).toMatchObject(OK)
  })
  it('a Ready line written by an agent with words the owner never typed is not approved', () => {
    const l = lab()
    l.later({ [STORY('12.1')]: storyText({ done: [...DONE, '- [ ] **DW-3** three'] }), [`${EPIC}/README.md`]: readme('ready to implement the agent says') }, 5)
    expect(l.verdict().allowed).toBe(false)
  })
})

describe('DW-6, H11: the PR report, and an epic with rules198 false', () => {
  it('lists each change with the answer that approved it, and the ones that need a new answer', () => {
    const l = lab()
    l.later({ [STORY('12.1')]: storyText({ done: [...DONE, '- [ ] **DW-3** three'] }) }, 5)
    const again = 'ready to implement with DW-3 added'
    l.later({ [`${EPIC}/README.md`]: readme(again) }, 8)
    l.later({ [STORY('12.2')]: storyText({ id: '12.2', files: [...FILES, '- Create: `src/d.mjs`'] }) }, 9)
    expect(R.storySection(l.root, [FOLDER], l.system).split('\n')).toEqual([
      `- story 12.1: a line of "## Done When" was added after Ready: "- ? ? **DW-3** three": approved by the answer **Ready to implement**: 2026-12-08, the owner: "${again}"`,
      '- story 12.2: a line of "## Files" was added after Ready: "- Create: ?src/d.mjs?": needs a new plan answer',
    ])
  })
  it('with rules198 false (a 1.9.7 lock): an added Done When or Files line passes, a removed line is refused, the report is 1.9.7\'s', () => {
    const l = lab({ kit: '1.9.7' })
    l.later({ [STORY('12.1')]: storyText({ done: [...DONE, '- [ ] **DW-3** three'], files: [...FILES, '- Create: `src/c.mjs`'], risk: 'risky — auth' }) }, 5)
    expect(l.verdict()).toMatchObject(OK)
    l.later({ [STORY('12.1')]: storyText({ done: [DONE[0]] }) }, 6)
    expect(planLine(l)).toContain('story 12.1 lost a Done When line after Ready')
    expect(R.storySection(l.root, [FOLDER], l.system)).toBe('- story 12.1: Done When line changed or removed "- ? ? **DW-2** two things work (test: ?tests/b.test.mjs?)": needs a new plan answer')
  })
  it('storyChanges without its fourth argument keeps the 1.9.7 rows', () => {
    const rows = R.storyChanges(new Map([['12.1', storyText()]]), new Map([['12.1', storyText({ files: [] })]]), new Set())
    expect(rows).toEqual([])
  })
})

describe('the sizes', () => {
  it('approvals-after-ready.mjs and approvals-spec.mjs stay at or under 500 lines', () => {
    for (const name of ['approvals-after-ready.mjs', 'approvals-spec.mjs']) {
      const text = readFileSync(join(__dirname, '..', '..', 'kit', 'core', '.saen', name), 'utf8')
      expect(text.split('\n').length - 1, name).toBeLessThanOrEqual(500)
    }
  })
})
