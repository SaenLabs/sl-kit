/**
 * process-kit-approvals-1-8-4.test.mjs: story 110.7, the approvals of kit 1.8.4: the owner's words read by hand
 * (`approvals.mjs check` and `story-ready.mjs` with no --transcript), the mockups behind `UI approved`, the worker's
 * refusal, two approvals in one question box (R7), and READY's token line. `kit/core/.saen/approvals.mjs`,
 * `approvals-mockups.mjs`, `approvals-transcript.mjs`, `approvals-sessions.mjs`, `story-ready.mjs` and
 * `story-ready-records.mjs`.
 *
 * Each case makes a real git repo in a temporary folder: epic `docs/epics/12-demo/` committed on `main` with
 * `approvals.since` 2026-12-01, and session logs written as Claude Code writes them, in a temporary home's
 * `.claude/projects/<the repo's path with each other character a dash>/` folder when the case looks them up by hand.
 * No case reads the real home, the real state folder or the caller's CLAUDE_CODE_SESSION_ID.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as A from '../../kit/core/.saen/approvals.mjs'
import * as T from '../../kit/core/.saen/approvals-transcript.mjs'
import * as READY from '../../kit/core/.saen/story-ready.mjs'
import * as RR from '../../kit/core/.saen/story-ready-records.mjs'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const id = (n) => `aaaaaaa${n}-0000-4000-8000-00000000000${n}`
const [S1, S2, LEAD, WORKER] = [1, 2, 3, 4].map(id)
const FOLDER = '12-demo'
const LOCK = '.saen/process-kit.lock.json'
const ACTIVE = 'docs/epics/SESSION-ACTIVE.md'
const SYSTEM = { ...T.SYSTEM }

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-approvals-184-')))
  scratch.push(d)
  return d
}
process.env.SAEN_STATE_DIR = temp() // never the real state folder
const ENV = {
  PATH: process.env.PATH ?? '', HOME: temp(), TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1',
  SAEN_STATE_DIR: process.env.SAEN_STATE_DIR,
}
function git(dir, args, env = {}) {
  const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']
  const r = spawnSync('git', [...who, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, ...env } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), typeof text === 'string' || Buffer.isBuffer(text) ? text : JSON.stringify(text))
  }
}
/** Commits `files` (and every other change) at `date`. */
function commitAt(root, files, date, message = 'change') {
  put(root, files)
  git(root, ['add', '-A', '--', '.', `:!${ACTIVE}`])
  git(root, ['commit', '-q', '--allow-empty', '-m', message], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date })
}
const lockOf = (kitVersion, layers = ['core']) => ({ schemaVersion: 1, kitVersion, layers, files: {} })

// ── epics and logs ───────────────────────────────────────────────────────────

const PLAN = 'approve the demo plan'
const UI = 'the screens are approved'
const READY_WORDS = 'ready to implement it now'
const record = (title, words, tail = '') => `- **${title}**: 2026-12-08, the owner: "${words}"${tail}`
const named = (session) => (session ? ` (session ${session})` : '')
/** A README with three records: UI `not needed` when `ui` is null. */
const readme = ({ plan = PLAN, ui = UI, ready = READY_WORDS, session = null } = {}) => ['# Epic 12', '', '## Approvals', '',
  record('Plan approved', plan, named(session)),
  ui === null ? '- **UI approved**: not needed: no screens' : record('UI approved', ui, named(session)),
  record('Ready to implement', ready, named(session)), ''].join('\n')
const story = (title, screens) => `# Story ${title}\n\n## Goal\n\nBuild it.\n\n## Screens and flow\n\n${screens}\n\n## Done When\n\n` +
  `- [x] **DW-1** a thing\n      - → \`docs/epics/${FOLDER}/README.md\`\n`
const NO_UI = { 'STORY-12.1-a.md': story('12.1: a', 'No UI') }
const PNG = Buffer.from('a picture')

const at = (m, day = '08') => `2026-12-${day}T10:${String(m).padStart(2, '0')}:00.000Z`
const typed = (text, m, day) => ({ type: 'user', origin: { kind: 'human' }, timestamp: at(m, day), message: { role: 'user', content: text } })
const ask = (tool, m) => ({ type: 'assistant', timestamp: at(m), message: { content: [{ type: 'tool_use', id: tool, name: 'AskUserQuestion', input: {} }] } })
/** One answer line of a question box: `pairs` [question, answer], in the order of the box. */
const box = (tool, pairs, m) => ({
  type: 'user', timestamp: at(m), message: { content: [{ type: 'tool_result', tool_use_id: tool, content: 'answered' }] },
  toolUseResult: { answers: Object.fromEntries(pairs) },
})
const APPROVED = [typed(PLAN, 1), typed(UI, 2), typed(READY_WORDS, 3)]
const INVENTED = [typed('something else entirely', 1)]
const write = (path, lines) => {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, lines.map((l) => `${JSON.stringify(l)}\n`).join(''))
  return path
}

/**
 * A repo with epic 12 committed on main at 2026-12-05, a home for session logs, and helpers. `stories`: name -> text;
 * `settings`: .saen/process.json; `extra`: more files in the first commit.
 */
function lab({ text = readme(), stories = NO_UI, settings = { approvals: { since: '2026-12-01' } }, extra = {} } = {}) {
  const base = temp()
  const root = join(base, 'repo')
  const home = join(base, 'home')
  mkdirSync(root)
  git(root, ['init', '-q', '-b', 'main'])
  const epic = Object.fromEntries(Object.entries(stories).map(([name, body]) => [`docs/epics/${FOLDER}/stories/${name}`, body]))
  commitAt(root, { [`docs/epics/${FOLDER}/README.md`]: text, ...epic, '.saen/process.json': settings, ...extra }, '2026-12-05T12:00:00Z', 'epic')
  const folder = (path) => join(home, '.claude', 'projects', path.replace(/[^A-Za-z0-9]/g, '-'))
  const log = (session, lines, where = root) => write(join(folder(where), `${session}.jsonl`), lines)
  const out = []
  const system = (env = {}) => ({
    ...SYSTEM, cwd: () => root, out: (t) => out.push(t), err: (t) => out.push(t), home: () => home, env: (n) => env[n],
  })
  /** approvals.mjs check by hand (no --transcript), in this process: { code, lines }. */
  const check = async (env = {}, args = []) => {
    out.length = 0
    const code = await A.main(['check', `docs/epics/${FOLDER}`, ...args], system(env))
    return { code, lines: out.join('').split('\n').filter((l) => l !== '') }
  }
  const gate = (transcriptPath) => A.gate({ repo: root, story: '12.1', transcriptPath }, SYSTEM)
  return { base, root, home, folder, log, check, gate, system }
}
const NOT_CHECKED = (why) => `approvals: the owner's words were not checked (${why}); whether mockups are needed, and their order, were not checked`

// ── DW-1, DW-2: approvals.mjs check by hand ──────────────────────────────────

describe('DW-1: check with no --transcript reads the log each record names', () => {
  it('single mode: real words approved, exit 0, and the log read is printed; invented words refused, exit 1', async () => {
    const t = lab({ text: readme({ ui: null, ready: 'approve the demo plan; ready to implement', plan: 'approve the demo plan; ready to implement', session: S1 }) })
    const path = t.log(S1, [typed('approve the demo plan; ready to implement', 1)])
    expect(await t.check()).toEqual({ code: 0, lines: [`approvals: read the log of session ${S1}: ${path}`, 'approvals: approved'] })
    t.log(S1, INVENTED)
    const r = await t.check()
    expect(r.code).toBe(1)
    expect(r.lines[0]).toBe(`approvals: read the log of session ${S1}: ${path}`)
    expect(r.lines).toContain(`approvals: Plan approved: words not found in an owner message of session ${S1}`)
  })
  it('the script started by hand, with no variable and no log: exit 1, never approved', () => {
    const t = lab({ text: readme({ ui: null, session: S1 }) })
    const r = spawnSync(process.execPath, [join(CORE, 'approvals.mjs'), 'check', `docs/epics/${FOLDER}`], { cwd: t.root, encoding: 'utf8', env: ENV })
    expect(r.status).toBe(1)
    expect(r.stdout).not.toMatch(/\bapproved\b/)
    expect(r.stdout).toContain("approvals: the owner's words were not checked (")
  })
  it('pair mode: the lead\'s log, found in the main worktree\'s folder: real words approved, invented refused', async () => {
    const roles = ['# Active Session', `Lead: ${LEAD} | Since: 2026-12-07T00:00:00Z`, `Worker: ${WORKER} | Since: 2026-12-07T00:00:00Z | Epic: ${FOLDER}`, ''].join('\n')
    const t = lab({ text: readme({ ui: null, plan: PLAN, ready: READY_WORDS, session: LEAD }), settings: { approvals: { since: '2026-12-01' }, sessions: { mode: 'pair' } } })
    put(t.root, { [ACTIVE]: roles })
    const path = t.log(LEAD, [typed(PLAN, 1), typed(READY_WORDS, 2)])
    expect(await t.check()).toEqual({ code: 0, lines: [`approvals: read the log of session ${LEAD}: ${path}`, 'approvals: approved'] })
    t.log(LEAD, INVENTED)
    const r = await t.check()
    expect(r.code).toBe(1)
    expect(r.lines).toContain(`approvals: Plan approved: words not found in an owner message of session ${LEAD}`)
  })
})

describe('DW-2: a record with no session is read from the caller\'s session; no log is "not checked"', () => {
  it('single mode, no session named: the caller\'s log (CLAUDE_CODE_SESSION_ID); invented words refused', async () => {
    const t = lab({ text: readme({ ui: null, plan: PLAN, ready: READY_WORDS }) })
    t.log(S2, INVENTED)
    const r = await t.check({ CLAUDE_CODE_SESSION_ID: S2 })
    expect(r.code).toBe(1)
    expect(r.lines).toContain(`approvals: Plan approved: words not found in an owner message of session ${S2}`)
    t.log(S2, [typed(PLAN, 1), typed(READY_WORDS, 2)])
    expect((await t.check({ CLAUDE_CODE_SESSION_ID: S2 })).code).toBe(0)
  })
  it('no session named and no variable: not checked, exit 1, and "approved" printed nowhere', async () => {
    const t = lab({ text: readme({ ui: null }) })
    const r = await t.check({})
    expect(r.code).toBe(1)
    expect(r.lines[0]).toBe(NOT_CHECKED('no session named, and no CLAUDE_CODE_SESSION_ID'))
    expect(r.lines.join('\n')).not.toMatch(/\bapproved\b/)
  })
  it('a named log that is not there: not checked, exit 1, with the session named; never approved', async () => {
    const t = lab({ text: readme({ ui: null, session: S1 }) })
    const r = await t.check({})
    expect(r.code).toBe(1)
    expect(r.lines[0]).toBe(NOT_CHECKED(`session ${S1}: not found`))
    expect(r.lines.join('\n')).not.toMatch(/\bapproved\b/)
  })
  it('two records name two sessions, one log missing: exit 1, the missing one named', async () => {
    const text = ['# Epic 12', '', '## Approvals', '', record('Plan approved', PLAN, named(S1)),
      '- **UI approved**: not needed: no screens', record('Ready to implement', READY_WORDS, named(S2)), ''].join('\n')
    const t = lab({ text })
    t.log(S1, [typed(PLAN, 1)])
    const r = await t.check({})
    expect(r.code).toBe(1)
    expect(r.lines).toContain(NOT_CHECKED(`session ${S2}: not found`))
    expect(r.lines.join('\n')).not.toMatch(/\bapproved\b/)
  })
})

describe('DW-3: --transcript works as before', () => {
  it('the given log decides, and no lookup line is printed', async () => {
    const t = lab({ text: readme({ ui: null }) })
    const given = write(join(t.base, 'given', `${S1}.jsonl`), [typed(PLAN, 1), typed(READY_WORDS, 2)])
    expect(await t.check({}, ['--transcript', given])).toEqual({ code: 0, lines: ['approvals: approved'] })
    write(given, INVENTED)
    expect((await t.check({}, ['--transcript', given])).code).toBe(1)
  })
})

// ── DW-4: story-ready.mjs with no --transcript ───────────────────────────────

describe('DW-4: story-ready.mjs reads the words the same way', () => {
  const STORY_FILE = `docs/epics/${FOLDER}/stories/STORY-12.1-a.md`
  const run = async (t, env = {}) => {
    const out = []
    const system = { cwd: () => t.root, out: (x) => out.push(x), err: (x) => out.push(x), env: (n) => env[n], home: () => t.home }
    const code = await READY.main(['--story', join(t.root, STORY_FILE)], system)
    return { code, lines: out.join('').split('\n').filter((l) => l !== '') }
  }
  it('invented words in the caller\'s log are refused, exit 1', async () => {
    const t = lab({ text: readme({ ui: null }) })
    t.log(S1, INVENTED)
    const r = await run(t, { CLAUDE_CODE_SESSION_ID: S1 })
    expect(r.code).toBe(1)
    expect(r.lines).toContain(`approvals: Plan approved: words not found in an owner message of session ${S1}`)
    expect(r.lines.some((l) => l.startsWith('story-ready: ready'))).toBe(false)
  })
  it('real words: ready and approved', async () => {
    const t = lab({ text: readme({ ui: null }) })
    t.log(S1, [typed(PLAN, 1), typed(READY_WORDS, 2)])
    expect(await run(t, { CLAUDE_CODE_SESSION_ID: S1 })).toEqual({ code: 0, lines: ['story-ready: ready (1 items)', 'approvals: approved'] })
  })
  it('no readable log: not checked; exit 0 when the default branch\'s lock lists the guard layer, else exit 1', async () => {
    const guard = lab({ text: readme({ ui: null }), extra: { [LOCK]: lockOf('1.8.3', ['core', 'guard']) } })
    const r = await run(guard)
    expect(r.code).toBe(0)
    expect(r.lines[0]).toBe('story-ready: ready (1 items)')
    expect(r.lines).toContain(NOT_CHECKED('no session named, and no CLAUDE_CODE_SESSION_ID'))
    for (const extra of [{ [LOCK]: lockOf('1.8.3', ['core']) }, {}]) {
      const core = await run(lab({ text: readme({ ui: null }), extra }))
      expect(core.code).toBe(1)
      expect(core.lines.some((l) => l.startsWith('story-ready: ready'))).toBe(false)
      expect(core.lines).toContain(NOT_CHECKED('no session named, and no CLAUDE_CODE_SESSION_ID'))
    }
  })
})

// ── DW-5 to DW-8, DW-12: the mockups behind UI approved ──────────────────────

const LINKED = (links) => `- the list page, empty and full\n${links.map((l) => `- [list](${l})`).join('\n')}`
/**
 * A lab whose story 12.1 has screens linking `links`, with the kit lock at `kitAt` on main (1.8.4 at 2026-12-06 by
 * default, before the owner's words on 2026-12-08), mockup files `mockups` committed at `mockupsAt`.
 */
function mockLab({ links = ['../_evidence/mockups/list.png'], mockups = { 'list.png': PNG }, mockupsAt = '2026-12-07T12:00:00Z', kitAt = '2026-12-06T12:00:00Z', stories } = {}) {
  const t = lab({ stories: stories ?? { 'STORY-12.1-a.md': story('12.1: a page', LINKED(links)) } })
  const files = Object.fromEntries(Object.entries(mockups).map(([name, bytes]) => [`docs/epics/${FOLDER}/_evidence/mockups/${name}`, bytes]))
  if (Object.keys(files).length > 0) commitAt(t.root, files, mockupsAt, 'mockups')
  if (kitAt !== null) commitAt(t.root, { [LOCK]: lockOf('1.8.4') }, kitAt, 'kit 1.8.4')
  t.words = () => write(join(t.base, 'logs', `${S1}.jsonl`), APPROVED)
  t.verdict = () => t.gate(t.words())
  return t
}
const NO_MOCKUP = 'approvals: 12.1 has screens and links no mockup file (a story with no screen says "No UI")'
const BAD = (why, path = '_evidence/mockups/list.png') => `approvals: UI approved: 12.1's mockup ${path} ${why}`

describe('DW-5: UI approved with a story with screens needs a mockup that can count', () => {
  it('no mockup linked: refused with the hint', () => {
    expect(mockLab({ links: [], mockups: {} }).verdict().lines).toEqual([NO_MOCKUP])
  })
  it('a link outside _evidence/mockups/ is no link', () => {
    const t = mockLab({ links: ['../_evidence/list.png'], mockups: {} })
    commitAt(t.root, { [`docs/epics/${FOLDER}/_evidence/list.png`]: PNG }, '2026-12-07T13:00:00Z')
    expect(t.verdict().lines).toEqual([NO_MOCKUP])
  })
  it('a linked file that is missing', () => {
    expect(mockLab({ mockups: {} }).verdict().lines).toEqual([BAD('is missing')])
  })
  it('a linked file that is not committed', () => {
    const t = mockLab({ mockups: {} })
    put(t.root, { [`docs/epics/${FOLDER}/_evidence/mockups/list.png`]: PNG })
    expect(t.verdict().lines).toEqual([BAD('is not committed')])
  })
  it('an empty file', () => {
    expect(mockLab({ mockups: { 'list.png': '' } }).verdict().lines).toEqual([BAD('is empty')])
  })
  it('a symbolic link', () => {
    const t = mockLab({ links: ['../_evidence/mockups/link.png'], mockups: { 'list.png': PNG } })
    symlinkSync('list.png', join(t.root, 'docs', 'epics', FOLDER, '_evidence', 'mockups', 'link.png'))
    commitAt(t.root, {}, '2026-12-07T13:00:00Z')
    expect(t.verdict().lines).toEqual([BAD('is a symbolic link', '_evidence/mockups/link.png')])
  })
  it('a type the plan page cannot show, and a file over its size limit (the plan page\'s own test)', async () => {
    const P = await import(pathToFileURL(join(CORE, 'plan-page-mockups.mjs')).href)
    expect(P.cannotShow('a.txt', 10)).toBe('of a type the plan page cannot show (.txt)')
    expect(P.cannotShow('a.png', 1024 * 1024 + 1)).toBe("over the plan page's size limit (1048576 bytes)")
    expect(P.cannotShow('a.html', 1024 * 1024)).toBeNull()
    const txt = mockLab({ links: ['../_evidence/mockups/list.txt'], mockups: { 'list.txt': 'words' } })
    expect(txt.verdict().lines).toEqual([BAD('is of a type the plan page cannot show (.txt)', '_evidence/mockups/list.txt')])
    const big = mockLab({ mockups: { 'list.png': Buffer.alloc(1024 * 1024 + 1, 1) } })
    expect(big.verdict().lines).toEqual([BAD("is over the plan page's size limit (1048576 bytes)")])
  })
})

describe('DW-6: committed regular mockups count; No UI needs none; read from HEAD', () => {
  it('every story with screens links a committed mockup: approved', () => {
    expect(mockLab().verdict()).toMatchObject({ allowed: true, why: 'approved' })
  })
  it('a story whose section says No UI needs none', () => {
    const stories = { 'STORY-12.1-a.md': story('12.1: a page', LINKED(['../_evidence/mockups/list.png'])), 'STORY-12.2-b.md': story('12.2: b', 'No UI') }
    expect(mockLab({ stories }).verdict()).toMatchObject({ allowed: true })
  })
  it('the files are read from HEAD of the work tree: one removed from the disk only still counts', () => {
    const t = mockLab()
    rmSync(join(t.root, 'docs', 'epics', FOLDER, '_evidence', 'mockups', 'list.png'))
    expect(t.verdict()).toMatchObject({ allowed: true })
  })
})

describe('DW-7: which epics need mockups: the first commit at 1.8.4 on a default ref', () => {
  it('a UI message newer than the first 1.8.4 commit: needed; older: the rule before 1.8.4', () => {
    expect(mockLab({ links: [], mockups: {} }).verdict().lines).toEqual([NO_MOCKUP])
    expect(mockLab({ links: [], mockups: {}, kitAt: '2026-12-09T12:00:00Z' }).verdict()).toMatchObject({ allowed: true })
  })
  it('the earliest over the default refs counts, and a later 1.8.3 commit does not move it', () => {
    const t = mockLab({ links: [], mockups: {}, kitAt: null })
    git(t.root, ['branch', 'master'])
    git(t.root, ['switch', '-q', 'master'])
    commitAt(t.root, { [LOCK]: lockOf('1.8.4') }, '2026-12-06T12:00:00Z', 'kit 1.8.4 on master')
    git(t.root, ['switch', '-q', 'main'])
    commitAt(t.root, { [LOCK]: lockOf('1.8.4') }, '2026-12-08T11:00:00Z', 'kit 1.8.4 on main, after the words')
    expect(t.verdict().lines).toEqual([NO_MOCKUP])
    const later = mockLab({ links: [], mockups: {} })
    commitAt(later.root, { [LOCK]: lockOf('1.8.3') }, '2026-12-07T12:00:00Z', 'a forced 1.8.3 sync')
    expect(later.verdict().lines).toEqual([NO_MOCKUP])
  })
})

describe('DW-8: 1.8.4 on an epic branch only, and a shallow clone', () => {
  it('the default branch on 1.8.3, 1.8.4 on the epic branch only: the rule before 1.8.4', () => {
    const t = mockLab({ links: [], mockups: {}, kitAt: null })
    commitAt(t.root, { [LOCK]: lockOf('1.8.3') }, '2026-12-06T00:00:00Z', 'kit 1.8.3')
    git(t.root, ['switch', '-q', '-c', 'feature/epic-12-demo'])
    commitAt(t.root, { [LOCK]: lockOf('1.8.4') }, '2026-12-06T12:00:00Z', 'kit 1.8.4 on the epic branch')
    git(t.root, ['switch', '-q', 'main'])
    expect(t.verdict()).toMatchObject({ allowed: true })
  })
  it('a shallow clone, where git cannot show the first 1.8.4 commit: mockups needed; and (119.8, ruling R18) the 1.9.8 rules: the Ready record is refused, naming the shallow clone', () => {
    const t = mockLab({ links: [], mockups: {}, kitAt: null })
    commitAt(t.root, { [LOCK]: lockOf('1.8.3') }, '2026-12-06T00:00:00Z', 'kit 1.8.3')
    const clone = join(t.base, 'clone')
    git(t.base, ['clone', '-q', '--depth', '1', `file://${t.root}`, clone])
    const verdict = A.gate({ repo: clone, story: '12.1', transcriptPath: t.words() }, SYSTEM)
    expect(verdict.allowed).toBe(false)
    expect(verdict.lines).toEqual([NO_MOCKUP, expect.stringMatching(/^approvals: Ready to implement: not counted \(under the 1\.9\.8 rules because this is a shallow clone: git cannot show when the kit adopted 1\.9\.8\): the Ready gate at its commit [0-9a-f]{12} has \d+ problem\(s\): /)])
  })
})

describe('DW-9: without the owner\'s words read, the mockups and their order are not checked', () => {
  it('the line says so, with the exit code of "not checked"', async () => {
    const t = mockLab({ links: [], mockups: {} })
    const r = await t.check({})
    expect(r.code).toBe(1)
    expect(r.lines[0]).toBe(NOT_CHECKED('no session named, and no CLAUDE_CODE_SESSION_ID'))
    expect(r.lines.join('\n')).not.toContain('links no mockup')
  })
})

describe('DW-12: a mockup added after the owner\'s UI approved message', () => {
  it('first committed after the message: refused; before it: counts', () => {
    const late = mockLab({ mockupsAt: '2026-12-09T12:00:00Z' })
    expect(late.verdict().lines).toEqual([
      // R83 (story 112.10): this lab's commit clocks disagree, so the Ready-record rule refuses too, and stays
      'approvals: Plan approved: the stories at the Ready answer cannot be read from git (git failed, no commit is older than the answer, or the commit clocks disagree), so a change to them cannot be told',
      "approvals: UI approved: 12.1's mockup _evidence/mockups/list.png was added after the approval; show it on the plan page and ask a new question that names what changed",
    ])
    expect(mockLab({ mockupsAt: '2026-12-08T09:00:00Z' }).verdict()).toMatchObject({ allowed: true })
  })
  it('committed in the same second as the message (git keeps whole seconds): refused; a second before: counts', () => {
    // the UI approved message is typed at 2026-12-08T10:02:00.000Z (APPROVED)
    expect(mockLab({ mockupsAt: '2026-12-08T10:02:00Z' }).verdict().lines).toEqual([
      "approvals: UI approved: 12.1's mockup _evidence/mockups/list.png was added after the approval; show it on the plan page and ask a new question that names what changed",
    ])
    expect(mockLab({ mockupsAt: '2026-12-08T10:01:59Z' }).verdict()).toMatchObject({ allowed: true })
  })
})

// ── DW-10: the worker's refusal ──────────────────────────────────────────────

describe('DW-10: in a worker session the refusal points to escalate.mjs, never to the owner', () => {
  const ROLES = ['# Active Session', `Lead: ${LEAD} | Since: 2026-12-07T00:00:00Z`, `Worker: ${WORKER} | Since: 2026-12-07T00:00:00Z | Epic: ${FOLDER}`, ''].join('\n')
  const pairLab = (mode = 'pair') => {
    const t = lab({ text: '# Epic 12\n\n## Approvals\n\n', settings: { approvals: { since: '2026-12-01' }, sessions: { mode } } })
    const tree = join(t.base, 'epic')
    git(t.root, ['worktree', 'add', '-q', '-b', 'feature/epic-12-demo', tree])
    put(t.root, { [ACTIVE]: ROLES })
    const system = { ...SYSTEM, home: () => t.home }
    t.refusal = (session) => {
      const transcriptPath = session === null ? null : t.log(session, [typed('start the work', 1)], session === WORKER ? tree : t.root)
      const result = A.gate({ repo: tree, story: '12.1', transcriptPath }, system)
      return A.refusalLines(result, 'command-guard').join('\n')
    }
    return t
  }
  it('a worker: escalate.mjs add, and no "Show the owner"', () => {
    const text = pairLab().refusal(WORKER)
    expect(text).toContain('write an escalation to the lead with node .saen/escalate.mjs add --epic 12-demo')
    expect(text).not.toContain('Show the owner')
  })
  it('a lead, single mode, and no known session: the text as before', () => {
    for (const text of [pairLab().refusal(LEAD), pairLab('single').refusal(WORKER), pairLab().refusal(null)]) {
      expect(text).toContain('Show the owner')
      expect(text).not.toContain('escalate.mjs')
    }
  })
})

// ── DW-11: the sizes ─────────────────────────────────────────────────────────

describe('DW-11: every approvals script stays in its limit', () => {
  it('approvals.mjs, story-ready.mjs, story-ready-records.mjs and the new module: at most 500 lines and 40,960 bytes', () => {
    for (const name of ['approvals.mjs', 'approvals-mockups.mjs', 'approvals-transcript.mjs', 'approvals-sessions.mjs', 'story-ready.mjs', 'story-ready-records.mjs']) {
      const text = readFileSync(join(CORE, name), 'utf8')
      expect(text.split('\n').length - 1, name).toBeLessThanOrEqual(500)
      expect(Buffer.byteLength(text), name).toBeLessThanOrEqual(40960)
    }
  })
})

// ── DW-15 (R7): two approvals in one question box ────────────────────────────

describe('DW-15 (R7): each question-and-answer pair of one box is its own answer, with its own key', () => {
  const SCREENS = { 'STORY-12.1-a.md': story('12.1: a page', '- the list page') }
  const words = { plan: 'Approve the revised plan', ui: 'Approve the mockups', ready: READY_WORDS }
  it('the plan and the mockups asked in one box, then Ready: approved', () => {
    const t = lab({ text: readme(words), stories: SCREENS })
    const log = write(join(t.base, 'logs', `${S1}.jsonl`), [ask('q1', 1),
      box('q1', [['Approve the revised plan?', 'Approve the revised plan'], ['Approve the mockups?', 'Approve the mockups']], 2), typed(READY_WORDS, 3)])
    expect(t.gate(log)).toMatchObject({ allowed: true, why: 'approved' })
  })
  it('a pair whose question and answer hold no key does not count, though the other pair holds one', () => {
    const t = lab({ text: readme({ ...words, ui: 'yes go ahead with it' }), stories: SCREENS })
    const log = write(join(t.base, 'logs', `${S1}.jsonl`), [ask('q1', 1),
      box('q1', [['Approve the plan and the mockups?', 'Approve the revised plan'], ['Anything else?', 'yes go ahead with it']], 2), typed(READY_WORDS, 3)])
    expect(t.gate(log).lines).toEqual(['approvals: UI approved: the owner message holds no "screen", "mockup" or "ui", nor does the question it answers; UI approved takes "screen", "mockup" or "ui" in the owner\'s own message or in the question the owner answered (an answer in the question box counts)']) // 119.19 DW-5
  })
  it('in the order of the box: the mockups pair before the plan pair is before the plan approval', () => {
    const t = lab({ text: readme(words), stories: SCREENS })
    const log = write(join(t.base, 'logs', `${S1}.jsonl`), [ask('q1', 1),
      box('q1', [['Approve the mockups?', 'Approve the mockups'], ['Approve the revised plan?', 'Approve the revised plan']], 2), typed(READY_WORDS, 3)])
    expect(t.gate(log).lines).toEqual(['approvals: UI approved: before the plan approval'])
  })
  it('two records that quote the same pair: still the same owner message', () => {
    const t = lab({ text: readme({ ...words, ui: 'Approve the revised plan and the mockups', plan: 'Approve the revised plan and the mockups' }), stories: SCREENS })
    const log = write(join(t.base, 'logs', `${S1}.jsonl`), [ask('q1', 1),
      box('q1', [['Approve?', 'Approve the revised plan and the mockups'], ['Other?', 'none']], 2), typed(READY_WORDS, 3)])
    expect(t.gate(log).lines).toEqual(['approvals: UI approved: same owner message as Plan approved'])
  })
})

// ── DW-13, DW-14: READY's token line ─────────────────────────────────────────

describe('DW-13, DW-14: READY asks for the story\'s token line where the token hook is set up', () => {
  const STORY = `docs/epics/${FOLDER}/stories/STORY-12.1-a.md`
  const LOG = `docs/epics/${FOLDER}/_evidence/agent-runs.jsonl`
  const HOOK = { hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'node .saen/agent-runs.mjs' }] }] } }
  const hookLine = (more = {}) => ({ time: '2026-12-08T10:00:00Z', agentId: 'a1', agentType: 'sl-builder', stage: 'build', story: '12.1', model: 'claude-x', inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4, minutes: 1, ...more })
  const handLine = (note) => ({ date: '2026-12-08', story: '12.1', stage: 'build', model: 'claude-x', tokens: 10, minutes: 1, kind: 'agent', note })
  /** A repo with checks.ready on, the hook script, its settings entry (`settings` null: none) and token `lines`. */
  const tokenLab = ({ settings = HOOK, script = true, lines = [], lock = { [LOCK]: { ...lockOf('1.8.4', ['core', 'guard']), files: { '.saen/agent-runs.mjs': 'x' } } } } = {}) => {
    const t = lab({ settings: { schemaVersion: 1, layers: ['core', 'guard'] }, extra: {
      ...lock, ...(script ? { '.saen/agent-runs.mjs': '// the hook\n' } : {}), ...(settings === null ? {} : { '.claude/settings.json': settings }),
    } })
    git(t.root, ['switch', '-q', '-c', 'story/12.1'])
    if (lines.length > 0) put(t.root, { [LOG]: lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n' })
    commitAt(t.root, {}, '2026-12-06T12:00:00Z', 'story')
    t.ready = (mod = RR) => {
      const system = { ...mod.SYSTEM, stateDir: () => join(t.base, 'state'), hooks: { home: () => t.home } }
      return mod.readyFindings({ top: t.root, storyPath: join(t.root, STORY), base: 'main', testFiles: [] }, system)
    }
    return t
  }
  const NONE = `story-ready: no token line: 12.1 has no build line in ${LOG}; the token hook wrote none (see its stderr line), add it by hand with a note`
  const notChecked = (why) => `story-ready: token line not checked: ${why} (node .saen/hooks.mjs check)`
  const tokenLines = (found) => [...found.lines, ...found.notes].filter((l) => /token line/.test(l))

  it('DW-13: no build line of the story: the finding', () => {
    expect(tokenLab().ready().lines).toContain(NONE)
  })
  /** The drive register (sessions.mjs epicDriven) in a state folder of its own: `lines` written to drive/sessions.jsonl. */
  const register = (t, lines) => {
    const state = join(t.base, `drive-state-${Math.random().toString(36).slice(2)}`)
    mkdirSync(join(state, 'drive'), { recursive: true })
    if (lines !== null) writeFileSync(join(state, 'drive', 'sessions.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
    return { env: () => ({ SAEN_STATE_DIR: state }), home: () => t.home, uid: () => process.getuid() }
  }
  const DRIVER = { session: '22222222-2222-4222-8222-222222222222', driver: '33333333-3333-4333-8333-333333333333', time: '2026-12-18T10:00:00.000Z' }
  it('1.9.5: a READY the epic driver runs (--driven <the story\'s epic>, the register lists the epic) collects nothing and leaves the token line to the retro', () => {
    const t = tokenLab()
    let collected = 0
    const system = { ...RR.SYSTEM, stateDir: () => join(t.base, 'state'), hooks: { home: () => t.home }, env: {},
      sessions: register(t, [{ ...DRIVER, epic: '99-another' }, { ...DRIVER, epic: FOLDER }]), collect: () => ((collected += 1), { ok: true }) }
    const found = RR.readyFindings({ top: t.root, storyPath: join(t.root, STORY), base: 'main', testFiles: [], driven: FOLDER }, system)
    expect(tokenLines(found)).toEqual(["story-ready: token line not checked: the epic driver adds its sessions' lines at the retro"])
    expect(collected).toBe(0)
  })
  it('last review L-A: --driven with no register line of the epic (none, another epic\'s, or a register that cannot be read) keeps the finding', () => {
    const t = tokenLab()
    const asks = { top: t.root, storyPath: join(t.root, STORY), base: 'main', testFiles: [], driven: FOLDER }
    const base = { ...RR.SYSTEM, stateDir: () => join(t.base, 'state'), hooks: { home: () => t.home }, env: {}, collect: () => ({ ok: true }) }
    const unreadable = register(t, null)
    mkdirSync(join(unreadable.env().SAEN_STATE_DIR, 'drive', 'sessions.jsonl')) // a folder, not the list
    for (const sessions of [register(t, null), register(t, [{ ...DRIVER, epic: '99-another' }]), unreadable]) {
      expect(RR.readyFindings(asks, { ...base, sessions }).lines).toContain(NONE)
    }
  })
  it('delta review L2: no environment variable softens the token line; --driven naming another epic does not either', () => {
    const t = tokenLab()
    const base = { ...RR.SYSTEM, stateDir: () => join(t.base, 'state'), hooks: { home: () => t.home }, collect: () => ({ ok: true }) }
    const asks = { top: t.root, storyPath: join(t.root, STORY), base: 'main', testFiles: [] }
    // the variable the earlier 1.9.5 build read: set by any session's shell, it changes nothing now
    expect(RR.readyFindings(asks, { ...base, env: { SAEN_READY_DRIVEN: FOLDER } }).lines).toContain(NONE)
    expect(RR.readyFindings({ ...asks, driven: '99-another' }, { ...base, env: {} }).lines).toContain(NONE)
  })
  it('1.9.5: story-ready run inside a driver\'s session (no READY mark) still checks the line but never runs the collector', () => {
    const t = tokenLab()
    let collected = 0
    const system = { ...RR.SYSTEM, stateDir: () => join(t.base, 'state'), hooks: { home: () => t.home }, env: { SAEN_DRIVE_SESSION: '11111111-1111-4111-8111-111111111111' },
      collect: () => ((collected += 1), { ok: true }) }
    expect(RR.readyFindings({ top: t.root, storyPath: join(t.root, STORY), base: 'main', testFiles: [] }, system).lines).toContain(NONE)
    expect(collected).toBe(0)
  })
  it('DW-13: a hook line of stage build with the story counts', () => {
    expect(tokenLines(tokenLab({ lines: [hookLine()] }).ready())).toEqual([])
  })
  it('DW-13: a hand-written line with a note counts, and READY names it as hand-written', () => {
    const found = tokenLab({ lines: [hookLine({ story: '12.2' }), handLine('the hook was not set up for this run')] }).ready()
    expect(found.lines).not.toContain(NONE)
    expect(found.notes).toContain(`story-ready: the token line of 12.1 is hand-written, with a note (${LOG} line 2)`)
    expect(tokenLab({ lines: [handLine(null)] }).ready().lines).toContain(NONE)
  })
  it('DW-13: another story, another stage, or another epic\'s log does not count; a bad line is no line', () => {
    expect(tokenLab({ lines: [hookLine({ story: '12.2' })] }).ready().lines).toContain(NONE)
    expect(tokenLab({ lines: [hookLine({ stage: 'merge' })] }).ready().lines).toContain(NONE)
    expect(tokenLab({ lines: ['not json', JSON.stringify({ ...hookLine(), extra: 1 })] }).ready().lines).toContain(NONE)
    const other = tokenLab()
    put(other.root, { 'docs/epics/13-next/_evidence/agent-runs.jsonl': `${JSON.stringify(hookLine())}\n` })
    expect(other.ready().lines).toContain(NONE)
  })
  it('DW-14: the hook not set up (no script, or no SubagentStop entry): one line, no finding', () => {
    for (const t of [tokenLab({ script: false }), tokenLab({ settings: null })]) {
      const found = t.ready()
      expect(tokenLines(found)).toEqual([notChecked('the token hook is not set up')])
      expect(found.lines.filter((l) => /token line/.test(l))).toEqual([])
    }
  })
  it('DW-14: settings that cannot be read: the line with its reason', () => {
    const t = tokenLab({ settings: '{ not json' })
    const why = `hooks.mjs cannot read the settings: ${join(t.root, '.claude', 'settings.json')} is not plain JSON`
    expect(tokenLines(t.ready())).toEqual([notChecked(why)])
  })
  it('DW-14: hooks.mjs missing: the line with its reason', async () => {
    const copy = join(temp(), '.saen')
    mkdirSync(copy)
    for (const name of readdirSync(CORE).filter((n) => n.endsWith('.mjs') && n !== 'hooks.mjs')) copyFileSync(join(CORE, name), join(copy, name))
    const mod = await import(pathToFileURL(join(copy, 'story-ready-records.mjs')).href)
    expect(tokenLines(tokenLab().ready(mod))).toEqual([notChecked('hooks.mjs cannot be loaded')])
  })
})
