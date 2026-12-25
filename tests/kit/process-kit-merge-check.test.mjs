/**
 * process-kit-merge-check.test.mjs — story 112.21: the checks that read a story's files run on the merged commit.
 *
 * Each test makes a git repo in a temporary folder with an integration branch, story branches merged into it, stand-in
 * commands and a state folder of its own; the real merge-check.mjs and broker.mjs run with SAEN_BROKER=off.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'merge-check.mjs')
const { selectReaders, SYSTEM } = await import(SCRIPT)
const { read } = await import(join(CORE, 'check-records.mjs'))
const { readOwed } = await import(join(CORE, 'owed.mjs'))
const { saveMap } = await import(join(CORE, 'change-map.mjs'))
const EPIC = '12-x'
const scratch = []
afterAll(() => scratch.forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']

const story = (id, batch, screens) => `# Story ${id}\n\n**Batch**: ${batch}\n**Screens**: ${screens}\n`

class Lab {
  constructor({ commands = {}, map = true, stories = [['12.1', '1', '/one'], ['12.2', '1', '/two']] } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-merge-check-')))
    scratch.push(this.dir)
    for (const name of ['repo', 'home', 'map', 'out']) mkdirSync(join(this.dir, name), { recursive: true })
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.out = join(this.dir, 'out')
    mkdirSync(this.state, { mode: 0o700 })
    writeFileSync(join(this.dir, 'map', 'held-check'), 'app.js\n')
    const all = {
      unitAll: `cat "$SAEN_FILES" > '${this.out}/units'; pwd > '${this.out}/pwd'; echo units ran`,
      checksForChange: 'echo held-check',
      runChecks: `cat "$SAEN_FILES" > '${this.out}/checks'; echo checks ran`,
      ...commands,
    }
    this.write('.saen/process.json', JSON.stringify({
      commands: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null)) }))
    this.write('.gitignore', 'node_modules\n')
    this.write('app.js', 'export const a = 1\n')
    this.write('app.test.js', "import './app.js'\n")
    this.write('e2e/one.spec.js', "go('/one')\n")
    this.write('e2e/two.spec.js', "go('/two')\n")
    for (const [id, batch, screens] of stories) this.write(`docs/epics/${EPIC}/stories/STORY-${id}-s.md`, story(id, batch, screens))
    this.git('init', '-q', '-b', 'main')
    this.base = this.commit('base')
    this.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    this.env = { PATH: process.env.PATH, HOME: join(this.dir, 'home'), LC_ALL: 'C', SAEN_STATE_DIR: this.state,
      SAEN_BROKER: 'off' }
    this.system = { ...SYSTEM, stateDir: () => this.state, cwd: () => this.repo }
    if (map) expect(saveMap(join(this.dir, 'map'), this.base, this.system)).toHaveProperty('dir')
  }
  write(path, text) {
    mkdirSync(dirname(join(this.repo, path)), { recursive: true })
    writeFileSync(join(this.repo, path), text)
  }
  git(...args) {
    const r = spawnSync('git', [...IDENTITY, ...args], { cwd: this.repo, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`)
    return r.stdout.trim()
  }
  commit(message) {
    this.git('add', '-A')
    this.git('commit', '-q', '--allow-empty', '-m', message)
    return this.git('rev-parse', 'HEAD')
  }
  /** A story branch with the files changed, merged with a merge commit (or fast-forwarded): the merge commit. */
  merge(id, files, { ff = false } = {}) {
    this.git('checkout', '-q', '-B', `story/${id}-s`)
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    this.commit(`feat(${id}): change`)
    this.git('checkout', '-q', `feature/epic-${EPIC}`)
    this.git('merge', '-q', ff ? '--ff-only' : '--no-ff', ...(ff ? [] : ['-m', `merge(${id}): story`]), `story/${id}-s`)
    return this.git('rev-parse', 'HEAD')
  }
  run(args) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: this.repo, encoding: 'utf8', timeout: 90_000,
      env: this.env })
    expect(r.error).toBeUndefined()
    return { ...r, text: r.stdout + r.stderr }
  }
  readers(id) {
    return this.run(['readers', '--epic', EPIC, '--story', id])
  }
  clear(...more) {
    return this.run(['clear', '--epic', EPIC, ...more])
  }
  ran(name) {
    const path = join(this.out, name)
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  }
  records(id) {
    return read({ kind: 'merge-readers', story: id }, this.system)
  }
  summary(id) {
    return this.records(id).findLast((one) => one.what === 'merge-readers summary')
  }
}

describe('DW-1, DW-2, DW-4: the merge commit, its readers, and the run in its own worktree', () => {
  it('runs the unit tests and checks that read the change, at the merge commit, in a kept worktree', () => {
    const lab = new Lab()
    const merge = lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    lab.write('later.txt', 'the next commit\n')
    lab.commit('later')
    const r = lab.readers('12.1')
    expect(r.status, r.text).toBe(0)
    expect(r.stdout).toMatch(/merge-readers: 12\.1: 1 unit files, 1 checks \(0 for earlier stories\), \d+ workers/)
    expect(lab.ran('units')).toBe('app.test.js\n')
    expect(lab.ran('checks')).toBe('held-check\n')
    expect(lab.ran('pwd').trim()).not.toBe(lab.repo)
    expect(lab.summary('12.1')).toMatchObject({ commit: merge, exit: 0 })
    expect(lab.records('12.1').map((one) => one.what).sort()).toContain('merge-readers 12.1 checks')
    expect(lab.git('worktree', 'list').split('\n')).toHaveLength(2) // the epic's own
  }, 90_000)

  it('a changed test file is always run; a file the map does not hold runs the story route checks', async () => {
    const lab = new Lab()
    const merge = lab.merge('12.1', { 'other.js': 'export {}\n', 'new.test.js': '// new\n' })
    const picked = await selectReaders(lab.repo, `${merge}^1`, merge, ['/one'], lab.system)
    expect(picked.units).toContain('new.test.js')
    expect(picked.checks).toEqual(['e2e/one.spec.js', 'held-check'])
    expect(picked.unread).toEqual([])
    const none = await selectReaders(lab.repo, `${merge}^1`, merge, [], lab.system)
    expect(none.unread).toEqual(['other.js'])
  }, 90_000)

  it('a fast-forward counts the story commits and says so; a merged twice story counts the newest merge', () => {
    const lab = new Lab()
    lab.merge('12.1', { 'app.js': 'export const a = 3\n' }, { ff: true })
    const ff = lab.readers('12.1')
    expect(ff.stdout, ff.text).toContain('fast-forward')
    const again = lab.merge('12.1', { 'app.js': 'export const a = 4\n' })
    expect(lab.readers('12.1').status).toBe(0)
    expect(lab.summary('12.1').commit).toBe(again)
  }, 90_000)

  it('refuses a story that is not merged and a tree that is not clean', () => {
    const lab = new Lab()
    expect(lab.readers('12.2').text).toContain('is not merged')
    lab.merge('12.1', { 'app.js': 'export const a = 5\n' })
    lab.write('dirty.js', 'x\n')
    const r = lab.readers('12.1')
    expect(r.status).toBe(1)
    expect(r.text).toContain('not clean')
  }, 90_000)
})

describe('DW-3: the routes of the stories of the batch merged before', () => {
  it('adds their checks and counts them in the plan line', () => {
    const lab = new Lab()
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    lab.merge('12.2', { 'app.js': 'export const a = 3\n' })
    const r = lab.readers('12.2')
    expect(r.status, r.text).toBe(0)
    expect(r.stdout).toMatch(/2 checks \(1 for earlier stories\)/)
    expect(lab.ran('checks')).toBe('held-check\ne2e/one.spec.js\n')
  }, 90_000)
})

describe('DW-5: nothing is green by default', () => {
  it('with no change map the browser part and the unread file are owed and the record says not-checked', () => {
    const lab = new Lab({ map: false, stories: [['12.1', '1', 'none']] })
    const merge = lab.merge('12.1', { 'style.css': 'a{}\n' })
    const r = lab.readers('12.1')
    expect(r.status, r.text).toBe(3) // H5: exit 3 is not checked; the merger goes on
    expect(r.text).toContain('not checked (owed): style.css')
    const record = lab.summary('12.1')
    expect(record).toMatchObject({ result: 'not-checked', commit: merge })
    expect(record.files.map((f) => f.path)).toEqual(['style.css'])
    expect(readOwed({ epic: EPIC }, lab.system)).toMatchObject([{ commit: merge, checks: ['FULL', 'style.css'] }])
    expect(lab.clear().status).toBe(0)
  }, 90_000)
})

describe('119.16 DW-4: no map on this machine (merge-no-map.mjs)', () => {
  it('selectReaders hands findMap\'s answer on: none only when the store holds no map at all', async () => {
    const empty = new Lab({ map: false })
    const one = empty.merge('12.1', { 'app.js': 'export const a = 2\n' })
    expect((await selectReaders(empty.repo, `${one}^1`, one, ['/one'], empty.system)).found)
      .toEqual({ why: 'there is no map yet (a green full run saves one)', none: true })
    const held = new Lab()
    const two = held.merge('12.1', { 'app.js': 'export const a = 2\n' })
    const found = (await selectReaders(held.repo, `${two}^1`, two, ['/one'], held.system)).found
    expect(found).toHaveProperty('dir')
    expect(found).not.toHaveProperty('none')
  }, 90_000)

  it('the only gap is the browser part: exit 0, the no-map line (an unread file beside it: exit 3, DW-5 above)', () => {
    const lab = new Lab({ map: false })
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.readers('12.1')
    expect(r.status, r.text).toBe(0)
    expect(r.stdout).toContain('merge-readers: 12.1: readers: no map on this machine: the browser checks are owed to the batch check')
    expect(lab.summary('12.1')).toMatchObject({ exit: 0, reason: 'no map on this machine' })
    expect(lab.clear().status).toBe(0)
  }, 90_000)
})

describe('DW-6: clear', () => {
  it('passes with no record yet, then blocks on a red story, names later ones, and --accept passes it', () => {
    const lab = new Lab({ commands: { runChecks: 'echo red; exit 1' } })
    expect(lab.clear().status).toBe(0)
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    lab.merge('12.2', { 'app.js': 'export const a = 3\n' })
    const r = lab.readers('12.1')
    expect(r.status).toBe(1)
    expect(r.text).toContain('check again after the fix: 12.2')
    const blocked = lab.clear()
    expect(blocked.status).toBe(1)
    expect(blocked.text).toContain('12.1: its readers are red')
    expect(blocked.text).toContain('12.2: no merge-readers record')
    expect(lab.clear('--accept', 'short').status).toBe(2)
    const accepted = lab.clear('--accept', 'known broken check, fixed in the next story')
    expect(accepted.stdout, accepted.text).toContain('12.1 passed by --accept')
    expect(accepted.status).toBe(1)
    const line = /merge-readers: accepted: 12\.1 at [0-9a-f]{12}: known broken check, fixed in the next story/
    expect(accepted.stdout).toMatch(line)
    const next = lab.clear() // one call only: the story blocks again, and stays listed
    expect(next.text).toContain('12.1: its readers are red')
    expect(next.stdout).toMatch(line)
    expect(lab.readers('12.2').stdout).toMatch(line)
    expect(readdirSync(lab.state, { recursive: true }).some((f) => String(f).includes('override'))).toBe(true)
  }, 90_000)

  it('keeps the --accept reason in `reason`, never in `log`', () => {
    const lab = new Lab({ commands: { runChecks: 'echo red; exit 1' } })
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    lab.readers('12.1')
    lab.clear('--accept', 'known broken check, fixed in the next story')
    const record = lab.records('12.1').find((one) => one.what === 'merge-readers accept')
    expect(record.reason).toBe('known broken check, fixed in the next story')
    expect(record).not.toHaveProperty('log')
  }, 90_000)

  it('does not count merges older than the first record', () => {
    const lab = new Lab()
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    lab.merge('12.2', { 'app.js': 'export const a = 3\n' })
    expect(lab.readers('12.2').status).toBe(0)
    expect(lab.clear().status).toBe(0)
  }, 90_000)
})

describe('review fixes: M11 a fix on the branch, M13 browser specs, M6 the reserved labels, H5 exit 3', () => {
  it('M11: a red story is cleared by a fix committed on the integration branch and readers run again', () => {
    const lab = new Lab({ commands: { runChecks: 'grep -q fixed app.js' } })
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    expect(lab.readers('12.1').status).toBe(1)
    expect(lab.clear().text).toContain('12.1: its readers are red')
    lab.write('app.js', 'export const a = 2 // fixed\n')
    const tip = lab.commit('fix: the check')
    const again = lab.readers('12.1')
    expect(again.status, again.text).toBe(0)
    expect(again.stdout).toContain('checked again at the tip')
    expect(lab.summary('12.1')).toMatchObject({ commit: tip, exit: 0 })
    const cleared = lab.clear()
    expect(cleared.status, cleared.text).toBe(0)
  }, 90_000)

  it('H5: a changed file no check reads (config.yml) is exit 3, not checked', () => {
    const lab = new Lab({ stories: [['12.1', '1', 'none']] })
    lab.merge('12.1', { 'app.js': 'export const a = 2\n', 'config.yml': 'a: 1\n' })
    const r = lab.readers('12.1')
    expect(r.status, r.text).toBe(3)
    expect(r.text).toContain('not checked (owed): config.yml')
    expect(lab.clear().status).toBe(0)
  }, 90_000)

  it('M13: a changed browser spec goes to the checks, never to the unit command', async () => {
    const lab = new Lab()
    const merge = lab.merge('12.1', { 'e2e/login.spec.js': "go('/login')\n", 'app.js': 'export const a = 2\n' })
    const picked = await selectReaders(lab.repo, `${merge}^1`, merge, [], lab.system)
    expect(picked.units).not.toContain('e2e/login.spec.js')
    expect(picked.checks).toContain('e2e/login.spec.js')
    const off = new Lab({ commands: { runChecks: null, checksForChange: null } })
    const other = off.merge('12.1', { 'e2e/login.spec.js': "go('/login')\n" })
    const none = await selectReaders(off.repo, `${other}^1`, other, [], off.system)
    expect(none.units).toEqual([])
    expect(none.unread).toEqual(['e2e/login.spec.js'])
  }, 90_000)

  it.each(['merge-readers summary', 'merge-readers accept'])('M6: broker --record refuses --what %s', (what) => {
    const lab = new Lab()
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    const r = spawnSync(process.execPath, [join(CORE, 'broker.mjs'), 'run', '--record', 'merge-readers', '--story', '12.1',
      '--epic', EPIC, '--what', what, '--', 'true'], { cwd: lab.repo, encoding: 'utf8', env: lab.env, timeout: 60_000 })
    expect(r.status, r.stderr).toBe(2)
    expect(r.stderr).toContain("merge-check.mjs's own label")
    expect(lab.records('12.1')).toEqual([])
  }, 90_000)
})

describe('R114: a unitAll that does not name SAEN_FILES waits for the batch check', () => {
  it('does not run it, says so, and clear does not block; a command that names the variable runs', () => {
    const lab = new Lab({ commands: { unitAll: 'echo every unit; exit 1' } })
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    const r = lab.readers('12.1')
    expect(r.status, r.text).toBe(0)
    expect(r.stdout).toContain('merge-readers: 12.1: units: at the batch check')
    expect(r.text).not.toContain('all units ran')
    expect(lab.records('12.1').map((one) => one.what)).not.toContain('merge-readers 12.1 units')
    expect(lab.clear().status).toBe(0)
    const uses = new Lab()
    uses.merge('12.1', { 'app.js': 'export const a = 2\n' })
    expect(uses.readers('12.1').stdout).not.toContain('units: at the batch check')
    expect(uses.ran('units')).toBe('app.test.js\n')
  }, 90_000)
})

describe('R114: one worktree an epic, set up again only when a lock file or package.json changed', () => {
  const made = () => {
    const lab = new Lab()
    const file = join(lab.repo, '.saen', 'process.json')
    const all = JSON.parse(readFileSync(file, 'utf8'))
    all.commands.worktreeSetup = `mkdir -p node_modules; echo set >> '${lab.out}/setup'`
    writeFileSync(file, JSON.stringify(all))
    lab.commit('setup')
    return lab
  }
  const setups = (lab) => lab.ran('setup').split('\n').filter(Boolean).length
  const trees = (lab) => lab.git('worktree', 'list').split('\n').length - 1
  const change = (lab, files) => {
    lab.merge('12.1', files)
    const r = lab.readers('12.1')
    expect(r.status, r.text).toBe(0)
    return r
  }

  it('keeps the tree, reruns the setup for a manifest only, and clean removes it', () => {
    const lab = made()
    change(lab, { 'app.js': 'export const a = 2\n' })
    const first = lab.ran('pwd')
    const again = change(lab, { 'app.js': 'export const a = 3\n' })
    expect(lab.ran('pwd')).toBe(first)
    expect(again.stdout).toContain('worktreeSetup: not run again')
    expect(setups(lab)).toBe(1)
    lab.merge('12.1', { 'package.json': '{"name":"x"}\n' })
    lab.readers('12.1')
    expect(setups(lab)).toBe(2)
    expect(trees(lab)).toBe(1)
    expect(lab.run(['clean', '--epic', EPIC]).status).toBe(0)
    expect(trees(lab)).toBe(0)
  }, 90_000)

  it('a killed run stops nothing: its lock is taken over and a broken tree is made again', () => {
    const lab = made()
    change(lab, { 'app.js': 'export const a = 2\n' })
    const dir = join(lab.state, 'merge-check')
    const tree = join(dir, readdirSync(dir).find((name) => name.endsWith('-tree')))
    writeFileSync(`${tree}.lock`, '999999999\n')
    rmSync(join(tree, '.git'))
    change(lab, { 'app.js': 'export const a = 3\n' })
    expect(setups(lab)).toBe(2)
    expect(existsSync(`${tree}.lock`)).toBe(false)
    writeFileSync(`${tree}.lock`, `${process.pid}\n`) // a live run holds it: this one gets a tree of its own
    change(lab, { 'app.js': 'export const a = 4\n' })
    expect(lab.ran('pwd').trim()).not.toBe(tree)
    expect(trees(lab)).toBe(1)
  }, 90_000)

  it('H2: no run sees what an earlier one built; a setup that builds runs every time; .npmrc counts', () => {
    const lab = new Lab({ commands: { runChecks: 'test ! -e dist/old && mkdir -p dist && touch dist/old' } })
    lab.write('.gitignore', 'node_modules\ndist\nbuilt\n')
    lab.commit('ignore build output')
    const file = join(lab.repo, '.saen', 'process.json')
    const all = JSON.parse(readFileSync(file, 'utf8'))
    const setup = (command) => {
      all.commands.worktreeSetup = `${command}; echo set >> '${lab.out}/setup'`
      writeFileSync(file, JSON.stringify(all))
      lab.commit('setup')
    }
    setup('mkdir -p node_modules')
    change(lab, { 'app.js': 'export const a = 2\n' })
    change(lab, { 'app.js': 'export const a = 3\n' }) // dist/old of the first run is gone
    expect(setups(lab)).toBe(1)
    change(lab, { '.npmrc': 'a=1\n', 'app.js': 'export const a = 4\n' })
    expect(setups(lab)).toBe(2)
    setup('test ! -e built && touch built')
    change(lab, { 'app.js': 'export const a = 5\n' })
    change(lab, { 'app.js': 'export const a = 6\n' })
    expect(setups(lab)).toBe(4)
  }, 90_000)

  it('a dead lock is taken over by one process at a time', async () => {
    const { claim } = await import(join(CORE, 'merge-story.mjs'))
    const dir = mkdtempSync(join(tmpdir(), 'kit-merge-claim-'))
    scratch.push(dir)
    const lock = join(dir, 'x.lock')
    writeFileSync(lock, '999999999\n')
    mkdirSync(`${lock}.take`) // another is taking it over
    expect(claim(lock)).toBe(false)
    rmSync(`${lock}.take`, { recursive: true })
    expect(claim(lock)).toBe(true)
    expect(claim(lock)).toBe(false)
    expect(existsSync(`${lock}.take`)).toBe(false)
  })
})

describe('H1: --accept with --story passes that story only', () => {
  it('leaves an earlier red story blocking', () => {
    const lab = new Lab({ commands: { runChecks: 'echo red; exit 1' } })
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    lab.readers('12.1')
    lab.merge('12.2', { 'app.js': 'export const a = 3\n' })
    const r = lab.clear('--story', '12.2', '--accept', 'known broken check, fixed in the next story')
    expect(r.status, r.text).toBe(1)
    expect(r.stdout).toContain('12.2 passed by --accept')
    expect(r.text).toContain('12.1: its readers are red')
    expect(lab.records('12.1').map((one) => one.what)).not.toContain('merge-readers accept')
    expect(lab.clear('--story', '12.2').status).toBe(2)
  }, 90_000)
})

// Story 113.4 DW-4 (kit 1.9.2): `clear --next <id>` keeps a block only for a story whose merged diff shares a file with
// the next story's branch.
describe('113.4 DW-4: a red story blocks only the next stories that share a file with it', () => {
  /** A story branch from the integration tip with the files changed, not merged. */
  const branch = (lab, id, files) => {
    lab.git('checkout', '-q', '-b', `story/${id}-s`)
    for (const [path, text] of Object.entries(files)) lab.write(path, text)
    lab.commit(`feat(${id}): change`)
    lab.git('checkout', '-q', `feature/epic-${EPIC}`)
  }
  it('no shared file: clear passes with one line; a shared file: the block stands; no --next: as before', () => {
    const lab = new Lab({ commands: { runChecks: 'echo red; exit 1' } })
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    expect(lab.readers('12.1').status).toBe(1)
    branch(lab, '12.2', { 'other.js': 'export const b = 1\n', 'docs/notes.md': '# n\n' })
    branch(lab, '12.3', { 'app.js': 'export const a = 4\n' })
    const apart = lab.clear('--next', '12.2')
    expect(apart.status, apart.text).toBe(0)
    expect(apart.stdout).toContain('merge-readers: clear: 12.1 (its readers are red) shares no file with 12.2: it does not block this merge')
    const shared = lab.clear('--next', '12.3')
    expect(shared.status).toBe(1)
    expect(shared.text).toContain('12.1: its readers are red')
    expect(lab.clear().status).toBe(1)
  }, 90_000)
  it('review M4: an empty change set (no own commit, or merged already) keeps every block', () => {
    const lab = new Lab({ commands: { runChecks: 'echo red; exit 1' } })
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    expect(lab.readers('12.1').status).toBe(1)
    lab.git('branch', 'story/12.2-s') // no commit of its own
    for (const next of ['12.2', '12.1']) { // 12.1: the red story itself, after its merge
      const r = lab.clear('--next', next)
      expect(r.status, next).toBe(1)
      expect(r.text, next).toContain('12.1: its readers are red')
      expect(r.text, next).not.toContain('does not block')
    }
  }, 90_000)
  it('after its merge (a story/ or a fix/ branch): the files the merge brought in decide; its own red still blocks', () => {
    const stories = [['12.1', '1', '/one'], ['12.2', '1', '/two'], ['12.3', '1', '/one'], ['12.4', '1', '/two'],
      ['12.5', '1', '/two']]
    const lab = new Lab({ commands: { runChecks: 'echo red; exit 1' }, stories })
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    expect(lab.readers('12.1').status).toBe(1)
    lab.merge('12.2', { 'docs/notes.md': '# n\n' })
    expect(lab.readers('12.2').status).toBe(0)
    const apart = lab.clear('--next', '12.2')
    expect(apart.status, apart.text).toBe(0)
    expect(apart.stdout).toContain('merge-readers: clear: 12.1 (its readers are red) shares no file with 12.2: it does not block this merge')
    expect(lab.clear().status).toBe(1)
    lab.merge('12.3', { 'app.js': 'export const a = 3\n' })
    expect(lab.readers('12.3').status).toBe(1)
    const shared = lab.clear('--next', '12.3')
    expect(shared.status).toBe(1)
    expect(shared.text).toContain('12.1: its readers are red')
    expect(shared.text).toContain('12.3: its readers are red')
    lab.merge('12.4', { 'other.js': 'export const b = 1\n' })
    expect(lab.readers('12.4').status).toBe(1)
    const own = lab.clear('--next', '12.4')
    expect(own.status).toBe(1)
    expect(own.text).toContain('12.4: its readers are red')
    expect(own.text).not.toContain('12.1: its readers are red')
    expect(own.text).not.toContain('12.3: its readers are red')
    expect(lab.clear('--next', '12.5').status).toBe(1) // no branch and no merge yet: refused
    lab.git('checkout', '-q', '-b', 'fix/docs')
    lab.write('docs/fix.md', '# f\n')
    lab.commit('fix: the docs')
    lab.git('checkout', '-q', `feature/epic-${EPIC}`)
    lab.git('merge', '-q', '--no-ff', '-m', "Merge STORY-12.5: branch 'fix/docs'", 'fix/docs')
    expect(lab.readers('12.5').status).toBe(0)
    const fix = lab.clear('--next', '12.5')
    expect(fix.status, fix.text).toBe(0)
    expect(fix.stdout).toContain('12.4 (its readers are red) shares no file with 12.5: it does not block this merge')
  }, 120_000)
  it('a next story with no branch is exit 1, ending with the command to run; --next outside clear is a usage error', () => {
    const lab = new Lab({ commands: { runChecks: 'echo red; exit 1' } })
    lab.merge('12.1', { 'app.js': 'export const a = 2\n' })
    lab.readers('12.1')
    const gone = lab.clear('--next', '12.9')
    expect(gone.status).toBe(1)
    expect(gone.stderr.trim()).toMatch(/run without --next: node \.saen\/merge-check\.mjs clear --epic 12-x$/)
    expect(lab.run(['readers', '--epic', EPIC, '--story', '12.1', '--next', '12.2']).status).toBe(2)
    expect(lab.clear('--next', 'x').status).toBe(2)
  }, 90_000)
})

describe('DW-7: only Markdown runs no browser check', () => {
  it('says why and passes', () => {
    const lab = new Lab()
    lab.merge('12.1', { 'notes.md': '# n\n' })
    const r = lab.readers('12.1')
    expect(r.status, r.text).toBe(0)
    expect(r.stdout).toContain('only Markdown changed')
    expect(lab.ran('checks')).toBe(null)
  }, 90_000)
})

describe('DW-8, DW-9: size, reuse and the export', () => {
  it('stays under 500 lines and imports the kit scripts it builds on', () => {
    const text = readFileSync(SCRIPT, 'utf8')
    expect(text.split('\n').length).toBeLessThan(500)
    for (const name of ['batch-records', 'change-map', 'affected-tests', 'owed', 'screen-collision']) {
      expect(text).toMatch(new RegExp(`from '\\./${name}\\.mjs'`))
    }
    expect(typeof selectReaders).toBe('function')
  })
})
