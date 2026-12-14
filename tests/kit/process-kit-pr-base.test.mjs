/**
 * process-kit-pr-base.test.mjs: story 111.10, the commit a PR's changes are counted from (pr-base.mjs, R15). Each test
 * has a git repo of its own; `origin` is a set of refs/remotes/origin/ refs, as a fetch leaves them.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const { SYSTEM, prBase } = await import(join(CORE, 'pr-base.mjs'))
const EPIC = '12-demo'
const OTHER = 'feature/epic-11-first'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']

/** main (origin/main), then the other epic's commit (origin/<OTHER>), then this epic's commit, which is HEAD. */
class Lab {
  constructor(settings) {
    this.top = realpathSync(mkdtempSync(join(tmpdir(), 'kit-pr-base-')))
    scratch.push(this.top)
    this.git('init', '-q', '-b', 'main')
    this.main = this.commit(settings === undefined ? { 'a.txt': 'a' } : { '.saen/process.json': settings })
    this.ref('refs/remotes/origin/main', this.main)
    this.git('switch', '-q', '-c', `feature/epic-${EPIC}`)
    this.other = this.commit({ 'b.txt': 'b' })
    this.ref(`refs/remotes/origin/${OTHER}`, this.other)
    this.head = this.commit({ 'c.txt': 'c' })
    this.asked = [] // every word git got
    this.system = { ...SYSTEM, git: (top, args) => (this.asked.push(...args), SYSTEM.git(top, args)) }
  }
  git(...args) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')))
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.top, encoding: 'utf8', env })
    if (r.status !== 0) throw new Error(r.stderr)
    return r.stdout.trim()
  }
  ref(name, commit) {
    this.git('update-ref', name, commit)
  }
  commit(files) {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(this.top, path)), { recursive: true })
      writeFileSync(join(this.top, path), text)
    }
    this.git('add', '-A')
    this.git('commit', '-q', '-m', 'one')
    return this.git('rev-parse', 'HEAD')
  }
  base(asked, more = {}) {
    return prBase({ top: this.top, head: this.head, asked, epic: EPIC, ...more }, this.system)
  }
  refused(asked, reason, more) {
    const got = this.base(asked, more)
    expect([got.commit, got.how]).toEqual([this.main, 'default'])
    expect(got.why).toContain(reason)
  }
}

describe('DW-1: the base that counts', () => {
  it('another epic\'s integration branch on origin, an ancestor of the head', () => {
    const lab = new Lab()
    expect(lab.base(OTHER)).toEqual({ commit: lab.other, how: 'given', why: null })
  })
  it('no base asked for, or the default branch by its name: the default branch, and nothing to say', () => {
    const lab = new Lab()
    for (const asked of [undefined, null, 'main']) {
      expect(lab.base(asked)).toEqual({ commit: lab.main, how: 'default', why: null })
    }
  })
  it('the default is the merge base, also when the default branch went on', () => {
    const lab = new Lab()
    lab.git('switch', '-q', 'main')
    lab.ref('refs/remotes/origin/main', lab.commit({ 'd.txt': 'd' }))
    expect(lab.base(undefined).commit).toBe(lab.main)
  })
  it('integrationBranch is the default branch\'s, never the work tree\'s or the head\'s', () => {
    const lab = new Lab(JSON.stringify({ integrationBranch: 'epics/{NN}/{slug}' }))
    lab.head = lab.commit({ '.saen/process.json': JSON.stringify({ integrationBranch: 'feature/epic-{NN}-{slug}' }) })
    lab.refused(OTHER, "it is not another epic's integration branch")
    lab.ref('refs/remotes/origin/epics/11/first', lab.other)
    expect(lab.base('epics/11/first')).toEqual({ commit: lab.other, how: 'given', why: null })
  })
  it('settings that cannot be read, or a pattern with no {NN}: the default branch', () => {
    new Lab('{').refused(OTHER, "the default branch's settings cannot be read")
    new Lab('{"integrationBranch":"epics"}').refused(OTHER, 'holds no {NN}')
    new Lab('{"integrationBranch":7}').refused(OTHER, 'holds no {NN}')
  })
})

describe('DW-1: a base that is not taken', () => {
  it('a name that is no plain branch name never reaches git', () => {
    const lab = new Lab()
    for (const asked of ['--upload-pack=x', '-d', `${OTHER}\n`, `${OTHER}\u0000`, `${OTHER}\u001b[2J`, `${OTHER}^`,
      `${OTHER}~1`, 'feature/epic-11-*', 'feature/epic-11-a..b', `main:${OTHER}`, '@{-1}', '', ' ', 'x'.repeat(201),
      7, ['one'], {}]) {
      lab.asked.length = 0
      lab.refused(asked, 'it is not a plain branch name')
      expect(lab.asked.filter((word) => word !== '' && String(asked).trim().length > 1 && word.includes(String(asked))))
        .toEqual([])
      // eslint-disable-next-line no-control-regex
      expect(lab.base(asked).why).not.toMatch(/[\u0000-\u001f]/)
    }
  })
  it('this epic\'s own branch, a branch of no epic, or one that only holds the pattern', () => {
    const lab = new Lab()
    for (const name of [`feature/epic-${EPIC}`, 'feature/epic-012-other', 'story/11.1-x', `x/${OTHER}`, `${OTHER}/x`]) {
      lab.ref(`refs/remotes/kept/${name}`, lab.other)
    }
    lab.ref(`refs/remotes/origin/feature/epic-${EPIC}`, lab.other)
    lab.ref('refs/remotes/origin/feature/epic-012-other', lab.other)
    lab.ref('refs/remotes/origin/story/11.1-x', lab.other)
    lab.refused(`feature/epic-${EPIC}`, "it is this epic's own integration branch")
    lab.refused('feature/epic-012-other', "it is this epic's own integration branch")
    for (const asked of ['story/11.1-x', `x/${OTHER}`, `${OTHER}/x`, `origin/${OTHER}`, `refs/heads/${OTHER}`]) {
      lab.refused(asked, "it is not another epic's integration branch")
    }
    lab.refused(OTHER, 'has no number', { epic: 'demo' })
  })
  it('a tag, a local branch or a ref that only looks like origin\'s is never taken for it', () => {
    const lab = new Lab()
    lab.git('update-ref', '-d', `refs/remotes/origin/${OTHER}`) // deleted on origin, and pruned here
    for (const name of [`refs/tags/${OTHER}`, `refs/heads/${OTHER}`, `refs/tags/origin/${OTHER}`,
      `refs/heads/origin/${OTHER}`, `refs/tags/refs/remotes/origin/${OTHER}`,
      `refs/heads/refs/remotes/origin/${OTHER}`, `refs/remotes/fork/${OTHER}`]) lab.ref(name, lab.head)
    lab.refused(OTHER, `origin/${OTHER} is not in this repo: fetch it`)
  })
  it('a local branch or tag of the same name does not change origin\'s commit', () => {
    const lab = new Lab()
    lab.ref(`refs/heads/${OTHER}`, lab.head)
    lab.ref(`refs/tags/${OTHER}`, lab.head)
    expect(lab.base(OTHER).commit).toBe(lab.other)
  })
  it('a symbolic ref, or a commit that is no ancestor of the head', () => {
    const lab = new Lab()
    lab.git('symbolic-ref', 'refs/remotes/origin/feature/epic-10-link', `refs/heads/feature/epic-${EPIC}`)
    lab.refused('feature/epic-10-link', 'is a symbolic ref')
    lab.git('switch', '-q', '-c', 'side', lab.other)
    lab.ref(`refs/remotes/origin/${OTHER}`, lab.commit({ 'later.txt': 'x' }))
    lab.refused(OTHER, 'is not an ancestor of the head: merge it in first')
  })
})

describe('DW-1: when git cannot answer', () => {
  it('no default branch, no merge base or no such head: no commit, and no throw', () => {
    const lab = new Lab()
    expect(lab.base(OTHER, { head: '--all' })).toMatchObject({ commit: null, how: 'default' })
    expect(lab.base(undefined, { head: 'f'.repeat(40) })).toEqual({ commit: null, how: 'default', why: null })
    const broken = { git: () => { throw new Error('no git') } }
    expect(prBase({ top: lab.top, head: lab.head, asked: undefined, epic: EPIC }, broken))
      .toEqual({ commit: null, how: 'default', why: null })
    lab.git('switch', '-q', '--orphan', 'alone')
    lab.head = lab.commit({ 'z.txt': 'z' })
    expect(lab.base(undefined)).toEqual({ commit: null, how: 'default', why: null })
    lab.git('update-ref', '-d', 'refs/remotes/origin/main')
    lab.git('update-ref', '-d', 'refs/heads/main')
    expect(lab.base(OTHER)).toMatchObject({ commit: null, how: 'default' })
  })
})
