/**
 * process-kit-batch-report.test.mjs — story 112.34: a batch check keeps its logs and says what it did not run.
 *
 * Each test makes a git repo in a temporary folder on feature/epic-12-x with stand-in commands and a state folder of
 * its own. The real batch-check.mjs runs with node and SAEN_BROKER=off.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync,
  writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const CORE = join(__dirname, '..', '..', 'kit', 'core', '.saen')
const SCRIPT = join(CORE, 'batch-check.mjs')
const { SYSTEM } = await import(SCRIPT)
const { readBatches } = await import(join(CORE, 'batch-records.mjs'))
const { append } = await import(join(CORE, 'check-records.mjs'))
const { saveMap } = await import(join(CORE, 'change-map.mjs'))
const EPIC = '12-x'
const scratch = []
afterAll(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
})
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false',
  '-c', 'core.hooksPath=/dev/null']

class Lab {
  constructor({ commands = {}, answer = 'a\nb\n', map = true, settings = {} } = {}) {
    this.dir = realpathSync(mkdtempSync(join(tmpdir(), 'kit-batch-report-')))
    scratch.push(this.dir)
    for (const name of ['repo/.saen', `repo/docs/epics/${EPIC}/stories`, 'home', 'tmp', 'map']) {
      mkdirSync(join(this.dir, name), { recursive: true })
    }
    this.repo = join(this.dir, 'repo')
    this.state = join(this.dir, 'state')
    mkdirSync(this.state, { mode: 0o700 })
    writeFileSync(join(this.dir, 'answer.txt'), answer)
    writeFileSync(join(this.dir, 'map', 'map.json'), '{}')
    const all = { unitAll: 'echo units ran', checksForChange: `cat '${this.dir}/answer.txt'`, runChecks: 'cat "$SAEN_FILES"',
      ...commands }
    this.commands = Object.fromEntries(Object.entries(all).filter(([, value]) => value !== null))
    this.write('.saen/process.json', JSON.stringify({ ...settings, commands: this.commands }))
    this.write(`docs/epics/${EPIC}/README.md`, '# epic\n')
    this.git('init', '-q', '-b', 'main')
    this.base = this.commit('base')
    this.git('checkout', '-q', '-b', `feature/epic-${EPIC}`)
    this.write('app.js', 'changed\n')
    this.head = this.commit('the batch')
    this.env = { PATH: process.env.PATH, HOME: join(this.dir, 'home'), TMPDIR: join(this.dir, 'tmp'), LC_ALL: 'C',
      SAEN_STATE_DIR: this.state, SAEN_BROKER: 'off' }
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
  run(args = ['--epic', EPIC]) {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: this.repo, encoding: 'utf8', timeout: 60_000, env: this.env })
    expect(r.error).toBeUndefined()
    return r
  }
  line(part) {
    return readBatches({}, this.system).findLast((one) => one.part === part)
  }
  /** Merges story `id` with a merge commit; returns it. */
  merge(id) {
    this.write(`docs/epics/${EPIC}/stories/STORY-${id}-x.md`, `# Story ${id}\n`)
    this.commit(`plan ${id}`)
    this.git('checkout', '-q', '-b', `story/${id}-x`)
    this.write(`${id}.txt`, 'work\n')
    this.commit(`feat(${id}): work`)
    this.git('checkout', '-q', `feature/epic-${EPIC}`)
    this.git('merge', '-q', '--no-ff', '-m', `Merge story ${id}`, `story/${id}-x`)
    return this.git('rev-parse', 'HEAD')
  }
}

const TAP = 'printf "# Subtest: one\\nok 1 - one\\nok 2 - slow one # SKIP later\\n# tests 2\\n# pass 1\\n# fail 0\\n# skipped 1\\n"'
const UNITS = ['--epic', EPIC, '--parts', 'units']
const keptIn = (r) => /^batch-check: logs kept in (.+) \(the newest 5 runs of 12-x\)$/m.exec(r.stdout)?.[1]
const only = { checksForChange: null, runChecks: null }

describe('DW-1: a green run keeps its logs and prints each part totals', () => {
  it('a private folder in the state folder, with the log and the totals; the temp folder is gone', () => {
    const lab = new Lab({ commands: { ...only, unitAll: TAP } })
    const r = lab.run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('batch-check: units: test-summary: tap: 1 passed, 0 failed, 1 skipped')
    const kept = keptIn(r)
    expect(kept.startsWith(join(lab.state, 'batch-logs'))).toBe(true)
    expect(statSync(kept).mode & 0o777).toBe(0o700)
    expect(statSync(join(kept, 'units.log')).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(kept, 'units.log'), 'utf8')).toContain('slow one')
    expect(readdirSync(join(lab.dir, 'tmp'))).toEqual([])
  })
  it('the newest 5 runs of the epic stay', () => {
    const lab = new Lab({ commands: only })
    const kept = []
    for (let n = 0; n < 7; n += 1) kept.push(keptIn(lab.run()))
    expect(kept.map((path) => existsSync(path))).toEqual([false, false, true, true, true, true, true])
  }, 90_000)
  it('a red part prints the same summary, with its failures, and keeps its temp log', () => {
    const red = 'printf "not ok 1 - breaks\\n  ---\\n  location: \'/x/a.test.mjs:3:1\'\\n  ...\\n# tests 1\\n# pass 0\\n# fail 1\\n"; exit 1'
    const lab = new Lab({ commands: { ...only, unitAll: red } })
    const r = lab.run()
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('batch-check: units: test-summary: tap: 0 passed, 1 failed, 0 skipped')
    expect(r.stdout).toContain('batch-check: units: FAIL /x/a.test.mjs:3 breaks')
    expect(existsSync(/log: (.+)$/m.exec(r.stderr)[1])).toBe(true)
  })
})

describe('DW-2: without commands.skipList the skipped tests of the log are still named', () => {
  it('names them, and stays green', () => {
    const r = new Lab({ commands: { ...only, unitAll: TAP } }).run()
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('batch-check: units: skipped: slow one\n')
  })
  it('at most 40, and how many more', () => {
    const many = 'for i in $(seq 45); do echo "ok $i - t$i # SKIP"; done; printf "# tests 45\\n# pass 0\\n# fail 0\\n# skipped 45\\n"'
    const r = new Lab({ commands: { ...only, unitAll: many } }).run()
    expect(r.status).toBe(0)
    expect(r.stdout.match(/units: skipped: t\d+$/gm)).toHaveLength(40)
    expect(r.stdout).toContain('batch-check: units: and 5 more skipped tests\n')
  })
})

describe('DW-3: screens that ran less than needed do not say a plain passed', () => {
  it('an old map: the key checks only, the map age and the limit; exit 0 and the record as before', () => {
    const lab = new Lab({ commands: { keyChecks: 'echo key' }, settings: { batchCheck: { mapMaxCommits: 1 } } })
    lab.write('app.js', 'two\n')
    lab.commit('two')
    lab.write('app.js', 'three\n')
    lab.commit('three')
    const r = lab.run(['--epic', EPIC, '--base', lab.head])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    const said = 'screens: key checks only; not checked: every other browser check (map 3 commits old, limit 1)'
    // the old map names no check, so only the key checks ran
    expect(r.stdout).toContain(`batch-check: ${said} after `)
    expect(r.stdout).not.toContain('screens: passed')
    expect(r.stdout.trimEnd().split('\n').at(-1)).toContain(`; ${said}`)
    expect(lab.line('screens')).toMatchObject({ exit: 0, scope: 'shared', checks: 0, owed: 1 })
  })
  it('all the named checks ran: a plain passed', () => {
    const r = new Lab().run()
    expect(r.stdout).toContain('batch-check: screens: passed after ')
    expect(r.stdout).not.toContain('not checked: ')
  })
})

describe('DW-3 (R116): the screens line names what really ran', () => {
  const owed = (reason) => ({ checks: ['FULL'], reason })
  const old = 'the map of abc is 100 commits old (most: 60)'
  const rest = 'not checked: every other browser check (map 100 commits old, limit 60)'
  it.each([[['a', 'b'], true, `the 2 named checks and the key checks only; ${rest}`],
    [['a'], true, `the 1 named check and the key checks only; ${rest}`], [[], true, `key checks only; ${rest}`],
    [['a'], false, `the 1 named check only; ${rest}`], [['a', 'b'], false, `the 2 named checks only; ${rest}`],
    [[], false, `no check run; ${rest}`]])('%j, key %s', async (names, key, said) => {
    const { lessOf } = await import(join(CORE, 'batch-report.mjs'))
    expect(lessOf({ names, key, owed: owed(old) })).toBe(said)
  })
  it('with no map it says "no map", not the reason', () => {
    const r = new Lab({ map: false, commands: { keyChecks: 'echo key' } }).run()
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).toContain('batch-check: screens: key checks only; not checked: every other browser check (no map) after ')
  })
})

describe('DW-1: a log copy that fails', () => {
  it('removes the temp folder, leaves no half-copied run folder, and still says the totals', async () => {
    const { report } = await import(join(CORE, 'batch-report.mjs'))
    const lab = new Lab()
    const temp = join(lab.dir, 'tmp', 'run')
    mkdirSync(temp)
    writeFileSync(join(temp, 'units.log'), '# tests 1\nok 1 - a\n# pass 1\n# fail 0\n')
    const said = []
    report({ top: lab.repo, system: lab.system, say: (text) => said.push(text), epic: EPIC, base: lab.base, head: lab.head,
      folder: temp, logs: { units: { path: join(temp, 'units.log') }, screens: { path: join(temp, 'gone.log') } } },
    [{ part: 'units', ok: true }])
    expect(said.join('\n')).toContain('the logs of this run are not kept')
    expect(said.join('\n')).toContain('units: test-summary: tap: 1 passed, 0 failed, 0 skipped')
    expect(existsSync(temp)).toBe(false)
    const logs = join(lab.state, 'batch-logs')
    expect(readdirSync(logs).flatMap((name) => readdirSync(join(logs, name)))).toEqual([])
  })
})

describe('DW-4: a story merged with no merge-readers summary is a warning', () => {
  it('warns for the unread story only, and stays green', () => {
    const lab = new Lab({ commands: only })
    lab.merge('12.1')
    const second = lab.merge('12.2')
    append({ v: 1, time: new Date().toISOString(), kind: 'merge-readers', story: '12.2', epic: EPIC, commit: second,
      clean: true, files: [], exit: 0, signal: null, ranS: 0, lease: null, what: 'merge-readers summary',
      argv: 'a'.repeat(64) }, lab.system)
    const r = lab.run(['--epic', EPIC, '--base', lab.base])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout.match(/warning: .*/g)).toEqual([expect.stringMatching(/^warning: 12\.1 was merged in this batch with no merge-readers summary/)])
  })
  it('a story cleared by a merge-readers accept record is not listed', () => {
    const lab = new Lab({ commands: only })
    const merged = lab.merge('12.1')
    append({ v: 1, time: new Date().toISOString(), kind: 'merge-readers', story: '12.1', epic: EPIC, commit: merged,
      clean: true, files: [], exit: 1, signal: null, ranS: 0, lease: null, what: 'merge-readers accept',
      argv: 'a'.repeat(64), reason: 'accepted for the test' }, lab.system)
    const r = lab.run(['--epic', EPIC, '--base', lab.base])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(r.stdout).not.toContain('warning:')
  })
  it('a story merged before the base is not listed', () => {
    const lab = new Lab({ commands: only })
    const merged = lab.merge('12.1')
    lab.write('app.js', 'later\n')
    lab.commit('later')
    expect(lab.run(['--epic', EPIC, '--base', merged]).stdout).not.toContain('warning:')
  })
})

describe('DW-6: a story merged with no unit record is a warning beside the readers one', () => {
  const guard = (more = {}) => ({ layers: ['core', 'guard'], ...more })
  /** A green unit record of the lab's commands.unitAll at `commit`. */
  const units = (lab, story, commit) => append({ v: 1, time: new Date().toISOString(), kind: 'own-tests', story,
    epic: EPIC, commit, clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null, what: 'units',
    argv: createHash('sha256').update(['bash', '-c', 'echo units ran'].join('\0')).digest('hex') }, lab.system)
  const warnings = (r) => r.stdout.match(/warning: .*unit record.*/g) ?? []

  it('lists the story merged by hand, not the one with a record at its tip, and stays green', () => {
    const lab = new Lab({ commands: only, settings: guard() })
    lab.merge('12.1')
    lab.merge('12.2')
    units(lab, '12.2', lab.git('rev-parse', 'story/12.2-x'))
    const r = lab.run(['--epic', EPIC, '--base', lab.base])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    const tip = lab.git('rev-parse', 'story/12.1-x').slice(0, 12)
    expect(warnings(r)).toEqual([`warning: 12.1 was merged in this batch with no green unit record covering its tip ${tip}`])
    expect(r.stdout).toContain('warning: 12.1 was merged in this batch with no merge-readers summary')
  })

  it('story 113.1 DW-4b: a record with fewer pool stacks counts; an owner\'s stack or fewer words does not', () => {
    const lab = new Lab({ commands: { ...only, unitAll: 'echo units t1,t2,t3' },
      settings: guard({ broker: { stacks: { names: ['t1', 't2', 't3'] } } }) })
    const ran = (story, text) => append({ v: 1, time: new Date().toISOString(), kind: 'own-tests', story, epic: EPIC,
      commit: lab.git('rev-parse', `story/${story}-x`), clean: true, files: [], exit: 0, signal: null, ranS: 1, lease: null,
      what: 'units', argv: createHash('sha256').update(['bash', '-c', text].join('\0')).digest('hex') }, lab.system)
    for (const id of ['12.1', '12.2', '12.3']) lab.merge(id)
    ran('12.1', 'echo units t1,t3')
    ran('12.2', 'echo units t1,t9')
    ran('12.3', 'echo units')
    const r = lab.run(['--epic', EPIC, '--base', lab.base])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(warnings(r).map((line) => line.split(' ')[1])).toEqual(['12.2', '12.3'])
  })

  it('turned off: no unit warning', () => {
    const lab = new Lab({ commands: only, settings: guard({ unitsBeforeReady: false }) })
    lab.merge('12.1')
    const r = lab.run(['--epic', EPIC, '--base', lab.base])
    expect(r.status, r.stdout + r.stderr).toBe(0)
    expect(warnings(r)).toEqual([])
  })
})

describe('DW-5: check node --version only when the log shows no test result', () => {
  it.each([['echo "ok 1 - a"; echo "not ok 2 - b"; exit 1', false], ['echo "Tests  1 failed (1)"; exit 1', false],
    ['echo "SyntaxError: unexpected token"; exit 1', true]])('%s', (unitAll, hinted) => {
    const r = new Lab({ commands: { ...only, unitAll } }).run()
    expect(r.status).toBe(1)
    expect(r.stderr.includes('check `node --version`')).toBe(hinted)
  })
})

describe('DW-2: each reporter marks a skipped test its own way', () => {
  it('TAP, spec, Vitest and Playwright lines', async () => {
    const { skippedInLog } = await import(join(CORE, 'skipped-tests.mjs'))
    const text = ['ok 3 - tap one # SKIP', '  ﹣ spec one (0.1ms) # SKIP', '  ﹣ later (0.1ms) # TODO',
      '   ↓ src/a.test.ts > vitest one', ' ↓ src/b.test.ts (3 tests | 3 skipped)',
      '  -  4 [chromium] › e2e/a.spec.ts:5:1 › browser one', 'ok 5 - ran'].join('\n')
    expect(skippedInLog(text)).toEqual(['tap one', 'spec one', 'src/a.test.ts > vitest one', 'e2e/a.spec.ts:5:1 › browser one'])
  })
})
