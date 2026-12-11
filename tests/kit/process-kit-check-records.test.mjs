/**
 * process-kit-check-records.test.mjs — story 108.1: the check record store, `kit/core/.saen/check-records.mjs`.
 *
 * Each case makes its own git repo and state folder under the system's temporary folder and passes its own system
 * (state folder, working folder, repo id, store limit), so ~/.saen-kit is never read or written. The broker's
 * `--record` is tested in process-kit-broker.test.mjs; this file tests the store, the reader and the shared rules.
 *
 * KIT_CHECK_RECORDS_SCRIPT can name another copy of the script (to show these tests failing on a missing one).
 */
import { describe, it, expect, afterAll, beforeAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const SCRIPT = process.env.KIT_CHECK_RECORDS_SCRIPT ?? join(REPO, 'kit', 'core', '.saen', 'check-records.mjs')
const AFFECTED = join(REPO, 'kit', 'core', '.saen', 'affected-tests.mjs')
const REPO_ID = 'fixture-0123456789ab'
const ENV = { PATH: process.env.PATH ?? '', TMPDIR: tmpdir(), LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-records-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

let m
beforeAll(async () => {
  m = await import(pathToFileURL(SCRIPT).href)
})

const sha = (text) => createHash('sha256').update(text).digest('hex')
function fixtureRepo() {
  const dir = temp('kit-records-repo-')
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, env: ENV, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  git('init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'a.test.mjs'), 'export {}\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'one')
  const commit = (path, text = 'x\n') => {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), text)
    git('add', '-A')
    git('commit', '-q', '-m', path)
    return git('rev-parse', 'HEAD')
  }
  return { dir, git, head: git('rev-parse', 'HEAD'), commit }
}
/** A test system: its own state folder and working folder; out and err collected. */
function lab({ cwd = temp(), state = temp('kit-records-state-'), max } = {}) {
  const l = { state, out: '', err: '' }
  l.system = {
    ...m.SYSTEM,
    cwd: () => cwd,
    stateDir: () => state,
    repo: () => ({ repo: REPO_ID }),
    out: (text) => (l.out += text),
    err: (text) => (l.err += text),
    ...(max === undefined ? {} : { maxStoreBytes: max }),
  }
  return l
}
const STORE = (state) => join(state, 'check-records', `${REPO_ID}.jsonl`)
let clock = Date.parse('2026-12-10T03:00:00.000Z')
/** A good record; `more` changes keys. */
const recordOf = (more = {}) => ({
  v: 1, time: new Date((clock += 1000)).toISOString(), kind: 'own-tests', story: '12.1', epic: '12-records', commit: 'a'.repeat(40),
  clean: true, files: [{ path: 'a.test.mjs', sha256: sha('x') }], exit: 0, signal: null, ranS: 3, lease: null, what: 'own tests',
  argv: sha('argv'), ...more,
})

// ── DW-4: which arguments are files ──────────────────────────────────────────

describe('DW-4: files holds each argument that names a regular file inside the top folder', () => {
  it('a link, a folder, a path outside, a missing file and a name with a newline are not in files; relative and absolute are', () => {
    const { dir } = fixtureRepo()
    const outside = temp('kit-records-outside-')
    writeFileSync(join(outside, 'x.test.mjs'), 'o')
    mkdirSync(join(dir, 'tests', 'sub'), { recursive: true })
    writeFileSync(join(dir, 'tests', 'b.test.mjs'), 'b')
    writeFileSync(join(dir, 'tests', 'line\nbreak.test.mjs'), 'n')
    symlinkSync(join(dir, 'a.test.mjs'), join(dir, 'tests', 'link.test.mjs'))
    symlinkSync(join(dir, 'tests'), join(dir, 'linked'))
    const words = [
      'node', '--test', 'a.test.mjs', join(dir, 'tests', 'b.test.mjs'), 'tests/sub', 'tests/link.test.mjs', 'linked/b.test.mjs',
      join(outside, 'x.test.mjs'), `../${outside.split('/').at(-1)}/x.test.mjs`, '/etc/passwd', 'missing.test.mjs', 'tests/line\nbreak.test.mjs',
      'a.test.mjs', '--reporter=dot',
    ]
    expect(m.filesOf(words, dir, dir)).toEqual([
      { path: 'a.test.mjs', sha256: sha('export {}\n') },
      { path: 'tests/b.test.mjs', sha256: sha('b') },
    ])
    // from a subfolder, a relative path is read from there and stored from the top folder
    expect(m.filesOf(['b.test.mjs', '../a.test.mjs'], join(dir, 'tests'), dir).map((f) => f.path)).toEqual(['a.test.mjs', 'tests/b.test.mjs'])
  })

  it('2001 file arguments keep 2000, sorted', () => {
    const { dir } = fixtureRepo()
    mkdirSync(join(dir, 'many'))
    const names = Array.from({ length: 2001 }, (_, i) => `many/t${String(i).padStart(4, '0')}.test.mjs`)
    for (const name of names) writeFileSync(join(dir, name), name)
    const files = m.filesOf(['node', ...names.toReversed()], dir, dir)
    expect(files).toHaveLength(2000)
    expect(files.map((f) => f.path)).toEqual(names.slice(0, 2000))
  })
})

// ── DW-6: the store, its rotation, the reader ───────────────────────────────

describe('DW-6: the store moves to .jsonl.1 before it would pass its limit; read gives .1 then the file', () => {
  it('rotates once before a line that would pass the limit, keeps one old file, reads oldest first', () => {
    const l = lab({ max: 1500 })
    const written = Array.from({ length: 7 }, (_, i) => recordOf({ exit: i }))
    for (const record of written) m.append(record, l.system)
    const kept = readFileSync(STORE(l.state), 'utf8').trimEnd().split('\n')
    const old = readFileSync(`${STORE(l.state)}.1`, 'utf8').trimEnd().split('\n')
    expect(Buffer.byteLength(readFileSync(STORE(l.state)))).toBeLessThanOrEqual(1500)
    expect(Buffer.byteLength(readFileSync(`${STORE(l.state)}.1`))).toBeLessThanOrEqual(1500)
    expect(old.length + kept.length).toBeLessThan(7) // the first file moved aside twice: the oldest lines are gone
    const read = m.read({}, l.system)
    expect(read.map((r) => r.exit)).toEqual([...old, ...kept].map((line) => JSON.parse(line).exit))
    expect(read.at(-1)).toEqual(written.at(-1))
    expect(read.map((r) => r.exit)).toEqual([...read.map((r) => r.exit)].sort((a, b) => a - b))
  })

  it('a line over 1 MiB, or of any other shape, breaks the chain (review A, R14): read throws; filters by kind, story and epic', () => {
    const l = lab()
    m.append(recordOf({ kind: 'light-check', story: null }), l.system)
    const good = readFileSync(STORE(l.state), 'utf8')
    const bad = [
      JSON.stringify({ ...recordOf(), padding: 'x'.repeat(1024 * 1024) }), JSON.stringify({ ...recordOf(), extra: 1 }), 'not json',
      JSON.stringify(recordOf({ kind: 'own-test' })), JSON.stringify(recordOf({ commit: 'abc' })), JSON.stringify(recordOf({ story: '12' })),
      JSON.stringify(recordOf({ files: [{ path: '../x', sha256: sha('x') }] })), JSON.stringify(recordOf({ exit: -1 })), JSON.stringify(recordOf({ argv: 'x' })),
      JSON.stringify(recordOf({ files: Array.from({ length: 2001 }, (_, i) => ({ path: `t${i}`, sha256: sha('x') })) })),
    ]
    for (const line of bad) {
      writeFileSync(STORE(l.state), `${good}${line}\n`)
      expect(() => m.read({}, l.system), line.slice(0, 80)).toThrow("the check records' chain is broken at ")
      expect(() => m.append(recordOf(), l.system)).toThrow("the check records' chain is broken at ")
    }
    writeFileSync(STORE(l.state), good)
    m.append(recordOf({ story: '12.2' }), l.system)
    m.append(recordOf({ epic: '13-other', story: '13.1' }), l.system)
    expect(m.read({}, l.system).map((r) => [r.kind, r.story, r.epic])).toEqual([
      ['light-check', null, '12-records'], ['own-tests', '12.2', '12-records'], ['own-tests', '13.1', '13-other'],
    ])
    expect(m.read({ kind: 'own-tests', epic: '12-records' }, l.system).map((r) => r.story)).toEqual(['12.2'])
    expect(m.read({ story: '13.1' }, l.system)).toHaveLength(1)
    expect(m.read({ kind: 'cut-rerun' }, l.system)).toEqual([])
  })

  it('2000 file entries fit in one line: written and read back whole (lead ruling: 1 MiB lines)', () => {
    const l = lab()
    const files = Array.from({ length: 2000 }, (_, i) => ({ path: `tests/unit/area-${i % 40}/file-${String(i).padStart(4, '0')}.test.mjs`, sha256: sha(String(i)) }))
    const record = recordOf({ files })
    expect(Buffer.byteLength(JSON.stringify(record))).toBeGreaterThan(64 * 1024)
    m.append(record, l.system)
    expect(m.read({}, l.system)).toEqual([record])
  })

  it('append refuses a record of another shape and a line over 1 MiB; a missing store reads as none', () => {
    const l = lab()
    expect(m.read({}, l.system)).toEqual([])
    expect(() => m.append({ ...recordOf(), extra: 1 }, l.system)).toThrow('the record is not of the record shape')
    const long = 'd'.repeat(600)
    const big = Array.from({ length: 2000 }, (_, i) => ({ path: `${long}/file-${String(i).padStart(4, '0')}.test.mjs`, sha256: sha(String(i)) }))
    expect(() => m.append(recordOf({ files: big }), l.system)).toThrow('the record is over 1 MiB (2000 files)')
    expect(existsSync(STORE(l.state))).toBe(false)
  })

  it('read throws for a store that is a link or looser than 0600; two appends at once give two whole lines', () => {
    const l = lab()
    m.append(recordOf(), l.system)
    m.append(recordOf(), l.system)
    const shape = (line) => (line === '' ? null : m.isRecord((({ prev, ...rest }) => rest)(JSON.parse(line))))
    expect(readFileSync(STORE(l.state), 'utf8').split('\n').map(shape)).toEqual([true, true, null])
    chmodSync(STORE(l.state), 0o644)
    expect(() => m.read({}, l.system)).toThrow('looser mode')
    const linked = lab()
    mkdirSync(join(linked.state, 'check-records'), { mode: 0o700 })
    symlinkSync(STORE(l.state), STORE(linked.state))
    expect(() => m.read({}, linked.system)).toThrow('symbolic link')
  })
})

// ── DW-7: covers ─────────────────────────────────────────────────────────────

describe('DW-7: covers', () => {
  it('true for the tip; for an ancestor only when every path changed since is under an allowed folder', () => {
    const r = fixtureRepo()
    const base = recordOf({ commit: r.head })
    const allow = ['docs/epics/12-records/']
    expect(m.covers(base, r.head, allow, r.dir)).toBe(true)
    expect(m.covers(base, 'HEAD', allow, r.dir)).toBe(true)
    const docs = r.commit('docs/epics/12-records/stories/STORY-12.1.md')
    expect(m.covers(base, docs, allow, r.dir)).toBe(true)
    expect(m.covers(base, docs, ['docs/epics/12-records'], r.dir)).toBe(true) // a folder without its last /
    expect(m.covers(base, docs, ['docs/epics/12-rec'], r.dir)).toBe(false) // a folder, never a prefix of a name
    const code = r.commit('src/x.mjs')
    expect(m.covers(base, code, allow, r.dir)).toBe(false)
    expect(m.covers(base, code, [...allow, 'src'], r.dir)).toBe(true)
    expect(m.covers(base, code, [], r.dir)).toBe(false)
  })

  it('false when the commit is not an ancestor, is unknown, or git cannot answer', () => {
    const r = fixtureRepo()
    const first = r.head
    r.git('checkout', '-q', '-b', 'side')
    const side = r.commit('docs/epics/12-records/a.md')
    r.git('checkout', '-q', 'main')
    const main = r.commit('docs/epics/12-records/b.md')
    const allow = ['docs/epics/12-records/']
    expect(m.covers(recordOf({ commit: first }), main, allow, r.dir)).toBe(true)
    expect(m.covers(recordOf({ commit: side }), main, allow, r.dir)).toBe(false)
    expect(m.covers(recordOf({ commit: 'b'.repeat(40) }), main, allow, r.dir)).toBe(false)
    expect(m.covers(recordOf({ commit: first }), 'no-such-ref', allow, r.dir)).toBe(false)
    expect(m.covers(recordOf({ commit: first }), '--output=x', allow, r.dir)).toBe(false)
    expect(m.covers(recordOf({ commit: first }), main, allow, temp('kit-records-norepo-'))).toBe(false)
    const broken = { ...m.SYSTEM, git: () => ({ status: null, stdout: '' }) }
    expect(m.covers(recordOf({ commit: main }), main, allow, r.dir, broken)).toBe(false)
  })
})

// ── DW-8: the test-file rule ─────────────────────────────────────────────────

describe('DW-8: isTestFile agrees with affected-tests.mjs and adds checks.testFiles', () => {
  /** affected-tests.mjs's own rule, taken from its text: its JS list and its TEST_FILE expression. */
  function affectedRule() {
    const text = readFileSync(AFFECTED, 'utf8')
    const js = /^const JS = (\[[^\n]*\])$/m.exec(text)?.[1]
    const rule = /^const TEST_FILE = (new RegExp\([^\n]*\))$/m.exec(text)?.[1]
    expect(js, 'affected-tests.mjs has its JS list').toBeDefined()
    expect(rule, 'affected-tests.mjs has its TEST_FILE rule').toBeDefined()
    return new Function(`const JS = ${js}; return ${rule}`)()
  }
  const PATHS = [
    'a.test.mjs', 'src/b.spec.ts', 'x/y/c.test.tsx', 'd.test.cts', 'e.spec.mts', 'test_f.py', 'pkg/g_test.py', 'h.test.md', 'i.test.json',
    'test.mjs', 'tests/helper.mjs', 'j.tests.js', 'k_test.js', 'testing_l.py', 'm.TEST.js', 'a.test.mjs/notes.txt', 'e2e/flow.ts',
    'src/n.spec.jsx', 'tests/fixtures/o.test.mjs.snap', 'p.test.js',
  ]
  it('the same answer for each of 20 paths', () => {
    expect(PATHS).toHaveLength(20)
    const theirs = affectedRule()
    expect(PATHS.map((path) => m.isTestFile(path))).toEqual(PATHS.map((path) => theirs.test(path)))
    expect(PATHS.filter((path) => m.isTestFile(path))).toEqual([
      'a.test.mjs', 'src/b.spec.ts', 'x/y/c.test.tsx', 'd.test.cts', 'e.spec.mts', 'test_f.py', 'pkg/g_test.py', 'src/n.spec.jsx', 'p.test.js',
    ])
  })
  it('a checks.testFiles pattern adds its files; a bad pattern or a non-text path adds nothing', () => {
    expect(m.isTestFile('e2e/flow.ts')).toBe(false)
    expect(m.isTestFile('e2e/flow.ts', ['e2e/**'])).toBe(true)
    expect(m.isTestFile('checks/run.sh', ['checks/*.sh'])).toBe(true)
    expect(m.isTestFile('checks/run.sh', ['../checks/*.sh'])).toBe(false)
    expect(m.isTestFile(null, ['**'])).toBe(false)
  })
})

// ── DW-9: the list command ───────────────────────────────────────────────────

describe('DW-9: check-records.mjs list', () => {
  const run = (cwd, state, args) =>
    spawnSync(process.execPath, [SCRIPT, ...args], { cwd, env: { ...ENV, HOME: temp(), SAEN_STATE_DIR: state }, encoding: 'utf8', timeout: 20_000 })

  it('prints one line a record, oldest first, with filters', () => {
    const { dir } = fixtureRepo()
    const state = temp('kit-records-state-')
    // the store of this repo, by the id broker-log.mjs gives it
    const id = spawnSync(process.execPath, ['--input-type=module', '-e', `import { repoOf } from ${JSON.stringify(pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'broker-log.mjs')).href)}; console.log(repoOf(process.cwd()).repo)`], { cwd: dir, env: ENV, encoding: 'utf8' }).stdout.trim()
    const l = lab({ cwd: dir, state })
    l.system = { ...l.system, repo: () => ({ repo: id }) }
    m.append(recordOf({ time: '2026-12-10T03:00:01.000Z', commit: '0123456789abcdef'.repeat(2) + '01234567', exit: 0 }), l.system)
    m.append(recordOf({ time: '2026-12-10T03:00:02.000Z', kind: 'light-check', story: null, clean: false, files: [], exit: 1 }), l.system)
    m.append(recordOf({ time: '2026-12-10T03:00:03.000Z', kind: 'fail-before', story: null, epic: null, exit: 2 }), l.system)
    const all = run(dir, state, ['list'])
    expect(all.status, all.stderr).toBe(0)
    // story 110.12 (DW-10): a record with no skip line (1.8.3's) reads `skips: not checked (no skip line)`
    expect(all.stdout).toBe([
      '2026-12-10T03:00:01.000Z own-tests 12.1 0123456789ab exit 0 files 1 clean skips: not checked (no skip line)',
      '2026-12-10T03:00:02.000Z light-check 12-records aaaaaaaaaaaa exit 1 files 0 dirty skips: not checked (no skip line)',
      '2026-12-10T03:00:03.000Z fail-before - aaaaaaaaaaaa exit 2 files 1 clean skips: not checked (no skip line)',
      '',
    ].join('\n'))
    expect(run(dir, state, ['list', '--kind', 'light-check']).stdout.split('\n')).toHaveLength(2)
    expect(run(dir, state, ['list', '--story', '12.1', '--kind', 'own-tests']).stdout).toContain(' own-tests 12.1 ')
    expect(run(dir, state, ['list', '--epic', '13-none'])).toMatchObject({ status: 0, stdout: '' })
  })

  it.each([[[]], [['show']], [['list', '--kind']], [['list', '--kind', 'other']], [['list', '--story', '12']], [['list', '--epic', '../x']],
    [['list', '--kind', 'own-tests', '--kind', 'own-tests']], [['list', '--all', 'x']]])('%j exits 2 with the usage', (args) => {
    const r = run(temp(), temp('kit-records-state-'), args)
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('usage: node .saen/check-records.mjs list')
  })

  it('110.12 DW-10: each line ends with ` skips <state>` of the skip line that names the record', async () => {
    const l = lab()
    const { writeSkips } = await import(pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'skipped-tests.mjs')).href)
    const verdict = (state) => ({ state, skipped: null, allowed: null, refused: null, why: state === 'not-checked' ? 'the run failed' : null })
    const hashes = ['allowed', 'refused', 'not-checked', null].map((state) => {
      const hash = m.append(recordOf({ time: `2026-12-10T03:00:0${(clock % 9) + 1}.000Z` }), l.system)
      if (state !== null) expect(writeSkips(verdict(state), { of: 'own-tests', record: hash, commit: 'a'.repeat(40) }, l.system)).toBeNull()
      return hash
    })
    expect(hashes.every((hash) => /^[0-9a-f]{64}$/.test(hash))).toBe(true)
    expect(await m.main(['list'], l.system)).toBe(0)
    expect(l.out.trimEnd().split('\n').map((line) => line.replace(/^.* clean /, ''))).toEqual([
      'skips allowed', 'skips refused', 'skips not-checked', 'skips: not checked (no skip line)'])
  })

  it('110.12 DW-10: a broken skip store is a store that cannot be read', async () => {
    const l = lab()
    m.append(recordOf(), l.system)
    mkdirSync(join(l.state, 'check-records'), { recursive: true })
    writeFileSync(join(l.state, 'check-records', `${REPO_ID}.skips.jsonl`), '{"v":2}\n', { mode: 0o600 })
    expect(await m.main(['list'], l.system)).toBe(1)
    expect(l.err).toMatch(/^check-records: the check records cannot be read: the check records' chain is broken at .*skips\.jsonl line 1\n$/)
  })

  it('a store that cannot be read exits 1 with one line', async () => {
    const l = lab()
    m.append(recordOf(), l.system)
    chmodSync(STORE(l.state), 0o644)
    expect(await m.main(['list'], l.system)).toBe(1)
    expect(l.err).toMatch(/^check-records: the check records cannot be read: .*looser mode.*\n$/)
  })
})

// ── 110.12 DW-10: check-gate.mjs counts a record with no skip line as before ─────

describe('110.12 DW-10: a record with no skip line counts in check-gate.mjs as before', () => {
  it('the batch rule takes a light-check record whether or not a skip line names it', async () => {
    const gate = await import(pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'check-gate.mjs')).href)
    const { writeSkips } = await import(pathToFileURL(join(REPO, 'kit', 'core', '.saen', 'skipped-tests.mjs')).href)
    const { dir, git, commit } = fixtureRepo()
    const epic = '12-records'
    commit(`docs/epics/${epic}/README.md`, '# epic\n')
    git('checkout', '-q', '-b', `feature/epic-${epic}`)
    git('checkout', '-q', '-b', 'story/12.1-a')
    commit('src/a.js')
    git('checkout', '-q', `feature/epic-${epic}`)
    git('merge', '-q', '--no-ff', '-m', 'merge story 12.1', 'story/12.1-a')
    const state = temp('kit-records-state-')
    const system = { ...gate.SYSTEM, stateDir: () => state, cwd: () => dir }
    const judge = () => gate.batchGate({ repo: dir, epic }, system)
    expect(judge().ok).toBe(false)
    const light = { ...recordOf({ kind: 'light-check', story: null, epic, files: [] }), commit: git('rev-parse', 'HEAD') }
    const hash = m.append(light, system) // 1.8.3's: no skip line
    expect(judge()).toEqual({ ok: true, lines: [] })
    const none = { state: 'not-checked', skipped: null, allowed: null, refused: null, why: 'commands.skipList is not set' }
    expect(writeSkips(none, { of: 'light-check', record: hash, commit: light.commit }, { ...m.SYSTEM, ...system })).toBeNull()
    expect(judge()).toEqual({ ok: true, lines: [] })
  })
})

// ── DW-11: size ──────────────────────────────────────────────────────────────

describe('DW-11: check-records.mjs stays within the new-file limit', () => {
  it('at most 500 lines and 40,960 bytes', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.split('\n').length - 1).toBeLessThanOrEqual(500)
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(40_960)
  })
})
