/**
 * process-kit-merge-no-map.test.mjs — story 119.16 DW-4, DW-5: a story merge on a machine whose map store holds no map
 * at all owes its browser checks to the batch check, exits 0 and leaves no failure row; the batch check counts those
 * merges and never reports the browser checks as passed.
 *
 * Each test makes a git repo in a temporary folder with an integration branch, story branches merged into it, stand-in
 * commands and a state folder of its own (SAEN_STATE_DIR); the real merge-check.mjs, merge-story.mjs, batch-check.mjs
 * and failure-log.mjs run with node and SAEN_BROKER=off.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { childEnv } from '../setup/no-real-home.mjs'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const { SYSTEM } = await import(join(CORE, 'merge-check.mjs'))
const { read, chained, storeName } = await import(join(CORE, 'check-records.mjs'))
const { readOwed } = await import(join(CORE, 'owed.mjs'))
const { saveMap } = await import(join(CORE, 'change-map.mjs'))
const { openState } = await import(join(CORE, 'run-ledger.mjs'))
const { isEvent, LOG_SUFFIX, NO_MAP } = await import(join(CORE, 'merge-no-map.mjs'))
const EPIC = '12-x'
const MAIN = `feature/epic-${EPIC}`
const NO_MAP_LINE = 'readers: no map on this machine: the browser checks are owed to the batch check'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

class Lab {
  /** map: save a map of the base; settings: more of .saen/process.json. */
  constructor({ map = false, settings = {} } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-merge-no-map-')))
    scratch.push(this.dir)
    for (const name of ['repo', 'home', 'map', 'out', 'tmp']) mkdirSync(join(this.dir, name), { recursive: true })
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.state, { mode: 0o700 })
    writeFileSync(join(this.dir, 'map', 'held-check'), 'app.js\n')
    this.write('.saen/process.json', JSON.stringify({ ...settings, commands: {
      unitAll: 'echo units ran', checksForChange: 'echo held-check', runChecks: 'cat "$SAEN_FILES"; echo checks ran' } }))
    this.write('app.js', 'export const a = 1\n')
    this.write('app.test.js', "import './app.js'\n")
    this.write('e2e/one.spec.js', "go('/one')\n")
    this.write('e2e/two.spec.js', "go('/two')\n")
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    for (const [id, route] of [['12.1', '/one'], ['12.2', '/two'], ['12.3', 'none']]) {
      this.write(`docs/epics/${EPIC}/stories/STORY-${id}-s.md`, `# Story ${id}\n\n**Batch**: 1\n**Screens**: ${route}\n`)
    }
    this.env = { PATH: process.env.PATH, HOME: join(this.dir, 'home'), TMPDIR: join(this.dir, 'tmp'), LC_ALL: 'C',
      SAEN_STATE_DIR: this.state, SAEN_BROKER: 'off', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'kit',
      GIT_COMMITTER_NAME: 'kit', GIT_AUTHOR_EMAIL: 'kit@example.invalid', GIT_COMMITTER_EMAIL: 'kit@example.invalid' }
    this.git('init', '-q', '-b', 'main')
    this.base = this.commit('base')
    this.git('checkout', '-q', '-b', MAIN)
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo }
    if (map) expect(saveMap(join(this.dir, 'map'), this.base, this.system)).toHaveProperty('dir')
  }
  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }
  git(...args) {
    const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
      { cwd: this.repo, encoding: 'utf8', env: childEnv(this.env) })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  commit(message) {
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  branch(id, files) {
    this.git('checkout', '-q', '-b', `story/${id}-s`, MAIN)
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    this.commit(`feat(${id}): change`)
    this.git('checkout', '-q', MAIN)
  }
  merge(id, files) {
    this.branch(id, files)
    this.git('merge', '-q', '--no-ff', '-m', `merge(${id}): story`, `story/${id}-s`)
    return this.git('rev-parse', 'HEAD')
  }
  node(script, args) {
    const r = spawnSync(process.execPath, [join(CORE, script), ...args], { cwd: this.repo, encoding: 'utf8', timeout: 90_000,
      env: childEnv(this.env) })
    expect(r.error).toBeUndefined()
    return { ...r, text: r.stdout + r.stderr }
  }
  readers = (id) => this.node('merge-check.mjs', ['readers', '--epic', EPIC, '--story', id])
  clear = () => this.node('merge-check.mjs', ['clear', '--epic', EPIC])
  failures = () => this.node('failure-log.mjs', ['list', '--epic', EPIC])
  summary = (id) => read({ kind: 'merge-readers', story: id }, this.system).findLast((one) => one.what === 'merge-readers summary')
  events = () => chained(openState(this.system), storeName(this.system, LOG_SUFFIX), isEvent).map((one) => one.record)
  /** Removes the owed lines of the epic from the state folder. */
  dropOwed() {
    const folder = join(this.state, 'check-records')
    for (const name of readdirSync(folder).filter((one) => one.includes(`.owed-${EPIC}.`))) rmSync(join(folder, name))
  }
}

describe('DW-4: readers with no map on this machine', () => {
  it('prints the no-map line, writes the OWED line, an exit 0 summary and a no-map event, and exits 0', () => {
    const lab = new Lab()
    const merge = lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.readers('12.1')
    expect(r.status, r.text).toBe(0)
    expect(r.stdout).toContain(`merge-readers: 12.1: ${NO_MAP_LINE}\n`)
    expect(r.stdout).not.toContain('passed')
    const record = lab.summary('12.1')
    expect(record).toMatchObject({ commit: merge, exit: 0, reason: NO_MAP, story: '12.1', epic: EPIC, clean: true,
      signal: null, ranS: 0, lease: null })
    expect(record).not.toHaveProperty('result')
    expect(record.files.map((one) => one.path)).toEqual(['app.js'])
    expect(readOwed({ epic: EPIC }, lab.system)).toMatchObject([{ commit: merge, checks: ['FULL'],
      reason: 'there is no map yet (a green full run saves one)' }])
    expect(lab.events()).toMatchObject([{ kind: 'merge-log', event: 'no-map', epic: EPIC, story: '12.1', commit: merge }])
  }, 90_000)

  it('failure-log.mjs list holds no row for it; the 1.9.7 not-checked merge (an unread file) still has one', () => {
    const lab = new Lab()
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    expect(lab.readers('12.1').status).toBe(0)
    const none = lab.failures()
    expect(none.status, none.text).toBe(0)
    expect(none.stdout).not.toMatch(/12\.1/)
    lab.merge('12.3', { 'config.yml': 'a: 1\n' }) // no check reads it, no route: not checked, as 1.9.7
    const owed = lab.readers('12.3')
    expect(owed.status, owed.text).toBe(3)
    expect(owed.stdout).not.toContain(NO_MAP_LINE)
    expect(owed.text).toContain('not checked (owed): config.yml')
    expect(lab.failures().stdout).toMatch(/12\.3/)
  }, 90_000)

  it('clear exits 0 only because the OWED line exists', () => {
    const lab = new Lab()
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    expect(lab.readers('12.1').status).toBe(0)
    const cleared = lab.clear()
    expect(cleared.status, cleared.text).toBe(0)
    lab.dropOwed()
    const blocked = lab.clear()
    expect(blocked.status, blocked.text).toBe(1)
    expect(blocked.stderr).toContain('12.1: not checked, and no OWED line covers it')
  }, 90_000)

  it('a red set with no map: red, never the no-map line', () => {
    const lab = new Lab()
    lab.write('.saen/process.json', JSON.stringify({ commands: { unitAll: 'echo units ran', checksForChange: 'echo held-check',
      runChecks: 'echo red; exit 1' } }))
    lab.commit('red checks')
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.readers('12.1')
    expect(r.status, r.text).toBe(1)
    expect(r.stdout).not.toContain(NO_MAP_LINE)
    expect(lab.events()).toEqual([])
  }, 90_000)

  it('B-3: a map of this repo older than mapMaxCommits: the 1.9.7 "not checked" rule (exit 3), not the no-map line', () => {
    const lab = new Lab({ map: true, settings: { batchCheck: { mapMaxCommits: 1 } } })
    lab.write('lib.js', 'export {}\n')
    lab.commit('code since the map')
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.readers('12.1')
    expect(r.status, r.text).toBe(3)
    expect(r.text).toContain('commits old (most: 1)')
    expect(r.stdout).not.toContain(NO_MAP_LINE)
    expect(lab.summary('12.1')).toMatchObject({ exit: 1, result: 'not-checked' })
    expect(lab.events()).toEqual([])
  }, 90_000)
})

describe('DW-4: merge-story with no map on this machine', () => {
  const reply = (lab, id, path) => {
    const tip = lab.git('rev-parse', `story/${id}-s`)
    const file = join(lab.dir, `reply-${id}`)
    writeFileSync(file, `STATUS: done\nCOMMIT: ${tip}\nFILES: ${path}\nCHECKS: none\nOPEN: none\n`)
    return file
  }

  it('B-6: the map store deleted before the merge: exit 0, the no-map line last, a no-map event, no failure row', () => {
    const lab = new Lab({ map: true })
    rmSync(join(lab.state, 'maps'), { recursive: true, force: true })
    lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.node('merge-story.mjs', ['--epic', EPIC, '--story', '12.1', '--reply', reply(lab, '12.1', 'app.js')])
    expect(r.status, r.text).toBe(0)
    expect(r.stdout).toContain('merge-story: 12.1: readers: ok\n')
    expect(r.stdout).toContain('merge-story: 12.1: done\n')
    expect(r.stdout.trimEnd().split('\n').at(-1)).toBe('merged 12.1: readers owed to the batch check (no map on this machine)')
    expect(lab.events()).toMatchObject([{ event: 'no-map', story: '12.1' }])
    expect(lab.failures().stdout).not.toMatch(/12\.1/)
  }, 120_000)

  it('a merge with a map: no such last line', () => {
    const lab = new Lab({ map: true })
    lab.branch('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.node('merge-story.mjs', ['--epic', EPIC, '--story', '12.1', '--reply', reply(lab, '12.1', 'app.js')])
    expect(r.status, r.text).toBe(0)
    expect(r.stdout.trimEnd().split('\n').at(-1)).toBe('merge-story: 12.1: done')
  }, 120_000)
})

describe('DW-5: the batch check counts the no-map merges and owes, never passes, the browser checks', () => {
  it('B-6: names the count at the end; its screens part writes the OWED line and never says passed', () => {
    const lab = new Lab()
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    expect(lab.readers('12.1').status).toBe(0)
    lab.merge('12.2', { 'app.js': 'export const a = 3\n' })
    expect(lab.readers('12.2').status).toBe(0)
    const head = lab.git('rev-parse', 'HEAD')
    const before = readOwed({ epic: EPIC }, lab.system).length
    const r = lab.node('batch-check.mjs', ['--epic', EPIC, '--base', lab.base])
    expect(r.status, r.text).toBe(0)
    expect(r.stdout).toContain('batch-check: no map on this machine at 2 story merges of this batch\n')
    expect(r.stdout).toContain('screens: no check here; every other browser check is owed to the full run at the PR ' +
      '(there is no map yet (a green full run saves one))')
    expect(r.stdout).not.toMatch(/screens: passed/)
    const owed = readOwed({ epic: EPIC }, lab.system)
    expect(owed).toHaveLength(before + 1) // the batch check's own OWED line, at its commit
    expect(owed.at(-1)).toMatchObject({ commit: head, checks: ['FULL'] })
  }, 120_000)

  it('no no-map merge in the batch: no count line', () => {
    const lab = new Lab()
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    expect(lab.readers('12.1').status).toBe(0)
    const later = lab.git('rev-parse', 'HEAD')
    lab.merge('12.2', { 'other.md': 'docs\n' })
    const r = lab.node('batch-check.mjs', ['--epic', EPIC, '--base', later])
    expect(r.stdout, r.text).not.toContain('no map on this machine at')
  }, 120_000)
})
