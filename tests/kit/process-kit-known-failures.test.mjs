/**
 * process-kit-known-failures.test.mjs — story 100.11: the known-failures register, `kit/core/.saen/known-failures.mjs`.
 *
 * Each test makes its own git repo in a temporary folder, with an empty temporary home folder, so no real git config
 * is read. The repo's commands.failureList is a shell text that prints the file `failures.tsv` of the run folder
 * ($SAEN_RUN_DIR) and exits 0, unless a test sets another one. The script runs with node in the repo, as
 * commands.verifyPr runs it.
 *
 * KIT_KNOWN_FAILURES_SCRIPT can name another copy of the script (to show these tests failing on a broken or missing one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_KNOWN_FAILURES_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'known-failures.mjs')

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-known-failures-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-known-failures-home-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C' }
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']

function git(dir, ...args) {
  const r = spawnSync('git', [...IDENTITY, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1' } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/** One entry with every field; `over` replaces or adds fields, and a field set to undefined is left out. */
function entry(id, over = {}) {
  const value = {
    id,
    check: 'unit',
    line: `FAIL ${id}`,
    firstSeen: { date: '2026-12-01', commit: 'abc1234' },
    batch: 2,
    ruling: 'fix',
    by: 'the owner',
    story: `STORY-1.${id.length}`,
    ...over,
  }
  for (const key of Object.keys(value)) if (value[key] === undefined) delete value[key]
  return value
}

/** A repo with its settings committed, and a run folder beside it. */
class Lab {
  constructor({ failureList } = {}) {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    this.runDir = join(this.dir, 'run')
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    mkdirSync(this.runDir)
    git(this.repo, 'init', '-q', '-b', 'main')
    this.writeSettings(failureList ?? `cat "$SAEN_RUN_DIR/failures.tsv"`)
    this.failures([])
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '-m', 'settings')
  }

  writeSettings(failureList) {
    const commands = { verifyPr: 'true' }
    if (failureList !== null) commands.failureList = failureList
    writeFileSync(join(this.repo, '.saen', 'process.json'), `${JSON.stringify({ schemaVersion: 1, commands }, null, 2)}\n`)
  }

  /** The run's failures, as [check, line] pairs, written to failures.tsv. */
  failures(pairs) {
    writeFileSync(join(this.runDir, 'failures.tsv'), pairs.map(([check, line]) => `${check}\t${line}\n`).join(''))
    this.failed = pairs.length > 0
  }

  /** The register at the current batch (2 unless given): a list of entries, or raw text. */
  register(entries, batch = 2) {
    const text = typeof entries === 'string' ? entries : `${JSON.stringify({ batch, entries }, null, 2)}\n`
    writeFileSync(join(this.repo, '.saen', 'known-failures.json'), text)
  }

  run(args, { env = {} } = {}) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: this.repo, encoding: 'utf8', env: { ...ENV, ...env }, timeout: 60_000 })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: |at file:\/\//)
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr }
  }

  /**
   * `check` as commands.verifyPr runs it. The chain's exit code is 1 when the last failures() call wrote any (or the
   * test wrote failures.tsv itself), 0 when it wrote none, unless `exit` says otherwise.
   */
  check({ exit, run = this.runDir } = {}) {
    const code = exit ?? (this.failed === false ? 0 : 1)
    return this.run(['check', '--run', run, '--chain-exit', String(code)])
  }
}

// ── DW-1: check ──────────────────────────────────────────────────────────────

describe('check passes only when every failure matches a live entry (DW-1)', () => {
  it('every failure matched: exit 0 and `passed with K known failures: <ids>`', () => {
    const lab = new Lab()
    lab.register([entry('login-timeout', { check: 'e2e', line: 'FAIL tests/login.spec.ts > signs in' }), entry('flaky.date', { line: 'FAIL src/date.test.ts > rolls over' })])
    lab.failures([['unit', 'FAIL src/date.test.ts > rolls over'], ['e2e', 'FAIL tests/login.spec.ts > signs in']])
    const r = lab.check()
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toBe('passed with 2 known failures: login-timeout, flaky.date\n')
  })

  it('a run with no failures: exit 0 and `passed: no failures`; a live entry it did not see is named, and does not fail it', () => {
    const lab = new Lab()
    expect(lab.check()).toMatchObject({ status: 0, stdout: 'passed: no failures\n' })
    lab.register([entry('fixed-now')])
    const r = lab.check()
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toContain('not in this run: fixed-now')
    expect(r.stdout.endsWith('passed: no failures\n')).toBe(true)
  })

  it('one unmatched failure: exit 1 naming it, even when the others match', () => {
    const lab = new Lab()
    lab.register([entry('known')])
    lab.failures([['unit', 'FAIL known'], ['unit', 'FAIL src/new.test.ts > breaks']])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('unmatched failure: unit: FAIL src/new.test.ts > breaks')
    expect(r.stderr).not.toContain('unmatched failure: unit: FAIL known')
    expect(r.stdout).not.toContain('passed')
  })

  it.each([
    ['the same check with a different line', ['unit', 'FAIL known > another test']],
    ['the same line in another check', ['e2e', 'FAIL known']],
    ['a line the entry is only a part of (break-it: no substring)', ['unit', 'FAIL known and more']],
    ['a line that is only a part of the entry', ['unit', 'FAIL know']],
    ['a line with a space more', ['unit', 'FAIL known ']],
  ])('%s: unmatched, exit 1', (_, failure) => {
    const lab = new Lab()
    lab.register([entry('known')])
    lab.failures([failure])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(`unmatched failure: ${failure[0]}: ${failure[1]}`)
  })

  it('an entry whose line is a common prefix (`FAIL`) matches none of many lines that start with it', () => {
    const lab = new Lab()
    lab.register([entry('too-wide', { line: 'FAIL' })])
    lab.failures([['unit', 'FAIL a'], ['unit', 'FAIL b']])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('unmatched failure: unit: FAIL a')
    expect(r.stderr).toContain('unmatched failure: unit: FAIL b')
  })

  it('a failure line with tabs after the first: the rest is the line, matched whole', () => {
    const lab = new Lab()
    lab.register([entry('tabbed', { line: 'FAIL\tcolumn two' })])
    lab.failures([['unit', 'FAIL\tcolumn two']])
    expect(lab.check()).toMatchObject({ status: 0, stdout: 'passed with 1 known failures: tabbed\n' })
  })
})

// ── DW-2: expiry ─────────────────────────────────────────────────────────────

describe("an entry is live to the end of the batch after its own, at the register's batch, and only with a story (DW-2)", () => {
  it('an entry from batch 2 is live while the register is at batch 2 and 3, and expired at batch 4 (exit 1 naming it)', () => {
    const lab = new Lab()
    lab.failures([['unit', 'FAIL b2']])
    for (const batch of [2, 3]) {
      lab.register([entry('b2', { batch: 2 })], batch)
      expect(lab.check(), `batch ${batch}`).toMatchObject({ status: 0, stdout: 'passed with 1 known failures: b2\n' })
    }
    lab.register([entry('b2', { batch: 2 })], 4)
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('entry b2 expired: recorded in batch 2, live to batch 3, now batch 4')
    expect(r.stderr).toContain('unmatched failure: unit: FAIL b2')
  })

  it('an expired entry fails the check even when this run did not print its line', () => {
    const lab = new Lab()
    lab.register([entry('old', { batch: 1 })], 3)
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('entry old expired')
  })

  it('an accepted entry does not expire: from batch 2 it is still live at batch 9', () => {
    const lab = new Lab()
    lab.register([entry('accepted-b2', { batch: 2, ruling: 'accepted', by: 'the owner' })], 9)
    lab.failures([['unit', 'FAIL accepted-b2']])
    expect(lab.check()).toMatchObject({ status: 0, stdout: 'passed with 1 known failures: accepted-b2\n' })
    lab.failures([])
    expect(lab.check()).toMatchObject({ status: 0 })
  })

  it('a fix entry from batch 2 is expired at batch 4, beside an accepted entry that is not', () => {
    const lab = new Lab()
    lab.register([entry('fix-b2', { batch: 2, ruling: 'fix' }), entry('accepted-b2', { batch: 2, ruling: 'accepted' })], 4)
    lab.failures([['unit', 'FAIL fix-b2'], ['unit', 'FAIL accepted-b2']])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('entry fix-b2 expired')
    expect(r.stderr).toContain('unmatched failure: unit: FAIL fix-b2')
    expect(r.stderr).not.toContain('accepted-b2')
  })

  it.each([
    ['no story field', { story: undefined }],
    ['an empty story', { story: '' }],
    ['a blank story', { story: '   ' }],
    ['an accepted entry with no story', { ruling: 'accepted', story: undefined }],
    ['an accepted entry with a blank story', { ruling: 'accepted', story: ' ' }],
  ])('%s: never live, even in its own batch and when its line is printed', (_, over) => {
    const lab = new Lab()
    lab.register([entry('no-story', over)], 2)
    lab.failures([['unit', 'FAIL no-story']])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('entry no-story has no story')
    expect(r.stderr).toContain('unmatched failure: unit: FAIL no-story')
  })
})

// ── M2: the current batch is the register's ──────────────────────────────────

describe("the current batch is the register's own `batch`, not an argument (M2)", () => {
  it('an entry recorded in a batch later than the register\'s (a typo such as 99): check, release and show exit 1 naming it; failureList is not run', () => {
    const lab = new Lab({ failureList: `touch '${'ran'}'; cat "$SAEN_RUN_DIR/failures.tsv"` })
    lab.register([entry('typo', { batch: 99 })], 2)
    lab.failures([['unit', 'FAIL typo']])
    for (const args of [['check', '--run', lab.runDir, '--chain-exit', '1'], ['release'], ['show']]) {
      const r = lab.run(args)
      expect(r.status, `${args[0]}: ${r.all}`).toBe(1)
      expect(r.stderr, args[0]).toContain("entries[0] (typo): batch 99 is later than the register's batch 2")
    }
    expect(existsSync(join(lab.repo, 'ran'))).toBe(false)
  })

  it('an entry recorded in the current batch is good', () => {
    const lab = new Lab()
    lab.register([entry('now', { batch: 3 })], 3)
    lab.failures([['unit', 'FAIL now']])
    expect(lab.check()).toMatchObject({ status: 0, stdout: 'passed with 1 known failures: now\n' })
  })

  it.each([
    ['missing', '{ "entries": [] }', 'the top-level "batch" is missing'],
    ['0', '{ "batch": 0, "entries": [] }', 'the top-level "batch" must be a whole number from 1'],
    ['1.5', '{ "batch": 1.5, "entries": [] }', 'the top-level "batch" must be a whole number from 1'],
    ['text', '{ "batch": "2", "entries": [] }', 'the top-level "batch" must be a whole number from 1'],
    ['null', '{ "batch": null, "entries": [] }', 'the top-level "batch" must be a whole number from 1'],
  ])('a register whose batch is %s: check, release and show exit 1 naming it', (_, raw, error) => {
    const lab = new Lab()
    lab.register(raw)
    for (const args of [['check', '--run', lab.runDir, '--chain-exit', '0'], ['release'], ['show']]) {
      const r = lab.run(args)
      expect(r.status, `${args[0]}: ${r.all}`).toBe(1)
      expect(r.stderr, args[0]).toContain(error)
    }
  })

  it('a failed check names the batch it read from the register', () => {
    const lab = new Lab()
    lab.register([], 7)
    lab.failures([['unit', 'FAIL new']])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('failed: 1 problem at batch 7')
  })
})

// ── H1: the chain's exit code ────────────────────────────────────────────────

describe("check takes the chain's exit code, and a red chain with no failure named fails (H1)", () => {
  it('the chain failed and commands.failureList prints nothing (a stale "no failures" summary in the run folder): exit 1', () => {
    const lab = new Lab()
    lab.failures([])
    const r = lab.check({ exit: 1 })
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('the chain failed, but commands.failureList names no failure (chain exit 1)')
    expect(r.stdout).not.toContain('passed')
  })

  it.each([2, 127, 137, 255])('chain exit %i with an empty list: exit 1', (code) => {
    const lab = new Lab()
    lab.register([entry('known')])
    const r = lab.check({ exit: code })
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(`names no failure (chain exit ${code})`)
  })

  it('the chain passed and the list is empty: exit 0, `passed: no failures`', () => {
    const lab = new Lab()
    expect(lab.check({ exit: 0 })).toMatchObject({ status: 0, stdout: 'passed: no failures\n' })
  })

  /**
   * The documented pattern, run as commands.verifyPr runs: `chain; code=$?; node known-failures.mjs check --run <dir>
   * --chain-exit "$code"`. The chain empties the run folder, then each step that fails writes its own line; the
   * failure list prints every line of the folder.
   */
  function verifyPr(lab, steps) {
    const chain = join(lab.dir, 'chain.sh')
    const body = steps.map(([name, ok, line]) => (ok ? `echo ${name} ok` : `printf '%s\\t%s\\n' ${name} '${line}' >> "$RUN/${name}.tsv"; status=1`))
    writeFileSync(chain, ['#!/bin/bash', 'RUN="$1"', 'rm -rf "$RUN" && mkdir -p "$RUN" || exit 1', 'status=0', ...body, 'exit $status', ''].join('\n'))
    lab.writeSettings('cat "$SAEN_RUN_DIR"/*.tsv 2>/dev/null; true')
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-q', '-m', 'failure list')
    const command = `bash ${JSON.stringify(chain)} ${JSON.stringify(lab.runDir)}; code=$?; ${JSON.stringify(process.execPath)} ${JSON.stringify(SCRIPT)} check --run ${JSON.stringify(lab.runDir)} --chain-exit "$code"`
    const r = spawnSync('/bin/bash', ['-c', command], { cwd: lab.repo, encoding: 'utf8', env: ENV, timeout: 60_000 })
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr }
  }

  it('the type-check failed and the tests failed only on a registered line: exit 1, naming the type-check line', () => {
    const lab = new Lab()
    lab.register([entry('known-test', { check: 'test', line: 'FAIL tests/date.test.ts > rolls over' })])
    const r = verifyPr(lab, [['lint', true], ['typecheck', false, 'src/cart.ts(3,7): error TS2322'], ['test', false, 'FAIL tests/date.test.ts > rolls over']])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('unmatched failure: typecheck: src/cart.ts(3,7): error TS2322')
    expect(r.stdout).not.toContain('passed')
  })

  it('only the registered test failed: exit 0, passed with that known failure', () => {
    const lab = new Lab()
    lab.register([entry('known-test', { check: 'test', line: 'FAIL tests/date.test.ts > rolls over' })])
    const r = verifyPr(lab, [['lint', true], ['typecheck', true], ['test', false, 'FAIL tests/date.test.ts > rolls over']])
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toContain('passed with 1 known failures: known-test\n')
  })
})

// ── DW-3: release ────────────────────────────────────────────────────────────

describe('release waits until every entry is accepted, with its story and who ruled it (DW-3)', () => {
  it('no register, and an empty one: exit 0', () => {
    const lab = new Lab()
    expect(lab.run(['release'])).toMatchObject({ status: 0, stdout: 'release: no known failures\n' })
    lab.register([])
    expect(lab.run(['release'])).toMatchObject({ status: 0, stdout: 'release: no known failures\n' })
  })

  it('every entry accepted, with `by` and a story: exit 0', () => {
    const lab = new Lab()
    lab.register([entry('a', { ruling: 'accepted' }), entry('b', { ruling: 'accepted' })])
    expect(lab.run(['release'])).toMatchObject({ status: 0, stdout: 'release: every entry is accepted (2)\n' })
  })

  it('an entry with the ruling fix: exit 1 naming it, and not the accepted one', () => {
    const lab = new Lab()
    lab.register([entry('accepted-one', { ruling: 'accepted' }), entry('still-to-fix', { ruling: 'fix' })])
    const r = lab.run(['release'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('not accepted: still-to-fix (ruling fix')
    expect(r.stderr).not.toContain('accepted-one')
  })

  it.each([
    ['no story field', { story: undefined }],
    ['a blank story', { story: ' ' }],
  ])('an accepted entry with %s (which check never counts as live): exit 1 naming it (L8)', (_, over) => {
    const lab = new Lab()
    lab.register([entry('a', { ruling: 'accepted' }), entry('no-story', { ruling: 'accepted', ...over })])
    const r = lab.run(['release'])
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('no story: no-story (ruling accepted)')
    expect(r.stderr).not.toMatch(/: a \(/)
  })
})

// ── DW-4: the register's errors ──────────────────────────────────────────────

describe('the register is checked strictly (DW-4)', () => {
  it.each([
    ['an unknown key', [entry('x', { owner: 'someone' })], 'entries[0] (x): unknown key "owner"'],
    ['a missing check', [entry('x', { check: undefined })], 'entries[0] (x): the field "check" is missing'],
    ['a missing line', [entry('x', { line: undefined })], 'entries[0] (x): the field "line" is missing'],
    ['a missing firstSeen', [entry('x', { firstSeen: undefined })], 'entries[0] (x): the field "firstSeen" is missing'],
    ['a missing batch', [entry('x', { batch: undefined })], 'entries[0] (x): the field "batch" is missing'],
    ['a missing ruling', [entry('x', { ruling: undefined })], 'entries[0] (x): the field "ruling" is missing'],
    ['a fix entry with no by (M3)', [entry('x', { ruling: 'fix', by: undefined })], 'entries[0] (x): the field "by" is missing'],
    ['an accepted entry with no by', [entry('x', { ruling: 'accepted', by: undefined })], 'entries[0] (x): the field "by" is missing'],
    ['a fix entry with a blank by (M3)', [entry('x', { ruling: 'fix', by: ' ' })], 'entries[0] (x): by must be who ruled, as text that is not blank'],
    ['an accepted entry with a blank by', [entry('x', { ruling: 'accepted', by: '' })], 'entries[0] (x): by must be who ruled, as text that is not blank'],
    ['a by that is not text', [entry('x', { by: 1 })], 'entries[0] (x): by must be who ruled, as text that is not blank'],
    ['a missing id', [entry('x', { id: undefined })], 'entries[0]: the field "id" is missing'],
    ['a missing firstSeen.commit', [entry('x', { firstSeen: { date: '2026-12-01' } })], 'firstSeen: the field "commit" is missing'],
    ['an unknown key in firstSeen', [entry('x', { firstSeen: { date: '2026-12-01', commit: 'abc1234', time: '10:00' } })], 'firstSeen: unknown key "time"'],
    ['a duplicate id', [entry('x'), entry('x', { line: 'FAIL other' })], "entries[1] (x): the id is also entries[0]'s"],
    ['a blank line', [entry('x', { line: '  ' })], 'entries[0] (x): line must be text that is not blank'],
    ['an empty line', [entry('x', { line: '' })], 'entries[0] (x): line must be text that is not blank'],
    ['a `*`-only line', [entry('x', { line: '*' })], 'entries[0] (x): line holds only `*`'],
    ['a `* *`-only line', [entry('x', { line: '* **' })], 'entries[0] (x): line holds only `*`'],
    ['a line with a line break', [entry('x', { line: 'FAIL a\nFAIL b' })], 'entries[0] (x): line holds a control character'],
    ['a check with a tab', [entry('x', { check: 'unit\tx' })], 'entries[0] (x): check must be text'],
    ['an id with shell text', [entry('$(touch x)')], 'entries[0]: id must be 1 to 64'],
    ['an id of 65 characters', [entry('a'.repeat(65))], 'entries[0]: id must be 1 to 64'],
    ['a date that is not real', [entry('x', { firstSeen: { date: '2026-02-30', commit: 'abc1234' } })], 'firstSeen.date must be a real date'],
    ['a commit that is not a commit name', [entry('x', { firstSeen: { date: '2026-12-01', commit: '--all' } })], 'firstSeen.commit must be a commit name'],
    ['a batch of 0', [entry('x', { batch: 0 })], 'batch must be a whole number from 1'],
    ['a batch of 1.5', [entry('x', { batch: 1.5 })], 'batch must be a whole number from 1'],
    ['a batch as text', [entry('x', { batch: '2' })], 'batch must be a whole number from 1'],
    ['another ruling', [entry('x', { ruling: 'later' })], 'ruling must be "fix" or "accepted"'],
    ['a story that is not text', [entry('x', { story: 12 })], 'story must be text'],
    ['two entries with the same check and line', [entry('x'), entry('y', { line: 'FAIL x' })], 'entries[1] (y): the same check and line as entries[0] (x)'],
    ['an entry that is not an object', ['x'], 'entries[0]: is not an object'],
    ['a key twice in one entry', '{ "batch": 2, "entries": [ { "id": "x", "id": "y" } ] }', 'the key "id" is in one object twice'],
    ['an unknown top-level key', '{ "batch": 2, "entries": [], "notes": "" }', 'unknown top-level key "notes"'],
    ['a list at the top', '[]', 'must be an object'],
    ['entries that are not a list', '{ "batch": 2, "entries": {} }', '"entries" must be a list'],
    ['text that is not JSON', '{ "entries": [ ', 'is not valid JSON'],
  ])('%s: check, release and show exit 1 naming it; failureList is not run', (_, register, error) => {
    const lab = new Lab({ failureList: `touch '${'ran'}'; cat "$SAEN_RUN_DIR/failures.tsv"` })
    lab.register(register)
    for (const args of [['check', '--run', lab.runDir, '--chain-exit', '1'], ['release'], ['show']]) {
      const r = lab.run(args)
      expect(r.status, `${args[0]}: ${r.all}`).toBe(1)
      expect(r.stderr, args[0]).toContain(error)
      expect(r.stderr).toContain('is in error')
    }
    expect(existsSync(join(lab.repo, 'ran'))).toBe(false)
  })

  it('every error is named, not only the first', () => {
    const lab = new Lab()
    lab.register([entry('a', { line: '*' }), entry('b', { batch: 0 }), entry('a', { line: 'FAIL other', ruling: 'maybe' })])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    for (const error of ['entries[0] (a): line holds only `*`', 'entries[1] (b): batch must be', 'entries[2] (a): ruling must be', "entries[2] (a): the id is also entries[0]'s"]) {
      expect(r.stderr).toContain(error)
    }
    expect(r.stderr).toContain('(4 problems)')
  })

  it('an entry that matches two lines of one check (the same line printed twice): exit 1 naming it', () => {
    const lab = new Lab()
    lab.register([entry('twice')])
    lab.failures([['unit', 'FAIL twice'], ['unit', 'FAIL twice']])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('entry twice matches 2 failure lines of one check')
  })

  it('a register that is a symbolic link, even to a good file: exit 1', () => {
    const lab = new Lab()
    const good = join(lab.dir, 'good.json')
    writeFileSync(good, `${JSON.stringify({ batch: 1, entries: [] })}\n`)
    symlinkSync(good, join(lab.repo, '.saen', 'known-failures.json'))
    for (const args of [['check', '--run', lab.runDir, '--chain-exit', '0'], ['release'], ['show']]) {
      const r = lab.run(args)
      expect(r.status, r.all).toBe(1)
      expect(r.stderr).toContain('known-failures.json is a symbolic link')
    }
  })

  it('a register larger than 1 MiB: exit 1; a folder in its place: exit 1', () => {
    const lab = new Lab()
    lab.register(`{ "batch": 1, "entries": [] }${' '.repeat(1024 * 1024)}\n`)
    const big = lab.check()
    expect(big.status, big.all).toBe(1)
    expect(big.stderr).toContain('is larger than 1048576 bytes')

    rmSync(join(lab.repo, '.saen', 'known-failures.json'))
    mkdirSync(join(lab.repo, '.saen', 'known-failures.json'))
    const folder = lab.check()
    expect(folder.status, folder.all).toBe(1)
    expect(folder.stderr).toContain('is not a regular file')
  })

  it('a register that is not UTF-8: exit 1', () => {
    const lab = new Lab()
    writeFileSync(join(lab.repo, '.saen', 'known-failures.json'), Buffer.from([0x7b, 0xff, 0x7d]))
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('is not valid UTF-8')
  })
})

// ── DW-5: commands.failureList ───────────────────────────────────────────────

describe('commands.failureList decides what failed, and anything wrong with it fails the check (DW-5)', () => {
  it.each([1, 2, 127])('it exits %i: the check fails, even with no lines printed', (code) => {
    const lab = new Lab({ failureList: `exit ${code}` })
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(`commands.failureList failed (exit ${code})`)
    expect(r.stdout).not.toContain('passed')
  })

  it('it is stopped by a signal: the check fails', () => {
    const lab = new Lab({ failureList: 'kill -TERM $$' })
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('commands.failureList failed (stopped by SIGTERM)')
  })

  it.each([
    ['no tab', 'unit FAIL a\n', 'line 1 has no tab'],
    ['an empty check', '\tFAIL a\n', 'line 1: the check is blank'],
    ['a blank check', '  \tFAIL a\n', 'line 1: the check is blank'],
    ['an empty failure line', 'unit\t\n', 'line 1: the failure line is blank'],
    ['a blank line between two', 'unit\tFAIL a\n\nunit\tFAIL b\n', 'line 2 has no tab'],
    ['a carriage return', 'unit\tFAIL a\r\n', 'line 1: the failure line is blank or holds a control character'],
    ['a colour code', 'unit\t\u001b[31mFAIL a\u001b[0m\n', 'line 1: the failure line is blank or holds a control character'],
  ])('a malformed line (%s): the check fails, naming the line', (_, output, error) => {
    const lab = new Lab()
    writeFileSync(join(lab.runDir, 'failures.tsv'), output)
    lab.register([entry('a', { line: 'FAIL a' })])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(error)
    expect(r.stderr).toContain('printed a malformed line')
  })

  it('output that is not UTF-8: the check fails', () => {
    const lab = new Lab()
    writeFileSync(join(lab.runDir, 'failures.tsv'), Buffer.from([0x75, 0x09, 0xff, 0x0a]))
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('not valid UTF-8')
  })

  it('a last line without a line break is read', () => {
    const lab = new Lab()
    writeFileSync(join(lab.runDir, 'failures.tsv'), 'unit\tFAIL a')
    lab.register([entry('a', { line: 'FAIL a' })])
    expect(lab.check()).toMatchObject({ status: 0, stdout: 'passed with 1 known failures: a\n' })
  })

  it('commands.failureList missing or blank: exit 1 naming the key', () => {
    for (const failureList of [null, '', '   ']) {
      const lab = new Lab()
      lab.writeSettings(failureList)
      const r = lab.check()
      expect(r.status, r.all).toBe(1)
      expect(r.stderr).toContain('commands.failureList is missing in .saen/process.json')
    }
  })

  it('it gets the run folder as SAEN_RUN_DIR, a full path, runs in the top folder, and without GIT_* variables', () => {
    const lab = new Lab({ failureList: `printf 'env\\t%s|%s|%s\\n' "$SAEN_RUN_DIR" "$PWD" "\${GIT_DIR:-none}"` })
    mkdirSync(join(lab.repo, 'sub'))
    const line = `${lab.runDir}|${lab.repo}|none`
    lab.register([entry('env', { check: 'env', line })])
    const r = spawnSync(process.execPath, [SCRIPT, 'check', '--run', '../../run', '--chain-exit', '1'], {
      cwd: join(lab.repo, 'sub'),
      encoding: 'utf8',
      env: { ...ENV, GIT_DIR: join(lab.dir, 'elsewhere') },
    })
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toBe('passed with 1 known failures: env\n')
  })

  it.each([
    ['missing', (lab) => join(lab.dir, 'no-such-run'), 'does not exist'],
    ['a file', (lab) => join(lab.runDir, 'failures.tsv'), 'is not a folder'],
    ['a symbolic link to a folder', (lab) => {
      symlinkSync(lab.runDir, join(lab.dir, 'run-link'))
      return join(lab.dir, 'run-link')
    }, 'is a symbolic link'],
  ])('a run folder that is %s: exit 1, failureList is not run', (_, make, error) => {
    const lab = new Lab({ failureList: `touch '${'ran'}'` })
    const r = lab.check({ run: make(lab) })
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain(error)
    expect(existsSync(join(lab.repo, 'ran'))).toBe(false)
  })
})

// ── break-it: shell text ─────────────────────────────────────────────────────

describe('values from the register and the run never reach a shell (break-it)', () => {
  it('a check and a line with $(...), backticks, quotes and ; are matched as text; nothing runs; the output is escaped', () => {
    const lab = new Lab()
    const check = '`touch pwned-check`'
    const line = `FAIL $(touch pwned-line); '"; rm -rf x ‮`
    lab.register([entry('shell', { check, line, story: '$(touch pwned-story)' })])
    lab.failures([[check, line], ['unit', '$(touch pwned-unmatched)']])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('unmatched failure: unit: $(touch pwned-unmatched)')
    expect(r.all).not.toContain('‮')
    expect(lab.run(['show']).stdout).toContain('\\u202e')
    for (const dir of [lab.repo, lab.runDir, lab.dir]) expect(readdirSync(dir).filter((name) => name.startsWith('pwned'))).toEqual([])
  })
})

// ── show and the command line ────────────────────────────────────────────────

describe('show, and the arguments', () => {
  it('show prints the entries oldest first: by date, then batch, then the order of the file', () => {
    const lab = new Lab()
    lab.register([
      entry('newest', { firstSeen: { date: '2026-12-03', commit: 'abc1234' } }),
      entry('old-b3', { batch: 3, firstSeen: { date: '2026-11-01', commit: 'abc1234' } }),
      entry('old-b1', { batch: 1, firstSeen: { date: '2026-11-01', commit: 'abc1234' } }),
      entry('old-b1-second', { batch: 1, story: undefined, by: 'the coordinator', firstSeen: { date: '2026-11-01', commit: 'def5678' } }),
    ], 3)
    const r = lab.run(['show'])
    expect(r.status, r.all).toBe(0)
    const lines = r.stdout.trim().split('\n')
    expect(lines.map((line) => line.split(' ')[1])).toEqual(['old-b1', 'old-b1-second', 'old-b3', 'newest'])
    expect(lines[1]).toBe('2026-11-01 old-b1-second batch 1 fix by the coordinator, no story, first seen at def5678: unit: FAIL old-b1-second')
    expect(lines[0]).toContain('fix by the owner, STORY-1.6,')
  })

  it('show with no register: exit 0', () => {
    expect(new Lab().run(['show'])).toMatchObject({ status: 0, stdout: 'no known failures\n' })
  })

  it.each([
    [[]],
    [['check']],
    [['check', '--run', 'run']],
    [['check', '--chain-exit', '1']],
    [['check', '--run', 'run', '--batch', '2']],
    [['check', '--run', 'run', '--chain-exit', '1', '--batch', '2']],
    [['check', '--run', 'run', '--chain-exit', '256']],
    [['check', '--run', 'run', '--chain-exit', '-1']],
    [['check', '--run', 'run', '--chain-exit', '01']],
    [['check', '--run', 'run', '--chain-exit', '1.5']],
    [['check', '--run', 'run', '--chain-exit', 'one']],
    [['check', '--run', 'run', '--chain-exit', '']],
    [['check', '--run', '--chain-exit', '1']],
    [['check', '--run', 'a', '--run', 'b']],
    [['check', '--run', 'run', '--chain-exit', '1', 'more']],
    [['release', 'now']],
    [['show', '--all']],
    [['list']],
  ])('bad arguments %j: exit 2 with the usage', (args) => {
    const lab = new Lab()
    const r = lab.run(args)
    expect(r.status, r.all).toBe(2)
    expect(r.stderr).toContain('usage: node .saen/known-failures.mjs check --run <dir> --chain-exit <code>')
  })

  it('importing the script runs nothing', () => {
    const lab = new Lab({ failureList: `touch '${'ran'}'` })
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import(${JSON.stringify(pathToFileURL(SCRIPT).href)}).then((m) => console.log(Object.keys(m).sort().join(',')))`], {
      cwd: lab.repo,
      encoding: 'utf8',
      env: ENV,
    })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout.trim()).toBe('checkRegister,isLive,main,parseFailureList')
    expect(existsSync(join(lab.repo, 'ran'))).toBe(false)
  })
})

// ── 119.16 DW-3: known failures per platform ─────────────────────────────────

describe('119.16 DW-3: a failure the default refs know on this platform passes, and is never written to the register', () => {
  const HERE = process.platform
  const OTHER = HERE === 'darwin' ? 'linux' : 'darwin'
  const WHY = 'the clock of this platform rounds'
  /** Commits .saen/skips-by-platform.json (a text or a value) on main, or on the branch given. */
  const platform = (lab, value, branch = 'main') => {
    const back = git(lab.repo, 'rev-parse', '--abbrev-ref', 'HEAD')
    if (back !== branch) git(lab.repo, 'checkout', '-q', branch)
    writeFileSync(join(lab.repo, '.saen', 'skips-by-platform.json'), typeof value === 'string' ? value : JSON.stringify(value))
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-q', '-m', 'platform skips')
    if (back !== branch) git(lab.repo, 'checkout', '-q', back)
  }
  const known = (name, ...items) => ({ v: 1, known: { [name]: items.map(([check, line]) => ({ check, line, reason: WHY })) } })
  const adopt = (lab) => {
    writeFileSync(join(lab.repo, '.saen', 'process-kit.lock.json'), JSON.stringify({ schemaVersion: 1, kitVersion: '1.9.8', layers: ['core'], files: {} }))
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-q', '-m', 'kit 1.9.8')
  }

  it('passes as known (platform <name>: <reason>), beside a register entry; the register is not changed', () => {
    const lab = new Lab()
    lab.register([entry('date', { line: 'FAIL src/date.test.ts > rolls over' })])
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-q', '-m', 'register')
    platform(lab, known(HERE, ['e2e', 'FAIL tests/clock.spec.ts > ticks']))
    const before = readFileSync(join(lab.repo, '.saen', 'known-failures.json'), 'utf8')
    lab.failures([['unit', 'FAIL src/date.test.ts > rolls over'], ['e2e', 'FAIL tests/clock.spec.ts > ticks']])
    const r = lab.check()
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toContain(`known-failures: e2e: FAIL tests/clock.spec.ts > ticks: known (platform ${HERE}: ${WHY})\n`)
    expect(r.stdout).toContain('passed with 2 known failures: date, 1 on this platform\n')
    expect(readFileSync(join(lab.repo, '.saen', 'known-failures.json'), 'utf8')).toBe(before)
  })

  it('with no register at all, and a known item listed for another check or platform: those fail', () => {
    const lab = new Lab()
    platform(lab, { v: 1, known: { [HERE]: [{ check: 'unit', line: 'FAIL a', reason: WHY }], [OTHER]: [{ check: 'e2e', line: 'FAIL b', reason: WHY }] } })
    lab.failures([['unit', 'FAIL a']])
    expect(lab.check().stdout).toContain('passed with 1 known failures: 1 on this platform\n')
    lab.failures([['e2e', 'FAIL a'], ['e2e', 'FAIL b']])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('unmatched failure: e2e: FAIL a')
    expect(r.stderr).toContain('unmatched failure: e2e: FAIL b')
  })

  it('B-8: a known line that differs by one character from the failure: not known, the run fails', () => {
    const lab = new Lab()
    platform(lab, known(HERE, ['e2e', 'FAIL tests/clock.spec.ts > tick']))
    lab.failures([['e2e', 'FAIL tests/clock.spec.ts > ticks']])
    const r = lab.check()
    expect(r.status, r.all).toBe(1)
    expect(r.stderr).toContain('unmatched failure: e2e: FAIL tests/clock.spec.ts > ticks')
    expect(r.stdout).not.toContain('known (platform')
  })

  it('the file on another branch only, or in the work tree only: not read', () => {
    const lab = new Lab()
    git(lab.repo, 'checkout', '-q', '-b', 'story/1.1-a')
    platform(lab, known(HERE, ['e2e', 'FAIL x']), 'story/1.1-a')
    lab.failures([['e2e', 'FAIL x']])
    expect(lab.check().status).toBe(1)
  })

  it('release lists every platform\'s known items under `platform known:` with their count, and its exit stays', () => {
    const lab = new Lab()
    platform(lab, { v: 1, known: { darwin: [{ check: 'e2e', line: 'FAIL x', reason: WHY }], linux: [{ check: 'unit', line: 'FAIL y', reason: WHY }] } })
    const r = lab.run(['release'])
    expect(r.status, r.all).toBe(0)
    expect(r.stdout).toBe(`known-failures: platform known: 2\nknown-failures: platform known: darwin: e2e: FAIL x (${WHY})\n` +
      `known-failures: platform known: linux: unit: FAIL y (${WHY})\nrelease: no known failures\n`)
  })

  it('a file in error: a note under the 1.9.7 rules (the failure stays unmatched); refused under rules198', () => {
    const lab = new Lab()
    platform(lab, '{ "v": 1, "known": ')
    lab.failures([['e2e', 'FAIL x']])
    const old = lab.check()
    expect(old.status, old.all).toBe(1)
    expect(old.stdout).toMatch(/known-failures: platform skips not read: \.saen\/skips-by-platform\.json: not strict JSON at [0-9a-f]{12}\n/)
    expect(old.stderr).toContain('unmatched failure: e2e: FAIL x')
    expect(lab.run(['release']).stdout).toContain('known-failures: platform skips not read: ')
    adopt(lab)
    const strict = lab.check()
    expect(strict.status, strict.all).toBe(1)
    expect(strict.stderr).toMatch(/known-failures: refused: \.saen\/skips-by-platform\.json: not strict JSON at [0-9a-f]{12}\n/)
    expect(lab.run(['release']).stderr).toContain('known-failures: refused: .saen/skips-by-platform.json: not strict JSON')
  })
})
