/**
 * process-kit-skips-by-platform.test.mjs — story 119.16 DW-1: `kit/core/.saen/skips-by-platform.mjs` reads
 * `.saen/skips-by-platform.json` as the default refs commit it, strictly, and nowhere else.
 *
 * Each case makes its own git repo in a temporary folder (the test setup points HOME at a temporary folder too).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const m = await import(join(CORE, 'skips-by-platform.mjs'))
const FILE = '.saen/skips-by-platform.json'
const REASON = 'cannot run on this platform yet'
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']

const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

class Repo {
  constructor() {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-skips-by-platform-')))
    scratch.push(this.dir)
    this.git('init', '-q', '-b', 'main')
    this.write('README.md', 'x\n')
    this.commit('base')
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.dir, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.dir, path)), { recursive: true })
    writeFileSync(join(this.dir, path), typeof text === 'string' ? text : JSON.stringify(text))
  }
  commit(message) {
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  /** Commits the platform file on main (or the branch given), then comes back. */
  file(value, branch = 'main') {
    const back = this.git('rev-parse', '--abbrev-ref', 'HEAD')
    if (back !== branch) this.git('checkout', '-q', branch)
    this.write(FILE, value)
    this.commit('platform skips')
    if (back !== branch) this.git('checkout', '-q', back)
  }
}
const skip = (check, test, reason = REASON) => ({ check, test, reason })
const known = (check, line, reason = REASON) => ({ check, line, reason })

describe('DW-1: the shape and the default refs', () => {
  it('reads the skips and the known failures of one platform; a missing file is empty lists', () => {
    const repo = new Repo()
    expect(m.platformAllowed(repo.dir, 'darwin')).toEqual({ allowed: [] })
    expect(m.platformKnown(repo.dir, 'darwin')).toEqual({ known: [] })
    repo.file({ v: 1, darwin: [skip('unit', 'a > b')], linux: [skip('e2e', 'c')], known: { darwin: [known('unit', 'FAIL x')] } })
    expect(m.platformAllowed(repo.dir, 'darwin')).toEqual({ allowed: [skip('unit', 'a > b')] })
    expect(m.platformAllowed(repo.dir, 'linux')).toEqual({ allowed: [skip('e2e', 'c')] })
    expect(m.platformAllowed(repo.dir, 'win32')).toEqual({ allowed: [] })
    expect(m.platformAllowed(repo.dir, 'aix')).toEqual({ allowed: [] })
    expect(m.platformKnown(repo.dir, 'darwin')).toEqual({ known: [known('unit', 'FAIL x')] })
    expect(m.platformKnown(repo.dir, 'linux')).toEqual({ known: [] })
  })

  it('B-1: a file on the story branch only, or in the work tree only, is never read', () => {
    const repo = new Repo()
    repo.git('checkout', '-q', '-b', 'story/1.1-x')
    repo.file({ v: 1, linux: [skip('unit', 'a')] }, 'story/1.1-x')
    expect(m.platformAllowed(repo.dir, 'linux')).toEqual({ allowed: [] })
    repo.git('checkout', '-q', 'main')
    repo.write(FILE, { v: 1, linux: [skip('unit', 'b')] })
    expect(m.platformAllowed(repo.dir, 'linux')).toEqual({ allowed: [] })
  })

  it("origin's refs come first: local main is read only when no origin ref resolves", () => {
    const repo = new Repo()
    repo.file({ v: 1, linux: [skip('unit', 'local')] })
    expect(m.platformAllowed(repo.dir, 'linux').allowed).toEqual([skip('unit', 'local')])
    const remote = repo.git('commit-tree', '-m', 'remote', repo.git('rev-parse', 'HEAD~1^{tree}'))
    repo.git('update-ref', 'refs/remotes/origin/main', remote)
    expect(m.platformAllowed(repo.dir, 'linux')).toEqual({ allowed: [] })
  })

  it('the lists are the union over the default refs; one ref in error is an error', () => {
    const repo = new Repo()
    repo.file({ v: 1, linux: [skip('unit', 'one')] })
    repo.git('update-ref', 'refs/remotes/origin/main', repo.git('rev-parse', 'HEAD'))
    repo.git('checkout', '-q', '-b', 'other')
    repo.file({ v: 1, linux: [skip('unit', 'two')] }, 'other')
    repo.git('update-ref', 'refs/remotes/origin/master', repo.git('rev-parse', 'other'))
    expect(m.platformAllowed(repo.dir, 'linux').allowed.map((one) => one.test).sort()).toEqual(['one', 'two'])
    repo.file('{ "v": 1, "linux": [', 'other')
    repo.git('update-ref', 'refs/remotes/origin/master', repo.git('rev-parse', 'other'))
    expect(m.platformAllowed(repo.dir, 'linux').error).toMatch(/^\.saen\/skips-by-platform\.json: not strict JSON at [0-9a-f]{12}$/)
  })

  it.each([
    ['not JSON', '{ v: 1 }', 'not strict JSON'],
    ['a key twice', '{ "v": 1, "v": 1 }', 'the key "v" is in one object twice'],
    ['no v', { linux: [] }, 'not an object with "v": 1'],
    ['v 2', { v: 2 }, 'not an object with "v": 1'],
    ['an unknown key', { v: 1, freebsd: [] }, 'the key "freebsd" is not one of'],
    ['known not an object', { v: 1, known: [] }, 'known is not an object'],
    ['an unknown known key', { v: 1, known: { sunos: [] } }, 'the key known."sunos"'],
    ['a list that is not a list', { v: 1, linux: {} }, 'linux is not a list'],
    ['an item with another key', { v: 1, linux: [{ ...skip('u', 't'), why: 'x' }] }, 'linux item 1 is not { "check", "test", "reason" }'],
    ['a known item with test', { v: 1, known: { linux: [skip('u', 't')] } }, 'known.linux item 1 is not { "check", "line", "reason" }'],
    ['a blank check', { v: 1, linux: [skip(' ', 't')] }, 'linux item 1: a bad check'],
    ['a control in the test', { v: 1, linux: [skip('u', 'a\nb')] }, 'linux item 1: a bad test'],
    ['a line of stars', { v: 1, known: { linux: [known('u', ' * ')] } }, 'known.linux item 1: a bad line'],
    ['a short reason', { v: 1, linux: [skip('u', 't', 'short')] }, 'the reason must be 10 to 300 characters'],
    ['a long reason', { v: 1, linux: [skip('u', 't', 'x'.repeat(301))] }, 'the reason must be 10 to 300 characters'],
    ['a pair twice', { v: 1, linux: [skip('u', 't'), skip('u', 't', 'another reason here')] }, 'linux item 2: the pair is in the list twice'],
    ['501 items', { v: 1, linux: Array.from({ length: 501 }, (_, i) => skip('u', `t${i}`)) }, 'linux has more than 500 items'],
  ])('%s: an error naming it', (_, value, error) => {
    const repo = new Repo()
    repo.file(value)
    const found = m.platformAllowed(repo.dir, 'linux')
    expect(found.error).toContain(error)
    expect(found.error.startsWith('.saen/skips-by-platform.json: ')).toBe(true)
    expect(m.platformKnown(repo.dir, 'linux').error).toBe(found.error)
  })

  it('a pair once per list: the same pair under two platforms, and a tab inside a known line, are good', () => {
    const repo = new Repo()
    repo.file({ v: 1, linux: [skip('u', 't')], darwin: [skip('u', 't')], known: { linux: [known('u', 'FAIL\ta')] } })
    expect(m.platformAllowed(repo.dir, 'darwin').allowed).toHaveLength(1)
    expect(m.platformKnown(repo.dir, 'linux').known).toEqual([known('u', 'FAIL\ta')])
  })

  it('a link, a file over 256 KiB: an error', () => {
    const repo = new Repo()
    repo.write('target.json', { v: 1 })
    mkdirSync(join(repo.dir, '.saen'))
    symlinkSync('../target.json', join(repo.dir, FILE))
    repo.commit('a link')
    expect(m.platformAllowed(repo.dir, 'linux').error).toContain('it is a link at ')
    rmSync(join(repo.dir, FILE))
    repo.file(`{ "v": 1, "linux": [] }${' '.repeat(256 * 1024)}`)
    expect(m.platformAllowed(repo.dir, 'linux').error).toContain('it is over 256 KiB at ')
  })

  it('a file in error: refused under the 1.9.8 rules, a note under the 1.9.7 rules (skipsByPlatform)', () => {
    const repo = new Repo()
    repo.file('nope')
    const not = [{ check: 'u', test: 't' }]
    const old = m.skipsByPlatform({ top: repo.dir, commit: repo.git('rev-parse', 'HEAD'), epic: '12-x', not }, { rules198: () => false })
    expect(old).toEqual({ not, refused: null, lines: ['platform skips not read: .saen/skips-by-platform.json: not strict JSON at ' +
      `${repo.git('rev-parse', 'HEAD').slice(0, 12)}`] })
    const strict = m.skipsByPlatform({ top: repo.dir, commit: 'HEAD', epic: '12-x', not }, { rules198: () => true })
    expect(strict.refused).toMatch(/^\.saen\/skips-by-platform\.json: not strict JSON/)
    expect(m.skipsByPlatform({ top: repo.dir, commit: 'HEAD', epic: '12-x', not: [] }, { rules198: () => true }))
      .toEqual({ not: [], lines: [], refused: null }) // nothing to allow: the file is not read
  })
})
