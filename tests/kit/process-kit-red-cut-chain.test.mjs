/**
 * process-kit-red-cut-chain.test.mjs — story 116.1 (kit 1.9.5, ruling R6): a full run that is both red and cut starts
 * a chain of re-runs and cut re-runs, never a second full run, and no cut check is ever counted as run.
 *
 * DW-1 the failures and the checks a fix touches clear by re-runs; every cut file is cleared by a cut-rerun, and every
 *      re-run of the chain runs every cut file again; FULL still asks for a full run.
 * DW-2 the run's partial map is never the chain map: commands.checksForChange gets the map of the chain's own code.
 * DW-3 the list stays `complete: false` for old readers; the cut files go in a second store; uncleared() counts a red
 *      run's cut files.
 * DW-4 redRuns, the owed cover, full-check-plan.mjs and rerun.mjs take a red and cut run as having run only what ran.
 * DW-5 the proof with a real full-check.mjs run (4 failed checks, 109 cut files, no `group:` line): a green gate with
 *      no second full run; a fix that breaks a cut check is caught; the same fixtures are refused by the 1.9.2 code.
 *
 * Each test makes a throwaway repo (main with the commands in its committed settings, then feature/epic-12-x) and a
 * state folder of its own. Records are added with the functions the kit's scripts add them with; in DW-5 the real
 * full-check.mjs (with a driver that shows the broker 32 idle CPUs, as process-kit-full-check-results.test.mjs does)
 * and the real rerun.mjs run with node.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const TOP = join(__dirname, '..', '..')
const CORE = join(TOP, 'kit', 'core', '.saen')
const { SYSTEM, batchGate, prChecks } = await import(join(CORE, 'check-gate.mjs'))
const { append, PROBED, read: readRecords } = await import(join(CORE, 'check-records.mjs'))
const { appendPart, commandHash } = await import(join(CORE, 'batch-records.mjs'))
const { appendRerun, commandHashes } = await import(join(CORE, 'rerun-records.mjs'))
const { appendLink, redRuns } = await import(join(CORE, 'chain-links.mjs'))
const { isFailList, readList, saveList } = await import(join(CORE, 'full-check-results.mjs'))
const { saveMap, findMap } = await import(join(CORE, 'change-map.mjs'))
const { appendOwed } = await import(join(CORE, 'owed.mjs'))
const { CUT_SUFFIX, cutLeft, cutNames, isCutList, listWhy, uncleared } = await import(join(CORE, 'red-cut.mjs'))

const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`
const RUN = `w${'0'.repeat(12)}-20261210T000000000-${'0'.repeat(8)}`
const FULL = 'run the full check'
const CUT = ['e2e/k1.js', 'e2e/k2.js']
const IDENTITY = ['user.name=kit', 'user.email=kit@example.invalid', 'commit.gpgsign=false', 'core.hooksPath=/dev/null']
  .flatMap((one) => ['-c', one])
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const s12 = (sha) => sha.slice(0, 12)
const PASS = { ok: true, lines: [] }
const fileOf = (path) => ({ path, sha256: sha256(`${path}\n`) }) // each cut file holds its own path

/** The kit at 1.9.2 (7a6e337), taken out of this repo's history with git archive; null when this clone lacks it. */
function kit192() {
  const archive = spawnSync('git', ['archive', '--format=tar', '7a6e337', 'kit/core/.saen'], { cwd: TOP,
    maxBuffer: 64 * 1024 * 1024 })
  if (archive.status !== 0) return null
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-192-')))
  scratch.push(dir)
  if (spawnSync('tar', ['-x', '-C', dir], { input: archive.stdout }).status !== 0) return null
  return join(dir, 'kit', 'core', '.saen')
}
const OLD = kit192()

// ── a repo with a red and cut full run, records added by hand ────────────────
const COMMANDS = { unitAll: 'run units', failureList: 'node f.mjs', checksForChange: 'node t.mjs', runChecks: 'node r.mjs' }
const SETTINGS = { layers: ['core', 'guard'], commands: COMMANDS }

class Lab {
  /** `cut`: the cut files of the run's second line; `files`: the cut files its record names; `screens`: a green screens
   * line on A. */
  constructor({ cut = CUT, files = CUT, list = {}, screens = false } = {}) {
    this.root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-red-cut-')))
    scratch.push(this.root)
    this.repo = join(this.root, 'repo')
    this.state = join(this.root, 'state')
    mkdirSync(this.repo)
    mkdirSync(this.state, { mode: 0o700 })
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo, out: () => {}, err: () => {} }
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify(SETTINGS))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    for (const path of CUT) this.write(path, `${path}\n`)
    this.base = this.commit('base')
    this.git('checkout', '-q', '-b', BRANCH)
    proven(this)
    this.A = this.commit('the code', 'src/a.js')
    this.units()
    if (screens) this.part('screens', { owed: 1, scope: 'shared' })
    this.F = this.record({ kind: 'full-run', what: 'fail', exit: 1, files: files.map(fileOf) })
    this.saved = saveList({ epic: EPIC, commit: this.A, run: RUN, record: this.F, complete: false, checks: ['a', 'b'],
      failureList: commandHashes(COMMANDS).failureList, cut, ...list }, this.system)
    this.C1 = this.commit('fix one', 'src/a.js')
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.repo, encoding: 'utf8' })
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
    return append({ v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'light-check', story: null, epic: EPIC,
      commit: this.head(), clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'light',
      argv: '0'.repeat(64), ...over }, this.system)
  }
  /** A cut re-run of these files on A, as `broker.mjs run --record cut-rerun` writes it. */
  clear(paths = CUT, over = {}) {
    return this.record({ kind: 'cut-rerun', commit: this.A, files: paths.map(fileOf), what: 'cut', ...over })
  }
  part(part, over = {}) {
    appendPart({ v: 1, time: '2026-12-10T00:30:00.000Z', epic: EPIC, commit: this.head(), base: this.base, part,
      clean: true, exit: 0, signal: null, ranS: 1, command: commandHash(part, COMMANDS),
      checks: part === 'screens' ? 2 : null, scope: part === 'screens' ? 'names' : 'full', ...over }, this.system)
  }
  units(over) {
    this.part('units', over)
  }
  /** A passing re-run from `since` to `commit`, its links-store line naming `checks`, and green units on `commit`. */
  link(since, commit, { checks = ['a', 'b', 'c', ...CUT], units = true, ...over } = {}) {
    const rerun = appendRerun({ v: 1, time: '2026-12-10T01:00:00.000Z', kind: 'rerun', epic: EPIC, since, commit,
      clean: true, verdict: 'pass', failed: 2, touched: 1, commands: commandHashes(COMMANDS), exit: 0, signal: null,
      ranS: 1, ...over }, this.system)
    if (checks !== null) appendLink({ epic: EPIC, since, commit, rerun, checks }, this.system)
    if (units) this.units({ commit })
  }
  pr() {
    return prChecks({ repo: this.repo, epic: EPIC }, this.system)
  }
  batch() {
    return batchGate({ repo: this.repo, epic: EPIC }, this.system)
  }
  records() {
    return readRecords({ epic: EPIC }, this.system).map((record, n) => ({ ...record, n }))
  }
}
/** A test file of the epic and its fail-before proof on the base, which the PR rule asks for. */
function proven(lab, path = 'tests/fb.test.mjs') {
  lab.write(path, `${path}\n`)
  append({ v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'fail-before', story: null, epic: EPIC, commit: lab.base,
    clean: false, files: [{ path, sha256: sha256(`${path}\n`) }], exit: 1, signal: null, ranS: 1, lease: null,
    what: PROBED, argv: '0'.repeat(64) }, lab.system)
}
const notCleared = (path) => `checks: cut file not cleared: ${path}`

describe('DW-3: the list stays complete false for old readers; the cut files go in a second store', () => {
  it('the list line keeps the 1.9.2 shape, and readList puts the cut files back from the second store', () => {
    const lab = new Lab()
    const folder = join(lab.state, 'check-records')
    const repoId = SYSTEM.repo(lab.repo).repo
    const [main] = readFileSync(join(folder, `${repoId}.fullfails.jsonl`), 'utf8').trim().split('\n')
    const { prev, ...line } = JSON.parse(main)
    expect(isFailList(line)).toBe(true) // what kit 1.9.2 to 1.9.4 read
    expect(line).toMatchObject({ complete: false, checks: ['a', 'b'] })
    expect(Object.keys(line)).not.toContain('cut')
    const [second] = readFileSync(join(folder, `${repoId}${CUT_SUFFIX}`), 'utf8').trim().split('\n')
    expect(JSON.parse(second)).toEqual({ of: sha256(main), cut: CUT, prev: '0'.repeat(64) })
    expect(lab.saved).toEqual({ ...line, cut: CUT })
    expect(readList({ epic: EPIC, record: lab.F }, lab.system)).toEqual({ ...line, cut: CUT })
  })
  it.each([
    ['a complete list', { complete: true }],
    ['a group line', { cut: ['e2e/k1.js', 'group:slow'] }],
    ['a name with a leading dash', { cut: ['-x'] }],
    ['a name with a control character', { cut: ['a\tb'] }],
    ['no failed check', { checks: [] }],
    ['no cut file', { cut: [] }],
  ])('no second line for %s', (_name, list) => {
    const lab = new Lab({ list })
    expect(readList({ epic: EPIC, record: lab.F }, lab.system)).not.toHaveProperty('cut')
    expect(existsSync(join(lab.state, 'check-records', `${SYSTEM.repo(lab.repo).repo}${CUT_SUFFIX}`))).toBe(false)
  })
  it('the second store takes only its own shape, sorted and each once', () => {
    const of = 'f'.repeat(64)
    expect(isCutList({ of, cut: ['a', 'b'] })).toBe(true)
    for (const bad of [{ of, cut: ['b', 'a'] }, { of, cut: ['a', 'a'] }, { of, cut: [] }, { of: 'x', cut: ['a'] },
      { of, cut: ['a'], more: 1 }, { of, cut: ['group:a'] }]) expect(isCutList(bad), JSON.stringify(bad)).toBe(false)
    expect(cutNames(['b', 'a', 'b'])).toEqual(['a', 'b'])
  })
  it('listWhy: a complete list needs no cut file; a red and cut one the files its record names', () => {
    const run = { files: CUT.map(fileOf) }
    expect(listWhy({ complete: false, checks: ['a'], cut: CUT }, run)).toBe(null)
    expect(listWhy({ complete: true, checks: ['a'] }, { files: [] })).toBe(null)
    expect(listWhy({ complete: false, checks: ['a'] }, run)).toBe('its list of failed checks is not complete')
    expect(listWhy({ complete: false, checks: [], cut: CUT }, run)).toBe('its list of failed checks is not complete')
    expect(listWhy({ complete: false, checks: ['a'], cut: ['e2e/k1.js'] }, run)).toBe(
      'its cut files are not the ones its full run names')
    expect(listWhy({ complete: true, checks: ['a'] }, run)).toBe('its cut files are not the ones its full run names')
  })
  it('uncleared counts a red run\'s cut files: a cut re-run on its very commit, clean, green, of the same bytes', () => {
    const lab = new Lab()
    const run = () => lab.records().find((one) => one.kind === 'full-run')
    expect(uncleared(run(), lab.records()).map((f) => f.path)).toEqual(CUT)
    lab.clear(['e2e/k1.js'], { commit: lab.C1 })
    lab.clear(['e2e/k1.js'], { exit: 1 })
    lab.clear(['e2e/k1.js'], { clean: false })
    lab.clear(['e2e/k1.js'], { files: [{ path: 'e2e/k1.js', sha256: sha256('other') }] })
    expect(uncleared(run(), lab.records()).map((f) => f.path)).toEqual(CUT)
    lab.clear(['e2e/k1.js'])
    expect(uncleared(run(), lab.records()).map((f) => f.path)).toEqual(['e2e/k2.js'])
    expect(cutLeft(CUT, ['e2e/k2.js', 'a'])).toEqual(['e2e/k1.js'])
    expect(cutLeft([], undefined)).toEqual([])
  })
})

describe('DW-1: re-runs and cut re-runs clear it, never a second full run', () => {
  it('the new gate asks for each cut file first; then the fix and one re-run of everything pass', () => {
    const lab = new Lab()
    expect(lab.pr().lines).toEqual(expect.arrayContaining(CUT.map(notCleared)))
    lab.clear(['e2e/k1.js'])
    expect(lab.pr().lines).toContain(notCleared('e2e/k2.js'))
    expect(lab.pr().lines).not.toContain(notCleared('e2e/k1.js'))
    lab.clear(['e2e/k2.js'])
    const cleared = lab.pr().lines
    expect(cleared).toContain(`checks: no passing re-run continues the chain from ${s12(lab.A)} to ` +
      `${s12(lab.C1)}: run node .saen/rerun.mjs --since ${s12(lab.A)}`)
    expect(cleared.filter((line) => line.includes('cut file not cleared') || line.endsWith(FULL))).toEqual([])
    lab.link(lab.A, lab.C1)
    expect(lab.pr()).toEqual(PASS)
    expect(lab.records().filter((one) => one.kind === 'full-run')).toHaveLength(1)
  })
  it('a re-run with its fix that left out a cut file is no link', () => {
    const lab = new Lab()
    lab.clear()
    lab.link(lab.A, lab.C1, { checks: ['a', 'b', 'c', 'e2e/k1.js'] })
    expect(lab.pr().lines).toEqual([`checks: the re-run on ${s12(lab.C1)} left out 1 of the files cut in the full run ` +
      `on ${s12(lab.A)} (e2e/k2.js): run node .saen/rerun.mjs --since ${s12(lab.A)} again`])
  })
  it('after ANY fix every re-run runs the cut files again, not only the first', () => {
    const lab = new Lab()
    lab.clear()
    lab.link(lab.A, lab.C1)
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.link(lab.C1, C2, { checks: ['z'] })
    expect(lab.pr().lines).toEqual([`checks: the re-run on ${s12(C2)} left out 2 of the files cut in the full run on ` +
      `${s12(lab.A)} (e2e/k1.js): run node .saen/rerun.mjs --since ${s12(lab.C1)} again`])
    lab.link(lab.C1, C2, { checks: ['z', ...CUT] })
    expect(lab.pr()).toEqual(PASS)
  })
  it('with no fix, one re-run of the failures and the cut files on its own code clears it', () => {
    const lab = new Lab()
    lab.git('reset', '-q', '--hard', lab.A)
    lab.clear()
    lab.link(lab.A, lab.A, { checks: ['a', 'b'] })
    expect(lab.pr().ok).toBe(false)
    lab.link(lab.A, lab.A, { checks: ['a', 'b', ...CUT], time: '2026-12-10T02:00:00.000Z' })
    expect(lab.pr()).toEqual(PASS)
  })
  it('a later re-run that ran no check is no link of it, also over documents only', () => {
    const lab = new Lab()
    lab.clear()
    lab.link(lab.A, lab.C1)
    const D = lab.commit('notes', 'docs/notes.md')
    lab.link(lab.C1, D, { verdict: 'empty', failed: 0, touched: 0, checks: null })
    expect(lab.pr().lines).toContain(`checks: the re-run on ${s12(D)} left out 2 of the files cut in the full run on ` +
      `${s12(lab.A)} (e2e/k1.js): run node .saen/rerun.mjs --since ${s12(lab.C1)} again`)
  })
  it('a shared file (FULL) still asks for a full run', () => {
    const lab = new Lab()
    lab.clear()
    lab.link(lab.A, lab.C1, { checks: null, verdict: 'full', exit: 3 })
    lab.link(lab.A, lab.C1)
    expect(lab.pr().lines).toEqual([`checks: the re-run on ${s12(lab.C1)} said FULL since ${s12(lab.A)}: ${FULL}`])
  })
  it('cut files that are not the ones the record names, and a list with no second line, start no chain', () => {
    const wrong = new Lab({ files: ['e2e/k1.js'] })
    wrong.clear()
    wrong.link(wrong.A, wrong.C1)
    expect(wrong.pr().lines).toContain(`checks: the full run on ${s12(wrong.A)} was red and its cut files are not the ` +
      `ones its full run names: ${FULL}`)
    const group = new Lab({ list: { cut: ['group:slow'] } })
    group.link(group.A, group.C1)
    expect(group.pr().lines).toContain(`checks: the full run on ${s12(group.A)} was red and its list of failed checks ` +
      `is not complete: ${FULL}`)
  })
})

describe('DW-4: until its cuts are cleared it ran only what ran', () => {
  it('redRuns: it covers the batch commits up to it only once its cut files are cleared', () => {
    const lab = new Lab()
    const runs = () => redRuns({ top: lab.repo, epic: EPIC, failureList: commandHashes(COMMANDS).failureList },
      lab.system)
    lab.git('reset', '-q', '--hard', lab.A)
    expect(runs()).toEqual([])
    expect(lab.batch().lines).toEqual([expect.stringContaining('(the code) has no green batch check')])
    lab.clear()
    expect(runs()).toEqual([lab.A])
    expect(lab.batch()).toEqual(PASS)
  })
  it('the owed cover: what a batch check owed stays owed until the cut files are cleared', () => {
    const lab = new Lab({ screens: true })
    appendOwed({ epic: EPIC, commit: lab.A, checks: ['FULL'], reason: 'the change touches something every screen uses' },
      lab.system)
    const owed = `checks: owed to the full run: every browser check (batch check of ${s12(lab.A)}: the change touches ` +
      'something every screen uses); run node .saen/full-check.mjs start'
    lab.link(lab.A, lab.C1)
    expect(lab.pr().lines).toContain(owed)
    lab.clear()
    expect(lab.pr()).toEqual(PASS)
  })
})

// ── DW-2 and DW-5: the real full-check.mjs and rerun.mjs ─────────────────────
const DRIVER = `
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const { main, SYSTEM } = await import(${JSON.stringify(join(CORE, 'full-check.mjs'))})
const system = { ...SYSTEM, cpus: () => 32, loadavg: () => [0, 0, 0], busyCores: () => null,
  memory: () => ({ total: 64 * 1024 ** 3, available: 64 * 1024 ** 3 }),
  startRunner: (args, cwd) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '_runner', ...args],
      { cwd, detached: true, stdio: 'ignore' })
    child.unref()
    return child.pid
  } }
const code = await main(process.argv.slice(2), system)
if (process.argv[2] === '_runner') process.exit(code)
process.exitCode = code
`
const MANY = Array.from({ length: 109 }, (_, at) => `e2e/c${String(at + 1).padStart(3, '0')}.js`)
const FAILED = ['f1', 'f2', 'f3', 'f4']
/** 4 failed checks, 109 cut files (no group: line), a map, `complete`, then red. */
const CHECK = [
  "printf 'f1\\tone\\nf2\\ttwo\\nf3\\tthree\\nf4\\tfour\\n' > \"$SAEN_RUN_DIR/failures.txt\"",
  'for i in $(seq -w 1 109); do echo "e2e/c$i.js"; done >> "$SAEN_CUT_FILE"',
  'echo partial > "$SAEN_MAP_DIR/map.json"',
  'echo complete > "$SAEN_COMPLETE_FILE"',
  'exit 1',
].join('\n')

class Real {
  constructor() {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-red-cut-real-')))
    scratch.push(this.dir)
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    for (const name of ['repo', 'home', 'out']) mkdirSync(join(this.dir, name))
    mkdirSync(this.state, { mode: 0o700 })
    writeFileSync(join(this.dir, 'driver.mjs'), DRIVER)
    writeFileSync(join(this.dir, 'check.sh'), `${CHECK}\n`)
    writeFileSync(join(this.dir, 'touched'), 'x\n')
    const out = join(this.dir, 'out')
    this.commands = {
      verifyPr: `/bin/bash '${this.dir}/check.sh'`,
      unitAll: 'npm test',
      failureList: 'cat "$SAEN_RUN_DIR/failures.txt"',
      checksForChange: `cat "$SAEN_MAP_DIR/map.json" > '${out}/map' && cat '${this.dir}/touched'`,
      // a fix that breaks e2e/c007.js: it fails whenever c007 runs while the file `broken` is in the tree
      runChecks: `cat "$SAEN_FILES" > '${out}/ran'; if grep -qx e2e/c007.js "$SAEN_FILES" && test -f broken; then ` +
        'echo c007 broke; exit 1; fi; echo ran',
    }
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo, out: () => {}, err: () => {} }
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify({ layers: ['core', 'guard'], optIn: { agentLimits: true },
      fullCheck: { memoryMaxGb: 1 }, commands: this.commands }))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    for (const path of MANY) this.write(path, `${path}\n`)
    this.base = this.commit('base')
    this.git('checkout', '-q', '-b', BRANCH)
    proven(this)
    this.A = this.commit('the code', 'app.js')
    this.units()
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.repo, encoding: 'utf8' })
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
    this.git('commit', '-q', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  units() {
    appendPart({ v: 1, time: new Date().toISOString(), epic: EPIC, commit: this.git('rev-parse', 'HEAD'),
      base: this.base, part: 'units', clean: true, exit: 0, signal: null, ranS: 1,
      command: commandHash('units', this.commands), checks: null, scope: 'full' }, this.system)
  }
  env() {
    return { PATH: process.env.PATH, HOME: join(this.dir, 'home'), TMPDIR: tmpdir(), SAEN_STATE_DIR: this.state }
  }
  node(script, args) {
    const r = spawnSync(process.execPath, [script, ...args], { cwd: this.repo, encoding: 'utf8', timeout: 90_000,
      env: this.env() })
    expect(r.error).toBeUndefined()
    return { status: r.status, out: r.stdout, all: r.stdout + r.stderr }
  }
  fullCheck(...args) {
    if (['start', 'plan'].includes(args[0])) { // 118.2: the review rule comes first on the integration branch: a done final review of HEAD
      const id = this.node(join(CORE, 'review-record.mjs'), ['start', '--epic', EPIC, '--commit', this.git('rev-parse', 'HEAD'),
        '--kind', 'final']).out.trim().split('\n').at(-1)
      expect(this.node(join(CORE, 'review-record.mjs'), ['done', '--id', id, '--findings', 'none']).status).toBe(0)
    }
    return this.node(join(this.dir, 'driver.mjs'), args)
  }
  rerun(since) {
    return this.node(join(CORE, 'rerun.mjs'), ['--epic', EPIC, '--since', since])
  }
  folder() {
    const runs = join(this.state, 'checks', readdirSync(join(this.state, 'checks'))[0])
    return join(runs, readdirSync(runs).sort().at(-1))
  }
  seen(name) {
    const path = join(this.dir, 'out', name)
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  }
  records() {
    return readRecords({ epic: EPIC }, this.system)
  }
  pr(gate = prChecks, system = this.system) {
    return gate({ repo: this.repo, epic: EPIC }, system)
  }
}

/** The red and cut run, its cut re-runs, the fix and its one re-run: the lab at a green gate. */
function proof(onTheWay = () => {}) {
  const lab = new Real()
  expect(lab.fullCheck('start').status).toBe(0)
  const waited = lab.fullCheck('wait')
  const result = JSON.parse(readFileSync(join(lab.folder(), 'result'), 'utf8'))
  expect([waited.status, result.state]).toEqual([1, 'failed'])
  expect(result).toMatchObject({ failed: FAILED, complete: false, redCut: true })
  expect(result.cut).toHaveLength(109)
  onTheWay('red', { lab, waited, result })
  lab.C1 = lab.commit('fix one', 'app.js')
  lab.units()
  onTheWay('fixed', { lab, result })
  const records = { kind: 'cut-rerun', story: null, epic: EPIC, commit: lab.A, clean: true, exit: 0, signal: null,
    ranS: 1, lease: null, what: 'cut', argv: '0'.repeat(64) }
  for (let at = 0; at < MANY.length; at += 50) { // as three `broker.mjs run --record cut-rerun` runs on A would write
    append({ v: 1, time: new Date().toISOString(), ...records, files: MANY.slice(at, at + 50).map(fileOf) }, lab.system)
  }
  onTheWay('cleared', { lab, result })
  // the chain's own map: an older green run's, of base; and a chain map of A that must never be read (DW-2)
  for (const [commit, text, chain] of [[lab.base, 'whole', false], [lab.A, 'partial', true]]) {
    const dir = join(lab.dir, `map-${text}`)
    mkdirSync(dir)
    writeFileSync(join(dir, 'map.json'), `${text}\n`)
    expect(saveMap(dir, commit, lab.system, { chain })).toHaveProperty('dir')
  }
  const r = lab.rerun(lab.A)
  expect(r.status, r.all).toBe(0)
  expect(r.out).toContain('rerun: 4 failed in the run, 1 touched by the fix (0 of them in both), 109 cut in the full ' +
    'run: 114 checks in all')
  expect(lab.seen('ran')).toBe(`${[...FAILED, ...MANY, 'x'].sort().join('\n')}\n`)
  expect(lab.seen('map')).toBe('whole\n')
  return lab
}

describe('DW-2 and DW-5: a real full run with 4 failed checks and 109 cut files', () => {
  it('reaches a green gate with no second full run; a fix that breaks a cut check is caught', () => {
    const lab = proof((step, { lab: at, waited, result }) => {
      if (step === 'red') {
        const said = `failed checks: 4; the list is red and cut: clear each of the 109 cut files with a cut-rerun on ` +
          `${s12(at.A)} (node .saen/full-check.mjs cut --run ${result.id}); after the fix: node .saen/rerun.mjs --run ` +
          `${at.folder()}/out --since ${s12(at.A)}, which runs them again`
        expect(waited.out.split('\n')).toContain(said)
        const file = join(at.state, 'check-records', `${SYSTEM.repo(at.repo).repo}.fullfails.jsonl`)
        const { record } = JSON.parse(readFileSync(file, 'utf8').trim().split('\n').at(-1))
        expect(readList({ epic: EPIC, record }, at.system)).toMatchObject({ complete: false, checks: FAILED, cut: MANY })
        const map = findMap({ top: at.repo, base: at.A, head: at.A, maxCommits: 60, chain: at.A }, at.system)
        expect(map.why).toContain('there is no map yet') // the partial map was not kept, not for the chain either
      }
      if (step === 'fixed') {
        const lines = at.pr().lines // the new gate asks for each cut file
        expect(lines.filter((line) => line.startsWith('checks: cut file not cleared: '))).toHaveLength(109)
        const plan = at.fullCheck('plan')
        expect(plan.all).toContain('re-run first: refused: the last full run is red and 109 of its cut files are not ' +
          `cleared: clear each with a cut-rerun on ${s12(at.A)} (node .saen/full-check.mjs cut --run ${result.id}), then: ` +
          `run node .saen/rerun.mjs --run ${at.folder()}/out --since ${s12(at.A)} first`)
      }
    })
    expect(lab.pr()).toEqual(PASS)
    expect(lab.records().filter((one) => one.kind === 'full-run')).toHaveLength(1) // no second full run
    // the negative case: the next fix breaks e2e/c007.js, which commands.checksForChange does not name
    lab.commit('fix two breaks c007', 'broken', 'yes\n')
    lab.units()
    const r = lab.rerun(lab.C1)
    expect(r.status, r.all).toBe(1)
    expect(r.all).toContain('c007 broke')
    expect(lab.seen('ran')).toBe(`${[...MANY, 'x'].sort().join('\n')}\n`)
    expect(lab.pr().ok).toBe(false)
  }, 120_000)

  it.skipIf(OLD === null)('the same fixtures are refused by the kit 1.9.2 code (7a6e337)', async () => {
    const lab = proof()
    expect(lab.pr()).toEqual(PASS)
    const old = await import(join(OLD, 'check-gate.mjs'))
    const said = lab.pr(old.prChecks, { ...old.SYSTEM, stateDir: () => lab.state, cwd: () => lab.repo, out: () => {},
      err: () => {} })
    expect(said.ok).toBe(false)
    expect(said.lines).toContain(`checks: the full run on ${s12(lab.A)} was red and its list of failed checks is not ` +
      `complete: ${FULL}`)
    const rerun = lab.node(join(OLD, 'rerun.mjs'), ['--epic', EPIC, '--since', lab.A])
    expect(rerun.status).toBe(1)
    expect(rerun.all).toContain('its list of failed checks is not complete')
  }, 120_000)
})
