/**
 * process-kit-chain-links.test.mjs — story 111.9: a red full run repaired by re-runs (DW-2 to DW-5, DW-11; the rulings
 * R11, R14, R16 and R18): the PR rule through check-gate.mjs, and the real rerun.mjs with the saved list.
 *
 * Each test makes a throwaway repo (main with the commands in its committed settings, then feature/epic-12-x) and a
 * state folder of its own. Records are added with the functions the kit's scripts add them with. In DW-5 the real
 * rerun.mjs runs with node.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const { SYSTEM, batchGate, prChecks } = await import(join(CORE, 'check-gate.mjs'))
const { append, PROBED } = await import(join(CORE, 'check-records.mjs'))
const { appendPart, commandHash } = await import(join(CORE, 'batch-records.mjs'))
const { appendRerun, commandHashes } = await import(join(CORE, 'rerun-records.mjs'))
const { appendLink, batchLabels, fixIds, readLinks } = await import(join(CORE, 'chain-links.mjs'))
const { saveList } = await import(join(CORE, 'full-check-results.mjs'))
const { saveMap } = await import(join(CORE, 'change-map.mjs'))

const EPIC = '12-x'
const BRANCH = `feature/epic-${EPIC}`
const COMMANDS = { unitAll: 'run units', unitShared: 'run shared', keyChecks: 'run key', failureList: 'node f.mjs',
  checksForChange: 'node t.mjs', runChecks: 'node r.mjs' }
const SETTINGS = { layers: ['core', 'guard'], commands: COMMANDS }
const FULL = 'run the full check'
const UNITS = `run node .saen/batch-check.mjs --epic ${EPIC} --parts units,units-shared`
const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
const sha256 = (text) => createHash('sha256').update(text).digest('hex')
const s12 = (sha) => sha.slice(0, 12)

class Lab {
  constructor({ settings = SETTINGS } = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-chain-links-')))
    scratch.push(root)
    this.root = root
    this.repo = join(root, 'repo')
    this.state = join(root, 'state')
    mkdirSync(this.repo)
    mkdirSync(this.state, { mode: 0o700 })
    this.said = []
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo, out: (t) => this.said.push(t),
      err: (t) => this.said.push(t) }
    this.git('init', '-q', '-b', 'main')
    this.write('.saen/process.json', JSON.stringify(settings))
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
  head(name = 'HEAD') {
    return this.git('rev-parse', name)
  }
  /** A commit on main, then back on the epic's branch. */
  onMain(message, path, text) {
    this.git('checkout', '-q', 'main')
    const id = this.commit(message, path, text)
    this.git('checkout', '-q', BRANCH)
    return id
  }
  /** A story branch with one commit, merged with --no-ff; the merge's id. */
  merge(story, from = BRANCH) {
    this.git('checkout', '-q', '-b', `story/${story}-a`, from)
    this.commit(`story ${story}`, `src/${story}.js`)
    this.git('checkout', '-q', BRANCH)
    this.git('merge', '-q', '--no-ff', '-m', `merge story ${story}`, `story/${story}-a`)
    return this.head()
  }
  story(id, line, name = 'fix') {
    this.write(`docs/epics/${EPIC}/stories/STORY-${id}-${name}.md`, `# Story ${id}\n\n${line}\n`)
  }
  record(over = {}) {
    return append({
      v: 1, time: '2026-12-10T00:00:00.000Z', kind: 'light-check', story: null, epic: EPIC, commit: this.head(),
      clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'light', argv: '0'.repeat(64), ...over,
    }, this.system)
  }
  /** One line of a batch check, as batch-check.mjs writes it. */
  part(part, over = {}, commands = COMMANDS) {
    appendPart({
      v: 1, time: '2026-12-10T00:30:00.000Z', epic: EPIC, commit: this.head(), base: this.base, part, clean: true, exit: 0,
      signal: null, ranS: 1, command: commandHash(part, commands), checks: part === 'screens' ? 2 : null,
      scope: part === 'screens' ? 'names' : 'full', ...over,
    }, this.system)
  }
  units(over, commands) {
    for (const part of ['units', 'units-shared']) this.part(part, over, commands)
  }
  green(over) {
    this.units(over)
    this.part('screens', over)
  }
  /** A test file and its fail-before proof on `base`. */
  proven(base = this.base, path = 'tests/fb.test.mjs', exit = 1) {
    const text = `${path}\n`
    this.write(path, text)
    this.record({ kind: 'fail-before', commit: base, files: [{ path, sha256: sha256(text) }], exit, clean: false,
      what: PROBED })
  }
  batch(over = {}) {
    return batchGate({ repo: this.repo, epic: EPIC, ...over }, this.system)
  }
  pr(over = {}) {
    return prChecks({ repo: this.repo, epic: EPIC, ...over }, this.system)
  }
}

/** A red full run on A (green batch check, fail-before proof) with its saved list, then the fix C1. */
class Red extends Lab {
  constructor({ run = {}, list = {}, save = true, ...options } = {}) {
    super(options)
    this.proven()
    this.A = this.commit('the code', 'src/a.js')
    this.green()
    this.fullRun(run, save ? list : null)
    this.C1 = this.commit('fix one', 'src/a.js')
  }
  fullRun(run = {}, list = {}) {
    const record = this.record({ kind: 'full-run', what: 'fail', exit: 1, ...run })
    if (list === null) return
    saveList({ epic: EPIC, commit: this.head(), run: `w${'0'.repeat(12)}-20261210T000000000-${'0'.repeat(8)}`, record,
      complete: true, checks: ['a', 'b'], failureList: commandHashes(COMMANDS).failureList, ...list }, this.system)
  }
  link(since, commit, { checks = ['a', 'b', 'c'], units = true, ...over } = {}) {
    const rerun = appendRerun({ v: 1, time: '2026-12-10T01:00:00.000Z', kind: 'rerun', epic: EPIC, since, commit,
      clean: true, verdict: 'pass', failed: 2, touched: 1, commands: commandHashes(COMMANDS), exit: 0, signal: null,
      ranS: 1, ...over }, this.system)
    if (checks !== null) appendLink({ epic: EPIC, since, commit, rerun, checks }, this.system)
    if (units) this.units({ commit })
  }
}
const PASS = { ok: true, lines: [] }
const wasRed = (sha, why) => `checks: the full run on ${s12(sha)} was red and ${why}: ${FULL}`

describe('DW-2: a red full run with a complete list, then re-runs', () => {
  it('a re-run of all of it plus the units passes the PR rule; so do a second link and documents between', () => {
    const lab = new Red()
    expect(lab.pr().ok).toBe(false)
    lab.link(lab.A, lab.C1)
    expect(lab.pr()).toEqual(PASS)
    const D = lab.commit('status', `docs/epics/${EPIC}/STATUS.md`)
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.link(D, C2, { checks: ['z'] }) // a later link runs what its own fix touches
    expect(lab.pr()).toEqual(PASS)
    expect(lab.batch()).toEqual(PASS)
  })
  it('each refusal on the way asks for a re-run, not for a new full run', () => {
    const lab = new Red()
    const again = `run node .saen/rerun.mjs --since ${s12(lab.A)}`
    lab.git('checkout', '-q', '--detach', lab.A)
    expect(lab.pr().lines).toEqual([`checks: the full run on ${s12(lab.A)} is fail: fix every check that node ` +
      '.saen/full-check.mjs status names; it also says whether a re-run is enough'])
    lab.git('checkout', '-q', BRANCH)
    expect(lab.pr().lines[0]).toBe(`checks: no passing re-run continues the chain from ${s12(lab.A)} to ${s12(lab.C1)}: ${again}`)
    lab.link(lab.A, lab.C1, { verdict: 'fail', exit: 1, checks: null })
    expect(lab.pr().lines[0]).toBe(`checks: the re-run on ${s12(lab.C1)} failed: fix what failed, then ${again}`)
    const C2 = lab.commit('fix two', 'src/a.js')
    lab.link(lab.A, C2)
    expect(lab.pr()).toEqual(PASS)
  })
  it('a fix on a branch of its own, merged with --no-ff', () => {
    const lab = new Red()
    lab.git('branch', 'fix/one')
    lab.git('reset', '-q', '--hard', lab.A)
    lab.link(lab.A, lab.C1)
    lab.git('merge', '-q', '--no-ff', '-m', 'merge fix one', 'fix/one')
    expect(lab.pr()).toEqual(PASS)
  })
  it('two red full runs on two commits: the list of the newer one counts', () => {
    const lab = new Red()
    lab.link(lab.A, lab.C1)
    lab.fullRun({}, { checks: ['d'] })
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.link(lab.C1, C2)
    expect(lab.pr().lines[0]).toContain(`left out 1 of the checks that failed on ${s12(lab.C1)} (d)`)
    lab.link(lab.C1, C2, { checks: ['d'] })
    expect(lab.pr()).toEqual(PASS)
  })
  it('a green full run starts a chain under the 1.8.5 rules too, and each link needs its units', () => {
    const lab = new Red({ run: { what: 'pass', exit: 0 }, save: false })
    lab.link(lab.A, lab.C1, { checks: ['c'], units: false })
    expect(lab.pr().ok).toBe(false)
    lab.units()
    expect(lab.pr()).toEqual(PASS)
  })
})

describe('DW-3: every other red full run, and a link that proves less, are refused with one line', () => {
  const first = (options, link) => {
    const lab = new Red(options)
    lab.link(lab.A, lab.C1, link)
    const { ok, lines } = lab.pr()
    expect([ok, lines.length]).toEqual([false, 1])
    return [lab, lines[0]]
  }
  it.each([
    ['a list that is not complete', { list: { complete: false } }, 'its list of failed checks is not complete'],
    ['no list', { save: false }, 'has no saved list of failed checks'],
    ['a list with no check', { list: { checks: [] } }, 'its list of failed checks is not complete'],
    ['a list of another commit', { list: { commit: 'a'.repeat(40) } }, 'its list of failed checks is of another commit'],
    ['a list from another command', { list: { failureList: sha256('true') } },
      'its list came from another commands.failureList than the default'],
    ['a list of another run', { list: { record: 'b'.repeat(64) } }, 'has no saved list of failed checks'],
    ['a signal', { run: { exit: 143, signal: 'SIGTERM' } }, 'was stopped by SIGTERM'],
    ['an exit code of a signal', { run: { exit: 137 } }, 'ended with exit 137, so it did not end by itself'],
    ['a dirty tree', { run: { clean: false } }, 'ran on a dirty tree'],
  ])('%s', (_name, options, why) => {
    const [lab, line] = first(options)
    expect(line).toBe(wasRed(lab.A, why))
  })
  it.each(['incomplete', 'changed'])('a run that is %s', (what) => {
    const [lab, line] = first({ run: { what } })
    expect(line).toBe(`checks: the full run on ${s12(lab.A)} is ${what}: ${FULL}`)
  })
  it('a cut run', () => {
    const files = [{ path: 'tests/fb.test.mjs', sha256: sha256('x') }]
    expect(first({ run: { what: 'cut', files } })[1]).toBe('checks: cut file not cleared: tests/fb.test.mjs')
  })
  it('a first link that left out one failed check', () => {
    const [lab, line] = first({}, { checks: ['a', 'c'] })
    expect(line).toBe(`checks: the re-run on ${s12(lab.C1)} left out 1 of the checks that failed on ${s12(lab.A)} (b): ` +
      `${FULL}, or run it again with --since ${s12(lab.A)}`)
  })
  it('a link with no line in the links store', () => {
    const lab = new Red()
    lab.link(lab.A, lab.C1, { checks: null })
    expect(lab.pr().lines).toContain(`checks: the re-run on ${s12(lab.C1)} left no list of the checks it ran: run node ` +
      `.saen/rerun.mjs --since ${s12(lab.A)}`)
  })
  it.each([['no units', null, 'units: no record; units-shared: no record'], ['red units', { exit: 1 },
    'units: exit 1; units-shared: exit 1']])('a link with %s', (_name, over, why) => {
    const lab = new Red()
    lab.link(lab.A, lab.C1, { units: false })
    if (over) lab.units(over)
    expect(lab.pr().lines).toEqual([`checks: the unit tests are not green on ${s12(lab.C1)} (${why}): ${UNITS}`])
  })
  it('units that are green only on the next commit do not stand for the link\'s', () => {
    const lab = new Red()
    lab.link(lab.A, lab.C1, { units: false })
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.link(lab.C1, C2)
    expect(lab.pr().lines).toEqual([`checks: the unit tests are not green on ${s12(lab.C1)} (units: no record; ` +
      `units-shared: no record): ${UNITS}`])
  })
  it.each([['fullfails', 'cannot be read ('], ['links', 'the links of the re-runs cannot be read']])('a %s store that ' +
    'cannot be read asks for a full run', (name, text) => {
    const lab = new Red()
    lab.link(lab.A, lab.C1)
    writeFileSync(join(lab.state, 'check-records', `${SYSTEM.repo(lab.repo).repo}.${name}.jsonl`), '{}\n')
    const { ok, lines } = lab.pr()
    expect(ok).toBe(false)
    expect(lines.some((line) => line.includes(text) && line.endsWith(FULL))).toBe(true)
  })
  it('an epic under the 1.8.4 rules gets no chain from a red full run', () => {
    const { unitAll, ...old } = COMMANDS
    expect(unitAll).toBeTruthy()
    const lab = new Red({ settings: { ...SETTINGS, commands: old } })
    lab.link(lab.A, lab.C1)
    expect(lab.pr().lines).toContain(`checks: the full run on ${s12(lab.A)} was red: ${FULL} on the fixed commit`)
  })
})

describe('DW-4: FULL or SHARED for a fix asks for a new full run', () => {
  it('a full record after the red run refuses the chain, also when a later re-run passed', () => {
    const lab = new Red()
    lab.link(lab.A, lab.C1, { checks: null, verdict: 'full', exit: 3 })
    lab.link(lab.A, lab.C1)
    expect(lab.pr().lines).toEqual([`checks: the re-run on ${s12(lab.C1)} said FULL since ${s12(lab.A)}: ${FULL}`])
  })
})

describe('DW-11 and R18: stories built after a red full run', () => {
  const after = (text = (lab) => `**Fixes full run**: ${s12(lab.A)}`, options = {}) => {
    const lab = new Red(options)
    if (options.before) options.before(lab)
    lab.story('12.7', text(lab))
    const C2 = lab.commit('the fix story', 'src/fix.js')
    lab.record({ kind: 'own-tests', story: '12.7', what: 'own' })
    lab.link(lab.A, C2)
    return lab
  }
  const refused = (lab) => `checks: story 12.7 was built after the full run on ${s12(lab.A)}: ${FULL}`
  const toldLine = (lab) => `checks: story 12.7 was built after the full run on ${s12(lab.A)}: when it fixes that run, ` +
    `its committed story file needs the one line **Fixes full run**: ${s12(lab.A)}` // kit 1.8.5 A2
  it('a new story that names the red run passes; one that names nothing, or another commit, is refused', () => {
    expect(after().pr()).toEqual(PASS)
    for (const text of [() => 'a new feature', () => '**Fixes full run**: 0123456789ab', (lab) => `**Fixes full run**: ${lab.A}`,
      (lab) => `**Fixes batch check**: ${s12(lab.A)}`]) {
      const lab = after(text)
      expect(lab.pr().lines).toEqual([toldLine(lab)])
    }
  })
  it('a line that is not committed does not count', () => {
    const lab = after(() => 'a new feature')
    lab.story('12.7', `**Fixes full run**: ${s12(lab.A)}`)
    expect(lab.pr().lines).toEqual([toldLine(lab)])
  })
  it('a story whose file was there at the red run is refused, also with the line and a new file name', () => {
    const lab = new Lab()
    const red = Object.setPrototypeOf(lab, Red.prototype)
    red.proven()
    red.story('12.7', 'planned', 'login')
    red.A = red.commit('the code', 'src/a.js')
    red.green()
    red.fullRun()
    red.git('rm', '-q', `docs/epics/${EPIC}/stories/STORY-12.7-login.md`)
    red.story('12.7', `**Fixes full run**: ${s12(red.A)}`)
    const C = red.commit('late work', 'src/late.js')
    red.record({ kind: 'own-tests', story: '12.7', what: 'own' })
    red.link(red.A, C)
    expect(red.pr().lines).toEqual([refused(red)])
  })
  it('the line of a green full run opens nothing', () => {
    const lab = after(undefined, { run: { what: 'pass', exit: 0 }, save: false })
    expect(lab.pr().lines).toEqual([refused(lab)])
  })
  it('a story built before the run may be fixed after it; its own-tests must be green, and written before the run', () => {
    const story = (over, late = false) => {
      const lab = new Lab()
      const red = Object.setPrototypeOf(lab, Red.prototype)
      red.proven()
      red.A = red.commit('the code', 'src/a.js')
      red.green()
      const own = () => red.record({ kind: 'own-tests', story: '12.7', what: 'own', commit: red.A, ...over })
      if (!late) own()
      red.fullRun()
      if (late) own()
      const C = red.commit('its fix', 'src/a.js')
      red.record({ kind: 'own-tests', story: '12.7', what: 'own' })
      red.link(red.A, C)
      return red
    }
    expect(story().pr()).toEqual(PASS)
    for (const lab of [story({ exit: 1 }), story({ clean: false }), story({}, true)]) {
      expect(lab.pr().lines).toEqual([toldLine(lab)])
    }
  })
})

describe('DW-5: rerun.mjs takes the list the full check saved', () => {
  /** A red run with stand-in commands; `touched`: what commands.checksForChange prints. */
  const setUp = ({ touched = 'c\n', map = true, units = true, ...options } = {}) => {
    const out = realpathSync(mkdtempSync(join(tmpdir(), 'kit-chain-out-')))
    scratch.push(out)
    writeFileSync(join(out, 'touched'), touched)
    const before = { ...COMMANDS }
    Object.assign(COMMANDS, { failureList: 'echo never; exit 9', runChecks: `cat "$SAEN_FILES" | tee '${out}/ran'`,
      checksForChange: `test -f "$SAEN_MAP_DIR/map.json" && cat '${out}/touched'` })
    try {
      const lab = new Red({ settings: { ...SETTINGS, commands: { ...COMMANDS } }, ...options })
      lab.commands = { ...COMMANDS }
      mkdirSync(join(out, 'map'))
      writeFileSync(join(out, 'map', 'map.json'), '{}')
      if (map) expect(saveMap(join(out, 'map'), lab.A, lab.system, { chain: true })).toHaveProperty('dir')
      if (units) lab.units()
      lab.ran = () => (existsSync(join(out, 'ran')) ? readFileSync(join(out, 'ran'), 'utf8') : null)
      lab.go = (...args) => {
        const r = spawnSync(process.execPath, [join(CORE, 'rerun.mjs'), '--epic', EPIC, ...args], { cwd: lab.repo,
          encoding: 'utf8', env: { PATH: process.env.PATH, HOME: lab.root, TMPDIR: out, SAEN_STATE_DIR: lab.state } })
        return { status: r.status, all: r.stdout + r.stderr }
      }
      return lab
    } finally {
      Object.assign(COMMANDS, before)
    }
  }
  it('with no --run it runs the saved failures and the touched checks, and the PR rule passes', () => {
    const lab = setUp()
    const r = lab.go('--since', lab.A)
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toBe('a\nb\nc\n')
    expect([...readLinks({ top: lab.repo, epic: EPIC }, lab.system).values()]).toMatchObject([
      { since: lab.A, commit: lab.C1, checks: ['a', 'b', 'c'] }])
    expect(lab.pr()).toEqual(PASS)
  })
  it('with --run the saved list still says what runs; a second fix continues from the first re-run', () => {
    const lab = setUp()
    const r = lab.go('--run', lab.root, '--since', lab.A) // commands.failureList would fail here
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toBe('a\nb\nc\n')
    const C2 = lab.commit('fix two', 'src/b.js')
    lab.units({}, lab.commands)
    const next = lab.go('--since', lab.C1)
    expect(next.status, next.all).toBe(0)
    expect(lab.ran()).toBe('c\n')
    expect(lab.head()).toBe(C2)
    expect(lab.pr()).toEqual(PASS)
  })
  it.each([
    ['units that are not green', { units: false }, [1, 'the unit tests are not green']],
    ['a list that is not complete', { list: { complete: false } }, [1, 'is not complete: run the full check']],
    ['SHARED', { touched: 'c\nShared\n' }, [3, 'says SHARED']],
    ['FULL', { touched: 'FULL\n' }, [3, 'says FULL']],
    ['no map', { map: false }, [3, 'there is no map yet']],
    ['no check named for changed code', { touched: '' }, [3, 'named no check for changed code']],
  ])('%s: nothing runs', (_name, options, [status, text]) => {
    const lab = setUp(options)
    const r = lab.go('--since', lab.A)
    expect([r.status, r.all.includes(text)], r.all).toEqual([status, true])
    expect(lab.ran()).toBe(null)
    expect(lab.pr().ok).toBe(false)
  })
  it('--since a commit with neither the run nor a passing re-run is refused', () => {
    const lab = setUp()
    const r = lab.go('--since', lab.base)
    expect(r.status).toBe(1)
    expect(r.all).toContain(`use --since ${s12(lab.A)}`)
  })
  it('kit 1.8.5 A7: after a passing re-run the refusal names the commit of that re-run', () => {
    const lab = setUp()
    expect(lab.go('--since', lab.A).status).toBe(0)
    lab.commit('fix two', 'src/b.js')
    lab.units({}, lab.commands)
    const r = lab.go('--since', lab.base)
    expect([r.status, r.all]).toEqual([1, expect.stringContaining(`use --since ${s12(lab.C1)}`)])
    expect(lab.go('--since', lab.C1).status).toBe(0)
  })
  it('kit 1.8.5 S3: with no fix it runs the whole saved list on the red run\'s code, without a map, and the PR rule passes', () => {
    const lab = setUp({ map: false })
    lab.git('reset', '-q', '--hard', lab.A)
    lab.units({}, lab.commands)
    lab.part('screens', {}, lab.commands)
    expect(lab.pr().ok).toBe(false)
    const r = lab.go('--since', lab.A)
    expect(r.status, r.all).toBe(0)
    expect(lab.ran()).toBe('a\nb\n')
    expect(lab.pr()).toEqual(PASS)
  })
})

describe('kit 1.8.5 S3: a re-run of the whole list on the red run\'s own code', () => {
  const onRed = (options) => {
    const lab = new Red(options)
    lab.git('reset', '-q', '--hard', lab.A)
    return lab
  }
  const isFail = (lab) => `checks: the full run on ${s12(lab.A)} is fail: fix every check that node .saen/full-check.mjs ` +
    'status names; it also says whether a re-run is enough'
  it('clears it, on its commit and on one that only adds documents', () => {
    const lab = onRed()
    expect(lab.pr().lines).toEqual([isFail(lab)])
    lab.link(lab.A, lab.A, { checks: ['a', 'b'] })
    expect(lab.pr()).toEqual(PASS)
    lab.commit('status', `docs/epics/${EPIC}/STATUS.md`)
    expect(lab.pr()).toEqual(PASS)
    const later = onRed()
    const D = later.commit('status', `docs/epics/${EPIC}/STATUS.md`)
    later.link(later.A, D, { checks: ['a', 'b'] })
    expect(later.pr()).toEqual(PASS)
  })
  it.each([
    ['a list that left one out', { checks: ['a'] }],
    ['a dirty tree', { clean: false }],
    ['other commands', { commands: commandHashes({ ...COMMANDS, runChecks: 'true' }) }],
    ['no line in the links store', { checks: null }],
    ['a red one', { verdict: 'fail', exit: 1, checks: null }],
    ['one that ran nothing', { verdict: 'empty', failed: 0, touched: 0, checks: null }],
    ['one from before the full run', { time: '2026-12-09T00:00:00.000Z' }],
  ])('does not count: %s', (_name, over) => {
    const lab = onRed()
    lab.link(lab.A, lab.A, over)
    expect(lab.pr().lines).toEqual([isFail(lab)])
  })
  it('nor with red units, with a fix after it, or for a list that is not complete', () => {
    const red = onRed()
    red.link(red.A, red.A)
    red.units({ exit: 1 })
    expect(red.pr().ok).toBe(false)
    const fixed = onRed()
    fixed.link(fixed.A, fixed.A)
    fixed.commit('a fix', 'src/a.js')
    fixed.green()
    expect(fixed.pr().lines).toEqual([expect.stringContaining('no passing re-run continues the chain')])
    const cut = onRed({ list: { complete: false } })
    cut.link(cut.A, cut.A)
    expect(cut.pr().lines).toEqual([isFail(cut)])
  })
  it('a newer red full run on the same code is not cleared by a re-run from before it', () => {
    const lab = onRed()
    lab.link(lab.A, lab.A)
    lab.fullRun({ time: '2026-12-10T02:00:00.000Z' })
    expect(lab.pr().lines).toEqual([isFail(lab)])
    lab.link(lab.A, lab.A, { time: '2026-12-10T03:00:00.000Z' })
    expect(lab.pr()).toEqual(PASS)
  })
})

describe('kit 1.8.5 S4 and A3: a re-run that had nothing to run', () => {
  const EMPTY = { verdict: 'empty', failed: 0, touched: 0, checks: null }
  /** A green full run on A, then a commit of these paths, each with a fail-before proof when it is a test file. */
  const after = (paths, over = {}, settings) => {
    const lab = new Red({ run: { what: 'pass', exit: 0 }, save: false, ...(settings ? { settings } : {}) })
    lab.git('reset', '-q', '--hard', lab.A)
    for (const path of paths) path.startsWith('tests/') ? lab.proven(lab.base, path) : lab.write(path, 'more\n')
    lab.T = lab.commit('more')
    lab.link(lab.A, lab.T, { ...EMPTY, ...over })
    return lab
  }
  it.each([[['tests/new.test.mjs']], [['README.md']], [['docs/guide.md', 'tests/new.test.mjs']]])('%j: it is a link and ' +
    'the light check', (paths) => {
    const lab = after(paths)
    expect(lab.pr()).toEqual(PASS)
    expect(lab.batch()).toEqual(PASS)
  })
  it.each([
    ['a code file too', ['tests/new.test.mjs', 'src/b.js'], {}],
    ['code alone', ['src/b.js'], {}],
    ['a dirty tree', ['tests/new.test.mjs'], { clean: false }],
    ['other commands', ['tests/new.test.mjs'], { commands: commandHashes({ ...COMMANDS, checksForChange: 'true' }) }],
    ['no green units', ['tests/new.test.mjs'], { units: false }],
    ['a count that is not 0', ['tests/new.test.mjs'], { touched: 1 }],
    ['FULL', ['tests/new.test.mjs'], { verdict: 'full', exit: 3 }],
  ])('refused: %s', (_name, paths, over) => {
    const lab = after(paths, over)
    expect(lab.pr().ok).toBe(false)
    expect(lab.batch().ok).toBe(false)
  })
  it('red units on its commit refuse it, and so does a red full run before it', () => {
    const lab = after(['tests/new.test.mjs'])
    lab.units({ exit: 1 })
    expect(lab.pr().ok).toBe(false)
    const red = new Red()
    red.git('reset', '-q', '--hard', red.A)
    red.proven(red.base, 'tests/new.test.mjs')
    red.link(red.A, red.commit('a test'), EMPTY)
    expect(red.pr().lines).toEqual([expect.stringContaining('left out 2 of the checks')])
  })
  it('a pattern for test files that only the branch sets does not widen it', () => {
    const lab = after(['lib/x.js'])
    lab.write('.saen/process.json', JSON.stringify({ ...SETTINGS, checks: { testFiles: ['lib/**'] } }))
    lab.link(lab.A, lab.commit('patterns'), EMPTY)
    expect(lab.pr().ok).toBe(false)
  })
  it('the 1.8.4 rules still refuse it', () => {
    const { unitAll, ...old } = COMMANDS
    expect(unitAll).toBeTruthy()
    const lab = after(['tests/new.test.mjs'], {}, { ...SETTINGS, commands: old })
    expect(lab.pr().lines).toContain(`checks: the re-run on ${s12(lab.T)} ran no check over a code change: ${FULL}`)
  })
})

describe('kit 1.8.5 A4: one line for a commit after the full run', () => {
  it('the chain names the re-run; no line asks for a batch check of the same commit', () => {
    const lab = new Red()
    lab.units()
    expect(lab.pr().lines).toEqual([`checks: no passing re-run continues the chain from ${s12(lab.A)} to ${s12(lab.C1)}: ` +
      `run node .saen/rerun.mjs --since ${s12(lab.A)}`])
    expect(lab.batch().lines).toEqual([expect.stringContaining('has no green batch check')]) // the batch rule keeps its own
  })
  it('a commit up to the full run: its own red full run with a complete list covers its red batch check (1.8.8, 112.3 DW-8)', () => {
    const lab = new Red()
    lab.part('screens', { commit: lab.A, exit: 1 })
    lab.units()
    const { lines } = lab.pr()
    expect(lines).toEqual([`checks: no passing re-run continues the chain from ${s12(lab.A)} to ${s12(lab.C1)}: ` +
      `run node .saen/rerun.mjs --since ${s12(lab.A)}`])
  })
})

describe('kit 1.8.5 A8: a full run that passed is the screens check of its commit', () => {
  const lab = (run = {}, units = true) => {
    const one = new Lab()
    one.X = one.commit('one', 'src/a.js')
    one.Y = one.commit('two', 'src/b.js')
    if (units) one.units()
    one.record({ kind: 'full-run', what: 'pass', ...run })
    return one
  }
  it('it covers the commits up to it, and a red screens line from before it', () => {
    expect(lab().batch()).toEqual(PASS)
    const one = lab()
    one.part('screens', { exit: 1, time: '2026-12-09T00:00:00.000Z' })
    expect(one.batch()).toEqual(PASS)
  })
  it.each([
    ['a cut one', { what: 'cut', files: [{ path: 'a', sha256: sha256('a') }] }], ['a red one', { what: 'fail', exit: 1 }],
    ['a dirty tree', { clean: false }], ['another epic', { epic: '13-y' }], ['a signal', { signal: 'SIGTERM' }],
    ['an exit code', { exit: 1 }], ['another commit', { commit: 'c'.repeat(40) }],
  ])('not: %s', (_name, run) => {
    expect(lab(run).batch().lines).toEqual([expect.stringContaining('has no green batch check'), expect.stringContaining('has no green batch check')])
  })
  it('not without the units, for a commit after it, or with a later red check or full run on its commit', () => {
    expect(lab({}, false).batch().lines).toEqual([expect.stringContaining('the unit tests are not green')])
    const next = lab()
    next.commit('three', 'src/c.js')
    next.units()
    expect(next.batch().lines).toEqual([expect.stringContaining('(three) has no green batch check')])
    const red = lab()
    red.part('screens', { exit: 1 })
    expect(red.batch().ok).toBe(false)
    const again = lab()
    again.record({ kind: 'full-run', what: 'fail', exit: 1, time: '2026-12-10T05:00:00.000Z' })
    expect(again.batch().ok).toBe(false)
  })
})

describe('kit 1.9.2 (story 113.1 DW-2): the merge gate reads the labels and the fix stories committed on the tip', () => {
  it('batchLabels gives the first Batch label of each story (none, or two files: null); fixIds the one-line fixes', () => {
    const lab = new Lab()
    const stories = `docs/epics/${EPIC}/stories`
    lab.write(`${stories}/STORY-12.1-a.md`, '# 12.1\n\n**Status**: Approved\n**Batch**: 2b\n')
    lab.write(`${stories}/STORY-12.2-a.md`, '# 12.2\n\n**Batches**: 3, 4\n')
    lab.write(`${stories}/STORY-12.3-a.md`, '# 12.3\n\n**Fixes batch check**: 0123456789ab\n')
    lab.write(`${stories}/STORY-12.4-a.md`, '# 12.4\n\n**Batch**: 1\n')
    lab.write(`${stories}/STORY-12.4-b.md`, '# 12.4 again\n\n**Batch**: 1\n')
    lab.write(`${stories}/STORY-12.5-a.md`, '# 12.5\n\n**Fixes batch check**: not a commit\n')
    const tip = lab.commit('stories')
    const git = (...args) => lab.system.git(lab.repo, args)
    expect(Object.fromEntries(batchLabels(git, tip, EPIC))).toEqual({ '12.1': '2b', '12.2': '3', '12.3': null, '12.4': null,
      '12.5': null })
    expect([...fixIds(git, tip, EPIC)]).toEqual([['12.3', '0123456789ab']])
    expect(batchLabels(git, lab.base, EPIC).size).toBe(0)
  })
})
