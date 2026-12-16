/**
 * process-kit-batch-records.test.mjs — story 111.1: the store of the batch check's lines, the parts a repo's commands
 * set, and what counts as green (batch-records.mjs). Each test has a git repo and a state folder of its own.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const M = await import(join(CORE, 'batch-records.mjs'))
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
function lab(commands = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-batch-records-')))
  scratch.push(dir)
  const [repo, state] = [join(dir, 'repo'), join(dir, 'state')]
  mkdirSync(join(repo, '.saen'), { recursive: true })
  mkdirSync(state, { mode: 0o700 })
  writeFileSync(join(repo, '.saen', 'process.json'), JSON.stringify({ commands }))
  const git = (...args) => spawnSync('git', [...IDENTITY, ...args], { cwd: repo, encoding: 'utf8' }).stdout.trim()
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  const system = { ...M.SYSTEM, stateDir: () => state, cwd: () => repo }
  const file = join(state, 'check-records', `${M.SYSTEM.repo(repo).repo}.batches.jsonl`)
  return { repo, state, git, system, file, head: git('rev-parse', 'HEAD') }
}
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const line = (more = {}) => ({
  v: 1, time: '2026-12-14T00:00:00.000Z', epic: '12-x', commit: A, base: B, part: 'units', clean: true, exit: 0,
  signal: null, ranS: 3, command: 'c'.repeat(64), checks: null, scope: 'full', ...more,
})
const screens = (more = {}) => line({ part: 'screens', checks: 2, scope: 'names', ...more })
const sha256 = (text) => createHash('sha256').update(text).digest('hex')

describe('R108: the store 1.8.7 reads keeps its keys; owed goes to a second store', () => {
  it('a 1.8.7 reader reads the shared store after 1.9.0 wrote a screens line with owed; 1.9.0 reads owed back', async () => {
    const { system, file, state } = lab()
    const old = realpathSync(mkdtempSync(join(tmpdir(), 'kit-batch-records-old-')))
    scratch.push(old)
    cpSync(CORE, old, { recursive: true })
    for (const name of ['batch-records.mjs', 'check-records.mjs']) {
      // The 1.8.7 file (13e4d49), committed as a fixture: CI checks out one commit, so git history is not there.
      writeFileSync(join(old, name), readFileSync(join(CORE, '..', '..', '..', 'tests', 'fixtures', 'kit-1.8.7', name), 'utf8'))
    }
    const before = await import(pathToFileURL(join(old, 'batch-records.mjs')).href)
    M.appendPart(line(), system)
    M.appendPart(screens({ owed: 1 }), system)
    M.appendPart(screens({ owed: 0, commit: B }), system)
    const oldSystem = { ...before.SYSTEM, stateDir: () => state, cwd: system.cwd }
    expect(before.readBatches({}, oldSystem)).toEqual([line(), screens(), screens({ commit: B })])
    expect(readFileSync(file, 'utf8')).not.toContain('owed')
    expect(M.readBatches({}, system)).toEqual([line(), screens({ owed: 1 }), screens({ owed: 0, commit: B })])
  })
})

describe('DW-3: the store', () => {
  it('a line has exactly the keys of the contract, chained, in a private file of its own', () => {
    const { system, file } = lab()
    expect(M.readBatches({}, system)).toEqual([])
    const first = M.appendPart(line(), system)
    M.appendPart(screens(), system)
    const stored = readFileSync(file, 'utf8').trimEnd().split('\n')
    expect(Object.keys(JSON.parse(stored[0]))).toEqual(['v', 'time', 'epic', 'commit', 'base', 'part', 'clean', 'exit',
      'signal', 'ranS', 'command', 'checks', 'scope', 'prev'])
    expect(JSON.parse(stored[0]).prev).toBe('0'.repeat(64))
    expect(JSON.parse(stored[1]).prev).toBe(first)
    expect(first).toBe(sha256(stored[0]))
    expect(statSync(file).mode & 0o777).toBe(0o600)
    expect(M.readBatches({ epic: '12-x', commit: A }, system)).toEqual([line(), screens()])
    expect(M.readBatches({ commit: B }, system)).toEqual([])
  })

  it.each([
    ['a key too many', { more: 1 }], ['a short commit', { commit: 'abc' }], ['another part', { part: 'lint' }],
    ['clean as text', { clean: 'yes' }], ['an exit of null', { exit: null }], ['another scope', { scope: 'all' }],
    ['units with a count', { checks: 2 }], ['units with scope names', { scope: 'names' }],
    ['a signal of another shape', { signal: 'INT' }], ['a time under 0', { ranS: -1 }],
  ])('%s is not written', (_what, more) => {
    const { system } = lab()
    expect(() => M.appendPart(line(more), system)).toThrow('not of the batch record shape')
    const { ranS, ...without } = line()
    expect(M.isBatchLine(without)).toBe(false)
  })

  it('a changed line and a looser file make the reader throw', () => {
    const { system, file } = lab()
    M.appendPart(line({ exit: 1 }), system)
    M.appendPart(screens(), system)
    const text = readFileSync(file, 'utf8')
    writeFileSync(file, text.replace('"exit":1', '"exit":0'))
    expect(() => M.readBatches({}, system)).toThrow('chain is broken')
    writeFileSync(file, text)
    chmodSync(file, 0o644)
    expect(() => M.readBatches({}, system)).toThrow('looser mode')
  })
})

describe('what is green', () => {
  const ALL = ['units', 'units-shared', 'screens']
  const shared = line({ part: 'units-shared' })
  const green = [line(), shared, screens()]
  it('the newest line of every part that is set, on the same commit', () => {
    expect(M.batchState(green, A, ALL).green).toBe(true)
    expect(M.batchState([line({ exit: 1 }), ...green], A, ALL).green).toBe(true)
    expect(M.batchState([...green, line({ exit: 1 })], A, ALL)).toMatchObject({ green: false,
      parts: [{ part: 'units', state: 'red', why: 'exit 1' }, { state: 'green' }, { state: 'green' }] })
    expect(M.batchState([line(), screens()], A, ALL).parts[1]).toMatchObject({ state: 'missing', line: null })
    expect(M.batchState(green, B, ALL).green).toBe(false)
    expect(M.batchState(green, A, []).green, 'no part is set').toBe(false)
  })
  it.each([
    ['a signal', { signal: 'SIGINT' }], ['a tree not clean', { clean: false }], ['no check ran', { checks: 0 }],
  ])('%s is red', (_what, more) => {
    expect(M.batchState([line(), shared, screens(more)], A, ALL).green).toBe(false)
  })
  it('no named check beside the key checks is green', () => {
    expect(M.batchState([screens({ checks: 0, scope: 'shared' })], A, ['screens']).green).toBe(true)
  })
})

describe('the commands at a commit', () => {
  const SET = { unitAll: 'u', unitShared: 's', keyChecks: 'k', checksForChange: 'c', runChecks: 'r' }
  it('gives the five commands, the parts they set and the hash of each', () => {
    const { repo, head, system } = lab(SET)
    writeFileSync(join(repo, '.saen', 'process.json'), '{}') // the work tree is not read
    const { ok, commands } = M.commandsAt(repo, head, system)
    expect([ok, commands]).toEqual([true, SET])
    expect(M.partsOf(commands)).toEqual(['units', 'units-shared', 'screens'])
    expect(M.commandHash('units', commands)).toBe(sha256('u'))
    expect(M.commandHash('units-shared', commands)).toBe(sha256('s'))
    expect(M.commandHash('screens', commands)).toBe(sha256('c\0r\0k'))
  })
  it('a command that is missing or blank sets no part; without unitAll there is none', () => {
    const none = lab({ unitAll: 'u', checksForChange: ' ', runChecks: '' })
    expect(M.partsOf(M.commandsAt(none.repo, none.head, none.system).commands)).toEqual(['units'])
    const old = lab({ checksForChange: 'c', runChecks: 'r' })
    expect(M.partsOf(M.commandsAt(old.repo, old.head, old.system).commands)).toEqual([])
  })
  it.each([
    ['runChecks', { checksForChange: 'c' }], ['checksForChange', { runChecks: 'r' }],
    ['runChecks', { checksForChange: 'c', runChecks: 7 }], ['runChecks', { checksForChange: 'c', runChecks: 'r {port}' }],
  ])('commands.%s missing or bad is an error that names it: %j', (key, commands) => {
    const { repo, head, system } = lab({ unitAll: 'u', ...commands })
    const { ok, errors } = M.commandsAt(repo, head, system)
    expect(ok).toBe(false)
    expect(errors.join()).toContain(`commands.${key}:`)
  })
})
