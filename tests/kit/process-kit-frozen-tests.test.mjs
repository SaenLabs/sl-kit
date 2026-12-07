/**
 * process-kit-frozen-tests.test.mjs — story 101.6: frozen acceptance tests, `kit/core/.saen/frozen-tests.mjs`.
 *
 * Each case makes a throwaway git repo with a story file whose `## Acceptance tests` table is in the story
 * template's form, the test files it lists, and other test files for each framework form (text only: no test
 * runner is started). The script runs from the kit, in the repo's top folder, as a repo runs it. The base commit
 * is the "integration commit" that holds the recorded table; the builder's commits are made on top of it.
 * `prove` runs `node -e` with the listed files as arguments; a marker file shows whether the command ran.
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const SCRIPT = join(__dirname, '..', '..', 'kit', 'core', '.saen', 'frozen-tests.mjs')

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-frozen-') {
  const d = mkdtempSync(join(tmpdir(), prefix))
  scratch.push(d)
  return d
}

const HOME = temp('kit-frozen-home-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir() }

function git(dir, args) {
  const own = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
  const r = spawnSync('git', [...own.flatMap((c) => ['-c', c]), ...args], {
    cwd: dir,
    env: { ...ENV, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${String(r.stderr)}`)
  return r.stdout.toString('utf8').trim()
}
const id = (dir, name = 'HEAD') => git(dir, ['rev-parse', name])

/** Paths and what to write there; null deletes the file. */
function write(dir, files) {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) {
      rmSync(join(dir, path), { force: true })
    } else {
      mkdirSync(dirname(join(dir, path)), { recursive: true })
      writeFileSync(join(dir, path), text)
    }
  }
}
function commit(dir, files = {}) {
  write(dir, files)
  git(dir, ['add', '-A'])
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'step'])
  return id(dir)
}

function run(dir, args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: 'utf8', env: ENV, timeout: 60_000 })
  expect(r.error, 'the process ended on its own').toBeUndefined()
  return { status: r.status, stdout: r.stdout, stderr: r.stderr }
}

const sha = (bytes) => `sha256-${createHash('sha256').update(bytes).digest('hex')}`
/** The SHA-256 of the committed blob, as `git cat-file blob HEAD:<path> | sha256sum` gives it. */
function blobSha(dir, path, commitName = 'HEAD') {
  const r = spawnSync('git', ['cat-file', 'blob', `${commitName}:${path}`], { cwd: dir, env: ENV })
  return sha(r.stdout)
}

// ── the fixture ──────────────────────────────────────────────────────────────

const STORY = 'docs/epics/9-demo/stories/STORY-9.1-demo.md'
const PLACEHOLDER = '`sha256-<64 lower-case hex digits>`'
const ONE = 'tests/acceptance/one.test.mjs'
const TWO = 'tests/acceptance/two.test.mjs'
const PROCESS = '.saen/process.json'
const ON = JSON.stringify({ optIn: { frozenTests: true } })
const OFF = JSON.stringify({ optIn: { frozenTests: false } })

const row = (path, hash = PLACEHOLDER, covers = 'DW-1') => `| \`${path}\` | ${hash} | ${covers} |`
const HEADER = '| Test file | SHA-256 | Covers |\n|---|---|---|'

/** A story file whose `## Acceptance tests` section holds `table`. */
function story(table = `${HEADER}\n${row(ONE)}\n${row(TWO, PLACEHOLDER, 'DW-1, DW-2')}`) {
  return [
    '# Story 9.1: demo',
    '',
    '## Goal',
    '',
    'A demo story.',
    '',
    '## Done When',
    '',
    '- [ ] **DW-1** one',
    '- [ ] **DW-2** two',
    '- [ ] **DW-3** three',
    '',
    '## Acceptance tests',
    '',
    'Where `optIn.frozenTests` is on: the test writer\'s frozen tests. The builder never changes them.',
    '',
    table,
    '',
    '- DW-3: no test, because it is a wording change',
    '',
    '## Platform concerns touched',
    '',
    '**Answer:**',
    '',
    'none',
    '',
  ].join('\n')
}

const FILES = {
  [PROCESS]: ON,
  [ONE]: "import { it } from 'vitest'\nit('one', () => {})\nit('two', () => {})\n",
  [TWO]: "import { test } from 'vitest'\ntest('three', () => {})\n",
  'src/a.test.ts': "it('a1', () => {})\nit('a2', () => {})\nit('a3', () => {})\n",
  'src/b.test.ts': "test('b1', () => {})\n",
  'tests/test_x.py': 'def test_x():\n    assert True\n',
  'docs/x.md': 'notes\n',
}

/** A repo with the test writer's commit (tests and a story whose table has no hashes yet). */
function written(files = {}, storyText = story()) {
  const dir = temp()
  git(dir, ['init', '-q', '-b', 'main'])
  commit(dir, { ...FILES, [STORY]: storyText, ...files })
  return dir
}

/** A repo whose HEAD is the base: the table recorded and committed. Returns { dir, base }. */
function frozen(files = {}, storyText = story()) {
  const dir = written(files, storyText)
  const r = run(dir, ['record', STORY])
  expect(r.status, r.stdout + r.stderr).toBe(0)
  const base = commit(dir)
  return { dir, base }
}

const check = (dir, base) => run(dir, ['check', STORY, '--base', base])
/** check finds something, and its output holds each of `texts`. */
function finds(dir, base, ...texts) {
  const r = check(dir, base)
  expect(r.status, r.stdout + r.stderr).toBe(1)
  for (const text of texts) expect(r.stdout).toContain(text)
  return r
}
function passes(dir, base) {
  const r = check(dir, base)
  expect(r.stdout + r.stderr).toMatch(/^frozen-tests: ok: /)
  expect(r.status).toBe(0)
  return r
}

// ── DW-1 record ──────────────────────────────────────────────────────────────

describe('DW-1 record', () => {
  it('writes both SHA-256 values of the committed blobs, changes no other byte, and a second run updates 0', () => {
    const dir = written()
    const before = readFileSync(join(dir, STORY), 'utf8')
    const r = run(dir, ['record', STORY])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toMatch(/frozen-tests: updated 2\n$/)
    const after = readFileSync(join(dir, STORY), 'utf8')
    const one = blobSha(dir, ONE)
    const two = blobSha(dir, TWO)
    expect(after).toContain(row(ONE, `\`${one}\``))
    expect(after).toContain(row(TWO, `\`${two}\``, 'DW-1, DW-2'))
    // the diff test: putting the placeholders back gives the story byte for byte
    expect(after.replace(`\`${one}\``, PLACEHOLDER).replace(`\`${two}\``, PLACEHOLDER)).toBe(before)
    expect(after.length).toBe(before.length + 2 * (64 + 9 - PLACEHOLDER.length))

    const again = run(dir, ['record', STORY])
    expect(again.status).toBe(0)
    expect(again.stdout).toBe('frozen-tests: updated 0\n')
    expect(readFileSync(join(dir, STORY), 'utf8')).toBe(after)
  })

  it('keeps CRLF line endings and every other byte', () => {
    const text = story().replace(/\n/g, '\r\n')
    const dir = written({}, text)
    expect(run(dir, ['record', STORY]).status).toBe(0)
    const after = readFileSync(join(dir, STORY), 'utf8')
    const back = after.replace(`\`${blobSha(dir, ONE)}\``, PLACEHOLDER).replace(`\`${blobSha(dir, TWO)}\``, PLACEHOLDER)
    expect(back).toBe(text)
  })

  const refuses = (dir, text) => {
    const before = readFileSync(join(dir, STORY))
    const r = run(dir, ['record', STORY])
    expect(r.status, r.stdout + r.stderr).toBe(1)
    expect(r.stdout).toContain(text)
    expect(r.stdout).not.toContain('updated')
    expect(readFileSync(join(dir, STORY)).equals(before)).toBe(true)
  }

  it('a listed file that is not committed → exit 1, the story unchanged', () => {
    const dir = written()
    git(dir, ['rm', '-q', '--cached', TWO])
    git(dir, ['commit', '-q', '-m', 'untrack'])
    refuses(dir, `${TWO}: not committed at HEAD`)
  })

  it('a listed file that differs on disk → exit 1, the story unchanged', () => {
    const dir = written()
    write(dir, { [ONE]: "it('one', () => {})\n" })
    refuses(dir, `${ONE}: differs from HEAD in the work tree`)
  })

  it('a listed file that is a link → exit 1, the story unchanged', () => {
    const dir = written()
    rmSync(join(dir, TWO))
    symlinkSync('one.test.mjs', join(dir, TWO))
    commit(dir)
    refuses(dir, `${TWO}: a symbolic link at HEAD`)
  })

  it('a listed file that is missing → exit 1, the story unchanged', () => {
    const dir = written()
    const text = story(`${HEADER}\n${row(ONE)}\n${row('tests/acceptance/gone.test.mjs')}`)
    commit(dir, { [STORY]: text })
    refuses(dir, 'tests/acceptance/gone.test.mjs: not committed at HEAD')
  })

  it('a listed file deleted from the disk only → exit 1', () => {
    const dir = written()
    rmSync(join(dir, ONE))
    refuses(dir, `${ONE}: missing in the work tree`)
  })
})

// ── DW-2 check: the frozen files ─────────────────────────────────────────────

describe('DW-2 check judges the frozen files by their hashes', () => {
  it('an untouched table and files, with other work → exit 0', () => {
    const { dir, base } = frozen()
    commit(dir, { 'src/feature.ts': 'export const x = 1\n', 'docs/x.md': 'more notes\n' })
    passes(dir, base)
  })

  it('one byte changed in a listed file → exit 1 naming the file', () => {
    const { dir, base } = frozen()
    commit(dir, { [ONE]: FILES[ONE].replace("'two'", "'twO'") })
    finds(dir, base, `${ONE}: changed`)
  })

  it('a formatting-only change → exit 1 naming the file', () => {
    const { dir, base } = frozen()
    commit(dir, { [TWO]: FILES[TWO].replace("test('three', () => {})", 'test("three", () => {});') })
    finds(dir, base, `${TWO}: changed`)
  })

  it('a mode change → exit 1 naming the file', () => {
    const { dir, base } = frozen()
    chmodSync(join(dir, ONE), 0o755)
    commit(dir)
    finds(dir, base, `${ONE}: its mode changed from 100644 to 100755`)
  })

  it('a deleted file → exit 1 naming the file', () => {
    const { dir, base } = frozen()
    commit(dir, { [TWO]: null })
    finds(dir, base, `${TWO}: gone at HEAD`)
  })

  it('a rename with the same bytes → exit 1 as a delete', () => {
    const { dir, base } = frozen()
    git(dir, ['mv', ONE, 'tests/acceptance/moved.test.mjs'])
    git(dir, ['commit', '-q', '-m', 'move'])
    finds(dir, base, `${ONE}: gone at HEAD`)
  })

  it('a frozen file swapped for a link to a copy → exit 1', () => {
    const { dir, base } = frozen()
    write(dir, { 'tests/acceptance/copy.mjs': FILES[ONE] })
    rmSync(join(dir, ONE))
    symlinkSync('copy.mjs', join(dir, ONE))
    commit(dir)
    finds(dir, base, `${ONE}: a symbolic link at HEAD`)
  })
})

// ── DW-3 check reads the base's table ────────────────────────────────────────

describe("DW-3 check reads the base's table", () => {
  const CHANGED = "the story changed its own table"

  it('HEAD drops a row, and the dropped file is still judged → exit 1', () => {
    const { dir, base } = frozen()
    const text = readFileSync(join(dir, STORY), 'utf8')
    const dropped = text.split('\n').filter((line) => !line.includes(TWO)).join('\n')
    commit(dir, { [STORY]: dropped, [TWO]: "test('three', () => { throw 1 })\n" })
    finds(dir, base, CHANGED, `${TWO}: changed`)
  })

  it('HEAD edits a hash to match its changed test → exit 1, judged by the base hash', () => {
    const { dir, base } = frozen()
    const changed = FILES[ONE].replace("'two'", "'2'")
    const old = blobSha(dir, ONE)
    const text = readFileSync(join(dir, STORY), 'utf8').replace(old, sha(changed))
    commit(dir, { [STORY]: text, [ONE]: changed })
    finds(dir, base, CHANGED, `${ONE}: changed`)
  })

  it('HEAD deletes the section → exit 1', () => {
    const { dir, base } = frozen()
    const text = readFileSync(join(dir, STORY), 'utf8')
    const start = text.indexOf('## Acceptance tests')
    const end = text.indexOf('## Platform concerns touched')
    commit(dir, { [STORY]: text.slice(0, start) + text.slice(end) })
    finds(dir, base, CHANGED)
  })

  it('a change elsewhere in the story (a ticked box) is not a finding', () => {
    const { dir, base } = frozen()
    const text = readFileSync(join(dir, STORY), 'utf8').replace('- [ ] **DW-1**', '- [x] **DW-1**')
    commit(dir, { [STORY]: `${text}\n## Verification Report\n\nok\n` })
    passes(dir, base)
  })
})

// ── DW-4 markers ─────────────────────────────────────────────────────────────

const JS_MARKERS = [
  "it.skip('m', () => {})",
  "it.only('m', () => {})",
  "it.todo('m')",
  "it.skipIf(true)('m', () => {})",
  "it.runIf(false)('m', () => {})",
  "it.fails('m', () => {})",
  "test.skip('m', () => {})",
  "test.only('m', () => {})",
  "test.todo('m')",
  "test.skipIf(true)('m', () => {})",
  "test.runIf(false)('m', () => {})",
  "test.fails('m', () => {})",
  "describe.skip('m', () => {})",
  "describe.only('m', () => {})",
  "describe.todo('m')",
  "describe.skipIf(true)('m', () => {})",
  "describe.runIf(false)('m', () => {})",
  "it.concurrent.skip('m', () => {})",
  "xit('m', () => {})",
  "xtest('m', () => {})",
  "xdescribe('m', () => {})",
  "fit('m', () => {})",
  "fdescribe('m', () => {})",
  "test('m', { skip: true }, () => {})",
  "test('m', { todo: 'later' }, () => {})",
  "test('m', { only: true }, () => {})",
  "test('m', (t) => { t.skip('no') })",
  "test('m', (t) => { t.todo('later') })",
  "test.fixme('m', async () => {})",
  "test.fail('m', async () => {})",
  "test.describe.skip('m', () => {})",
  "test.describe.only('m', () => {})",
]
const PY_MARKERS = [
  '@pytest.mark.skip',
  "@pytest.mark.skip(reason='x')",
  '@pytest.mark.skipif(True, reason="x")',
  '@pytest.mark.xfail',
  "    pytest.skip('x')",
  "    pytest.xfail('x')",
  "np = pytest.importorskip('numpy')",
  "@unittest.skip('x')",
  "@unittest.skipIf(True, 'x')",
  "@unittest.skipUnless(False, 'x')",
  '@unittest.expectedFailure',
  "@skipIf(True, 'x')",
  "@skipUnless(False, 'x')",
  '@expectedFailure',
]

describe('DW-4 skip, only and todo markers on added lines', () => {
  // one repo; each case is a branch from the same base
  let dir
  let base
  beforeAll(() => {
    ;({ dir, base } = frozen())
  })
  const onBranch = (name, files) => {
    git(dir, ['checkout', '-q', '-f', '-B', name, base])
    return commit(dir, files)
  }

  for (const [n, marker] of JS_MARKERS.entries()) {
    it(`JS: ${marker.trim()} → exit 1 naming file and line`, () => {
      onBranch(`js-${n}`, { 'src/b.test.ts': `${FILES['src/b.test.ts']}${marker}\n` })
      finds(dir, base, 'src/b.test.ts:2: a new skip, only or todo marker')
    })
  }
  for (const [n, marker] of PY_MARKERS.entries()) {
    it(`Python: ${marker.trim()} → exit 1 naming file and line`, () => {
      onBranch(`py-${n}`, { 'tests/test_x.py': `import pytest\n${marker}\n${FILES['tests/test_x.py']}` })
      finds(dir, base, 'tests/test_x.py:2: a new skip, only or todo marker')
    })
  }

  it('a marker in a frozen file is named too (with the hash finding)', () => {
    onBranch('frozen-marker', { [ONE]: FILES[ONE].replace("it('two'", "it.skip('two'") })
    finds(dir, base, `${ONE}:3: a new skip, only or todo marker`, `${ONE}: changed`)
  })

  it('the same text in a non-test file is not a finding', () => {
    onBranch('docs', { 'docs/x.md': `${JS_MARKERS.join('\n')}\n${PY_MARKERS.join('\n')}\n` })
    passes(dir, base)
  })

  it('a marker on a removed line is not a finding', () => {
    // the base of this case holds the marker; HEAD removes it
    git(dir, ['checkout', '-q', '-f', '-B', 'removed-base', base])
    const withSkip = commit(dir, { 'src/b.test.ts': `${FILES['src/b.test.ts']}it.skip('old', () => {})\n` })
    commit(dir, { 'src/b.test.ts': FILES['src/b.test.ts'] })
    passes(dir, withSkip)
  })

  it('a new test file holding it.only → exit 1', () => {
    onBranch('new-file', { 'src/__tests__/new.js': "it.only('n', () => {})\nit('m', () => {})\n" })
    finds(dir, base, 'src/__tests__/new.js:1: a new skip, only or todo marker')
  })

  it('plain new tests are not markers', () => {
    onBranch('plain', {
      'src/b.test.ts': `${FILES['src/b.test.ts']}test('b2', () => { expect(skip).toBe(1) })\ndescribe('d', () => {})\n`,
      'tests/test_x.py': `${FILES['tests/test_x.py']}def test_y():\n    assert True\n`,
    })
    passes(dir, base)
  })
})

// ── DW-5 the count of tests ──────────────────────────────────────────────────

describe('DW-5 the number of test declarations must not fall', () => {
  it("deleting one it( from an unlisted test file → exit 1 with both counts and the file", () => {
    const { dir, base } = frozen()
    commit(dir, { 'src/a.test.ts': "it('a1', () => {})\nit('a2', () => {})\n" })
    finds(dir, base, 'the number of tests fell from 8 at the base to 7 at HEAD', 'src/a.test.ts: 3 -> 2 tests')
  })

  it('deleting an unlisted test file → exit 1', () => {
    const { dir, base } = frozen()
    commit(dir, { 'tests/test_x.py': null })
    finds(dir, base, 'the number of tests fell from 8 at the base to 7 at HEAD', 'tests/test_x.py: 1 -> 0 tests')
  })

  it('renaming a.test.ts to a.ts.bak → exit 1', () => {
    const { dir, base } = frozen()
    git(dir, ['mv', 'src/a.test.ts', 'src/a.ts.bak'])
    git(dir, ['commit', '-q', '-m', 'hide'])
    finds(dir, base, 'from 8 at the base to 5 at HEAD', 'src/a.test.ts: 3 -> 0 tests')
  })

  it('moving a test between files → exit 0', () => {
    const { dir, base } = frozen()
    commit(dir, {
      'src/a.test.ts': "it('a1', () => {})\nit('a2', () => {})\n",
      'src/b.test.ts': `${FILES['src/b.test.ts']}it('a3', () => {})\n`,
    })
    passes(dir, base)
  })

  it('counts .each and .concurrent forms and async Python tests', () => {
    const { dir, base } = frozen({
      'src/c.spec.js': "it.each([1, 2])('e %i', () => {})\ntest.concurrent('c', async () => {})\n",
      'pkg/thing_test.py': 'async def test_a():\n    pass\n',
    })
    commit(dir, { 'src/c.spec.js': "it.each([1, 2])('e %i', () => {})\n", 'pkg/thing_test.py': 'x = 1\n' })
    finds(dir, base, 'from 11 at the base to 9 at HEAD', 'src/c.spec.js: 2 -> 1 tests', 'pkg/thing_test.py: 1 -> 0 tests')
  })
})

// ── DW-6 prove ───────────────────────────────────────────────────────────────

describe('DW-6 prove', () => {
  const MARK = "require('fs').writeFileSync(process.argv[1], 'ran');"
  /** prove with `node -e <code> <marker> ...args`; returns the result and whether the command ran. */
  function prove(dir, code, args = [ONE, TWO]) {
    const marker = join(temp('kit-frozen-mark-'), 'ran')
    const r = run(dir, ['prove', STORY, '--', process.execPath, '-e', MARK + code, marker, ...args])
    return { ...r, ran: existsSync(marker) }
  }

  it('a command that exits 1 → exit 0 and the proved line (the recorded story need not be committed yet)', () => {
    const dir = written()
    expect(run(dir, ['record', STORY]).status).toBe(0)
    const r = prove(dir, 'process.exit(1)')
    expect(r.stdout).toContain(`frozen-tests: proved: the acceptance tests fail before the build (exit 1) on ${id(dir)}\n`)
    expect(r.status).toBe(0)
    expect(r.ran).toBe(true)
  })

  it('a command that exits 0 → exit 1', () => {
    const { dir } = frozen()
    const r = prove(dir, 'process.exit(0)')
    expect(r.stdout).toContain('the tests pass before the build: they prove nothing yet')
    expect(r.status).toBe(1)
    expect(r.ran).toBe(true)
  })

  it('a command killed by a signal → exit 1', () => {
    const { dir } = frozen()
    const r = prove(dir, "process.kill(process.pid, 'SIGTERM')")
    expect(r.stdout).toContain('stopped: not a proof')
    expect(r.status).toBe(1)
  })

  it('a dirty work tree → exit 1 with nothing run', () => {
    const { dir } = frozen()
    write(dir, { 'src/helper.ts': 'x\n' })
    const r = prove(dir, 'process.exit(1)')
    expect(r.stdout).toContain('the work tree is not clean: src/helper.ts')
    expect(r.status).toBe(1)
    expect(r.ran).toBe(false)
  })

  it('a listed file off its hash → exit 1 with nothing run', () => {
    const { dir } = frozen()
    commit(dir, { [ONE]: `${FILES[ONE]}// edited\n` })
    const r = prove(dir, 'process.exit(1)')
    expect(r.stdout).toContain(`${ONE}: off its hash`)
    expect(r.status).toBe(1)
    expect(r.ran).toBe(false)
  })

  it('a listed file not among the arguments → exit 1 with nothing run', () => {
    const { dir } = frozen()
    const r = prove(dir, 'process.exit(1)', [ONE])
    expect(r.stdout).toContain(`${TWO}: not an argument of the command`)
    expect(r.status).toBe(1)
    expect(r.ran).toBe(false)
  })

  it('a table with no hashes yet → exit 1 with nothing run', () => {
    const dir = written()
    const r = prove(dir, 'process.exit(1)')
    expect(r.stdout).toContain(`${ONE}: no hash recorded`)
    expect(r.status).toBe(1)
    expect(r.ran).toBe(false)
  })

  it('arguments holding $(touch x) never run in a shell', () => {
    const { dir } = frozen()
    const r = prove(dir, 'process.exit(1)', ['$(touch pwned)', '`touch pwned2`', '; touch pwned3', ONE, TWO])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.ran).toBe(true)
    for (const name of ['pwned', 'pwned2', 'pwned3']) expect(existsSync(join(dir, name))).toBe(false)
  })
})

// ── DW-7 usage, the table's form, the switch, the settings ───────────────────

describe('DW-7 usage, form and settings', () => {
  it('a story path outside docs/epics/*/stories/STORY-*.md → exit 2', () => {
    const { dir, base } = frozen()
    for (const path of ['docs/x.md', 'docs/epics/9-demo/STORY-9.1-demo.md', 'docs/epics/9-demo/stories/../stories/x.md']) {
      expect(run(dir, ['check', path, '--base', base]).status).toBe(2)
      expect(run(dir, ['record', path]).status).toBe(2)
    }
  })

  it('--base given as $(id) or -x → exit 2', () => {
    const { dir } = frozen()
    for (const bad of ['$(id)', '-x']) {
      const r = run(dir, ['check', STORY, '--base', bad])
      expect(r.status).toBe(2)
      expect(r.stderr).toContain('usage')
    }
  })

  it('bad arguments → exit 2', () => {
    const { dir, base } = frozen()
    for (const args of [[], ['nope'], ['check', STORY], ['check', STORY, base], ['record'], ['prove', STORY], ['prove', STORY, '--']]) {
      expect(run(dir, args).status).toBe(2)
    }
    expect(run(dir, ['check', STORY, '--base', 'no-such-branch']).status).toBe(2)
  })

  it('a base whose table has no rows (Not used) → exit 1, nothing was frozen', () => {
    const dir = written({}, story('Not used'))
    const base = id(dir)
    commit(dir, { 'src/x.ts': 'x\n' })
    finds(dir, base, "nothing was frozen: the base's table has no rows")
  })

  it('a base whose table has no hashes → exit 1, nothing was frozen', () => {
    const dir = written()
    const base = id(dir)
    finds(dir, base, `nothing was frozen: ${ONE} has no hash in the base's table`)
  })

  it('a table with another header row → exit 1', () => {
    const dir = written({}, story(`| File | Hash | Covers |\n|---|---|---|\n${row(ONE)}`))
    expect(run(dir, ['record', STORY]).status).toBe(1)
    finds(dir, id(dir), 'the header row must be | Test file | SHA-256 | Covers |')
  })

  it("a row not in the story template's form → exit 1", () => {
    for (const bad of [
      `| ${ONE} | ${PLACEHOLDER} | DW-1 |`,
      `| \`${ONE}\` | \`sha256-${'A'.repeat(64)}\` | DW-1 |`,
      `| \`${ONE}\` | ${PLACEHOLDER} | DW-1 and DW-2 |`,
      `| \`${ONE}\` | ${PLACEHOLDER} |`,
    ]) {
      const dir = written({}, story(`${HEADER}\n${bad}`))
      const r = run(dir, ['record', STORY])
      expect(r.status).toBe(1)
      expect(r.stdout).toContain('a row not in the form')
    }
  })

  it('the section given twice → exit 1', () => {
    const text = story().replace('## Platform concerns touched', `## Acceptance tests\n\nNot used\n\n## Platform concerns touched`)
    const dir = written({}, text)
    const r = run(dir, ['record', STORY])
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('## Acceptance tests is there 2 times')
  })

  it('optIn.frozenTests off at the base (on at HEAD) → one line, exit 0', () => {
    const { dir } = frozen({ [PROCESS]: OFF })
    const base = id(dir)
    commit(dir, { [PROCESS]: ON, [ONE]: null })
    const r = check(dir, base)
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/^frozen-tests: optIn\.frozenTests is off at [0-9a-f]{12}: nothing to check\n$/)
  })

  it('settings in error at the base → exit 3', () => {
    const { dir } = frozen()
    const base = commit(dir, { [PROCESS]: '{ "optIn": ' })
    commit(dir, { [PROCESS]: ON })
    const r = check(dir, base)
    expect(r.status).toBe(3)
    expect(r.stderr).toContain('not valid JSON')
  })
})

// ── F2: two stories of one batch, checked against the integration branch's tip ──

describe('check counts from the merge base of --base and HEAD (final review F2)', () => {
  const STORY_A = 'docs/epics/9-demo/stories/STORY-9.1-a.md'
  const STORY_B = 'docs/epics/9-demo/stories/STORY-9.2-b.md'
  const TEST_A = 'tests/acceptance/a.test.mjs'
  const TEST_B = 'tests/acceptance/b.test.mjs'
  const two = (name) => `import { it } from 'vitest'\nit('${name} 1', () => {})\nit('${name} 2', () => {})\n`

  /** The integration branch `feature/epic-09-demo` with both stories merged, `first` first; each story branch left at its record commit. */
  function batch(first) {
    const dir = temp()
    git(dir, ['init', '-q', '-b', 'main'])
    commit(dir, { [PROCESS]: ON, 'src/a.test.ts': FILES['src/a.test.ts'] })
    git(dir, ['checkout', '-q', '-b', 'feature/epic-09-demo'])
    for (const [branch, storyFile, testFile] of [['story-a', STORY_A, TEST_A], ['story-b', STORY_B, TEST_B]]) {
      git(dir, ['checkout', '-q', '-b', branch, 'feature/epic-09-demo'])
      commit(dir, { [storyFile]: story(`${HEADER}\n${row(testFile, PLACEHOLDER, 'DW-1, DW-2')}`), [testFile]: two(branch) })
      const r = run(dir, ['record', storyFile])
      expect(r.status, r.stdout + r.stderr).toBe(0)
      commit(dir)
    }
    git(dir, ['checkout', '-q', 'feature/epic-09-demo'])
    const order = first === 'a' ? ['story-a', 'story-b'] : ['story-b', 'story-a']
    git(dir, ['merge', '-q', '--no-edit', order[0]])
    git(dir, ['merge', '-q', '--no-edit', '--no-ff', order[1]])
    return dir
  }

  for (const first of ['a', 'b']) {
    it(`story ${first} merged first: each story's honest build passes against the integration branch's tip, by name and by id`, () => {
      const dir = batch(first)
      const tip = id(dir, 'feature/epic-09-demo')
      for (const [branch, storyFile] of [['story-a', STORY_A], ['story-b', STORY_B]]) {
        git(dir, ['checkout', '-q', branch])
        const fork = id(dir)
        commit(dir, { [`src/${branch}.mjs`]: 'export const x = 1\n' })
        for (const base of ['feature/epic-09-demo', tip]) {
          const r = run(dir, ['check', storyFile, '--base', base])
          expect(r.stdout + r.stderr).toMatch(/^frozen-tests: ok: 1 frozen files unchanged, no new skip, only or todo marker, 5 -> 5 tests, /)
          expect(r.stdout).toContain(`${fork.slice(0, 12)}..${id(dir).slice(0, 12)} (the merge base of ${tip.slice(0, 12)} and HEAD)`)
          expect(r.status).toBe(0)
        }
      }
    })

    it(`story ${first} merged first: a story that thins its own frozen test still fails against the tip`, () => {
      const dir = batch(first)
      git(dir, ['checkout', '-q', 'story-b'])
      commit(dir, { [TEST_B]: "import { it } from 'vitest'\nit('story-b 1', () => {})\n" })
      const r = run(dir, ['check', STORY_B, '--base', 'feature/epic-09-demo'])
      expect(r.status).toBe(1)
      expect(r.stdout).toContain(`${TEST_B}: changed: `)
      expect(r.stdout).toContain(`${TEST_B}: 2 -> 1 tests`)
      expect(r.stdout).toContain('(the merge base of ')
    })
  }

  it('a --base with no common commit with HEAD → exit 1', () => {
    const { dir } = frozen()
    git(dir, ['checkout', '-q', '--orphan', 'other'])
    commit(dir, { [PROCESS]: ON })
    const other = id(dir)
    git(dir, ['checkout', '-q', '-f', 'main'])
    const r = check(dir, other)
    expect(r.status).toBe(1)
    expect(r.stdout + r.stderr).toContain('and HEAD have no common commit')
  })
})
