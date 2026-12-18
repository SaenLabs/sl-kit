/**
 * process-kit-one-matcher.test.mjs — story 115.2: one unit matcher for every gate that reads the batch records. A batch
 * line holds only the sha256 of the text it ran; batch-records.mjs lineWhy finds that text in the line's commit and
 * asks unit-match.mjs widerWhy (WIDER LISTS) whether it only widens the default branch's stack list.
 *
 * The attacks on a widened list: a stack dropped, a word added that is no stack or no stack of the commit's
 * broker.stacks.names, the list's flag changed, any other word changed, a stack twice, and a default branch with no
 * pool (exact match only). Every module is imported as a namespace, so the file loads on a kit before the story and
 * the cases fail there instead.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const KIT = join(__dirname, '..', '..', 'kit')
const CORE = join(KIT, 'core', '.saen')
const matcher = await import(join(CORE, 'unit-match.mjs'))
const records = await import(join(CORE, 'batch-records.mjs'))
const links = await import(join(CORE, 'chain-links.mjs'))

const ENV = { PATH: process.env.PATH ?? '', LC_ALL: 'C', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
const EPIC = '12-x'
const BASE = 'npm test -- --stacks=t1,t2'
const POOL = ['t1', 't2', 't3']
const FIVE = ['t1', 't2', 't3', 't4', 't5']
const OTHER = 'ran other commands than the default branch sets'
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const wider = (text, { pool = POOL, names = FIVE, base = BASE } = {}) => matcher.widerWhy(base, text, pool, names)

describe('DW-1: unit-match.mjs widerWhy, a list that only adds stacks', () => {
  it('counts the same text, and a list with every default stack plus stacks of the commit', () => {
    expect(wider(BASE)).toBe(null)
    expect(wider('npm test -- --stacks=t1,t2,t4')).toBe(null)
    expect(wider('npm test -- --stacks=t1,t2,t3,t4,t5')).toBe(null)
    expect(wider('npm test -- --stacks=t4,t2,t1')).toBe(null)
    expect(wider('run t1,t2,t3', { base: 'run t1,t2' })).toBe(null) // a list with no `<name>=` before it
  })

  it('refuses a list that drops a stack, and names it', () => {
    expect(wider('npm test -- --stacks=t1')).toBe('its stack list drops t2')
    expect(wider('npm test -- --stacks=t1,t4')).toBe('its stack list drops t2')
    expect(wider('npm test -- --stacks=t3,t4')).toBe('its stack list drops t1,t2')
  })

  it('refuses an added word that is no stack name, or not one of the commit\'s broker.stacks.names', () => {
    const adds = (what) => `its stack list adds ${what}, not a stack name in broker.stacks.names on its commit`
    expect(wider('npm test -- --stacks=t1,t2,a.test.mjs')).toBe(adds('"a.test.mjs"'))
    expect(wider('npm test -- --stacks=t1,t2,t9')).toBe(adds('"t9"'))
    expect(wider('npm test -- --stacks=t1,t2,t4', { names: POOL })).toBe(adds('"t4"'))
    expect(wider('npm test -- --stacks=t1,t2,t4', { names: [] })).toBe(adds('"t4"'))
    expect(wider('npm test -- --stacks=t1,t2,-x', { names: [...FIVE, '-x'] })).toBe(adds('"-x"')) // the shape too
    expect(wider('npm test -- --stacks=t1,t2,t4,t4')).toBe('its stack list names a stack twice')
  })

  it('refuses a changed flag, and every other change', () => {
    expect(wider('npm test -- --only=t1,t2,t4')).toBe('its stack list word is "--only=t1,t2,t4", not --stacks=<stacks>')
    expect(wider('npm test -- t1,t2,t4')).toBe('its stack list word is "t1,t2,t4", not --stacks=<stacks>')
    expect(wider('npm test -- --stacks=t1,t2,t4=x')).toContain('its stack list word is')
    expect(wider('npx test -- --stacks=t1,t2,t4')).toBe('it differs beyond the stack list (word 1)')
    expect(wider('npm test -- --stacks=t1,t2,t4 a.test.mjs')).toBe('it differs beyond the stack list (word count)')
    expect(wider('npm test --stacks=t1,t2,t4')).toBe('it differs beyond the stack list (word count)')
    expect(wider('npm  test -- --stacks=t1,t2')).toBe('it differs beyond the stack list (word count)')
  })

  it('takes only the exact text when the default branch has no pool or no one list of pool stacks', () => {
    const exact = 'the default branch names no list of pool stacks in it, so only its exact command counts'
    expect(wider('npm test -- --stacks=t1,t2,t4', { pool: [] })).toBe(exact)
    expect(wider(BASE, { pool: [] })).toBe(null)
    expect(wider('run t1,t2,t4 t1', { base: 'run t1,t2 t1' })).toBe(exact) // two lists
    expect(wider('run t3,t4', { base: 'run t3', pool: ['t1', 't2'] })).toBe(exact) // a list of no pool stack
  })
})

describe('DW-2: no gate keeps its own exact-hash comparison for the unit commands', () => {
  const files = readdirSync(KIT, { recursive: true }).filter((path) => path.endsWith('.mjs')).sort()
  const text = (path) => readFileSync(join(KIT, path), 'utf8')

  it('lists every caller of batch-records.mjs commandHash', () => {
    expect(files.filter((path) => /\bcommandHash\(/.test(text(path)))).toEqual([
      'core/.saen/batch-check.mjs', // writes a line's command
      'core/.saen/batch-records.mjs', // defines it; lineWhy, the one matcher
      'core/.saen/chain-links.mjs', // batchCommands: the default refs' hashes, handed to lineWhy
    ])
  })

  it('no reader of the batch records compares a line\'s command itself; the gates ask lineWhys', () => {
    const readers = files.filter((path) => /from '\.\/batch-records\.mjs'/.test(text(path)))
    expect(readers.length).toBeGreaterThan(5)
    const compares = /[!=]==\s*[\w.[\]]+\.command\b|\b\w+\.command\s*[!=]==/
    const lines = (path) => text(path).replaceAll('asked.command', 'asked.subcommand') // a script's own command line
    expect(readers.filter((path) => compares.test(lines(path)))).toEqual([])
    expect(text('core/.saen/batch-records.mjs')).toMatch(/commands\.hashes\[line\.part\] === line\.command/)
    for (const gate of ['core/.saen/chain-links.mjs', 'core/.saen/full-check-results.mjs']) {
      expect(text(gate)).toMatch(/\blineWhys\(commands, top, (system|stores)\)/)
    }
  })
})

/** main sets BASE, the screens commands and the pool; the epic branch widens unitAll and changes runChecks. */
function lab({ pool = POOL } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-one-matcher-')))
  scratch.push(dir)
  const top = join(dir, 'repo')
  mkdirSync(top)
  const git = (...args) => {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: top, env: ENV, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  const set = (commands, names) => {
    const file = join(top, '.saen/process.json')
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ schemaVersion: 1, layers: ['core'], commands,
      ...(names === null ? {} : { broker: { stacks: { names } } }) }))
    git('add', '-A')
    git('commit', '-q', '-m', 'settings')
    return git('rev-parse', 'HEAD')
  }
  const screens = { checksForChange: 'echo FULL', runChecks: 'true' }
  git('init', '-q', '-b', 'main')
  const main = set({ unitAll: BASE, ...screens }, pool)
  git('switch', '-q', '-c', `feature/epic-${EPIC}`)
  const system = { ...records.SYSTEM, stateDir: () => join(dir, 'state'), cwd: () => top }
  const line = (commit, part, command) => records.appendPart({ v: 1, time: new Date().toISOString(), epic: EPIC,
    commit, base: commit, part, clean: true, exit: 0, signal: null, ranS: 1, command, checks: null,
    scope: 'full' }, system)
  const facts = () => links.batchFacts({ top, epic: EPIC, refs: [main] }, system)
  return { top, main, set, line, facts, screens }
}

describe('DW-3 and DW-4: the batch rules read every other value from the default branch; the refusal names it', () => {
  it('a widened unit line counts for check-gate; a screens line of the branch\'s own commands does not', () => {
    const made = lab()
    const commands = { unitAll: 'npm test -- --stacks=t1,t2,t4', checksForChange: 'echo FULL', runChecks: 'false' }
    const tip = made.set(commands, FIVE)
    made.line(tip, 'units', sha256(commands.unitAll))
    made.line(tip, 'screens', records.commandHash('screens', { ...commands, keyChecks: null }))
    const facts = made.facts()
    expect(facts.lines.map((one) => one.part)).toEqual(['units'])
    expect(facts.other.map((one) => [one.part, one.why])).toEqual([['screens', OTHER]])
    expect(links.unitsLines({ covers: (a, b) => a === b }, facts, tip)).toEqual([])
  })

  it('a unit line whose commit drops a stack, or adds one its settings do not hold, is refused with the change', () => {
    const made = lab()
    const dropped = made.set({ unitAll: 'npm test -- --stacks=t1', ...made.screens }, FIVE)
    made.line(dropped, 'units', sha256('npm test -- --stacks=t1'))
    const facts = made.facts()
    expect(facts.lines).toEqual([])
    expect(links.unitsLines({ covers: (a, b) => a === b }, facts, dropped)).toEqual([
      `checks: the unit tests are not green on ${dropped.slice(0, 12)} (units: ${OTHER}: its stack list drops t2): ` +
        `run node .saen/batch-check.mjs --epic ${EPIC} --parts units,units-shared`])
    const added = made.set({ unitAll: 'npm test -- --stacks=t1,t2,t4', ...made.screens }, POOL)
    made.line(added, 'units', sha256('npm test -- --stacks=t1,t2,t4'))
    expect(made.facts().other.at(-1).why).toBe(`${OTHER}: its stack list adds "t4", not a stack name in ` +
      'broker.stacks.names on its commit')
  })

  it('a line whose hash is not its own commit\'s text, and a default branch with no pool, keep the exact match', () => {
    const made = lab()
    const tip = made.set({ unitAll: 'npm test -- --stacks=t1,t2,t4', ...made.screens }, FIVE)
    made.line(tip, 'units', sha256('npm test -- --stacks=t1,t2,t5'))
    expect(made.facts().other.map((one) => one.why)).toEqual([OTHER])
    const none = lab({ pool: null })
    const own = none.set({ unitAll: 'npm test -- --stacks=t1,t2,t4', ...none.screens }, FIVE)
    none.line(own, 'units', sha256('npm test -- --stacks=t1,t2,t4'))
    expect(none.facts().other.map((one) => one.why)).toEqual([OTHER]) // refused as before 1.9.4
    none.line(own, 'units', sha256(BASE))
    expect(none.facts().lines.map((one) => one.part)).toEqual(['units']) // the default's own text still counts
  })
})
