/**
 * process-kit-check-gate-owed.test.mjs — story 112.3: the PR rule and the OWED record (DW-6, DW-7, DW-9, contract C2),
 * and the batch line's optional `owed` key (ruling R11, batch-records.mjs).
 *
 * Each test makes a throwaway repo and a state folder of its own; records are added with the kit's own functions.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const { SYSTEM, batchGate, prChecks } = await import(join(CORE, 'check-gate.mjs'))
const { append, PROBED } = await import(join(CORE, 'check-records.mjs'))
const { appendPart, commandHash, isBatchLine, readBatches } = await import(join(CORE, 'batch-records.mjs'))
const { appendRerun, commandHashes } = await import(join(CORE, 'rerun-records.mjs'))
const { appendLink } = await import(join(CORE, 'chain-links.mjs'))
const { saveList } = await import(join(CORE, 'full-check-results.mjs'))

const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`
const COMMANDS = { unitAll: 'run units', unitShared: 'run shared', keyChecks: 'run key', failureList: 'node f.mjs',
  checksForChange: 'node t.mjs', runChecks: 'node r.mjs' }
const SETTINGS = { layers: ['core', 'guard'], commands: COMMANDS }
const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const s12 = (sha) => sha.slice(0, 12)
const PASS = { ok: true, lines: [] }

/** A throwaway repo (main with the commands in its committed settings, then the epic's branch) and a state folder. */
class Lab {
  constructor() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-112-3-')))
    scratch.push(root)
    this.root = root
    this.repo = join(root, 'repo')
    this.state = join(root, 'state')
    mkdirSync(this.repo)
    mkdirSync(this.state, { mode: 0o700 })
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo, out: () => {}, err: () => {} }
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify(SETTINGS))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.base = this.commit('base')
    this.git('checkout', '-q', '-b', BRANCH)
  }
  git(...args) {
    const config = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
    const r = spawnSync('git', [...config.flatMap((c) => ['-c', c]), ...args], { cwd: this.repo, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }
  commit(message, path, text = `${message}\n`) {
    if (path) this.write(path, text)
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  head() {
    return this.git('rev-parse', 'HEAD')
  }
  record(over = {}) {
    return append({
      v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'light-check', story: null, epic: EPIC, commit: this.head(),
      clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'light', argv: '0'.repeat(64), ...over,
    }, this.system)
  }
  /** One line of a batch check, as batch-check.mjs writes it. */
  part(part, over = {}) {
    appendPart({
      v: 1, time: '2026-12-10T00:30:00.000Z', epic: EPIC, commit: this.head(), base: this.base, part, clean: true, exit: 0,
      signal: null, ranS: 1, command: commandHash(part, COMMANDS), checks: part === 'screens' ? 2 : null,
      scope: part === 'screens' ? 'names' : 'full', ...over,
    }, this.system)
  }
  units(over) {
    for (const part of ['units', 'units-shared']) this.part(part, over)
  }
  green(over) {
    this.units(over)
    this.part('screens', over)
  }
  /** A test file and its fail-before proof on the base. */
  proven(path = 'tests/fb.test.mjs') {
    const text = `${path}\n`
    this.write(path, text)
    this.record({ kind: 'fail-before', commit: this.base, files: [{ path, sha256: sha256(text) }], exit: 1, clean: false,
      what: PROBED })
  }
  /** A full run on HEAD; a red one gets its saved list unless `list` is null. */
  fullRun(run = {}, list = {}) {
    const record = this.record({ kind: 'full-run', what: 'fail', exit: 1, ...run })
    if (list === null) return
    saveList({ epic: EPIC, commit: this.head(), run: `w${'0'.repeat(12)}-20261210T000000000-${'0'.repeat(8)}`, record,
      complete: true, checks: ['a', 'b'], failureList: commandHashes(COMMANDS).failureList, ...list }, this.system)
  }
  /** A passing re-run from `since` to `commit` with its link line and the units on its commit. */
  link(since, commit, checks = ['a', 'b']) {
    const rerun = appendRerun({ v: 1, time: '2026-12-10T01:00:00.000Z', kind: 'rerun', epic: EPIC, since, commit,
      clean: true, verdict: 'pass', failed: 2, touched: 1, commands: commandHashes(COMMANDS), exit: 0, signal: null,
      ranS: 1 }, this.system)
    appendLink({ epic: EPIC, since, commit, rerun, checks }, this.system)
    this.units({ commit })
  }
  batch() {
    return batchGate({ repo: this.repo, epic: EPIC }, this.system)
  }
  pr() {
    return prChecks({ repo: this.repo, epic: EPIC }, this.system)
  }
}
const { appendOwed } = await import(join(CORE, 'owed.mjs'))

const SHARED = 'the change touches something every screen uses'
const owedLine = (sha, check = 'every browser check', reason = SHARED) =>
  `checks: owed to the full run: ${check} (batch check of ${s12(sha)}: ${reason}); run node .saen/full-check.mjs start`

/** A batch check on A whose screens part owed every browser check, as batch-check.mjs writes it. */
function owing({ write = true } = {}) {
  const lab = new Lab()
  lab.proven()
  lab.A = lab.commit('the code', 'src/a.js')
  lab.units()
  lab.part('screens', { scope: 'shared', checks: 1, owed: 1 })
  if (write) appendOwed({ epic: EPIC, commit: lab.A, checks: ['FULL'], reason: SHARED }, lab.system)
  return lab
}
const owedFile = (lab) => {
  const folder = join(lab.state, 'check-records')
  return join(folder, readdirSync(folder).find((name) => name.endsWith(`.owed-${EPIC}.jsonl`)))
}

describe('DW-6: the PR rule refuses until a full run covers every owed check', () => {
  it('with no full run: the owed line is named', () => {
    const lab = owing()
    expect(lab.pr().lines).toContain(owedLine(lab.A))
  })
  it('a full run that passed on that commit covers it', () => {
    const lab = owing()
    lab.fullRun({ what: 'pass', exit: 0 }, null)
    expect(lab.pr()).toEqual(PASS)
  })
  it('a red full run with its complete list ran every check: it covers what is owed once re-runs carry the chain', () => {
    const lab = owing()
    lab.fullRun()
    const C1 = lab.commit('fix one', 'src/a.js')
    lab.link(lab.A, C1)
    expect(lab.pr()).toEqual(PASS)
  })
  it('break-it: a re-run that names the owed check is a filter, not a full run: not covered', () => {
    const lab = new Lab()
    lab.proven()
    lab.A = lab.commit('the code', 'src/a.js')
    lab.green()
    lab.fullRun({ what: 'pass', exit: 0 }, null)
    const C = lab.commit('later code', 'src/c.js')
    lab.part('screens', { scope: 'names', checks: 1, owed: 1 })
    appendOwed({ epic: EPIC, commit: C, checks: ['login'], reason: 'commands.checksForChange says FULL' }, lab.system)
    lab.link(lab.A, C, ['login'])
    expect(lab.pr().lines).toEqual([owedLine(C, 'login', 'commands.checksForChange says FULL')])
  })
})

describe('DW-7: nothing owed is dropped', () => {
  it('a batch record that owes a line while the owed record is gone refuses the PR', () => {
    const lab = owing({ write: false })
    lab.fullRun({ what: 'pass', exit: 0 }, null)
    expect(lab.pr().lines).toEqual([`checks: the batch check of ${s12(lab.A)} owes 1 line to the full run and the owed ` +
      'record holds 0: it was changed or removed; nothing owed may be dropped, ask the owner'])
  })
  it('an owed record edited by hand (a line before the newest) cannot be read, and refuses', () => {
    const lab = owing()
    appendOwed({ epic: EPIC, commit: lab.A, checks: ['login'], reason: 'a second batch check' }, lab.system)
    lab.fullRun({ what: 'pass', exit: 0 }, null)
    const path = owedFile(lab)
    writeFileSync(path, readFileSync(path, 'utf8').replace(SHARED, 'nothing'))
    expect(lab.pr().lines).toEqual([expect.stringMatching(/^checks: the owed record of 12-x cannot be read \(.*chain is broken/)])
  })
  it('two batch checks of one commit: their lines count once for the commit', () => {
    const lab = owing()
    lab.part('screens', { scope: 'shared', checks: 1, owed: 1 })
    lab.fullRun({ what: 'pass', exit: 0 }, null)
    expect(lab.pr()).toEqual(PASS)
  })
})

describe('DW-9: a 1.8.7 batch record has no owed count and owes nothing', () => {
  it('a screens line without owed and no owed record: the PR rule holds with a full run', () => {
    const lab = new Lab()
    lab.proven()
    lab.commit('the code', 'src/a.js')
    lab.green()
    lab.fullRun({ what: 'pass', exit: 0 }, null)
    expect(Object.keys(readBatches({}, lab.system).at(-1))).not.toContain('owed')
    expect(lab.pr()).toEqual(PASS)
  })
})

describe('R11: the optional owed key of a batch line', () => {
  const line = { v: 1, time: '2026-12-15T00:00:00.000Z', epic: EPIC, commit: 'a'.repeat(40), base: 'b'.repeat(40),
    part: 'screens', clean: true, exit: 0, signal: null, ranS: 1, command: 'c'.repeat(64), checks: 1, scope: 'shared' }
  it('a 1.8.7 line with 13 keys still reads, and a line with owed reads', () => {
    expect(isBatchLine(line)).toBe(true)
    expect(isBatchLine({ ...line, owed: 0 })).toBe(true)
    expect(isBatchLine({ ...line, owed: 2 })).toBe(true)
    const lab = new Lab()
    lab.part('screens', { owed: 1 })
    lab.part('screens')
    expect(readBatches({}, lab.system).map((one) => one.owed)).toEqual([1, undefined])
  })
  it.each([[-1], [1.5], ['1'], [null]])('owed %j is refused', (owed) => {
    expect(isBatchLine({ ...line, owed })).toBe(false)
    expect(() => appendPart({ ...line, owed }, new Lab().system)).toThrow('not of the batch record shape')
  })
  it('owed on a units line is refused', () => {
    expect(isBatchLine({ ...line, part: 'units', scope: 'full', checks: null, owed: 0 })).toBe(false)
  })
})
