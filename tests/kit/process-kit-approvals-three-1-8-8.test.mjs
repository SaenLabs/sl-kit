/**
 * process-kit-approvals-three-1-8-8.test.mjs: story 112.10 (kit 1.9.0, in its 1.8.8 form), three approvals per epic.
 *
 * DW-1: after the Ready record a changed mockup no longer refuses; before it, as 1.8.7. DW-4, DW-9: a BRIEF.md changed
 * after the Plan answer passes unless a line under In scope or Out of scope is added, removed or changed, or a heading
 * is missing or doubled; a story file added or removed, or a Done When line gone, after Ready refuses.
 * DW-5: the approved brief is found by its hash in the history, or the 1.8.7 refusal stands. DW-6: a yes typed in
 * another session counts when the record names it. DW-8: prMockupCheck recomputes the list at the PR head. DW-10: after
 * Ready only a mockup that was there at the UI answer may change. DW-12: the sizes.
 *
 * Each case makes a real git repo in a temporary folder with epic `docs/epics/12-demo/` and a session log in a
 * temporary home. The owner's messages are typed at 10:01 (Plan), 10:02 (UI) and 10:03 (Ready).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'
import * as R from '../../kit/core/.saen/approvals-after-ready.mjs'
import * as M from '../../kit/core/.saen/approvals-mockups.mjs'

const S1 = 'ccccccc1-0000-4000-8000-000000000001'
const S2 = 'ccccccc2-0000-4000-8000-000000000002'
const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const MOCK = `${EPIC}/_evidence/mockups`
const PLAN = 'approve the demo plan'
const UI = 'the screens are approved'
const READY = 'ready to implement it now'
const OK = { allowed: true, why: 'approved' }
const UI_TIME = Date.parse('2026-12-08T10:02:00Z')
const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')

const BRIEF = ['# Brief', '', '## Scope', '', '### In scope', '', '- one', '- two', '', '### Out of scope', '', '- not this', '', '## Notes', '', 'first text', ''].join('\n')
const brief = (change) => change(BRIEF)

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-three-')))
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
function commitAt(root, files, date, remove = []) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
  for (const path of remove) rmSync(join(root, path))
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'change'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
const at = (m, s = 0) => `2026-12-08T10:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.000Z`
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })
const FIRST = [typed(PLAN, 1), typed(UI, 2)]
const ALL = [...FIRST, typed(READY, 3)]

const story = (links, done = ['- [ ] **DW-1** one', '- [ ] **DW-2** two']) =>
  `# Story 12.1: a\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\n${links.map((l) => `- [x](../_evidence/mockups/${l})`).join('\n')}\n\n## Done When\n\n${done.join('\n')}\n`
const NO_UI = '# Story 12.2: b\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\nNo UI\n\n## Done When\n\n- [ ] **DW-1** x\n'
const readme = (hash, { ready = true, ui = true } = {}) => [
  '# Epic 12', '', '## Approvals', '',
  `- **Plan approved**: 2026-12-08, the owner: "${PLAN}" (brief ${hash}) (session ${S1})`,
  ...(ui ? [`- **UI approved**: 2026-12-08, the owner: "${UI}" (session ${S1})`] : []),
  ...(ready ? [`- **Ready to implement**: 2026-12-08, the owner: "${READY}" (session ${S1})`] : []), '',
].join('\n')

/** Epic 12: one story with two mockups, both committed the day before the answers. */
function lab({ hash, ready = true, ui = true } = {}) {
  const base = temp()
  const [root, home] = [join(base, 'repo'), join(base, 'home')]
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  const approved = hash ?? A.briefHash(BRIEF)
  commitAt(root, {
    [`${EPIC}/README.md`]: readme(approved, { ready, ui }), [`${EPIC}/BRIEF.md`]: BRIEF,
    [`${EPIC}/stories/STORY-12.1-a.md`]: story(['list.png', 'new.png']), [`${EPIC}/stories/STORY-12.2-b.md`]: NO_UI,
    '.saen/process.json': { approvals: { since: '2026-12-01' } },
  }, '2026-12-05T12:00:00Z')
  commitAt(root, { '.saen/process-kit.lock.json': { schemaVersion: 1, kitVersion: '1.8.4', layers: ['core'], files: {} } }, '2026-12-06T12:00:00Z')
  commitAt(root, { [`${MOCK}/list.png`]: 'a picture', [`${MOCK}/new.png`]: 'a picture' }, '2026-12-07T12:00:00Z')
  const file = join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'), `${S1}.jsonl`)
  const log = (lines) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  }
  const verdict = (lines = ALL) => {
    log(lines)
    return A.gate({ repo: root, story: '12.1', transcriptPath: file }, { ...T.SYSTEM, home: () => home })
  }
  const later = (files, minute, remove) => commitAt(root, files, `2026-12-08T10:${String(minute).padStart(2, '0')}:00Z`, remove)
  const system = { ...T.SYSTEM, home: () => home, env: () => undefined }
  return { root, home, system, log, verdict, later, head: () => git(root, ['rev-parse', 'HEAD']) }
}
const LATE = (name) => `approvals: UI approved: 12.1's mockup _evidence/mockups/${name} was added after the approval; show it on the plan page and ask a new question that names what changed`
const CHANGED = (hash) => `approvals: Plan approved: BRIEF.md changed since the plan approval (brief ${hash}); show the owner the plan page again`

/** list.png (first committed the day before the answers) moved to moved.png after the UI answer. */
function moved(l) {
  l.later({ [`${MOCK}/moved.png`]: 'a picture', [`${EPIC}/stories/STORY-12.1-a.md`]: story(['moved.png', 'new.png']) }, 5, [`${MOCK}/list.png`])
}

describe('DW-1: after Ready a changed mockup no longer refuses', () => {
  it('before Ready: a mockup moved to a new path is refused as in 1.8.7', () => {
    const l = lab({ ready: false })
    moved(l)
    expect(l.verdict(FIRST).lines).toContain(LATE('moved.png'))
  })
  it('after Ready: the same move is allowed', () => {
    const l = lab()
    moved(l)
    expect(l.verdict()).toMatchObject(OK)
  })
  it('with SAEN_GUARD_OVERRIDE set, mockupState still walks the mockups', () => {
    const l = lab({ ready: false })
    moved(l)
    process.env.SAEN_GUARD_OVERRIDE = 'a reason'
    try {
      expect(l.verdict(FIRST).lines).toContain(LATE('moved.png'))
    } finally {
      delete process.env.SAEN_GUARD_OVERRIDE
    }
  })
  it('a mockup rewritten in place passes before and after Ready, as in 1.8.7', () => {
    const l = lab()
    l.later({ [`${MOCK}/list.png`]: 'a rewritten picture' }, 5)
    expect(l.verdict()).toMatchObject(OK)
  })
  it('a mockup first committed after the answer and moved again is a new one: refused', () => {
    const l = lab()
    l.later({ [`${MOCK}/fresh.png`]: 'fresh bytes', [`${EPIC}/stories/STORY-12.1-a.md`]: story(['fresh.png', 'new.png']) }, 5, [`${MOCK}/list.png`])
    l.later({ [`${MOCK}/fresh2.png`]: 'fresh bytes', [`${EPIC}/stories/STORY-12.1-a.md`]: story(['fresh2.png', 'new.png']) }, 6, [`${MOCK}/fresh.png`])
    expect(l.verdict().lines).toContain(LATE('fresh2.png'))
  })
  it('a history whose clocks cannot tell (a commit with an earlier time on top of a later one): as 1.8.7', () => {
    const l = lab()
    l.later({ [`${MOCK}/rb.png`]: 'rebased', [`${EPIC}/stories/STORY-12.1-a.md`]: story(['list.png', 'new.png', 'rb.png']) }, 5)
    l.later({ 'unrelated.txt': 'x' }, 1)
    expect(l.verdict().lines).toContain(LATE('rb.png'))
  })
})

describe('DW-10: after Ready only a mockup that was there at the UI answer may change', () => {
  it('a new mockup path: refused as 1.8.7', () => {
    const l = lab()
    l.later({ [`${MOCK}/extra.png`]: 'new', [`${EPIC}/stories/STORY-12.1-a.md`]: story(['list.png', 'new.png', 'extra.png']) }, 5)
    expect(l.verdict().lines).toContain(LATE('extra.png'))
  })
  it('a removed mockup that the story still links: refused as 1.8.7', () => {
    const l = lab()
    l.later({}, 5, [`${MOCK}/list.png`])
    expect(l.verdict().lines).toEqual(["approvals: UI approved: 12.1's mockup _evidence/mockups/list.png is missing"])
  })
  it('a "No UI" story turned into screens with a new mockup: refused as 1.8.7', () => {
    const l = lab()
    l.later({ [`${MOCK}/s2.png`]: 'new', [`${EPIC}/stories/STORY-12.2-b.md`]: NO_UI.replace('No UI', '- [x](../_evidence/mockups/s2.png)') }, 5)
    expect(l.verdict().lines.join('\n')).toContain("mockup _evidence/mockups/s2.png was added after the approval")
  })
})

describe('DW-4, DW-9: the brief and the stories after the approvals', () => {
  it('text outside the two scope sections changed: passes', () => {
    const l = lab()
    l.later({ [`${EPIC}/BRIEF.md`]: brief((b) => b.replace('first text', 'second text')) }, 5)
    expect(l.verdict()).toMatchObject(OK)
  })
  it.each([
    ['an In scope line changed', (b) => b.replace('- two', '- two, reworded'), 'a line under In scope was removed or changed'],
    ['an In scope line removed', (b) => b.replace('- two\n', ''), 'a line under In scope was removed or changed'],
    ['an In scope line added', (b) => b.replace('- two\n', '- two\n- three\n'), 'a line was added under In scope'],
    ['an Out of scope line removed', (b) => b.replace('- not this\n', ''), 'a line under Out of scope was removed or changed'],
    ['a line added to Out of scope', (b) => b.replace('- not this\n', '- not this\n- nor that\n'), 'a line was added under Out of scope'],
    ['a doubled heading', (b) => `${b}\n### In scope\n\n- extra\n`, 'no single "### In scope"'],
    ['a missing heading', (b) => b.replace('### Out of scope', '### Left out'), 'no single "### In scope" or "### Out of scope"'],
  ])('%s: refused until the plan is approved again', (_, change, why) => {
    const l = lab()
    l.later({ [`${EPIC}/BRIEF.md`]: brief(change) }, 5)
    const r = l.verdict()
    expect(r.allowed).toBe(false)
    expect(r.lines).toHaveLength(1)
    expect(r.lines[0].startsWith(CHANGED(A.briefHash(BRIEF)))).toBe(true)
    expect(r.lines[0]).toContain(why)
  })
  it.each([
    ['under a sub-heading', '#### Details\n\n- deep'],
    ['under a # line in a code fence', '```\n# a comment\n```\n- deep'],
  ])('a line removed %s of In scope is still compared', (_, block) => {
    const approved = BRIEF.replace('- two\n', `- two\n${block}\n`)
    const l = lab({ hash: A.briefHash(approved) })
    l.later({ [`${EPIC}/BRIEF.md`]: approved }, 4)
    expect(l.verdict()).toMatchObject(OK)
    l.later({ [`${EPIC}/BRIEF.md`]: approved.replace('- deep\n', '') }, 5)
    expect(l.verdict().lines[0]).toContain('a line under In scope was removed or changed: "- deep"')
  })
  it('a continuation line of a Done When item removed, or a second heading above it: refused', () => {
    const done = ['- [ ] **DW-1** one', '      and its second line', '- [ ] **DW-2** two']
    const lost = story(['list.png', 'new.png'], [done[0], done[2]])
    const l = lab()
    const file = `${EPIC}/stories/STORY-12.1-a.md`
    l.later({ [file]: story(['list.png', 'new.png'], done) }, 1)
    l.later({ [file]: lost }, 5)
    expect(l.verdict().lines[0]).toMatch(/story 12\.1 lost a Done When line after Ready: "and its second line"/)
    l.later({ [file]: lost.replace('## Done When', `## Done When\n\n${done.join('\n')}\n\n## Done When`) }, 6)
    expect(l.verdict().lines[0]).toMatch(/story 12\.1 has no single "## Done When" heading/)
  })
  it('a story gutted in the work tree only is seen before it is committed', () => {
    const l = lab()
    writeFileSync(join(l.root, `${EPIC}/stories/STORY-12.1-a.md`), story(['list.png', 'new.png'], ['- [ ] **DW-1** one']))
    expect(l.verdict().lines[0]).toMatch(/story 12\.1 lost a Done When line/)
  })
  it('no commit older than the Ready answer: the stories cannot be compared, refused', () => {
    const l = lab()
    const states = {}
    const scope = { chosen: [{ key: 'ready', message: { time: Date.parse('2026-12-01T00:00:00Z') } }] }
    R.afterReadyPlan({ found: { copy: { commit: l.head() }, folder: FOLDER }, top: l.root, scope, stories: [], states })
    expect(states.plan).toMatch(/cannot be read from git/)
  })
  it('a story file added after Ready: refused; a story file removed: refused', () => {
    const l = lab()
    l.later({ [`${EPIC}/stories/STORY-12.3-c.md`]: NO_UI.replace('12.2', '12.3') }, 5)
    expect(l.verdict().lines[0]).toMatch(/^approvals: Plan approved: the stories changed after Ready \(was 12\.1, 12\.2; now 12\.1, 12\.2, 12\.3\)/)
    const m = lab()
    m.later({}, 5, [`${EPIC}/stories/STORY-12.2-b.md`])
    expect(m.verdict().lines[0]).toMatch(/^approvals: Plan approved: the stories changed after Ready \(was 12\.1, 12\.2; now 12\.1\)/)
  })
  it('a Done When line removed after Ready: refused; a tick, or a line added: allowed', () => {
    const l = lab()
    l.later({ [`${EPIC}/stories/STORY-12.1-a.md`]: story(['list.png', 'new.png'], ['- [ ] **DW-1** one']) }, 5)
    expect(l.verdict().lines[0]).toMatch(/^approvals: Plan approved: story 12\.1 lost a Done When line after Ready: "- \[ \] \*\*DW-2\*\* two"/)
    const m = lab()
    m.later({ [`${EPIC}/stories/STORY-12.1-a.md`]: story(['list.png', 'new.png'], ['- [x] **DW-1** one', '- [ ] **DW-2** two', '- [ ] **DW-3** three']) }, 5)
    expect(m.verdict()).toMatchObject(OK)
  })
})

describe('DW-5: the approved brief is found by its hash', () => {
  it('a hash that is in no version of BRIEF.md: the 1.8.7 refusal, with no reason added', () => {
    const l = lab({ hash: 'deadbeef' })
    l.later({ [`${EPIC}/BRIEF.md`]: brief((b) => b.replace('first text', 'second text')) }, 5)
    expect(l.verdict().lines).toEqual([CHANGED('deadbeef')])
  })
  it('the approved text is found in an older version of the history', () => {
    const l = lab()
    l.later({ [`${EPIC}/BRIEF.md`]: brief((b) => b.replace('first text', 'second text')) }, 5)
    l.later({ [`${EPIC}/BRIEF.md`]: brief((b) => b.replace('first text', 'third text')) }, 6)
    expect(l.verdict()).toMatchObject(OK)
  })
})

describe('DW-6: a yes typed in another session counts when the record names that session', () => {
  it('check by hand from session 2, the records naming session 1: approved', async () => {
    const l = lab()
    l.log(ALL)
    const out = []
    const system = { ...A.SYSTEM, cwd: () => l.root, out: (t) => out.push(t), err: (t) => out.push(t), home: () => l.home, env: (n) => (n === 'CLAUDE_CODE_SESSION_ID' ? S2 : undefined) }
    expect(await A.main(['check', EPIC], system)).toBe(0)
    expect(out.join('')).toContain('approvals: approved')
  })
})

describe('DW-8: prMockupCheck at the PR head', () => {
  const report = (lines) => `## Mockups changed after approval\n\n${lines.join('\n')}\n\n## Review\n\nTier.\n`
  const check = (l, lines) => R.prMockupCheck({ repo: l.root, folder: FOLDER, head: l.head(), report: report(lines), approvalTime: UI_TIME })
  const listOf = (l) => M.changedSince({ copy: { commit: l.head() }, folder: FOLDER }, l.root, UI_TIME).map(R.mockupLine)

  it('the list the report holds is the list at the head: ok', () => {
    const l = lab()
    l.later({ [`${MOCK}/new.png`]: 'a newer picture' }, 5)
    expect(check(l, listOf(l))).toEqual({ ok: true, lines: [] })
  })
  it('a moved mockup (R82) is listed with its old and new path, before and after; a report without it is refused', () => {
    const l = lab()
    l.log(ALL)
    moved(l)
    const section = R.mockupSection(l.root, [FOLDER], l.system)
    const id = git(l.root, ['rev-parse', `HEAD:${MOCK}/moved.png`]).slice(0, 8)
    const line = `- \`_evidence/mockups/moved.png\` (story 12.1): before \`_evidence/mockups/list.png\` (${id}), after \`_evidence/mockups/moved.png\` (${id})`
    expect(section.split('\n')).toContain(line)
    expect(check(l, section.split('\n'))).toEqual({ ok: true, lines: [] })
    expect(check(l, section.split('\n').filter((x) => x !== line)).lines).toEqual([
      expect.stringContaining('_evidence/mockups/moved.png (missing)'),
    ])
  })

  it('R85: a move between the UI answer and the commit of its record is listed, and the PR check wants it', () => {
    const l = lab({ ui: false })
    l.log(ALL)
    moved(l)
    l.later({ [`${EPIC}/README.md`]: readme(A.briefHash(BRIEF)) }, 6)
    const lines = R.mockupSection(l.root, [FOLDER], l.system).split('\n')
    expect(lines).toEqual([expect.stringContaining('`_evidence/mockups/moved.png` (story 12.1): before `_evidence/mockups/list.png`')])
    const pr = (rows) => R.prMockupCheck({ repo: l.root, folder: FOLDER, head: l.head(), report: report(rows), system: l.system })
    expect(pr(lines)).toEqual({ ok: true, lines: [] })
    expect(pr([R.NONE]).lines).toEqual([expect.stringContaining('moved.png (missing)')])
  })

  it('R85: with no owner message to read, the list is "could not be read", never empty', () => {
    const l = lab()
    l.log([typed(PLAN, 1)])
    expect(R.mockupSection(l.root, [FOLDER], l.system)).toBe(`The mockups of ${FOLDER} could not be read from git.`)
    const pr = R.prMockupCheck({ repo: l.root, folder: FOLDER, head: l.head(), report: report([R.NONE]), system: l.system })
    expect(pr.lines).toEqual([expect.stringContaining('cannot be read')])
  })

  it('R87: with approvals off, or the epic exempt, the report says changes are not tracked and the check never refuses', () => {
    const off = 'approvals off (or exempt): mockup and brief changes are not tracked'
    for (const files of [{ '.saen/process.json': {} }, { '.saen/process-kit.lock.json': { schemaVersion: 1, kitVersion: '1.8.4', layers: ['core'], approvalsExempt: [FOLDER], files: {} } }]) {
      const l = lab()
      l.later(files, 4)
      moved(l)
      expect(R.mockupSection(l.root, [FOLDER], l.system)).toBe(off)
      for (const approvalTime of [undefined, UI_TIME]) {
        const got = R.prMockupCheck({ repo: l.root, folder: FOLDER, head: l.head(), report: '## Review\n', approvalTime, system: l.system })
        expect(got).toEqual({ ok: true, lines: [] })
      }
    }
  })

  it('a path missing from the report, and one that is extra: one line each, 12 characters of the commit', () => {
    const l = lab()
    l.later({ [`${MOCK}/new.png`]: 'a newer picture' }, 5)
    const head12 = l.head().slice(0, 12)
    expect(check(l, [R.NONE]).lines).toEqual([`refused: the PR report's changed-mockup list differs at ${head12}: _evidence/mockups/new.png (missing)`])
    const extra = '- `_evidence/mockups/list.png` (story 12.1): before none, after none'
    expect(check(l, [...listOf(l), extra]).lines).toEqual([`refused: the PR report's changed-mockup list differs at ${head12}: _evidence/mockups/list.png (extra)`])
  })
  it('it compares with the blob at the UI answer, not the previous commit: changed and changed back is no change', () => {
    const l = lab()
    l.later({ [`${MOCK}/new.png`]: 'a newer picture' }, 5)
    l.later({ [`${MOCK}/new.png`]: 'a picture' }, 6)
    expect(check(l, [R.NONE])).toEqual({ ok: true, lines: [] })
  })
  it('a row with the wrong story, before or after, and a row listed twice, are refused', () => {
    const l = lab()
    l.later({ [`${MOCK}/new.png`]: 'a newer picture' }, 5)
    const [row] = listOf(l)
    expect(check(l, [row.replace('story 12.1', 'story 12.2')]).lines).toHaveLength(2)
    expect(check(l, [row, row]).lines).toEqual([expect.stringMatching(/new\.png \(extra\)$/)])
  })
  it('a report of two epics: only the rows under this epic are compared', () => {
    const l = lab()
    l.later({ [`${MOCK}/new.png`]: 'a newer picture' }, 5)
    const other = '- `_evidence/mockups/other.png` (story 13.1): before none, after none'
    expect(check(l, [`**${FOLDER}**`, ...listOf(l), '**13-other**', other])).toEqual({ ok: true, lines: [] })
  })
  it('a UI time git cannot read is unread, never "no mockup changed"', () => {
    const l = lab()
    const bad = '0'.repeat(40)
    expect(R.uiTimeOf(l.root, bad, FOLDER)).toEqual({ unread: true })
    expect(R.mockupLines(l.root, bad, [FOLDER])).toEqual({ lines: [], unread: [FOLDER] })
  })
  it('a second UI approval moves the baseline; a session added to the first record does not', () => {
    const l = lab()
    const first = R.uiTimeOf(l.root, l.head(), FOLDER)
    const text = readme(A.briefHash(BRIEF))
    l.later({ [`${EPIC}/README.md`]: text.replace(`"${UI}" (session ${S1})`, `"${UI}" (session ${S2})`) }, 5)
    expect(R.uiTimeOf(l.root, l.head(), FOLDER)).toEqual(first)
    l.later({ [`${EPIC}/README.md`]: text.replace(UI, 'the new screens are approved') }, 6)
    expect(R.uiTimeOf(l.root, l.head(), FOLDER)).toEqual({ time: Date.parse('2026-12-08T10:06:01Z') })
  })
  it('a report with no such section (a mockup changed: M8), and a head git cannot read, are refused', () => {
    const l = lab()
    l.later({ [`${MOCK}/new.png`]: 'a newer picture' }, 5)
    expect(R.prMockupCheck({ repo: l.root, folder: FOLDER, head: l.head(), report: '## Review\n', approvalTime: UI_TIME }).lines[0]).toMatch(/has no "## Mockups changed after approval" section/)
    expect(R.prMockupCheck({ repo: l.root, folder: FOLDER, head: 'nonesuch', report: report([]), approvalTime: UI_TIME }).ok).toBe(false)
  })
  it('without an approval time it takes the commit that recorded the UI answer', () => {
    const l = lab()
    expect(R.uiTimeOf(l.root, l.head(), FOLDER)).toEqual({ time: Date.parse('2026-12-05T12:00:01Z') })
  })
})

// ── kit 1.9.1 (story 112.42): a new Ready answer after the stories were split ──

const READY2 = 'ready to implement the split stories'
const said = (text, iso) => ({ type: 'user', origin: { kind: 'human' }, timestamp: iso, message: { role: 'user', content: text } })
const SPLIT = { [`${EPIC}/stories/STORY-12.3-c.md`]: NO_UI.replace('12.2', '12.3'), [`${EPIC}/stories/STORY-12.4-d.md`]: NO_UI.replace('12.2', '12.4') }
const OLD_README = readme(A.briefHash(BRIEF))
const NEW_README = OLD_README.replace(`- **Ready to implement**: 2026-12-08, the owner: "${READY}"`, `- **Ready to implement**: 2026-12-09, the owner: "${READY2}"`)
const AGAIN = [...ALL, said(READY2, '2026-12-09T09:00:00.000Z')]
const day2 = (l, files, minute, remove) => commitAt(l.root, files, `2026-12-09T09:${String(minute).padStart(2, '0')}:00Z`, remove)
const WAS_A = /^approvals: Plan approved: the stories changed after Ready \(was 12\.1, 12\.2; now 12\.1, 12\.3, 12\.4\)/

/** A: the lab's first commit holds the Ready record; B: story 12.2 removed, 12.3 and 12.4 added. */
function split() {
  const l = lab()
  l.later(SPLIT, 5, [`${EPIC}/stories/STORY-12.2-b.md`])
  return l
}
/** C: the Ready line replaced with a newer date and a newer owner answer, typed after B. */
function answeredAgain() {
  const l = split()
  day2(l, { [`${EPIC}/README.md`]: NEW_README }, 5)
  return l
}

describe('112.42 DW-1, DW-2: a new Ready answer after the stories were split passes', () => {
  it('Ready at A, a story removed and two added at B, a newer Ready answer recorded at C: approved', () => {
    expect(answeredAgain().verdict(AGAIN)).toMatchObject(OK)
  })
  it('the same history without the new answer still refuses with the 1.9.0 line', () => {
    const l = split()
    expect(l.verdict().lines[0]).toMatch(WAS_A)
  })
})

describe('112.42 DW-4: a story changed after the newest Ready record still refuses', () => {
  it('a story removed after C: refused', () => {
    const l = answeredAgain()
    day2(l, {}, 10, [`${EPIC}/stories/STORY-12.3-c.md`])
    expect(l.verdict(AGAIN).lines[0]).toMatch(/^approvals: Plan approved: the stories changed after Ready \(was 12\.1, 12\.3, 12\.4; now 12\.1, 12\.4\)/)
    expect(R.storySection(l.root, [FOLDER], l.system)).toBe('- story 12.3: removed after Ready: needs a new plan answer')
  })
  it('the old Ready line put back after C is read at its first commit, A: refused, and the report lists 12.2 removed', () => {
    const l = answeredAgain()
    day2(l, { [`${EPIC}/README.md`]: OLD_README }, 10)
    expect(l.verdict(AGAIN).lines[0]).toMatch(WAS_A)
    expect(R.storySection(l.root, [FOLDER], l.system).split('\n')).toContain('- story 12.2: removed after Ready: needs a new plan answer')
  })
  it('the same Ready text recorded twice (taken out at B, put back at C) is read at A: the split is listed and refused', () => {
    const l = lab()
    l.later({ ...SPLIT, [`${EPIC}/README.md`]: OLD_README.replace(/^- \*\*Ready to implement\*\*.*\n/m, '') }, 5, [`${EPIC}/stories/STORY-12.2-b.md`])
    l.later({ [`${EPIC}/README.md`]: OLD_README }, 6)
    expect(l.verdict().lines[0]).toMatch(WAS_A)
    expect(R.storySection(l.root, [FOLDER], l.system).split('\n')).toEqual([
      '- story 12.3: added after Ready: needs a new plan answer',
      '- story 12.4: added after Ready: needs a new plan answer',
      '- story 12.2: removed after Ready: needs a new plan answer',
    ])
  })
  it('only the session ending of the Ready line changed after a story was removed: still the commit of C, still listed and refused', () => {
    const l = answeredAgain()
    day2(l, {}, 10, [`${EPIC}/stories/STORY-12.3-c.md`])
    day2(l, { [`${EPIC}/README.md`]: NEW_README.replace(`"${READY2}" (session ${S1})`, `"${READY2}" (session ${S2})`) }, 15)
    expect(R.storySection(l.root, [FOLDER], l.system)).toBe('- story 12.3: removed after Ready: needs a new plan answer')
    const other = join(l.home, '.claude', 'projects', l.root.replace(/[^A-Za-z0-9]/g, '-'), `${S2}.jsonl`)
    mkdirSync(dirname(other), { recursive: true })
    writeFileSync(other, AGAIN.map((x) => `${JSON.stringify(x)}\n`).join(''))
    expect(l.verdict(AGAIN).lines[0]).toMatch(/^approvals: Plan approved: the stories changed after Ready \(was 12\.1, 12\.3, 12\.4; now 12\.1, 12\.4\)/)
  })
})

describe('DW-12: sizes', () => {
  const lines = (name) => readFileSync(join(CORE, name), 'utf8').split('\n').length - 1
  it('approvals.mjs grew by at most 3 lines and is at or under 500', () => {
    expect(lines('approvals.mjs')).toBeLessThanOrEqual(497 + 3)
  })
  it('approvals-after-ready.mjs is under 500 lines; release-report.mjs grew by at most 30', () => {
    expect(lines('approvals-after-ready.mjs')).toBeLessThan(500)
    // 1.9.5: +4 for the driver's explicit --open-proposals-end-list flag and the `unreleased-<epic>` version (1992 lines)
    expect(lines('release-report.mjs')).toBeLessThanOrEqual(1994) // 119.3: epic PR rules import (R20)
  })
})
