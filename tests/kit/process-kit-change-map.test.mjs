/**
 * process-kit-change-map.test.mjs — story 111.1, DW-6 and the map half of DW-5: the store of the maps that say which
 * browser checks a change touches (change-map.mjs). Each test has a git repo and a state folder of its own.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync,
  statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const { SYSTEM, KEEP, saveMap, findMap } = await import(join(CORE, 'change-map.mjs'))
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']

class Lab {
  constructor() {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-change-map-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.source = join(this.dir, 'source')
    for (const dir of [this.top, join(this.source, 'sub')]) mkdirSync(dir, { recursive: true })
    writeFileSync(join(this.source, 'sub', 'map.json'), 'the map')
    this.git('init', '-q', '-b', 'main')
    this.clock = Date.parse('2026-12-14T00:00:00Z')
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.top, wall: () => (this.clock += 1000) }
    this.store = join(this.state, 'maps', SYSTEM.repo(this.top).repo)
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.top, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(r.stderr)
    return r.stdout.trim()
  }
  commit(path = 'app.js') {
    mkdirSync(dirname(join(this.top, path)), { recursive: true })
    writeFileSync(join(this.top, path), String(Math.random()))
    this.git('add', '-A')
    this.git('commit', '-q', '-m', path)
    return this.git('rev-parse', 'HEAD')
  }
  save(commit) {
    return saveMap(this.source, commit, this.system)
  }
  find(base, { head = base, maxCommits = 60, system = this.system } = {}) {
    return findMap({ top: this.top, base, head, maxCommits }, system)
  }
}

describe('DW-6: the map store', () => {
  it('keeps a copy of the folder, private, and the newest 5 of them', () => {
    const lab = new Lab()
    const commits = Array.from({ length: KEEP + 2 }, () => lab.commit())
    const saved = commits.map((commit) => lab.save(commit))
    expect(KEEP).toBe(5)
    expect(readdirSync(lab.store).sort()).toEqual(commits.slice(2).sort())
    const { dir } = saved.at(-1)
    expect(readFileSync(join(dir, 'sub', 'map.json'), 'utf8')).toBe('the map')
    expect([dir, join(dir, 'sub', 'map.json')].map((path) => statSync(path).mode & 0o777)).toEqual([0o700, 0o600])
    writeFileSync(join(lab.source, 'sub', 'map.json'), 'a newer one')
    lab.save(commits[2]) // saved again: it is the newest now, so the next save drops the one after it
    expect(readFileSync(join(lab.store, commits[2], 'sub', 'map.json'), 'utf8')).toBe('a newer one')
    lab.save(lab.commit())
    expect(existsSync(join(lab.store, commits[2]))).toBe(true)
    expect(existsSync(join(lab.store, commits[3]))).toBe(false)
  })

  it('takes the newest map whose commit is the base or an ancestor of it', () => {
    const lab = new Lab()
    const [one, two, base, after] = [lab.commit(), lab.commit(), lab.commit(), lab.commit()]
    for (const commit of [one, two, after]) lab.save(commit)
    expect(lab.find(base, { head: after })).toEqual({ dir: join(lab.store, two), commit: two, age: 2 })
    expect(lab.find(after)).toMatchObject({ commit: after, age: 0 })
    expect(lab.find(one)).toMatchObject({ commit: one, age: 0 })
  })

  it('refuses a link, another user\'s folder and a looser mode', () => {
    const lab = new Lab()
    const commit = lab.commit()
    lab.save(commit)
    const at = join(lab.store, commit)
    expect(lab.find(commit, { system: { ...lab.system, uid: lab.system.uid + 1 } }).why).toContain('another user')
    chmodSync(at, 0o755)
    expect(lab.find(commit).why).toContain('looser mode')
    chmodSync(at, 0o700)
    for (const path of [at, lab.store, join(lab.state, 'maps')]) {
      renameSync(path, join(lab.dir, 'moved'))
      symlinkSync(join(lab.dir, 'moved'), path)
      expect(lab.find(commit).why, path).toContain('symbolic link')
      expect(lab.save(commit).why, path).toContain('symbolic link')
      rmSync(path)
      renameSync(join(lab.dir, 'moved'), path)
    }
    symlinkSync('/etc/hosts', join(at, 'link'))
    expect(lab.find(commit).why).toContain('a link or a special file')
  })

  it('does not keep an empty map, one with a link in it or one over 64 MiB, and leaves the older one', () => {
    const lab = new Lab()
    const commit = lab.commit()
    lab.save(commit)
    const empty = join(lab.dir, 'empty')
    mkdirSync(empty)
    expect(saveMap(empty, commit, lab.system)).toEqual({ why: 'the run wrote no map' })
    symlinkSync('/etc/hosts', join(empty, 'link'))
    expect(saveMap(empty, commit, lab.system).why).toContain('a link or a special file')
    rmSync(join(empty, 'link'))
    writeFileSync(join(empty, 'big'), '')
    truncateSync(join(empty, 'big'), 64 * 1024 * 1024 + 1)
    expect(saveMap(empty, commit, lab.system).why).toContain('over 64 MiB')
    expect(saveMap(lab.source, 'HEAD', lab.system).why).toContain('not a full id')
    expect(readdirSync(lab.store)).toEqual([commit])
    expect(lab.find(commit)).toMatchObject({ commit })
  })
})

describe('DW-5: when there is no map to use, one line says why', () => {
  it('no map, and no map of this history', () => {
    const lab = new Lab()
    const base = lab.commit()
    expect(lab.find(base)).toEqual({ why: 'there is no map yet (a green full run saves one)' })
    lab.git('checkout', '-q', '-b', 'side')
    lab.save(lab.commit())
    expect(lab.find(base)).toEqual({ why: "no map's commit is in the history of the base" })
  })
  it('a map older than mapMaxCommits: commits of documents alone do not count, those of tests do', () => {
    const lab = new Lab()
    const commit = lab.commit()
    lab.save(commit)
    for (const path of ['docs/a.txt', 'docs/b/c.md', 'README.md', 'src/notes.md']) lab.commit(path)
    expect(lab.find(commit, { head: lab.commit('app.js'), maxCommits: 1 })).toMatchObject({ commit, age: 1 })
    const head = lab.commit('tests/app.test.js')
    const why = `the map of ${commit.slice(0, 12)} is 2 commits old (most: 1)`
    expect(lab.find(commit, { head, maxCommits: 1 })).toEqual({ why })
    expect(lab.find(commit, { head, maxCommits: 2 })).toMatchObject({ age: 2 })
  })
})
