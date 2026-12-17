/**
 * process-kit-check-gate-batch.test.mjs — story 111.9: the batch rule on the batch records, the fix of a red batch
 * check, the PR's base and other epics' documents (DW-1, DW-6 to DW-9; the rulings R12, R13, R14, R17 and R19).
 *
 * Each test makes a throwaway repo (main with the batch commands in its committed settings, then the integration branch
 * feature/epic-12-x) and a state folder of its own. Batch lines are added with batch-records.mjs appendPart, as
 * batch-check.mjs adds them. Nothing is run but git, the gate and, in one test, the command guard.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const GUARD = join(__dirname, '..', '..', 'kit', 'guard', '.saen')
const { SYSTEM, batchGate, prChecks, guardBatch, mergeGate, prBaseName, prHead, main } =
  await import(join(CORE, 'check-gate.mjs'))
const { append, PROBED } = await import(join(CORE, 'check-records.mjs'))
const { appendPart, commandHash } = await import(join(CORE, 'batch-records.mjs'))
const { classify } = await import(join(GUARD, 'approvals-git.mjs'))
const { epicRules } = await import(join(CORE, 'chain-links.mjs'))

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
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-gate-batch-')))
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
  units(over) {
    for (const part of ['units', 'units-shared']) this.part(part, over)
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

const noBatch = (sha, subject, { kind = 'merge', on = '', from = '' } = {}) =>
  `checks: batch ${kind} ${s12(sha)} (${subject}) has no green batch check${on}; run node .saen/batch-check.mjs --epic ` +
  `${EPIC}${from}`
const noUnits = (sha, reason) => `checks: the unit tests are not green on ${s12(sha)} (${reason}): ${UNITS}`
const NONE = 'units: no record; units-shared: no record'

describe('DW-1: with unitAll on the default branch the batch rule reads the batch records', () => {
  it('no record: the merge and the units are named; every part green on the merge passes; each part is needed', () => {
    const lab = new Lab()
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
    const M = lab.merge('12.1')
    expect(lab.batch()).toEqual({ ok: false, lines: [noBatch(M, 'merge story 12.1'), noUnits(M, NONE)] })
    lab.part('units')
    lab.part('screens')
    expect(lab.batch().lines).toEqual([noUnits(M, 'units-shared: no record')])
    lab.part('units-shared')
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
    lab.part('units', { exit: 1 })
    expect(lab.batch().lines).toEqual([noUnits(M, 'units: exit 1')])
  })
  it('a light-check record no longer counts', () => {
    const lab = new Lab()
    const M = lab.merge('12.1')
    lab.record()
    expect(lab.batch().lines).toEqual([noBatch(M, 'merge story 12.1'), noUnits(M, NONE)])
  })
  it('kit 1.9.2 (113.1 DW-1, DW-5): a story branch or worktree is made while the check runs and while it is red', () => {
    const lab = new Lab()
    lab.merge('12.1')
    const gits = [{ cwd: lab.repo, override: undefined,
      args: ['worktree', 'add', `${lab.repo}-n`, '-b', 'story/12.3-x'].map((value) => ({ value, literal: true })) }]
    expect(lab.batch().ok).toBe(false) // running: no record yet
    expect(guardBatch(gits, classify, lab.system)).toBeNull()
    lab.green({ exit: 1 })
    expect(lab.batch().ok).toBe(false) // red
    expect(guardBatch(gits, classify, lab.system)).toBeNull()
  })
  it.each([['exit 2', { exit: 2 }, 'exit 2'], ['a signal', { exit: 130, signal: 'SIGINT' }, 'stopped by SIGINT'],
    ['a dirty tree', { clean: false }, 'the tree was not clean or HEAD moved'],
    ['a selection that ran nothing', { checks: 0 }, 'no check ran']])('a screens line with %s is not green', (_n, over, why) => {
    const lab = new Lab()
    const M = lab.merge('12.1')
    lab.units()
    lab.part('screens')
    lab.part('screens', over) // the newest line decides
    expect(lab.batch().lines).toEqual([noBatch(M, 'merge story 12.1', { on: ` (on ${s12(M)}: ${why})` })])
  })
  it('documents after the merge keep it green; code after it does not', () => {
    const lab = new Lab()
    lab.merge('12.1')
    lab.green()
    lab.commit('status', `docs/epics/${EPIC}/STATUS.md`)
    lab.commit('report', 'docs/releases/1.0.0.md')
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
    const C = lab.commit('a fix', 'src/fix.js')
    expect(lab.batch().lines).toEqual([noBatch(C, 'a fix', { kind: 'commit' }), noUnits(C, NONE)])
  })
  it('a store that cannot be read is a line, never a pass', () => {
    const lab = new Lab()
    lab.merge('12.1')
    lab.green()
    writeFileSync(join(lab.state, 'check-records', `${SYSTEM.repo(lab.repo).repo}.batches.jsonl`), '{}\n')
    expect(lab.batch()).toMatchObject({ ok: false, lines: [expect.stringContaining('the batch records cannot be read')] })
  })
})

describe('R12: the ways to make a batch line say more than it proves', () => {
  it('a base that leaves out an earlier merge: it is named, with the --base that takes it in', () => {
    const lab = new Lab()
    const M1 = lab.merge('12.1')
    lab.merge('12.2')
    lab.green({ base: M1 })
    expect(lab.batch().lines).toEqual([noBatch(M1, 'merge story 12.1')])
    lab.commit('status', `docs/epics/${EPIC}/STATUS.md`) // now a batch check would start from M2, which is green
    expect(lab.batch().lines).toEqual([noBatch(M1, 'merge story 12.1', { from: ` --base ${s12(lab.base)}` })])
    lab.part('screens', { base: lab.base })
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
  })
  it('a base on the merged story branch: the merge is covered, the story\'s own commit is not', () => {
    const lab = new Lab()
    lab.git('branch', 'story/12.2-a')
    lab.merge('12.1')
    lab.git('checkout', '-q', 'story/12.2-a')
    const own = lab.commit('story 12.2', 'src/12.2.js')
    lab.git('checkout', '-q', BRANCH)
    lab.git('merge', '-q', '--no-ff', '-m', 'merge story 12.2', 'story/12.2-a')
    lab.green({ base: own })
    expect(lab.batch().lines).toEqual([noBatch(own, 'story 12.2', { kind: 'commit' })])
  })
  it('scope full covers every ancestor, whatever its base', () => {
    const lab = new Lab()
    const M1 = lab.merge('12.1')
    lab.merge('12.2')
    lab.units()
    lab.part('screens', { base: M1, scope: 'full', checks: null })
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
  })
  it('a branch that changes its commands: its lines do not count, and the line says why', () => {
    const lab = new Lab()
    const quiet = { ...COMMANDS, unitAll: 'true', unitShared: 'true', checksForChange: 'true' }
    const C = lab.commit('quiet commands', '.saen/process.json', JSON.stringify({ ...SETTINGS, commands: quiet }))
    for (const part of ['units', 'units-shared', 'screens']) lab.part(part, {}, quiet)
    const other = 'ran other commands than the default branch sets'
    expect(lab.batch().lines).toEqual([noBatch(C, 'quiet commands', { kind: 'commit' }),
      noUnits(C, `units: ${other}; units-shared: ${other}`)])
  })
  it('a line of a commit that is not in the history, or of another epic, covers nothing', () => {
    const lab = new Lab()
    lab.merge('12.1')
    lab.green({ epic: '13-y' })
    lab.git('checkout', '-q', '-b', 'side')
    const side = lab.commit('side', 'src/side.js')
    lab.git('checkout', '-q', BRANCH)
    lab.green({ commit: side })
    expect(lab.batch().lines).toHaveLength(2)
  })
  it('a move of code into the epic\'s folder, and a subject that looks like a commit, are still code', () => {
    const lab = new Lab()
    lab.onMain('code', 'src/old.js', 'a long enough file to be seen as a move\n'.repeat(5))
    lab.git('reset', '-q', '--hard', 'main')
    lab.git('mv', 'src/old.js', `docs/epics/${EPIC}/old.js`)
    const moved = lab.commit('move it')
    const odd = lab.commit(`\x1e${'a'.repeat(40)} ${'b'.repeat(40)}`, 'src/odd.js', 'x\n')
    const { lines } = lab.batch()
    expect(lines).toHaveLength(3)
    expect([lines[0], lines[1]].map((line) => /commit (\w+)/.exec(line)[1])).toEqual([moved, odd].map(s12))
  })
  it('two default refs with different commands: refused', () => {
    const lab = new Lab()
    lab.git('update-ref', 'refs/remotes/origin/main', 'main')
    lab.onMain('other commands', '.saen/process.json',
      JSON.stringify({ ...SETTINGS, commands: { ...COMMANDS, unitAll: 'other' } }))
    lab.git('update-ref', 'refs/remotes/origin/master', 'main')
    lab.merge('12.1')
    lab.green()
    expect(lab.batch().lines).toEqual(['checks: the default branches set different batch check commands: make them the same'])
  })
  it('the default branch moves while the rule reads it: it is refused, never read by halves', () => {
    const lab = new Lab()
    lab.merge('12.1')
    lab.green()
    const next = lab.onMain('other commands', '.saen/process.json',
      JSON.stringify({ ...SETTINGS, commands: { ...COMMANDS, unitAll: 'other' } }))
    lab.git('update-ref', 'refs/heads/main', lab.base)
    let reads = 0
    const git = (top, args) => {
      const got = lab.system.git(top, args)
      if (args.includes('refs/heads/main') && ++reads === 1) lab.git('update-ref', 'refs/heads/main', next)
      return got
    }
    expect(batchGate({ repo: lab.repo, epic: EPIC }, { ...lab.system, git })).toEqual({ ok: false,
      lines: ['checks: the default branch moved while it was read: run this again'] })
    expect(reads).toBeGreaterThan(0)
  })
})

describe('DW-9 and R13: an epic in progress keeps the 1.8.4 rules', () => {
  const OLD = { layers: ['core', 'guard'] }
  const light = (sha) => `checks: batch merge ${s12(sha)} (merge story 12.1) has no light-check record; run the batch's ` +
    `light check: node .saen/broker.mjs run --record light-check --epic ${EPIC} -- <command>`
  const advice = 'checks: the default branch sets commands.unitAll and this branch does not: merge the default branch, ' +
    'then run node .saen/batch-check.mjs'
  it('1.8.4 records pass the batch rule and the PR rule after main sets unitAll; merging main brings the new rules', () => {
    const lab = new Lab({ settings: OLD })
    lab.proven()
    const M = lab.merge('12.1')
    lab.onMain('kit 1.8.5 settings', '.saen/process.json', JSON.stringify(SETTINGS))
    expect(lab.batch().lines).toEqual([light(M), advice])
    lab.record()
    lab.record({ kind: 'full-run', what: 'pass' })
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
    expect(epicRules({ top: lab.repo, tip: M }, lab.system)).toEqual({ now: false, advice })
    lab.git('merge', '-q', '--no-ff', '-m', 'merge main', 'main')
    expect(epicRules({ top: lab.repo, tip: lab.head() }, lab.system)).toEqual({ now: true, advice: null })
    expect(lab.batch().lines[0]).toBe(noBatch(lab.head(), 'merge main')) // kit 1.8.5 A8: the full run covers M
    lab.green()
    expect(lab.batch()).toEqual({ ok: true, lines: [] })
  })
  it('a 1.8.4 epic does not pass on batch lines alone', () => {
    const lab = new Lab({ settings: OLD })
    const M = lab.merge('12.1')
    lab.green()
    expect(lab.batch().lines).toEqual([light(M)])
  })
  it('a branch that takes unitAll out keeps the 1.8.5 rules; a default branch that takes it out refuses', () => {
    const lab = new Lab()
    lab.commit('no unitAll', '.saen/process.json', JSON.stringify(OLD))
    lab.record()
    expect(lab.batch().lines.at(-1)).toBe(advice)
    lab.onMain('main takes unitAll out', '.saen/process.json', JSON.stringify(OLD))
    expect(lab.batch().lines).toEqual(['checks: the default branch no longer sets commands.unitAll: merge the default branch'])
  })
})

describe('DW-8 and R17: the fix of a red batch check', () => {
  /** A red batch check on the merge of 12.1, then `story` committed with `line(red)`. */
  const redLab = ({ over = { exit: 1 }, id = '12.5', line = (red) => `**Fixes batch check**: ${s12(red)}` } = {}) => {
    const lab = new Lab()
    lab.red = lab.merge('12.1')
    lab.part('units', over)
    lab.part('units-shared')
    lab.part('screens')
    if (line !== null) {
      lab.story(id, line(lab.red))
      lab.commit('the fix story')
    }
    return lab
  }
  const NO = 'may not start as the fix of the red batch check: '
  const why = (lab, ...starts) => lab.batch({ starts }).lines.at(-1)
  it('the story that names the red commit may start; any other is named; the guard (1.9.2) refuses neither', () => {
    const lab = redLab()
    expect(lab.batch({ starts: ['12.5'] })).toEqual({ ok: true, lines: [] })
    expect(why(lab, '12.6')).toBe(`checks: story 12.6 ${NO}it has no one committed story file`)
    expect(lab.batch().ok).toBe(false)
    expect(lab.batch({ starts: ['12.5', '12.6'] }).lines).toContain('checks: one story at a time may fix a red batch check')
    const gits = (name) => [{ cwd: lab.repo, args: ['branch', name].map((value) => ({ value, literal: true })) }]
    expect(guardBatch(gits('story/12.5-fix'), classify, lab.system)).toBeNull()
    expect(guardBatch(gits('story/12.6-x'), classify, lab.system)).toBeNull()
  })
  it('no batch check on record: every story is refused, and nothing is said of a fix', () => {
    const lab = new Lab()
    const M = lab.merge('12.1')
    lab.story('12.5', `**Fixes batch check**: ${s12(M)}`)
    lab.commit('the fix story')
    expect(lab.batch({ starts: ['12.5'] }).lines).toEqual([noBatch(M, 'merge story 12.1'), noUnits(lab.head(), NONE)])
  })
  it.each([['stopped by a signal', { exit: 130, signal: 'SIGINT' }], ['on a dirty tree', { exit: 1, clean: false }],
    ['that could not start', { exit: 127 }]])('a check %s is no red check to fix', (_name, over) => {
    expect(redLab({ over }).batch({ starts: ['12.5'] }).ok).toBe(false)
  })
  it('a line that is not committed, or only on another branch', () => {
    const lab = redLab({ line: null })
    lab.story('12.5', `**Fixes batch check**: ${s12(lab.red)}`)
    expect(why(lab, '12.5')).toContain('it has no one committed story file')
    lab.git('checkout', '-q', '-b', 'elsewhere')
    lab.commit('the fix story')
    lab.git('checkout', '-q', BRANCH)
    expect(why(lab, '12.5')).toContain('it has no one committed story file')
  })
  it.each([['another commit', () => '**Fixes batch check**: 0123456789ab'], ['a full id', (red) => `**Fixes batch check**: ${red}`],
    ['two lines', (red) => `**Fixes batch check**: ${s12(red)}\n**Fixes batch check**: ${s12(red)}`],
    ['the line inside a sentence', (red) => `see **Fixes batch check**: ${s12(red)}`]])('%s does not count', (_name, line) => {
    expect(why(redLab({ line }), '12.5')).toContain('its committed story file needs the one line')
  })
  it('a story planned before the check, also under a new file name, does not count', () => {
    const lab = new Lab()
    lab.story('12.5', 'planned long ago', 'login')
    lab.commit('the plan')
    const red = lab.merge('12.1')
    lab.units({ exit: 1 })
    lab.git('rm', '-q', `docs/epics/${EPIC}/stories/STORY-12.5-login.md`)
    lab.story('12.5', `**Fixes batch check**: ${s12(red)}`, 'other')
    lab.commit('now it is a fix')
    expect(why(lab, '12.5')).toBe(`checks: story 12.5 ${NO}its story file was already there on ${s12(red)}`)
  })
  it('one story at a time: a second one is refused, also when the first one lost its line but keeps its branch', () => {
    const lab = redLab()
    lab.git('branch', 'story/12.5-fix')
    lab.story('12.6', `**Fixes batch check**: ${s12(lab.red)}`)
    lab.commit('a second fix')
    expect(why(lab, '12.6')).toContain('story 12.5 is its fix already')
    expect(why(lab, '12.5')).toContain('story 12.6 is its fix already')
    lab.story('12.5', 'given up')
    lab.commit('12.5 is given up')
    expect(why(lab, '12.6')).toContain('story 12.5 is its fix already')
    lab.git('branch', '-q', '-D', 'story/12.5-fix')
    expect(lab.batch({ starts: ['12.6'] })).toEqual({ ok: true, lines: [] })
  })
  it('an old red commit with code after it opens nothing', () => {
    const lab = redLab()
    const M2 = lab.merge('12.2')
    expect(lab.batch({ starts: ['12.5'] }).lines).toEqual([
      noBatch(M2, 'merge story 12.2'), noUnits(M2, NONE)])
  })
})

/** An epic whose code is on A with a green batch check, its fail-before proof and a green full run. */
function prLab() {
  const lab = new Lab()
  lab.proven()
  lab.A = lab.commit('the code', 'src/a.js')
  lab.green()
  lab.record({ kind: 'full-run', what: 'pass' })
  return lab
}

describe('DW-7 and R19: documents of another epic', () => {
  const README = 'docs/epics/13-y/README.md'
  it('that came from the default branch void nothing, also after it has moved on', () => {
    const lab = prLab()
    lab.onMain('epic 13', README)
    lab.git('merge', '-q', '--no-ff', '-m', 'merge main', 'main')
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
    lab.onMain('epic 13, later', README)
    expect(lab.pr()).toEqual({ ok: true, lines: [] })
  })
  it('the same file changed by hand voids the full run and needs a batch check', () => {
    const lab = prLab()
    lab.onMain('epic 13', README)
    lab.git('merge', '-q', '--no-ff', '-m', 'merge main', 'main')
    const hand = lab.commit('by hand', README)
    const { lines } = lab.pr()
    expect(lines).toContain(`checks: no passing re-run continues the chain from ${s12(lab.A)} to ${s12(hand)}: ` +
      `run node .saen/rerun.mjs --since ${s12(lab.A)}`)
    expect(lines.join('\n')).not.toContain('has no green batch check') // kit 1.8.5 A4: the chain's line is the one
    expect(lab.batch().lines).toContain(noBatch(hand, 'by hand', { kind: 'commit' }))
  })
  it.each(['.saen/hooks.mjs', 'docs/guide.md', 'src/main.js'])('%s from the default branch voids it', (path) => {
    const lab = prLab()
    lab.onMain('main work', path)
    lab.git('merge', '-q', '--no-ff', '-m', 'merge main', 'main')
    expect(lab.pr().lines).toContain(`checks: no passing re-run continues the chain from ${s12(lab.A)} to ${s12(lab.head())}: ` +
      `run node .saen/rerun.mjs --since ${s12(lab.A)}`)
    expect(lab.batch().lines).toContain(noBatch(lab.head(), 'merge main'))
  })
})

describe('DW-6: the PR\'s base', () => {
  const UNDER = 'feature/epic-11-y'
  /** Epic 12 on top of epic 11, whose branch is on origin; only epic 12 has its checks. */
  const stacked = () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '-b', UNDER)
    lab.write('tests/eleven.test.mjs', 'eleven\n')
    lab.under = lab.commit('epic 11', 'src/eleven.js')
    lab.git('update-ref', `refs/remotes/origin/${UNDER}`, lab.under)
    lab.git('checkout', '-q', BRANCH)
    lab.git('reset', '-q', '--hard', UNDER)
    lab.proven(lab.under)
    lab.A = lab.commit('the code', 'src/a.js')
    lab.green({ base: lab.under })
    lab.record({ kind: 'full-run', what: 'pass' })
    return lab
  }
  it('another epic\'s integration branch on origin: only this PR\'s files and commits are judged', async () => {
    const lab = stacked()
    expect(lab.pr({ base: UNDER })).toEqual({ ok: true, lines: [] })
    expect(await main(['pr', '--epic', EPIC, '--base', UNDER], lab.system)).toBe(0)
    expect(await main(['pr', '--base', UNDER, '--epic', EPIC], lab.system)).toBe(2)
    const { lines } = lab.pr()
    expect(lines.some((line) => line.includes('tests/eleven.test.mjs'))).toBe(true)
    expect(lines.some((line) => line.includes(s12(lab.under)))).toBe(true)
  })
  it.each([['this epic\'s own branch', BRANCH], ['a story branch', 'story/11.1-a'], ['one not on origin', 'feature/epic-10-z'],
    ['one that is no ancestor', 'feature/epic-14-w']])('%s: the default branch, and the first line says why', (_name, asked) => {
    const lab = stacked()
    lab.git('update-ref', `refs/remotes/origin/${BRANCH}`, lab.under)
    lab.git('update-ref', 'refs/remotes/origin/story/11.1-a', lab.under)
    lab.git('branch', 'feature/epic-10-z', lab.under)
    lab.git('update-ref', 'refs/remotes/origin/feature/epic-14-w', lab.onMain('elsewhere', 'src/w.js'))
    const { ok, lines } = lab.pr({ base: asked })
    expect(ok).toBe(false)
    expect(lines[0]).toContain(`checks: the base ${asked} is not taken, the default branch is: `)
    expect(lines.slice(1)).toEqual(lab.pr().lines)
  })
  it('a base that is not taken does not refuse a PR that passes on the default branch; it is still said', async () => {
    const lab = prLab()
    expect(lab.pr({ base: 'feature/epic-10-z' })).toMatchObject({ ok: true, lines: [] })
    expect(await main(['pr', '--epic', EPIC, '--base', 'feature/epic-10-z'], lab.system)).toBe(0)
    expect(lab.said.join('')).toContain('the base feature/epic-10-z is not taken')
  })
  it('the words of gh pr create: --base, -B and --base=, the last one counts; one not literal is null', () => {
    const words = (line) => line.split(' ').map((value) => ({ value, literal: !value.includes('$') }))
    for (const [line, base] of [['--base a/b', 'a/b'], ['-B a/b', 'a/b'], ['--base=a/b', 'a/b'], ['-Ba/b', 'a/b'],
      ['-dB a/b --fill', 'a/b'], ['--base x --base y', 'y'], ['-H b --title -B', undefined], ['--head -B', undefined],
      ['--fill', undefined], ['--base $X', null], ['--base=$X', null], ['--title=$X -B a', 'a']]) {
      expect(prBaseName(words(line)), line).toBe(base)
    }
    expect(prHead(words('-B x -H y'))).toBe('y')
  })
  it('the command guard hands the base to the PR check', () => {
    const lab = new Lab()
    const saen = join(lab.root, 'kit', '.saen')
    mkdirSync(saen, { recursive: true })
    for (const from of [CORE, GUARD]) for (const name of readdirSync(from).filter((n) => n.endsWith('.mjs'))) {
      copyFileSync(join(from, name), join(saen, name))
    }
    writeFileSync(join(saen, 'release-report.mjs'), 'export const prGate = (_system, options) => ({ refused: true, ' +
      'lines: [JSON.stringify({ head: options.branch, base: options.base })] })\n')
    const ask = (command) => spawnSync(process.execPath, [join(saen, 'command-guard.mjs')], {
      cwd: lab.repo, encoding: 'utf8', input: JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', cwd: lab.repo, tool_input: { command } }),
      env: { PATH: process.env.PATH, HOME: lab.root, SAEN_STATE_DIR: lab.state },
    })
    for (const flag of [`--base ${UNDER}`, `-B ${UNDER}`, `--base=${UNDER}`]) {
      const r = ask(`gh pr create ${flag} --head ${BRANCH}`)
      expect([r.status, r.stderr.split('\n')[0]], flag).toEqual([2, JSON.stringify({ head: BRANCH, base: UNDER })])
    }
  })
})

describe('R20: a test that was only made stricter', () => {
  it('a listed test that is on the base may pass there; a listed new one, and one not listed, may not', () => {
    const lab = new Lab()
    lab.git('checkout', '-q', 'main')
    lab.write('tests/old.test.mjs', 'old\n')
    lab.base = lab.commit('an old test')
    lab.git('checkout', '-q', BRANCH)
    lab.git('reset', '-q', '--hard', 'main')
    lab.proven(lab.base, 'tests/old.test.mjs', 0)
    lab.commit('code', 'src/a.js')
    const list = (...paths) => lab.commit('list', `docs/epics/${EPIC}/stricter-tests.json`, JSON.stringify({ v: 1,
      tests: paths.map((path) => ({ path, story: '12.1', reason: 'one more case' })) }))
    const passed = 'checks: tests/old.test.mjs passed on the base'
    expect(lab.pr().lines).toContain(passed)
    list('tests/old.test.mjs')
    expect(lab.pr().lines).not.toContain(passed)
    lab.proven(lab.base, 'tests/new.test.mjs', 0)
    list('tests/old.test.mjs', 'tests/new.test.mjs')
    expect(lab.pr().lines).toContain('checks: tests/new.test.mjs passed on the base')
  })
})

describe('kit 1.9.2 final review M1: a merge with no green unit record names the batch check that clears it', () => {
  it('the next story is refused with the line that ends with the batch check command', () => {
    const lab = new Lab()
    lab.git('checkout', '-q', '-b', 'story/12.2-a', BRANCH)
    const tip = lab.commit('story 12.2', 'src/12.2.js')
    lab.git('checkout', '-q', BRANCH)
    const merge = lab.merge('12.1') // no own-tests record of the units on its story tip
    const got = mergeGate({ repo: lab.repo, epic: EPIC, story: '12.2', tip, head: lab.head(BRANCH), into: BRANCH }, lab.system)
    expect(got).toEqual({ ok: false, lines: [`checks: story 12.2 may not merge yet: merge ${s12(merge)} of story 12.1 has ` +
      `no green unit record on its story tip; finish its batch first: node .saen/batch-check.mjs --epic ${EPIC}`] })
  })
})
