/**
 * process-kit-stricter-tests.test.mjs: story 111.10, the list of tests that were only made stricter
 * (stricter-tests.mjs, R8). Each test has a git repo of its own.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const { readStricter, stricterPaths } = await import(join(CORE, 'stricter-tests.mjs'))
const EPIC = '12-demo'
const LIST = `docs/epics/${EPIC}/stricter-tests.json`
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
const ENTRY = Object.freeze({ path: 'tests/old.test.mjs', story: '12.1', reason: 'one more case' })
const listOf = (...tests) => JSON.stringify({ v: 1, tests })

class Lab {
  constructor() {
    this.top = realpathSync(mkdtempSync(join(tmpdir(), 'kit-stricter-')))
    scratch.push(this.top)
    this.git('init', '-q', '-b', 'main')
    this.base = this.commit({ 'tests/old.test.mjs': 'old' })
  }
  git(...args) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.top, encoding: 'utf8', env })
    if (r.status !== 0) throw new Error(r.stderr)
    return r.stdout.trim()
  }
  put(files) {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(this.top, path)), { recursive: true })
      writeFileSync(join(this.top, path), text)
    }
  }
  commit(files) {
    this.put(files)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', 'one')
    return this.git('rev-parse', 'HEAD')
  }
  read(commit = 'HEAD', epic = EPIC) {
    return readStricter(this.top, commit, epic)
  }
  /** The refusal of a list with this text. */
  why(text) {
    const got = this.read(this.commit({ [LIST]: text }))
    expect(got.ok).toBe(false)
    expect(got.tests).toBeUndefined()
    return got.why
  }
}

describe('DW-5: the reader', () => {
  it('no file is an empty list; a list is read with its three keys', () => {
    const lab = new Lab()
    expect(lab.read()).toEqual({ ok: true, tests: [] })
    lab.commit({ [LIST]: listOf(ENTRY, { ...ENTRY, path: 'tests/b c.test.mjs', story: '012.3a' }) })
    expect(lab.read()).toEqual({ ok: true, tests: [ENTRY, { ...ENTRY, path: 'tests/b c.test.mjs', story: '012.3a' }] })
  })
  it('reads the commit it is given, never the work tree or the index', () => {
    const lab = new Lab()
    const listed = lab.commit({ [LIST]: listOf(ENTRY) })
    lab.put({ [LIST]: listOf({ ...ENTRY, reason: 'changed' }) })
    lab.git('add', '-A')
    expect(lab.read(listed)).toEqual({ ok: true, tests: [ENTRY] })
    expect(lab.read('HEAD')).toEqual({ ok: true, tests: [ENTRY] })
    expect(lab.read(lab.base)).toEqual({ ok: true, tests: [] })
  })
  it('a commit that is not there, an option for a commit, or a folder that is no name: refused, no throw', () => {
    const lab = new Lab()
    for (const commit of ['f'.repeat(40), '--all', '', undefined]) expect(lab.read(commit ?? null).ok).toBe(false)
    for (const epic of ['../12-demo', '-x', '', undefined]) expect(readStricter(lab.top, 'HEAD', epic).ok).toBe(false)
    const broken = { git: () => { throw new Error('no git') } }
    expect(readStricter(lab.top, 'HEAD', EPIC, broken)).toEqual({ ok: false, why: 'stricter-tests.json: no git' })
  })
})

describe('DW-3 and the break-it list: a list in error refuses the whole file', () => {
  it('a link, or a file over 256 KiB', () => {
    const lab = new Lab()
    expect(lab.why(`${listOf(ENTRY)}${' '.repeat(256 * 1024)}`)).toBe('stricter-tests.json: it is over 256 KiB')
    lab.put({ 'elsewhere.json': listOf(ENTRY) })
    rmSync(join(lab.top, LIST))
    symlinkSync('../../../elsewhere.json', join(lab.top, LIST))
    lab.commit({})
    expect(lab.read()).toEqual({ ok: false, why: 'stricter-tests.json: it is not a regular file' })
  })
  it('a file of exactly 256 KiB is read', () => {
    const lab = new Lab()
    lab.commit({ [LIST]: listOf(ENTRY).padEnd(256 * 1024) })
    expect(lab.read()).toEqual({ ok: true, tests: [ENTRY] })
  })
  it('text that is not JSON, or another shape', () => {
    const lab = new Lab()
    expect(lab.why('{')).toContain('it is not JSON')
    for (const value of [null, [], { tests: [] }, { v: 2, tests: [] }, { v: 1, tests: {} },
      { v: 1, tests: [], more: 1 }]) {
      expect(lab.why(JSON.stringify(value))).toContain('it must be { "v": 1, "tests": [...] }')
    }
  })
  it('an entry with no reason, a wrong story, a wrong path or other keys, beside a good one', () => {
    const lab = new Lab()
    const second = (more) => lab.why(listOf(ENTRY, { ...ENTRY, path: 'tests/two.test.mjs', ...more }))
    for (const reason of [undefined, 7]) expect(second({ reason })).toMatch(/entry 2: .*(exactly path|a reason)/)
    for (const reason of ['', '  ', 'two\nlines', 'x'.repeat(501), '‮hidden']) {
      expect(second({ reason })).toContain('needs a reason, one line of at most 500 characters')
    }
    for (const story of ['11.1', '112.1', '2.1']) expect(second({ story })).toContain('is not of this epic')
    for (const story of ['', '12', 'x 12.1', '12.1\n', 12.1]) expect(second({ story })).toContain('not a story id')
    for (const path of ['', '/etc/x', '../x', 'a//b', './a', 'a\nb', 7]) {
      expect(second({ path })).toContain('its path is not a path in the repo')
    }
    expect(second({ path: ENTRY.path })).toContain('entry 2: tests/old.test.mjs is listed twice')
    expect(second({ more: 1 })).toContain('needs exactly path, story and reason')
    expect(lab.why(listOf(null))).toContain('entry 1: needs exactly path, story and reason')
  })
})

describe('DW-2 and DW-3: which entries count', () => {
  it('a file on the base counts, a new one does not, and an entry for a file not run is refused', () => {
    const lab = new Lab()
    const fresh = { ...ENTRY, path: 'tests/new.test.mjs' }
    const head = lab.commit({ 'tests/old.test.mjs': 'more', 'tests/new.test.mjs': 'x', [LIST]: listOf(ENTRY, fresh) })
    const asked = { top: lab.top, head, base: lab.base, epic: EPIC }
    const got = stricterPaths({ ...asked, paths: [ENTRY.path, fresh.path] })
    expect([...got.counted]).toEqual([[ENTRY.path, '12.1']])
    expect([...got.changed]).toEqual([ENTRY.path])
    expect(stricterPaths({ ...asked, paths: [ENTRY.path] })).toEqual({ ok: false,
      why: 'stricter-tests.json: tests/new.test.mjs is not among the test files added or changed since the base' })
    expect(stricterPaths({ ...asked, base: 'f'.repeat(40), paths: [ENTRY.path, fresh.path] }).ok).toBe(false)
  })
})
