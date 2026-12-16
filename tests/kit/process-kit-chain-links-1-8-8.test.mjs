/**
 * process-kit-chain-links-1-8-8.test.mjs — story 112.3 DW-8 (bug-check 13b, ruling R7): a commit whose own full run ran
 * the screens (green, or red with its complete list) needs no extra batch check; units are still asked for, and such a
 * run covers its own commit and those before it, never a later one.
 *
 * Each test makes a throwaway repo and a state folder of its own; records are added with the kit's own functions.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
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

/** A green batch check on A, then a commit D made straight on the branch, with green units and its own full run. */
function direct(run = {}, list = {}) {
  const lab = new Lab()
  lab.proven()
  lab.A = lab.commit('the code', 'src/a.js')
  lab.green()
  lab.D = lab.commit('direct fix', 'src/d.js')
  lab.units()
  lab.fullRun(run, list)
  return lab
}
const noBatch = (sha, subject) => expect.stringContaining(`checks: batch commit ${s12(sha)} (${subject}) has no green batch check`)

describe('DW-8: no extra batch check after a commit\'s own full run', () => {
  it('a red full run with its complete list covers its commit: the batch rule holds', () => {
    expect(direct().batch()).toEqual(PASS)
  })
  it('and the PR rule holds once a re-run carries the chain to the fix, with no batch check of the direct commit', () => {
    const lab = direct()
    const C1 = lab.commit('fix one', 'src/a.js')
    lab.link(lab.D, C1)
    expect(lab.pr()).toEqual(PASS)
  })
  it('a green full run on it covers it too (as in 1.8.5)', () => {
    expect(direct({ what: 'pass', exit: 0 }, null).batch()).toEqual(PASS)
  })
  it.each([
    ['no saved list', {}, null],
    ['a list that is not complete', {}, { complete: false }],
    ['a dirty tree', { clean: false }, {}],
    ['a run stopped by a signal', { signal: 'SIGTERM', exit: 143 }, {}],
  ])('not with %s: the batch check is still asked for', (_name, run, list) => {
    const lab = direct(run, list)
    expect(lab.batch().lines).toEqual([noBatch(lab.D, 'direct fix')])
  })
  it('the units are still asked for', () => {
    const lab = new Lab()
    lab.proven()
    lab.A = lab.commit('the code', 'src/a.js')
    lab.green()
    lab.D = lab.commit('direct fix', 'src/d.js')
    lab.fullRun()
    expect(lab.batch().lines).toEqual([expect.stringContaining(`the unit tests are not green on ${s12(lab.D)}`)])
  })
  it('break-it: it covers only its own commit and those before it, never a later one', () => {
    const lab = direct()
    const E = lab.commit('later code', 'src/e.js')
    lab.units()
    expect(lab.batch().lines).toEqual([noBatch(E, 'later code')])
  })
})
