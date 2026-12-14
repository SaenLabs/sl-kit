/**
 * process-kit-approvals-answers.test.mjs: story 111.3, which log and which answer a record is read from
 * (`kit/core/.saen/approvals-transcript.mjs`, through `approvals.mjs` gate(), the call the guard hook makes, and
 * `approvals.mjs check`, the command by hand).
 *
 * Each case makes a real git repo in a temporary folder with epic `docs/epics/12-demo/`, and session logs in a
 * temporary home's `.claude/projects/` folders. No case reads the real home or the real state folder.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'

const [S1, S2, S3] = [1, 2, 3].map((n) => `bbbbbbb${n}-0000-4000-8000-00000000000${n}`)
const FOLDER = '12-demo'
const EPIC = `docs/epics/${FOLDER}`
const PLAN = 'approve the demo plan'
const UI = 'the screens are approved'
const READY = 'ready to implement it now'
const OK = { allowed: true, why: 'approved' }

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-answers-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder
const ENV = { PATH: process.env.PATH ?? '', HOME: temp(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' }
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const r = spawnSync('git', [...who, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
}
function commitAt(root, files, date) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
  git(root, ['add', '-A'])
  git(root, ['commit', '-q', '-m', 'change'], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
const at = (m) => `2026-12-08T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m), message: { role: 'user', content: text } })
const record = (title, words, tail) => `- **${title}**: 2026-12-08, the owner: "${words}"${tail}`
function readme({ session = null, ui = UI, plan = PLAN, ready = READY, brief = '' } = {}) {
  const tail = session ? ` (session ${session})` : ''
  return ['# Epic 12', '', '## Approvals', '', record('Plan approved', plan, `${brief}${tail}`),
    ui === null ? '- **UI approved**: not needed: no screens' : record('UI approved', ui, tail),
    record('Ready to implement', ready, tail), ''].join('\n')
}
const story = (screens) => `# Story 12.1: a\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\n${screens}\n\n## Done When\n`
const LINKED = '- the list\n- [list](../_evidence/mockups/list.png)\n- [new](../_evidence/mockups/new.png)'

/** A repo with epic 12 on main and a second worktree `tree`; `log(session, lines, where)` writes a session's log. */
function lab({ text = readme({ ui: null, session: S1 }), screens = 'No UI', extra = {} } = {}) {
  const base = temp()
  const [root, tree, home] = ['repo', 'tree', 'home'].map((name) => join(base, name))
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  commitAt(root, {
    [`${EPIC}/README.md`]: text, [`${EPIC}/stories/STORY-12.1-a.md`]: story(screens),
    '.saen/process.json': { approvals: { since: '2026-12-01' } }, ...extra,
  }, '2026-12-05T12:00:00Z')
  git(root, ['worktree', 'add', '-q', '-b', 'story/12.1-a', tree])
  const path = (session, where) => join(home, '.claude', 'projects', where.replace(/[^A-Za-z0-9]/g, '-'), `${session}.jsonl`)
  const log = (session, lines, where = root, file = path(session, where)) => {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
    return file
  }
  const system = { ...T.SYSTEM, home: () => home }
  const hook = (transcriptPath) => A.gate({ repo: root, story: '12.1', transcriptPath }, system)
  const byHand = async () => {
    const out = []
    const code = await A.main(['check', EPIC], { ...system, cwd: () => root, out: (t) => out.push(t), err: (t) => out.push(t), env: () => undefined })
    return { code, text: out.join('') }
  }
  return { base, root, tree, home, path, log, hook, byHand }
}
const WORDS = [typed(PLAN, 1), typed(READY, 2)]
const unread = (why) => ['Plan approved', 'Ready to implement'].map((t) => `approvals: ${t}: session log cannot be read (${why})`)

describe('DW-1: the hook finds the named session in any folder of this repo\'s worktrees', () => {
  it('a builder in another worktree is allowed, and the command by hand says the same', async () => {
    const t = lab()
    t.log(S1, WORDS)
    const builder = t.log(S2, [typed('build the story', 5)], t.tree)
    expect(t.hook(builder)).toMatchObject(OK)
    expect(t.hook(join(dirname(builder), S2, 'subagents', 'agent-x.jsonl'))).toMatchObject(OK)
    expect((await t.byHand()).code).toBe(0)
  })
  it('the other way round: the named log in a worktree\'s folder, the caller in the main one', () => {
    const t = lab()
    t.log(S1, WORDS, t.tree)
    expect(t.hook(t.log(S2, []))).toMatchObject(OK)
  })
  it('invented words in the found log are still refused', () => {
    const t = lab()
    t.log(S1, [typed('something else', 1)])
    expect(t.hook(t.log(S2, WORDS, t.tree)).lines[0]).toBe(`approvals: Plan approved: words not found in an owner message of session ${S1}`)
  })
})

describe('DW-2: a log that is not surely this repo\'s is refused with the reason', () => {
  it('found twice', async () => {
    const t = lab()
    t.log(S1, WORDS)
    t.log(S1, WORDS, t.tree)
    expect(t.hook(t.log(S2, []))).toMatchObject({ allowed: false, lines: unread('found twice') })
    expect((await t.byHand()).text).toContain('found twice')
  })
  it('in another repo\'s folder, also when the caller\'s log is in that folder', async () => {
    const t = lab()
    const other = join(t.base, 'other')
    t.log(S1, WORDS, other)
    for (const where of [t.root, other]) {
      expect(t.hook(t.log(S2, [], where)).lines).toEqual(unread('not a session of this repo'))
    }
    expect((await t.byHand()).text).toContain('not a session of this repo')
  })
  it('through a link, of the log or of its folder, beside the caller or not', () => {
    const t = lab()
    const real = t.log(S1, WORDS, t.root, join(t.base, 'elsewhere', `${S1}.jsonl`))
    const caller = t.log(S2, [])
    symlinkSync(real, t.path(S1, t.root))
    expect(t.hook(caller).lines).toEqual(unread('not found'))
    rmSync(t.path(S1, t.root))
    symlinkSync(dirname(real), dirname(t.path(S1, t.tree)))
    expect(t.hook(caller).lines).toEqual(unread('not found'))
  })
  it('a caller\'s log kept outside the home: the named one beside it, unless it is also found in the home or a link', () => {
    const t = lab()
    const out = (session) => join(t.base, 'config', 'projects', 'x', `${session}.jsonl`)
    const caller = t.log(S2, [], t.root, out(S2))
    t.log(S1, WORDS, t.root, out(S1))
    expect(t.hook(caller)).toMatchObject(OK)
    t.log(S1, WORDS)
    expect(t.hook(caller).lines).toEqual(unread('found twice'))
    rmSync(t.path(S1, t.root))
    rmSync(out(S1))
    symlinkSync(t.log(S1, WORDS, t.root, join(t.base, 'elsewhere', `${S1}.jsonl`)), out(S1))
    expect(t.hook(caller).lines).toEqual(unread('a link'))
  })
})

describe('R4 (c): a record that names the caller\'s own session is read from the caller\'s log', () => {
  it('a session opened in a subfolder of the repo is allowed; another session\'s log there is not found', () => {
    const t = lab()
    const sub = join(t.root, 'packages', 'app')
    const own = t.log(S1, WORDS, sub)
    expect(t.hook(own)).toMatchObject(OK)
    expect(t.hook(join(dirname(own), S1, 'subagents', 'agent-x.jsonl'))).toMatchObject(OK)
    expect(t.hook(t.log(S2, [], sub)).lines).toEqual(unread('not a session of this repo'))
  })
})

// ── which answer ─────────────────────────────────────────────────────────────

const MOCKUP = (name) => `${EPIC}/_evidence/mockups/${name}.png`
/** Screens with two mockups: `list` from before every answer, `new` first committed at 10:05 on the day of the answers. */
function screensLab(options = {}) {
  const t = lab({ text: readme(), screens: LINKED, ...options })
  commitAt(t.root, { '.saen/process-kit.lock.json': { schemaVersion: 1, kitVersion: '1.8.4', layers: ['core'], files: {} } }, '2026-12-06T12:00:00Z')
  commitAt(t.root, { [MOCKUP('list')]: 'a picture' }, '2026-12-07T12:00:00Z')
  commitAt(t.root, { [MOCKUP('new')]: 'a picture' }, '2026-12-08T10:05:00Z')
  t.verdict = (lines) => t.hook(t.log(S1, lines))
  return t
}
const LATE = ["approvals: UI approved: 12.1's mockup _evidence/mockups/new.png was added after the approval; " +
  'show it on the plan page and ask a new question that names what changed']

describe('DW-3: the newest answer that keeps the records in order is taken', () => {
  it('a mockup committed between two equal answers counts after the second', () => {
    const t = screensLab()
    expect(t.verdict([typed(PLAN, 1), typed(UI, 2), typed(READY, 8)]).lines).toEqual(LATE)
    expect(t.verdict([typed(PLAN, 1), typed(UI, 2), typed(UI, 7), typed(READY, 8)])).toMatchObject(OK)
  })
  it('across two sessions, by time', () => {
    const t = screensLab()
    const text = readme().replace(/("the screens are approved")/, `$1 (session ${S3})`)
    commitAt(t.root, { [`${EPIC}/README.md`]: text }, '2026-12-08T10:06:00Z')
    t.log(S3, [typed(UI, 2), typed(UI, 7), typed(UI, 9)], t.tree)
    expect(t.verdict([typed(PLAN, 1), typed(READY, 8)])).toMatchObject(OK)
  })
  it('a second answer still being written (no line break) is not read', () => {
    const t = screensLab()
    const path = t.log(S1, [typed(PLAN, 1), typed(UI, 2), typed(READY, 3)])
    const more = [typed(UI, 7), typed(READY, 8)].map((l) => JSON.stringify(l)).join('\n')
    appendFileSync(path, more)
    expect(t.hook(path).lines).toEqual(LATE)
    appendFileSync(path, '\n')
    expect(t.hook(path)).toMatchObject(OK)
  })
})

describe('R4 (b): a typed message that only holds the words never moves an approval', () => {
  const first = [typed(PLAN, 1), typed(UI, 2)]
  it.each([`why did "${UI}" not count?`, `${UI}, I said`])('%s: still refused', (text) => {
    expect(screensLab().verdict([...first, typed(text, 7), typed(READY, 8)]).lines).toEqual(LATE)
  })
  it('the question answered again in the box: allowed', () => {
    const asked = { type: 'assistant', timestamp: at(6), message: { content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }] } }
    const answer = {
      type: 'user', timestamp: at(7), message: { content: [{ type: 'tool_result', tool_use_id: 'q1', content: 'answered' }] },
      toolUseResult: { answers: { 'Is the new mockup right?': `Yes, ${UI}` } },
    }
    expect(screensLab().verdict([...first, asked, answer, typed(READY, 8)])).toMatchObject(OK)
  })
  it('the exact words typed alone, in any case and spacing: allowed', () => {
    expect(screensLab().verdict([...first, typed(' The  screens are approved\n', 7), typed(READY, 8)])).toMatchObject(OK)
  })
  it('a quote after the second answer does not hide that answer', () => {
    const lines = [...first, typed(UI, 6), typed(`did "${UI}" count now?`, 7), typed(READY, 8)]
    expect(screensLab().verdict(lines)).toMatchObject(OK)
  })
})

describe('DW-4: an older answer never approves newer work', () => {
  it('a mockup added after the newest answer is refused', () => {
    const t = screensLab()
    const lines = [typed(PLAN, 1), typed(UI, 2), typed(UI, 7), typed(READY, 8)]
    expect(t.verdict(lines)).toMatchObject(OK)
    commitAt(t.root, { [`${EPIC}/stories/STORY-12.1-a.md`]: story(`${LINKED}\n- [last](../_evidence/mockups/last.png)`), [MOCKUP('last')]: 'x' }, '2026-12-08T10:09:00Z')
    expect(t.verdict(lines).lines).toEqual([LATE[0].replace('new.png', 'last.png')])
  })
  it('a brief changed after the newest answer is refused', () => {
    const text = readme({ brief: ` (brief ${A.briefHash('# Brief\n')})` })
    const t = screensLab({ text, extra: { [`${EPIC}/BRIEF.md`]: '# Brief\n' } })
    const lines = [typed(PLAN, 1), typed(PLAN, 6), typed(UI, 2), typed(UI, 7), typed(READY, 8)]
    expect(t.verdict(lines)).toMatchObject(OK)
    commitAt(t.root, { [`${EPIC}/BRIEF.md`]: '# Brief\n\nmore work\n' }, '2026-12-08T10:09:00Z')
    expect(t.verdict(lines).lines[0]).toMatch(/^approvals: Plan approved: BRIEF\.md changed since the plan approval/)
  })
})

describe('DW-5: an answer newer than a later record is not taken for the earlier one', () => {
  it('the newest UI answer before Ready is taken, not the one after it', () => {
    const t = screensLab()
    expect(t.verdict([typed(PLAN, 1), typed(UI, 2), typed(UI, 7), typed(READY, 8), typed(UI, 9), typed(PLAN, 10)])).toMatchObject(OK)
  })
  it('a UI answer only after Ready does not count for a mockup added before it', () => {
    const t = screensLab()
    expect(t.verdict([typed(PLAN, 1), typed(UI, 2), typed(READY, 3), typed(UI, 7)]).lines).toEqual(LATE)
    expect(t.verdict([typed(PLAN, 1), typed(UI, 2), typed(READY, 3), typed(UI, 7), typed(READY, 8)])).toMatchObject(OK)
  })
  it('the records in the wrong order are refused as before', () => {
    const t = screensLab()
    expect(t.verdict([typed(UI, 6), typed(PLAN, 7), typed(READY, 8)]).lines).toEqual(['approvals: UI approved: before the plan approval'])
  })
})

describe('Break-it: two records that quote one answer', () => {
  const ONE = 'approve the demo plan and its screens; ready to implement'
  it('with screens: refused, however often it was said once only', () => {
    const t = screensLab({ text: readme({ plan: ONE, ui: ONE, ready: ONE }) })
    expect(t.verdict([typed(ONE, 7)]).lines[0]).toBe('approvals: UI approved: same owner message as Plan approved')
  })
  it('with no screens, Plan and Ready share the newest one', () => {
    const t = lab({ text: readme({ ui: null, plan: ONE, ready: ONE }) })
    expect(t.hook(t.log(S1, [typed(ONE, 1), typed(ONE, 7)]))).toMatchObject(OK)
  })
})
