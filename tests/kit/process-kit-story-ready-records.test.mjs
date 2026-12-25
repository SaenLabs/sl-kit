/**
 * process-kit-story-ready-records.test.mjs — story 108.4: READY refuses a story without its records,
 * `kit/core/.saen/story-ready-records.mjs` as `kit/core/.saen/story-ready.mjs` runs it with `checks.ready` on.
 *
 * Each case makes a real git repo under the system's temporary folder (no real git config is read): `main` holds the
 * settings and the epic's story file, the story branch adds a test file, a source file and the ticked story. Records
 * are written with check-records.mjs's `append` into the case's own state folder, and story-ready.mjs's `main` runs
 * in this process with a system that names that state folder, so ~/.saen-kit is never read or written.
 *
 * KIT_STORY_READY_SCRIPT can name another copy of story-ready.mjs (to show these tests failing on the old one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_STORY_READY_SCRIPT ?? join(SAEN, 'story-ready.mjs')
const RULES = join(dirname(SCRIPT), 'story-ready-records.mjs')
const ENV = { PATH: process.env.PATH ?? '', LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const FOLDER = '12-records'
const STORY = `docs/epics/${FOLDER}/stories/STORY-12.1-a-story.md`
const CTRL = String.fromCharCode(7)

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

let ready
let records
beforeAll(async () => {
  ready = await import(pathToFileURL(SCRIPT).href)
  records = await import(pathToFileURL(join(SAEN, 'check-records.mjs')).href)
})

const sha = (text) => createHash('sha256').update(text).digest('hex')

/** A story file: header lines, then the Done When items. */
function storyText(items, header = []) {
  const head = ['# Story 12.1: a story', '', '**Batch**: 1', ...header, '', '## Goal', '', 'Something.', '']
  return [...head, '## Done When', '', ...items, '', '## Files', '', '- `src/x.mjs`', ''].join('\n')
}
const BASE_ITEMS = ['- [ ] **DW-1** the first thing', '      that wraps', '- [ ] **DW-2** the second thing']
const TIP_ITEMS = ['- [x] **DW-1** the first thing', '      that wraps', '      - → `src/x.mjs`',
  '- [x] **DW-2** the second thing', '      - → `src/x.mjs`']

/**
 * A repo: main holds the settings and the story at its plan state; branch story/12.1 adds `tests` (path -> text),
 * src/x.mjs and the ticked story (`tip`). Returns helpers to commit more, write records and run story-ready.
 */
function lab({ settings = { schemaVersion: 1, layers: ['core', 'guard'] }, base = storyText(BASE_ITEMS),
  tip = storyText(TIP_ITEMS), tests = { 'tests/new.test.mjs': 'export {}\n' }, onMain = true } = {}) {
  const repo = temp('kit-ready-rec-repo-')
  const state = temp('kit-ready-rec-state-')
  const git = (...args) => {
    const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid']
    const safe = ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
    const r = spawnSync('git', [...who, ...safe, ...args], { cwd: repo, env: ENV, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  const put = (files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
  }
  const commit = (files, message = 'change') => {
    put(files)
    git('add', '-A')
    git('commit', '-q', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  commit({ 'README.md': 'readme\n', '.saen/process.json': JSON.stringify(settings), ...(onMain ? { [STORY]: base } : {}) })
  git('switch', '-q', '-c', 'story/12.1')
  const head = commit({ ...tests, 'src/x.mjs': 'export const x = 1\n', [STORY]: tip }, 'story')
  const recordSystem = { ...records.SYSTEM, cwd: () => repo, stateDir: () => state }
  const made = { repo, state, git, put, commit, head, story: join(repo, STORY) }
  /** Writes a record; `more` changes its keys. */
  made.record = (more = {}) => {
    const files = Object.keys(tests).map((path) => ({ path, sha256: sha(tests[path]) }))
    records.append({
      v: 1, time: new Date().toISOString(), kind: 'own-tests', story: '12.1', epic: FOLDER,
      commit: git('rev-parse', 'HEAD'), clean: true, files, exit: 0, signal: null, ranS: 2, lease: null,
      what: 'own tests', argv: sha('argv'), ...more,
    }, recordSystem)
  }
  /** Runs story-ready in this process; reads counts the record reads. */
  made.run = async (args = ['--base', 'main']) => {
    const out = []
    const err = []
    const counted = { reads: 0 }
    const system = {
      cwd: () => repo, out: (t) => out.push(t), err: (t) => err.push(t),
      records: { ...ready.SYSTEM.records, stateDir: () => state, collect: () => ({ ok: true }),
        readRecords: (filter, sys) => (counted.reads += 1, ready.SYSTEM.records.readRecords(filter, sys)) },
    }
    const code = await ready.main(['--story', made.story, ...args], system)
    const all = out.join('').split('\n').filter((l) => l !== '')
    // kit 1.8.4 (story 110.7 DW-14): these repos have no token hook, so READY adds the one line that says the token
    // line was not checked; it is no finding, and process-kit-approvals-1-8-4.test.mjs tests it. It is kept apart here.
    const TOKEN = 'story-ready: token line not checked: the token hook is not set up (node .saen/hooks.mjs check)'
    const lines = all.filter((l) => l !== TOKEN)
    return { code, lines, err: err.join(''), reads: counted.reads, token: all.length - lines.length }
  }
  return made
}
const NO_RECORD = (made) => `story-ready: no own-tests record covering ${made.git('rev-parse', 'HEAD').slice(0, 12)} ` +
  '(node .saen/broker.mjs run --record own-tests --story 12.1 -- <the test command>)'

// ── DW-2: the own-tests record ───────────────────────────────────────────────

describe('DW-2: a story branch with a new test file needs an own-tests record', () => {
  it('no record: the no-own-tests line, exit 1, no ready line', async () => {
    const made = lab()
    const r = await made.run()
    expect(r).toMatchObject({ code: 1, lines: [NO_RECORD(made)] })
    expect(r.reads).toBe(1)
  })
  it('a record of exit 0, clean, on the tip and holding the file: ready', async () => {
    const made = lab()
    made.record()
    expect(await made.run()).toMatchObject({ reads: 1, code: 0, lines: ['story-ready: ready (2 items)'] })
  })
})

// A pin of what story-ready.mjs already did before 113.1 (not fail-before evidence): READY after a merge-in.
describe('kit 1.9.2 (story 113.1 DW-2): the integration tip merged into the story carries no record over', () => {
  it('the old tip\'s record no longer counts; one on the new tip is ready; --base keeps its merge-base rule', async () => {
    const made = lab()
    made.record()
    made.git('switch', '-q', 'main')
    made.commit({ 'src/other.mjs': 'export const o = 1\n' }, 'another story merged')
    made.git('switch', '-q', 'story/12.1')
    made.git('merge', '-q', '--no-ff', '-m', 'take the integration tip', 'main')
    expect(await made.run()).toMatchObject({ code: 1, lines: [NO_RECORD(made)] })
    made.record()
    expect(await made.run()).toMatchObject({ code: 0, lines: ['story-ready: ready (2 items)'] })
  })
})

// ── R18: checks.ready comes from the default branch, never the story branch ─

describe('R18: a story branch cannot turn READY\'s records check off', () => {
  it('a story branch that commits checks.ready false still gets the no-own-tests line', async () => {
    const made = lab()
    made.commit({ '.saen/process.json': JSON.stringify({ schemaVersion: 1, layers: ['core', 'guard'], checks: { ready: false } }) })
    const r = await made.run()
    expect(r).toMatchObject({ code: 1, lines: [NO_RECORD(made)] })
    expect(r.reads).toBe(1)
  })
  it('the default branch that sets checks.ready false turns it off: ready with no record read', async () => {
    const made = lab({ settings: { schemaVersion: 1, layers: ['core', 'guard'], checks: { ready: false } } })
    expect(await made.run()).toMatchObject({ reads: 0, code: 0, lines: ['story-ready: ready (2 items)'] })
  })
})

// ── DW-3: records that do not count ──────────────────────────────────────────

describe('DW-3: a record that failed, ran dirty, is older than a source change or misses a file', () => {
  it('exit 1, or clean false: no own-tests record covering the tip', async () => {
    for (const more of [{ exit: 1 }, { clean: false }]) {
      const made = lab()
      made.record(more)
      expect(await made.run()).toMatchObject({ code: 1, lines: [NO_RECORD(made)] })
    }
  })
  it('a source file changed after the record: refused, the line names the new tip', async () => {
    const made = lab()
    made.record()
    made.commit({ 'src/x.mjs': 'export const x = 2\n' })
    expect(await made.run()).toMatchObject({ code: 1, lines: [NO_RECORD(made)] })
  })
  it('a test file changed after the record (its old sha256 in the record): refused', async () => {
    const made = lab()
    made.record()
    made.commit({ 'tests/new.test.mjs': 'export const y = 1\n' })
    expect(await made.run()).toMatchObject({ code: 1, lines: [NO_RECORD(made)] })
  })
  it('one of two new test files missing from the record: the file is named', async () => {
    const made = lab({ tests: { 'tests/a.test.mjs': 'a\n', 'tests/b.test.mjs': 'b\n' } })
    made.record({ files: [{ path: 'tests/a.test.mjs', sha256: sha('a\n') }] })
    const r = await made.run()
    expect(r).toMatchObject({ code: 1, lines: ['story-ready: test file not in the own-tests run: tests/b.test.mjs'] })
  })
  it('a commit after the record that changes only the epic folder still passes', async () => {
    const made = lab()
    made.record()
    made.commit({ [`docs/epics/${FOLDER}/notes.md`]: 'notes\n', [STORY]: storyText([...TIP_ITEMS, '']) })
    expect(await made.run()).toMatchObject({ reads: 1, code: 0, lines: ['story-ready: ready (2 items)'] })
  })
  it('a record of another story, or of the same story in another epic folder, is not counted', async () => {
    for (const more of [{ story: '12.2' }, { epic: '12-other' }, { kind: 'light-check', story: null }]) {
      const made = lab()
      made.record(more)
      expect(await made.run()).toMatchObject({ code: 1, lines: [NO_RECORD(made)] })
    }
  })
})

// ── DW-4: checks.testFiles ───────────────────────────────────────────────────

describe('DW-4: a checks.testFiles pattern makes a file a test file', () => {
  const settings = { schemaVersion: 1, layers: ['core'], checks: { ready: true, testFiles: ['checks/*.mjs'] } }
  it('a changed checks/x.mjs missing from the record is named; held, it is ready', async () => {
    const tests = { 'tests/new.test.mjs': 'n\n', 'checks/x.mjs': 'c\n' }
    const made = lab({ settings, tests })
    made.record({ files: [{ path: 'tests/new.test.mjs', sha256: sha('n\n') }] })
    expect(await made.run()).toMatchObject({ code: 1, lines: ['story-ready: test file not in the own-tests run: checks/x.mjs'] })
    made.record()
    expect(await made.run()).toMatchObject({ reads: 1, code: 0, lines: ['story-ready: ready (2 items)'] })
  })
  it('without the pattern, checks/x.mjs is a source file and need not be in the record', async () => {
    const made = lab({ tests: { 'tests/new.test.mjs': 'n\n', 'checks/x.mjs': 'c\n' } })
    made.record({ files: [{ path: 'tests/new.test.mjs', sha256: sha('n\n') }] })
    expect(await made.run()).toMatchObject({ reads: 1, code: 0 })
  })
})

// ── DW-5: the live call ──────────────────────────────────────────────────────

describe('DW-5: a story with a live service needs a live-call record', () => {
  const live = (line) => storyText(TIP_ITEMS, [line])
  it('`**Live service**: voice` with no live-call record: the line; with one of exit 0: ready', async () => {
    const made = lab({ tip: live('**Live service**: voice'), base: storyText(BASE_ITEMS, ['**Live service**: voice']) })
    made.record()
    expect(await made.run()).toMatchObject({ code: 1, lines: ['story-ready: no live-call record: voice'] })
    made.record({ kind: 'live-call', exit: 1 })
    expect(await made.run()).toMatchObject({ code: 1, lines: ['story-ready: no live-call record: voice'] })
    made.record({ kind: 'live-call' })
    expect(await made.run()).toMatchObject({ reads: 1, code: 0, lines: ['story-ready: ready (2 items)'] })
  })
  it('`**Live service**: none`, and no line: no record asked', async () => {
    for (const tip of [live('**Live service**: none'), storyText(TIP_ITEMS)]) {
      const made = lab({ tip })
      made.record()
      expect(await made.run()).toMatchObject({ reads: 1, code: 0, lines: ['story-ready: ready (2 items)'] })
    }
  })
  it('an empty name, 300 characters or a control character: a finding, printed escaped', async () => {
    const cases = [['', ''], ['v'.repeat(300), 'v'.repeat(60)], [`vo${CTRL}ice`, 'vo\\x07ice']]
    for (const [name, shown] of cases) {
      const made = lab({ tip: live(`**Live service**: ${name}`) })
      made.record()
      made.record({ kind: 'live-call' })
      const r = await made.run()
      expect(r.code).toBe(1)
      expect(r.lines).toEqual([`story-ready: the Live service line holds no service name: ${shown}`])
    }
  })
})

// ── DW-6: the Done When text ─────────────────────────────────────────────────

describe('DW-6: a Done When item changed on the story branch', () => {
  const run = async (tip) => {
    const made = lab({ tip: storyText(tip) })
    made.record()
    return made.run()
  }
  it('reworded, deleted and added items are each named', async () => {
    expect(await run(TIP_ITEMS.map((l) => l.replace('the second thing', 'a second thing'))))
      .toMatchObject({ code: 1, lines: ['story-ready: Done When changed: DW-2'] })
    expect(await run(TIP_ITEMS.slice(0, 3))).toMatchObject({ code: 1, lines: ['story-ready: Done When removed: DW-2'] })
    expect(await run([...TIP_ITEMS, '- [x] **DW-3** a third', '      - → `src/x.mjs`']))
      .toMatchObject({ code: 1, lines: ['story-ready: Done When added: DW-3'] })
  })
  it('a ticked box, added evidence and re-wrapped whitespace: no finding', async () => {
    const rewrapped = ['- [X]   **DW-1**   the first', '  thing that wraps', '  - → `src/x.mjs`', '  - → a note',
      '      more words below the evidence', '- [x] **DW-2** the second', '            thing', '      - → `src/x.mjs`']
    expect(await run(rewrapped)).toMatchObject({ reads: 1, code: 0, lines: ['story-ready: ready (2 items)'] })
  })
  it('an item moved inside the list: no finding; an id twice: one finding', async () => {
    const moved = [...TIP_ITEMS.slice(3), ...TIP_ITEMS.slice(0, 3)]
    expect(await run(moved)).toMatchObject({ reads: 1, code: 0, lines: ['story-ready: ready (2 items)'] })
    const twice = [...TIP_ITEMS, '- [x] **DW-1** again', '      - → `src/x.mjs`']
    expect(await run(twice)).toMatchObject({ code: 1, lines: ['story-ready: Done When id twice: DW-1'] })
  })
  it('the requirement text rule, as a function', async () => {
    const m = await import(pathToFileURL(RULES).href)
    const text = storyText(['- [x] **DW-1** a', '    b', '    - → `x`', '    c', '- [ ] no id', '- [ ] DW-2: plain id'])
    expect(m.requirementTexts(text)).toEqual([{ id: 'DW-1', text: '**DW-1** a b' }, { id: 'DW-2', text: 'DW-2: plain id' }])
  })
})

// ── DW-7: a base that cannot be compared ─────────────────────────────────────

describe('DW-7: the story file missing at --base, or --base no commit: one finding, never a pass', () => {
  it('the story file missing at --base', async () => {
    const made = lab({ onMain: false })
    made.record()
    expect(await made.run()).toMatchObject({ code: 1, lines: [`story-ready: the story file is not on main: ${STORY}`] })
  })
  it('--base not a commit, or not given', async () => {
    const made = lab()
    made.record()
    expect(await made.run(['--base', 'nosuch'])).toMatchObject({ code: 1, lines: ['story-ready: --base is not a commit: nosuch'] })
    const r = await made.run([])
    expect(r.code).toBe(1)
    expect(r.lines).toEqual(['story-ready: --base is needed while checks.ready is on (the branch the story was cut from)'])
  })
})

// ── break-it list ────────────────────────────────────────────────────────────

describe('108.4 break-it list', () => {
  it('--base shaped as a command, or naming a path of the repo too: exit 2', async () => {
    const made = lab()
    made.record()
    made.git('branch', 'src')
    for (const base of ['origin/main; rm -rf x', 'src']) {
      const r = await made.run(['--base', base])
      expect(r.code, base).toBe(2)
      expect(r.lines).toEqual([])
    }
  })
  it('a store that is a link: check records cannot be read, never a pass', async () => {
    const made = lab()
    const real = temp('kit-ready-rec-real-')
    writeFileSync(join(real, 'x.jsonl'), '')
    mkdirSync(join(made.state, 'check-records'), { recursive: true, mode: 0o700 })
    const { repoOf } = await import(pathToFileURL(join(SAEN, 'broker-log.mjs')).href)
    symlinkSync(join(real, 'x.jsonl'), join(made.state, 'check-records', `${repoOf(made.repo).repo}.jsonl`))
    const r = await made.run()
    expect(r.code).toBe(1)
    expect(r.lines).toHaveLength(1)
    expect(r.lines[0]).toMatch(/^story-ready: check records cannot be read: /)
  })
  it('a story file edited in the work tree but not committed: the committed tip is judged, one line says so', async () => {
    const made = lab()
    made.record()
    writeFileSync(made.story, storyText(BASE_ITEMS))
    const r = await made.run()
    expect(r).toMatchObject({ reads: 1, code: 0 })
    expect(r.lines).toEqual([
      `story-ready: the story file in the work tree differs from ${made.head.slice(0, 12)}; the committed one is judged`,
      'story-ready: ready (2 items)',
    ])
  })
  it('settings in error at HEAD: exit 3 and no ready line', async () => {
    const made = lab({ settings: { schemaVersion: 1, layers: ['core'], checks: { ready: 'yes' } } })
    const r = await made.run()
    expect(r.code).toBe(3)
    expect(r.lines).toEqual(['story-ready: settings in error: checks.ready: must be true or false, found "yes"'])
  })
  it('a story file outside the repo: one finding', async () => {
    const made = lab()
    made.record()
    const outside = join(temp('kit-ready-rec-out-'), 'STORY-12.1-a-story.md')
    writeFileSync(outside, storyText(TIP_ITEMS))
    const out = []
    const system = { cwd: () => made.repo, out: (t) => out.push(t), err: () => {},
      records: { ...ready.SYSTEM.records, stateDir: () => made.state, collect: () => ({ ok: true }) } }
    expect(await ready.main(['--story', outside, '--base', 'main'], system)).toBe(1)
    expect(out.join('')).toContain('story-ready: the story file is not in this repo')
  })
})

// ── R14 M3: --base must be the epic's integration branch or its merge base ─────────────────────────────────

describe("R14 M3: --base is the epic's integration branch (or its merge base), never HEAD or after the tip", () => {
  const HOLDS = (made, base) => `story-ready: --base ${base} holds the story tip ${made.head.slice(0, 12)}: ` +
    "name the epic's integration branch (or its merge base), not HEAD or a branch after it"
  it('--base HEAD, the story branch, or a branch made after the tip: one finding, never ready', async () => {
    const made = lab()
    made.record({ files: [] }) // a record naming no file: --base HEAD would ask for none
    made.git('branch', 'later')
    for (const base of ['HEAD', 'story/12.1', 'later']) {
      expect(await made.run(['--base', base]), base).toMatchObject({ code: 1, lines: [HOLDS(made, base)] })
    }
  })
  it('with the integration branch here: it, or its merge base, is ready; another branch is a finding', async () => {
    const made = lab()
    made.record()
    made.git('branch', 'feature/epic-12-records', 'main')
    made.git('branch', 'elsewhere', 'main')
    made.git('switch', '-q', 'elsewhere')
    made.commit({ 'other.txt': 'x\n' }, 'elsewhere')
    made.git('switch', '-q', 'story/12.1')
    expect(await made.run(['--base', 'feature/epic-12-records'])).toMatchObject({ code: 0, lines: ['story-ready: ready (2 items)'] })
    expect(await made.run(['--base', 'main'])).toMatchObject({ code: 0 }) // main is the merge base here
    expect(await made.run(['--base', 'elsewhere'])).toMatchObject({ code: 1, lines: [
      "story-ready: --base elsewhere is not the epic's integration branch (feature/epic-12-records) or its merge base with the story"] })
  })
})

// ── R14 M4: one Done When section; no network call behind `Live service: none` ─────────────────────────────

describe('R14 M4: a second Done When section, and a network call with Live service none', () => {
  it('a new first `## Done When` above the planned one: a finding, never ready', async () => {
    const extra = ['## Done When', '', '- [x] the code is written', '      - → `src/x.mjs`', ''].join('\n')
    const made = lab({ tip: storyText(TIP_ITEMS).replace('## Done When', `${extra}\n## Done When`) })
    made.record()
    const r = await made.run()
    expect(r.code).toBe(1)
    expect(r.lines).toContain('story-ready: more than one ## Done When section (2): a story has one')
    expect(r.lines).not.toContain('story-ready: ready (1 items)')
  })
  it('Live service none, or no line, and a source file that adds fetch(: one finding naming the file and line', async () => {
    for (const header of [['**Live service**: none'], []]) {
      const made = lab({ base: storyText(BASE_ITEMS, header), tip: storyText(TIP_ITEMS, header),
        tests: { 'tests/new.test.mjs': 'await fetch("http://x")\n' } })
      made.commit({ 'src/pay.mjs': 'export const a = 1\nexport const pay = () => fetch("https://pay.example")\n' }, 'pay')
      made.record()
      expect(await made.run()).toMatchObject({ code: 1, lines: ['story-ready: the story adds a network call but its Live service is none: src/pay.mjs:2'] })
    }
  })
  it('each client form counts; a test file or a doc that names fetch does not', async () => {
    const forms = ["import https from 'node:https'", 'const ws = new WebSocket(url)', "const axios = require('axios')",
      'http.get(url, done)', 'import requests']
    for (const [i, line] of forms.entries()) {
      const made = lab()
      made.commit({ [i === 4 ? 'src/call.py' : 'src/call.mjs']: `${line}\n` }, 'call')
      made.record()
      expect((await made.run()).lines, line).toEqual([expect.stringMatching(/^story-ready: the story adds a network call but its Live service is none: src\/call\.(?:mjs|py):1$/)])
    }
    const quiet = lab()
    quiet.commit({ 'docs/how.md': 'call fetch(url)\n', 'tests/more.test.mjs': 'fetch(url)\n' }, 'docs')
    quiet.record({ files: [{ path: 'tests/more.test.mjs', sha256: sha('fetch(url)\n') }, { path: 'tests/new.test.mjs', sha256: sha('export {}\n') }] })
    expect(await quiet.run()).toMatchObject({ code: 0, lines: ['story-ready: ready (2 items)'] })
  })
  it('a named Live service with a live-call record and a fetch: ready (the live-call rule covers it)', async () => {
    const header = ['**Live service**: payments']
    const made = lab({ base: storyText(BASE_ITEMS, header), tip: storyText(TIP_ITEMS, header) })
    made.commit({ 'src/pay.mjs': 'fetch("https://pay.example")\n' }, 'pay')
    made.record()
    made.record({ kind: 'live-call', files: [] })
    expect(await made.run()).toMatchObject({ code: 0, lines: ['story-ready: ready (2 items)'] })
  })
})

// ── story 119.12 DW-4: the token log of the epic tree ────────────────────────

describe('story 119.12 DW-4: the token line is read from the epic tree, then the top folder, and READY names the file', () => {
  const HOOK = { hooks: { SubagentStop: [{ hooks: [{ type: 'command', command: 'node .saen/agent-runs.mjs' }] }] } }
  const KIT_LOCK = { schemaVersion: 1, kitVersion: '1.9.7', layers: ['core', 'guard'], files: { '.saen/agent-runs.mjs': 'x' } }
  const LOG = `docs/epics/${FOLDER}/_evidence/agent-runs.jsonl`
  const hookLine = { time: '2026-12-24T10:00:00Z', agentId: 'a1', agentType: 'sl-builder', stage: 'build', story: '12.1',
    model: 'claude-x', inTokens: 1, outTokens: 2, cacheRead: 3, cacheWrite: 4, minutes: 1 }
  const handLine = { date: '2026-12-24', story: '12.1', stage: 'build', model: 'claude-x', tokens: 10, minutes: 1, kind: 'agent', note: 'by hand' }
  const ADD = 'the token hook wrote none (see its stderr line), add it by hand with a note'
  let RR
  beforeAll(async () => {
    RR = await import(pathToFileURL(RULES).href)
  })

  /**
   * A repo whose origin/main holds `integrationBranch: committed`, the token hook and its settings entry; the main
   * worktree has no .saen/process.json on disk (unless `mainFile`); the epic tree is a worktree on epic/12 and the story
   * worktree one on story/12.1-a cut from it, with the ticked story committed.
   */
  function treeLab({ committed = 'epic/{NN}', mainFile = null } = {}) {
    const base = temp('kit-ready-tree-')
    const [home, main, epic, storyTree] = ['home', 'main', 'epic', 'story'].map((name) => join(base, name))
    mkdirSync(main)
    const git = (cwd, ...args) => {
      const who = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null']
      const r = spawnSync('git', [...who, ...args], { cwd, env: { ...ENV, HOME: home }, encoding: 'utf8' })
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
      return r.stdout.trim()
    }
    const put = (root, files) => {
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(root, path)), { recursive: true })
        writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text))
      }
    }
    const settings = { schemaVersion: 1, layers: ['core', 'guard'], integrationBranch: committed }
    put(main, { 'README.md': 'readme\n', '.saen/process.json': settings, '.saen/agent-runs.mjs': '// the hook\n',
      '.saen/process-kit.lock.json': KIT_LOCK, '.claude/settings.json': HOOK, [STORY]: storyText(BASE_ITEMS) })
    git(main, 'init', '-q', '-b', 'main')
    git(main, 'add', '-A')
    git(main, 'commit', '-q', '-m', 'plan')
    const origin = temp('kit-ready-origin-')
    git(origin, 'init', '-q', '--bare')
    git(main, 'remote', 'add', 'origin', origin)
    git(main, 'push', '-q', 'origin', 'main')
    git(main, 'worktree', 'add', '-q', '-b', 'epic/12', epic, 'main')
    git(main, 'worktree', 'add', '-q', '-b', 'story/12.1-a', storyTree, 'epic/12')
    put(storyTree, { 'src/x.mjs': 'export const x = 1\n', [STORY]: storyText(TIP_ITEMS) })
    git(storyTree, 'add', '-A')
    git(storyTree, 'commit', '-q', '-m', 'story')
    rmSync(join(main, '.saen', 'process.json'))
    if (mainFile !== null) put(main, { '.saen/process.json': { ...settings, integrationBranch: mainFile } })
    const log = (root, lines) => put(root, { [LOG]: lines.map((l) => JSON.stringify(l)).join('\n') + '\n' })
    const system = { ...RR.SYSTEM, stateDir: () => join(base, 'state'), hooks: { home: () => home }, collect: () => ({ ok: true }), env: {} }
    const found = () => RR.readyFindings({ top: storyTree, storyPath: join(storyTree, STORY), base: 'epic/12', testFiles: [] }, system)
    const tokens = () => {
      const got = found()
      return [...got.lines, ...got.notes].filter((l) => /token line/.test(l))
    }
    return { main, epic, story: storyTree, log, tokens, found }
  }
  const none = (files) => `story-ready: no token line: 12.1 has no build line in ${files}; ${ADD}`

  it('a main worktree with no settings and a custom integrationBranch on origin/main: the epic tree\'s log is read', () => {
    const t = treeLab()
    t.log(t.epic, [hookLine])
    expect(t.tokens()).toEqual([])
  })

  it('the main worktree\'s log is not read when the epic tree is found (1.9.7 read it)', () => {
    const t = treeLab()
    t.log(t.main, [hookLine])
    expect(t.tokens()).toEqual([none(`${join(t.epic, LOG)} or ${LOG}`)])
  })

  it('then the top folder; with no line, READY names each file it read', () => {
    const t = treeLab()
    t.log(t.story, [hookLine])
    expect(t.tokens()).toEqual([])
    const empty = treeLab()
    expect(empty.tokens()).toEqual([none(`${join(empty.epic, LOG)} or ${LOG}`)])
  })

  it('a hand-written line: READY names the file it was read from, the epic tree\'s first', () => {
    const t = treeLab()
    t.log(t.epic, [handLine])
    t.log(t.story, [{ ...hookLine, story: '12.2' }, handLine])
    expect(t.tokens()).toEqual([`story-ready: the token line of 12.1 is hand-written, with a note (${join(t.epic, LOG)} line 1)`])
    const top = treeLab()
    top.log(top.story, [{ ...hookLine, story: '12.2' }, handLine])
    expect(top.tokens()).toEqual([`story-ready: the token line of 12.1 is hand-written, with a note (${LOG} line 2)`])
  })

  it('B-6: an integrationBranch with no {NN} on the default branch: the main worktree\'s file, then the default name', () => {
    const disk = treeLab({ committed: 'epic-twelve', mainFile: 'epic/{NN}' })
    disk.log(disk.epic, [hookLine])
    expect(disk.tokens()).toEqual([])
    // neither names a branch with {NN}: the default name, which epic/12 does not fit, so the main worktree is read
    const neither = treeLab({ committed: 'epic-twelve' })
    neither.log(neither.epic, [hookLine])
    expect(neither.tokens()).toEqual([none(`${join(neither.main, LOG)} or ${LOG}`)])
  })
})

// ── DW-9: sizes ──────────────────────────────────────────────────────────────

describe('DW-9: the two files stay within the size limits', () => {
  it('story-ready.mjs <= 500 lines and 40,960 bytes; story-ready-records.mjs <= 500 lines', () => {
    const lines = (path) => readFileSync(path, 'utf8').split('\n').length
    expect(lines(SCRIPT)).toBeLessThanOrEqual(500)
    expect(readFileSync(SCRIPT).length).toBeLessThanOrEqual(40960)
    expect(lines(RULES)).toBeLessThanOrEqual(500)
    expect(readFileSync(RULES).length).toBeLessThanOrEqual(40960)
  })
})
