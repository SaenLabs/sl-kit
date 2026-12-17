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

describe('DW-3: at most 40 lines', () => {
  const many = (n) => ['TAP version 13',
    ...Array.from({ length: n }, (_, i) => `not ok ${i + 1} - t${i + 1}\n  ---\n  location: '/w/f.test.mjs:${i + 1}:1'\n  ...`),
    `1..${n}`, `# tests ${n}`, '# pass 0', `# fail ${n}`, ''].join('\n')
  it('shows 39 failures whole', () => {
    const s = m.summarize(many(39))
    expect(s.lines).toHaveLength(40)
    expect(s.lines.at(-1)).toBe('FAIL /w/f.test.mjs:39 t39')
  })
  it('cuts 100 failures to 40 lines ending with the count and the log path', () => {
    const r = spawnSync(process.execPath, [SCRIPT, join(temp(), 'x.log')], { encoding: 'utf8' })
    expect(r.status).toBe(2) // an unreadable file
    const dir = temp()
    writeFileSync(join(dir, 'big.log'), many(100))
    const out = cli(join(dir, 'big.log')).stdout.trimEnd().split('\n')
    expect(out).toHaveLength(40)
    expect(out.at(-1)).toBe(`and 62 more failures in ${join(dir, 'big.log')}`)
    expect(out[1]).toBe('FAIL /w/f.test.mjs:1 t1')
  })
})

describe('DW-4: an unknown format, or no count line', () => {
  it('prints the not-known line and the last 20 lines, never "0 failed"', () => {
    const dir = temp()
    const body = Array.from({ length: 50 }, (_, i) => `line ${i + 1}`).join('\n')
    writeFileSync(join(dir, 'u.log'), `${body}\n`)
    const out = cli(join(dir, 'u.log')).stdout.trimEnd().split('\n')
    expect(out[0]).toBe(`test-summary: format not known, read ${join(dir, 'u.log')}`)
    expect(out.slice(1)).toEqual(Array.from({ length: 20 }, (_, i) => `line ${i + 31}`))
    expect(out.join('\n')).not.toMatch(/failed/)
  })
  it('a TAP log cut before its count lines is not known', () => {
    const s = m.summarize('TAP version 13\nok 1 - a\nnot ok 2 - b\n', 'x.log')
    expect(s.format).toBeNull()
    expect(s.lines[0]).toBe('test-summary: format not known, read x.log')
  })
  it('a Vitest log with no count line is not known', () => {
    expect(m.summarize(' FAIL  a.test.mjs > t\nboom\n').counts).toBeNull()
  })
  it('empty text is not known', () => {
    expect(m.summarize('').lines).toEqual(['test-summary: format not known, read the log'])
  })
})

describe('long lines and several runs in one log', () => {
  it('cuts a line of megabytes before it is matched or printed', () => {
    const s = m.summarize(`✖ ${'a '.repeat(2_000_000)}\n`)
    expect(s.lines.join('\n').length).toBeLessThan(5000)
  })
  it('adds up the counts of each run, so an earlier failure is not lost', () => {
    const one = (fail) => `TAP version 13\n# tests 2\n# pass ${2 - fail}\n# fail ${fail}\n`
    expect(m.summarize(one(1) + one(0)).counts).toEqual({ pass: 3, fail: 1, skip: 0 })
    const row = (text) => `      Tests  ${text} (2)\n`
    expect(m.summarize(row('1 failed | 1 passed') + row('2 passed')).counts).toEqual({ pass: 3, fail: 1, skip: 0 })
  })
})

describe('DW-5: summarize(text)', () => {
  it('returns { format, counts, failures, lines }', () => {
    const s = m.summarize(text('vitest.log'))
    expect(Object.keys(s).sort()).toEqual(['counts', 'failures', 'format', 'lines'])
    expect(s.failures[0]).toEqual({ file: 'v.test.mjs', line: 4, name: 'suite one > breaks' })
  })
  it('counts is null when not found, with format null', () => {
    const s = m.summarize('nothing here')
    expect(s).toMatchObject({ format: null, counts: null, failures: [] })
  })
  it('the CLI refuses a call with no file or two', () => {
    expect(cli().status).toBe(2)
    expect(cli('a', 'b').status).toBe(2)
  })
})

describe('story 113.2: failuresIn, every failure a log names', () => {
  const vitest = [' FAIL  tests/a.test.mjs > a', ' ❯ tests/a.test.mjs:2:22', '', ' Test Files  1 failed (1)',
    '      Tests  1 failed (1)'].join('\n')
  const tap = ['TAP version 13', '# Subtest: b', 'not ok 1 - b', '  ---', "  location: 'tests/b.test.mjs:7:1'",
    "  failureType: 'testCodeFailure'", '  ...', '1..1', '# tests 1', '# pass 0', '# fail 1'].join('\n')
  it('a log with two formats (Vitest, then node --test): the failures of both', () => {
    expect(m.summarize(`${vitest}\n${tap}\n`).failures).toHaveLength(1) // the summary reads one format
    expect(m.failuresIn(`${vitest}\n${tap}\n`)).toEqual([
      { file: 'tests/a.test.mjs', line: 2, name: 'a' }, { file: 'tests/b.test.mjs', line: 7, name: 'b' }])
  })
  it('a run that stopped before its counts (Bail out!, no count line): its failures still', () => {
    const cut = ['TAP version 13', 'not ok 1 - b', '  ---', "  location: 'tests/b.test.mjs:7:1'", '  ...', 'Bail out!'].join('\n')
    expect(m.summarize(cut).failures).toEqual([])
    expect(m.failuresIn(cut)).toEqual([{ file: 'tests/b.test.mjs', line: 7, name: 'b' }])
  })
  it('a log with no failure, or in no known format: none', () => {
    expect(m.failuresIn('all fine\n')).toEqual([])
    expect(m.failuresIn(' Test Files  2 passed (2)\n      Tests  4 passed (4)\n')).toEqual([])
    expect(m.failuresIn(text('vitest.log')).length).toBe(m.summarize(text('vitest.log')).failures.length)
  })
})
