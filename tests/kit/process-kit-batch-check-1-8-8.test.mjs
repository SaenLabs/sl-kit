/**
 * process-kit-batch-check-1-8-8.test.mjs — story 112.3: a batch check never runs the full chain (DW-1 to DW-5), and
 * full-check.mjs's plan line and Node check (DW-4, DW-5).
 *
 * Each test makes a git repo in a temporary folder on feature/epic-12-x with stand-in commands, and a state folder of
 * its own (SAEN_STATE_DIR). The real batch-check.mjs runs with node and SAEN_BROKER=off, or in this process with its
 * system, as process-kit-batch-check.test.mjs does.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'batch-check.mjs')
const { main, SYSTEM } = await import(SCRIPT)
const FULL_CHECK = await import(join(CORE, 'full-check.mjs'))
const { readBatches, appendPart, commandHash } = await import(join(CORE, 'batch-records.mjs'))
const { readOwed } = await import(join(CORE, 'owed.mjs'))
const { saveMap } = await import(join(CORE, 'change-map.mjs'))
const EPIC = '12-x'
const scratch = []
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']
const OWES = 'every other browser check is owed to the full run at the PR ('
const NODE = process.versions.node

class Lab {
  constructor({ commands = {}, answer = 'b\na\n', change = 'app.js', map = true, settings = {}, files = {} } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-batch-188-')))
    scratch.push(this.dir)
    for (const name of ['repo/.saen', `repo/docs/epics/${EPIC}`, 'home', 'tmp', 'map', 'out']) {
      mkdirSync(join(this.dir, name), { recursive: true })
    }
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    this.out = join(this.dir, 'out')
    mkdirSync(this.state, { mode: 0o700 })
    writeFileSync(join(this.dir, 'answer.txt'), answer)
    writeFileSync(join(this.dir, 'map', 'map.json'), '{}')
    const all = {
      unitAll: 'echo units ran',
      checksForChange: `cat '${this.dir}/answer.txt'`,
      runChecks: `cat "$SAEN_FILES"; cat "$SAEN_FILES" > '${this.out}/ran'; printf %s "$SAEN_SHARDS" > '${this.out}/shards'`,
      ...commands,
    }
    this.commands = Object.fromEntries(Object.entries(all).filter(([, value]) => value !== null))
    this.write('.saen/process.json', JSON.stringify({ ...settings, commands: this.commands }))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    for (const [path, text] of Object.entries(files)) this.write(path, text)
    this.git('init', '-q', '-b', 'main')
    this.base = this.commit('base')
    this.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    this.write(change, 'changed\n')
    this.head = this.commit('the batch')
    this.env = { PATH: process.env.PATH, HOME: join(this.dir, 'home'), TMPDIR: join(this.dir, 'tmp'), LC_ALL: 'C',
      SAEN_STATE_DIR: this.state }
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
  run(env = {}) {
    const r = spawnSync(process.execPath, [SCRIPT, '--epic', EPIC], {
      cwd: this.repo, encoding: 'utf8', timeout: 60_000, env: { ...this.env, SAEN_BROKER: 'off', OUT: this.out, ...env },
    })
    expect(r.error).toBeUndefined()
    return r
  }
  /** batch-check.mjs in this process, with `share` CPUs a part: { status, text }. */
  async inProcess(share = 15) {
    let text = ''
    const system = { ...this.system, env: () => ({ ...this.env, SAEN_BROKER: 'off', OUT: this.out }), share: () => share,
      tmp: () => join(this.dir, 'tmp'), out: (more) => (text += more), err: (more) => (text += more) }
    return { status: await main(['--epic', EPIC], system), text }
  }
  line(part) {
    return readBatches({}, this.system).findLast((one) => one.part === part)
  }
  owed() {
    return readOwed({ epic: EPIC }, this.system)
  }
  ran(name = 'ran') {
    const path = join(this.out, name)
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  }
}
const keyChecks = 'echo key; echo "key ${SAEN_SHARDS-none}" > "$OUT/key"'

describe('DW-1: FULL or SHARED runs the named checks and commands.keyChecks, and owes the rest', () => {
  it.each([['FULL', 'commands.checksForChange says FULL'], ['SHARED', 'the change touches something every screen uses']])(
    '%s: one C2 line { commit, checks, reason }, and the screens line owes 1', (word, reason) => {
      const lab = new Lab({ answer: `a\n${word}\n`, commands: { keyChecks } })
      const r = lab.run()
      expect(r.status, r.stdout + r.stderr).toBe(0)
      expect(lab.ran()).toBe('a\n')
      expect(lab.ran('key')).toMatch(/^key \d+\n$/) // with the shards of its part (DW-3)
      expect(r.stdout).toContain(`screens: 1 named checks and commands.keyChecks; ${OWES}${reason})`)
      expect(lab.owed()).toEqual([expect.objectContaining({ epic: EPIC, commit: lab.head, checks: ['FULL'], reason })])
      expect(lab.line('screens')).toMatchObject({ scope: 'shared', checks: 1, owed: 1, exit: 0 })
    })
  it('names only: they run, nothing is owed, and the line owes 0', () => {
    const lab = new Lab({ change: 'src/app.test.js', commands: { keyChecks } }) // tests only: no keyChecks (116.4)
    expect(lab.run().status).toBe(0)
    expect([lab.ran(), lab.ran('key')]).toEqual(['a\nb\n', null])
    expect(lab.owed()).toEqual([])
    expect(lab.line('screens')).toMatchObject({ scope: 'names', checks: 2, owed: 0 })
  })
  it('a run never hands FULL to commands.runChecks', () => {
    const lab = new Lab({ answer: 'FULL\n', commands: { keyChecks } })
    expect(lab.run().status).toBe(0)
    expect(lab.ran()).toBe(null)
    expect(lab.ran('key')).toMatch(/^key \d+\n$/)
  })
  it('break-it: two batch checks of one commit at once write whole owed lines', async () => {
    const lab = new Lab({ answer: 'a\nSHARED\n', commands: { keyChecks } })
    const both = [1, 2].map(() => new Promise((done) => spawn(process.execPath, [SCRIPT, '--epic', EPIC], { cwd: lab.repo,
      env: { ...lab.env, SAEN_BROKER: 'off', OUT: lab.out }, stdio: 'ignore' }).on('close', done)))
    expect(await Promise.all(both)).toEqual([0, 0])
    expect(lab.owed().map((one) => one.commit)).toEqual([lab.head, lab.head])
  })
})

describe('DW-2: without commands.keyChecks the named checks only, every browser check owed, one line on keyChecks', () => {
  it('SHARED with names', () => {
    const lab = new Lab({ answer: 'a\nSHARED\n' })
    const r = lab.run()
    expect(r.status, r.stderr).toBe(0)
    expect(lab.ran()).toBe('a\n')
    const told = r.stdout.split('\n').filter((line) => line.includes('commands.keyChecks'))
    expect(told).toEqual(['batch-check: screens: set commands.keyChecks in .saen/process.json to the command that runs ' +
      'the key journeys, so that a batch check runs them when a shared file changes'])
    expect(r.stdout).toContain(`screens: the 1 named checks only; ${OWES}`)
    expect(lab.owed()[0].checks).toEqual(['FULL'])
  })
  it('no map and no names: nothing runs, the part is green, and every browser check is owed', () => {
    const lab = new Lab({ map: false })
    const r = lab.run()
    expect(r.status, r.stderr).toBe(0)
    expect(lab.ran()).toBe(null)
    expect(r.stdout).toContain(`screens: no check here; ${OWES}there is no map yet`)
    expect(lab.line('screens')).toMatchObject({ scope: 'shared', checks: 0, owed: 1, exit: 0 })
    expect(lab.owed()).toHaveLength(1)
  })
})

describe('DW-3: the screens part gets SAEN_SHARDS', () => {
  it('6 with room for them; the units get none', async () => {
    const lab = new Lab({ commands: { unitAll: 'echo units; printf %s "${SAEN_SHARDS-none}" > "$OUT/units"' } })
    const r = await lab.inProcess(15)
    expect(r.status, r.text).toBe(0)
    expect([lab.ran('shards'), lab.ran('units')]).toEqual(['6', 'none'])
    expect(r.text).toContain('units 15 CPUs; screens 15 CPUs and 6 shards\n')
  })
  it('fewer when its share is smaller, and the line says so; batchWorkers sets the most', async () => {
    const lab = new Lab()
    const r = await lab.inProcess(5)
    expect(r.status, r.text).toBe(0)
    expect(lab.ran('shards')).toBe('2')
    expect(r.text).toContain('screens 5 CPUs and 2 shards (fewer than batchWorkers 6: 5 CPUs at 2 a shard)')
    const three = new Lab({ settings: { batchWorkers: 3 } }) // top-level since M9
    expect((await three.inProcess(15)).status).toBe(0)
    expect(three.ran('shards')).toBe('3')
  })
  it('a SAEN_SHARDS from outside never reaches a part', () => {
    const lab = new Lab()
    expect(lab.run({ SAEN_SHARDS: '99' }).status).toBe(0)
    expect(lab.ran('shards')).not.toBe('99')
  })
})

describe('DW-4: one line at the start says the plan', () => {
  it('batch-check: no earlier run, then the mean of the last 3 runs of the slowest part', async () => {
    const lab = new Lab()
    const first = await lab.inProcess(8)
    expect(first.text).toContain('batch-check: plan: no earlier run; units 8 CPUs; screens 8 CPUs and 4 shards')
    for (const [part, ranS] of [['units', 60], ['units', 120], ['units', 180], ['units', 240], ['screens', 30]]) {
      appendPart({ v: 1, time: '2026-12-15T00:00:00.000Z', epic: EPIC, commit: lab.head, base: lab.base, part, clean: true,
        exit: 0, signal: null, ranS, command: commandHash(part, { ...lab.commands, keyChecks: null }),
        checks: part === 'screens' ? 1 : null, scope: part === 'screens' ? 'names' : 'full' }, lab.system)
    }
    const later = await lab.inProcess(8)
    // units: 0 (the first run), 60, 120, 180, 240: the last 3 give 3.0 min; screens has 2 runs, so the last 2 count
    expect(later.text).toContain('batch-check: plan: about 3.0 min (the mean of the last 2 runs); units 8 CPUs; ')
    const at = (text) => text.split('\n').findIndex((line) => line.includes('plan: '))
    expect(at(later.text)).toBeLessThan(later.text.split('\n').findIndex((line) => line.includes('units: passed')))
  })
  it('full-check start: the plan line before the runner starts', async () => {
    const lab = new Lab({ settings: { optIn: { agentLimits: true } }, commands: { verifyPr: 'echo all', unitAll: null } })
    // 118.2: on the epic's integration branch the review rule comes first: a done final review of HEAD
    const record = (...words) => spawnSync(process.execPath, [join(CORE, 'review-record.mjs'), ...words], { cwd: lab.repo,
      encoding: 'utf8', env: { PATH: process.env.PATH, SAEN_STATE_DIR: lab.state } })
    const id = record('start', '--epic', EPIC, '--commit', lab.git('rev-parse', 'HEAD'), '--kind', 'final').stdout.trim().split('\n').at(-1)
    expect(record('done', '--id', id, '--findings', 'none').status).toBe(0)
    let [out, err] = ['', '']
    const status = await FULL_CHECK.main(['start'], { ...FULL_CHECK.SYSTEM, cwd: () => lab.repo, stateDir: () => lab.state,
      out: (text) => (out += text), err: (text) => (err += text), startRunner: () => undefined })
    expect(status, err).toBe(1) // the stand-in starts no runner
    expect(out).toMatch(/^plan: no earlier run; the full run: /m)
  })
})

describe('DW-5: the Node version, before any part starts', () => {
  const nvmrc = { '.nvmrc': '1.0.0\n' }
  it('batch-check: a Node outside .nvmrc refuses with one line, nothing started, no record', () => {
    const lab = new Lab({ files: nvmrc, commands: { unitAll: 'echo ran > "$OUT/units"' } })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stderr.trimEnd().split('\n')).toEqual([`batch-check: refused: this is Node ${NODE}, and .nvmrc asks for ` +
      '1.0.0: switch to a Node in that range (nvm use), then run again. Nothing ran'])
    expect([lab.ran('units'), readBatches({}, lab.system)]).toEqual([null, []])
  })
  it('batch-check: engines.node outside refuses too; an alias is said and the run goes on', () => {
    const engines = new Lab({ files: { 'package.json': JSON.stringify({ engines: { node: '<1' } }) } })
    expect(engines.run().stderr).toContain(`refused: this is Node ${NODE}, and package.json engines.node asks for <1`)
    const alias = new Lab({ files: { '.nvmrc': 'lts/*\n' } })
    const r = alias.run()
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toContain('.nvmrc holds lts/*, which cannot be judged here; the run goes on')
  })
  it('batch-check: a part that ends at once with exit 1 or 127 says to check node --version', () => {
    for (const code of [1, 127]) {
      const lab = new Lab({ commands: { unitAll: `echo x; exit ${code}`, checksForChange: null, runChecks: null } })
      const r = lab.run()
      expect(r.stderr).toContain(`red: units (exit ${code}; check \`node --version\`)`)
    }
    const other = new Lab({ commands: { unitAll: 'echo x; exit 3', checksForChange: null, runChecks: null } })
    expect(other.run().stderr).not.toContain('node --version')
  })
  it('full-check start: refused (exit 3) before anything starts', async () => {
    const lab = new Lab({ files: nvmrc, settings: { optIn: { agentLimits: true } }, commands: { verifyPr: 'echo all', unitAll: null } })
    let [out, err, started] = ['', '', 0]
    const status = await FULL_CHECK.main(['start'], { ...FULL_CHECK.SYSTEM, cwd: () => lab.repo, stateDir: () => lab.state,
      out: (text) => (out += text), err: (text) => (err += text), startRunner: () => ((started += 1), undefined) })
    expect([status, started]).toEqual([3, 0])
    expect(err).toContain(`refused: this is Node ${NODE}, and .nvmrc asks for 1.0.0`)
    expect(out).not.toContain('plan:')
  })
})
