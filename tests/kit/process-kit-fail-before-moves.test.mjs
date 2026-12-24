/**
 * process-kit-fail-before-moves.test.mjs: story 118.4, an honest fail-before both ways (`fail-before.mjs` with
 * `fail-before-moves.mjs`, and what `check-chain.mjs`, `check-records.mjs` and `stricter-tests.mjs` take from it).
 *
 * The end-to-end tests run the real script in a lab repo, as process-kit-fail-before.test.mjs does: `main` holds
 * `src/a.mjs` and an old test, the epic branch moves, splits, adds or backfills tests. SAEN_BROKER=off, so the broker
 * still writes each record and still refuses a base worktree that is not clean (check-records.mjs recorded). The units
 * import fail-before-moves.mjs inside each test, so that on a kit without it (1.9.6) each test fails on its own.
 *
 * KIT_FAIL_BEFORE_SCRIPT can name another copy of fail-before.mjs (to show these tests failing on an old one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const CORE = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_FAIL_BEFORE_SCRIPT ?? join(CORE, 'fail-before.mjs')
const moves = () => import(pathToFileURL(join(CORE, 'fail-before-moves.mjs')).href)
const EPIC = '12-demo'
const PATCH = `docs/epics/${EPIC}/mutations/a.patch`
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const sha = (text) => createHash('sha256').update(text).digest('hex')

function git(dir, ...args) {
  const set = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
  const r = spawnSync('git', [...set.flatMap((one) => ['-c', one]), ...args], {
    cwd: dir, encoding: 'utf8', env: { ...env, GIT_CONFIG_NOSYSTEM: '1' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}
function put(root, files) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

// a node:test file of two tests in a describe; its parts after a split; a plain script that names itself on failure
const OLD = "import { describe, it } from 'node:test'\nimport assert from 'node:assert'\n" +
  "import { a } from '../src/a.mjs'\n\ndescribe('math', () => {\n  it('one', () => {\n    assert.equal(a, 1)\n  })\n" +
  "  it('two', () => {\n    assert.equal(a + 1, 2)\n  })\n})\n"
const part = (name, body, extra = '') => "import { it } from 'node:test'\nimport assert from 'node:assert'\n" +
  `import { a } from '../../src/a.mjs'\n\n// the ${name} case, split out\nit('${name}', () => {\n  ${body}\n})\n${extra}`
const ONE = part('one', 'assert.equal(a, 1)')
const TWO = part('two', 'assert.equal(a + 1, 2)')
const checks = (path) => `import { a } from '../src/a.mjs'\nif (a !== 1) {\n  console.log('${path}: a is not 1')\n` +
  '  process.exit(1)\n}\n'
const diff = (file, removed, added) => `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n` +
  `@@ -1,${removed.length} +1,${added.length} @@\n${removed.map((x) => `-${x}\n`).join('')}` +
  `${added.map((x) => `+${x}\n`).join('')}`

/** A repo with `main` (src/a.mjs, tests/math.test.mjs, the epic folder) and the epic branch: `added` written,
 * `gone` deleted. */
function lab({ added = {}, gone = [] } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-fail-before-moves-')))
  scratch.push(dir)
  const repo = join(dir, 'repo')
  for (const one of ['home', 'tmp']) mkdirSync(join(dir, one))
  mkdirSync(join(dir, 'state'), { mode: 0o700 })
  mkdirSync(repo)
  git(repo, 'init', '-q', '-b', 'main')
  put(repo, { 'src/a.mjs': 'export const a = 1\n', 'tests/math.test.mjs': OLD, [`docs/epics/${EPIC}/README.md`]: '# 12\n' })
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  const base = git(repo, 'rev-parse', 'HEAD')
  git(repo, 'switch', '-q', '-c', `feature/epic-${EPIC}`)
  put(repo, { 'src/feature.mjs': 'export const f = 1\n', ...added })
  for (const path of gone) git(repo, 'rm', '-q', path)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'epic')
  writeFileSync(join(dir, 'rec.mjs'), "import { appendFileSync } from 'node:fs'\n" +
    'appendFileSync(process.argv[2], process.argv[3] + "\\n")\nprocess.exit(1)\n')
  return { dir, repo, base, state: join(dir, 'state'), tmp: join(dir, 'tmp'), got: join(dir, 'got.txt') }
}
function run(l, args) {
  const env = { PATH: process.env.PATH, HOME: join(l.dir, 'home'), SAEN_STATE_DIR: l.state, TMPDIR: l.tmp, LC_ALL: 'C',
    SAEN_BROKER: 'off' }
  const r = spawnSync(process.execPath, [SCRIPT, 'run', '--epic', EPIC, ...args], { cwd: l.repo, encoding: 'utf8', env,
    timeout: 90_000 })
  return { status: r.status, out: r.stdout, err: r.stderr }
}
const nodeRun = ['--', 'node', '{file}']
function records(l) {
  const folder = join(l.state, 'check-records')
  if (!existsSync(folder)) return []
  return readdirSync(folder).filter((n) => /\.jsonl$/.test(n)).flatMap((n) =>
    readFileSync(join(folder, n), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)))
    .filter((r) => r.kind === 'fail-before')
}
const exits = (l) => records(l).map((r) => [r.files.find((f) => f.path.startsWith('tests/'))?.path, r.exit])

describe('DW-1: a missing import on the base is judged by what is missing', () => {
  it('a helper under a test folder that HEAD adds is brought in and the real result counts: here a pass', () => {
    const l = lab({ added: { 'tests/h.test.mjs': "import { value } from './helpers/value.mjs'\n" +
      "if (value !== 1) process.exit(1)\n", 'tests/helpers/value.mjs': 'export const value = 1\n' } })
    const r = run(l, nodeRun)
    expect(r.err).toContain('fail-before: probe: tests/h.test.mjs: missing helpers the epic adds ' +
      '(tests/helpers/value.mjs): run again with them\n')
    expect(r.out).toContain('fail-before: tests/h.test.mjs: passed on the base\n')
    expect(r.status).toBe(1) // 1.9.6 took the missing helper for a failing test: exit 0
    expect(exits(l)).toEqual([['tests/h.test.mjs', 7], ['tests/h.test.mjs', 0]])
  }, 90_000)
  it('with the helper in, a test that needs code HEAD adds still fails on the base (as before)', () => {
    const l = lab({ added: { 'tests/h.test.mjs': "import { value } from './helpers/value.mjs'\n" +
      "import { f } from '../src/feature.mjs'\nconsole.log(value, f)\n", 'tests/helpers/value.mjs': 'export const value = 1\n' } })
    const r = run(l, nodeRun)
    expect(r.out).toContain('fail-before: tests/h.test.mjs: failed on the base (exit 1)\n')
    expect(r.status).toBe(0)
    expect(exits(l)).toEqual([['tests/h.test.mjs', 7], ['tests/h.test.mjs', 1]])
  }, 90_000)
  it('a package, or a module at neither commit: no proof', () => {
    const l = lab({ added: { 'tests/p.test.mjs': "import 'no-such-package-118'\n",
      'tests/n.test.mjs': "import './nowhere.mjs'\n" } })
    const r = run(l, nodeRun)
    expect(r.status).toBe(1)
    expect(r.err).toContain('fail-before: probe: tests/p.test.mjs: not proven: a missing module: ' +
      'no-such-package-118 is a package or a name the kit cannot place\n')
    expect(r.err).toContain('fail-before: probe: tests/n.test.mjs: not proven: a missing module: tests/nowhere.mjs is ' +
      'at neither commit\n')
    expect(exits(l)).toEqual([['tests/n.test.mjs', 3], ['tests/p.test.mjs', 3]])
  }, 90_000)
  it('the missing-module lines are named per runner: node, jest, vitest, pytest', async () => {
    const { missingIn, MISSING } = await moves()
    expect([...new Set(MISSING.map(([runner]) => runner))].sort()).toEqual(['jest', 'node', 'pytest', 'vitest'])
    const one = (line) => missingIn(line).map(({ runner, spec, from }) => [runner, spec, from])
    expect(one("Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/r/src/x.mjs' imported from /r/tests/a.test.mjs"))
      .toEqual([['node', '/r/src/x.mjs', '/r/tests/a.test.mjs']])
    expect(one("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'left-pad' imported from /r/tests/a.test.mjs"))
      .toEqual([['node', 'package:left-pad', '/r/tests/a.test.mjs']])
    expect(one("Error: Cannot find module './y'")).toEqual([['node', './y', null]])
    expect(one("Cannot find module './h' from 'tests/a.test.js'")).toEqual([['jest', './h', 'tests/a.test.js']])
    expect(one('Error: Failed to load url ./h.mjs (resolved id: ./h.mjs) in /r/tests/a.test.ts. Does the file exist?'))
      .toEqual([['vitest', './h.mjs', '/r/tests/a.test.ts']])
    expect(one('Failed to resolve import "./h" from "tests/a.test.ts". Does the file exist?'))
      .toEqual([['vitest', './h', 'tests/a.test.ts']])
    expect(one("E   ModuleNotFoundError: No module named 'tests.helpers'")).toEqual([['pytest', 'tests.helpers', null]])
    expect(one('AssertionError: expected 1 to be 2')).toEqual([])
  })
  it('without --head a missing module, or a mutation, cannot be judged: not proven (exit 3)', async () => {
    const { probe } = await import(pathToFileURL(SCRIPT).href)
    const said = []
    const system = { cwd: () => REPO, err: (text) => said.push(text), kill: () => {}, git: () => ({ status: 1 }),
      pipe: async (_, __, look) => (look("Cannot find package 'x' imported from /r/tests/a.test.mjs\n", 'out'),
      { code: 1, signal: null, error: null }) }
    expect(await probe(['probe', 'tests/a.test.mjs', '--', 'node', 'tests/a.test.mjs'], system)).toBe(3)
    expect(await probe(['probe', 'tests/a.test.mjs', '--mutation', PATCH, '--', 'node', 'x'], system)).toBe(3)
    expect(said).toEqual(['fail-before: probe: tests/a.test.mjs: not proven: a missing module cannot be judged ' +
      'without --head\n', 'fail-before: probe: tests/a.test.mjs: not proven: --mutation needs --head\n'])
  })
  it('a Python module: a helper under a test folder, code HEAD adds, or one at neither commit', async () => {
    const { judgeMissing, missingIn } = await moves()
    const l = lab({ added: { 'tests/helpers.py': 'X = 1\n', 'app/new.py': 'Y = 1\n' } })
    const ctx = { git: (...args) => { const r = spawnSync('git', args, { cwd: l.repo, encoding: 'utf8' })
      return { status: r.status, stdout: r.stdout } }, top: l.repo, base: l.base, head: git(l.repo, 'rev-parse', 'HEAD'),
    isTest: (path) => /test_[^/]*\.py$/.test(path) }
    const judged = (name) => judgeMissing(missingIn(`ModuleNotFoundError: No module named '${name}'`), ctx,
      'tests/test_x.py')
    expect(judged('tests.helpers')).toEqual({ helpers: ['tests/helpers.py'], why: [] })
    expect(judged('helpers')).toEqual({ helpers: ['tests/helpers.py'], why: [] }) // from the test's own folder
    expect(judged('app.new')).toEqual({ helpers: [], why: [] }) // code HEAD adds: as before
    expect(judged('requests')).toEqual({ helpers: [], why: ['requests is at neither commit'] })
  }, 30_000)
})

describe('DW-2: a moved test needs no proof', () => {
  it('the same blob, or only the import specifiers changed: not run, said in the record (exit 4)', () => {
    const moved = OLD.replace("'../src/a.mjs'", "'../../src/a.mjs'")
    const l = lab({ added: { 'tests/unit/math.test.mjs': moved }, gone: ['tests/math.test.mjs'] })
    const r = run(l, ['--', 'node', join(l.dir, 'rec.mjs'), join(l.dir, 'got.txt'), '{file}'])
    expect(r.status).toBe(0)
    expect(r.out).toContain('fail-before: tests/unit/math.test.mjs: moved: no proof needed\n')
    expect(r.err).toContain('fail-before: probe: tests/unit/math.test.mjs: moved from tests/math.test.mjs: no proof ' +
      'needed\n')
    expect(r.out).toMatch(/: 0 failed on the base, 0 passed on the base, .*, 1 moved, split or backfilled\n$/)
    expect(existsSync(l.got)).toBe(false) // the command never ran
    expect(records(l).map((x) => [x.files, x.exit, x.what])).toEqual([
      [[{ path: 'tests/unit/math.test.mjs', sha256: sha(moved) }], 4, 'fail-before probed']])
    const same = lab({ added: { 'tests/renamed.test.mjs': OLD }, gone: ['tests/math.test.mjs'] })
    expect([run(same, nodeRun).status, exits(same)]).toEqual([0, [['tests/renamed.test.mjs', 4]]])
  }, 90_000)
  it('refused: a 50%-similar "rename" is a new file under the normal rule, and it passes on the base', async () => {
    const half = OLD.replace("it('two', () => {\n    assert.equal(a + 1, 2)", "it('three', () => {\n    assert.ok(a)")
    const l = lab({ added: { 'tests/calc.test.mjs': half }, gone: ['tests/math.test.mjs'] })
    const { bodyOf, covers, importOnly } = await moves() // why: no move, and the old 'two' lines are not found
    expect([importOnly(OLD, half), covers(bodyOf(OLD).lines, [bodyOf(half).lines])]).toEqual([false, false])
    const r = run(l, nodeRun)
    expect(r.status).toBe(1)
    expect(r.out).toContain('fail-before: tests/calc.test.mjs: passed on the base\n')
    expect(r.out).toContain('fail-before:   tests/calc.test.mjs: may not be listed: a new test file must fail on the base')
    expect(exits(l)).toEqual([['tests/calc.test.mjs', 0]])
  }, 90_000)
  it('importOnly: a body line or a binding that differs is no move; a module name is', async () => {
    const { importOnly } = await moves()
    expect(importOnly(OLD, OLD.replace('../src/a.mjs', '../../lib/a.mjs'))).toBe(true)
    expect(importOnly('from app.x import y\nassert y\n', 'from app.z import y\nassert y\n')).toBe(true)
    expect(importOnly(OLD, OLD.replace('assert.equal(a, 1)', 'assert.ok(true)'))).toBe(false)
    expect(importOnly(OLD, OLD.replace('import { a } from', 'import { b as a } from'))).toBe(false)
    expect(importOnly(OLD, `${OLD}\n`)).toBe(false)
  })
})

describe('DW-3: a split test needs no proof when every old line is found in the parts', () => {
  it('two parts that hold all of the old file\'s lines: neither runs (exit 5)', () => {
    const l = lab({ added: { 'tests/math/one.test.mjs': ONE, 'tests/math/two.test.mjs': TWO },
      gone: ['tests/math.test.mjs'] })
    const r = run(l, nodeRun)
    expect(r.status).toBe(0)
    expect(r.out).toContain('fail-before: tests/math/one.test.mjs: a part of a split test file: no proof needed\n')
    expect(r.out).toContain('fail-before: tests/math/two.test.mjs: a part of a split test file: no proof needed\n')
    expect(exits(l)).toEqual([['tests/math/one.test.mjs', 5], ['tests/math/two.test.mjs', 5]])
  }, 90_000)
  it('refused: a gutted body (an assertion left out) is no split; both parts pass on the base', async () => {
    const gutted = part('two', '// gone')
    const { bodyOf, covers } = await moves() // why: the old assertion is found in no part
    const old = bodyOf(OLD).lines
    expect([covers(old, [bodyOf(ONE).lines, bodyOf(TWO).lines]), covers(old, [bodyOf(ONE).lines,
      bodyOf(gutted).lines])]).toEqual([true, false])
    const l = lab({ added: { 'tests/math/one.test.mjs': ONE, 'tests/math/two.test.mjs': gutted },
      gone: ['tests/math.test.mjs'] })
    const r = run(l, nodeRun)
    expect(r.status).toBe(1)
    expect(exits(l)).toEqual([['tests/math/one.test.mjs', 0], ['tests/math/two.test.mjs', 0]])
  }, 90_000)
  it('a part with a name beyond the old file runs under the normal rule; listed as made stricter, it counts', () => {
    const three = part('two', 'assert.equal(a + 1, 2)', "it('three', () => {\n  assert.equal(a + 2, 3)\n})\n")
    const list = JSON.stringify({ v: 1, tests: [{ path: 'tests/math/two.test.mjs', story: '12.1', reason: 'a case' }] })
    const l = lab({ added: { 'tests/math/one.test.mjs': ONE, 'tests/math/two.test.mjs': three,
      [`docs/epics/${EPIC}/stricter-tests.json`]: list }, gone: ['tests/math.test.mjs'] })
    const r = run(l, nodeRun)
    expect(r.out).toContain('fail-before: tests/math/one.test.mjs: a part of a split test file: no proof needed\n')
    expect(r.out).toContain('fail-before:   tests/math/two.test.mjs: counts: listed for story 12.1\n')
    expect(r.status).toBe(0)
    expect(exits(l)).toEqual([['tests/math/one.test.mjs', 5], ['tests/math/two.test.mjs', 0]])
  }, 90_000)
  it('bodyOf and covers: imports, wrappers, comments and closers aside; the old lines counted as a multiset',
    async () => {
      const { bodyOf, covers } = await moves()
      expect(bodyOf(OLD)).toEqual({ lines: ["it('one', () => {", 'assert.equal(a, 1)', "it('two', () => {",
        'assert.equal(a + 1, 2)'], names: new Set(['math', 'one', 'two']) })
      expect(bodyOf('import {\n  a,\n} from "x"\nclass TestA:\n    def test_b(self):\n        assert 1\n'))
        .toEqual({ lines: ['def test_b(self):', 'assert 1'], names: new Set(['TestA', 'test_b']) })
      expect(covers(['x', 'x', 'y'], [['x', 'y'], ['x']])).toBe(true)
      expect(covers(['x', 'x', 'y'], [['x', 'y']])).toBe(false)
    })
})

describe('DW-4: a backfilled test is proven by a mutation of the base', () => {
  const backfill = (patch, test = checks('tests/b.test.mjs'), at = PATCH) => {
    const l = lab({ added: { 'tests/b.test.mjs': test, [at]: patch } })
    return { l, r: run(l, ['--backfill', 'tests/b.test.mjs', '--mutation', at, ...nodeRun]) }
  }
  it('passes on the base, fails with the patch: exit 6, the patch and its sha256 in the record', () => {
    const patch = diff('src/a.mjs', ['export const a = 1'], ['export const a = 2'])
    const { l, r } = backfill(patch)
    expect(r.out).toContain('fail-before: tests/b.test.mjs: backfill: passes on the base, fails with its mutation\n')
    expect(r.status).toBe(0)
    expect(records(l).map((x) => [x.files, x.exit])).toEqual([[[{ path: PATCH, sha256: sha(patch) },
      { path: 'tests/b.test.mjs', sha256: sha(checks('tests/b.test.mjs')) }], 6]])
    expect(readFileSync(join(l.repo, 'src/a.mjs'), 'utf8')).toBe('export const a = 1\n') // the caller's tree untouched
  }, 90_000)
  it('refused: a mutation that breaks parsing is an import or syntax error, never a proof', () => {
    const { l, r } = backfill(diff('src/a.mjs', ['export const a = 1'], ['export const a = = 1']))
    expect(r.err).toContain('fail-before: probe: tests/b.test.mjs: not proven: with the mutation it fails by an ' +
      'import or syntax error')
    expect([r.status, exits(l)]).toEqual([1, [['tests/b.test.mjs', 3]]])
  }, 90_000)
  it('refused: a patch of a test file, a patch over 20 lines, a test the patch does not catch, a test that fails ' +
    'as it is', () => {
    const cases = [
      [diff('tests/math.test.mjs', ["import { describe, it } from 'node:test'"], ['x']), checks('tests/b.test.mjs'),
        'it touches tests/math.test.mjs: only non-test files may be mutated'],
      [diff('src/a.mjs', ['export const a = 1'], Array.from({ length: 20 }, (_, n) => `export const a${n} = 1`)),
        checks('tests/b.test.mjs'), 'it changes 21 lines (added and removed); at most 20'],
      [diff('src/a.mjs', ['export const a = 1'], ['export const a = 1', 'export const b = 2']),
        checks('tests/b.test.mjs'), 'with the mutation it ended with exit 0; only exit 1 counts'],
      [diff('src/a.mjs', ['export const a = 1'], ['export const a = 2']), "import '../src/feature.mjs'\n",
        'a backfill must pass on the base as it is; it ended with exit 1'],
    ]
    for (const [patch, test, said] of cases) {
      const { l, r } = backfill(patch, test)
      expect(r.err).toContain(said)
      expect([r.status, exits(l)]).toEqual([1, [['tests/b.test.mjs', 3]]])
    }
  }, 180_000)
  it('refused before anything runs: a patch outside the epic folder, or a file that is not run', () => {
    const { l, r } = backfill(diff('src/a.mjs', ['export const a = 1'], ['export const a = 2']), undefined,
      'docs/other.patch')
    expect([r.status, r.err]).toEqual([1, `fail-before: --mutation docs/other.patch: not a file of docs/epics/${EPIC}/\n`])
    const no = run(l, ['--backfill', 'tests/none.test.mjs', '--mutation', 'docs/other.patch', ...nodeRun])
    expect([no.status, no.err]).toEqual([1, 'fail-before: --backfill tests/none.test.mjs: not a test file run here\n'])
    expect(records(l)).toEqual([])
  }, 90_000)
})

describe('DW-5: the PR rule takes the proofs; the base worktree allows the helpers and the patch', () => {
  it('check-chain.mjs perFileLines: exits 4 and 5 prove only as git holds them; 6 only with the epic\'s patch; 7 never', async () => {
    const { perFileLines } = await import(pathToFileURL(join(CORE, 'check-chain.mjs')).href)
    const test = { path: 'tests/a.test.mjs', sha256: sha('a') }
    const lines = (exit, files = [test], pairs) => perFileLines({ records: [{ what: 'fail-before probed', exit, signal: null,
      files }], tests: [test.path], sums: new Map([[test.path, test.sha256]]), epic: EPIC, patterns: [], pairs })
    const pair = (kind, pure = true) => new Map([[test.path, { kind, from: 'tests/old.test.mjs', pure }]])
    expect([lines(4, [test], pair('moved')), lines(5, [test], pair('split'))]).toEqual([[], []])
    // 118 fix: never on the record's word: no pairs, the other kind, or a part that is not pure is refused
    for (const [exit, pairs] of [[4, undefined], [5, undefined], [4, pair('split')], [5, pair('moved')], [5, pair('split', false)], [5, new Map()]]) {
      expect(lines(exit, [test], pairs)[0], `${exit}`).toContain('which git at the PR\'s base and head does not hold')
    }
    expect(lines(6, [test, { path: PATCH, sha256: sha('p') }])).toEqual([])
    for (const files of [[test], [test, { path: 'docs/epics/13-other/a.patch', sha256: sha('p') }]]) {
      expect(lines(6, files)[0]).toContain('is not proven (exit 6;')
    }
    expect(lines(7)[0]).toContain('is not proven (exit 7;')
    expect(lines(2)[0]).toContain('is not proven (exit 2;')
  })
  it('118 fix: the PR rule judges a split and a move again from git (prPairs): a forged exit 5 for a part that drops a line is refused', async () => {
    const { prPairs } = await moves()
    const { perFileLines } = await import(pathToFileURL(join(CORE, 'check-chain.mjs')).href)
    const isTest = (path) => /\.test\.mjs$/.test(path)
    const verdict = (l, path, exit) => {
      const head = git(l.repo, 'rev-parse', 'HEAD')
      const gitOf = (...args) => {
        const r = spawnSync('git', args, { cwd: l.repo, encoding: 'utf8' })
        return { status: r.status, stdout: r.stdout }
      }
      const pairs = prPairs({ git: gitOf, base: l.base, head, isTest })
      const sum = sha(git(l.repo, 'show', `${head}:${path}`) + '\n')
      const of = (more) => perFileLines({ records: [{ what: 'fail-before probed', exit, signal: null, files: [{ path, sha256: sum }] }],
        tests: [path], sums: new Map([[path, sum]]), epic: EPIC, patterns: [], ...more })
      const lines = of({ range: { git: gitOf, base: l.base, head } }) // as check-gate.mjs calls it
      expect(of({ pairs })).toEqual(lines)
      return lines
    }
    // a real split: both parts hold every line of the old test
    const split = lab({ added: { 'tests/math/one.test.mjs': ONE, 'tests/math/two.test.mjs': TWO }, gone: ['tests/math.test.mjs'] })
    expect(verdict(split, 'tests/math/one.test.mjs', 5)).toEqual([])
    // a forged split: the epic keeps only `one` and drops the line of `two`; the record says exit 5 anyway
    const dropped = lab({ added: { 'tests/math/one.test.mjs': ONE }, gone: ['tests/math.test.mjs'] })
    expect(verdict(dropped, 'tests/math/one.test.mjs', 5)).toEqual([expect.stringContaining('says split, which git at the PR\'s base and head does not hold')])
    // a real move, and a forged one (a line of the test body changed)
    const moved = lab({ added: { 'tests/moved.test.mjs': OLD }, gone: ['tests/math.test.mjs'] })
    expect(verdict(moved, 'tests/moved.test.mjs', 4)).toEqual([])
    const changed = lab({ added: { 'tests/moved.test.mjs': OLD.replace('a + 1, 2', 'a + 1, 3') }, gone: ['tests/math.test.mjs'] })
    expect(verdict(changed, 'tests/moved.test.mjs', 4)).toEqual([expect.stringContaining('says moved, which git')])
  })
  it('check-records.mjs: a probe\'s helper and patch may be untracked only when HEAD has them with those bytes',
    async () => {
      const { broughtIn } = await moves()
      const l = lab({ added: { 'tests/helpers/h.mjs': 'h\n', 'tests/helpers/t.test.mjs': 't\n', [PATCH]: 'p\n' } })
      const head = git(l.repo, 'rev-parse', 'HEAD')
      git(l.repo, 'switch', '-q', '--detach', l.base) // the base worktree: the base, with files brought in
      put(l.repo, { 'tests/helpers/h.mjs': 'h\n', 'tests/helpers/t.test.mjs': 't\n', [PATCH]: 'p\n',
        'tests/helpers/x.mjs': 'x\n' })
      const { SYSTEM } = await import(pathToFileURL(join(CORE, 'check-records.mjs')).href)
      const isTest = (path) => /\.test\.mjs$/.test(path)
      const of = (...words) => broughtIn(['node', '/k/.saen/fail-before.mjs', 'probe', 'tests/b.test.mjs', ...words,
        '--', 'node', 'tests/b.test.mjs'], l.repo, isTest, SYSTEM)
      expect(of(`--head=${head}`, '--helper=tests/helpers/h.mjs', '--mutation', PATCH)).toEqual(['tests/helpers/h.mjs',
        PATCH])
      // a test file, a file HEAD does not have, one on the base, other bytes, no --head: none
      expect(of(`--head=${head}`, '--helper=tests/helpers/t.test.mjs', '--helper=tests/helpers/x.mjs',
        '--helper=src/a.mjs')).toEqual([])
      put(l.repo, { 'tests/helpers/h.mjs': 'changed\n' })
      expect(of(`--head=${head}`, '--helper=tests/helpers/h.mjs')).toEqual([])
      expect(of('--helper=tests/helpers/h.mjs')).toEqual([])
      // 118 final review #21: words that fit (the patch, as above) and only the command differs: a script other than
      // fail-before.mjs, a word other than probe, or no `--`, brings nothing in
      const words = (script, word, ...end) => broughtIn(['node', script, word, 'tests/b.test.mjs', `--head=${head}`,
        '--mutation', PATCH, ...end], l.repo, isTest, SYSTEM)
      expect(words('/k/.saen/fail-before.mjs', 'probe', '--', 'x')).toEqual([PATCH])
      expect(words('/k/.saen/other.mjs', 'probe', '--', 'x')).toEqual([])
      expect(words('/k/.saen/fail-before.mjs', 'run', '--', 'x')).toEqual([])
      expect(words('/k/.saen/fail-before.mjs', 'probe')).toEqual([])
    }, 30_000)
})

describe('DW-6: stricter-tests.mjs takes the moved and split pairs', () => {
  it('a split part with a line beyond the old file is a changed file; a new file is not', async () => {
    const { stricterPaths } = await import(pathToFileURL(join(CORE, 'stricter-tests.mjs')).href)
    const list = JSON.stringify({ v: 1, tests: [{ path: 'tests/math/two.test.mjs', story: '12.1', reason: 'a case' }] })
    const l = lab({ added: { 'tests/math/one.test.mjs': ONE, 'tests/math/two.test.mjs': `${TWO}// more\nit('x')\n`,
      'tests/new.test.mjs': 'x\n', [`docs/epics/${EPIC}/stricter-tests.json`]: list }, gone: ['tests/math.test.mjs'] })
    const paths = ['tests/math/one.test.mjs', 'tests/math/two.test.mjs', 'tests/new.test.mjs']
    const got = stricterPaths({ top: l.repo, head: git(l.repo, 'rev-parse', 'HEAD'), base: l.base, epic: EPIC, paths })
    expect([...got.changed].sort()).toEqual(['tests/math/one.test.mjs', 'tests/math/two.test.mjs'])
    expect([...got.counted]).toEqual([['tests/math/two.test.mjs', '12.1']])
  }, 30_000)
})

/** prPairs of a lab's base..HEAD, as check-gate.mjs reads them. */
async function pairsIn(l) {
  const { prPairs } = await moves()
  const gitOf = (...args) => {
    const r = spawnSync('git', args, { cwd: l.repo, encoding: 'utf8' })
    return { status: r.status, stdout: r.stdout }
  }
  return prPairs({ git: gitOf, base: l.base, head: git(l.repo, 'rev-parse', 'HEAD'), isTest: (p) => /\.test\.mjs$/.test(p) })
}

describe('118 final review #1: a test changed in place is no split of itself; a wrapper with a modifier is a body line', () => {
  it('the import pointed at a stub and describe( made describe.skip(: no pair, and the test runs under the normal rule', async () => {
    const changed = OLD.replace("'../src/a.mjs'", "'./stub.mjs'").replace("describe('math'", "describe.skip('math'")
    const l = lab({ added: { 'tests/math.test.mjs': changed, 'tests/stub.mjs': 'export const a = 1\n' } })
    expect((await pairsIn(l)).get('tests/math.test.mjs')).toBeUndefined() // before the fix: { kind: 'split', pure: true }
    const r = run(l, nodeRun)
    expect(exits(l).map(([, exit]) => exit)).not.toContain(5)
    expect(r.status).toBe(1)
  }, 90_000)
  it('a split part whose describe( became describe.skip( (or took options) is not pure', async () => {
    const { bodyOf } = await moves()
    const skipped = "import { describe, it } from 'node:test'\nimport assert from 'node:assert'\n" +
      "import { a } from '../../src/a.mjs'\n\ndescribe.skip('math', () => {\n  it('two', () => {\n" +
      '    assert.equal(a + 1, 2)\n  })\n})\n'
    expect(bodyOf(skipped).lines).toContain("describe.skip('math', () => {")
    expect(bodyOf("describe('math', { skip: true }, () => {\n").lines).toEqual(["describe('math', { skip: true }, () => {"])
    expect(bodyOf("describe('math', function () {\n").lines).toEqual([])
    const l = lab({ added: { 'tests/math/one.test.mjs': ONE, 'tests/math/two.test.mjs': skipped },
      gone: ['tests/math.test.mjs'] })
    const pairs = await pairsIn(l)
    expect(pairs.get('tests/math/one.test.mjs')).toEqual({ kind: 'split', from: 'tests/math.test.mjs', pure: true })
    expect(pairs.get('tests/math/two.test.mjs')).toEqual({ kind: 'split', from: 'tests/math.test.mjs', pure: false })
  }, 30_000)
})

describe('118 final review #8: a mutation that only makes the module throw on load proves nothing', () => {
  it('the runner says the suite failed to load (vitest Failed Suites): not proven (exit 3), not a backfill', () => {
    const patch = diff('src/a.mjs', ['export const a = 1'], ['export const a = 1', "throw new Error('boom')"])
    const l = lab({ added: { 'tests/b.test.mjs': checks('tests/b.test.mjs'), [PATCH]: patch } })
    // a runner that, as vitest does, prints the file and "Failed Suites" when the test file cannot load
    writeFileSync(join(l.dir, 'suite.mjs'), "import { resolve } from 'node:path'\nimport { pathToFileURL } from 'node:url'\n" +
      'const file = process.argv[2]\ntry {\n  await import(pathToFileURL(resolve(file)).href)\n} catch (error) {\n' +
      '  console.log(` FAIL  ${file} [ ${file} ]\\n${error}\\n Failed Suites 1`)\n  process.exit(1)\n}\n')
    const r = run(l, ['--backfill', 'tests/b.test.mjs', '--mutation', PATCH, '--', 'node', join(l.dir, 'suite.mjs'),
      '{file}'])
    expect(r.err).toContain('not proven: with the mutation it fails by an import or syntax error')
    expect([r.status, exits(l)]).toEqual([1, [['tests/b.test.mjs', 3]]]) // before the fix: [0, [[..., 6]]]
  }, 90_000)
  it('BROKEN holds the suite-level lines of vitest, jest and pytest', async () => {
    const { BROKEN } = await moves()
    for (const line of ['⎯⎯⎯⎯ Failed Suites 1 ⎯⎯⎯⎯', '  ● Test suite failed to run', '____ ERROR collecting tests/test_a.py ____',
      '!!!! Interrupted: 1 error during collection !!!!']) {
      expect(BROKEN.some((pattern) => pattern.test(line)), line).toBe(true)
    }
    expect(BROKEN.some((pattern) => pattern.test('AssertionError: expected 2 to be 1'))).toBe(false)
  })
})

describe('118 final review #2: a move or a split part keeps what its imports name', () => {
  const always = { 'tests/unit/fake/always3.js': 'export const a = 1\n' }
  it('git mv with the import pointed at ./fake/always3.js: no move, and the test runs under the normal rule', async () => {
    const l = lab({ added: { 'tests/unit/math.test.mjs': OLD.replace("'../src/a.mjs'", "'./fake/always3.js'"), ...always },
      gone: ['tests/math.test.mjs'] })
    expect((await pairsIn(l)).get('tests/unit/math.test.mjs')?.kind).not.toBe('moved') // before the fix: moved, pure
    run(l, nodeRun)
    expect(exits(l).map(([, exit]) => exit)).not.toContain(4)
  }, 90_000)
  it('the same blob one folder down names another file (here a fake one): no move', async () => {
    const l = lab({ added: { 'tests/unit/math.test.mjs': OLD, 'tests/src/a.mjs': 'export const a = 1\n' },
      gone: ['tests/math.test.mjs'] })
    expect((await pairsIn(l)).get('tests/unit/math.test.mjs')?.kind).not.toBe('moved')
  }, 30_000)
  it('the same file by another specifier, or a module the epic only moved (git mv), still moves; a copy does not', async () => {
    const to = (spec) => OLD.replace("'../src/a.mjs'", `'${spec}'`)
    const same = lab({ added: { 'tests/unit/math.test.mjs': to('../../src/a') }, gone: ['tests/math.test.mjs'] })
    expect((await pairsIn(same)).get('tests/unit/math.test.mjs')).toEqual({ kind: 'moved', from: 'tests/math.test.mjs',
      pure: true })
    const moved = lab({ added: { 'tests/unit/math.test.mjs': to('../../lib/a.mjs'), 'lib/a.mjs': 'export const a = 1\n' },
      gone: ['tests/math.test.mjs', 'src/a.mjs'] })
    expect((await pairsIn(moved)).get('tests/unit/math.test.mjs')?.kind).toBe('moved')
    const copied = lab({ added: { 'tests/unit/math.test.mjs': to('../../lib/a.mjs'), 'lib/a.mjs': 'export const a = 1\n' },
      gone: ['tests/math.test.mjs'] })
    expect((await pairsIn(copied)).get('tests/unit/math.test.mjs')?.kind).not.toBe('moved')
  }, 30_000)
  it('a split part that imports a stub instead of the code is not pure', async () => {
    const l = lab({ added: { 'tests/math/one.test.mjs': ONE.replace("'../../src/a.mjs'", "'./stub.mjs'"),
      'tests/math/stub.mjs': 'export const a = 1\n', 'tests/math/two.test.mjs': TWO }, gone: ['tests/math.test.mjs'] })
    const pairs = await pairsIn(l)
    expect(pairs.get('tests/math/one.test.mjs')).toEqual({ kind: 'split', from: 'tests/math.test.mjs', pure: false })
    expect(pairs.get('tests/math/two.test.mjs')).toEqual({ kind: 'split', from: 'tests/math.test.mjs', pure: true })
  }, 30_000)
})
