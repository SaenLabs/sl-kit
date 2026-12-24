/**
 * row20-fail-before.mjs — proof row 20, P4 of kit 1.9.7 (story 118.4): fail-before is honest both ways. A test the
 * epic only moved or split, or backfilled with a committed mutation patch, is counted; a test that crashes on a new
 * test helper is judged by its real base result once the helper is brought in; and a split that drops a line, a gutted
 * body or a mutation that only breaks parsing is refused. 1.9.6 refuses the move, the split and the backfill (it has
 * no --backfill) and counts the helper crash as a failure on the base (FAIL).
 *
 * The repo (scene.mjs makeScene, full-repo.mjs epicRepo): on main `src/sum.js`, `tests/old.test.js` (2 tests) and
 * `tests/big.test.js` (4 tests), node's own test runner (`node {file}`: exit 1 and the file's path in its output when a
 * test fails). Each case is a branch of its own from main, one commit, and one real `fail-before.mjs run --epic 12-x
 * [--backfill <file> --mutation <patch>] -- node {file}` of the copy under test, through the real broker
 * (`--record fail-before`) and the scene's own state folder:
 *
 *   moved      tests/old.test.js renamed to tests/renamed.test.js, same bytes              -> moved: no proof needed
 *   split      tests/big.test.js split into two parts holding every old line              -> each a part of a split
 *   backfill   a new test of the base's sum(), with docs/epics/12-x/sum.patch (a + b -> a - b) -> backfill
 *   helper     a new test needing a new helper tests/helpers/make.js and passing on the base -> passed on the base
 *              (the helper brought in: a record with exit 7, then the real result), not the crash
 *   new code   a new test of a new module src/double.js                                    -> failed on the base
 *   dropped    big.test.js split into two parts that leave out one assert line             -> run, passed: refused
 *   gutted     old.test.js renamed with its test bodies emptied                            -> run, passed: refused
 *   broken     a backfill whose patch makes src/sum.js a syntax error                      -> not proven: refused
 *
 * Floors (else SKIP): user scopes, memory pressure at most 5. Every program ends by itself within seconds.
 */
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { EPIC, epicRepo, commit, put } from './full-repo.mjs'
import { git, MIN, RESERVE_CPU, RESERVE_MEM, runKit, runScene, say, waitFloors } from './scene.mjs'

const HEADER = "const test = require('node:test')\nconst assert = require('node:assert')\nconst { sum } = require('../src/sum')\n"
const OLD = `${HEADER}\ntest('adds two', () => {\n  assert.strictEqual(sum(2, 3), 5)\n})\n\ntest('adds zero', () => {\n  assert.strictEqual(sum(4, 0), 4)\n})\n`
const BIG = `${HEADER}\ntest('one', () => {\n  assert.strictEqual(sum(1, 1), 2)\n})\n\ntest('two', () => {\n  assert.strictEqual(sum(2, 2), 4)\n})\n\n` +
  "test('three', () => {\n  assert.strictEqual(sum(3, 3), 6)\n  assert.strictEqual(sum(3, -3), 0)\n})\n\ntest('four', () => {\n  assert.strictEqual(sum(4, 4), 8)\n})\n"
const PART_A = `${HEADER}\ntest('one', () => {\n  assert.strictEqual(sum(1, 1), 2)\n})\n\ntest('two', () => {\n  assert.strictEqual(sum(2, 2), 4)\n})\n`
const PART_B = `${HEADER}\ntest('three', () => {\n  assert.strictEqual(sum(3, 3), 6)\n  assert.strictEqual(sum(3, -3), 0)\n})\n\ntest('four', () => {\n  assert.strictEqual(sum(4, 4), 8)\n})\n`
const DROPPED_B = `${HEADER}\ntest('three', () => {\n  assert.strictEqual(sum(3, 3), 6)\n})\n\ntest('four', () => {\n  assert.strictEqual(sum(4, 4), 8)\n})\n`
const GUTTED = `${HEADER}\ntest('adds two', () => {\n})\n\ntest('adds zero', () => {\n})\n`
const SUM = 'exports.sum = (a, b) => a + b\n'
const MORE = `${HEADER}\ntest('adds negatives', () => {\n  assert.strictEqual(sum(-2, -3), -5)\n})\n`
const HELPER = "exports.pair = () => [7, 8]\n"
const USES_HELPER = `${HEADER}const { pair } = require('./helpers/make')\n\ntest('adds a pair', () => {\n  assert.strictEqual(sum(...pair()), 15)\n})\n`
const DOUBLE = "exports.double = (a) => a * 2\n"
const USES_DOUBLE = "const test = require('node:test')\nconst assert = require('node:assert')\nconst { double } = require('../src/double')\n\ntest('doubles', () => {\n  assert.strictEqual(double(4), 8)\n})\n"
const AGAIN = `${HEADER}\ntest('adds big', () => {\n  assert.strictEqual(sum(100, 200), 300)\n})\n`

const SAID = { moved: 'moved: no proof needed', split: 'a part of a split test file: no proof needed', backfill: 'backfill: passes on the base, fails with its mutation',
  failed: 'failed on the base (exit 1)', passed: 'passed on the base' }

/** A patch of src/sum.js from main's text to `text`, as git diff writes it; the tree is put back. */
function patchOf(s, text) {
  put(s, 'src/sum.js', text)
  const diff = git(s, 'diff', '--', 'src/sum.js')
  git(s, 'checkout', '-q', '--', 'src/sum.js')
  return diff
}

await runScene('row 20: fail-before is honest (moved, split, backfill, helper, new code; dropped, gutted, broken refused)', 20 * MIN, async (ctx) => {
  const s = ctx.scene({ broker: { reserveCpu: RESERVE_CPU, reserveMemGb: RESERVE_MEM } })
  const figures = await waitFloors(s, {}, ctx.floorWaitMin)
  if (figures.skip) return { skip: figures.skip }
  epicRepo(s, { 'src/sum.js': SUM, 'tests/old.test.js': OLD, 'tests/big.test.js': BIG })
  git(s, 'checkout', '-q', 'main')
  const records = await import(pathToFileURL(join(s.kit, 'check-records.mjs')).href)
  const exitsOf = (path) => records.read({ kind: 'fail-before', epic: EPIC }, { ...records.SYSTEM, stateDir: () => s.state, cwd: () => s.dir })
    .filter((one) => JSON.stringify(one.files ?? []).includes(path)).map((one) => one.exit)

  /** A branch from main with `files` (path -> text, null: removed), committed; a real fail-before run on it. */
  const run = (name, files, extra = []) => {
    git(s, 'checkout', '-q', '-b', `case/${name}`, 'main')
    for (const [path, text] of Object.entries(files)) if (text === null) git(s, 'rm', '-q', path)
    commit(s, `case ${name}`, Object.fromEntries(Object.entries(files).filter(([, text]) => text !== null)))
    const ran = runKit(s, 'fail-before.mjs', ['run', '--epic', EPIC, ...extra, '--', 'node', '{file}'], 5 * MIN)
    const said = `${ran.stdout ?? ''}${ran.stderr ?? ''}`
    say(`case ${name}: fail-before exit ${ran.status}\n${said.trim()}`)
    git(s, 'checkout', '-q', 'main')
    const line = (path) => new RegExp(`^fail-before: ${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: (.*)$`, 'm').exec(said)?.[1] ?? `no line (exit ${ran.status}: ${said.trim().split('\n').at(-1)?.slice(0, 120)})`
    return { status: ran.status, said, line }
  }
  const problems = []
  const got = {}
  const want = (name, path, ran, word) => {
    const line = ran.line(path)
    got[name] = line
    if (!line.startsWith(word)) problems.push(`${name} ${path}: "${line}", not "${word}"`)
  }

  const moved = run('moved', { 'tests/old.test.js': null, 'tests/renamed.test.js': OLD })
  want('moved', 'tests/renamed.test.js', moved, SAID.moved)
  const split = run('split', { 'tests/big.test.js': null, 'tests/big-a.test.js': PART_A, 'tests/big-b.test.js': PART_B })
  want('split a', 'tests/big-a.test.js', split, SAID.split)
  want('split b', 'tests/big-b.test.js', split, SAID.split)
  const mutation = patchOf(s, 'exports.sum = (a, b) => a - b\n')
  const backfill = run('backfill', { 'tests/sum-more.test.js': MORE, [`docs/epics/${EPIC}/sum.patch`]: mutation },
    ['--backfill', 'tests/sum-more.test.js', '--mutation', `docs/epics/${EPIC}/sum.patch`])
  want('backfill', 'tests/sum-more.test.js', backfill, SAID.backfill)
  const helper = run('helper', { 'tests/helpers/make.js': HELPER, 'tests/uses-helper.test.js': USES_HELPER })
  want('helper', 'tests/uses-helper.test.js', helper, SAID.passed)
  const helperExits = exitsOf('tests/uses-helper.test.js')
  if (!(helperExits.includes(7) && helperExits.at(-1) === 0)) problems.push(`the helper case's records have exits ${JSON.stringify(helperExits)}, not 7 then 0`)
  const fresh = run('new-code', { 'src/double.js': DOUBLE, 'tests/double.test.js': USES_DOUBLE })
  want('new code', 'tests/double.test.js', fresh, SAID.failed)
  const dropped = run('dropped', { 'tests/big.test.js': null, 'tests/big-c.test.js': PART_A, 'tests/big-d.test.js': DROPPED_B })
  want('dropped c', 'tests/big-c.test.js', dropped, SAID.passed)
  want('dropped d', 'tests/big-d.test.js', dropped, SAID.passed)
  const gutted = run('gutted', { 'tests/old.test.js': null, 'tests/gutted.test.js': GUTTED })
  want('gutted', 'tests/gutted.test.js', gutted, SAID.passed)
  const breaking = patchOf(s, 'exports.sum = (a, b) => a + (\n')
  const broken = run('broken', { 'tests/sum-again.test.js': AGAIN, [`docs/epics/${EPIC}/broken.patch`]: breaking },
    ['--backfill', 'tests/sum-again.test.js', '--mutation', `docs/epics/${EPIC}/broken.patch`])
  want('broken', 'tests/sum-again.test.js', broken, 'not proven')

  const counted = ['moved', 'split a', 'split b', 'backfill'].filter((name) => !problems.some((one) => one.startsWith(`${name} `))).length
  const text = `counted ${counted} of 4 (moved, 2 split parts, backfill): moved "${got.moved}"; split "${got['split a']}" / "${got['split b']}"; backfill "${got.backfill}" (exit ${backfill.status}); ` +
    `helper case "${got.helper}" (record exits ${JSON.stringify(helperExits)}); new code "${got['new code']}"; refused: dropped "${got['dropped d']}", gutted "${got.gutted}", broken "${got.broken}"`
  return { pass: problems.length === 0, figures: problems.length === 0 ? text : `${problems.join('; ')} | ${text}` }
})
