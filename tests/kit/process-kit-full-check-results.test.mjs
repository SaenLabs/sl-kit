/**
 * process-kit-full-check-results.test.mjs — story 111.8: what a full run leaves for the steps after it
 * (full-check-results.mjs). Each test has a git repo and a state folder of its own.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const results = await import(join(CORE, 'full-check-results.mjs'))
const { SYSTEM, MAX_NAMES, MAX_NAME, isFailList, saveList, readList } = results
const EPIC = '12-x'
const COMMIT = 'a'.repeat(40)
const RUN = 'w000000000000-20261214T000000000-00000000'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

class Store {
  constructor() {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-full-results-')))
    scratch.push(this.dir)
    this.top = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.top)
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: this.top })
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.top, wall: () => Date.parse('2026-12-14') }
    this.file = join(this.state, 'check-records', `${SYSTEM.repo(this.top).repo}.fullfails.jsonl`)
  }
  save(more = {}) {
    const entry = { epic: EPIC, commit: COMMIT, run: RUN, record: sha256('one'), complete: true,
      checks: ['b', 'a', 'b'], failureList: sha256('cat list') }
    return saveList({ ...entry, ...more }, this.system)
  }
  read(record = sha256('one'), epic = EPIC) {
    return readList({ epic, record }, this.system)
  }
}

describe('R11: the saved list', () => {
  it('keeps every name once, sorted, in a chained store of the check records\' modes', () => {
    const store = new Store()
    expect(store.read()).toBe(null)
    const line = store.save()
    expect(line).toEqual({ v: 1, time: '2026-12-14T00:00:00.000Z', epic: EPIC, commit: COMMIT, run: RUN,
      record: sha256('one'), complete: true, checks: ['a', 'b'], failureList: sha256('cat list') })
    expect(store.read()).toEqual(line)
    store.save({ record: sha256('two'), checks: ['c'] })
    const [first, second] = readFileSync(store.file, 'utf8').trim().split('\n')
    expect(JSON.parse(first)).toEqual({ ...line, prev: '0'.repeat(64) })
    expect(JSON.parse(second).prev).toBe(sha256(first))
    expect(statSync(store.file).mode & 0o777).toBe(0o600)
  })

  it('gives the newest line of that epic and that full run, and null for another', () => {
    const store = new Store()
    store.save({ complete: false })
    store.save({ checks: ['z'] })
    expect(store.read()).toMatchObject({ complete: true, checks: ['z'] })
    expect(store.read(sha256('two'))).toBe(null)
    expect(store.read(sha256('one'), '13-y')).toBe(null)
  })

  it('a list that does not fit is saved with complete false and no names, never cut', () => {
    const store = new Store()
    const names = (n, length) => Array.from({ length: n }, (_, at) => String(at).padStart(length, '0'))
    const full = names(MAX_NAMES, 10)
    expect(store.save({ checks: full })).toMatchObject({ complete: true, checks: full })
    expect(store.save({ checks: names(1, MAX_NAME) }).complete).toBe(true)
    for (const checks of [names(MAX_NAMES + 1, 10), names(1, MAX_NAME + 1), names(MAX_NAMES, 300)]) {
      expect(store.save({ checks })).toMatchObject({ complete: false, checks: [] })
      expect(store.read()).toMatchObject({ complete: false, checks: [] })
    }
  })

  it('an empty list is never complete, and a wrong entry is not saved', () => {
    const store = new Store()
    expect(store.save({ checks: [] })).toMatchObject({ complete: false, checks: [] })
    const wrong = [{ epic: '../x' }, { commit: 'HEAD' }, { run: 'x' }, { record: null }, { checks: [' '] },
      { checks: [7] }, { failureList: 'cat list' }]
    for (const more of wrong) expect(() => store.save(more), JSON.stringify(more)).toThrow('not of the saved shape')
    expect(isFailList({ ...store.read(), complete: true })).toBe(false)
    expect(isFailList({ ...store.read(), more: 1 })).toBe(false)
  })

  it('a store that was changed by hand, or has a looser mode, throws', () => {
    const store = new Store()
    store.save({ complete: false })
    store.save()
    const text = readFileSync(store.file, 'utf8')
    writeFileSync(store.file, text.replace('"complete":false', '"complete":true'))
    expect(() => store.read()).toThrow('chain is broken')
    writeFileSync(store.file, text)
    expect(store.read().complete).toBe(true)
    chmodSync(store.file, 0o644)
    expect(() => store.read()).toThrow()
  })
})
