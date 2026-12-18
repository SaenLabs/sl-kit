/**
 * process-kit-key-checks.test.mjs — story 116.4 (kit 1.9.5, ruling R3): commands.keyChecks runs in a batch check
 * whenever the change touches a code path, not only when the rest is unknown.
 *
 * DW-1 the rule is added to the old one: keyChecks runs when the rest is unknown (SHARED or FULL, no map, an old map, a
 *      tests-only change with no map), as before, OR when any changed path is neither a document nor a test file.
 * DW-2 a change of documents only, or of tests only with a fresh map, does not run it; no keyChecks runs nothing extra.
 * DW-3 the new case writes no owed line and records scope `names`; the command hash is unchanged.
 * DW-4 the proof: a screen-file change with a saved fresh map and named checks runs keyChecks on this code and not on
 *      the kit 1.9.2 code (7a6e337, taken out with git archive).
 *
 * Each test makes a git repo in a temporary folder on feature/epic-12-x with stand-in commands and a state folder of
 * its own; the real batch-check.mjs runs with node and SAEN_BROKER=off.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const TOP = join(__dirname, '..', '..')
const CORE = join(TOP, 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'batch-check.mjs')
const { SYSTEM } = await import(SCRIPT)
const { commandHash, readBatches } = await import(join(CORE, 'batch-records.mjs'))
const { readOwed, screensPlan } = await import(join(CORE, 'owed.mjs'))
const { saveMap } = await import(join(CORE, 'change-map.mjs'))
const EPIC = '12-x'
const IDENTITY = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
  .flatMap((one) => ['-c', one])
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const KEY = 'echo key; echo key > "$OUT/key"'
const SCREEN = 'src/screens/home.jsx'

/** The kit at 1.9.2 (7a6e337), taken out of this repo's history with git archive; null when this clone lacks it. */
function kit192() {
  const archive = spawnSync('git', ['archive', '--format=tar', '7a6e337', 'kit/core/.saen'], { cwd: TOP,
    maxBuffer: 64 * 1024 * 1024 })
  if (archive.status !== 0) return null
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-192-')))
  scratch.push(dir)
  if (spawnSync('tar', ['-x', '-C', dir], { input: archive.stdout }).status !== 0) return null
  return join(dir, 'kit', 'core', '.saen')
}
const OLD = kit192()

class Lab {
  /** `answer`: what checksForChange prints; `changes`: the paths the batch changes; `map`: a fresh map of the base;
   * `old`: a map older than batchCheck.mapMaxCommits. */
  constructor({ answer = 'b\na\n', changes = [SCREEN], map = true, old = false, keyChecks = KEY } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-key-checks-')))
    scratch.push(this.dir)
    for (const name of ['repo', 'home', 'tmp', 'map', 'out']) mkdirSync(join(this.dir, name))
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.out = join(this.dir, 'out')
    mkdirSync(this.state, { mode: 0o700 })
    writeFileSync(join(this.dir, 'answer.txt'), answer)
    writeFileSync(join(this.dir, 'map', 'map.json'), '{}')
    this.commands = { unitAll: 'echo units ran', checksForChange: `cat '${this.dir}/answer.txt'`,
      runChecks: `cat "$SAEN_FILES"; cat "$SAEN_FILES" > '${this.out}/ran'`, ...(keyChecks ? { keyChecks } : {}) }
    const settings = old ? { batchCheck: { mapMaxCommits: 1 } } : {}
    this.write('.saen/process.json', JSON.stringify({ ...settings, commands: this.commands }))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.git('init', '-q', '-b', 'main')
    this.base = this.commit('base')
    this.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    if (old) this.commit('older code', 'src/older.js')
    for (const path of changes) this.write(path, 'changed\n')
    this.head = this.commit('the batch')
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo }
    if (map) expect(saveMap(join(this.dir, 'map'), this.base, this.system)).toHaveProperty('dir')
  }
  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.repo, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  commit(message, path) {
    if (path) this.write(path, `${message}\n`)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  run(script = SCRIPT) {
    const r = spawnSync(process.execPath, [script, '--epic', EPIC, '--parts', 'screens'], { cwd: this.repo,
      encoding: 'utf8', timeout: 60_000, env: { PATH: process.env.PATH, HOME: join(this.dir, 'home'),
        TMPDIR: join(this.dir, 'tmp'), LC_ALL: 'C', SAEN_STATE_DIR: this.state, SAEN_BROKER: 'off', OUT: this.out } })
    expect(r.error).toBeUndefined()
    return r
  }
  ran(name = 'ran') {
    const path = join(this.out, name)
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  }
  line() {
    return readBatches({}, this.system).findLast((one) => one.part === 'screens')
  }
}

describe('DW-1 to DW-3: screensPlan', () => {
  it('named checks for a change of code: the key checks too, scope names, nothing owed', () => {
    expect(screensPlan({ rest: null, names: ['a'], keyChecks: 'k', code: true })).toEqual({ scope: 'names', names: ['a'],
      key: true, owed: null, said: ['1 checks and commands.keyChecks (the change touches code)'] })
  })
  it('no change of code, or no commands.keyChecks: nothing extra', () => {
    for (const [code, keyChecks] of [[false, 'k'], [true, null]]) {
      expect(screensPlan({ rest: null, names: ['a'], keyChecks, code })).toEqual({ scope: 'names', names: ['a'],
        key: false, owed: null, said: ['1 checks'] })
    }
  })
  it('the rest unknown: the key checks run as before, with or without code', () => {
    for (const code of [false, true]) {
      expect(screensPlan({ rest: 'no map', names: [], keyChecks: 'k', code })).toMatchObject({ scope: 'shared', key: true,
        owed: { checks: ['FULL'], reason: 'no map' } })
    }
  })
})

describe('DW-1 to DW-3: batch-check.mjs', () => {
  it('a screen file with a fresh map and named checks runs them and the key checks; no owed line; scope names', () => {
    const lab = new Lab()
    const r = lab.run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect([lab.ran(), lab.ran('key')]).toEqual(['a\nb\n', 'key\n'])
    expect(r.stdout).toContain('screens: 2 checks and commands.keyChecks (the change touches code)')
    expect(readOwed({ epic: EPIC }, lab.system)).toEqual([])
    expect(lab.line()).toMatchObject({ scope: 'names', checks: 2, owed: 0, exit: 0,
      command: commandHash('screens', lab.commands) }) // keyChecks was in the hash before 1.9.5 too
  })
  it.each([
    ['documents only', ['docs/guide.md', 'README.md']],
    ['tests only', ['src/app.test.js']],
    ['documents and tests', ['docs/guide.md', 'src/app.test.js']],
  ])('%s with a fresh map and named checks: no key checks', (_name, changes) => {
    const lab = new Lab({ changes, answer: 'b\na\nREADERS: used\n' }) // it read $SAEN_READERS (batch-report.mjs R7)
    const r = lab.run()
    expect(r.status).toBe(0)
    expect([lab.ran(), lab.ran('key')], r.stdout).toEqual(['a\nb\n', null])
    expect(lab.line()).toMatchObject({ scope: 'names', owed: 0 })
  })
  it('one code file among tests and documents is enough', () => {
    const lab = new Lab({ changes: ['docs/guide.md', 'src/app.test.js', 'lib/util.mjs'] })
    expect(lab.run().status).toBe(0)
    expect(lab.ran('key')).toBe('key\n')
  })
  it('no commands.keyChecks: the named checks only, and no line about it', () => {
    const lab = new Lab({ keyChecks: null })
    const r = lab.run()
    expect(r.status).toBe(0)
    expect([lab.ran(), lab.ran('key')]).toEqual(['a\nb\n', null])
    expect(r.stdout).not.toContain('commands.keyChecks')
    expect(lab.line()).toMatchObject({ scope: 'names', checks: 2, owed: 0 })
  })
  it.each([
    ['no map', { map: false }],
    ['an old map', { old: true }],
    ['a tests-only change with no map', { map: false, changes: ['src/app.test.js'] }],
    ['SHARED', { answer: 'a\nSHARED\n' }],
    ['FULL', { answer: 'a\nFULL\n' }],
    ['an empty answer for code', { answer: '' }],
  ])('where it ran before it still runs: %s', (_name, options) => {
    const lab = new Lab(options)
    expect(lab.run().status).toBe(0)
    expect(lab.ran('key')).toBe('key\n')
    expect(lab.line()).toMatchObject({ owed: 1 })
  })
})

describe('DW-4: the proof against the kit 1.9.2 code', () => {
  it.skipIf(OLD === null)('a screen-file change with a fresh map and named checks: key checks here, none on 1.9.2', () => {
    const now = new Lab()
    expect(now.run().status).toBe(0)
    expect(now.ran('key')).toBe('key\n')
    const then = new Lab()
    const r = then.run(join(OLD, 'batch-check.mjs'))
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect([then.ran(), then.ran('key')]).toEqual(['a\nb\n', null])
    const noMap = new Lab({ map: false }) // on 1.9.2 it ran with no map: not the scene
    expect(noMap.run(join(OLD, 'batch-check.mjs')).status).toBe(0)
    expect(noMap.ran('key')).toBe('key\n')
  })
})
