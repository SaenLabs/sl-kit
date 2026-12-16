/**
 * process-kit-gate-list.test.mjs — story 112.22: the gate list of an epic (DW-1, DW-2).
 *
 * Each test makes a git repo in a temporary folder with an integration branch and a story merged into it, a change map
 * and a state folder of its own; the real gate-list.mjs runs.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync,
  writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'gate-list.mjs')
const EPIC = '12-x'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']

class Lab {
  constructor({ map = true } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-gate-list-')))
    scratch.push(this.dir)
    for (const name of ['repo', 'home', 'map']) mkdirSync(join(this.dir, name))
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.state, { mode: 0o700 })
    writeFileSync(join(this.dir, 'map', 'held-check'), 'app.js\n')
    this.write('.saen/process.json', JSON.stringify({ commands: { unitAll: 'true', keyChecks: 'npm run key',
      checksForChange: 'echo held-check', runChecks: 'true' } }))
    this.write('app.js', 'export const a = 1\n')
    this.write('app.test.js', "import './app.js'\n")
    this.write('e2e/one.spec.js', "go('/one')\n")
    this.write(`docs/epics/${EPIC}/stories/STORY-12.1-s.md`, '**Batch**: 1\n**Screens**: /one\n')
    this.write(`docs/epics/${EPIC}/stories/STORY-12.2-s.md`, '**Batch**: 1\n**Screens**: none\n')
    this.git('init', '-q', '-b', 'main')
    this.commit('base')
    this.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    this.env = { PATH: process.env.PATH, HOME: join(this.dir, 'home'), SAEN_STATE_DIR: this.state }
    if (map) {
      const saved = spawnSync(process.execPath, ['-e', `import(${JSON.stringify(join(CORE, 'change-map.mjs'))}).then((m) => m.saveMap(${
        JSON.stringify(join(this.dir, 'map'))}, ${JSON.stringify(this.git('rev-parse', 'HEAD'))}))`], { cwd: this.repo, env: this.env, encoding: 'utf8' })
      expect(saved.status, saved.stderr).toBe(0)
    }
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
  commit(message) {
    this.git('add', '-A')
    this.git('commit', '-q', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  merge(id, files) {
    this.git('checkout', '-q', '-B', `story/${id}-s`)
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    this.commit(`feat(${id}): change`)
    this.git('checkout', '-q', `feature/epic-${EPIC}`)
    this.git('merge', '-q', '--no-ff', '-m', `merge(${id}): story`, `story/${id}-s`)
    return this.git('rev-parse', 'HEAD')
  }
  run(...args) {
    const r = spawnSync(process.execPath, [SCRIPT, '--epic', EPIC, ...args], { cwd: this.repo, encoding: 'utf8',
      env: this.env, timeout: 90_000 })
    expect(r.error).toBeUndefined()
    return { ...r, text: r.stdout + r.stderr }
  }
}

describe('DW-1: the JSON list', () => {
  it('holds the touched files, the readers, the key checks and the screen groups', () => {
    const lab = new Lab()
    const commit = lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    const out = join(lab.dir, 'gate.json')
    const r = lab.run('--out', out)
    expect(r.status, r.text).toBe(0)
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({ commit, touched: ['app.js'],
      readers: { units: ['app.test.js'], checks: ['held-check'] }, keyChecks: 'npm run key',
      screenGroups: [{ story: '12.1', routes: ['/one'], checks: ['e2e/one.spec.js'] }], owed: [], unread: [], notChecked: false, rest: null })
  }, 90_000)

  it('a code file nothing reads goes under unread with its story route checks', () => {
    const lab = new Lab()
    lab.merge('12.1', { 'other.js': 'export {}\n' })
    const out = join(lab.dir, 'gate.json')
    expect(lab.run('--out', out).status).toBe(0)
    const list = JSON.parse(readFileSync(out, 'utf8'))
    expect(list.unread).toEqual([{ file: 'other.js', story: '12.1', checks: ['e2e/one.spec.js'] }])
    expect(list.readers.checks).toContain('e2e/one.spec.js')
  }, 90_000)

  it('is not checked when an unread file has no route check, also with no change map', () => {
    const lab = new Lab({ map: false })
    lab.merge('12.2', { 'other.js': 'export {}\n' })
    const r = lab.run('--out', join(lab.dir, 'gate.json'))
    expect(r.status, r.text).toBe(1)
    expect(r.stderr).toContain('not checked')
    expect(JSON.parse(readFileSync(join(lab.dir, 'gate.json'), 'utf8')).unread).toEqual([
      { file: 'other.js', story: '12.2', checks: [] }])
  }, 90_000)

  it('an unknown browser part is not checked, also when every unread file has a route check', () => {
    const lab = new Lab({ map: false })
    lab.merge('12.1', { 'other.js': 'export {}\n' })
    const out = join(lab.dir, 'gate.json')
    const r = lab.run('--out', out)
    expect(r.status, r.text).toBe(1)
    expect(r.stderr).toContain('browser checks not fully known')
    const list = JSON.parse(readFileSync(out, 'utf8'))
    expect([list.notChecked, typeof list.rest]).toEqual([true, 'string'])
  }, 90_000)

  it('an epic with no story merged: empty touched, said so, exit 0', () => {
    const r = new Lab().run()
    expect(r.status, r.text).toBe(0)
    expect(r.stdout).toContain('touched (0): no story is merged yet')
  })
})

describe('DW-2: the printed list and --out', () => {
  it('prints grouped lines with counts, and writes through a temporary name', () => {
    const lab = new Lab()
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.run()
    for (const line of ['touched (1):', 'unit readers (1):', 'check readers (1):', 'key checks: npm run key',
      'screen groups (1):', 'owed (0):', 'unread (0):']) expect(r.stdout).toContain(line)
    lab.run('--out', join(lab.dir, 'gate.json'))
    expect(readdirSync(lab.dir).filter((name) => name.endsWith('.tmp'))).toEqual([])
  }, 90_000)

  it('refuses a link at --out and writes nothing through it', () => {
    const lab = new Lab()
    const target = join(lab.dir, 'target.json')
    writeFileSync(target, 'keep')
    symlinkSync(target, join(lab.dir, 'link.json'))
    const r = lab.run('--out', join(lab.dir, 'link.json'))
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('is a link')
    expect(readFileSync(target, 'utf8')).toBe('keep')
    expect(existsSync(target)).toBe(true)
  })
})
