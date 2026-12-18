/**
 * process-kit-parallel-suite.test.mjs — story 102.3: the full suite in parallel shards, `kit/core/.saen/parallel-suite.mjs`.
 *
 * Each test makes its own git repo in a temporary folder, with an empty temporary home folder. The repo's
 * commands.testGroups prints the test's group names and commands.testGroup runs a small bash file per group, which
 * writes markers to a folder beside the repo. The script runs as a process through a small runner beside the repo
 * that imports its main and passes a system with the load and CPU count the test gives (the script allows a test
 * that, and nothing else can swap them). No test sets workers.maxLoad above 1.
 *
 * Story 104.4: under a broker lease (SAEN_LEASE), the grant decides how many groups run at once. A test gives the
 * grant through a file the runner's grantOf reads before each group, so a test can lower it while groups run.
 *
 * Story 106.6: without a live lease and with the broker on, each group takes its own lease. These tests set
 * SAEN_BROKER=off in ENV, so the 1.7.0 cases keep the load rule they check; a test of the broker removes it.
 *
 * Story 108.2: with SAEN_CUT_FILE and SAEN_DEADLINE (full-check.mjs sets both), the groups not done at the deadline are
 * cut: `group:<name>` lines in the cut file. Those tests run the script through a runner whose cutMarginMs is 0.
 *
 * KIT_PARALLEL_SUITE_SCRIPT can name another copy of the script (to show these tests failing on a broken one).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { availableParallelism, cpus as osCpus, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO = join(__dirname, '..', '..')
const KIT_SAEN = join(REPO, 'kit', 'core', '.saen')
const SCRIPT = process.env.KIT_PARALLEL_SUITE_SCRIPT ?? join(KIT_SAEN, 'parallel-suite.mjs')
const LOCAL_GATE = join(KIT_SAEN, 'local-gate.mjs')

// ── helpers ──────────────────────────────────────────────────────────────────

const scratch = []
afterAll(() => {
  for (const d of scratch) rmSync(d, { recursive: true, force: true })
})
function temp(prefix = 'kit-parallel-suite-') {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)))
  scratch.push(d)
  return d
}

const HOME = temp('kit-parallel-suite-home-')
const STATE = temp('kit-parallel-suite-state-')
const ENV = { PATH: process.env.PATH ?? '', HOME, XDG_CONFIG_HOME: HOME, TMPDIR: tmpdir(), LC_ALL: 'C', SAEN_STATE_DIR: STATE, SAEN_BROKER: 'off' }
/** ENV with the broker on (106.6). */
const { SAEN_BROKER: _off, ...ON } = ENV // eslint-disable-line no-unused-vars
const OFF_LINE = 'parallel-suite: the broker is off (SAEN_BROKER=off); the load decides\n'
const IDENTITY = ['-c', 'user.name=kit', '-c', 'user.email=kit@example.invalid', '-c', 'commit.gpgsign=false']

function git(dir, ...args) {
  const r = spawnSync('git', [...IDENTITY, '-c', 'core.hooksPath=/dev/null', ...args], { cwd: dir, encoding: 'utf8', env: { ...ENV, GIT_CONFIG_NOSYSTEM: '1' } })
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

const RUNNER = `
import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}
const [load, cpus] = process.argv.slice(2).map(Number)
process.exitCode = await main(process.argv.slice(4), { ...SYSTEM, loadavg: () => [load, load, load], busyCores: () => null, cpus: () => cpus })
`

/** As RUNNER, with grantOf reading the test's grant file: { id, cpu, mem } gives that grant for that lease id,
 * { throws: text } throws, and anything else is no lease. */
const LEASED_RUNNER = `
import { readFileSync } from 'node:fs'
import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}
const [load, cpus, file] = process.argv.slice(2)
const grantOf = (id) => {
  const value = JSON.parse(readFileSync(file, 'utf8'))
  if (value.throws) throw new Error(value.throws)
  return value.id === id ? { cpu: value.cpu, mem: value.mem } : null
}
process.exitCode = await main([], { ...SYSTEM, loadavg: () => [Number(load), Number(load), Number(load)], busyCores: () => null, cpus: () => Number(cpus), grantOf })
`

/**
 * One repo with the groups `groups` ({ name: bash text }). The bash text runs with $M, the markers folder, set.
 * `list` replaces commands.testGroups; `settings` is merged into the settings.
 */
class Lab {
  constructor({ groups = { a: 'echo a' }, list, settings = {}, commands = {} } = {}) {
    this.dir = temp()
    this.repo = join(this.dir, 'repo')
    this.marks = join(this.dir, 'marks')
    this.tmp = join(this.dir, 'tmp')
    this.runner = join(this.dir, 'runner.mjs')
    mkdirSync(join(this.repo, '.saen'), { recursive: true })
    mkdirSync(this.marks)
    mkdirSync(this.tmp)
    mkdirSync(join(this.dir, 'g'))
    writeFileSync(this.runner, RUNNER)
    writeFileSync(join(this.dir, 'leased.mjs'), LEASED_RUNNER)
    for (const [name, text] of Object.entries(groups)) writeFileSync(join(this.dir, 'g', `${name}.sh`), `M='${this.marks}'\n${text}\n`)
    const value = {
      schemaVersion: 1,
      commands: {
        testGroups: list ?? `printf '%s\\n' ${Object.keys(groups).join(' ')}`,
        testGroup: `/bin/bash '${this.dir}/g/'"$SAEN_GROUP".sh`,
        ...commands,
      },
      ...settings,
    }
    for (const [key, v] of Object.entries(value.commands)) if (v === undefined) delete value.commands[key]
    writeFileSync(join(this.repo, '.saen', 'process.json'), `${JSON.stringify(value, null, 2)}\n`)
    git(this.repo, 'init', '-q', '-b', 'main')
    git(this.repo, 'add', '-A')
    git(this.repo, 'commit', '-q', '-m', 'settings')
  }

  /** Runs the script through the runner with that load per CPU on that many CPUs. */
  run({ load = 0, cpus = 16, env = {}, args = [] } = {}) {
    const r = spawnSync(process.execPath, [this.runner, String(load * cpus), String(cpus), ...args], {
      cwd: this.repo,
      encoding: 'utf8',
      env: { ...ENV, TMPDIR: this.tmp, ...env },
      timeout: 120_000,
      maxBuffer: 64 * 1024 * 1024,
    })
    expect(r.error, 'the script ended on its own').toBeUndefined()
    expect(r.stderr, 'the script loads').not.toMatch(/Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError: /)
    return { status: r.status, stdout: r.stdout, stderr: r.stderr }
  }

  /** Writes the grant the leased runner gives: { id, cpu, mem } or { throws }. */
  grant(value) {
    writeFileSync(join(this.dir, 'grant.json'), JSON.stringify(value))
  }

  /** Starts the script through the leased runner, with SAEN_LEASE `lease`; ended gives { status, stdout, stderr }. */
  startLeased({ lease, load = 0, cpus = 16 }) {
    const args = [join(this.dir, 'leased.mjs'), String(load * cpus), String(cpus), join(this.dir, 'grant.json')]
    const child = spawn(process.execPath, args, { cwd: this.repo, env: { ...ENV, TMPDIR: this.tmp, SAEN_LEASE: lease }, stdio: ['ignore', 'pipe', 'pipe'] })
    const got = { stdout: '', stderr: '' }
    child.stdout.on('data', (d) => (got.stdout += d))
    child.stderr.on('data', (d) => (got.stderr += d))
    return new Promise((done) => child.on('close', (status) => done({ ...got, status })))
  }

  /** Starts the script as a child, to signal it. */
  start({ load = 0, cpus = 16 } = {}) {
    const child = spawn(process.execPath, [this.runner, String(load * cpus), String(cpus)], { cwd: this.repo, env: { ...ENV, TMPDIR: this.tmp }, stdio: ['ignore', 'pipe', 'pipe'] })
    const got = { stdout: '', stderr: '' }
    child.stdout.on('data', (d) => (got.stdout += d))
    child.stderr.on('data', (d) => (got.stderr += d))
    const ended = new Promise((done) => child.on('close', (status, signal) => done({ ...got, status, signal })))
    return { child, ended }
  }

  marksNow() {
    return readdirSync(this.marks).sort()
  }

  mark(name) {
    return readFileSync(join(this.marks, name), 'utf8').trim()
  }
}

/** The output without the mode line and the minutes. */
const steady = (text) =>
  text
    .split('\n')
    .filter((line) => !/^parallel-suite: (?:serial|parallel)\b/.test(line))
    .join('\n')
    .replace(/ in \d+\.\d minutes$/gm, ' in M minutes')

const until = async (test, ms = 15_000) => {
  const end = Date.now() + ms
  while (!test()) {
    if (Date.now() > end) throw new Error('timed out waiting')
    await new Promise((done) => setTimeout(done, 50))
  }
}

const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const SERIAL = { env: { SAEN_SERIAL: '1' } }
const PARALLEL = { load: 0, cpus: 16 }

// ── DW-1 ─────────────────────────────────────────────────────────────────────

describe('the same result serial and parallel (DW-1)', () => {
  const MIXED = `for i in $(seq 1 2400); do echo "stdout line $i of the group's long output ............"; echo "stderr line $i of the group's long output ............" >&2; done`
  const fixtures = {
    'all pass': { groups: { a: 'sleep 0.3; echo a out; echo a err >&2', b: 'echo b out', c: 'echo c out' }, code: 0, summary: '3 of 3 groups passed' },
    'one exits 3': { groups: { a: 'sleep 0.3; echo a', b: 'echo b; exit 3', c: 'echo c' }, code: 1, summary: '2 of 3 groups passed', line: 'b failed (exit 3)' },
    'one is SIGKILLed': { groups: { a: 'echo a', b: 'echo b; kill -KILL $$', c: 'echo c' }, code: 1, summary: '2 of 3 groups passed', line: 'b failed (signal SIGKILL)' },
    'one prints 256 KB mixed': { groups: { a: MIXED, b: 'echo b' }, code: 0, summary: '2 of 2 groups passed' },
  }
  for (const [title, { groups, code, summary, line }] of Object.entries(fixtures)) {
    it(`${title}: the same exit code and output`, () => {
      const lab = new Lab({ groups })
      const serial = lab.run(SERIAL)
      const parallel = lab.run(PARALLEL)
      expect(serial.stdout).toMatch(/^parallel-suite: serial \(SAEN_SERIAL=1\)$/m)
      expect(parallel.stdout).toMatch(/^parallel-suite: parallel, \d+ groups? at once/m)
      expect(serial.status).toBe(code)
      expect(parallel.status).toBe(code)
      expect(steady(parallel.stdout)).toBe(steady(serial.stdout))
      expect(serial.stdout).toContain(`parallel-suite: ${summary}`)
      if (line) expect(serial.stdout).toMatch(new RegExp(`^parallel-suite: ${line.replace(/[()]/g, '\\$&')} in \\d+\\.\\d minutes$`, 'm'))
      // each group's output whole, in list order, under its heading
      const names = Object.keys(groups)
      const at = names.map((name) => parallel.stdout.indexOf(`parallel-suite: ── ${name} ──\n`))
      expect(at.every((i) => i >= 0)).toBe(true)
      expect([...at].sort((x, y) => x - y)).toEqual(at)
      if (title.includes('256')) expect(parallel.stdout.length).toBeGreaterThan(256 * 1024)
    })
  }
})

// ── DW-2 ─────────────────────────────────────────────────────────────────────

describe('parallel is parallel (DW-2)', () => {
  /** Four groups that each wait up to `seconds` for all four start markers. */
  const waiting = (seconds) =>
    Object.fromEntries(
      ['w1', 'w2', 'w3', 'w4'].map((name) => [
        name,
        `touch "$M/start-$SAEN_GROUP"; for i in $(seq 1 ${seconds * 10}); do [ "$(ls "$M" | grep -c '^start-')" -ge 4 ] && exit 0; sleep 0.1; done; exit 1`,
      ]),
    )

  it('load 0 on 16 CPUs: four groups that wait for each other all pass', () => {
    const lab = new Lab({ groups: waiting(10) })
    const r = lab.run(PARALLEL)
    expect(r.stdout).toContain('parallel-suite: parallel, 4 groups at once (load 0.00 per CPU, under workers.maxLoad 0.5)')
    expect(r.stdout).toContain('parallel-suite: 4 of 4 groups passed')
    expect(r.status).toBe(0)
  })

  it('the same groups with the load over the limit run serially and fail on that wait', () => {
    const lab = new Lab({ groups: waiting(2) })
    const r = lab.run({ load: 0.9, cpus: 16 })
    expect(r.stdout).toContain('parallel-suite: serial (load 0.90 per CPU, at or over workers.maxLoad 0.5)')
    // serially, w1 to w3 each wait alone and fail; only the last one sees all four markers
    for (const name of ['w1', 'w2', 'w3']) expect(r.stdout).toContain(`parallel-suite: ${name} failed (exit 1)`)
    expect(r.stdout).toContain('parallel-suite: 1 of 4 groups passed')
    expect(r.status).toBe(1)
  })

  it('8 CPUs: K = 2, and never more than 2 groups at once', () => {
    const group = `touch "$M/start-$SAEN_GROUP"; s=$(ls "$M" | grep -c '^start-'); e=$(ls "$M" | grep -c '^end-'); echo $((s - e)) > "$M/count-$SAEN_GROUP"; sleep 0.5; touch "$M/end-$SAEN_GROUP"`
    const lab = new Lab({ groups: { c1: group, c2: group, c3: group, c4: group } })
    const r = lab.run({ load: 0, cpus: 8 })
    expect(r.stdout).toContain('parallel-suite: parallel, 2 groups at once')
    expect(r.status).toBe(0)
    const counts = ['c1', 'c2', 'c3', 'c4'].map((name) => Number(lab.mark(`count-${name}`)))
    expect(Math.max(...counts)).toBe(2)
  })
})

// ── DW-3 ─────────────────────────────────────────────────────────────────────

describe('the mode lines (DW-3)', () => {
  it('load per CPU equal to workers.maxLoad: serial, naming both numbers', () => {
    const r = new Lab().run({ load: 0.5, cpus: 16 })
    expect(r.stdout).toContain('parallel-suite: serial (load 0.50 per CPU, at or over workers.maxLoad 0.5)')
    expect(r.status).toBe(0)
  })

  it('workers.maxLoad 0.25: serial at 0.3 per CPU, parallel at 0.2', () => {
    const lab = new Lab({ settings: { workers: { maxLoad: 0.25 } } })
    expect(lab.run({ load: 0.3, cpus: 16 }).stdout).toContain('parallel-suite: serial (load 0.30 per CPU, at or over workers.maxLoad 0.25)')
    expect(lab.run({ load: 0.2, cpus: 16 }).stdout).toContain('parallel-suite: parallel, 1 group at once (load 0.20 per CPU, under workers.maxLoad 0.25)')
  })

  it('no workers key: the limit is 0.5', () => {
    const lab = new Lab()
    expect(lab.run({ load: 0.49, cpus: 16 }).stdout).toContain('under workers.maxLoad 0.5)')
    expect(lab.run({ load: 0.51, cpus: 16 }).stdout).toContain('at or over workers.maxLoad 0.5)')
  })

  it('SAEN_SERIAL=1 at load 0: serial with its own line', () => {
    const r = new Lab().run({ load: 0, cpus: 16, env: { SAEN_SERIAL: '1' } })
    expect(r.stdout).toMatch(/^parallel-suite: serial \(SAEN_SERIAL=1\)$/m)
  })

  it('SAEN_SERIAL=0 or any other value does not force parallel above the limit', () => {
    const lab = new Lab()
    for (const value of ['0', 'parallel', 'yes', '']) {
      const r = lab.run({ load: 0.9, cpus: 16, env: { SAEN_SERIAL: value } })
      expect(r.stdout).toContain('parallel-suite: serial (load 0.90 per CPU, at or over workers.maxLoad 0.5)')
    }
  })
})

// ── DW-4 ─────────────────────────────────────────────────────────────────────

describe('every group runs (DW-4)', () => {
  for (const [title, how] of [['serial', SERIAL], ['parallel', PARALLEL]]) {
    it(`${title}: the first group fails and the others still run`, () => {
      const lab = new Lab({ groups: { f1: 'touch "$M/ran-f1"; exit 1', f2: 'touch "$M/ran-f2"', f3: 'touch "$M/ran-f3"' } })
      const r = lab.run(how)
      expect(lab.marksNow()).toEqual(['ran-f1', 'ran-f2', 'ran-f3'])
      expect(r.stdout).toContain('parallel-suite: f1 failed (exit 1)')
      expect(r.stdout).toContain('parallel-suite: 2 of 3 groups passed')
      expect(r.status).toBe(1)
    })
  }
})

// ── DW-5 ─────────────────────────────────────────────────────────────────────

describe('refusals (DW-5)', () => {
  const groups = { a: 'touch "$M/ran-$SAEN_GROUP"', b: 'touch "$M/ran-$SAEN_GROUP"' }
  const lists = {
    'exits 1': 'echo a; exit 1',
    'prints nothing': 'true',
    'a name with a space': "printf 'a\\nb c\\n'",
    '../x': "printf 'a\\n../x\\n'",
    'a control character': "printf 'a\\nb\\001\\n'",
    'a name twice': "printf 'a\\nb\\na\\n'",
    '$(id)': "printf 'a\\n%s\\n' '$(id)'",
  }
  for (const [title, list] of Object.entries(lists)) {
    it(`commands.testGroups ${title}: exit 1, no group ran`, () => {
      const lab = new Lab({ groups, list })
      const r = lab.run(PARALLEL)
      expect(r.status).toBe(1)
      expect(r.stderr).toMatch(/^parallel-suite: refused: .*; no group ran$/m)
      expect(lab.marksNow()).toEqual([])
    })
  }

  it('a missing commands.testGroup: exit 3, nothing ran', () => {
    const lab = new Lab({ groups, commands: { testGroup: undefined } })
    const r = lab.run(PARALLEL)
    expect(r.status).toBe(3)
    expect(r.stderr).toContain('commands.testGroup is missing')
    expect(lab.marksNow()).toEqual([])
  })

  it('a missing commands.testGroups: exit 3', () => {
    const lab = new Lab({ groups, commands: { testGroups: undefined } })
    expect(lab.run(PARALLEL).status).toBe(3)
  })

  it('a command holding {story}: exit 3, naming the key', () => {
    const lab = new Lab({ groups, commands: { testGroup: 'echo {story}' } })
    const r = lab.run(PARALLEL)
    expect(r.status).toBe(3)
    expect(r.stderr).toContain('commands.testGroup needs {story}')
  })

  it('settings in error: exit 3, nothing ran', () => {
    const lab = new Lab({ groups, settings: { workers: { maxLoad: 2 } } })
    const r = lab.run(PARALLEL)
    expect(r.status).toBe(3)
    expect(r.stderr).toContain('the settings are in error')
    expect(r.stderr).toContain('workers.maxLoad')
    expect(lab.marksNow()).toEqual([])
  })

  it('an argument: exit 2', () => {
    expect(new Lab({ groups }).run({ ...PARALLEL, args: ['--x'] }).status).toBe(2)
  })
})

// ── DW-6 and DW-8 (the stop) ─────────────────────────────────────────────────

describe('a stop (DW-6, DW-8)', () => {
  it('SIGTERM while two groups run: both trap it, nothing is left, stopped, exit 1, no private folder', async () => {
    const group = `echo $$ > "$M/pid-$SAEN_GROUP"; trap 'touch "$M/term-$SAEN_GROUP"; exit 143' TERM; sleep 300 & echo $! > "$M/child-$SAEN_GROUP"; wait`
    const lab = new Lab({ groups: { s1: group, s2: group } })
    const { child, ended } = lab.start(PARALLEL)
    await until(() => ['child-s1', 'child-s2'].every((name) => existsSync(join(lab.marks, name)) && lab.mark(name) !== ''))
    const pids = ['pid-s1', 'pid-s2', 'child-s1', 'child-s2'].map((name) => Number(lab.mark(name)))
    child.kill('SIGTERM')
    const r = await ended
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('parallel-suite: stopped')
    expect(lab.marksNow()).toEqual(expect.arrayContaining(['term-s1', 'term-s2']))
    await until(() => pids.every((pid) => !alive(pid)), 5_000)
    expect(readdirSync(lab.tmp)).toEqual([])
  })

  it('a group that ignores TERM is killed after 10 seconds', async () => {
    const group = `trap '' TERM; echo $$ > "$M/pid-$SAEN_GROUP"; sleep 300 & echo $! > "$M/child-$SAEN_GROUP"; wait`
    const lab = new Lab({ groups: { i1: group } })
    const { child, ended } = lab.start(PARALLEL)
    await until(() => existsSync(join(lab.marks, 'child-i1')) && lab.mark('child-i1') !== '')
    const pids = ['pid-i1', 'child-i1'].map((name) => Number(lab.mark(name)))
    const from = Date.now()
    child.kill('SIGTERM')
    const r = await ended
    const took = Date.now() - from
    expect(took).toBeGreaterThanOrEqual(9_500)
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('parallel-suite: stopped')
    await until(() => pids.every((pid) => !alive(pid)), 5_000)
    expect(readdirSync(lab.tmp)).toEqual([])
  }, 40_000)
})

describe('process group and private folder (DW-8)', () => {
  const group = `echo "pgid $(ps -o pgid= $$ | tr -d ' ') $(ps -o pgid= $PPID | tr -d ' ')"`
  for (const [title, how] of [['serial', SERIAL], ['parallel', PARALLEL]]) {
    it(`${title}: a group's process group is the script's`, () => {
      const lab = new Lab({ groups: { p1: group, p2: group } })
      const r = lab.run(how)
      const rows = [...r.stdout.matchAll(/^pgid (\d+) (\d+)$/gm)]
      expect(rows).toHaveLength(2)
      for (const [, mine, script] of rows) expect(mine).toBe(script)
      expect(r.status).toBe(0)
    })
  }

  it('the private folder is gone after a pass and after a failure', () => {
    const pass = new Lab({ groups: { a: 'echo a' } })
    expect(pass.run(PARALLEL).status).toBe(0)
    expect(readdirSync(pass.tmp)).toEqual([])
    const failing = new Lab({ groups: { a: 'exit 2' } })
    expect(failing.run(PARALLEL).status).toBe(1)
    expect(readdirSync(failing.tmp)).toEqual([])
  })
})

// ── DW-7 ─────────────────────────────────────────────────────────────────────

describe('the pass record is the same in both modes (DW-7)', () => {
  it('local-gate verify, serial then parallel, on one commit: equal records but minutes and date', () => {
    const lab = new Lab({
      groups: { a: 'echo a', b: 'echo b' },
      settings: { optIn: { localGate: true } },
    })
    const settingsFile = join(lab.repo, '.saen', 'process.json')
    const value = JSON.parse(readFileSync(settingsFile, 'utf8'))
    value.commands.verifyPr = `node '${lab.runner}' 0 16`
    writeFileSync(settingsFile, `${JSON.stringify(value, null, 2)}\n`)
    git(lab.repo, 'add', '-A')
    git(lab.repo, 'commit', '-q', '-m', 'verifyPr')
    const head = git(lab.repo, 'rev-parse', 'HEAD')
    const common = realpathSync(join(lab.repo, git(lab.repo, 'rev-parse', '--git-common-dir')))
    const record = join(common, 'saen-local-gate', 'passed', head)
    const verify = (env) => {
      const r = spawnSync(process.execPath, [LOCAL_GATE, 'verify'], { cwd: lab.repo, encoding: 'utf8', env: { ...ENV, ...env }, timeout: 120_000 })
      expect(r.status, r.stdout + r.stderr).toBe(0)
      return { out: r.stdout + r.stderr, record: JSON.parse(readFileSync(record, 'utf8')) }
    }
    const serial = verify({ SAEN_SERIAL: '1' })
    rmSync(record)
    const parallel = verify({})
    expect(serial.out).toContain('parallel-suite: serial (SAEN_SERIAL=1)')
    expect(parallel.out).toContain('parallel-suite: parallel, 2 groups at once (load 0.00 per CPU, under workers.maxLoad 0.5)')
    const without = ({ minutes, date, ...rest }) => rest // eslint-disable-line no-unused-vars
    expect(without(parallel.record)).toEqual(without(serial.record))
    expect(serial.record).toMatchObject({ commit: head })
    expect(Object.keys(serial.record).sort()).toEqual(Object.keys(parallel.record).sort())
  })
})

// ── story 104.4 DW-2: under a lease ──────────────────────────────────────────

describe('under a broker lease, the grant decides (104.4 DW-2)', () => {
  const LEASE = '0b5e4a7c-1f2d-4c3b-9a8e-7d6c5b4a3f21'
  /** Each group counts the groups going when it starts (starts minus ends), and holds until $M/go exists. */
  const counting = `touch "$M/start-$SAEN_GROUP"; s=$(ls "$M" | grep -c '^start-'); e=$(ls "$M" | grep -c '^end-'); echo $((s - e)) > "$M/count-$SAEN_GROUP"; for i in $(seq 1 300); do [ -e "$M/go" ] && break; sleep 0.1; done; sleep 0.2; touch "$M/end-$SAEN_GROUP"`
  const four = { g1: counting, g2: counting, g3: counting, g4: counting }
  const counts = (lab) => ['g1', 'g2', 'g3', 'g4'].map((name) => Number(lab.mark(`count-${name}`)))

  it('a grant of 8 CPUs: 2 groups at once, even with the load over workers.maxLoad', async () => {
    const lab = new Lab({ groups: four })
    lab.grant({ id: LEASE, cpu: 8, mem: 4 })
    writeFileSync(join(lab.marks, 'go'), '')
    const r = await lab.startLeased({ lease: LEASE, load: 0.9 })
    expect(r.stdout).toContain('parallel-suite: parallel, 2 groups at once (lease grant 8 CPUs)')
    expect(r.status).toBe(0)
    expect(Math.max(...counts(lab))).toBe(2)
  }, 60_000)

  it('a grant of 3 CPUs: one group at a time (at least one), even at load 0', async () => {
    const lab = new Lab({ groups: four })
    lab.grant({ id: LEASE, cpu: 3, mem: 4 })
    writeFileSync(join(lab.marks, 'go'), '')
    const r = await lab.startLeased({ lease: LEASE })
    expect(r.stdout).toContain('parallel-suite: serial (lease grant 3 CPUs)')
    expect(r.status).toBe(0)
    expect(counts(lab)).toEqual([1, 1, 1, 1])
  }, 60_000)

  it('a grant lowered while groups run: the next groups are fewer', async () => {
    const lab = new Lab({ groups: four })
    lab.grant({ id: LEASE, cpu: 8, mem: 4 })
    const ended = lab.startLeased({ lease: LEASE })
    await until(() => ['start-g1', 'start-g2'].every((name) => existsSync(join(lab.marks, name))), 30_000)
    lab.grant({ id: LEASE, cpu: 4, mem: 2 })
    writeFileSync(join(lab.marks, 'go'), '')
    const r = await ended
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('parallel-suite: parallel, 2 groups at once (lease grant 8 CPUs)')
    expect(r.stdout).toContain('parallel-suite: now serial (lease grant 4 CPUs)')
    // g1 and g2 start together (either may count both); g3 and g4 each run alone
    const [one, two, three, four4] = counts(lab)
    expect(Math.max(one, two)).toBe(2)
    expect([three, four4]).toEqual([1, 1])
    expect(steady(r.stdout).replace(/^parallel-suite: now .*\n/m, '')).toBe(steady(lab.run(SERIAL).stdout))
  }, 60_000)

  it('break-it: SAEN_LEASE that names no lease of this user (the real broker): one line, then the load decides', () => {
    const lab = new Lab()
    for (const lease of [LEASE, 'not-a-lease']) {
      const r = lab.run({ load: 0.9, env: { SAEN_LEASE: lease } })
      expect(r.stderr).toBe(`parallel-suite: SAEN_LEASE names no live lease of this user; it is ignored\n${OFF_LINE}`)
      expect(r.stdout).toContain('parallel-suite: serial (load 0.90 per CPU, at or over workers.maxLoad 0.5)')
      expect(r.status).toBe(0)
    }
  })

  it('break-it: a broker that throws: one line, then the load decides', async () => {
    const lab = new Lab({ groups: { a: 'echo a', b: 'echo b' } })
    lab.grant({ throws: 'a bug' })
    const r = await lab.startLeased({ lease: LEASE })
    expect(r.stderr).toBe('parallel-suite: the broker cannot answer (a bug); the load decides\n')
    expect(r.stdout).toContain('parallel-suite: parallel, 2 groups at once (load 0.00 per CPU, under workers.maxLoad 0.5)')
    expect(r.status).toBe(0)
  })

  it('SAEN_SERIAL=1 still makes a leased run serial', () => {
    const lab = new Lab()
    const r = lab.run({ env: { SAEN_SERIAL: '1', SAEN_LEASE: LEASE } })
    expect(r.stdout).toMatch(/^parallel-suite: serial \(SAEN_SERIAL=1\)$/m)
    expect(r.stderr).toBe('')
  })

  it('a real lease: the script run by broker.mjs run --cpu 8 (every CPU of a smaller machine) reads its grant', () => {
    // The machine's CPUs as the broker counts them (os.cpus(), else availableParallelism()): a 2-CPU runner cannot
    // grant 8. No reserve and no live caps (not tested here), so the run's own minimum always fits.
    const cpu = Math.min(8, osCpus().length || availableParallelism())
    const at = Math.max(1, Math.floor(cpu / 4))
    const lab = new Lab({ groups: four, settings: { broker: { reserveCpu: 0, reserveMemGb: 0, caps: 'off' } } })
    writeFileSync(join(lab.marks, 'go'), '')
    const broker = join(KIT_SAEN, 'broker.mjs')
    const r = spawnSync(process.execPath, [broker, 'run', '--cpu', String(cpu), '--mem', '1G', '--what', 'suite', '--', process.execPath, SCRIPT], {
      cwd: lab.repo,
      encoding: 'utf8',
      env: { ...ON, TMPDIR: lab.tmp, SAEN_STATE_DIR: temp('kit-parallel-suite-state-') },
      timeout: 120_000,
    })
    expect(r.stderr).toMatch(new RegExp(`^broker: builder 'suite' starts with ${cpu} CPUs, `, 'm'))
    expect(r.stdout).toContain(`parallel-suite: ${at === 1 ? 'serial' : `parallel, ${at} groups at once`} (lease grant ${cpu} CPUs)`)
    expect(r.status, r.stderr).toBe(0)
  }, 120_000)
})

// ── story 106.6: groups sized from the room, a lease per group, progress, the named groups ran ──

/** As RUNNER, with a broker the test drives through `plan.json` beside the repo: { <group>: 'grant' (the default),
 * 'wait' (granted once $M/go-<group> exists, dropped on a stop), 'refuse' (exit 2) }, and { snapshotThrows: true }.
 * Each call is a line of $M/broker.log; a grant gives 3 CPUs and 2.5 GB. */
const BROKER_RUNNER = `
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}
const [marks, planFile] = process.argv.slice(2)
const plan = () => (existsSync(planFile) ? JSON.parse(readFileSync(planFile, 'utf8')) : {})
const note = (line) => appendFileSync(marks + '/broker.log', line + '\\n')
const acquire = (spec) => new Promise((done, fail) => {
  note('acquire ' + JSON.stringify({ class: spec.class, what: spec.what, cpu: spec.cpu, mem: spec.mem }))
  const how = plan()[spec.what] ?? 'grant'
  if (how === 'refuse') return fail(Object.assign(new Error('its minimum is more than this computer has'), { exit: 2 }))
  const id = randomUUID()
  const give = () => (note('grant ' + spec.what + ' ' + id), done({ id, class: spec.class, what: spec.what, cpu: { ...spec.cpu, grant: 3 }, mem: { ...spec.mem, grant: 2.5 } }))
  if (how === 'grant') return give()
  note('wait ' + spec.what)
  const t = setInterval(() => existsSync(marks + '/go-' + spec.what) && (clearInterval(t), give()), 50)
  spec.abort.addEventListener('abort', () => (clearInterval(t), note('dropped ' + spec.what), fail(new Error('stopped while it waited'))))
})
const release = async (id) => (note('release ' + id), true)
const snapshot = () => {
  if (plan().snapshotThrows) throw new Error('a bug')
  return { leases: [], queue: [], free: { cpu: 8, mem: 8 }, caps: {} }
}
process.exitCode = await main([], { ...SYSTEM, loadavg: () => [0, 0, 0], busyCores: () => null, cpus: () => 16, acquire, release, snapshot })
`

/** Starts the script through BROKER_RUNNER with the broker on; ended gives { status, stdout, stderr }. */
function startBroker(lab, plan = {}) {
  writeFileSync(join(lab.dir, 'broker.mjs'), BROKER_RUNNER)
  writeFileSync(join(lab.dir, 'plan.json'), JSON.stringify(plan))
  const args = [join(lab.dir, 'broker.mjs'), lab.marks, join(lab.dir, 'plan.json')]
  const child = spawn(process.execPath, args, { cwd: lab.repo, env: { ...ON, TMPDIR: lab.tmp }, stdio: ['ignore', 'pipe', 'pipe'] })
  const got = { stdout: '', stderr: '' }
  child.stdout.on('data', (d) => (got.stdout += d))
  child.stderr.on('data', (d) => (got.stderr += d))
  return { child, ended: new Promise((done) => child.on('close', (status) => done({ ...got, status }))) }
}
const brokerLog = (lab) => (existsSync(join(lab.marks, 'broker.log')) ? readFileSync(join(lab.marks, 'broker.log'), 'utf8').split('\n').filter(Boolean) : [])
/** A group that writes the environment it got: "<SAEN_LEASE> <SAEN_CPUS> <SAEN_MEM_GB> <SAEN_PROGRESS_FILE>". */
const ENV_OF = 'echo "${SAEN_LEASE:--} ${SAEN_CPUS:--} ${SAEN_MEM_GB:--} ${SAEN_PROGRESS_FILE:--}" > "$M/env-$SAEN_GROUP"'

describe('106.6 DW-1: under a live lease, each group gets its share of the grant', () => {
  const LEASE = '0b5e4a7c-1f2d-4c3b-9a8e-7d6c5b4a3f21'
  const holding = `${ENV_OF}; touch "$M/start-$SAEN_GROUP"; for i in $(seq 1 300); do [ -e "$M/go" ] && break; sleep 0.1; done`
  const four = { g1: holding, g2: holding, g3: holding, g4: holding }

  it('8 CPUs and 5 GB: K = 2, each 4 CPUs and 2.5 GB; the grant read again before each group (6 CPUs and 3.5 GB: K = 1)', async () => {
    const lab = new Lab({ groups: four })
    lab.grant({ id: LEASE, cpu: 8, mem: 5 })
    const ended = lab.startLeased({ lease: LEASE })
    await until(() => ['start-g1', 'start-g2'].every((name) => existsSync(join(lab.marks, name))), 30_000)
    lab.grant({ id: LEASE, cpu: 6, mem: 3.5 })
    writeFileSync(join(lab.marks, 'go'), '')
    const r = await ended
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('parallel-suite: parallel, 2 groups at once (lease grant 8 CPUs)')
    expect(['g1', 'g2', 'g3', 'g4'].map((name) => lab.mark(`env-${name}`))).toEqual([`${LEASE} 4 2.5 -`, `${LEASE} 4 2.5 -`, `${LEASE} 6 3.5 -`, `${LEASE} 6 3.5 -`])
  }, 60_000)

  it('break-it: a grant of 2 CPUs with 8 groups: every group gets at least 1 CPU, never 0; memory one decimal, down', async () => {
    const eight = Object.fromEntries(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7', 'h8'].map((name) => [name, ENV_OF]))
    const lab = new Lab({ groups: eight })
    lab.grant({ id: LEASE, cpu: 2, mem: 1.37 })
    const r = await lab.startLeased({ lease: LEASE })
    expect(r.status).toBe(0)
    for (const name of Object.keys(eight)) expect(lab.mark(`env-${name}`)).toBe(`${LEASE} 2 1.3 -`)
  }, 60_000)
})

describe('106.6 DW-2: without a live lease, with the broker on, each group takes its own lease', () => {
  it('each group asks for a builder lease of 1-4 CPUs and 1-4 GB, runs with its own SAEN_LEASE, SAEN_CPUS and SAEN_MEM_GB, and frees it', async () => {
    const lab = new Lab({ groups: { a: ENV_OF, b: ENV_OF, c: ENV_OF } })
    const r = await startBroker(lab).ended
    expect(r.status).toBe(0)
    expect(r.stdout).toMatch(/^parallel-suite: parallel, each group on its own lease$/m)
    expect(r.stdout).toContain('parallel-suite: 3 of 3 groups passed')
    const log = brokerLog(lab)
    for (const name of ['a', 'b', 'c']) {
      expect(log).toContain(`acquire ${JSON.stringify({ class: 'builder', what: name, cpu: { min: 1, max: 4 }, mem: { min: 1, max: 4 } })}`)
      const id = log.find((line) => line.startsWith(`grant ${name} `)).split(' ')[2]
      expect(lab.mark(`env-${name}`)).toBe(`${id} 3 2.5 -`)
      expect(log).toContain(`release ${id}`)
    }
  })

  it('a group starts as soon as its lease is granted, whatever the order', async () => {
    const lab = new Lab({ groups: { a: `${ENV_OF}; touch "$M/ran-a"`, b: `${ENV_OF}; touch "$M/ran-b"; touch "$M/go-a"` } })
    const r = await startBroker(lab, { a: 'wait' }).ended
    expect(r.status).toBe(0)
    const log = brokerLog(lab)
    expect(log.findIndex((line) => line.startsWith('grant b '))).toBeLessThan(log.findIndex((line) => line.startsWith('grant a ')))
    expect(steady(r.stdout)).toBe(steady(lab.run(SERIAL).stdout))
  })

  it('break-it: a stop while three group leases wait: every wait is dropped and every granted lease freed', async () => {
    const lab = new Lab({ groups: { s1: `echo $$ > "$M/pid-s1"; sleep 300 & wait`, s2: 'true', s3: 'true', s4: 'true' } })
    const { child, ended } = startBroker(lab, { s2: 'wait', s3: 'wait', s4: 'wait' })
    await until(() => existsSync(join(lab.marks, 'pid-s1')) && ['s2', 's3', 's4'].every((name) => brokerLog(lab).includes(`wait ${name}`)))
    child.kill('SIGTERM')
    const r = await ended
    expect(r.status).toBe(1)
    expect(r.stdout).toContain('parallel-suite: stopped')
    const log = brokerLog(lab)
    for (const name of ['s2', 's3', 's4']) expect(log).toContain(`dropped ${name}`)
    const granted = log.filter((line) => line.startsWith('grant ')).map((line) => line.split(' ')[2])
    expect(granted).toHaveLength(1)
    expect(log).toContain(`release ${granted[0]}`)
  }, 40_000)

  it('SAEN_BROKER=off, or a broker that throws: the 1.7.0 load rule, one line says so', async () => {
    const lab = new Lab({ groups: { a: ENV_OF, b: ENV_OF } })
    const off = lab.run(PARALLEL)
    expect(off.stderr).toBe(OFF_LINE)
    expect(off.stdout).toContain('parallel-suite: parallel, 2 groups at once (load 0.00 per CPU, under workers.maxLoad 0.5)')
    const thrown = await startBroker(lab, { snapshotThrows: true }).ended
    expect(thrown.stderr).toBe('parallel-suite: the broker cannot answer (a bug); the load decides\n')
    expect(thrown.stdout).toContain('parallel-suite: parallel, 2 groups at once (load 0.00 per CPU, under workers.maxLoad 0.5)')
    expect(brokerLog(lab).filter((line) => line.startsWith('acquire'))).toEqual([])
    expect(thrown.status).toBe(0)
  })

  it('the real broker: each group holds its own lease while it runs, and none is left', () => {
    const lab = new Lab({ groups: { a: ENV_OF, b: ENV_OF }, settings: { broker: { reserveCpu: 0, reserveMemGb: 0, caps: 'off' } } })
    const state = temp('kit-parallel-suite-state-')
    const r = spawnSync(process.execPath, [lab.runner, '0', '16'], { cwd: lab.repo, encoding: 'utf8', env: { ...ON, TMPDIR: lab.tmp, SAEN_STATE_DIR: state }, timeout: 120_000 })
    expect(r.status, r.stderr).toBe(0)
    expect(r.stdout).toMatch(/^parallel-suite: parallel, each group on its own lease$/m)
    const seen = ['a', 'b'].map((name) => lab.mark(`env-${name}`).split(' '))
    for (const [lease, cpus, mem] of seen) {
      expect(lease).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
      expect(Number(cpus)).toBeGreaterThanOrEqual(1)
      expect(Number(cpus)).toBeLessThanOrEqual(4)
      expect(Number(mem)).toBeGreaterThanOrEqual(1)
      expect(Number(mem)).toBeLessThanOrEqual(4)
    }
    expect(seen[0][0]).not.toBe(seen[1][0])
    expect(readdirSync(join(state, 'leases')).filter((name) => /\.(?:json|wait)$/.test(name))).toEqual([])
  }, 120_000)
})

describe('106.6 DW-3: the progress file', () => {
  it('serial: after each start and end one whole line; the groups do not get the suite\'s file', () => {
    const dir = temp('kit-parallel-suite-progress-')
    const file = join(dir, 'progress.txt')
    const look = (name) => `${ENV_OF}; sleep 0.3; cp '${file}' "$M/seen-${name}"`
    const lab = new Lab({ groups: { a: look('a'), b: `${look('b')}; exit 1`, c: look('c') } })
    const r = lab.run({ ...SERIAL, env: { SAEN_SERIAL: '1', SAEN_PROGRESS_FILE: file } })
    expect(r.status).toBe(1)
    expect(r.stderr).toBe('')
    expect(lab.mark('seen-a')).toBe('0 of 3 groups done, 1 running, 0 failed')
    expect(lab.mark('seen-b')).toBe('1 of 3 groups done, 1 running, 0 failed')
    expect(lab.mark('seen-c')).toBe('2 of 3 groups done, 1 running, 1 failed')
    expect(readFileSync(file, 'utf8')).toBe('3 of 3 groups done, 0 running, 1 failed\n')
    expect(readdirSync(dir)).toEqual(['progress.txt'])
    expect(lab.mark('env-a').endsWith(' -')).toBe(true)
  })

  it('without SAEN_PROGRESS_FILE nothing is written', () => {
    const lab = new Lab({ groups: { a: 'echo a' } })
    const r = lab.run(PARALLEL)
    expect(r.status).toBe(0)
    expect(readdirSync(lab.dir).sort()).toEqual(['g', 'leased.mjs', 'marks', 'repo', 'runner.mjs', 'tmp'])
    expect(readdirSync(lab.marks)).toEqual([])
  })

  it('break-it: a link, or a folder it cannot write: nothing followed, one line, the result unchanged', () => {
    const dir = temp('kit-parallel-suite-progress-')
    const target = join(dir, 'target.txt')
    writeFileSync(target, 'kept\n')
    symlinkSync(target, join(dir, 'link.txt'))
    const shut = join(dir, 'shut')
    mkdirSync(shut, { mode: 0o500 })
    for (const groups of [{ a: 'echo a', b: 'echo b' }, { a: 'echo a', b: 'exit 4' }]) {
      const lab = new Lab({ groups })
      const plain = lab.run(PARALLEL)
      for (const file of [join(dir, 'link.txt'), join(shut, 'progress.txt')]) {
        const r = lab.run({ ...PARALLEL, env: { SAEN_PROGRESS_FILE: file } })
        expect(r.status).toBe(plain.status)
        expect(steady(r.stdout)).toBe(steady(plain.stdout))
        const lines = r.stderr.split('\n').filter((line) => line.startsWith('parallel-suite: the progress file'))
        expect(lines).toHaveLength(1)
        expect(lines[0]).toMatch(/^parallel-suite: the progress file cannot be written \(.+\); the run goes on$/)
      }
    }
    expect(readFileSync(target, 'utf8')).toBe('kept\n')
    expect(lstatSync(join(dir, 'link.txt')).isSymbolicLink()).toBe(true)
    expect(readdirSync(shut)).toEqual([])
  })
})

describe('106.6 DW-5: the named groups ran', () => {
  it('zero groups listed stays refused, exit 1 (1.7.0)', () => {
    const lab = new Lab({ groups: { a: 'touch "$M/ran-a"' }, list: 'true' })
    const r = lab.run(PARALLEL)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('parallel-suite: refused: commands.testGroups printed no group; no group ran')
    expect(lab.marksNow()).toEqual([])
  })

  it('break-it: a group lease the broker refuses: that group fails with a line, the others run, and the suite exits 1', async () => {
    const lab = new Lab({ groups: { a: 'touch "$M/ran-a"', b: 'touch "$M/ran-b"', c: 'touch "$M/ran-c"' } })
    const r = await startBroker(lab, { b: 'refuse' }).ended
    expect(r.status).toBe(1)
    expect(r.stderr).toContain('parallel-suite: b got no lease (its minimum is more than this computer has)\n')
    expect(lab.marksNow().filter((name) => name.startsWith('ran-'))).toEqual(['ran-a', 'ran-c'])
    expect(r.stdout).toMatch(/^parallel-suite: b failed \(no lease\) in \d+\.\d minutes$/m)
    expect(r.stdout).toContain('parallel-suite: 2 of 3 groups passed\nparallel-suite: 2 of 3 named groups ran\n')
    expect(r.stdout.indexOf('parallel-suite: ── a ──')).toBeLessThan(r.stdout.indexOf('parallel-suite: ── b ──'))
  })
})

// ── 108.2 DW-7 ───────────────────────────────────────────────────────────────

/** As RUNNER, with no margin before SAEN_DEADLINE. */
const CUT_RUNNER = `
import { main, SYSTEM } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}
process.exitCode = await main([], { ...SYSTEM, cutMarginMs: 0 })
`

describe('108.2 DW-7: groups a time limit cut go to SAEN_CUT_FILE', () => {
  /** Runs the lab's groups serially with the cut runner; `deadlineIn` ms from now, the cut file when `cut`. */
  const runCut = (lab, { deadlineIn, cut = true }) => {
    const runner = join(lab.dir, 'cut-runner.mjs')
    writeFileSync(runner, CUT_RUNNER)
    const file = join(lab.dir, 'cut.txt')
    writeFileSync(file, '', { mode: 0o600 })
    const env = { ...ENV, TMPDIR: lab.tmp, SAEN_SERIAL: '1', SAEN_DEADLINE: String(Date.now() + deadlineIn), ...(cut && { SAEN_CUT_FILE: file }) }
    const r = spawnSync(process.execPath, [runner], { cwd: lab.repo, encoding: 'utf8', env, timeout: 60_000 })
    expect(r.error).toBeUndefined()
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, cut: readFileSync(file, 'utf8') }
  }
  const sleeper = 'touch "$M/ran-$SAEN_GROUP"; sleep 30 & wait'

  it('one group done, one stopped at the deadline, one never started: two group lines, exit 0', () => {
    const lab = new Lab({ groups: { a: 'touch "$M/ran-a"', b: sleeper, c: sleeper } })
    const r = runCut(lab, { deadlineIn: 3000 })
    expect(r.cut).toBe('group:b\ngroup:c\n')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('parallel-suite: time limit: 2 of 3 groups cut\n')
    expect(r.stdout).not.toContain('parallel-suite: stopped')
    expect(lab.marksNow()).toEqual(['ran-a', 'ran-b'])
    expect(readdirSync(lab.tmp)).toEqual([])
  }, 40_000)

  it('a group done before the deadline that failed: the lines are written, and the suite exits 1', () => {
    const lab = new Lab({ groups: { a: 'exit 3', b: sleeper } })
    const r = runCut(lab, { deadlineIn: 3000 })
    expect(r.cut).toBe('group:b\n')
    expect(r.status).toBe(1)
  }, 40_000)

  it('no SAEN_CUT_FILE: a deadline in the past changes nothing; every group runs', () => {
    const lab = new Lab({ groups: { a: 'touch "$M/ran-a"', b: 'touch "$M/ran-b"' } })
    const r = runCut(lab, { deadlineIn: -60_000, cut: false })
    expect(r.status).toBe(0)
    expect(r.cut).toBe('')
    expect(r.stdout).toContain('parallel-suite: 2 of 2 groups passed\n')
    expect(r.stdout).not.toContain('time limit')
    expect(lab.marksNow()).toEqual(['ran-a', 'ran-b'])
  })

  it('every group done before the deadline: nothing is cut', () => {
    const lab = new Lab({ groups: { a: 'true', b: 'true' } })
    const r = runCut(lab, { deadlineIn: 20_000 })
    expect(r.status).toBe(0)
    expect(r.cut).toBe('')
    expect(r.stdout).toContain('parallel-suite: 2 of 2 groups passed\n')
  })
})
