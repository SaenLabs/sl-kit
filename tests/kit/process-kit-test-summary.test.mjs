/**
 * process-kit-test-summary.test.mjs — story 112.17: `kit/core/.saen/test-summary.mjs`, the summary of a test log.
 *
 * The four logs in tests/fixtures/test-summary/ are cut from real runs (the Playwright one follows its list
 * reporter's format). KIT_TEST_SUMMARY_SCRIPT can name another copy of the script (to show these tests failing on a
 * missing one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_TEST_SUMMARY_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'test-summary.mjs')
const FIXTURES = join(REPO, 'tests', 'fixtures', 'test-summary')
const fixture = (name) => join(FIXTURES, name)
const text = (name) => readFileSync(fixture(name), 'utf8')

let m
const scratch = []
beforeAll(async () => {
  m = await import(pathToFileURL(SCRIPT).href)
})
afterAll(() => { for (const d of scratch) rmSync(d, { recursive: true, force: true }) })
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'kit-summary-')))
  scratch.push(d)
  return d
}
const cli = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: REPO })

describe('DW-1: counts and one line per failure, one fixture for each format', () => {
  it('node:test (spec reporter)', () => {
    const r = cli(fixture('node-test.log'))
    expect(r.status).toBe(0)
    expect(r.stdout.split('\n')).toEqual([
      'test-summary: node-test: 2 passed, 3 failed, 1 skipped',
      'FAIL s.test.mjs:6 beta group > inner bad',
      'FAIL s.test.mjs:9 delta', ''])
  })
  it('TAP', () => {
    const s = m.summarize(text('tap.log'))
    expect(s.format).toBe('tap')
    expect(s.counts).toEqual({ pass: 2, fail: 3, skip: 1 })
    expect(s.failures.map((f) => `${f.file}:${f.line} ${f.name}`)).toEqual([
      '/work/s.test.mjs:6 beta group > inner bad', '/work/s.test.mjs:9 delta'])
  })
  it('Vitest', () => {
    const s = m.summarize(text('vitest.log'))
    expect(s.format).toBe('vitest')
    expect(s.counts).toEqual({ pass: 1, fail: 2, skip: 1 })
    expect(s.lines.slice(1)).toEqual(['FAIL v.test.mjs:4 suite one > breaks', 'FAIL v.test.mjs:7 suite two > also breaks'])
  })
  it('Playwright', () => {
    const s = m.summarize(text('playwright.log'))
    expect(s.format).toBe('playwright')
    expect(s.counts).toEqual({ pass: 2, fail: 2, skip: 1 })
    expect(s.lines.slice(1)).toEqual(['FAIL tests/home.spec.ts:9 home › login fails',
      'FAIL tests/cart.spec.ts:12 cart › removes an item'])
  })
})

describe('DW-2: a failed subtest counts and is listed with its parent', () => {
  const log = ['TAP version 13', '# Subtest: outer', '    # Subtest: inner', '    not ok 1 - inner', '      ---',
    "      location: '/w/a.test.mjs:5:3'", '      ...', '    1..1', 'not ok 1 - outer', '  ---',
    "  failureType: 'subtestsFailed'", '  ...', '1..1', '# tests 2', '# pass 0', '# fail 2', ''].join('\n')
  it('lists the indented not ok as `outer > inner` once, not its parent a second time', () => {
    const s = m.summarize(log)
    expect(s.failures).toEqual([{ file: '/w/a.test.mjs', line: 5, name: 'outer > inner' }])
    expect(s.counts).toEqual({ pass: 0, fail: 2, skip: 0 })
  })
  it('keeps a parent that failed by itself', () => {
    const own = log.replace("failureType: 'subtestsFailed'", "failureType: 'testCodeFailure'")
    expect(m.summarize(own).failures.map((f) => f.name)).toEqual(['outer > inner', 'outer'])
  })
  it('does not list a skipped or todo not ok', () => {
    const s = m.summarize('not ok 1 - later # TODO soon\nok 2 - x # SKIP\n# tests 2\n# pass 0\n# fail 0\n# skipped 1\n')
    expect(s.failures).toEqual([])
  })
})

describe('names are made safe', () => {
  it('removes ANSI colours and shows control and direction characters as escapes', () => {
    const log = `\u001b[31mnot ok 1 - bad ‮evil\u0007 name\u001b[0m\n# tests 1\n# pass 0\n# fail 1\n`
    expect(m.summarize(log).failures[0].name).toBe('bad \\u{202e}evil\\u{7} name')
  })
})
